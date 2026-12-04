-- Private, immutable proofs from checksum-verified source objects. Page numbers
-- and time ranges alone are never sufficient evidence of duplicate recordings.
CREATE INDEX audio_chunks_replay_candidates_idx ON public.audio_chunks(owner_id,pendant_id,first_page,last_page) WHERE transcribed_at IS NOT NULL;
CREATE TABLE public.audio_page_fingerprints (
 owner_id uuid NOT NULL,
 chunk_id uuid NOT NULL,
 page bigint NOT NULL CHECK(page>=0),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 PRIMARY KEY(owner_id,chunk_id,page),
 FOREIGN KEY(owner_id,chunk_id) REFERENCES public.audio_chunks(owner_id,id)
);
CREATE INDEX audio_page_match_idx ON public.audio_page_fingerprints(owner_id,page,sha256);
CREATE TABLE public.reused_audio_pages (
 owner_id uuid NOT NULL,
 chunk_id uuid NOT NULL,
 page bigint NOT NULL,
 source_chunk_id uuid NOT NULL,
 reused_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,chunk_id,page),
 CHECK(chunk_id<>source_chunk_id),
 FOREIGN KEY(owner_id,chunk_id,page) REFERENCES public.audio_page_fingerprints(owner_id,chunk_id,page),
 FOREIGN KEY(owner_id,source_chunk_id,page) REFERENCES public.audio_page_fingerprints(owner_id,chunk_id,page)
);
ALTER TABLE public.audio_page_fingerprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reused_audio_pages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audio_page_fingerprints,public.reused_audio_pages FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.audio_page_fingerprints,public.reused_audio_pages TO service_role;

CREATE FUNCTION public.register_audio_page_fingerprints(p_owner uuid,p_chunk uuid,p_sha text,p_pages jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE c public.audio_chunks;
BEGIN
 SELECT * INTO c FROM public.audio_chunks WHERE owner_id=p_owner AND id=p_chunk FOR UPDATE;
 IF NOT FOUND OR p_sha IS DISTINCT FROM c.sha256 OR jsonb_typeof(p_pages) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_pages)<>c.last_page-c.first_page+1 THEN
  RAISE EXCEPTION 'Invalid source fingerprints' USING ERRCODE='22023'; END IF;
 IF (SELECT count(DISTINCT (p->>'page')::bigint) FROM jsonb_array_elements(p_pages) p)<>c.last_page-c.first_page+1
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_pages) p WHERE (p->>'page')::bigint NOT BETWEEN c.first_page AND c.last_page
   OR p->>'page' IS NULL OR p->>'sha256' IS NULL OR p->>'sha256' !~ '^[a-f0-9]{64}$') THEN
  RAISE EXCEPTION 'Invalid source page range' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_pages) p JOIN public.audio_page_fingerprints f
  ON f.owner_id=p_owner AND f.chunk_id=p_chunk AND f.page=(p->>'page')::bigint WHERE f.sha256<>p->>'sha256') THEN
  RAISE EXCEPTION 'Conflicting source fingerprints' USING ERRCODE='23505'; END IF;
 INSERT INTO public.audio_page_fingerprints(owner_id,chunk_id,page,sha256)
  SELECT p_owner,p_chunk,(p->>'page')::bigint,p->>'sha256' FROM jsonb_array_elements(p_pages) p ON CONFLICT DO NOTHING;
 RETURN true;
END $fn$;

CREATE FUNCTION public.reuse_audio_transcription(p_owner uuid,p_lease uuid,p_chunk uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE c public.audio_chunks; matches jsonb;
BEGIN
 PERFORM 1 FROM public.continuous_transcription_control WHERE owner_id=p_owner AND lease_id=p_lease
  AND lease_expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO c FROM public.audio_chunks WHERE owner_id=p_owner AND id=p_chunk FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF c.transcribed_at IS NOT NULL THEN
  RETURN EXISTS(SELECT 1 FROM public.reused_audio_pages WHERE owner_id=p_owner AND chunk_id=p_chunk);
 END IF;
 -- Do not abandon a provisional window or a partially recognized source.
 IF EXISTS(SELECT 1 FROM public.continuous_transcription_streams WHERE owner_id=p_owner
  AND stream_key=c.pendant_id||':'||c.stream_id::text AND (cursor_json IS NOT NULL OR previous_window_id IS NOT NULL)) THEN RETURN false; END IF;
 SELECT jsonb_agg(jsonb_build_object('page',f.page,'source',prior.chunk_id)) INTO matches
 FROM public.audio_page_fingerprints f
 CROSS JOIN LATERAL (
  SELECT p.chunk_id FROM public.audio_page_fingerprints p
  JOIN public.audio_chunks a ON a.owner_id=p.owner_id AND a.id=p.chunk_id
  JOIN public.transcription_jobs j ON j.owner_id=a.owner_id AND j.chunk_id=a.id
  WHERE p.owner_id=p_owner AND p.page=f.page AND p.sha256=f.sha256 AND p.chunk_id<>p_chunk
   AND a.pendant_id=c.pendant_id AND a.stream_id<>c.stream_id AND a.transcribed_at IS NOT NULL
   AND j.state='complete' AND j.error_code IS NULL
  ORDER BY a.transcribed_at,p.chunk_id LIMIT 1
 ) prior
 WHERE f.owner_id=p_owner AND f.chunk_id=p_chunk;
 IF matches IS NULL OR jsonb_array_length(matches)<>c.last_page-c.first_page+1 THEN RETURN false; END IF;
 -- Provenance, completion and contiguous checkpoint advance are one transaction.
 -- No new transcript or recognition is created for an existing covered source.
 INSERT INTO public.reused_audio_pages(owner_id,chunk_id,page,source_chunk_id)
  SELECT p_owner,p_chunk,(m->>'page')::bigint,(m->>'source')::uuid FROM jsonb_array_elements(matches) m;
 UPDATE public.audio_chunks SET transcribed_at=now() WHERE owner_id=p_owner AND id=p_chunk;
 UPDATE public.transcription_jobs SET state='complete',completed_at=now(),lease_id=NULL,lease_expires_at=NULL,error_code=NULL
  WHERE owner_id=p_owner AND chunk_id=p_chunk;
 PERFORM limitless_private.advance_checkpoint(p_owner,c.pendant_id,c.stream_id);
 RETURN true;
END $fn$;
REVOKE ALL ON FUNCTION public.register_audio_page_fingerprints(uuid,uuid,text,jsonb),public.reuse_audio_transcription(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.register_audio_page_fingerprints(uuid,uuid,text,jsonb),public.reuse_audio_transcription(uuid,uuid,uuid) TO service_role;

-- Reusing old recognition is coverage recovery, not newly processed audio.
CREATE OR REPLACE FUNCTION limitless_private.record_audio_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF NEW.audio_seconds IS NULL THEN RETURN NEW; END IF;
 WITH added AS (
  INSERT INTO public.collection_activity(owner_id,chunk_id,kind,seconds,occurred_at)
   SELECT NEW.owner_id,NEW.id,kind,NEW.audio_seconds,at
   FROM (VALUES ('uploaded',NEW.uploaded_at),('processed',NEW.transcribed_at)) v(kind,at)
   WHERE at IS NOT NULL AND (kind<>'processed' OR NOT EXISTS(SELECT 1 FROM public.reused_audio_pages
    WHERE owner_id=NEW.owner_id AND chunk_id=NEW.id))
   ON CONFLICT(owner_id,chunk_id,kind) DO NOTHING RETURNING kind,seconds
 )
 INSERT INTO public.collection_totals(owner_id,uploaded_seconds,processed_seconds)
  SELECT NEW.owner_id,coalesce(sum(seconds) FILTER(WHERE kind='uploaded'),0),coalesce(sum(seconds) FILTER(WHERE kind='processed'),0)
   FROM added HAVING count(*)>0
  ON CONFLICT(owner_id) DO UPDATE SET uploaded_seconds=public.collection_totals.uploaded_seconds+excluded.uploaded_seconds,
   processed_seconds=public.collection_totals.processed_seconds+excluded.processed_seconds;
 RETURN NEW;
END $fn$;
NOTIFY pgrst, 'reload schema';
