-- Retire private device pairing without touching local suggestions or tracking records.
DO $$
DECLARE job_id bigint;
BEGIN
 FOR job_id IN SELECT jobid FROM cron.job WHERE jobname='deeplog-private-peer-expiry' LOOP
  PERFORM cron.unschedule(job_id);
 END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.tracking_private_peer_cleanup_status();
DROP FUNCTION IF EXISTS public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean);
DROP TABLE IF EXISTS tracking_private.peer_mailboxes;
NOTIFY pgrst,'reload schema';
