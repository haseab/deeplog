-- Durable import ledger and server-only collection transitions.
CREATE TABLE limitless_private.import_batches (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  archive_id text NOT NULL CHECK (archive_id ~ '^[0-9a-f]{64}$'),
  batch_no integer NOT NULL CHECK (batch_no >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  counts jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, archive_id, batch_no)
);
REVOKE ALL ON limitless_private.import_batches FROM PUBLIC, anon, authenticated;
GRANT ALL ON limitless_private.import_batches TO service_role;
ALTER TABLE public.device_checkpoints ADD CONSTRAINT acknowledgement_requires_transcript
  CHECK (acknowledged_through_page IS NULL OR
    (transcribed_through_page IS NOT NULL AND acknowledged_through_page <= transcribed_through_page));

CREATE FUNCTION limitless_private.advance_checkpoint(p_owner uuid, p_pendant text, p_stream uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $fn$
DECLARE d public.device_checkpoints; n public.audio_chunks;
BEGIN
  SELECT * INTO d FROM public.device_checkpoints WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  LOOP
    SELECT * INTO n FROM public.audio_chunks
      WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream
        AND first_page=coalesce(d.durable_through_page+1,d.first_page) AND uploaded_at IS NOT NULL;
    EXIT WHEN NOT FOUND;
    d.durable_through_page:=n.last_page;
  END LOOP;
  LOOP
    SELECT * INTO n FROM public.audio_chunks
      WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream
        AND first_page=coalesce(d.transcribed_through_page+1,d.first_page) AND transcribed_at IS NOT NULL;
    EXIT WHEN NOT FOUND;
    d.transcribed_through_page:=n.last_page;
  END LOOP;
  UPDATE public.device_checkpoints SET durable_through_page=d.durable_through_page,
    transcribed_through_page=d.transcribed_through_page,updated_at=now()
    WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream;
END
$fn$;

CREATE FUNCTION public.register_audio_chunk(
  p_owner uuid,p_pendant text,p_stream uuid,p_origin bigint,p_first bigint,p_last bigint,p_object text,
  p_sha text,p_size bigint,p_start timestamptz,p_end timestamptz
) RETURNS public.audio_chunks LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE c public.audio_chunks;
BEGIN
  IF length(p_pendant) NOT BETWEEN 1 AND 200 OR p_first<0 OR p_last<p_first OR p_last-p_first>95
    OR p_origin IS NULL OR p_origin<0 OR p_first<p_origin
    OR p_size NOT BETWEEN 1 AND 2097152 OR p_start IS NULL OR p_end IS NULL OR p_end<p_start
    OR p_object NOT LIKE p_owner::text || '/%' THEN
    RAISE EXCEPTION 'Invalid chunk metadata' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text||p_pendant||p_stream::text,42));
  SELECT * INTO c FROM public.audio_chunks
    WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream AND first_page=p_first AND last_page=p_last;
  IF FOUND THEN
    IF c.sha256<>p_sha OR c.byte_size<>p_size THEN RAISE EXCEPTION 'Conflicting page content' USING ERRCODE='23505'; END IF;
    RETURN c;
  END IF;
  IF EXISTS(SELECT 1 FROM public.audio_chunks WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream
    AND first_page<=p_last AND last_page>=p_first) THEN
    RAISE EXCEPTION 'Overlapping page ranges' USING ERRCODE='23505';
  END IF;
  INSERT INTO public.pendants(owner_id,id) VALUES(p_owner,p_pendant) ON CONFLICT DO NOTHING;
  INSERT INTO public.audio_chunks(owner_id,pendant_id,stream_id,first_page,last_page,object_key,sha256,byte_size,
    recorded_start,recorded_end,uploaded_at) VALUES(p_owner,p_pendant,p_stream,p_first,p_last,p_object,p_sha,p_size,p_start,p_end,now()) RETURNING * INTO c;
  INSERT INTO public.transcription_jobs(owner_id,chunk_id) VALUES(p_owner,c.id);
  INSERT INTO public.device_checkpoints(owner_id,pendant_id,stream_id,first_page) VALUES(p_owner,p_pendant,p_stream,p_origin)
    ON CONFLICT DO NOTHING;
  IF EXISTS(SELECT 1 FROM public.device_checkpoints WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream AND first_page<>p_origin) THEN
    RAISE EXCEPTION 'Stream origin differs' USING ERRCODE='23505';
  END IF;
  PERFORM limitless_private.advance_checkpoint(p_owner,p_pendant,p_stream);
  RETURN c;
END
$fn$;

CREATE FUNCTION public.claim_transcription_job(p_owner uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE j public.transcription_jobs; c public.audio_chunks;
BEGIN
  SELECT * INTO j FROM public.transcription_jobs
    WHERE owner_id=p_owner AND ((state IN ('queued','retry') AND run_after<=now()) OR
      (state='processing' AND lease_expires_at<now()))
    ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.transcription_jobs SET state='processing',attempts=attempts+1,lease_id=gen_random_uuid(),
    lease_expires_at=now()+interval '10 minutes',error_code=NULL WHERE owner_id=p_owner AND id=j.id RETURNING * INTO j;
  SELECT * INTO STRICT c FROM public.audio_chunks WHERE owner_id=p_owner AND id=j.chunk_id;
  RETURN jsonb_build_object('job',to_jsonb(j),'chunk',to_jsonb(c));
END
$fn$;

CREATE FUNCTION public.finish_transcription_job(p_owner uuid,p_job uuid,p_lease uuid,p_text text,p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE j public.transcription_jobs; c public.audio_chunks; l_id text; payload_id uuid;
BEGIN
  SELECT * INTO j FROM public.transcription_jobs WHERE owner_id=p_owner AND id=p_job FOR UPDATE;
  IF NOT FOUND OR j.state<>'processing' OR j.lease_id<>p_lease OR j.lease_expires_at<=now() THEN RETURN false; END IF;
  IF p_text IS NULL OR length(p_text)>1000000 THEN RAISE EXCEPTION 'Invalid transcript' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT c FROM public.audio_chunks WHERE owner_id=p_owner AND id=j.chunk_id;
  l_id:='capture:'||c.id::text;
  INSERT INTO limitless_private.source_payloads(owner_id,source,kind,source_id,revision,payload)
    VALUES(p_owner,'pendant-transcription','lifelogs',c.id::text,'1',p_result)
    ON CONFLICT(owner_id,source,kind,source_id,revision) DO UPDATE SET payload=excluded.payload RETURNING id INTO payload_id;
  INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,updated_at,source,payload_id)
    VALUES(p_owner,l_id,'Pendant recording',p_text,c.recorded_start,c.recorded_end,now(),'pendant',payload_id)
    ON CONFLICT(owner_id,id) DO NOTHING;
  IF p_text<>'' THEN
    INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,start_time,end_time,lifelog_start_time)
      VALUES(p_owner,l_id,'0',0,'blockquote',p_text,c.recorded_start,c.recorded_end,c.recorded_start)
      ON CONFLICT DO NOTHING;
  END IF;
  UPDATE public.audio_chunks SET transcribed_at=now() WHERE owner_id=p_owner AND id=c.id;
  UPDATE public.transcription_jobs SET state='complete',completed_at=now(),lease_id=NULL,lease_expires_at=NULL
    WHERE owner_id=p_owner AND id=p_job;
  PERFORM limitless_private.advance_checkpoint(p_owner,c.pendant_id,c.stream_id);
  RETURN true;
END
$fn$;

CREATE FUNCTION public.retry_transcription_job(p_owner uuid,p_job uuid,p_lease uuid,p_code text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  UPDATE public.transcription_jobs SET state='retry',error_code=left(p_code,80),
    run_after=now()+make_interval(secs=>least(1800,15*power(2,least(attempts,7)))::integer),
    lease_id=NULL,lease_expires_at=NULL
    WHERE owner_id=p_owner AND id=p_job AND state='processing' AND lease_id=p_lease;
  RETURN FOUND;
END
$fn$;

CREATE FUNCTION public.record_device_ack(p_owner uuid,p_pendant text,p_stream uuid,p_through bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  UPDATE public.device_checkpoints SET acknowledged_through_page=p_through,updated_at=now()
    WHERE owner_id=p_owner AND pendant_id=p_pendant AND stream_id=p_stream
      AND p_through<=transcribed_through_page
      AND p_through>=coalesce(acknowledged_through_page,first_page-1);
  RETURN FOUND;
END
$fn$;

DO $grants$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='public' AND p.proname IN ('register_audio_chunk','claim_transcription_job',
      'finish_transcription_job','retry_transcription_job','record_device_ack'))
      OR (n.nspname='limitless_private' AND p.proname='advance_checkpoint')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
  END LOOP;
END
$grants$;
NOTIFY pgrst,'reload schema';

