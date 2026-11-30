BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000091'),('00000000-0000-4000-8000-000000000092');
INSERT INTO public.continuous_transcription_control(owner_id,error_code,attempts)
 VALUES('00000000-0000-4000-8000-000000000091','database_unavailable',2),
 ('00000000-0000-4000-8000-000000000092','private failure text',3);
DO $setup$ DECLARE owner uuid:='00000000-0000-4000-8000-000000000091'; stream uuid:='00000000-0000-4000-8000-000000000093'; BEGIN
 PERFORM public.register_audio_chunk(owner,'example-lag',stream,1,1,9,owner::text||'/earlier.json',repeat('e',64),1,'2026-01-01T01:00:00Z','2026-01-01T01:01:00Z');
 PERFORM public.register_audio_chunk(owner,'example-lag',stream,1,10,19,owner::text||'/later.json',repeat('f',64),1,'2026-01-01T02:00:00Z','2026-01-01T02:01:00Z');
 UPDATE public.audio_chunks SET transcribed_at=now() WHERE owner_id=owner AND first_page=10;
END $setup$;
INSERT INTO public.continuous_transcription_windows(owner_id,id,stream_key,plan,result,completed_at) VALUES
 ('00000000-0000-4000-8000-000000000091',repeat('1',64),'example-stream',
  '{"hasNew":true,"seconds":90,"overlapSeconds":10}',
  '{"text":"Example transcript excluded from diagnostics","pipelineMetrics":{"concurrency":2,"providerMs":123,"providerRequests":2,"downloadMs":"untrusted text","secret":"example-secret-excluded"}}',now()),
 ('00000000-0000-4000-8000-000000000091',repeat('2',64),'example-stream',
  '{"hasNew":false,"seconds":10,"overlapSeconds":10}','{}',now()-interval '1 second'),
 ('00000000-0000-4000-8000-000000000091',repeat('3',64),'example-stream',
  '{"hasNew":true,"seconds":90,"overlapSeconds":0}','{}',now()-interval '16 minutes'),
 ('00000000-0000-4000-8000-000000000092',repeat('4',64),'example-stream',
  '{"hasNew":true,"seconds":50,"overlapSeconds":0}','{"pipelineMetrics":{"concurrency":4}}',now());
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000091',true);
SET LOCAL ROLE authenticated;
DO $test$ DECLARE result jsonb; BEGIN
 result:=public.collection_diagnostics();
 IF (result->>'oldestUnprocessedAudioAt')::timestamptz<>'2026-01-01T01:00:00Z'::timestamptz THEN RAISE EXCEPTION 'Newer completion hid the earlier pending recording'; END IF;
 IF result->>'errorCode'<>'database_unavailable' OR (result->>'attempts')::int<>2 THEN
  RAISE EXCEPTION 'Owner did not receive their processing failure'; END IF;
 IF (result->>'processedAudioSecondsLast15Minutes')::numeric<>80 THEN
  RAISE EXCEPTION 'Rate counted overlap, finalized tail, old data or another owner'; END IF;
 IF (result->'pipeline'->>'concurrency')::int<>2 OR (result->'pipeline'->>'providerMs')::numeric<>123
  OR result->'pipeline' ? 'downloadMs' OR result->'pipeline' ? 'secret'
  OR result::text LIKE '%Example transcript%' OR result::text LIKE '%example-secret%' THEN
  RAISE EXCEPTION 'Pipeline metrics are not numeric, scoped and content-free'; END IF;
 IF result::text LIKE '%private failure text%'  OR result ? 'owner_id' OR result ? 'result' THEN
  RAISE EXCEPTION 'Private data escaped diagnostics'; END IF;
END $test$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000092',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF public.collection_diagnostics()->>'errorCode'<>'processing_error' THEN
  RAISE EXCEPTION 'Unstructured error was not sanitized'; END IF;
END $test$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 IF public.collection_diagnostics() IS NOT NULL THEN RAISE EXCEPTION 'Anonymous identity received diagnostics'; END IF;
END $test$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $test$ BEGIN
 BEGIN
  PERFORM public.collection_diagnostics();
  RAISE EXCEPTION 'Anonymous role could call diagnostics';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
ROLLBACK;
