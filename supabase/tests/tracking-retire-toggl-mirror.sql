BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000081');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled)
VALUES('00000000-0000-4000-8000-000000000081',19,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload)
VALUES('00000000-0000-4000-8000-000000000081',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000081'; answer jsonb; again jsonb; receipt text:='00000000-0000-4000-8000-000000000082';
BEGIN
 answer:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example activity","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}',receipt||':2');
 again:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example activity","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}',receipt||':2');
 IF answer<>again OR (SELECT count(*) FROM public.time_entries WHERE owner_id=owner)<>1 THEN RAISE EXCEPTION 'Receipt lost idempotency'; END IF;
 IF public.tracking_creation_receipt(owner,receipt)->'entry_id'<>answer->'id' THEN RAISE EXCEPTION 'Creation recovery broken'; END IF;
 IF EXISTS(SELECT 1 FROM tracking_private.sync_outbox WHERE owner_id=owner AND state<>'done') THEN RAISE EXCEPTION 'Native save queued mirror work'; END IF;
 -- Simulate an old pending/leased mirror item without dispatching it.
 UPDATE tracking_private.sync_outbox SET state='inflight',lease_id=owner,lease_until=now()+interval '2 minutes' WHERE owner_id=owner;
 IF public.tracking_sync_claim(owner) IS NOT NULL THEN RAISE EXCEPTION 'Retired worker claimed work'; END IF;
 IF public.tracking_sync_dispatch(owner,(SELECT id FROM tracking_private.sync_outbox WHERE owner_id=owner LIMIT 1),owner) THEN RAISE EXCEPTION 'Old lease dispatched'; END IF;
 IF public.tracking_sync_status(owner)->>'pending'<>'0' THEN RAISE EXCEPTION 'Historical mirror work exposed as unsaved'; END IF;
 BEGIN
  UPDATE public.tracking_accounts SET sync_enabled=true WHERE owner_id=owner;
  RAISE EXCEPTION 'Mirroring was reactivated';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 IF (SELECT count(*) FROM tracking_private.sync_outbox WHERE owner_id=owner)<>1 THEN RAISE EXCEPTION 'Historical receipt discarded'; END IF;
END $$;
ROLLBACK;
