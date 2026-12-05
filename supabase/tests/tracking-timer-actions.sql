BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000077');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000077',27,'UTC','{}',true,true);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000077',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000077'; device uuid:='00000000-0000-4000-8000-000000000071';
 foreign_device uuid:='00000000-0000-4000-8000-000000000072'; draft uuid:='00000000-0000-4000-8000-000000000073';
 original jsonb; first_action jsonb; second_action jsonb; replay jsonb; result jsonb; payload jsonb;
BEGIN
 original:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Earlier activity","start":"2026-01-01T10:00:00Z"}','seed');
 PERFORM public.tracking_protections('deeplog:'||owner||':27:37',foreign_device,'publish',jsonb_build_array(jsonb_build_object('id',draft,'device',foreign_device,'entryId',original->'id','version',1,'scope','timer','state','active')),1);
 payload:=jsonb_build_object('description','Fresh activity','_deeplog_device',device);
 first_action:=public.tracking_timer_action(owner,37,'start','2026-01-01T11:00:00Z',payload,'00000000-0000-4000-8000-000000000078');
 IF first_action->'stoppedEntry'->'id'<>original->'id' OR (first_action->'stoppedEntry'->>'stop')::timestamptz<>'2026-01-01T11:00:00Z' THEN RAISE EXCEPTION 'Action did not stop actual saved predecessor at tap time'; END IF;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=draft AND state='active') THEN RAISE EXCEPTION 'Foreign draft was lost'; END IF;
 second_action:=public.tracking_timer_action(owner,37,'start','2026-01-01T12:00:00Z',payload,'second-action');
 replay:=public.tracking_timer_action(owner,37,'start','2026-01-01T11:00:00Z',payload,'00000000-0000-4000-8000-000000000078');
 IF public.tracking_creation_receipt(owner,'00000000-0000-4000-8000-000000000078')->'entry_id'<>first_action->'createdEntry'->'id' THEN RAISE EXCEPTION 'Uncertain action cannot recover its saved identity'; END IF;
 IF replay<>first_action THEN RAISE EXCEPTION 'Action receipt changed'; END IF;
 IF (SELECT stop_time FROM public.time_entries WHERE owner_id=owner AND legacy_id=(second_action->'createdEntry'->>'id')::bigint) IS NOT NULL THEN RAISE EXCEPTION 'Retry stopped later timer'; END IF;
 BEGIN
  PERFORM public.tracking_timer_action(owner,37,'start','2026-01-01T11:00:01Z',payload,'00000000-0000-4000-8000-000000000078');
  RAISE EXCEPTION 'Action key reused with changed timestamp' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 -- The historical base retained on the other device no longer matches. It must
 -- not restore the old running state over the saved action boundary.
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(original->>'id')::bigint,37,jsonb_build_object('_deeplog_device',foreign_device,'_deeplog_protection',draft,'_deeplog_expected',jsonb_build_object('start',original->'start','stop',NULL),'stop',NULL),'stale-history');
  RAISE EXCEPTION 'Stale draft overwrote action boundary' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 result:=public.tracking_timer_action(owner,37,'start','2026-01-01T11:30:00Z',payload,'delayed-start');
 IF (result->'createdEntry'->>'stop')::timestamptz<>'2026-01-01T12:00:00Z' THEN RAISE EXCEPTION 'Delayed start replaced newer live state'; END IF;
 result:=public.tracking_timer_action(owner,37,'stop','2026-01-01T11:45:00Z',jsonb_build_object('_deeplog_device',device),'delayed-stop');
 IF result->'stoppedEntry'<>'null'::jsonb THEN RAISE EXCEPTION 'Delayed stop reached a newer timer'; END IF;
 result:=public.tracking_timer_action(owner,37,'stop','2026-01-01T13:00:00Z',jsonb_build_object('_deeplog_device',device),'stop-action');
 IF result->'stoppedEntry'->'id'<>second_action->'createdEntry'->'id' THEN RAISE EXCEPTION 'Stop action used stale browser identity'; END IF;
 IF (SELECT count(*) FROM tracking_private.timer_actions WHERE owner_id=owner)<>5 THEN RAISE EXCEPTION 'Wrong receipt count'; END IF;
 -- A stop acknowledged before a delayed start arrives still bounds its segment.
 result:=public.tracking_timer_action(owner,37,'start','2026-01-01T12:30:00Z',payload,'start-after-stop-response');
 IF (result->'createdEntry'->>'stop')::timestamptz<>'2026-01-01T13:00:00Z' THEN RAISE EXCEPTION 'Delayed start ignored saved stop action'; END IF;
 -- Creation failures roll the preceding stop back too.
 PERFORM public.tracking_timer_action(owner,37,'start','2026-01-01T14:00:00Z',payload,'running-again');
 BEGIN
  PERFORM public.tracking_timer_action(owner,37,'start','2026-01-01T15:00:00Z',payload||'{"project_id":999999}'::jsonb,'bad-project');
  RAISE EXCEPTION 'Invalid project accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 IF (SELECT count(*) FROM public.time_entries WHERE owner_id=owner AND stop_time IS NULL)<>1 THEN RAISE EXCEPTION 'Failed start stopped previous timer'; END IF;
END $$;
ROLLBACK;
