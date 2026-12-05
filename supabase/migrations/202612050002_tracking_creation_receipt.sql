-- Resolve ambiguous creation responses without replaying a mutation or exposing receipts.
CREATE OR REPLACE FUNCTION public.tracking_creation_receipt(p_owner uuid,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE entry_id bigint;
BEGIN
 IF p_key IS NULL OR p_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid save request'; END IF;
 -- Serialize with writes already in progress for this owner.
 PERFORM 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 SELECT local_id INTO entry_id FROM tracking_private.sync_outbox
 WHERE owner_id=p_owner AND entity_kind='entry' AND operation='create'
 AND key IN(p_key||':1',p_key||':2',p_key||':apply') ORDER BY created_at DESC LIMIT 1;
 RETURN jsonb_build_object('entry_id',entry_id);
END $$;
REVOKE ALL ON FUNCTION public.tracking_creation_receipt(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_creation_receipt(uuid,text) TO service_role;
