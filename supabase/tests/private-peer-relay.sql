DO $$
DECLARE a text:=repeat('1',64);r text:=repeat('2',64);answer jsonb;
BEGIN
 IF has_function_privilege('anon','public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous relay storage access'; END IF;
 IF NOT has_function_privilege('service_role','public.tracking_private_peer_exchange(text,text,text,jsonb,uuid,boolean)','EXECUTE') THEN RAISE EXCEPTION 'Service role cannot relay'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'a',jsonb_build_object('id','00000000-0000-4000-8000-000000000001','nonce',repeat('A',16),'ciphertext',repeat('A',30)));
 IF EXISTS(SELECT 1 FROM tracking_private.peer_mailboxes WHERE room_hash=r AND expires_at>now()+interval '24 hours') THEN RAISE EXCEPTION 'Incorrect relay expiry'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'b');
 IF answer->'message'->>'id'<>'00000000-0000-4000-8000-000000000001' THEN RAISE EXCEPTION 'Peer did not receive message'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'b',NULL,'00000000-0000-4000-8000-000000000001');
 IF EXISTS(SELECT 1 FROM tracking_private.peer_mailboxes WHERE room_hash=r AND ciphertext IS NOT NULL) THEN RAISE EXCEPTION 'Acknowledged ciphertext retained'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'a',jsonb_build_object('id','00000000-0000-4000-8000-000000000001','nonce',repeat('A',16),'ciphertext',repeat('A',30)));
 IF NOT (answer->'outgoing'->>'acknowledged')::boolean THEN RAISE EXCEPTION 'Retry resurrected acknowledged ciphertext'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'a',jsonb_build_object('id','00000000-0000-4000-8000-000000000002','nonce',repeat('A',16),'ciphertext',repeat('B',30)));
 answer:=public.tracking_private_peer_exchange(a,r,'b',NULL,'00000000-0000-4000-8000-000000000001');
 IF answer->'message'->>'id'<>'00000000-0000-4000-8000-000000000002' THEN RAISE EXCEPTION 'Stale acknowledgement deleted a new message'; END IF;
 BEGIN
  PERFORM public.tracking_private_peer_exchange(repeat('3',64),r,'a');
  RAISE EXCEPTION 'Different account accessed a mailbox' USING ERRCODE='XX999';
 EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
 END;
 UPDATE tracking_private.peer_mailboxes SET expires_at=now()-interval '1 second' WHERE room_hash=r;
 answer:=public.tracking_private_peer_exchange(a,r,'b');
 IF answer->'message'<>'null'::jsonb THEN RAISE EXCEPTION 'Expired message returned'; END IF;
 answer:=public.tracking_private_peer_exchange(a,r,'a',NULL,NULL,true);
 IF EXISTS(SELECT 1 FROM tracking_private.peer_mailboxes WHERE room_hash=r) THEN RAISE EXCEPTION 'Disconnect retained mailbox'; END IF;
END $$;
