-- Account-owned suggestion history. Only the authenticated server may exchange it.
CREATE TABLE tracking_private.recent_timers (
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
 signature text NOT NULL,
 timer jsonb NOT NULL,
 usage_count bigint NOT NULL DEFAULT 0 CHECK(usage_count>=0),
 rank_reset boolean NOT NULL DEFAULT false,
 deleted boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,signature)
);
CREATE TABLE tracking_private.recent_timer_receipts (
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
 operation_id uuid NOT NULL,
 PRIMARY KEY(owner_id,operation_id)
);
REVOKE ALL ON tracking_private.recent_timers,tracking_private.recent_timer_receipts FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.tracking_recent_timers_sync(p_owner uuid,p_operations jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op jsonb; kind text;
BEGIN
 IF jsonb_typeof(p_operations)<>'array' OR jsonb_array_length(p_operations)>100 THEN RAISE EXCEPTION 'Invalid batch'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled) THEN RAISE EXCEPTION 'Storage unavailable'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,109));
 FOR op IN SELECT value FROM jsonb_array_elements(p_operations) LOOP
  INSERT INTO tracking_private.recent_timer_receipts VALUES(p_owner,(op->>'id')::uuid) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN CONTINUE; END IF;
  kind:=op->>'kind';
  IF kind NOT IN('seed','observe','increment','reset','delete') THEN RAISE EXCEPTION 'Invalid operation'; END IF;
  INSERT INTO tracking_private.recent_timers AS r(owner_id,signature,timer,usage_count,rank_reset,deleted)
   VALUES(p_owner,encode(sha256(convert_to(op->>'key','UTF8')),'hex'),op->'timer',CASE WHEN kind='increment' THEN 1 WHEN kind IN('reset','delete') THEN 0 ELSE (op->'timer'->>'usageCount')::bigint END,kind='reset',kind='delete')
  ON CONFLICT(owner_id,signature) DO UPDATE SET
   timer=CASE WHEN kind='seed' THEN r.timer ELSE excluded.timer END,
   usage_count=CASE WHEN kind='increment' THEN least(2147483647,r.usage_count+1) WHEN kind='reset' THEN 0
    WHEN kind='seed' AND NOT r.rank_reset THEN greatest(r.usage_count,excluded.usage_count) ELSE r.usage_count END,
   rank_reset=r.rank_reset OR kind='reset',
   deleted=CASE WHEN kind='delete' THEN true WHEN kind IN('increment','observe') AND (op->'timer'->>'id') IS DISTINCT FROM (r.timer->>'id') THEN false ELSE r.deleted END,
   updated_at=CASE WHEN kind='seed' THEN r.updated_at ELSE now() END;
 END LOOP;
 RETURN (SELECT coalesce(jsonb_agg(timer || jsonb_build_object('usageCount',usage_count) ORDER BY updated_at DESC,signature),'[]'::jsonb)
  FROM tracking_private.recent_timers WHERE owner_id=p_owner AND NOT deleted);
END $$;
REVOKE ALL ON FUNCTION public.tracking_recent_timers_sync(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_recent_timers_sync(uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
