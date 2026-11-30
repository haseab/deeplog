BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000021');
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000021'; stream uuid:='00000000-0000-4000-8000-000000000022';
 c public.audio_chunks; lease uuid; p jsonb; r jsonb; n integer;
BEGIN
 c:=public.register_audio_chunk(owner,'example-pendant',stream,0,0,9,owner::text||'/source.json',repeat('d',64),1,'2026-01-01T00:00:00Z','2026-01-01T00:01:40Z');
 UPDATE public.audio_chunks SET audio_seconds=100 WHERE owner_id=owner;
 lease:=public.claim_continuous_transcription(owner);
 IF public.claim_transcription_job(owner) IS NOT NULL THEN RAISE EXCEPTION 'Legacy worker competed with continuous lease'; END IF;
 IF lease IS NULL OR public.claim_continuous_transcription(owner) IS NOT NULL THEN RAISE EXCEPTION 'Concurrent worker claimed owner'; END IF;
 IF public.save_continuous_recognition(owner,gen_random_uuid(),'example-request','{"text":"Example cached transcript"}') THEN
  RAISE EXCEPTION 'Wrong lease saved recognition'; END IF;
 IF NOT public.save_continuous_recognition(owner,lease,'example-request','{"text":"Example cached transcript"}') THEN
  RAISE EXCEPTION 'Valid recognition was not saved'; END IF;
 PERFORM public.save_continuous_recognition(owner,lease,'example-request','{"text":"Changed retry"}');
 IF (SELECT result->>'text' FROM public.continuous_transcription_recognitions WHERE owner_id=owner)<>'Example cached transcript'
  THEN RAISE EXCEPTION 'Retry replaced successful recognition'; END IF;
 p:=jsonb_build_object('id',repeat('a',64),'startMs',1767225600000,'endMs',1767225690000,'previousId',NULL,
  'final',false,'hasNew',true,'cursor',jsonb_build_object('chunkId',c.id,'sample',1280000),
  'sourceSpans',jsonb_build_array(jsonb_build_object('chunkId',c.id,'fromSample',0,'toSample',1440000)),
  'completeChunkIds','[]'::jsonb,'overlapSeconds',0);
 r:='{"text":"Example first window.","displayText":"Example first window."}';
 IF public.finish_continuous_transcription(owner,gen_random_uuid(),'example-stream',p,r) THEN RAISE EXCEPTION 'Wrong lease committed window'; END IF;
 -- A later recognition must not advance coverage before its predecessor.
 IF public.finish_continuous_transcription(owner,lease,'example-stream',
  p||jsonb_build_object('id',repeat('b',64),'previousId',repeat('a',64)),r) THEN
  RAISE EXCEPTION 'Out-of-order window committed'; END IF;
 IF public.record_device_ack(owner,'example-pendant',stream,9) THEN
  RAISE EXCEPTION 'Out-of-order result released unfinished source'; END IF;
 -- Caller cannot falsely acknowledge a partially covered source.
 BEGIN
  PERFORM public.finish_continuous_transcription(owner,lease,'example-stream',p||jsonb_build_object('completeChunkIds',jsonb_build_array(c.id)),r);
  RAISE EXCEPTION 'Partial source was acknowledged';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF EXISTS(SELECT 1 FROM public.continuous_transcription_windows WHERE owner_id=owner) THEN RAISE EXCEPTION 'Failed transaction saved partial window'; END IF;
 IF NOT public.finish_continuous_transcription(owner,lease,'example-stream',p,r) THEN RAISE EXCEPTION 'Window commit rejected'; END IF;
 IF NOT public.finish_continuous_transcription(owner,lease,'example-stream',p,r) THEN RAISE EXCEPTION 'Idempotent commit rejected'; END IF;
 SELECT count(*) INTO n FROM public.lifelogs WHERE owner_id=owner;
 IF n<>1 THEN RAISE EXCEPTION 'Replay duplicated transcript'; END IF;
 IF public.record_device_ack(owner,'example-pendant',stream,9) THEN RAISE EXCEPTION 'Unfinished source acknowledged'; END IF;
 IF NOT (SELECT (extra_json->>'provisional')::boolean FROM public.transcript_segments WHERE owner_id=owner) THEN RAISE EXCEPTION 'Tail not provisional'; END IF;
 p:=p||jsonb_build_object('id',repeat('b',64),'startMs',1767225680000,'endMs',1767225700000,'previousId',repeat('a',64),
  'final',true,'cursor',NULL,'sourceSpans',jsonb_build_array(jsonb_build_object('chunkId',c.id,'fromSample',1280000,'toSample',1600000)),
  'completeChunkIds',jsonb_build_array(c.id),'overlapSeconds',10);
 IF NOT public.finish_continuous_transcription(owner,lease,'example-stream',p,'{"text":"Example tail.","displayText":"Example tail."}') THEN RAISE EXCEPTION 'Tail rejected'; END IF;
 IF NOT public.record_device_ack(owner,'example-pendant',stream,9) THEN RAISE EXCEPTION 'Completed source could not be acknowledged'; END IF;
 IF EXISTS(SELECT 1 FROM public.transcript_segments WHERE owner_id=owner AND (extra_json->>'provisional')::boolean) THEN RAISE EXCEPTION 'Final tail still provisional'; END IF;
 PERFORM public.release_continuous_transcription(owner,lease,'provider_request_failed');
 IF public.claim_continuous_transcription(owner) IS NOT NULL THEN RAISE EXCEPTION 'Backoff bypassed'; END IF;
END $test$;
INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,source)
 VALUES('00000000-0000-4000-8000-000000000021','capture:example-empty','Pendant recording','','2026-01-02T00:00:00Z','2026-01-02T00:00:01Z','pendant');
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000021',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF EXISTS(SELECT 1 FROM public.list_history_recordings(50) WHERE id='capture:example-empty') THEN RAISE EXCEPTION 'Empty card escaped history filter'; END IF;
 IF (SELECT count(*) FROM public.list_history_recordings(50))<>2 THEN RAISE EXCEPTION 'History lost recognized windows'; END IF;
 BEGIN
  PERFORM public.claim_continuous_transcription('00000000-0000-4000-8000-000000000021');
  RAISE EXCEPTION 'Browser claimed work';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM * FROM public.continuous_transcription_recognitions;
  RAISE EXCEPTION 'Browser read private recognitions';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
ROLLBACK;
