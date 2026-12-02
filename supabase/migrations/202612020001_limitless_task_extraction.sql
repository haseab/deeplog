-- Discovery acknowledgements only. Extraction results and Todoist delivery state
-- remain in the persistent filesystem ledger.
CREATE TABLE limitless_private.task_extraction_receipts (
 owner_id uuid NOT NULL,
 lifelog_id text COLLATE "C" NOT NULL,
 acknowledged_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,lifelog_id),
 FOREIGN KEY(owner_id,lifelog_id) REFERENCES public.lifelogs(owner_id,id) ON DELETE CASCADE
);
ALTER TABLE limitless_private.task_extraction_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON limitless_private.task_extraction_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON limitless_private.task_extraction_receipts TO service_role;

CREATE FUNCTION public.list_task_extraction_sources(
 p_owner uuid,p_from timestamptz,p_to timestamptz DEFAULT NULL,p_limit integer DEFAULT 20
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE result jsonb;
BEGIN
 IF p_owner IS NULL OR p_from IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20
  OR (p_to IS NOT NULL AND p_from>=p_to) THEN
  RAISE EXCEPTION 'Invalid extraction range' USING ERRCODE='22023'; END IF;
 WITH pending AS MATERIALIZED (
  SELECT l.*,
   EXISTS(SELECT 1 FROM public.transcript_segments s WHERE s.owner_id=l.owner_id AND s.lifelog_id=l.id
    AND s.type='blockquote' AND nullif(btrim(s.content),'') IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM public.transcript_segments s WHERE s.owner_id=l.owner_id AND s.lifelog_id=l.id
    AND (s.extra_json @> '{"provisional":true}' OR s.extra_json @> '{"needsReview":true}')) AS ready
  FROM public.lifelogs l WHERE l.owner_id=p_owner AND l.start_time>=p_from
   AND (p_to IS NULL OR l.start_time<p_to)
   AND NOT EXISTS(SELECT 1 FROM limitless_private.task_extraction_receipts r
    WHERE r.owner_id=l.owner_id AND r.lifelog_id=l.id)
 ), batch AS (
  SELECT * FROM pending WHERE ready ORDER BY start_time,id LIMIT p_limit
 )
 SELECT jsonb_build_object(
  'remainingRecordings',(SELECT count(*) FROM pending),
  'waitingRecordings',(SELECT count(*) FROM pending WHERE NOT ready),
  'recordings',coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',l.id,'startTime',l.start_time,'endTime',l.end_time,
   'contents',(SELECT jsonb_agg(jsonb_build_object('type',s.type,'content',s.content,
    'startTime',s.start_time,'endTime',s.end_time) ORDER BY s.ordinal)
    FROM public.transcript_segments s WHERE s.owner_id=l.owner_id AND s.lifelog_id=l.id)
  ) ORDER BY l.start_time,l.id) FROM batch l),'[]'::jsonb)
 ) INTO result;
 RETURN result;
END $fn$;

CREATE FUNCTION public.acknowledge_task_extraction_sources(p_owner uuid,p_ids text[])
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
 IF p_owner IS NULL OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 20
  OR EXISTS(SELECT 1 FROM unnest(p_ids) AS requested(id) WHERE requested.id IS NULL OR NOT EXISTS(
   SELECT 1 FROM public.lifelogs l WHERE l.owner_id=p_owner AND l.id=requested.id)) THEN
  RAISE EXCEPTION 'Invalid extraction acknowledgement' USING ERRCODE='22023'; END IF;
 INSERT INTO limitless_private.task_extraction_receipts(owner_id,lifelog_id)
  SELECT p_owner,requested.id FROM unnest(p_ids) AS requested(id) ON CONFLICT DO NOTHING;
END $fn$;
REVOKE ALL ON FUNCTION public.list_task_extraction_sources(uuid,timestamptz,timestamptz,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.acknowledge_task_extraction_sources(uuid,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.list_task_extraction_sources(uuid,timestamptz,timestamptz,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.acknowledge_task_extraction_sources(uuid,text[]) TO service_role;
NOTIFY pgrst,'reload schema';
