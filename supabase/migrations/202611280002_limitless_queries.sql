-- Public readers use SECURITY INVOKER. Private search helpers enforce auth.uid()
-- explicitly so non-leakproof LIKE predicates can use GIN without an RLS barrier.
CREATE FUNCTION limitless_private.literal_pattern(p_literal text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = ''
AS $fn$
  SELECT '%' || replace(replace(replace(p_literal, '!', '!!'), '%', '!%'), '_', '!_') || '%'
$fn$;

CREATE FUNCTION limitless_private.validate_search(
  p_query text, p_from timestamptz, p_to timestamptz, p_lifelog_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = ''
AS $fn$
BEGIN
  IF p_query IS NULL OR char_length(p_query) NOT BETWEEN 1 AND 2048 THEN
    RAISE EXCEPTION 'Search text must contain 1 to 2048 characters' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from >= p_to THEN
    RAISE EXCEPTION 'The date range must have an increasing end' USING ERRCODE = '22023';
  END IF;
  -- LIKE patterns without extractable trigrams cannot be fast global searches.
  -- They remain literal searches, scoped to a record or at most 24 hours.
  IF p_query !~ '[[:alnum:]]{3}' AND p_lifelog_id IS NULL AND
    (p_from IS NULL OR p_to IS NULL OR p_to - p_from > interval '24 hours') THEN
    RAISE EXCEPTION 'Short or punctuation-only searches require a lifelog or a date range of at most 24 hours'
      USING ERRCODE = '22023';
  END IF;
END
$fn$;

CREATE FUNCTION public.list_lifelogs(
  p_limit integer DEFAULT 50,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_time timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL,
  p_starred_only boolean DEFAULT false
) RETURNS TABLE (
  id text, title text, start_time timestamptz, end_time timestamptz,
  updated_at timestamptz, is_starred boolean
) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
DECLARE q text := 'SELECT l.id,l.title,l.start_time,l.end_time,l.updated_at,l.is_starred
  FROM public.lifelogs l WHERE l.owner_id = (SELECT auth.uid())';
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Page size must be between 1 and 200' USING ERRCODE = '22023';
  END IF;
  IF (p_before_time IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'A cursor requires both time and ID' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL THEN q := q || ' AND l.start_time >= $1'; END IF;
  IF p_to IS NOT NULL THEN q := q || ' AND l.start_time < $2'; END IF;
  IF p_before_time IS NOT NULL THEN
    q := q || ' AND (l.start_time,l.id) < ($3,$4 COLLATE "C")';
  END IF;
  IF p_starred_only THEN q := q || ' AND l.is_starred'; END IF;
  q := q || ' ORDER BY l.start_time DESC,l.id DESC LIMIT $5';
  RETURN QUERY EXECUTE q USING p_from,p_to,p_before_time,p_before_id,p_limit;
END
$fn$;

CREATE FUNCTION limitless_private.search_transcript_segments(
  p_query text,
  p_limit integer DEFAULT 50,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_time timestamptz DEFAULT NULL,
  p_before_lifelog_id text DEFAULT NULL,
  p_before_ordinal integer DEFAULT NULL,
  p_lifelog_id text DEFAULT NULL
) RETURNS TABLE (
  lifelog_id text, node_path text, ordinal integer, type text, snippet text,
  speaker_name text, speaker_identifier text, start_time timestamptz,
  end_time timestamptz, start_offset_ms numeric, end_offset_ms numeric,
  lifelog_start_time timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE q text := 'SELECT s.lifelog_id,s.node_path,s.ordinal,s.type,
  substring(s.content FROM greatest(1,strpos(s.content,$8)-80) FOR char_length($8)+160),
  s.speaker_name,s.speaker_identifier,s.start_time,s.end_time,s.start_offset_ms,s.end_offset_ms,
  s.lifelog_start_time FROM public.transcript_segments s
  WHERE s.owner_id = (SELECT auth.uid()) AND s.content LIKE $1 ESCAPE ''!''';
BEGIN
  PERFORM limitless_private.validate_search(p_query,p_from,p_to,p_lifelog_id);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Search page size must be between 1 and 100' USING ERRCODE = '22023';
  END IF;
  IF num_nonnulls(p_before_time,p_before_lifelog_id,p_before_ordinal) NOT IN (0,3) THEN
    RAISE EXCEPTION 'A cursor requires time, lifelog ID, and ordinal' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL THEN q := q || ' AND s.lifelog_start_time >= $2'; END IF;
  IF p_to IS NOT NULL THEN q := q || ' AND s.lifelog_start_time < $3'; END IF;
  IF p_before_time IS NOT NULL THEN
    q := q || ' AND (s.lifelog_start_time,s.lifelog_id,s.ordinal) < ($4,$5 COLLATE "C",$6)';
  END IF;
  IF p_lifelog_id IS NOT NULL THEN q := q || ' AND s.lifelog_id = $9'; END IF;
  q := q || ' ORDER BY s.lifelog_start_time DESC,s.lifelog_id DESC,s.ordinal DESC LIMIT $7';
  -- EXECUTE plans the actual pattern/range each time, avoiding a generic plan
  -- that is good for a common word but bad for a rare phrase, or vice versa.
  RETURN QUERY EXECUTE q USING limitless_private.literal_pattern(p_query),
    p_from,p_to,p_before_time,p_before_lifelog_id,p_before_ordinal,p_limit,p_query,p_lifelog_id;
END
$fn$;

CREATE FUNCTION limitless_private.search_lifelogs(
  p_query text,
  p_limit integer DEFAULT 50,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_before_time timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL
) RETURNS TABLE (
  id text, title text, start_time timestamptz, end_time timestamptz,
  is_starred boolean, snippet text
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE q text := 'SELECT l.id,l.title,l.start_time,l.end_time,l.is_starred,
  CASE WHEN strpos(coalesce(l.markdown,''''),$7)>0
    THEN substring(l.markdown FROM greatest(1,strpos(l.markdown,$7)-80) FOR char_length($7)+160)
    ELSE left(coalesce(l.title,''''),240) END
  FROM public.lifelogs l WHERE l.owner_id = (SELECT auth.uid())
    AND (l.title LIKE $1 ESCAPE ''!'' OR l.markdown LIKE $1 ESCAPE ''!'')';
BEGIN
  PERFORM limitless_private.validate_search(p_query,p_from,p_to);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Search page size must be between 1 and 100' USING ERRCODE = '22023';
  END IF;
  IF (p_before_time IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'A cursor requires both time and ID' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NOT NULL THEN q := q || ' AND l.start_time >= $2'; END IF;
  IF p_to IS NOT NULL THEN q := q || ' AND l.start_time < $3'; END IF;
  IF p_before_time IS NOT NULL THEN
    q := q || ' AND (l.start_time,l.id) < ($4,$5 COLLATE "C")';
  END IF;
  q := q || ' ORDER BY l.start_time DESC,l.id DESC LIMIT $6';
  RETURN QUERY EXECUTE q USING limitless_private.literal_pattern(p_query),
    p_from,p_to,p_before_time,p_before_id,p_limit,p_query;
END
$fn$;

CREATE FUNCTION public.get_transcript_segments(
  p_lifelog_id text, p_after_ordinal integer DEFAULT -1, p_limit integer DEFAULT 200
) RETURNS SETOF public.transcript_segments
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_after_ordinal IS NULL THEN
    RAISE EXCEPTION 'Segment page size must be between 1 and 1000 and the cursor must be present'
      USING ERRCODE = '22023';
  END IF;
  RETURN QUERY SELECT s.* FROM public.transcript_segments s
    WHERE s.owner_id = (SELECT auth.uid()) AND s.lifelog_id = p_lifelog_id
      AND s.ordinal > p_after_ordinal
    ORDER BY s.ordinal LIMIT p_limit;
END
$fn$;

CREATE FUNCTION limitless_private.content_tree(
  p_owner uuid, p_lifelog_id text, p_parent text DEFAULT NULL
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
  SELECT coalesce(jsonb_agg(
    (s.extra_json - ARRAY['type','content','speakerName','speakerIdentifier',
      'startTime','endTime','startOffsetMs','endOffsetMs','children']) ||
    jsonb_strip_nulls(jsonb_build_object(
      'type',s.type,'content',s.content,'speakerName',s.speaker_name,
      'speakerIdentifier',s.speaker_identifier,'startTime',s.start_time,
      'endTime',s.end_time,'startOffsetMs',s.start_offset_ms,'endOffsetMs',s.end_offset_ms)) ||
    CASE WHEN EXISTS(SELECT 1 FROM public.transcript_segments c
      WHERE c.owner_id = p_owner AND c.lifelog_id = p_lifelog_id AND c.parent_path = s.node_path)
      THEN jsonb_build_object('children',limitless_private.content_tree(p_owner,p_lifelog_id,s.node_path))
      ELSE '{}'::jsonb END ORDER BY s.ordinal), '[]'::jsonb)
  FROM public.transcript_segments s
  WHERE s.owner_id = p_owner AND s.lifelog_id = p_lifelog_id
    AND s.parent_path IS NOT DISTINCT FROM p_parent
$fn$;

CREATE FUNCTION public.get_lifelog(
  p_id text, p_include_contents boolean DEFAULT true, p_include_markdown boolean DEFAULT true
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC'
AS $fn$
  SELECT
    (CASE WHEN jsonb_typeof(p.payload) = 'object' THEN p.payload ELSE '{}'::jsonb END -
      ARRAY['id','title','startTime','endTime','updatedAt','isStarred','contents','markdown']) ||
    jsonb_build_object('id',l.id,'title',l.title,'startTime',l.start_time,
      'endTime',l.end_time,'updatedAt',l.updated_at,'isStarred',l.is_starred) ||
    CASE WHEN p_include_markdown THEN jsonb_build_object('markdown',l.markdown) ELSE '{}'::jsonb END ||
    CASE WHEN p_include_contents THEN
      jsonb_build_object('contents',limitless_private.content_tree(l.owner_id,l.id))
      ELSE '{}'::jsonb END
  FROM public.lifelogs l LEFT JOIN limitless_private.source_payloads p
    ON p.owner_id = l.owner_id AND p.id = l.payload_id AND (p_include_contents OR p_include_markdown)
  WHERE l.owner_id = (SELECT auth.uid()) AND l.id = p_id
$fn$;


-- These wrappers are the exposed RPC surface. Neither accepts an owner ID.
CREATE FUNCTION public.search_transcript_segments(
  p_query text, p_limit integer DEFAULT 50, p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL, p_before_time timestamptz DEFAULT NULL,
  p_before_lifelog_id text DEFAULT NULL, p_before_ordinal integer DEFAULT NULL,
  p_lifelog_id text DEFAULT NULL
) RETURNS TABLE (
  lifelog_id text, node_path text, ordinal integer, type text, snippet text,
  speaker_name text, speaker_identifier text, start_time timestamptz,
  end_time timestamptz, start_offset_ms numeric, end_offset_ms numeric,
  lifelog_start_time timestamptz
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
 SELECT * FROM limitless_private.search_transcript_segments(p_query,p_limit,p_from,p_to,
   p_before_time,p_before_lifelog_id,p_before_ordinal,p_lifelog_id)
$fn$;
CREATE FUNCTION public.search_lifelogs(
  p_query text, p_limit integer DEFAULT 50, p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL, p_before_time timestamptz DEFAULT NULL,
  p_before_id text DEFAULT NULL
) RETURNS TABLE (
  id text, title text, start_time timestamptz, end_time timestamptz,
  is_starred boolean, snippet text
) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $fn$
 SELECT * FROM limitless_private.search_lifelogs(p_query,p_limit,p_from,p_to,p_before_time,p_before_id)
$fn$;

DO $grants$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='public' AND p.proname IN
      ('list_lifelogs','search_transcript_segments','search_lifelogs','get_transcript_segments','get_lifelog'))
      OR (n.nspname='limitless_private' AND p.proname IN
      ('literal_pattern','validate_search','content_tree','search_transcript_segments','search_lifelogs'))
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.signature);
  END LOOP;
END
$grants$;
NOTIFY pgrst, 'reload schema';
