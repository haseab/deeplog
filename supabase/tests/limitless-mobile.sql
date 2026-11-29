BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000013');
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000013';
stream uuid:='00000000-0000-4000-8000-000000000014'; c public.audio_chunks; j jsonb;
BEGIN
 c:=public.register_audio_chunk(owner,'example-mobile',stream,1,1,2,owner::text||'/mobile.json',
   repeat('e',64),1,'2026-01-02T10:00:00Z','2026-01-02T10:00:10Z');
 j:=public.claim_transcription_job(owner);
 PERFORM public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,
   '', '{"needsReview":true,"diagnosticOnly":false}');
 IF NOT EXISTS(SELECT 1 FROM public.transcription_jobs WHERE owner_id=owner AND error_code='audio_needs_review') THEN
   RAISE EXCEPTION 'Empty recognition was falsely classified as verified speech';
 END IF;
END $test$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000013',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF (public.collection_status()->>'needsReview')::integer<>1 THEN RAISE EXCEPTION 'Missing review count'; END IF;
 IF EXISTS(SELECT 1 FROM public.list_recording_timeline()) THEN RAISE EXCEPTION 'Empty recognition cluttered the timeline'; END IF;
 IF public.requeue_review_jobs()<>1 THEN RAISE EXCEPTION 'Review could not be queued'; END IF;
END $test$;
RESET ROLE;
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000013'; j jsonb;
BEGIN
 j:=public.claim_transcription_job(owner);
 PERFORM public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,
   'The amber boat is ready.', '{"needsReview":false,"text":"The amber boat is ready."}');
 IF (SELECT count(*) FROM limitless_private.source_payloads WHERE owner_id=owner)<>2 THEN RAISE EXCEPTION 'Prior recognition payload was overwritten'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.lifelogs WHERE owner_id=owner AND markdown='The amber boat is ready.') THEN RAISE EXCEPTION 'Recovered text was not saved'; END IF;
END $test$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000013',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF (public.collection_status()->>'needsReview')::integer<>0 THEN RAISE EXCEPTION 'Review remained after successful recovery'; END IF;
 IF (SELECT count(*) FROM public.list_recording_timeline())<>1 THEN RAISE EXCEPTION 'Recovered recording missing from timeline'; END IF;
 IF (SELECT count(*) FROM public.read_timeline_transcript(ARRAY(SELECT id FROM public.list_recording_timeline())))<>1 THEN RAISE EXCEPTION 'Batched transcript retrieval failed'; END IF;
 IF (SELECT preview FROM public.list_recording_timeline())<>'The amber boat is ready.' THEN RAISE EXCEPTION 'Preview differs from saved text'; END IF;
END $test$;
RESET ROLE;
SELECT set_config('test.mobile_recording',(SELECT id FROM public.lifelogs WHERE owner_id='00000000-0000-4000-8000-000000000013' LIMIT 1),true);
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000099',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF (public.collection_status()->>'complete')::integer<>0 THEN RAISE EXCEPTION 'Processing counts leaked'; END IF;
 IF EXISTS(SELECT 1 FROM public.list_recording_timeline()) THEN RAISE EXCEPTION 'Timeline leaked'; END IF;
 IF EXISTS(SELECT 1 FROM public.read_timeline_transcript(ARRAY[current_setting('test.mobile_recording')])) THEN RAISE EXCEPTION 'Conversation transcript leaked'; END IF;

 IF public.requeue_review_jobs()<>0 THEN RAISE EXCEPTION 'Another owner changed review jobs'; END IF;
END $test$;
RESET ROLE;
SELECT 'Native timeline, empty-speech recovery, provenance and owner isolation passed';
ROLLBACK;
