-- Only numeric operational measurements cross the owner-only diagnostics API.
CREATE INDEX continuous_windows_owner_completed_idx
 ON public.continuous_transcription_windows(owner_id,completed_at DESC);

CREATE OR REPLACE FUNCTION public.collection_diagnostics() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT jsonb_build_object(
  'observedAt',now(),
  'oldestUnprocessedAudioAt',(SELECT min(recorded_start) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND transcribed_at IS NULL),
  'latestUploadedAudioAt',(SELECT max(recorded_end) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND uploaded_at IS NOT NULL),
  'latestProcessedAudioAt',(SELECT max(recorded_end) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND transcribed_at IS NOT NULL),
  'errorCode',CASE WHEN c.error_code ~ '^[a-z0-9_]{1,80}$' THEN c.error_code WHEN c.error_code IS NOT NULL THEN 'processing_error' END,
  'retryAt',CASE WHEN c.error_code IS NOT NULL THEN c.run_after END,
  'attempts',c.attempts,
  'processedAudioSecondsLast15Minutes',(
   SELECT coalesce(sum(CASE WHEN (plan->>'hasNew')::boolean THEN
     greatest(0,(plan->>'seconds')::numeric-coalesce((plan->>'overlapSeconds')::numeric,0)) ELSE 0 END),0)
   FROM public.continuous_transcription_windows WHERE owner_id=(SELECT auth.uid()) AND completed_at>now()-interval '15 minutes'),
  'lastWindowCompletedAt',w.completed_at,
  'pipeline',(SELECT jsonb_object_agg(key,value) FROM jsonb_each(coalesce(w.result->'pipelineMetrics','{}'::jsonb))
    WHERE key IN ('concurrency','downloadMs','validationMs','decodeMs','providerMs','providerRequests','decodeCacheHit','recognitionCacheHits')
      AND jsonb_typeof(value)='number'))
 FROM (SELECT 1) singleton
 LEFT JOIN public.continuous_transcription_control c ON c.owner_id=(SELECT auth.uid())
 LEFT JOIN LATERAL (SELECT completed_at,result FROM public.continuous_transcription_windows
  WHERE owner_id=(SELECT auth.uid()) ORDER BY completed_at DESC,id DESC LIMIT 1) w ON true
 WHERE (SELECT auth.uid()) IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION public.collection_diagnostics() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.collection_diagnostics() TO authenticated;
