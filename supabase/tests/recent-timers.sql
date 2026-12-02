DO $$
DECLARE owner uuid:=gen_random_uuid();other_owner uuid:=gen_random_uuid();result jsonb;op jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(owner),(other_owner);
 INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
 VALUES(owner,-990001,'UTC','{}',true),(other_owner,-990002,'UTC','{}',true);
 op:=jsonb_build_object('id',gen_random_uuid(),'kind','seed','key','planning','timer',jsonb_build_object('id',1,'description','Planning','projectId',NULL,'tagIds','[]'::jsonb,'usageCount',7));
 result:=public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 IF (result->0->>'usageCount')::int<>7 THEN RAISE EXCEPTION 'Seed failed'; END IF;
 op:=jsonb_set(jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text)),'{kind}','"increment"');
 PERFORM public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 result:=public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 IF (result->0->>'usageCount')::int<>8 THEN RAISE EXCEPTION 'Retry counted twice'; END IF;
 op:=jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text));
 result:=public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 IF (result->0->>'usageCount')::int<>9 THEN RAISE EXCEPTION 'Second device increment lost'; END IF;
 result:=public.tracking_recent_timers_sync(other_owner,'[]');
 IF result<>'[]'::jsonb THEN RAISE EXCEPTION 'Owner isolation failed'; END IF;
 op:=jsonb_set(jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text)),'{kind}','"reset"');
 PERFORM public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 op:=jsonb_set(jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text)),'{kind}','"seed"');
 result:=public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 IF (result->0->>'usageCount')::int<>0 THEN RAISE EXCEPTION 'Stale import undid reset'; END IF;
 op:=jsonb_set(jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text)),'{kind}','"delete"');
 PERFORM public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 op:=jsonb_set(jsonb_set(op,'{id}',to_jsonb(gen_random_uuid()::text)),'{kind}','"seed"');
 result:=public.tracking_recent_timers_sync(owner,jsonb_build_array(op));
 IF result<>'[]'::jsonb THEN RAISE EXCEPTION 'Stale import resurrected deleted suggestion'; END IF;
 IF has_function_privilege('authenticated','public.tracking_recent_timers_sync(uuid,jsonb)','EXECUTE') OR has_function_privilege('anon','public.tracking_recent_timers_sync(uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'Public execution allowed'; END IF;
END $$;
SELECT 'Recent timer database checks passed (transaction rolled back)';
DO $$
DECLARE owner uuid:=gen_random_uuid();desktop uuid:=gen_random_uuid();phone uuid:=gen_random_uuid();result jsonb;revision bigint;op jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(owner);
 INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled) VALUES(owner,-990003,'UTC','{}',true);
 op:=jsonb_build_object('id',gen_random_uuid(),'kind','seed','key','planning','timer',jsonb_build_object('id',1,'description','Planning','projectId',NULL,'tagIds','[]'::jsonb,'usageCount',2));
 result:=public.tracking_recent_timers_exchange(owner,desktop,'website','desktop',jsonb_build_array(op),0);
 revision:=(result->'diagnostic'->>'revision')::bigint;
 IF (result->'diagnostic'->>'uploaded')::int<>1 OR revision<=0 THEN RAISE EXCEPTION 'Upload receipt missing'; END IF;
 result:=public.tracking_recent_timers_exchange(owner,phone,'bb','mobile','[]',0);
 IF (result->'diagnostic'->>'revision')::bigint<>revision OR jsonb_array_length(result->'timers')<>1 THEN RAISE EXCEPTION 'Cross-device download missing'; END IF;
 PERFORM public.tracking_recent_timers_exchange(owner,phone,'bb','mobile','[]',revision);
 IF (SELECT acknowledged_revision FROM tracking_private.recent_timer_devices WHERE owner_id=owner AND device_id=phone)<>revision THEN RAISE EXCEPTION 'Client acknowledgement missing'; END IF;
 DELETE FROM tracking_private.recent_timer_exchanges WHERE owner_id=owner;
 result:=public.tracking_recent_timers_exchange(owner,phone,'bb','mobile','[]',revision);
 IF (result->'diagnostic'->>'revision')::bigint<>revision THEN RAISE EXCEPTION 'Revision lost with log retention'; END IF;
 IF (public.tracking_recent_timer_diagnostics(owner)->'devices'->0) ? 'owner_id' THEN RAISE EXCEPTION 'Owner leaked in diagnostics'; END IF;
END $$;
