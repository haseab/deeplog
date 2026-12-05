-- Keep ordinary history edits protected. Timer actions use narrow internal operations.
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
  IF p_operation NOT IN('timer_start','timer_stop') AND EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace AND v.state='active' AND v.device::text<>coalesce(p_body->>'_deeplog_device','') AND
    (v.entry_id=p_id OR (p_operation='create' AND NOT p_body?'stop' AND v.scope='timer'))) THEN RAISE EXCEPTION 'Pending timer on another device'; END IF;
  IF p_body?'_deeplog_protection' AND NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace AND v.id::text=p_body->>'_deeplog_protection' AND v.state='active' AND v.device::text=p_body->>'_deeplog_device') THEN RAISE EXCEPTION 'Timer protection released'; END IF;
 END IF;
 IF p_operation='timer_start' THEN
  IF p_kind<>'entry' OR p_id IS NOT NULL THEN RAISE EXCEPTION 'Invalid timer start'; END IF;
  p_operation:='create';
 ELSIF p_operation='timer_stop' THEN
  IF p_kind<>'entry' OR (p_body-ARRAY['stop','_deeplog_device','_deeplog_protection']::text[])<>'{}'::jsonb OR p_body->>'stop' IS NULL THEN RAISE EXCEPTION 'Invalid timer stop'; END IF;
  p_operation:='stop';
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



-- A receipt is an immutable action boundary, independent of any historical draft.
CREATE TABLE tracking_private.timer_actions(
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id),
 key text NOT NULL, action text NOT NULL CHECK(action IN('start','stop')), occurred_at timestamptz NOT NULL,
 intent jsonb NOT NULL, reply jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,key)
);
ALTER TABLE tracking_private.timer_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tracking_private.timer_actions FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.tracking_timer_action(
 p_owner uuid,p_workspace bigint,p_action text,p_at timestamptz,p_body jsonb,p_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts; candidate public.time_entries; cached tracking_private.timer_actions;
 intent jsonb; answer jsonb; stopped jsonb; created jsonb; next_start timestamptz; desired jsonb;
BEGIN
 SELECT * INTO a FROM public.tracking_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR NOT a.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 IF p_key IS NULL OR length(p_key)>150 OR p_at IS NULL OR p_action NOT IN('start','stop') OR jsonb_typeof(p_body)<>'object' THEN RAISE EXCEPTION 'Invalid timer action'; END IF;
 IF (p_body-ARRAY['description','project_id','tag_ids','stop','_deeplog_device','_deeplog_protection']::text[])<>'{}'::jsonb THEN RAISE EXCEPTION 'Unexpected timer fields'; END IF;
 IF p_action='stop' AND (p_body-ARRAY['_deeplog_device','_deeplog_protection']::text[])<>'{}'::jsonb THEN RAISE EXCEPTION 'Unexpected stop fields'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_workspaces WHERE owner_id=p_owner AND source_id=p_workspace) THEN RAISE EXCEPTION 'Unknown workspace'; END IF;
 intent:=jsonb_build_array(p_workspace,p_action,p_at,p_body);
 SELECT * INTO cached FROM tracking_private.timer_actions WHERE owner_id=p_owner AND key=p_key;
 IF FOUND THEN
  IF cached.intent<>intent THEN RAISE EXCEPTION 'Idempotency key conflict'; END IF;
  RETURN cached.reply;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace,9401));
 -- Stop only rows that existed at the captured boundary. A delayed action must
 -- never stop a newer timer. Revisions/outbox retain the actual saved predecessor.
 FOR candidate IN SELECT * FROM public.time_entries WHERE owner_id=p_owner AND workspace_source_id=p_workspace AND deleted_at IS NULL AND stop_time IS NULL AND start_time<=p_at ORDER BY legacy_id FOR UPDATE LOOP
  stopped:=public.tracking_mutate(p_owner,'entry','timer_stop',candidate.legacy_id,p_workspace,
   (p_body-ARRAY['description','project_id','tag_ids','stop']::text[])||jsonb_build_object('stop',p_at),p_key||':stop:'||candidate.legacy_id);
 END LOOP;
 IF p_action='start' THEN
  desired:=p_body||jsonb_build_object('start',p_at);
  -- If a newer running timer already exists, retain this delayed segment as
  -- completed rather than replacing the newer live state.
  SELECT min(boundary) INTO next_start FROM (
   SELECT start_time AS boundary FROM public.time_entries WHERE owner_id=p_owner AND workspace_source_id=p_workspace AND deleted_at IS NULL AND stop_time IS NULL AND start_time>p_at
   UNION ALL
   SELECT event.occurred_at FROM tracking_private.timer_actions event WHERE event.owner_id=p_owner AND (event.intent->>0)::bigint=p_workspace AND event.occurred_at>p_at
  ) boundaries;
  IF next_start IS NOT NULL THEN desired:=desired||jsonb_build_object('stop',least(coalesce((desired->>'stop')::timestamptz,next_start),next_start)); END IF;
  created:=public.tracking_mutate(p_owner,'entry','timer_start',NULL,p_workspace,desired,p_key||':start');
 END IF;
 answer:=jsonb_build_object('createdEntry',created,'stoppedEntry',stopped);
 INSERT INTO tracking_private.timer_actions(owner_id,key,action,occurred_at,intent,reply) VALUES(p_owner,p_key,p_action,p_at,intent,answer);
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.tracking_timer_action(uuid,bigint,text,timestamptz,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_timer_action(uuid,bigint,text,timestamptz,jsonb,text) TO service_role;
NOTIFY pgrst,'reload schema';

-- Resolve ambiguous creation responses without replaying a mutation or exposing receipts.
CREATE OR REPLACE FUNCTION public.tracking_creation_receipt(p_owner uuid,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE entry_id bigint;
BEGIN
 IF p_key IS NULL OR p_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid save request'; END IF;
 -- Serialize with writes already in progress for this owner.
 PERFORM 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 SELECT local_id INTO entry_id FROM tracking_private.sync_outbox
 WHERE owner_id=p_owner AND entity_kind='entry' AND operation='create'
 AND key IN(p_key||':1',p_key||':2',p_key||':apply',p_key||':start') ORDER BY created_at DESC LIMIT 1;
 RETURN jsonb_build_object('entry_id',entry_id);
END $$;
REVOKE ALL ON FUNCTION public.tracking_creation_receipt(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_creation_receipt(uuid,text) TO service_role;

NOTIFY pgrst,'reload schema';
