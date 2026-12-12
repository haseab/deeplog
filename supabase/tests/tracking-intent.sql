BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000077');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000077',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000077',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000077';
 k uuid:='00000000-0000-4000-8000-000000000071';
 other_key uuid:='00000000-0000-4000-8000-000000000072';
 live bigint; result jsonb;
BEGIN
 live:=(public.tracking_timer_action(owner,37,'start','2025-01-01T12:00Z','{}','newer')->'createdEntry'->>'id')::bigint;
 result:=public.tracking_timer_action(owner,37,'start','2025-01-01T11:00Z','{}',k::text);
 IF result IS DISTINCT FROM public.tracking_timer_action(owner,37,'start','2025-01-01T11:00Z','{}',k::text)
    OR public.tracking_creation_results(owner,37,ARRAY[k])->k::text->>'boundedStart' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'Missing delayed boundary'; END IF;
 BEGIN
   PERFORM public.tracking_mutate(owner,'entry','create',NULL,37,'{"start":"2025-01-01T11:00Z","stop":"2025-01-01T12:00Z"}',k||':apply');
   RAISE EXCEPTION 'Duplicate creation' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Idempotency key conflict' THEN RAISE; END IF; END;
 PERFORM public.tracking_mutate(owner,'entry','create',NULL,37,'{"start":"2025-01-01T08:00Z","stop":"2025-01-01T09:00Z"}',other_key||':1');
 BEGIN
   PERFORM public.tracking_timer_action(owner,37,'start','2025-01-01T13:00Z','{}',other_key::text);
   RAISE EXCEPTION 'Late original created twice' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Idempotency key conflict' THEN RAISE; END IF; END;
 BEGIN
   PERFORM public.tracking_timer_action(owner,37,'start','2025-01-01T12:00Z','{}','tie');
   RAISE EXCEPTION 'Ambiguous tie' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF; END;
 BEGIN
   PERFORM public.tracking_timer_action(owner,37,'stop',now()+interval '1 day','{}','skew');
   RAISE EXCEPTION 'Future stop' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Timer clock ahead' THEN RAISE; END IF; END;
 IF (SELECT array_agg(legacy_id) FROM public.time_entries WHERE owner_id=owner AND stop_time IS NULL)
   IS DISTINCT FROM ARRAY[live] THEN RAISE EXCEPTION 'Lost live timer'; END IF;
END $$;
ROLLBACK;
