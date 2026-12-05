-- DeepLog mutations and their idempotency receipts remain authoritative.
-- Retain historical mirror jobs for audit; never label them externally synced.
UPDATE public.tracking_accounts SET sync_enabled=false WHERE sync_enabled;
ALTER TABLE public.tracking_accounts ADD CONSTRAINT tracking_mirroring_retired CHECK (NOT sync_enabled);

-- Fence already deployed workers, including jobs leased before retirement.
CREATE OR REPLACE FUNCTION public.tracking_sync_claim(p_owner uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT NULL::jsonb $$;
CREATE OR REPLACE FUNCTION public.tracking_sync_dispatch(p_owner uuid,p_id uuid,p_lease uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT false $$;
CREATE OR REPLACE FUNCTION public.tracking_sync_heartbeat(p_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN RETURN; END $$;

-- Compatibility for older clients. Historical mirror work is not unsaved data.
CREATE OR REPLACE FUNCTION public.tracking_sync_status(p_owner uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('storage_enabled',a.storage_enabled,'sync_enabled',false,
 'mirroring_retired',true,'imported_at',a.imported_at,'source_watermark',a.source_watermark,
 'pending',0,'attention',0,'synced',0,'worker',NULL)
 FROM public.tracking_accounts a WHERE owner_id=p_owner
$$;
NOTIFY pgrst,'reload schema';
