BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000003');
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000003';
stream uuid:='00000000-0000-4000-8000-000000000004'; c public.audio_chunks; j jsonb; d public.device_checkpoints; n integer;
BEGIN
 c:=public.register_audio_chunk(owner,'example-pendant',stream,0,64,95,owner::text||'/later.json',repeat('a',64),1,'2026-01-01T00:00:00Z','2026-01-01T00:00:20Z');
 SELECT * INTO d FROM public.device_checkpoints WHERE owner_id=owner;
 IF d.durable_through_page IS NOT NULL THEN RAISE EXCEPTION 'Out of order upload advanced through a gap'; END IF;
 c:=public.register_audio_chunk(owner,'example-pendant',stream,0,0,63,owner::text||'/first.json',repeat('b',64),1,'2026-01-01T00:00:00Z','2026-01-01T00:00:20Z');
 SELECT * INTO d FROM public.device_checkpoints WHERE owner_id=owner;
 IF d.durable_through_page<>95 THEN RAISE EXCEPTION 'Contiguous upload failed to advance'; END IF;
 j:=public.claim_transcription_job(owner);
 IF public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,gen_random_uuid(),'Example text','{}') THEN RAISE EXCEPTION 'Wrong lease accepted'; END IF;
 IF NOT public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,'Example later text','{}') THEN RAISE EXCEPTION 'Valid lease rejected'; END IF;
 IF public.record_device_ack(owner,'example-pendant',stream,95) THEN RAISE EXCEPTION 'Acknowledged untranscribed gap'; END IF;
 j:=public.claim_transcription_job(owner);
 IF NOT public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,'Example first text','{}') THEN RAISE EXCEPTION 'Valid first chunk rejected'; END IF;
 SELECT * INTO d FROM public.device_checkpoints WHERE owner_id=owner;
 IF d.transcribed_through_page<>95 THEN RAISE EXCEPTION 'Transcript checkpoint did not advance'; END IF;
 IF NOT public.record_device_ack(owner,'example-pendant',stream,94) THEN RAISE EXCEPTION 'Durable transcript ack rejected'; END IF;
 IF public.record_device_ack(owner,'example-pendant',stream,96) THEN RAISE EXCEPTION 'Ack exceeded transcript checkpoint'; END IF;
 BEGIN
  PERFORM public.register_audio_chunk(owner,'example-pendant',stream,0,0,63,owner::text||'/conflict.json',repeat('c',64),1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  RAISE EXCEPTION 'Conflicting content accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  PERFORM public.register_audio_chunk(owner,'example-pendant',stream,0,10,20,owner::text||'/overlap.json',repeat('c',64),1,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  RAISE EXCEPTION 'Overlapping pages accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;

 -- Observations create an audited boundary without certifying missing pages.
 PERFORM public.record_collection_gap(owner,'example-pendant',stream,
   '00000000-0000-4000-8000-000000000009',96,99,'2026-01-01T00:00:21Z');
 PERFORM public.record_collection_gap(owner,'example-pendant',stream,
   '00000000-0000-4000-8000-000000000009',96,99,'2026-01-01T00:00:21Z');
 SELECT count(*) INTO n FROM public.collection_gaps WHERE owner_id=owner;
 IF n<>1 THEN RAISE EXCEPTION 'Gap retry created a duplicate'; END IF;
 BEGIN
  PERFORM public.record_collection_gap(owner,'example-pendant',stream,
   '00000000-0000-4000-8000-000000000009',97,99,'2026-01-01T00:00:21Z');
  RAISE EXCEPTION 'Wrong gap origin accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM public.record_collection_gap(owner,'example-pendant',stream,
   '00000000-0000-4000-8000-000000000009',96,100,'2026-01-01T00:00:21Z');
  RAISE EXCEPTION 'Conflicting gap observation accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 c:=public.register_audio_chunk(owner,'example-pendant','00000000-0000-4000-8000-000000000009',
   100,100,101,owner::text||'/new-stream.json',repeat('d',64),1,'2026-01-01T00:00:22Z','2026-01-01T00:00:24Z');
 j:=public.claim_transcription_job(owner);
 IF NOT public.finish_transcription_job(owner,(j->'job'->>'id')::uuid,(j->'job'->>'lease_id')::uuid,
   'Example new stream text','{}') THEN RAISE EXCEPTION 'New stream transcript failed'; END IF;
 IF NOT public.record_device_ack(owner,'example-pendant','00000000-0000-4000-8000-000000000009',101)
   THEN RAISE EXCEPTION 'New stream did not acknowledge its verified pages'; END IF;
 SELECT * INTO d FROM public.device_checkpoints WHERE owner_id=owner AND stream_id=stream;
 IF d.transcribed_through_page IS DISTINCT FROM 95 OR d.acknowledged_through_page IS DISTINCT FROM 94
   THEN RAISE EXCEPTION 'New stream advanced the old checkpoint across its gap'; END IF;
 IF public.record_device_ack(owner,'example-pendant',stream,99)
   THEN RAISE EXCEPTION 'Missing pages were acknowledged'; END IF;
 PERFORM public.record_collection_gap(owner,'example-empty-pendant',
   '00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011',
   20,24,'2026-01-01T00:00:21Z');
 SELECT * INTO d FROM public.device_checkpoints
   WHERE owner_id=owner AND stream_id='00000000-0000-4000-8000-000000000010';
 IF d.first_page<>20 OR d.durable_through_page IS NOT NULL OR d.transcribed_through_page IS NOT NULL
   OR d.acknowledged_through_page IS NOT NULL THEN RAISE EXCEPTION 'Empty prior stream was falsely certified'; END IF;
 INSERT INTO public.device_clock_anchors(owner_id,pendant_id,stream_id,run_id,boot_epoch_ms,observed_page,source_chunk_id)
  VALUES(owner,'example-pendant',stream,7,1767225600000,4,
    (SELECT id FROM public.audio_chunks WHERE owner_id=owner AND stream_id=stream AND first_page=0));
 SELECT count(*) INTO n FROM public.lifelogs WHERE owner_id=owner;
 IF n<>3 THEN RAISE EXCEPTION 'Unexpected transcript recording count'; END IF;
END
$test$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.device_clock_anchors)<>1 THEN RAISE EXCEPTION 'Owner could not read clock anchor'; END IF;
 BEGIN
  DELETE FROM public.device_clock_anchors;
  RAISE EXCEPTION 'Client changed clock anchors';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF (SELECT count(*) FROM public.collection_gaps)<>2 THEN RAISE EXCEPTION 'Owner could not read gap observations'; END IF;
 BEGIN
  PERFORM public.record_collection_gap('00000000-0000-4000-8000-000000000003','example-pendant',
    '00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000009',
    96,99,'2026-01-01T00:00:21Z');
  RAISE EXCEPTION 'Client wrote a server-only gap';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM public.claim_transcription_job('00000000-0000-4000-8000-000000000003');
  RAISE EXCEPTION 'Client claimed a server-only job';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$test$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000099',true);
SET LOCAL ROLE authenticated;
DO $isolation$ BEGIN
 IF EXISTS(SELECT 1 FROM public.device_clock_anchors) THEN RAISE EXCEPTION 'Clock anchor leaked to another owner'; END IF;
 IF EXISTS(SELECT 1 FROM public.collection_gaps) THEN RAISE EXCEPTION 'Gap observations leaked to another owner'; END IF;
END $isolation$;
RESET ROLE;
SELECT 'Collection custody, idempotency, leases, gaps and access checks passed';
ROLLBACK;
