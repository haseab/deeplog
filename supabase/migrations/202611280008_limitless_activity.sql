-- Audio time comes from verified media framing, never elapsed wall-clock ranges.
ALTER TABLE public.audio_chunks ADD COLUMN audio_seconds numeric(16,3)
  CHECK(audio_seconds>=0 AND audio_seconds<=86400);

CREATE TABLE public.collection_activity (
  owner_id uuid NOT NULL,
  chunk_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('uploaded','processed')),
  seconds numeric(16,3) NOT NULL CHECK(seconds>=0 AND seconds<=86400),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY(owner_id,chunk_id,kind),
  FOREIGN KEY(owner_id,chunk_id) REFERENCES public.audio_chunks(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX collection_activity_recent_idx ON public.collection_activity(owner_id,occurred_at) INCLUDE(kind,seconds);
CREATE TABLE public.collection_totals (
  owner_id uuid PRIMARY KEY,
  uploaded_seconds numeric NOT NULL DEFAULT 0 CHECK(uploaded_seconds>=0),
  processed_seconds numeric NOT NULL DEFAULT 0 CHECK(processed_seconds>=0)
);
ALTER TABLE public.collection_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_totals ENABLE ROW LEVEL SECURITY;
CREATE POLICY collection_activity_owner_read ON public.collection_activity FOR SELECT TO authenticated
  USING(owner_id=(SELECT auth.uid()));
CREATE POLICY collection_totals_owner_read ON public.collection_totals FOR SELECT TO authenticated
  USING(owner_id=(SELECT auth.uid()));
REVOKE ALL ON public.collection_activity,public.collection_totals FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.collection_activity,public.collection_totals TO authenticated;
GRANT ALL ON public.collection_activity,public.collection_totals TO service_role;

-- Both events and the running totals commit in the same transaction as custody.
-- Replays, duration backfills and speech rechecks cannot count the same media twice.
CREATE FUNCTION limitless_private.record_audio_activity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
  IF NEW.audio_seconds IS NULL THEN RETURN NEW; END IF;
  WITH added AS (
    INSERT INTO public.collection_activity(owner_id,chunk_id,kind,seconds,occurred_at)
      SELECT NEW.owner_id,NEW.id,kind,NEW.audio_seconds,at
      FROM (VALUES ('uploaded',NEW.uploaded_at),('processed',NEW.transcribed_at)) v(kind,at)
      WHERE at IS NOT NULL
      ON CONFLICT(owner_id,chunk_id,kind) DO NOTHING RETURNING kind,seconds
  )
  INSERT INTO public.collection_totals(owner_id,uploaded_seconds,processed_seconds)
    SELECT NEW.owner_id,coalesce(sum(seconds) FILTER(WHERE kind='uploaded'),0),
      coalesce(sum(seconds) FILTER(WHERE kind='processed'),0) FROM added HAVING count(*)>0
    ON CONFLICT(owner_id) DO UPDATE SET
      uploaded_seconds=public.collection_totals.uploaded_seconds+excluded.uploaded_seconds,
      processed_seconds=public.collection_totals.processed_seconds+excluded.processed_seconds;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION limitless_private.record_audio_activity() FROM PUBLIC;
CREATE TRIGGER audio_activity AFTER INSERT OR UPDATE OF audio_seconds,uploaded_at,transcribed_at
  ON public.audio_chunks FOR EACH ROW EXECUTE FUNCTION limitless_private.record_audio_activity();

CREATE FUNCTION public.collection_activity_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  WITH bounds AS (SELECT date_trunc('minute',now())-interval '59 minutes' AS since,now() AS at),
  minutes AS (SELECT generate_series(since,date_trunc('minute',at),interval '1 minute') AS at FROM bounds),
  recent AS (
    SELECT date_trunc('minute',a.occurred_at) AS at,
      sum(a.seconds) FILTER(WHERE a.kind='uploaded') AS uploaded,
      sum(a.seconds) FILTER(WHERE a.kind='processed') AS processed
    FROM public.collection_activity a,bounds b
    WHERE a.owner_id=(SELECT auth.uid()) AND a.occurred_at>=b.since AND a.occurred_at<=b.at
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'sampledAt',(SELECT at FROM bounds),'from',(SELECT since FROM bounds),
    'uploadedSeconds',coalesce((SELECT uploaded_seconds FROM public.collection_totals WHERE owner_id=(SELECT auth.uid())),0),
    'processedSeconds',coalesce((SELECT processed_seconds FROM public.collection_totals WHERE owner_id=(SELECT auth.uid())),0),
    'uploadedLastHourSeconds',coalesce((SELECT sum(uploaded) FROM recent),0),
    'processedLastHourSeconds',coalesce((SELECT sum(processed) FROM recent),0),
    'unmeasuredRecordings',(SELECT count(*) FROM public.audio_chunks WHERE owner_id=(SELECT auth.uid()) AND audio_seconds IS NULL AND transcribed_at IS NOT NULL),
    'buckets',(SELECT jsonb_agg(jsonb_build_object('at',m.at,'uploadedSeconds',coalesce(r.uploaded,0),
      'processedSeconds',coalesce(r.processed,0)) ORDER BY m.at) FROM minutes m LEFT JOIN recent r USING(at)))
$fn$;
REVOKE ALL ON FUNCTION public.collection_activity_status() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.collection_activity_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.collection_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT jsonb_build_object(
    'observedAt',now(),
    'queued',count(*) FILTER(WHERE state='queued'),
    'processing',count(*) FILTER(WHERE state='processing'),
    'retry',count(*) FILTER(WHERE state='retry'),
    'failed',count(*) FILTER(WHERE state='failed'),
    'complete',count(*) FILTER(WHERE state='complete'),
    'needsReview',count(*) FILTER(WHERE state='complete' AND error_code='audio_needs_review'),
    'lastCompletedAt',max(completed_at),
    'oldestPendingAt',min(created_at) FILTER(WHERE state<>'complete'),
    'pendingSeconds',(SELECT CASE WHEN count(*) FILTER(WHERE c.audio_seconds IS NULL)>0 THEN NULL
        ELSE coalesce(sum(c.audio_seconds),0) END
      FROM public.transcription_jobs j JOIN public.audio_chunks c ON c.owner_id=j.owner_id AND c.id=j.chunk_id
      WHERE j.owner_id=(SELECT auth.uid()) AND j.state<>'complete'),
    'workerAvailable',EXISTS(SELECT 1 FROM public.collection_workers w
      WHERE w.owner_id=(SELECT auth.uid()) AND w.state IN ('idle','processing') AND w.seen_at>now()-interval '90 seconds'),
    'workerSeenAt',(SELECT max(w.seen_at) FROM public.collection_workers w WHERE w.owner_id=(SELECT auth.uid())),
    'activity',public.collection_activity_status())
  FROM public.transcription_jobs WHERE owner_id=(SELECT auth.uid())
$fn$;

