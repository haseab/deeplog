-- Content-free worker health survives phone suspension and server redeployment.
CREATE TABLE public.collection_workers (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text NOT NULL CHECK(length(id) BETWEEN 1 AND 100),
  seen_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CHECK(state IN ('idle','processing','stopped','error')),
  phase integer CHECK(phase BETWEEN 0 AND 2),
  PRIMARY KEY(owner_id,id)
);
ALTER TABLE public.collection_workers ENABLE ROW LEVEL SECURITY;
CREATE POLICY collection_workers_owner_read ON public.collection_workers FOR SELECT TO authenticated
  USING(owner_id=(SELECT auth.uid()));
REVOKE ALL ON public.collection_workers FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.collection_workers TO authenticated;
GRANT ALL ON public.collection_workers TO service_role;

-- Native timeline reads stay bounded and use the existing owner/time indexes.
CREATE FUNCTION public.list_recording_timeline(
  p_limit integer DEFAULT 50,p_from timestamptz DEFAULT NULL,p_to timestamptz DEFAULT NULL,
  p_before_time timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL
) RETURNS TABLE(id text,title text,start_time timestamptz,end_time timestamptz,
  source text,is_starred boolean,preview text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE q text:='SELECT l.id,l.title,l.start_time,l.end_time,l.source,l.is_starred,left(coalesce(l.markdown,''''),320)
  FROM public.lifelogs l WHERE l.owner_id=(SELECT auth.uid())
  AND NOT (l.source=''pendant'' AND coalesce(l.markdown,'''')='''')';
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR (p_before_time IS NULL)<>(p_before_id IS NULL)
    OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>=p_to) THEN
    RAISE EXCEPTION 'Invalid timeline query' USING ERRCODE='22023';
  END IF;
  IF p_from IS NOT NULL THEN q:=q||' AND coalesce(l.end_time,l.start_time)>=$1'; END IF;
  IF p_to IS NOT NULL THEN q:=q||' AND l.start_time<$2'; END IF;
  IF p_before_time IS NOT NULL THEN q:=q||' AND (l.start_time,l.id)<($3,$4 COLLATE "C")'; END IF;
  q:=q||' ORDER BY l.start_time DESC,l.id DESC LIMIT $5';
  RETURN QUERY EXECUTE q USING p_from,p_to,p_before_time,p_before_id,p_limit;
END
$fn$;

CREATE FUNCTION public.collection_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT jsonb_build_object(
    'queued',count(*) FILTER(WHERE state='queued'),
    'processing',count(*) FILTER(WHERE state='processing'),
    'retry',count(*) FILTER(WHERE state='retry'),
    'failed',count(*) FILTER(WHERE state='failed'),
    'complete',count(*) FILTER(WHERE state='complete'),
    'needsReview',count(*) FILTER(WHERE state='complete' AND error_code='audio_needs_review'),
    'lastCompletedAt',max(completed_at),
    'oldestPendingAt',min(created_at) FILTER(WHERE state<>'complete'),
    'pendingSeconds',(SELECT coalesce(sum(greatest(0,extract(epoch FROM c.recorded_end-c.recorded_start))),0)
      FROM public.transcription_jobs j JOIN public.audio_chunks c ON c.owner_id=j.owner_id AND c.id=j.chunk_id
      WHERE j.owner_id=(SELECT auth.uid()) AND j.state<>'complete'),
    'workerAvailable',EXISTS(SELECT 1 FROM public.collection_workers w
      WHERE w.owner_id=(SELECT auth.uid()) AND w.state IN ('idle','processing') AND w.seen_at>now()-interval '90 seconds'),
    'workerSeenAt',(SELECT max(w.seen_at) FROM public.collection_workers w WHERE w.owner_id=(SELECT auth.uid())))
  FROM public.transcription_jobs WHERE owner_id=(SELECT auth.uid())
$fn$;

-- Rechecking an empty recognition result preserves source audio and prior payload revisions.
CREATE FUNCTION public.requeue_review_jobs(p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE changed integer;
BEGIN
  IF auth.uid() IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid review request' USING ERRCODE='22023';
  END IF;
  WITH candidates AS (
    SELECT id FROM public.transcription_jobs WHERE owner_id=(SELECT auth.uid())
      AND state='complete' AND error_code='audio_needs_review' ORDER BY created_at,id
      FOR UPDATE SKIP LOCKED LIMIT p_limit
  )
  UPDATE public.transcription_jobs j SET state='queued',run_after=now(),completed_at=NULL,error_code=NULL
    FROM candidates c WHERE j.owner_id=(SELECT auth.uid()) AND j.id=c.id;
  GET DIAGNOSTICS changed=ROW_COUNT;
  RETURN changed;
END
$fn$;

CREATE OR REPLACE FUNCTION public.finish_transcription_job(p_owner uuid,p_job uuid,p_lease uuid,p_text text,p_result jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE j public.transcription_jobs; c public.audio_chunks; l_id text; payload_id uuid;
BEGIN
  SELECT * INTO j FROM public.transcription_jobs WHERE owner_id=p_owner AND id=p_job FOR UPDATE;
  IF NOT FOUND OR j.state<>'processing' OR j.lease_id<>p_lease OR j.lease_expires_at<=now() THEN RETURN false; END IF;
  IF p_text IS NULL OR length(p_text)>1000000 THEN RAISE EXCEPTION 'Invalid transcript' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT c FROM public.audio_chunks WHERE owner_id=p_owner AND id=j.chunk_id;
  l_id:='capture:'||c.id::text;
  INSERT INTO limitless_private.source_payloads(owner_id,source,kind,source_id,revision,payload)
    VALUES(p_owner,'pendant-transcription','lifelogs',c.id::text,j.attempts::text,p_result)
    ON CONFLICT(owner_id,source,kind,source_id,revision) DO UPDATE SET payload=excluded.payload RETURNING id INTO payload_id;
  INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,updated_at,source,payload_id)
    VALUES(p_owner,l_id,'Pendant recording',p_text,c.recorded_start,c.recorded_end,now(),'pendant',payload_id)
    ON CONFLICT(owner_id,id) DO UPDATE SET
      markdown=excluded.markdown,payload_id=excluded.payload_id,updated_at=excluded.updated_at
      WHERE public.lifelogs.markdown IS NULL OR public.lifelogs.markdown='';
  IF p_text<>'' THEN
    INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,start_time,end_time,lifelog_start_time)
      VALUES(p_owner,l_id,'0',0,'blockquote',p_text,c.recorded_start,c.recorded_end,c.recorded_start)
      ON CONFLICT DO NOTHING;
  END IF;
  UPDATE public.audio_chunks SET transcribed_at=now() WHERE owner_id=p_owner AND id=c.id;
  UPDATE public.transcription_jobs SET state='complete',completed_at=now(),
    error_code=CASE WHEN p_result->>'needsReview'='true' THEN 'audio_needs_review' ELSE NULL END,lease_id=NULL,lease_expires_at=NULL
    WHERE owner_id=p_owner AND id=p_job;
  PERFORM limitless_private.advance_checkpoint(p_owner,c.pendant_id,c.stream_id);
  RETURN true;
END
$fn$;


-- Tag old empty audio recognitions for recovery without flagging diagnostic-only pages.
UPDATE public.transcription_jobs j SET error_code='audio_needs_review'
FROM public.audio_chunks c JOIN public.lifelogs l ON l.owner_id=c.owner_id AND l.id='capture:'||c.id::text
JOIN limitless_private.source_payloads p ON p.owner_id=l.owner_id AND p.id=l.payload_id
WHERE j.owner_id=c.owner_id AND j.chunk_id=c.id AND j.state='complete' AND coalesce(l.markdown,'')=''
  AND coalesce(p.payload->>'diagnosticOnly','false')<>'true';

REVOKE ALL ON FUNCTION public.list_recording_timeline(integer,timestamptz,timestamptz,timestamptz,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.collection_status() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.requeue_review_jobs(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_recording_timeline(integer,timestamptz,timestamptz,timestamptz,text),
  public.collection_status(),public.requeue_review_jobs(integer) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.finish_transcription_job(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_transcription_job(uuid,uuid,uuid,text,jsonb) TO service_role;

-- A conversation is read in one bounded request, rather than one HTTP call per transfer file.
CREATE FUNCTION public.read_timeline_transcript(
  p_ids text[],p_limit integer DEFAULT 500,p_after_time timestamptz DEFAULT NULL,
  p_after_id text DEFAULT NULL,p_after_ordinal integer DEFAULT NULL
) RETURNS TABLE(lifelog_id text,node_path text,ordinal integer,type text,content text,
  speaker_name text,start_time timestamptz,end_time timestamptz,lifelog_start_time timestamptz)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE q text:='SELECT s.lifelog_id,s.node_path,s.ordinal,s.type,s.content,
  s.speaker_name,s.start_time,s.end_time,s.lifelog_start_time FROM public.transcript_segments s
  WHERE s.owner_id=(SELECT auth.uid()) AND s.lifelog_id=ANY($1)';
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 200 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000
    OR num_nonnulls(p_after_time,p_after_id,p_after_ordinal) NOT IN (0,3)
    OR EXISTS(SELECT 1 FROM unnest(p_ids) id WHERE id IS NULL OR length(id) NOT BETWEEN 1 AND 2048) THEN
    RAISE EXCEPTION 'Invalid transcript request' USING ERRCODE='22023';
  END IF;
  IF p_after_time IS NOT NULL THEN
    q:=q||' AND (s.lifelog_start_time,s.lifelog_id,s.ordinal)>($2,$3 COLLATE "C",$4)';
  END IF;
  q:=q||' ORDER BY s.lifelog_start_time,s.lifelog_id,s.ordinal LIMIT $5';
  RETURN QUERY EXECUTE q USING p_ids,p_after_time,p_after_id,p_after_ordinal,p_limit;
END
$fn$;
REVOKE ALL ON FUNCTION public.read_timeline_transcript(text[],integer,timestamptz,text,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.read_timeline_transcript(text[],integer,timestamptz,text,integer) TO authenticated,service_role;

NOTIFY pgrst,'reload schema';
