-- Preserve recording links that refer to a time inside a longer recording.
CREATE FUNCTION public.list_recording_overlaps(
 p_from timestamptz,p_to timestamptz,p_limit integer DEFAULT 50,
 p_before_time timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL
) RETURNS TABLE(id text,title text,start_time timestamptz,end_time timestamptz,updated_at timestamptz,is_starred boolean)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
 IF p_from IS NULL OR p_to IS NULL OR p_from>=p_to OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100
   OR ((p_before_time IS NULL)<>(p_before_id IS NULL)) THEN RAISE EXCEPTION 'Invalid recording range' USING ERRCODE='22023'; END IF;
 RETURN QUERY SELECT l.id,l.title,l.start_time,l.end_time,l.updated_at,l.is_starred FROM public.lifelogs l
  WHERE l.owner_id=(SELECT auth.uid()) AND l.start_time<p_to AND coalesce(l.end_time,l.start_time)>=p_from
    AND (p_before_time IS NULL OR (l.start_time,l.id)<(p_before_time,p_before_id COLLATE "C"))
  ORDER BY l.start_time DESC,l.id DESC LIMIT p_limit;
END
$fn$;
CREATE FUNCTION public.transcript_time_cursor(p_lifelog_id text,p_at timestamptz)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 SELECT greatest(-1,coalesce(min(ordinal) FILTER(WHERE start_time>=p_at),max(ordinal),0)-6) FROM public.transcript_segments
 WHERE owner_id=(SELECT auth.uid()) AND lifelog_id=p_lifelog_id
$fn$;
REVOKE ALL ON FUNCTION public.list_recording_overlaps(timestamptz,timestamptz,integer,timestamptz,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.transcript_time_cursor(text,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_recording_overlaps(timestamptz,timestamptz,integer,timestamptz,text) TO authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.transcript_time_cursor(text,timestamptz) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';

