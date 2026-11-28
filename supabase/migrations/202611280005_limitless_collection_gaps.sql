-- Keep observed, unrecoverable flash ranges separate from verified checkpoints.
CREATE TABLE public.collection_gaps (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  pendant_id text NOT NULL,
  previous_stream_id uuid NOT NULL,
  next_stream_id uuid NOT NULL,
  first_missing_page bigint NOT NULL CHECK(first_missing_page>=0),
  last_missing_page bigint NOT NULL CHECK(last_missing_page>=first_missing_page AND last_missing_page<4294967295),
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL DEFAULT 'device_pages_released' CHECK(reason='device_pages_released'),
  PRIMARY KEY(owner_id,pendant_id,next_stream_id),
  FOREIGN KEY(owner_id,pendant_id,previous_stream_id)
    REFERENCES public.device_checkpoints(owner_id,pendant_id,stream_id),
  CHECK(previous_stream_id<>next_stream_id)
);
ALTER TABLE public.collection_gaps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.collection_gaps FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.collection_gaps TO authenticated;
GRANT ALL ON public.collection_gaps TO service_role;
CREATE POLICY own_collection_gaps ON public.collection_gaps
  FOR SELECT TO authenticated USING(owner_id=auth.uid());

CREATE FUNCTION public.record_collection_gap(
  p_owner uuid,p_pendant text,p_previous uuid,p_next uuid,
  p_first bigint,p_last bigint,p_observed timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d public.device_checkpoints; g public.collection_gaps;
BEGIN
  IF p_previous=p_next OR p_first<0 OR p_last<p_first OR p_last>=4294967295
     OR p_observed IS NULL OR p_observed>now()+interval '1 day' THEN
    RAISE EXCEPTION 'Invalid gap observation' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text||p_pendant||p_previous::text,42));
  INSERT INTO public.pendants(owner_id,id) VALUES(p_owner,p_pendant) ON CONFLICT DO NOTHING;
  -- A stream interrupted before its first upload still gets an explicit empty
  -- checkpoint. No data is marked durable, transcribed or acknowledged.
  INSERT INTO public.device_checkpoints(owner_id,pendant_id,stream_id,first_page)
    VALUES(p_owner,p_pendant,p_previous,p_first) ON CONFLICT DO NOTHING;
  SELECT * INTO d FROM public.device_checkpoints
    WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_previous FOR UPDATE;
  IF NOT FOUND OR p_first<>coalesce(d.durable_through_page+1,d.first_page) THEN
    RAISE EXCEPTION 'Gap does not follow the stored stream' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.collection_gaps(owner_id,pendant_id,previous_stream_id,next_stream_id,
    first_missing_page,last_missing_page,observed_at)
    VALUES(p_owner,p_pendant,p_previous,p_next,p_first,p_last,p_observed)
    ON CONFLICT DO NOTHING;
  SELECT * INTO STRICT g FROM public.collection_gaps
    WHERE owner_id=p_owner AND pendant_id=p_pendant AND next_stream_id=p_next;
  IF g.previous_stream_id<>p_previous OR g.first_missing_page<>p_first
    OR g.last_missing_page<>p_last OR g.observed_at<>p_observed THEN
    RAISE EXCEPTION 'Conflicting gap observation' USING ERRCODE='23505';
  END IF;
  -- Recording a gap never advances or modifies the previous checkpoint.
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.record_collection_gap(uuid,text,uuid,uuid,bigint,bigint,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_collection_gap(uuid,text,uuid,uuid,bigint,bigint,timestamptz)
  TO service_role;
NOTIFY pgrst,'reload schema';

