-- Pending timer contents never enter these tables. Records have no time expiry.
-- Only the current ledger and one acknowledgment/replay watermark per device persist.
CREATE TABLE tracking_private.protection_ledgers(account text PRIMARY KEY,revision uuid NOT NULL DEFAULT gen_random_uuid());
CREATE TABLE tracking_private.protection_devices(
 account text NOT NULL REFERENCES tracking_private.protection_ledgers(account),device uuid NOT NULL,
 sequence bigint NOT NULL DEFAULT 0 CHECK(sequence>=0),acknowledged uuid,PRIMARY KEY(account,device)
);
CREATE TABLE tracking_private.protected_versions (
 account text NOT NULL REFERENCES tracking_private.protection_ledgers(account), id uuid PRIMARY KEY, device uuid NOT NULL,
 entry_id bigint CHECK(entry_id>0), version bigint NOT NULL CHECK(version>0),
 scope text NOT NULL CHECK(scope IN('entry','timer')), state text NOT NULL CHECK(state IN('active','resolved'))
);
CREATE INDEX protected_versions_account ON tracking_private.protected_versions(account,entry_id);
ALTER TABLE tracking_private.protection_ledgers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_private.protection_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_private.protected_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tracking_private.protection_ledgers,tracking_private.protection_devices,tracking_private.protected_versions FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.tracking_protections(p_account text,p_device uuid,p_operation text,p_rows jsonb DEFAULT '[]',p_sequence bigint DEFAULT 0,p_ledger uuid DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE row jsonb; prior tracking_private.protected_versions; revision uuid; high_water bigint; changed boolean:=false; affected bigint; result jsonb; devices jsonb;
BEGIN
 IF p_account IS NULL OR length(p_account)>200 OR p_device IS NULL OR p_operation NOT IN('list','inspect','publish','resolve','ack') OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows)>100 THEN RAISE EXCEPTION 'Invalid protection request'; END IF;
 IF p_operation IN('list','inspect','ack') AND jsonb_array_length(p_rows)<>0 THEN RAISE EXCEPTION 'Unexpected protection rows'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_account,9401));
 INSERT INTO tracking_private.protection_ledgers(account) VALUES(p_account) ON CONFLICT DO NOTHING;
 IF p_operation<>'inspect' THEN
  INSERT INTO tracking_private.protection_devices(account,device) VALUES(p_account,p_device) ON CONFLICT DO NOTHING;
 END IF;
 SELECT d.sequence INTO high_water FROM tracking_private.protection_devices d WHERE account=p_account AND device=p_device;
 IF p_operation IN('publish','resolve','ack') THEN
  -- An old in-flight request cannot recreate a record after consensus deletes it.
  -- This is one monotonic watermark per device, not permanent per-timer tombstones.
  IF p_sequence IS NULL OR p_sequence<=coalesce(high_water,0) OR p_sequence>9007199254740991 THEN RAISE EXCEPTION 'Stale device sync request; retry with the current sequence' USING ERRCODE='40001'; END IF;
  UPDATE tracking_private.protection_devices SET sequence=p_sequence WHERE account=p_account AND device=p_device;
  high_water:=p_sequence;
 END IF;
 FOR row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(row)<>'object' OR (row-ARRAY['id','device','entryId','version','scope','state']::text[])<>'{}'::jsonb OR NOT row?&ARRAY['id','device','entryId','version','scope','state'] THEN RAISE EXCEPTION 'Only protection metadata is accepted'; END IF;
  IF (row->>'id') IS NULL OR (row->>'device') IS NULL OR (row->>'device')::uuid<>p_device OR coalesce((row->>'version')::bigint,0)<1 OR coalesce(row->>'scope','') NOT IN('entry','timer') OR (row->>'entryId')::bigint<=0 OR coalesce(row->>'state','')<>(CASE WHEN p_operation='publish' THEN 'active' ELSE 'resolved' END) THEN RAISE EXCEPTION 'Invalid protection metadata'; END IF;
  SELECT * INTO prior FROM tracking_private.protected_versions WHERE id=(row->>'id')::uuid FOR UPDATE;
  IF FOUND AND (prior.account<>p_account OR prior.device<>p_device) THEN RAISE EXCEPTION 'Protection identity mismatch'; END IF;
  IF p_operation='resolve' THEN
   IF FOUND AND prior.version>(row->>'version')::bigint THEN RAISE EXCEPTION 'Pending timer changed'; END IF;
   INSERT INTO tracking_private.protected_versions(account,id,device,entry_id,version,scope,state)
    VALUES(p_account,(row->>'id')::uuid,p_device,(row->>'entryId')::bigint,(row->>'version')::bigint,row->>'scope','resolved')
    ON CONFLICT(id) DO UPDATE SET entry_id=excluded.entry_id,version=excluded.version,state='resolved'
    WHERE protected_versions.state<>'resolved' OR protected_versions.version<excluded.version;
  ELSIF p_operation='publish' THEN
   IF FOUND AND prior.state='resolved' THEN RAISE EXCEPTION 'Timer protection released'; END IF;
   INSERT INTO tracking_private.protected_versions(account,id,device,entry_id,version,scope,state)
    VALUES(p_account,(row->>'id')::uuid,p_device,(row->>'entryId')::bigint,(row->>'version')::bigint,row->>'scope','active')
    ON CONFLICT(id) DO UPDATE SET entry_id=excluded.entry_id,version=excluded.version,scope=excluded.scope
    WHERE protected_versions.version<excluded.version;
  END IF;
  GET DIAGNOSTICS affected=ROW_COUNT;changed:=changed OR affected>0;
 END LOOP;
 IF changed THEN UPDATE tracking_private.protection_ledgers SET revision=gen_random_uuid() WHERE account=p_account; END IF;
 SELECT l.revision INTO revision FROM tracking_private.protection_ledgers l WHERE account=p_account;
 IF p_operation='ack' THEN
  IF p_ledger IS DISTINCT FROM revision THEN RAISE EXCEPTION 'Ledger changed during reconciliation; read it again' USING ERRCODE='40001'; END IF;
  IF EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE account=p_account AND device=p_device AND state='active') THEN RAISE EXCEPTION 'Reconcile local pending timers before acknowledging'; END IF;
  UPDATE tracking_private.protection_devices SET acknowledged=revision WHERE account=p_account AND device=p_device;
  -- A disconnected device keeps its unacknowledged marker. No elapsed-time path
  -- can delete records, retire a device, or assume it has caught up.
  IF NOT EXISTS(SELECT 1 FROM tracking_private.protection_devices WHERE account=p_account AND acknowledged IS DISTINCT FROM revision)
     AND NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE account=p_account AND state='active') THEN
   DELETE FROM tracking_private.protected_versions WHERE account=p_account AND state='resolved';
  END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'device',device,'entryId',entry_id,'version',version,'scope',scope,'state',state) ORDER BY id),'[]') INTO result
  FROM tracking_private.protected_versions WHERE account=p_account;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',device,'acknowledged',acknowledged) ORDER BY device),'[]') INTO devices
  FROM (SELECT device,coalesce(acknowledged=revision,false) AS acknowledged FROM tracking_private.protection_devices WHERE account=p_account) d;
 RETURN jsonb_build_object('ledger',revision,'sequence',coalesce(high_water,0),'versions',result,'devices',devices);
END $$;
REVOKE ALL ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) TO service_role;

-- Preserve the existing mutation/outbox contract while checking pending versions
-- and expected timing atomically under the native account and entry locks.
CREATE OR REPLACE FUNCTION public.tracking_mutate(p_owner uuid,p_kind text,p_operation text,p_id bigint,p_workspace bigint,p_body jsonb,p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts; e public.time_entries; prior tracking_private.sync_outbox;
 old_snapshot jsonb;answer jsonb;new_id bigint;start_at timestamptz;stop_at timestamptz;duration bigint;tags jsonb;
 intent text;desired jsonb;updated_description text;metadata jsonb;
BEGIN
 SELECT * INTO a FROM public.tracking_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR NOT a.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 IF p_key IS NULL OR length(p_key)>200 OR jsonb_typeof(p_body)<>'object' THEN RAISE EXCEPTION 'Invalid mutation'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_workspaces WHERE owner_id=p_owner AND source_id=p_workspace) THEN RAISE EXCEPTION 'Unknown workspace'; END IF;
 intent:=encode(sha256(convert_to(jsonb_build_array(p_kind,p_operation,p_id,p_workspace,p_body)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND key=p_key;
 IF FOUND THEN
  IF prior.intent_sha256<>intent THEN RAISE EXCEPTION 'Idempotency key conflict'; END IF;
  RETURN prior.reply;
 END IF;
 IF p_kind='entry' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace,9401));
  IF EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace AND v.state='active' AND v.device::text<>coalesce(p_body->>'_deeplog_device','') AND
    (v.entry_id=p_id OR (p_operation='create' AND NOT p_body?'stop' AND v.scope='timer'))) THEN RAISE EXCEPTION 'Pending timer on another device'; END IF;
  IF p_body?'_deeplog_protection' AND NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace AND v.id::text=p_body->>'_deeplog_protection' AND v.state='active' AND v.device::text=p_body->>'_deeplog_device') THEN RAISE EXCEPTION 'Timer protection released'; END IF;
 END IF;
 IF p_kind IN('project','tag') THEN
  IF p_operation<>'create' OR coalesce(p_body->>'name','')='' THEN RAISE EXCEPTION 'Invalid metadata mutation'; END IF;
  new_id:=nextval('tracking_private.compatibility_ids');
  metadata:=p_body||jsonb_build_object('id',new_id,'workspace_id',p_workspace,'wid',p_workspace,'deeplog_native',true,'remote_id',null);
  IF p_kind='project' THEN
   INSERT INTO public.tracking_projects(owner_id,source_id,workspace_source_id,name,active,color,payload)
    VALUES(p_owner,new_id,p_workspace,p_body->>'name',true,coalesce(p_body->>'color','#6b7280'),metadata);
  ELSE
   INSERT INTO public.tracking_tags(owner_id,source_id,workspace_source_id,name,payload) VALUES(p_owner,new_id,p_workspace,p_body->>'name',metadata);
  END IF;
  answer:=metadata-'deeplog_native'-'remote_id';desired:=p_body||jsonb_build_object('workspace_id',p_workspace);
 ELSE
  IF p_kind<>'entry' OR p_operation NOT IN('create','update','delete','stop') THEN RAISE EXCEPTION 'Unsupported mutation'; END IF;
  IF p_operation<>'create' THEN
   SELECT * INTO e FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=p_id AND workspace_source_id=p_workspace AND deleted_at IS NULL FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Entry not found'; END IF;
   old_snapshot:=tracking_private.entry_json(p_owner,p_id);
   IF p_body?'_deeplog_expected' AND (
    date_trunc('milliseconds',e.start_time) IS DISTINCT FROM date_trunc('milliseconds',(p_body->'_deeplog_expected'->>'start')::timestamptz) OR
    date_trunc('milliseconds',e.stop_time) IS DISTINCT FROM date_trunc('milliseconds',(p_body->'_deeplog_expected'->>'stop')::timestamptz) OR
    (p_body->'_deeplog_expected'?'description' AND e.description IS DISTINCT FROM p_body->'_deeplog_expected'->>'description') OR
    (p_body->'_deeplog_expected'?'project_id' AND e.project_source_id IS DISTINCT FROM (p_body->'_deeplog_expected'->>'project_id')::bigint) OR
    (p_body->'_deeplog_expected'?'tag_ids' AND old_snapshot->'tag_ids' IS DISTINCT FROM p_body->'_deeplog_expected'->'tag_ids')
   ) THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
   INSERT INTO tracking_private.entry_revisions(owner_id,entry_id,revision,payload) VALUES(p_owner,e.id,e.revision,old_snapshot) ON CONFLICT DO NOTHING;
  END IF;
  IF p_body?'user_id' AND (p_body->>'user_id')::bigint<>a.toggl_user_id THEN RAISE EXCEPTION 'Source user mismatch'; END IF;
  IF p_operation='delete' THEN
   UPDATE public.time_entries SET deleted_at=now(),revision=revision+1,updated_at=now() WHERE owner_id=p_owner AND legacy_id=p_id RETURNING * INTO e;
  ELSE
   start_at:=coalesce((p_body->>'start')::timestamptz,e.start_time,now());
   stop_at:=CASE WHEN p_operation='stop' THEN coalesce((p_body->>'stop')::timestamptz,now()) WHEN p_body?'stop' THEN (p_body->>'stop')::timestamptz ELSE e.stop_time END;
   IF p_body?'duration' AND NOT p_body?'stop' THEN
    IF (p_body->>'duration')::bigint<0 THEN stop_at:=NULL;
    ELSE stop_at:=start_at+((p_body->>'duration')::bigint*interval '1 second'); END IF;
   END IF;
   duration:=CASE WHEN stop_at IS NULL THEN NULL ELSE round(extract(epoch FROM(stop_at-start_at))*1000)::bigint END;
   IF duration<0 THEN RAISE EXCEPTION 'End is before start'; END IF;
   updated_description:=CASE WHEN p_body?'description' THEN coalesce(p_body->>'description','') ELSE coalesce(e.description,'') END;
   tags:=CASE WHEN p_body?'tag_ids' THEN p_body->'tag_ids' ELSE coalesce(old_snapshot->'tag_ids','[]') END;
   IF jsonb_typeof(tags)<>'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(tags) t(value) WHERE NOT EXISTS(SELECT 1 FROM public.tracking_tags g WHERE g.owner_id=p_owner AND g.source_id=t.value::bigint AND g.workspace_source_id=p_workspace)) THEN RAISE EXCEPTION 'Unknown tag'; END IF;
   IF coalesce(p_body->>'project_id',p_body->>'pid') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.tracking_projects p WHERE p.owner_id=p_owner AND p.source_id=coalesce(p_body->>'project_id',p_body->>'pid')::bigint AND p.workspace_source_id=p_workspace) THEN RAISE EXCEPTION 'Project outside workspace'; END IF;
   IF p_operation='create' THEN
    INSERT INTO public.time_entries(owner_id,workspace_source_id,user_source_id,project_source_id,task_source_id,description,description_sha256,start_time,stop_time,duration_ms,billable,source_observed_at,source_local_date,revision)
     VALUES(p_owner,p_workspace,a.toggl_user_id,coalesce(p_body->>'project_id',p_body->>'pid')::bigint,(p_body->>'task_id')::bigint,updated_description,encode(sha256(convert_to(updated_description,'UTF8')),'hex'),start_at,stop_at,duration,coalesce((p_body->>'billable')::boolean,false),now(),(start_at AT TIME ZONE a.timezone)::date,1) RETURNING * INTO e;
   ELSE
    UPDATE public.time_entries SET description=updated_description,description_sha256=encode(sha256(convert_to(updated_description,'UTF8')),'hex'),
     project_source_id=CASE WHEN p_body?'project_id' THEN(p_body->>'project_id')::bigint WHEN p_body?'pid' THEN(p_body->>'pid')::bigint ELSE project_source_id END,
     task_source_id=CASE WHEN p_body?'task_id' THEN(p_body->>'task_id')::bigint ELSE task_source_id END,
     start_time=start_at,stop_time=stop_at,duration_ms=duration,source_local_date=(start_at AT TIME ZONE a.timezone)::date,
     billable=coalesce((p_body->>'billable')::boolean,billable),revision=revision+1,updated_at=now()
     WHERE owner_id=p_owner AND legacy_id=p_id RETURNING * INTO e;
   END IF;
   DELETE FROM public.time_entry_tags WHERE owner_id=p_owner AND entry_legacy_id=e.legacy_id;
   INSERT INTO public.time_entry_tags(owner_id,entry_legacy_id,tag_source_id,ordinal)
    SELECT p_owner,e.legacy_id,t.value::bigint,(t.ordinality-1)::integer FROM jsonb_array_elements_text(tags) WITH ORDINALITY t(value,ordinality);
  END IF;
  new_id:=e.legacy_id;answer:=tracking_private.entry_json(p_owner,new_id);desired:=answer;
  INSERT INTO tracking_private.entry_revisions(owner_id,entry_id,revision,payload) VALUES(p_owner,e.id,e.revision,answer);
 END IF;
 INSERT INTO tracking_private.sync_outbox(owner_id,entity_kind,local_id,operation,desired,before_snapshot,key,intent_sha256,reply,state,completed_at)
  VALUES(p_owner,p_kind,new_id,CASE WHEN p_operation='stop' THEN'update' ELSE p_operation END,desired,old_snapshot,p_key,intent,answer,CASE WHEN a.sync_enabled THEN'pending' ELSE'done' END,CASE WHEN a.sync_enabled THEN NULL ELSE now() END);
 RETURN answer;
END $$;

NOTIFY pgrst,'reload schema';
