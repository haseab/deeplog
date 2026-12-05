BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000087');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000087',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000087',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000087';account text:='deeplog:'||owner||':27:37';
 device uuid:='00000000-0000-4000-8000-000000000081';draft uuid:='00000000-0000-4000-8000-000000000083';
 original jsonb;answer jsonb;later jsonb;selected jsonb;draft2 uuid:='00000000-0000-4000-8000-000000000084';desired jsonb:='{"description":"Local activity","start":"2026-01-01T10:00:00Z","stop":null}';
BEGIN
 original:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Current activity","start":"2026-01-01T11:00:00Z"}','seed');
 PERFORM public.tracking_protections(account,device,'publish',jsonb_build_array(jsonb_build_object('id',draft,'device',device,'entryId',NULL,'version',1,'scope','timer','state','active')),1);
 BEGIN
  PERFORM public.tracking_reconcile_timer(owner,NULL,37,desired,'stale',device,draft,NULL,'2026-01-01T12:00:00Z');
  RAISE EXCEPTION 'Stale current accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL;END;
 IF (SELECT stop_time FROM public.time_entries WHERE owner_id=owner AND legacy_id=(original->>'id')::bigint) IS NOT NULL THEN RAISE EXCEPTION 'Stale current was stopped';END IF;
 -- Applying the chosen timer fails after stopping current. Both changes roll back.
 BEGIN
  PERFORM public.tracking_reconcile_timer(owner,NULL,37,desired||'{"start":"invalid"}', 'invalid',device,draft,original,'2026-01-01T12:00:00Z');
  RAISE EXCEPTION 'Invalid replacement accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN invalid_datetime_format THEN NULL;END;
 IF (SELECT stop_time FROM public.time_entries WHERE owner_id=owner AND legacy_id=(original->>'id')::bigint) IS NOT NULL OR EXISTS(SELECT 1 FROM tracking_private.sync_outbox WHERE owner_id=owner AND key LIKE 'invalid%') THEN RAISE EXCEPTION 'Failed replacement partially applied';END IF;
 answer:=public.tracking_reconcile_timer(owner,NULL,37,desired,'switch',device,draft,original,'2026-01-01T12:00:00Z');
 IF answer->'createdEntry'->>'stop' IS NOT NULL OR (answer->'createdEntry'->>'start')::timestamptz<>'2026-01-01T10:00:00Z'::timestamptz THEN RAISE EXCEPTION 'Local timer not running with original start';END IF;
 IF (SELECT stop_time FROM public.time_entries WHERE owner_id=owner AND legacy_id=(original->>'id')::bigint)<>'2026-01-01T12:00:00Z'::timestamptz THEN RAISE EXCEPTION 'Current timer not stopped';END IF;
 -- A retry must not stop any timer started since the original successful switch.
 PERFORM public.tracking_mutate(owner,'entry','stop',(answer->'createdEntry'->>'id')::bigint,37,jsonb_build_object('stop','2026-01-01T12:30:00Z','_deeplog_device',device,'_deeplog_protection',draft),'end-local');
 later:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Later activity","start":"2026-01-01T13:00:00Z","stop":null}','later');
 PERFORM public.tracking_reconcile_timer(owner,NULL,37,desired,'switch',device,draft,original,'2026-01-01T12:00:00Z');
 IF (SELECT stop_time FROM public.time_entries WHERE owner_id=owner AND legacy_id=(later->>'id')::bigint) IS NOT NULL THEN RAISE EXCEPTION 'Retry stopped newer timer';END IF;
 BEGIN
  PERFORM public.tracking_reconcile_timer(owner,NULL,37,desired||'{"description":"Changed"}','switch',device,draft,original,'2026-01-01T12:00:00Z');
  RAISE EXCEPTION 'Reused key changed intent' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL;END;
 selected:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Completed local baseline","start":"2026-01-01T08:00:00Z","stop":"2026-01-01T09:00:00Z"}','completed-seed');
 PERFORM public.tracking_protections(account,device,'publish',jsonb_build_array(jsonb_build_object('id',draft2,'device',device,'entryId',selected->'id','version',1,'scope','timer','state','active')),2);
 answer:=public.tracking_reconcile_timer(owner,(selected->>'id')::bigint,37,desired||jsonb_build_object('_deeplog_expected',jsonb_build_object('start',selected->'start','stop',selected->'stop')),'existing-switch',device,draft2,later,'2026-01-01T14:00:00Z');
 IF answer->'createdEntry'->'id'<>selected->'id' OR answer->'createdEntry'->>'stop' IS NOT NULL THEN RAISE EXCEPTION 'Existing local entry did not become current';END IF;
 IF (SELECT count(*) FROM public.time_entries WHERE owner_id=owner AND stop_time IS NULL)<>1 THEN RAISE EXCEPTION 'Activation left multiple current timers';END IF;

END $$;
ROLLBACK;
SELECT 'Atomic activation, rollback, stale current and replay tests passed';
