-- Owner-scoped, content-free diagnostics. Private recognition payloads stay private.
CREATE FUNCTION public.collection_diagnostics() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT jsonb_build_object(
  'observedAt',now(),
  'oldestUnprocessedAudioAt',(SELECT min(recorded_start) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND transcribed_at IS NULL),
  'latestUploadedAudioAt',(SELECT max(recorded_end) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND uploaded_at IS NOT NULL),
  'latestProcessedAudioAt',(SELECT max(recorded_end) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND transcribed_at IS NOT NULL),
  'errorCode',CASE WHEN c.error_code ~ '^[a-z0-9_]{1,80}$' THEN c.error_code WHEN c.error_code IS NOT NULL THEN 'processing_error' END,
  'retryAt',CASE WHEN c.error_code IS NOT NULL THEN c.run_after END,
  'attempts',c.attempts)
 FROM (SELECT 1) singleton LEFT JOIN public.continuous_transcription_control c ON c.owner_id=(SELECT auth.uid())
 WHERE (SELECT auth.uid()) IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION public.collection_diagnostics() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.collection_diagnostics() TO authenticated;
