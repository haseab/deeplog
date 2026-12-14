-- Resolve one playback source in one owner-scoped query. Never fetch neighboring media here.
CREATE FUNCTION public.recording_audio_source(p_owner uuid,p_recording text,p_offset_samples integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 WITH recording AS (
  SELECT w.plan FROM public.lifelogs l
  JOIN public.continuous_transcription_windows w ON w.owner_id=l.owner_id
   AND w.id=regexp_replace(l.id,'^(window:|preview:short-lines:)','')
  WHERE l.owner_id=p_owner AND l.id=p_recording
   AND l.source IN ('pendant-continuous','pendant-preview')
   AND p_recording ~ '^(window:|preview:short-lines:)[a-f0-9]{64}$'
   AND p_offset_samples BETWEEN 0 AND 1455999
 ), spans AS (
  SELECT s.value,s.ordinality,
   coalesce(sum((s.value->>'toSample')::integer-(s.value->>'fromSample')::integer)
    OVER(ORDER BY s.ordinality ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::integer AS begin_sample
  FROM recording r CROSS JOIN LATERAL jsonb_array_elements(r.plan->'sourceSpans') WITH ORDINALITY s
 ), selected AS (
  SELECT value,begin_sample,begin_sample+(value->>'toSample')::integer-(value->>'fromSample')::integer AS end_sample
  FROM spans WHERE p_offset_samples>=begin_sample
   AND p_offset_samples<begin_sample+(value->>'toSample')::integer-(value->>'fromSample')::integer
  ORDER BY ordinality LIMIT 1
 ) SELECT jsonb_build_object(
  'chunk',jsonb_build_object('id',c.id,'object_key',c.object_key,'sha256',c.sha256,'byte_size',c.byte_size,
    'pendant_id',c.pendant_id,'stream_id',c.stream_id),
  'fromSample',(s.value->>'fromSample')::integer+p_offset_samples-s.begin_sample,
  'toSample',(s.value->>'toSample')::integer,'nextOffsetSamples',s.end_sample,
  'clockAnchors',coalesce((SELECT jsonb_agg(jsonb_build_object('run',a.run_id,'bootEpochMs',a.boot_epoch_ms))
    FROM public.device_clock_anchors a WHERE a.owner_id=p_owner AND a.pendant_id=c.pendant_id),'[]'::jsonb))
 FROM selected s JOIN public.audio_chunks c ON c.owner_id=p_owner AND c.id=(s.value->>'chunkId')::uuid;
$fn$;
REVOKE ALL ON FUNCTION public.recording_audio_source(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.recording_audio_source(uuid,text,integer) TO service_role;
NOTIFY pgrst,'reload schema';
