-- tracking_mutate serializes all entry writes under the owner row lock.
-- The same logical creation can arrive via a timer action, recovery, or
-- a plain create. Their different suffixes must not permit a second commit.
CREATE FUNCTION tracking_private.check_creation_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE request text:=split_part(NEW.key,':',1);
BEGIN
 IF NEW.key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:(1|2|apply|start)$'
 AND EXISTS (SELECT 1 FROM tracking_private.sync_outbox o
   WHERE o.owner_id=NEW.owner_id AND o.entity_kind='entry' AND o.operation='create'
   AND o.key IN(request||':1',request||':2',request||':apply',request||':start')) THEN
   RAISE EXCEPTION 'Idempotency key conflict';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tracking_private.check_creation_identity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER check_creation_identity BEFORE INSERT ON tracking_private.sync_outbox
 FOR EACH ROW WHEN (NEW.entity_kind='entry' AND NEW.operation='create')
 EXECUTE FUNCTION tracking_private.check_creation_identity();

-- Replays return before INSERT. A rejected boundary rolls back the entire
-- action, including any predecessor stop. Never guess a winner for equal taps.
CREATE FUNCTION tracking_private.check_timer_boundary() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.occurred_at > clock_timestamp()+interval '60 seconds' THEN
   RAISE EXCEPTION 'Timer clock ahead';
 END IF;
 IF NEW.action='start' AND EXISTS (
   SELECT 1 FROM tracking_private.timer_actions t WHERE t.owner_id=NEW.owner_id
     AND t.action='start' AND t.occurred_at=NEW.occurred_at AND t.intent->>0=NEW.intent->>0
 ) THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION tracking_private.check_timer_boundary() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER check_timer_boundary BEFORE INSERT ON tracking_private.timer_actions
 FOR EACH ROW EXECUTE FUNCTION tracking_private.check_timer_boundary();

-- Only a native start originally submitted without an end can be settled
-- from an automatically shortened interval. A later edit is never a receipt.
CREATE OR REPLACE FUNCTION public.tracking_creation_results(p_owner uuid,p_workspace bigint,p_keys uuid[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(jsonb_object_agg(k.id::text,r.reply),'{}'::jsonb)
 FROM unnest(p_keys[1:100]) k(id)
 CROSS JOIN LATERAL (
  SELECT o.reply || jsonb_build_object('boundedStart',
    o.key=k.id||':start' AND o.reply->>'stop' IS NOT NULL AND EXISTS(
      SELECT 1 FROM tracking_private.timer_actions t
      WHERE t.owner_id=o.owner_id AND t.key=k.id::text AND t.action='start'
        AND t.intent->3->>'stop' IS NULL AND t.reply->'createdEntry'->'id'=o.reply->'id'
    )) AS reply FROM tracking_private.sync_outbox o
  WHERE o.owner_id=p_owner AND o.entity_kind='entry' AND o.operation='create'
   AND o.key IN(k.id||':1',k.id||':2',k.id||':apply',k.id||':start')
   AND (o.reply->>'workspace_id')::bigint=p_workspace
  ORDER BY o.created_at DESC LIMIT 1
 ) r
 WHERE EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled)
$$;
REVOKE ALL ON FUNCTION public.tracking_creation_results(uuid,bigint,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_creation_results(uuid,bigint,uuid[]) TO service_role;

NOTIFY pgrst,'reload schema';
