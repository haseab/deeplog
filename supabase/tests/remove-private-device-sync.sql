DO $$
BEGIN
 IF to_regclass('tracking_private.peer_mailboxes') IS NOT NULL THEN RAISE EXCEPTION 'Private relay mailboxes remain'; END IF;
 IF to_regprocedure('public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean)') IS NOT NULL THEN RAISE EXCEPTION 'Private relay RPC remains'; END IF;
 IF to_regprocedure('public.tracking_private_peer_cleanup_status()') IS NOT NULL THEN RAISE EXCEPTION 'Private relay monitor remains'; END IF;
 IF EXISTS(SELECT 1 FROM cron.job WHERE jobname='deeplog-private-peer-expiry') THEN RAISE EXCEPTION 'Private relay expiry job remains'; END IF;
 IF to_regclass('public.time_entries') IS NULL OR to_regclass('tracking_private.recent_timers') IS NULL THEN RAISE EXCEPTION 'Existing tracking records or earlier cloud copies removed'; END IF;
END $$;
