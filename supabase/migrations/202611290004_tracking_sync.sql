-- A lease never authorizes a second dispatch after a write may have reached Toggl.
CREATE FUNCTION public.tracking_sync_claim(p_owner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE job tracking_private.sync_outbox;credential text;lease uuid:=gen_random_uuid();remote_id bigint;workspace bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,106));
 IF NOT EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled AND sync_enabled) THEN RETURN NULL; END IF;
 UPDATE tracking_private.sync_outbox SET state=CASE WHEN dispatched THEN 'attention' ELSE 'retry' END,
 error_code=CASE WHEN dispatched THEN 'acknowledgement_unknown' ELSE 'worker_interrupted' END,lease_id=NULL,lease_until=NULL
 WHERE owner_id=p_owner AND state='inflight' AND lease_until<now();
 SELECT * INTO job FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND state<>'done' ORDER BY seq LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR job.state IN('attention','inflight') OR job.next_attempt_at>now() THEN RETURN NULL; END IF;
 SELECT d.decrypted_secret INTO credential FROM tracking_private.sync_credentials c JOIN vault.decrypted_secrets d ON d.id=c.secret_id WHERE c.owner_id=p_owner;
 IF credential IS NULL THEN RETURN NULL; END IF;
 IF job.entity_kind='entry' THEN
  SELECT toggl_id,workspace_source_id INTO remote_id,workspace FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=job.local_id;
 ELSIF job.entity_kind='project' THEN
  SELECT (payload->>'remote_id')::bigint,workspace_source_id INTO remote_id,workspace FROM public.tracking_projects WHERE owner_id=p_owner AND source_id=job.local_id;
 ELSE
  SELECT (payload->>'remote_id')::bigint,workspace_source_id INTO remote_id,workspace FROM public.tracking_tags WHERE owner_id=p_owner AND source_id=job.local_id;
 END IF;
 UPDATE tracking_private.sync_outbox SET state='inflight',lease_id=lease,lease_until=now()+interval '2 minutes',attempts=attempts+1 WHERE id=job.id;
 RETURN jsonb_build_object('id',job.id,'lease',lease,'token',credential,'kind',job.entity_kind,'operation',job.operation,'local_id',job.local_id,'remote_id',remote_id,'workspace',workspace,'desired',job.desired,'before',job.before_snapshot,
 'projects',(SELECT coalesce(jsonb_object_agg(source_id::text,CASE WHEN payload->>'deeplog_native'='true' THEN (payload->>'remote_id')::bigint ELSE source_id END),'{}') FROM public.tracking_projects WHERE owner_id=p_owner),
 'tags',(SELECT coalesce(jsonb_object_agg(source_id::text,CASE WHEN payload->>'deeplog_native'='true' THEN (payload->>'remote_id')::bigint ELSE source_id END),'{}') FROM public.tracking_tags WHERE owner_id=p_owner));
END $$;
CREATE FUNCTION public.tracking_sync_dispatch(p_owner uuid,p_id uuid,p_lease uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE tracking_private.sync_outbox SET dispatched=true WHERE owner_id=p_owner AND id=p_id AND lease_id=p_lease AND state='inflight' AND lease_until>now() AND NOT dispatched;
 RETURN FOUND;
END $$;
CREATE FUNCTION public.tracking_sync_finish(p_owner uuid,p_id uuid,p_lease uuid,p_state text,p_error text DEFAULT NULL,p_remote jsonb DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE job tracking_private.sync_outbox;remote_id bigint;
BEGIN
 IF p_state NOT IN('done','retry','attention') OR (p_error IS NOT NULL AND p_error!~'^[a-z_]{1,64}$') THEN RAISE EXCEPTION 'Invalid sync result'; END IF;
 SELECT * INTO job FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND id=p_id AND lease_id=p_lease AND state='inflight' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_state='retry' AND job.dispatched THEN RAISE EXCEPTION 'Dispatched writes cannot be replayed'; END IF;
 IF p_state='done' AND job.operation='create' THEN
  remote_id:=(p_remote->>'id')::bigint;
  IF remote_id IS NULL OR remote_id<=0 THEN RAISE EXCEPTION 'Missing remote identity'; END IF;
  IF job.entity_kind='entry' THEN UPDATE public.time_entries SET toggl_id=remote_id WHERE owner_id=p_owner AND legacy_id=job.local_id;
  ELSIF job.entity_kind='project' THEN UPDATE public.tracking_projects SET payload=payload||jsonb_build_object('remote_id',remote_id) WHERE owner_id=p_owner AND source_id=job.local_id;
  ELSE UPDATE public.tracking_tags SET payload=payload||jsonb_build_object('remote_id',remote_id) WHERE owner_id=p_owner AND source_id=job.local_id; END IF;
 END IF;
 UPDATE tracking_private.sync_outbox SET state=p_state,error_code=p_error,remote_snapshot=p_remote,lease_id=NULL,lease_until=NULL,next_attempt_at=now()+interval '30 seconds',completed_at=CASE WHEN p_state='done' THEN now() END WHERE id=job.id;
 INSERT INTO public.tracking_worker_status(owner_id,state,error_code,last_completed_at) VALUES(p_owner,p_state,p_error,CASE WHEN p_state='done' THEN now() END)
 ON CONFLICT(owner_id) DO UPDATE SET state=excluded.state,error_code=excluded.error_code,updated_at=now(),last_completed_at=coalesce(excluded.last_completed_at,public.tracking_worker_status.last_completed_at);
 RETURN true;
END $$;
CREATE FUNCTION public.tracking_sync_status(p_owner uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('storage_enabled',a.storage_enabled,'sync_enabled',a.sync_enabled,'imported_at',a.imported_at,'source_watermark',a.source_watermark,
 'pending',(SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND state IN('pending','retry','inflight')),
 'attention',(SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND state='attention'),
 'synced',(SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND state='done'),
 'worker',(SELECT to_jsonb(s)-'owner_id' FROM public.tracking_worker_status s WHERE owner_id=p_owner))
 FROM public.tracking_accounts a WHERE owner_id=p_owner
$$;
CREATE FUNCTION public.tracking_sync_heartbeat(p_owner uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.tracking_worker_status(owner_id,state) VALUES(p_owner,'idle') ON CONFLICT(owner_id) DO UPDATE SET updated_at=now()
$$;
REVOKE ALL ON FUNCTION public.tracking_sync_claim(uuid),public.tracking_sync_dispatch(uuid,uuid,uuid),public.tracking_sync_finish(uuid,uuid,uuid,text,text,jsonb),public.tracking_sync_status(uuid),public.tracking_sync_heartbeat(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_sync_claim(uuid),public.tracking_sync_dispatch(uuid,uuid,uuid),public.tracking_sync_finish(uuid,uuid,uuid,text,text,jsonb),public.tracking_sync_status(uuid),public.tracking_sync_heartbeat(uuid) TO service_role;
NOTIFY pgrst,'reload schema';
