-- Stage two: apply after the API and frontend support publish-pending.
-- Reject legacy metadata-only writes without removing their local drafts.
CREATE OR REPLACE FUNCTION public.tracking_protections(p_account text,p_device uuid,p_operation text,p_rows jsonb DEFAULT '[]',p_sequence bigint DEFAULT 0,p_ledger uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_operation='publish' THEN
  RAISE EXCEPTION 'Publish the pending timer contents atomically; reload DeepLog' USING ERRCODE='P0001';
 END IF;
 RETURN tracking_private.tracking_protections(p_account,p_device,p_operation,p_rows,p_sequence,p_ledger);
END $$;
REVOKE ALL ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
