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
 SELECT count(*) INTO n FROM public.lifelogs WHERE owner_id=owner;
 IF n<>2 THEN RAISE EXCEPTION 'Unexpected transcript recording count'; END IF;
END
$test$;
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
 BEGIN
  PERFORM public.claim_transcription_job('00000000-0000-4000-8000-000000000003');
  RAISE EXCEPTION 'Client claimed a server-only job';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$test$;
RESET ROLE;
SELECT 'Collection custody, idempotency, leases, gaps and access checks passed';
ROLLBACK;
