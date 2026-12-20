-- The original session_hash remains valid and counts as the first browser.
-- Claimed legacy links have no invite_hash until the owner replaces the link.
-- Match the old invitation/session exclusivity check by column, preserving
-- the independently generated expiry check across PostgreSQL versions.
DO $$
DECLARE old_check name;
BEGIN
  SELECT c.conname INTO STRICT old_check FROM pg_constraint c
  JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
  WHERE c.conrelid='public.tracking_shares'::regclass AND c.contype='c' AND a.attname='invite_hash';
  EXECUTE format('ALTER TABLE public.tracking_shares DROP CONSTRAINT %I',old_check);
END $$;
ALTER TABLE public.tracking_shares
  ADD COLUMN viewer_hashes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN viewer_count integer GENERATED ALWAYS AS
    (cardinality(viewer_hashes) + (session_hash IS NOT NULL)::integer) STORED,
  ADD CONSTRAINT tracking_viewer_limit CHECK (viewer_count <= 3);

CREATE FUNCTION public.activate_tracking_viewer(p_owner uuid, p_invite text, p_session text, p_previous text)
RETURNS timestamptz LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  invitation public.tracking_shares%ROWTYPE;
BEGIN
  SELECT s.* INTO invitation FROM public.tracking_shares s
  JOIN public.tracking_accounts a USING (owner_id)
  WHERE s.owner_id = p_owner AND s.invite_hash = p_invite AND a.storage_enabled
  FOR UPDATE OF s;
  IF NOT FOUND OR invitation.expires_at <= clock_timestamp() THEN RETURN NULL; END IF;
  IF p_previous = invitation.session_hash THEN
    UPDATE public.tracking_shares SET session_hash = p_session WHERE id = invitation.id;
  ELSIF p_previous = ANY(invitation.viewer_hashes) THEN
    UPDATE public.tracking_shares SET viewer_hashes = array_replace(viewer_hashes,p_previous,p_session)
      WHERE id = invitation.id;
  ELSIF invitation.viewer_count < 3 THEN
    UPDATE public.tracking_shares SET viewer_hashes = array_append(viewer_hashes,p_session),
      activated_at = coalesce(activated_at,clock_timestamp()) WHERE id = invitation.id;
  ELSE
    RETURN NULL;
  END IF;
  RETURN invitation.expires_at;
END $$;

-- During a rolling deployment the previous endpoint may claim pending links only.
CREATE OR REPLACE FUNCTION public.claim_tracking_share(p_owner uuid, p_invite text, p_session text)
RETURNS timestamptz LANGUAGE sql SET search_path='' AS $$
  UPDATE public.tracking_shares s
  SET invite_hash = NULL, session_hash = p_session, activated_at = clock_timestamp()
  WHERE s.owner_id = p_owner AND s.invite_hash = p_invite AND s.viewer_count = 0
    AND s.expires_at > clock_timestamp()
    AND EXISTS (SELECT FROM public.tracking_accounts WHERE owner_id = p_owner AND storage_enabled)
  RETURNING expires_at
$$;

CREATE FUNCTION public.tracking_viewer_entries(p_owner uuid, p_session text, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE
  zone text;
  expiry timestamptz;
  last_day date;
  first_day date;
  entries jsonb;
BEGIN
  SELECT a.timezone, s.expires_at INTO zone, expiry
  FROM public.tracking_shares s JOIN public.tracking_accounts a USING(owner_id)
  WHERE s.owner_id=p_owner AND s.expires_at>now() AND a.storage_enabled
    AND (s.session_hash=p_session OR p_session=ANY(s.viewer_hashes));
  IF NOT FOUND THEN RETURN NULL; END IF;
  last_day := coalesce(p_to,(now() AT TIME ZONE zone)::date);
  first_day := coalesce(p_from,last_day-6);
  IF last_day-first_day NOT BETWEEN 0 AND 30 THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'description',e.description,'project',p.name,'color',p.color,
    'start',e.start_time,'stop',e.stop_time,'seconds',e.duration_ms/1000,
    'tags',coalesce((SELECT jsonb_agg(t.name ORDER BY et.ordinal)
      FROM public.time_entry_tags et JOIN public.tracking_tags t
        ON t.owner_id=et.owner_id AND t.source_id=et.tag_source_id
      WHERE et.owner_id=e.owner_id AND et.entry_legacy_id=e.legacy_id AND t.name IS NOT NULL),'[]'::jsonb)
  ) ORDER BY e.stop_time IS NULL DESC,e.start_time DESC,e.legacy_id DESC),'[]'::jsonb)
  INTO entries
  FROM public.time_entries e LEFT JOIN public.tracking_projects p
    ON p.owner_id=e.owner_id AND p.source_id=e.project_source_id
  WHERE e.owner_id=p_owner AND e.deleted_at IS NULL AND
    (e.stop_time IS NULL OR (e.start_time >= (first_day::timestamp AT TIME ZONE zone)
     AND e.start_time < ((last_day+1)::timestamp AT TIME ZONE zone)));
  RETURN jsonb_build_object('expires',expiry,'zone',zone,'from',first_day,'to',last_day,'rows',entries);
END $$;
REVOKE ALL ON FUNCTION public.activate_tracking_viewer(uuid,text,text,text),
  public.tracking_viewer_entries(uuid,text,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.activate_tracking_viewer(uuid,text,text,text),
  public.tracking_viewer_entries(uuid,text,date,date) TO service_role;
NOTIFY pgrst,'reload schema';
