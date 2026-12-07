BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000081');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000081',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000081',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000081'; device text:='00000000-0000-4000-8000-000000000082';
 writer text:='00000000-0000-4000-8000-000000000083'; other_writer text:='00000000-0000-4000-8000-000000000084';
 first jsonb;second jsonb;third jsonb;current_row jsonb;result jsonb;rows jsonb;details text;before_revision bigint;own_body jsonb;
BEGIN
 first:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example A","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}','seed-a');
 second:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example B","start":"2026-01-01T11:00:00Z","stop":"2026-01-01T12:00:00Z"}','seed-b');
 third:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example C","start":"2026-01-01T12:00:00Z","stop":"2026-01-01T13:00:00Z"}','seed-c');
 own_body:=jsonb_build_object('_deeplog_device',device,'_deeplog_writer',writer,'_deeplog_sequence',1,'_deeplog_expected',jsonb_build_object('start',first->'start','stop',first->'stop'),'stop','2026-01-01T10:55:00Z');
 current_row:=public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body,'own-first');
 -- A later edit from this same session can follow an acknowledgement it missed.
 current_row:=public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body||'{"_deeplog_sequence":2,"stop":"2026-01-01T10:50:00Z"}','own-second');
 IF (current_row->>'stop')::timestamptz<>'2026-01-01T10:50:00Z'::timestamptz THEN RAISE EXCEPTION 'Newer own edit rejected'; END IF;
 -- An exact retry returns its original receipt, even after newer edits.
 result:=public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body,'own-first');
 IF (result->>'stop')::timestamptz<>'2026-01-01T10:55:00Z'::timestamptz THEN RAISE EXCEPTION 'Receipt was rewritten'; END IF;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body,'late-older');
  RAISE EXCEPTION 'Older request overwrote newer state' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Older timer edit' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body||jsonb_build_object('_deeplog_writer',other_writer,'_deeplog_sequence',3),'other-session');
  RAISE EXCEPTION 'Another tab bypassed conflict' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF;
  GET STACKED DIAGNOSTICS details=PG_EXCEPTION_DETAIL;
  IF details::jsonb->>'source'<>'other-session' THEN RAISE EXCEPTION 'Missing session attribution'; END IF;
 END;
 -- An unknown direct change cannot be mistaken for this session's own write.
 UPDATE public.time_entries SET stop_time='2026-01-01T10:49:00Z' WHERE owner_id=owner AND legacy_id=(first->>'id')::bigint;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(first->>'id')::bigint,37,own_body||'{"_deeplog_sequence":3}','unknown-change');
  RAISE EXCEPTION 'Unattributed change was overwritten' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF;
  GET STACKED DIAGNOSTICS details=PG_EXCEPTION_DETAIL;
  IF details::jsonb->>'source'<>'unknown' THEN RAISE EXCEPTION 'Unattributed write was misidentified'; END IF;
 END;
 -- The third row is stale. The first two changes and their receipts must roll back.
 rows:=jsonb_build_array(
  jsonb_build_object('id',second->'id','start',second->'start','stop','2026-01-01T11:55:00Z','_deeplog_expected',jsonb_build_object('start',second->'start','stop',second->'stop')),
  jsonb_build_object('id',third->'id','start','2026-01-01T11:55:00Z','stop',third->'stop','_deeplog_expected',jsonb_build_object('start',third->'start','stop',third->'stop')),
  jsonb_build_object('id',first->'id','start',first->'start','stop',first->'stop','_deeplog_expected',jsonb_build_object('start',first->'start','stop',first->'stop')));
 BEGIN
  PERFORM public.tracking_align_times(owner,37,rows,'rejected-alignment');
  RAISE EXCEPTION 'Stale alignment was accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF; END;
 IF tracking_private.entry_json(owner,(second->>'id')::bigint)<>second OR tracking_private.entry_json(owner,(third->>'id')::bigint)<>third THEN RAISE EXCEPTION 'Alignment partially applied'; END IF;
 IF EXISTS(SELECT 1 FROM tracking_private.sync_outbox WHERE owner_id=owner AND key LIKE 'rejected-alignment:%') THEN RAISE EXCEPTION 'Rolled back writes left receipts'; END IF;
 rows:=rows-2;
 result:=public.tracking_align_times(owner,37,rows,'accepted-alignment');
 IF jsonb_array_length(result)<>2 OR (result->0->>'stop')::timestamptz<>(result->1->>'start')::timestamptz THEN RAISE EXCEPTION 'Boundaries were not aligned'; END IF;
 IF public.tracking_align_times(owner,37,rows,'accepted-alignment')<>result THEN RAISE EXCEPTION 'Retry changed alignment'; END IF;
 BEGIN
  PERFORM public.tracking_align_times(owner,37,rows-1,'accepted-alignment');
  RAISE EXCEPTION 'Subset retry was accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Idempotency key conflict' THEN RAISE; END IF; END;
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.tracking_align_times('00000000-0000-4000-8000-000000000081',37,'[]','forbidden');RAISE EXCEPTION 'Browser bypassed API' USING ERRCODE='XX001';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'Ordered own writes, session attribution, atomic alignment and exact retry passed';
