BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000081');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000081',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000081',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000081'; device text:='00000000-0000-4000-8000-000000000082';
 writer text:='00000000-0000-4000-8000-000000000083'; foreign_device uuid:='00000000-0000-4000-8000-000000000084';
 source jsonb; unrelated jsonb; split jsonb; started jsonb; combined jsonb; body jsonb; saved jsonb; reply jsonb; count_before bigint;
BEGIN
 source:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example activity","start":"2026-01-01T10:00:00Z","duration":-1}','seed-source');
 unrelated:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Unrelated activity","start":"2026-01-01T09:00:00Z","stop":"2026-01-01T09:30:00Z"}','seed-unrelated');
 PERFORM public.tracking_protections('deeplog:'||owner||':27:37',foreign_device,'publish',jsonb_build_array(jsonb_build_object('id','00000000-0000-4000-8000-000000000085','device',foreign_device,'entryId',unrelated->'id','version',1,'scope','timer','state','active')),1);
 -- An unrelated foreign timer-scope protection cannot block a running split.
 body:=jsonb_build_object('entryIds',jsonb_build_array(source->'id'),'offsetMinutes',5,'isReverse',false,'at','2026-01-01T10:10:00Z');
 split:=public.tracking_entry_transform(owner,37,'split','00000000-0000-4000-8000-000000000091',device,writer,body);
 IF (split->'updatedEntry'->>'stop')::timestamptz<>'2026-01-01T10:05:00Z'::timestamptz OR split->'createdEntry'->>'stop' IS NOT NULL THEN RAISE EXCEPTION 'Split boundaries were not preserved'; END IF;
 reply:=public.tracking_creation_receipt(owner,'00000000-0000-4000-8000-000000000091');
 IF reply->'entry_id'<>split->'createdEntry'->'id' THEN RAISE EXCEPTION 'Split receipt cannot recover child identity'; END IF;
 -- Lost responses replay exactly; no duplicate child and no second shortening.
 SELECT count(*) INTO count_before FROM public.time_entries WHERE owner_id=owner;
 IF public.tracking_entry_transform(owner,37,'split','00000000-0000-4000-8000-000000000091',device,writer,body)<>split THEN RAISE EXCEPTION 'Split receipt changed'; END IF;
 IF (SELECT count(*) FROM public.time_entries WHERE owner_id=owner)<>count_before THEN RAISE EXCEPTION 'Split replay duplicated a child'; END IF;
 -- Split -> new timer -> combine uses the acknowledged identities and tap times.
 started:=public.tracking_timer_action(owner,37,'start','2026-01-01T10:10:02Z',jsonb_build_object('description','Next activity','_deeplog_device',device,'_deeplog_writer',writer,'_deeplog_sequence',3),'00000000-0000-4000-8000-000000000092');
 IF (started->'stoppedEntry'->'_deeplog_write'->>'sequence')::bigint<>3 THEN RAISE EXCEPTION 'Timer stop lost operation order'; END IF;
 reply:=public.tracking_creation_receipt(owner,'00000000-0000-4000-8000-000000000092');
 IF reply->'entry_id'<>started->'createdEntry'->'id' THEN RAISE EXCEPTION 'Ordinary start receipt regressed'; END IF;
 body:=jsonb_build_object('entryIds',jsonb_build_array(started->'createdEntry'->'id',split->'createdEntry'->'id'),'reverse',false);
 combined:=public.tracking_entry_transform(owner,37,'combine','00000000-0000-4000-8000-000000000093',device,writer,body,4);
 IF combined->'updatedEntry'->'id'<>split->'createdEntry'->'id' OR combined->'updatedEntry'->>'stop' IS NOT NULL THEN RAISE EXCEPTION 'Combine lost running identity'; END IF;
 IF (SELECT count(*) FROM public.time_entries WHERE owner_id=owner AND stop_time IS NULL AND deleted_at IS NULL)<>1 THEN RAISE EXCEPTION 'Chain left duplicate running rows'; END IF;
 reply:=public.tracking_mutate(owner,'entry','update',(combined->'updatedEntry'->>'id')::bigint,37,jsonb_build_object('_deeplog_device',device,'_deeplog_writer',writer,'_deeplog_sequence',5,'start','2026-01-01T10:04:00Z'),'later-own-edit');
 IF public.tracking_entry_transform(owner,37,'combine','00000000-0000-4000-8000-000000000093',device,writer,body,6)<>combined THEN RAISE EXCEPTION 'Old combine receipt changed'; END IF;
 IF (SELECT sequence FROM tracking_private.entry_time_writers WHERE owner_id=owner AND entry_id=(reply->>'id')::bigint)<>5 THEN RAISE EXCEPTION 'Receipt replay replaced newer provenance'; END IF;
 -- Rejected splits change neither the source nor their operation receipts.
 saved:=tracking_private.entry_json(owner,(source->>'id')::bigint);
 BEGIN
  PERFORM public.tracking_entry_transform(owner,37,'split','00000000-0000-4000-8000-000000000094',device,writer,jsonb_build_object('entryIds',jsonb_build_array(source->'id'),'offsetMinutes',1000));
  RAISE EXCEPTION 'Outside split accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Split outside entry' THEN RAISE; END IF; END;
 IF tracking_private.entry_json(owner,(source->>'id')::bigint)<>saved THEN RAISE EXCEPTION 'Rejected split changed source'; END IF;
 IF EXISTS(SELECT 1 FROM tracking_private.entry_operations WHERE owner_id=owner AND key='00000000-0000-4000-8000-000000000094') THEN RAISE EXCEPTION 'Rejected operation left a receipt'; END IF;
 -- A combine verifies EVERY target before any deletion happens.
 BEGIN
  PERFORM public.tracking_entry_transform(owner,37,'combine','00000000-0000-4000-8000-000000000095',device,writer,jsonb_build_object('entryIds',jsonb_build_array(source->'id',123)));
  RAISE EXCEPTION 'Missing combine target accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Entry not found' THEN RAISE; END IF; END;
 IF tracking_private.entry_json(owner,(source->>'id')::bigint)<>saved THEN RAISE EXCEPTION 'Combine partially deleted its source'; END IF;
 -- Actual foreign protection on an input remains enforced.
 BEGIN
  PERFORM public.tracking_entry_transform(owner,37,'split','00000000-0000-4000-8000-000000000096',device,writer,jsonb_build_object('entryIds',jsonb_build_array(unrelated->'id'),'offsetMinutes',5));
  RAISE EXCEPTION 'Actual protected target accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Pending timer on another device' THEN RAISE; END IF; END;
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.tracking_entry_transform('00000000-0000-4000-8000-000000000081',37,'split','forbidden','00000000-0000-4000-8000-000000000082',NULL,'{}');RAISE EXCEPTION 'Browser bypassed API' USING ERRCODE='XX001';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'Atomic structural chain, scoped protection, replay and rollback passed';
