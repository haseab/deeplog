-- The idle recovery check reads one small row, without account/profile or entry
-- projections. Authorization stays in the server boundary.
CREATE FUNCTION public.tracking_revision(p_owner uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT c.revision::text FROM public.tracking_changes c JOIN public.tracking_accounts a USING(owner_id)
 WHERE c.owner_id=p_owner AND a.storage_enabled
$$;
REVOKE ALL ON FUNCTION public.tracking_revision(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_revision(uuid) TO service_role;
NOTIFY pgrst,'reload schema';
