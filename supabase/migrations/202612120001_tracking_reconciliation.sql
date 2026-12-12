-- Keep the account lock through target validation, mutation and receipt replay.
-- The separate unscoped "stop current" command retains its old semantics.
CREATE FUNCTION public.tracking_stop_entry(p_owner uuid,p_workspace bigint,p_action text,p_at timestamptz,p_body jsonb,p_key text,p_target bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE answer jsonb;
BEGIN
 PERFORM 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
 IF NOT FOUND OR p_action IS DISTINCT FROM 'stop' OR p_target IS NULL THEN RAISE EXCEPTION 'Invalid stop target'; END IF;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.timer_actions WHERE owner_id=p_owner AND key=p_key) THEN
  IF (SELECT array_agg(legacy_id) FROM public.time_entries
      WHERE owner_id=p_owner AND workspace_source_id=p_workspace AND deleted_at IS NULL AND stop_time IS NULL AND start_time<=p_at)
     IS DISTINCT FROM ARRAY[p_target] THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
 END IF;
 answer:=public.tracking_timer_action(p_owner,p_workspace,p_action,p_at,p_body,p_key);
 IF (answer->'stoppedEntry'->>'id')::bigint IS DISTINCT FROM p_target THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.tracking_stop_entry(uuid,bigint,text,timestamptz,jsonb,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_stop_entry(uuid,bigint,text,timestamptz,jsonb,text,bigint) TO service_role;

-- Return immutable creation results even if a later action already stopped
-- or edited the timer. Scope receipts to the authenticated workspace.
CREATE FUNCTION public.tracking_creation_results(p_owner uuid,p_workspace bigint,p_keys uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_object_agg(k.id::text,r.reply),'{}'::jsonb)
 FROM unnest(p_keys[1:100]) k(id)
 CROSS JOIN LATERAL (
  SELECT o.reply FROM tracking_private.sync_outbox o
  WHERE o.owner_id=p_owner AND o.entity_kind='entry' AND o.operation='create'
   AND o.key IN(k.id||':1',k.id||':2',k.id||':apply',k.id||':start')
   AND (o.reply->>'workspace_id')::bigint=p_workspace
  ORDER BY o.created_at DESC LIMIT 1
 ) r
 WHERE EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled)
$$;
REVOKE ALL ON FUNCTION public.tracking_creation_results(uuid,bigint,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_creation_results(uuid,bigint,uuid[]) TO service_role;

-- Preserve time alignment and receipt semantics while adding field guards.
CREATE OR REPLACE FUNCTION public.tracking_mutate(p_owner uuid,p_kind text,p_operation text,p_id bigint,p_workspace bigint,p_body jsonb,p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts; e public.time_entries; prior tracking_private.sync_outbox;
 old_snapshot jsonb;answer jsonb;new_id bigint;start_at timestamptz;stop_at timestamptz;duration bigint;tags jsonb;
 intent text;desired jsonb;updated_description text;metadata jsonb; origin tracking_private.entry_time_writers; same_writer boolean;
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
  IF p_operation NOT IN('timer_start','timer_stop') AND EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace AND v.state='active' AND v.device::text<>coalesce(p_body->>'_deeplog_device','')
    AND NOT (p_operation='update' AND p_body?'_deeplog_fields'
      AND p_body ?| ARRAY['description','project_id','tag_ids']
      AND (p_body-ARRAY['description','project_id','tag_ids','_deeplog_device','_deeplog_protection','_deeplog_writer','_deeplog_sequence','_deeplog_fields'])='{}'::jsonb
      AND EXISTS (SELECT 1 FROM tracking_private.pending_versions s WHERE s.id=v.id
       AND (s.snapshot->>'version')::bigint=v.version
       AND jsonb_typeof(s.snapshot->'base')='object' AND jsonb_typeof(s.snapshot->'value')='object'
       AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['description','project_id','tag_ids']) f
         WHERE p_body?f AND (NOT ((p_body->'_deeplog_fields')?f) OR s.snapshot->'base'->f IS DISTINCT FROM s.snapshot->'value'->f))))
    AND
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
   -- Compare only fields the caller intends to change. This check runs
   -- after idempotency replay and under the same row lock as the mutation.
   IF p_body?'_deeplog_fields' AND EXISTS (
    SELECT 1 FROM jsonb_each(p_body->'_deeplog_fields') f
    WHERE CASE WHEN f.key IN('start','stop') THEN
      date_trunc('milliseconds',(old_snapshot->>f.key)::timestamptz) IS DISTINCT FROM date_trunc('milliseconds',(f.value#>>'{}')::timestamptz)
     WHEN f.key='tag_ids' THEN NOT (old_snapshot->f.key @> f.value AND old_snapshot->f.key <@ f.value)
     ELSE old_snapshot->f.key IS DISTINCT FROM f.value END
   ) THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
   SELECT * INTO origin FROM tracking_private.entry_time_writers WHERE owner_id=p_owner AND entry_id=p_id;
   same_writer := origin.writer IS NOT NULL AND origin.device = p_body->>'_deeplog_device'
     AND origin.writer = p_body->>'_deeplog_writer'
     AND origin.sequence < coalesce((p_body->>'_deeplog_sequence')::bigint,0)
     AND date_trunc('milliseconds',origin.start_time) IS NOT DISTINCT FROM date_trunc('milliseconds',e.start_time)
     AND date_trunc('milliseconds',origin.stop_time) IS NOT DISTINCT FROM date_trunc('milliseconds',e.stop_time);
   IF origin.writer IS NOT NULL AND origin.writer=p_body->>'_deeplog_writer'
     AND origin.device=p_body->>'_deeplog_device' AND origin.sequence >= (p_body->>'_deeplog_sequence')::bigint THEN
     RAISE EXCEPTION 'Older timer edit';
   END IF;
   IF p_body?'_deeplog_expected' AND (
    date_trunc('milliseconds',e.start_time) IS DISTINCT FROM date_trunc('milliseconds',(p_body->'_deeplog_expected'->>'start')::timestamptz) OR
    date_trunc('milliseconds',e.stop_time) IS DISTINCT FROM date_trunc('milliseconds',(p_body->'_deeplog_expected'->>'stop')::timestamptz) OR
    (p_body->'_deeplog_expected'?'description' AND e.description IS DISTINCT FROM p_body->'_deeplog_expected'->>'description') OR
    (p_body->'_deeplog_expected'?'project_id' AND e.project_source_id IS DISTINCT FROM (p_body->'_deeplog_expected'->>'project_id')::bigint) OR
    (p_body->'_deeplog_expected'?'tag_ids' AND old_snapshot->'tag_ids' IS DISTINCT FROM p_body->'_deeplog_expected'->'tag_ids')
   ) AND NOT (coalesce(same_writer,false) AND
     ((p_body->'_deeplog_expected')-ARRAY['start','stop']::text[])='{}'::jsonb) THEN
     RAISE EXCEPTION 'Timer changed on another device' USING DETAIL=jsonb_build_object(
       'source',CASE WHEN origin.device IS NULL OR date_trunc('milliseconds',origin.start_time) IS DISTINCT FROM date_trunc('milliseconds',e.start_time) OR date_trunc('milliseconds',origin.stop_time) IS DISTINCT FROM date_trunc('milliseconds',e.stop_time) THEN 'unknown' WHEN origin.device IS DISTINCT FROM p_body->>'_deeplog_device' THEN 'other-device'
         WHEN origin.writer IS DISTINCT FROM p_body->>'_deeplog_writer' THEN 'other-session' ELSE 'same-session' END,
       'device',origin.device,'writer',origin.writer,'sequence',origin.sequence,'requestId',origin.request_id)::text;
   END IF;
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
  new_id:=e.legacy_id;answer:=tracking_private.entry_json(p_owner,new_id)||jsonb_build_object('revision',e.revision::text);desired:=answer;
  IF p_operation='create' OR p_operation='stop' OR p_operation='delete' OR p_body ?| ARRAY['start','stop','duration'] THEN
   INSERT INTO tracking_private.entry_time_writers(owner_id,entry_id,device,writer,sequence,request_id,start_time,stop_time)
   VALUES(p_owner,e.legacy_id,p_body->>'_deeplog_device',p_body->>'_deeplog_writer',
     (p_body->>'_deeplog_sequence')::bigint,p_key,e.start_time,e.stop_time)
   ON CONFLICT(owner_id,entry_id) DO UPDATE SET device=excluded.device,writer=excluded.writer,sequence=excluded.sequence,
     request_id=excluded.request_id,start_time=excluded.start_time,stop_time=excluded.stop_time;
  END IF;
  IF p_body->>'_deeplog_writer' IS NOT NULL THEN
   answer:=answer||jsonb_build_object('_deeplog_write',jsonb_build_object('device',p_body->>'_deeplog_device','writer',p_body->>'_deeplog_writer','sequence',(p_body->>'_deeplog_sequence')::bigint,'requestId',p_key));
  END IF;
  INSERT INTO tracking_private.entry_revisions(owner_id,entry_id,revision,payload) VALUES(p_owner,e.id,e.revision,answer);
 END IF;
 INSERT INTO tracking_private.sync_outbox(owner_id,entity_kind,local_id,operation,desired,before_snapshot,key,intent_sha256,reply,state,completed_at)
  VALUES(p_owner,p_kind,new_id,CASE WHEN p_operation='stop' THEN'update' ELSE p_operation END,desired,old_snapshot,p_key,intent,answer,CASE WHEN a.sync_enabled THEN'pending' ELSE'done' END,CASE WHEN a.sync_enabled THEN NULL ELSE now() END);
 RETURN answer;
END $$;

NOTIFY pgrst,'reload schema';

-- All reviewed alternatives change ownership together or none do. Reuse
-- the individual version checks, account lock and immutable handoff logic.
CREATE FUNCTION public.tracking_pending_batch(p_account text,p_device uuid,p_operation text,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item jsonb;result jsonb;
BEGIN
 IF p_operation NOT IN ('claim','discard') OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid pending choice'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  result:=public.tracking_pending_versions(p_account,p_device,p_operation,'[]',
    (item->>'id')::uuid,(item->>'version')::bigint,(item->>'newId')::uuid,(item->>'entryId')::bigint);
 END LOOP;
 RETURN result||'{"claimed":null}'::jsonb;
END $$;
REVOKE ALL ON FUNCTION public.tracking_pending_batch(text,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_pending_batch(text,uuid,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
