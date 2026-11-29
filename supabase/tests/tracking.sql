BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000081'),('00000000-0000-4000-8000-000000000082');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile) VALUES('00000000-0000-4000-8000-000000000081',17,'UTC','{}');
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000081',31,'Example workspace','{}');
INSERT INTO public.time_entries(owner_id,legacy_id,toggl_id,workspace_source_id,user_source_id,description,description_sha256,start_time,stop_time,duration_ms,source_observed_at,source_local_date)
 SELECT '00000000-0000-4000-8000-000000000081',i,i,31,17,E'Example\nUnicode 界 '||repeat('x',3001),encode(sha256(convert_to(E'Example\nUnicode 界 '||repeat('x',3001),'UTF8')),'hex'),'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z',CASE i WHEN 1 THEN 0 ELSE 172800123 END,now(),'2026-01-01' FROM generate_series(1,2) i;
DO $$ BEGIN
 IF (SELECT sum(duration_ms) FROM public.time_entries)!=172800123 THEN RAISE EXCEPTION 'Duration precision failed'; END IF;
 IF (SELECT min(length(description)) FROM public.time_entries)<=3000 THEN RAISE EXCEPTION 'Description truncated'; END IF;
 BEGIN
  UPDATE public.time_entries SET description='altered';
  RAISE EXCEPTION 'Invalid hash accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000081',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM public.time_entries)!=2 THEN RAISE EXCEPTION 'Owner read failed'; END IF;
 BEGIN DELETE FROM public.time_entries; RAISE EXCEPTION 'Direct write allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000082',true);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.time_entries) THEN RAISE EXCEPTION 'Cross owner read allowed'; END IF;
 BEGIN SELECT count(*) FROM tracking_private.source_records; RAISE EXCEPTION 'Raw source exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN
 BEGIN SELECT count(*) FROM public.time_entries; RAISE EXCEPTION 'Anonymous read allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;

BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000084');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000084',19,'UTC','{}',true,true);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000084',33,'Example workspace','{}');
SET LOCAL ROLE service_role;
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000084';entry jsonb;again jsonb;project jsonb;tag jsonb;changed jsonb;body jsonb;data jsonb;total jsonb;
BEGIN
 project:=public.tracking_mutate(owner,'project','create',NULL,33,'{"name":"Example project"}','project-create');
 tag:=public.tracking_mutate(owner,'tag','create',NULL,33,'{"name":"Example tag"}','tag-create');
 body:=jsonb_build_object('description',E'Example\nUnicode 界','start','2026-01-01T00:00:00.125Z','duration',0,'project_id',project->'id','tag_ids',jsonb_build_array(tag->'id'));
 entry:=public.tracking_mutate(owner,'entry','create',NULL,33,body,'entry-create');
 again:=public.tracking_mutate(owner,'entry','create',NULL,33,body,'entry-create');
 IF entry<>again OR (SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=owner)<>3 THEN RAISE EXCEPTION 'Duplicate mutation was queued'; END IF;
 IF (entry->>'duration_ms')::bigint<>0 OR entry->'tag_ids'<>jsonb_build_array(tag->'id') THEN RAISE EXCEPTION 'Native fields changed'; END IF;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','create',NULL,33,body||'{"description":"different"}','entry-create');
  RAISE EXCEPTION 'Idempotency conflict accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 changed:=public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,33,'{"description":"Updated example"}','entry-update');
 IF (SELECT count(*) FROM tracking_private.entry_revisions WHERE owner_id=owner)<>2 THEN RAISE EXCEPTION 'Revisions not retained'; END IF;
 data:=public.tracking_analytics(owner,'{"period":{"from":"2026-01-01","to":"2026-01-01"},"filters":[{"operator":"and","conditions":[{"property":"description","operator":"contains","value":"UPDATED"}]}],"attributes":[{"property":"time_entry_id"},{"property":"duration"}],"pagination":{"page":1,"per_page":100}}');
 IF jsonb_array_length(data->'data_table')<>2 OR data->'data_table'->1->1<>'0'::jsonb THEN RAISE EXCEPTION 'Analytics fields or filters differ'; END IF;
 total:=public.tracking_analytics(owner,'{"period":{"from":"2026-01-01","to":"2026-01-01"},"aggregations":[{"function":"count","property":"time_entry_id"}]}');
 IF total->'data_json_row'->0->>'count_time_entry_id'<>'1' THEN RAISE EXCEPTION 'Analytics count differs'; END IF;
 PERFORM public.tracking_mutate(owner,'entry','delete',(entry->>'id')::bigint,33,'{}','entry-delete');
 IF (SELECT deleted_at IS NULL FROM public.time_entries WHERE owner_id=owner AND legacy_id=(entry->>'id')::bigint) THEN RAISE EXCEPTION 'Delete not retained'; END IF;
 IF (SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=owner)<>5 THEN RAISE EXCEPTION 'Outbox not atomic'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN
  PERFORM public.tracking_mutate('00000000-0000-4000-8000-000000000084','entry','create',NULL,33,'{}','unauthorized');
  RAISE EXCEPTION 'Direct mutation RPC allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
ROLLBACK;

-- The isolated database has no Vault extension; model only its decrypted read view.
BEGIN;
CREATE SCHEMA IF NOT EXISTS vault;
CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY,decrypted_secret text);
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000085');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000085',21,'UTC','{}',true,true);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000085',35,'Example workspace','{}');
INSERT INTO vault.decrypted_secrets VALUES('00000000-0000-4000-8000-000000000086','invented-test-session');
INSERT INTO tracking_private.sync_credentials(owner_id,secret_id,token_sha256) VALUES('00000000-0000-4000-8000-000000000085','00000000-0000-4000-8000-000000000086',repeat('0',64));
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000085';entry jsonb;job jsonb;nextjob jsonb;
BEGIN
 entry:=public.tracking_mutate(owner,'entry','create',NULL,35,'{"description":"Example queued entry","start":"2026-01-01T00:00:00Z","duration":0}','queue-create');
 PERFORM public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,35,'{"description":"Updated queue entry"}','queue-update');
 job:=public.tracking_sync_claim(owner);
 IF job->>'token'<>'invented-test-session' THEN RAISE EXCEPTION 'Vault binding missing'; END IF;
 IF public.tracking_sync_claim(owner) IS NOT NULL THEN RAISE EXCEPTION 'Concurrent worker leased another job'; END IF;
 IF NOT public.tracking_sync_dispatch(owner,(job->>'id')::uuid,(job->>'lease')::uuid) THEN RAISE EXCEPTION 'Dispatch lease failed'; END IF;
 BEGIN
  PERFORM public.tracking_sync_finish(owner,(job->>'id')::uuid,(job->>'lease')::uuid,'retry');
  RAISE EXCEPTION 'Dispatched write was replayable' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 UPDATE tracking_private.sync_outbox SET lease_until=now()-interval '1 second' WHERE id=(job->>'id')::uuid;
 IF public.tracking_sync_claim(owner) IS NOT NULL THEN RAISE EXCEPTION 'Uncertain write did not block queue'; END IF;
 IF (SELECT state FROM tracking_private.sync_outbox WHERE id=(job->>'id')::uuid)<>'attention' THEN RAISE EXCEPTION 'Lost acknowledgement was not flagged'; END IF;
 -- Simulate a separately verified remote acknowledgement, not an automatic write retry.
 UPDATE tracking_private.sync_outbox SET state='inflight',lease_id=(job->>'lease')::uuid WHERE id=(job->>'id')::uuid;
 IF NOT public.tracking_sync_finish(owner,(job->>'id')::uuid,(job->>'lease')::uuid,'done',NULL,'{"id":57}') THEN RAISE EXCEPTION 'Finish failed'; END IF;
 IF (SELECT toggl_id FROM public.time_entries WHERE owner_id=owner AND legacy_id=(entry->>'id')::bigint)<>57 THEN RAISE EXCEPTION 'Remote ID missing'; END IF;
 IF (SELECT legacy_id FROM public.time_entries WHERE owner_id=owner AND toggl_id=57)<>(entry->>'id')::bigint THEN RAISE EXCEPTION 'Local identity changed'; END IF;
 nextjob:=public.tracking_sync_claim(owner);
 IF nextjob->>'operation'<>'update' OR (nextjob->>'remote_id')::bigint<>57 THEN RAISE EXCEPTION 'Queue order or ID propagation failed'; END IF;
 IF public.tracking_sync_dispatch(owner,(nextjob->>'id')::uuid,gen_random_uuid()) THEN RAISE EXCEPTION 'Wrong lease dispatched'; END IF;
END $$;
ROLLBACK;
