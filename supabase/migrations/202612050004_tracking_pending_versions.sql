-- Account-private pending copies enable review from any authenticated device.
-- The content-free protection ledger remains compatible with older clients.
CREATE TABLE tracking_private.pending_versions(
 id uuid PRIMARY KEY REFERENCES tracking_private.protected_versions(id) ON DELETE CASCADE,
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=1200000)
);
ALTER TABLE tracking_private.pending_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tracking_private.pending_versions FROM PUBLIC,anon,authenticated;
CREATE FUNCTION tracking_private.clear_pending_version() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.state='resolved' THEN DELETE FROM tracking_private.pending_versions WHERE id=NEW.id; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER clear_pending_version AFTER UPDATE OF state ON tracking_private.protected_versions FOR EACH ROW EXECUTE FUNCTION tracking_private.clear_pending_version();
CREATE FUNCTION public.tracking_pending_versions(
 p_account text,p_device uuid,p_operation text,p_rows jsonb DEFAULT '[]',p_id uuid DEFAULT NULL,
 p_version bigint DEFAULT NULL,p_new_id uuid DEFAULT NULL,p_entry_id bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE row jsonb; existing tracking_private.protected_versions; copy jsonb; result jsonb;
BEGIN
 IF p_account IS NULL OR length(p_account)>200 OR p_device IS NULL OR p_operation NOT IN('list','publish','claim','discard') OR jsonb_typeof(p_rows)<>'array' OR jsonb_array_length(p_rows)>20 THEN RAISE EXCEPTION 'Invalid pending versions'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_account,9401));
 IF p_operation='publish' THEN
  FOR row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
   IF (row-ARRAY['id','device','entryId','version','state','value','base','runningBase','updatedAt','createRequestId','dispatched','creationUncertain']::text[])<>'{}'::jsonb OR row->>'state'<>'active' OR (row->>'device')::uuid IS DISTINCT FROM p_device THEN RAISE EXCEPTION 'Invalid pending snapshot'; END IF;
   SELECT * INTO existing FROM tracking_private.protected_versions WHERE account=p_account AND id=(row->>'id')::uuid FOR UPDATE;
   IF NOT FOUND OR existing.device<>p_device OR existing.state<>'active' OR existing.version<>(row->>'version')::bigint OR existing.entry_id IS DISTINCT FROM (CASE WHEN (row->>'entryId')::bigint>0 THEN (row->>'entryId')::bigint ELSE NULL END) THEN RAISE EXCEPTION 'Pending version changed'; END IF;
   -- A version number names immutable contents. Dispatch bookkeeping changes
   -- must use a later version too, so a handoff cannot silently change intent.
   IF EXISTS(SELECT 1 FROM tracking_private.pending_versions s WHERE s.id=existing.id AND (s.snapshot->>'version')::bigint=existing.version AND s.snapshot<>row) THEN RAISE EXCEPTION 'Pending version contents changed'; END IF;
   INSERT INTO tracking_private.pending_versions(id,snapshot) VALUES(existing.id,row) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot;
  END LOOP;
 ELSIF p_operation IN('claim','discard') THEN
  IF p_id IS NULL OR p_version IS NULL OR jsonb_array_length(p_rows)<>0 THEN RAISE EXCEPTION 'Invalid pending choice'; END IF;
  SELECT * INTO existing FROM tracking_private.protected_versions WHERE account=p_account AND id=p_id FOR UPDATE;
  SELECT snapshot INTO copy FROM tracking_private.pending_versions WHERE id=p_id;
  IF existing.id IS NULL OR existing.state<>'active' OR existing.version<>p_version OR copy IS NULL OR (copy->>'version')::bigint<>p_version THEN RAISE EXCEPTION 'Pending version changed; refresh the comparison'; END IF;
  IF p_operation='claim' THEN
   IF p_new_id IS NULL OR p_new_id=p_id OR (p_entry_id IS NOT NULL AND (p_entry_id=0 OR (existing.entry_id IS NOT NULL AND p_entry_id<>existing.entry_id))) THEN RAISE EXCEPTION 'Invalid handoff'; END IF;
   copy:=copy||jsonb_build_object('id',p_new_id,'device',p_device,'version',1,'entryId',coalesce(p_entry_id,(copy->>'entryId')::bigint));
   IF copy->'value'<>'null'::jsonb THEN copy:=jsonb_set(copy,'{value,id}',copy->'entryId'); END IF;
   -- Publication can race an already dispatched create. Require receipt lookup
   -- even when the originating browser had not yet published its dispatch flag.
   IF copy?'createRequestId' THEN copy:=copy||'{"dispatched":true,"creationUncertain":true}'::jsonb; END IF;
   INSERT INTO tracking_private.protected_versions(account,id,device,entry_id,version,scope,state) VALUES(p_account,p_new_id,p_device,existing.entry_id,1,existing.scope,'active');
   INSERT INTO tracking_private.pending_versions(id,snapshot) VALUES(p_new_id,copy);
  END IF;
  -- Same version, now resolved: the originating browser can distinguish this
  -- decision from a newer unpublished edit without discarding that newer edit.
  UPDATE tracking_private.protected_versions SET state='resolved' WHERE id=p_id;
  UPDATE tracking_private.protection_ledgers SET revision=gen_random_uuid() WHERE account=p_account;
 END IF;
 SELECT coalesce(jsonb_agg(s.snapshot ORDER BY v.id),'[]') INTO result FROM tracking_private.pending_versions s JOIN tracking_private.protected_versions v ON v.id=s.id WHERE v.account=p_account AND v.state='active';
 RETURN jsonb_build_object('versions',result,'claimed',CASE WHEN p_operation='claim' THEN copy ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION public.tracking_pending_versions(text,uuid,text,jsonb,uuid,bigint,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_pending_versions(text,uuid,text,jsonb,uuid,bigint,uuid,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
