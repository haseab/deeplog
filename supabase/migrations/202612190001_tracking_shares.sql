CREATE TABLE public.tracking_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  timeline boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND isfinite(expires_at)),
  invite_hash text UNIQUE,
  session_hash text UNIQUE,
  activated_at timestamptz,
  CHECK ((invite_hash IS NOT NULL AND session_hash IS NULL AND activated_at IS NULL)
      OR (invite_hash IS NULL AND session_hash IS NOT NULL AND activated_at IS NOT NULL))
);
ALTER TABLE public.tracking_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracking_shares FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tracking_shares TO service_role;

-- A competing UPDATE rechecks the predicate after the first claim commits.
CREATE FUNCTION public.claim_tracking_share(p_owner uuid, p_invite text, p_session text)
RETURNS timestamptz LANGUAGE sql SET search_path='' AS $$
  UPDATE public.tracking_shares s
  SET invite_hash = NULL, session_hash = p_session, activated_at = clock_timestamp()
  WHERE s.owner_id = p_owner AND s.invite_hash = p_invite AND s.expires_at > clock_timestamp()
    AND EXISTS (SELECT FROM public.tracking_accounts WHERE owner_id = p_owner AND storage_enabled)
  RETURNING expires_at
$$;

-- Never expose entry objects or accept client-provided time bounds.
CREATE FUNCTION public.read_tracking_share(p_owner uuid, p_session text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('expires', s.expires_at, 'since', s.created_at,
    'timeline', s.timeline, 'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object('project', r.project, 'seconds', r.seconds,
        'start', r.started, 'stop', r.stopped) ORDER BY r.started DESC, r.seconds DESC)
      FROM (
        SELECT coalesce(p.name, 'No project') AS project,
          sum(extract(epoch FROM e.stop_time - e.start_time))::bigint AS seconds,
          CASE WHEN s.timeline THEN e.start_time END AS started,
          CASE WHEN s.timeline THEN e.stop_time END AS stopped
        FROM public.time_entries e
        LEFT JOIN public.tracking_projects p ON p.owner_id=e.owner_id AND p.source_id=e.project_source_id
        WHERE e.owner_id=s.owner_id AND e.deleted_at IS NULL AND e.start_time >= s.created_at
          AND e.stop_time <= now() AND e.stop_time >= e.start_time
        GROUP BY 1,3,4
      ) r
    ), '[]'::jsonb))
  FROM public.tracking_shares s JOIN public.tracking_accounts a USING (owner_id)
  WHERE s.owner_id=p_owner AND s.session_hash=p_session AND s.expires_at > now() AND a.storage_enabled
$$;
REVOKE ALL ON FUNCTION public.claim_tracking_share(uuid,text,text), public.read_tracking_share(uuid,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_tracking_share(uuid,text,text), public.read_tracking_share(uuid,text)
  TO service_role;
