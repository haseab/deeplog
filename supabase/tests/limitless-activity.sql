BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000021');
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000021';
stream uuid:='00000000-0000-4000-8000-000000000022'; c public.audio_chunks; j jsonb;
BEGIN
 c:=public.register_audio_chunk(owner,'example-activity',stream,1,1,1,owner::text||'/one.json',
   repeat('a',64),1,now()-interval '100 seconds',now());
 UPDATE public.audio_chunks SET audio_seconds=2.5 WHERE owner_id=owner AND id=c.id;
 j:=public.claim_transcription_job(owner);
 PERFORM public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,
   'An example recording.', '{"needsReview":false}');
 -- Replay the same receipt and completion. No additional audio may be counted.
 UPDATE public.audio_chunks SET audio_seconds=2.5,transcribed_at=now() WHERE owner_id=owner AND id=c.id;
 IF (SELECT count(*) FROM public.collection_activity WHERE owner_id=owner)<>2 THEN RAISE EXCEPTION 'Replayed progress counted twice'; END IF;
 IF (SELECT processed_seconds FROM public.collection_totals WHERE owner_id=owner)<>2.5 THEN RAISE EXCEPTION 'Processed time used elapsed time or duplicate input'; END IF;
 UPDATE public.transcription_jobs SET error_code='audio_needs_review' WHERE owner_id=owner;
 c:=public.register_audio_chunk(owner,'example-activity',stream,1,2,2,owner::text||'/two.json',
   repeat('b',64),1,now()-interval '60 seconds',now());
 BEGIN
   UPDATE public.audio_chunks SET audio_seconds=100,transcribed_at=now() WHERE owner_id=owner AND id=c.id;
   RAISE EXCEPTION 'rollback_check';
 EXCEPTION WHEN raise_exception THEN NULL;
 END;
 IF (SELECT processed_seconds FROM public.collection_totals WHERE owner_id=owner)<>2.5 THEN RAISE EXCEPTION 'Uncommitted work appeared as progress'; END IF;
END $test$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000021',true);
SET LOCAL ROLE authenticated;
DO $test$
DECLARE a jsonb:=public.collection_activity_status(); s jsonb:=public.collection_status();
BEGIN
 IF (a->>'processedSeconds')::numeric<>2.5 OR (a->>'uploadedSeconds')::numeric<>2.5 THEN RAISE EXCEPTION 'Incorrect confirmed totals'; END IF;
 IF jsonb_array_length(a->'buckets')<>60 THEN RAISE EXCEPTION 'Activity did not return 60 ordered minutes'; END IF;
 IF (SELECT sum((v->>'processedSeconds')::numeric) FROM jsonb_array_elements(a->'buckets') v)<>2.5 THEN RAISE EXCEPTION 'Histogram did not reconcile with completion events'; END IF;
 IF s->>'pendingSeconds' IS NOT NULL THEN RAISE EXCEPTION 'Unknown pending duration was shown as zero'; END IF;
 IF public.requeue_review_jobs()<>1 THEN RAISE EXCEPTION 'Could not requeue review fixture'; END IF;
 IF (public.collection_activity_status()->>'processedSeconds')::numeric<>2.5 THEN RAISE EXCEPTION 'Recheck reduced prior confirmed progress'; END IF;
 BEGIN
   INSERT INTO public.collection_totals(owner_id,processed_seconds) VALUES(auth.uid(),999);
   RAISE EXCEPTION 'Client could fabricate processing progress';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
END $test$;
RESET ROLE;
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000021'; j jsonb;
BEGIN
 j:=public.claim_transcription_job(owner);
 PERFORM public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,
   'An example recording.', '{"needsReview":false}');
 IF (SELECT processed_seconds FROM public.collection_totals WHERE owner_id=owner)<>2.5 THEN RAISE EXCEPTION 'Recheck added duplicate audio'; END IF;
END $test$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000099',true);
SET LOCAL ROLE authenticated;
DO $test$
DECLARE a jsonb:=public.collection_activity_status();
BEGIN
 IF (a->>'processedSeconds')::numeric<>0 OR (a->>'uploadedSeconds')::numeric<>0 THEN RAISE EXCEPTION 'Another owner saw progress totals'; END IF;
 IF (SELECT sum((v->>'processedSeconds')::numeric) FROM jsonb_array_elements(a->'buckets') v)<>0 THEN RAISE EXCEPTION 'Activity graph leaked another owner'; END IF;
 IF EXISTS(SELECT 1 FROM public.collection_activity) THEN RAISE EXCEPTION 'Progress event RLS failed'; END IF;
END $test$;
RESET ROLE;
SELECT 'Audio duration, atomic progress, retry idempotency, histogram and owner isolation passed';
ROLLBACK;

