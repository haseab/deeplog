-- Source objects remain immutable. Recognition and assembly have independent,
-- durable identities so retries never need to repeat successful provider calls.
CREATE TABLE public.continuous_transcription_control (
 owner_id uuid PRIMARY KEY REFERENCES auth.users(id),
 lease_id uuid, lease_expires_at timestamptz,
 run_after timestamptz NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0,
 error_code text
);
CREATE TABLE public.continuous_transcription_streams (
 owner_id uuid NOT NULL REFERENCES auth.users(id), stream_key text NOT NULL,
 cursor_json jsonb, previous_window_id text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,stream_key)
);
CREATE TABLE public.continuous_transcription_windows (
 owner_id uuid NOT NULL REFERENCES auth.users(id), id text NOT NULL CHECK(id ~ '^[a-f0-9]{64}$'),
 stream_key text NOT NULL, plan jsonb NOT NULL, result jsonb NOT NULL,
 completed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,id)
);
CREATE TABLE public.continuous_transcription_recognitions (
 owner_id uuid NOT NULL REFERENCES auth.users(id), id text NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,id)
);
DO $do$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['continuous_transcription_control','continuous_transcription_streams',
  'continuous_transcription_windows','continuous_transcription_recognitions'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',name);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',name);
  EXECUTE format('GRANT ALL ON public.%I TO service_role',name);
 END LOOP;
END $do$;

CREATE FUNCTION public.claim_continuous_transcription(p_owner uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE token uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,902));
 INSERT INTO public.continuous_transcription_control(owner_id) VALUES(p_owner) ON CONFLICT DO NOTHING;
 -- A previous version's active job must finish or expire before switching modes.
 IF EXISTS(SELECT 1 FROM public.transcription_jobs WHERE owner_id=p_owner AND state='processing'
  AND lease_expires_at>now()) THEN RETURN NULL; END IF;
 UPDATE public.continuous_transcription_control SET lease_id=gen_random_uuid(),lease_expires_at=now()+interval '10 minutes'
  WHERE owner_id=p_owner AND run_after<=now() AND (lease_expires_at IS NULL OR lease_expires_at<=now())
  RETURNING lease_id INTO token;
 RETURN token;
END $fn$;

CREATE FUNCTION public.renew_continuous_transcription(p_owner uuid,p_lease uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 UPDATE public.continuous_transcription_control SET lease_expires_at=now()+interval '10 minutes'
  WHERE owner_id=p_owner AND lease_id=p_lease AND lease_expires_at>now();
 RETURN FOUND;
END $fn$;

CREATE FUNCTION public.release_continuous_transcription(p_owner uuid,p_lease uuid,p_error text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 UPDATE public.continuous_transcription_control SET lease_id=NULL,lease_expires_at=NULL,
  attempts=CASE WHEN p_error IS NULL THEN 0 ELSE attempts+1 END,error_code=left(p_error,80),
  run_after=CASE WHEN p_error IS NULL THEN now() ELSE now()+make_interval(secs=>least(1800,30*power(2,least(attempts,6)))::integer) END
 WHERE owner_id=p_owner AND lease_id=p_lease;
 RETURN FOUND;
END $fn$;

CREATE FUNCTION public.save_continuous_recognition(p_owner uuid,p_lease uuid,p_id text,p_result jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 PERFORM 1 FROM public.continuous_transcription_control WHERE owner_id=p_owner AND lease_id=p_lease
  AND lease_expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF length(p_id)>200 OR jsonb_typeof(p_result->'text') IS DISTINCT FROM 'string' THEN
  RAISE EXCEPTION 'Invalid recognition' USING ERRCODE='22023'; END IF;
 INSERT INTO public.continuous_transcription_recognitions(owner_id,id,result) VALUES(p_owner,p_id,p_result)
  ON CONFLICT DO NOTHING;
 RETURN true;
END $fn$;

CREATE FUNCTION public.continuous_transcription_sources(p_owner uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.recorded_start,t.first_page),'[]') FROM (
  SELECT c.*,j.id AS job_id,j.run_after,j.state AS job_state
  FROM public.audio_chunks c JOIN public.transcription_jobs j ON j.owner_id=c.owner_id AND j.chunk_id=c.id
  WHERE c.owner_id=p_owner AND j.state IN ('queued','retry','processing')
  ORDER BY c.recorded_start,c.first_page LIMIT 256
 ) t
$fn$;

CREATE FUNCTION public.finish_continuous_transcription(p_owner uuid,p_lease uuid,p_key text,p_plan jsonb,p_result jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE window_id text:=p_plan->>'id'; prior text:=p_plan->>'previousId';
 source_id uuid; span jsonb; c public.audio_chunks; payload_id uuid; recording_id text;
 at_start timestamptz:=to_timestamp((p_plan->>'startMs')::numeric/1000);
 at_end timestamptz:=to_timestamp((p_plan->>'endMs')::numeric/1000);
 is_final boolean:=coalesce((p_plan->>'final')::boolean,false);
 has_new boolean:=coalesce((p_plan->>'hasNew')::boolean,true);
 needs_review boolean:=coalesce((p_result->>'needsReview')::boolean,false);
 display_text text:=coalesce(p_result->>'displayText',p_result->>'text','');
BEGIN
 PERFORM 1 FROM public.continuous_transcription_control WHERE owner_id=p_owner AND lease_id=p_lease
  AND lease_expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.continuous_transcription_windows WHERE owner_id=p_owner AND id=window_id) THEN RETURN true; END IF;
 IF window_id IS NULL OR length(p_key)>300 OR at_end<at_start OR at_end-at_start>interval '91 seconds'
  OR jsonb_typeof(p_plan->'sourceSpans') IS DISTINCT FROM 'array' OR jsonb_array_length(p_plan->'sourceSpans')=0
  OR length(display_text)>1000000 OR jsonb_typeof(p_result->'text') IS DISTINCT FROM 'string' THEN
  RAISE EXCEPTION 'Invalid window' USING ERRCODE='22023'; END IF;
 INSERT INTO public.continuous_transcription_streams(owner_id,stream_key) VALUES(p_owner,p_key) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM public.continuous_transcription_streams WHERE owner_id=p_owner AND stream_key=p_key
  AND previous_window_id IS NOT DISTINCT FROM prior FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 FOR span IN SELECT value FROM jsonb_array_elements(p_plan->'sourceSpans') LOOP
  SELECT * INTO c FROM public.audio_chunks WHERE owner_id=p_owner AND id=(span->>'chunkId')::uuid FOR UPDATE;
  IF NOT FOUND OR c.audio_seconds IS NULL OR (span->>'fromSample')::bigint<0
   OR (span->>'toSample')::bigint<(span->>'fromSample')::bigint
   OR (span->>'toSample')::bigint>round(c.audio_seconds*16000) THEN
   RAISE EXCEPTION 'Invalid audio coverage' USING ERRCODE='22023'; END IF;
 END LOOP;
 INSERT INTO public.continuous_transcription_windows(owner_id,id,stream_key,plan,result)
  VALUES(p_owner,window_id,p_key,p_plan,p_result);
 IF prior IS NOT NULL THEN
  UPDATE public.transcript_segments SET extra_json=jsonb_set(extra_json,'{provisional}','false') ||
    CASE WHEN needs_review THEN '{"needsReview":true}'::jsonb ELSE '{}'::jsonb END
   WHERE owner_id=p_owner AND lifelog_id='window:'||prior;
 END IF;
 IF has_new AND display_text<>'' THEN
  INSERT INTO limitless_private.source_payloads(owner_id,source,kind,source_id,revision,payload)
   VALUES(p_owner,'pendant-continuous','lifelogs',window_id,'1',jsonb_build_object('plan',p_plan,'result',p_result))
   RETURNING id INTO payload_id;
  recording_id:='window:'||window_id;
  INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,updated_at,source,payload_id)
   VALUES(p_owner,recording_id,'Transcript',display_text,at_start,at_end,now(),'pendant-continuous',payload_id);
  INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,start_time,end_time,lifelog_start_time,extra_json)
   VALUES(p_owner,recording_id,'0',0,'blockquote',display_text,at_start,at_end,at_start,
    jsonb_build_object('provisional',NOT is_final,'needsReview',needs_review,'timingPrecision','window',
     'gapBefore',coalesce((p_plan->>'gapBefore')::boolean,false),'overlapSeconds',p_plan->'overlapSeconds'));
 END IF;
 FOR source_id IN SELECT value::uuid FROM jsonb_array_elements_text(p_plan->'completeChunkIds') LOOP
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_plan->'sourceSpans') s
   JOIN public.audio_chunks a ON a.owner_id=p_owner AND a.id=(s->>'chunkId')::uuid
   WHERE a.id=source_id AND (s->>'toSample')::bigint=round(a.audio_seconds*16000)) THEN
   RAISE EXCEPTION 'Incomplete source cannot be acknowledged' USING ERRCODE='22023'; END IF;
  UPDATE public.audio_chunks SET transcribed_at=coalesce(transcribed_at,now()) WHERE owner_id=p_owner AND id=source_id
   RETURNING * INTO c;
  UPDATE public.transcription_jobs SET state='complete',completed_at=now(),lease_id=NULL,lease_expires_at=NULL,
   error_code=CASE WHEN needs_review THEN 'audio_needs_review' ELSE NULL END WHERE owner_id=p_owner AND chunk_id=source_id;
  PERFORM limitless_private.advance_checkpoint(p_owner,c.pendant_id,c.stream_id);
 END LOOP;
 UPDATE public.continuous_transcription_streams SET cursor_json=nullif(p_plan->'cursor','null'::jsonb),
  previous_window_id=CASE WHEN is_final THEN NULL ELSE window_id END,updated_at=now()
  WHERE owner_id=p_owner AND stream_key=p_key;
 RETURN true;
END $fn$;

DO $do$ DECLARE f record; BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname IN ('claim_continuous_transcription','renew_continuous_transcription',
   'release_continuous_transcription','save_continuous_recognition','continuous_transcription_sources','finish_continuous_transcription') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.signature);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.signature);
 END LOOP;
END $do$;

-- Rolling upgrades cannot run the old chunk claimant alongside a continuous lease.
CREATE OR REPLACE FUNCTION public.claim_transcription_job(p_owner uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE j public.transcription_jobs; c public.audio_chunks;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,902));
  IF EXISTS(SELECT 1 FROM public.continuous_transcription_control WHERE owner_id=p_owner AND lease_expires_at>now())
    THEN RETURN NULL; END IF;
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


-- Filter empty capture cards before pagination so silent chunks cannot hide
-- older recognized speech behind a page of empty results. Source records stay.
CREATE FUNCTION public.list_history_recordings(
 p_limit integer DEFAULT 50,p_from timestamptz DEFAULT NULL,p_to timestamptz DEFAULT NULL,
 p_before_time timestamptz DEFAULT NULL,p_before_id text DEFAULT NULL
) RETURNS TABLE(id text,title text,start_time timestamptz,end_time timestamptz,updated_at timestamptz,is_starred boolean)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR ((p_before_time IS NULL)<>(p_before_id IS NULL))
  OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from>=p_to) THEN
  RAISE EXCEPTION 'Invalid history range' USING ERRCODE='22023'; END IF;
 RETURN QUERY SELECT l.id,l.title,l.start_time,l.end_time,l.updated_at,l.is_starred FROM public.lifelogs l
  WHERE l.owner_id=(SELECT auth.uid())
   AND (p_from IS NULL OR coalesce(l.end_time,l.start_time)>=p_from) AND (p_to IS NULL OR l.start_time<p_to)
   AND (p_before_time IS NULL OR (l.start_time,l.id)<(p_before_time,p_before_id COLLATE "C"))
   AND (l.source<>'pendant' OR nullif(btrim(l.markdown),'') IS NOT NULL OR EXISTS(
    SELECT 1 FROM public.transcript_segments s WHERE s.owner_id=l.owner_id AND s.lifelog_id=l.id
     AND s.type='blockquote' AND nullif(btrim(s.content),'') IS NOT NULL))
  ORDER BY l.start_time DESC,l.id DESC LIMIT p_limit;
END $fn$;
REVOKE ALL ON FUNCTION public.list_history_recordings(integer,timestamptz,timestamptz,timestamptz,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.list_history_recordings(integer,timestamptz,timestamptz,timestamptz,text) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
