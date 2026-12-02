-- Opaque, two-direction mailboxes. No timer text, account identifiers or pairing keys.
CREATE TABLE tracking_private.peer_mailboxes (
 owner_hash text NOT NULL CHECK(owner_hash ~ '^[0-9a-f]{64}$'),
 room_hash text NOT NULL CHECK(room_hash ~ '^[0-9a-f]{64}$'),
 recipient text NOT NULL CHECK(recipient IN('a','b')),
 message_id uuid NOT NULL,
 nonce text CHECK(nonce ~ '^[A-Za-z0-9_-]{16}$'),
 ciphertext text CHECK(length(ciphertext) BETWEEN 22 AND 1600024 AND ciphertext ~ '^[A-Za-z0-9_-]+$'),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 PRIMARY KEY(room_hash,recipient),
 CHECK((ciphertext IS NULL)=(nonce IS NULL))
);
CREATE INDEX peer_mailboxes_expiry ON tracking_private.peer_mailboxes(expires_at);
REVOKE ALL ON tracking_private.peer_mailboxes FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.tracking_private_peer_exchange(p_owner_hash text,p_room_hash text,p_side text,p_message jsonb DEFAULT NULL,p_ack uuid DEFAULT NULL,p_forget boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE incoming jsonb;outgoing jsonb;other_side text;
BEGIN
 IF p_owner_hash !~ '^[0-9a-f]{64}$' OR p_room_hash !~ '^[0-9a-f]{64}$' OR p_side NOT IN('a','b') THEN RAISE EXCEPTION 'Invalid relay request'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_room_hash,217));
 DELETE FROM tracking_private.peer_mailboxes WHERE room_hash=p_room_hash AND expires_at<=now();
 IF EXISTS(SELECT 1 FROM tracking_private.peer_mailboxes WHERE room_hash=p_room_hash AND owner_hash<>p_owner_hash) THEN RAISE EXCEPTION 'Pairing account differs'; END IF;
 IF p_forget THEN
  DELETE FROM tracking_private.peer_mailboxes WHERE room_hash=p_room_hash AND owner_hash=p_owner_hash;
  RETURN jsonb_build_object('forgotten',true);
 END IF;
 IF p_ack IS NOT NULL THEN
  UPDATE tracking_private.peer_mailboxes SET ciphertext=NULL,nonce=NULL,expires_at=now()+interval '24 hours'
   WHERE room_hash=p_room_hash AND recipient=p_side AND message_id=p_ack AND owner_hash=p_owner_hash AND ciphertext IS NOT NULL;
 END IF;
 other_side:=CASE WHEN p_side='a' THEN 'b' ELSE 'a' END;
 IF p_message IS NOT NULL AND p_message<>'null'::jsonb THEN
  IF jsonb_typeof(p_message)<>'object' OR p_message->>'id' IS NULL OR p_message->>'nonce' IS NULL OR p_message->>'ciphertext' IS NULL THEN RAISE EXCEPTION 'Invalid encrypted message'; END IF;
  IF NOT EXISTS(SELECT 1 FROM tracking_private.peer_mailboxes WHERE room_hash=p_room_hash AND recipient=other_side) AND
    (SELECT count(*) FROM tracking_private.peer_mailboxes WHERE owner_hash=p_owner_hash AND expires_at>now())>=20 THEN RAISE EXCEPTION 'Relay capacity reached'; END IF;
  INSERT INTO tracking_private.peer_mailboxes AS m(owner_hash,room_hash,recipient,message_id,nonce,ciphertext)
   VALUES(p_owner_hash,p_room_hash,other_side,(p_message->>'id')::uuid,p_message->>'nonce',p_message->>'ciphertext')
  ON CONFLICT(room_hash,recipient) DO UPDATE SET
   message_id=excluded.message_id,
   nonce=CASE WHEN m.message_id=excluded.message_id THEN m.nonce ELSE excluded.nonce END,
   ciphertext=CASE WHEN m.message_id=excluded.message_id THEN m.ciphertext ELSE excluded.ciphertext END,
   expires_at=CASE WHEN m.message_id=excluded.message_id THEN m.expires_at ELSE now()+interval '24 hours' END;
 END IF;
 SELECT jsonb_build_object('id',message_id,'nonce',nonce,'ciphertext',ciphertext) INTO incoming FROM tracking_private.peer_mailboxes
  WHERE room_hash=p_room_hash AND recipient=p_side AND owner_hash=p_owner_hash AND expires_at>now() AND ciphertext IS NOT NULL;
 SELECT jsonb_build_object('id',message_id,'acknowledged',ciphertext IS NULL,'expiresAt',expires_at) INTO outgoing FROM tracking_private.peer_mailboxes
  WHERE room_hash=p_room_hash AND recipient=other_side AND owner_hash=p_owner_hash AND expires_at>now();
 RETURN jsonb_build_object('message',incoming,'outgoing',outgoing);
END $$;
REVOKE ALL ON FUNCTION public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean) TO service_role;
-- Expiry is enforced on every read; the scheduler physically purges expired rows.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.schedule('deeplog-private-peer-expiry','*/15 * * * *',$job$DELETE FROM tracking_private.peer_mailboxes WHERE expires_at<=now()$job$);
-- Explicit, account-authenticated removal of copies made by the older cloud sync.
CREATE FUNCTION public.tracking_remove_recent_timer_cloud_copy(p_owner uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,109));
 DELETE FROM tracking_private.recent_timers WHERE owner_id=p_owner;
 DELETE FROM tracking_private.recent_timer_receipts WHERE owner_id=p_owner;
 DELETE FROM tracking_private.recent_timer_exchanges WHERE owner_id=p_owner;
 DELETE FROM tracking_private.recent_timer_devices WHERE owner_id=p_owner;
 DELETE FROM tracking_private.recent_timer_sync_heads WHERE owner_id=p_owner;
END $$;
REVOKE ALL ON FUNCTION public.tracking_remove_recent_timer_cloud_copy(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_remove_recent_timer_cloud_copy(uuid) TO service_role;
NOTIFY pgrst,'reload schema';
-- Content-free status for the existing background-process monitor.
CREATE FUNCTION public.tracking_private_peer_cleanup_status() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object(
  'scheduled',EXISTS(SELECT 1 FROM cron.job WHERE jobname='deeplog-private-peer-expiry' AND active),
  'running',EXISTS(SELECT 1 FROM cron.job_run_details WHERE jobid=(SELECT jobid FROM cron.job WHERE jobname='deeplog-private-peer-expiry' LIMIT 1) AND status='running'),
  'expiredMessages',(SELECT count(*) FROM tracking_private.peer_mailboxes WHERE expires_at<=now()),
  'lastStatus',(SELECT status FROM cron.job_run_details WHERE jobid=(SELECT jobid FROM cron.job WHERE jobname='deeplog-private-peer-expiry' LIMIT 1) ORDER BY runid DESC LIMIT 1),
  'lastStartedAt',(SELECT start_time FROM cron.job_run_details WHERE jobid=(SELECT jobid FROM cron.job WHERE jobname='deeplog-private-peer-expiry' LIMIT 1) ORDER BY runid DESC LIMIT 1)
 )
$$;
REVOKE ALL ON FUNCTION public.tracking_private_peer_cleanup_status() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_private_peer_cleanup_status() TO service_role;
NOTIFY pgrst,'reload schema';
