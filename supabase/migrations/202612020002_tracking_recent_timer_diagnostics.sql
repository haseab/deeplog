-- Content-free exchange receipts, scoped to the account and bounded to 200 events.
CREATE TABLE tracking_private.recent_timer_exchanges (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
 device_id uuid NOT NULL,
 surface text NOT NULL CHECK(surface IN('website','bb')),
 form_factor text NOT NULL CHECK(form_factor IN('desktop','mobile')),
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 uploaded integer NOT NULL,
 downloaded integer NOT NULL,
 revision bigint NOT NULL DEFAULT 0,
 acknowledged_revision bigint NOT NULL DEFAULT 0 CHECK(acknowledged_revision>=0)
);
CREATE INDEX recent_timer_exchanges_owner ON tracking_private.recent_timer_exchanges(owner_id,id DESC);
REVOKE ALL ON tracking_private.recent_timer_exchanges FROM PUBLIC,anon,authenticated;
CREATE TABLE tracking_private.recent_timer_sync_heads (
 owner_id uuid PRIMARY KEY REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
 revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE tracking_private.recent_timer_devices (
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id) ON DELETE CASCADE,
 device_id uuid NOT NULL, surface text NOT NULL, form_factor text NOT NULL,
 at timestamptz NOT NULL, revision bigint NOT NULL, acknowledged_revision bigint NOT NULL,
 uploaded bigint NOT NULL DEFAULT 0, downloaded integer NOT NULL, last_upload_at timestamptz,
 PRIMARY KEY(owner_id,device_id)
);
REVOKE ALL ON tracking_private.recent_timer_sync_heads,tracking_private.recent_timer_devices FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.tracking_recent_timer_diagnostics(p_owner uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('events',(SELECT coalesce(jsonb_agg(to_jsonb(e)-'owner_id' ORDER BY e.id DESC),'[]')
 FROM (SELECT * FROM tracking_private.recent_timer_exchanges WHERE owner_id=p_owner ORDER BY id DESC LIMIT 50)e),
 'devices',(SELECT coalesce(jsonb_agg(to_jsonb(d)-'owner_id' ORDER BY d.at DESC),'[]') FROM tracking_private.recent_timer_devices d WHERE owner_id=p_owner))
$$;
CREATE FUNCTION public.tracking_recent_timers_exchange(p_owner uuid,p_device uuid,p_surface text,p_form text,p_operations jsonb,p_ack bigint DEFAULT 0) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE timers jsonb; already integer; accepted integer; event_id bigint; shared_revision bigint;
BEGIN
 IF p_ack<0 THEN RAISE EXCEPTION 'Invalid acknowledgement'; END IF;
 IF p_surface NOT IN('website','bb') OR p_form NOT IN('desktop','mobile') OR p_device IS NULL THEN RAISE EXCEPTION 'Invalid device'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,109));
 SELECT count(*) INTO already FROM tracking_private.recent_timer_receipts
  WHERE owner_id=p_owner AND operation_id IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_operations));
 timers:=public.tracking_recent_timers_sync(p_owner,p_operations);
 SELECT count(*)-already INTO accepted FROM tracking_private.recent_timer_receipts
  WHERE owner_id=p_owner AND operation_id IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_operations));
 INSERT INTO tracking_private.recent_timer_exchanges(owner_id,device_id,surface,form_factor,uploaded,downloaded)
  VALUES(p_owner,p_device,p_surface,p_form,accepted,jsonb_array_length(timers)) RETURNING id INTO event_id;
 INSERT INTO tracking_private.recent_timer_sync_heads(owner_id,revision) VALUES(p_owner,CASE WHEN accepted>0 THEN event_id ELSE 0 END)
 ON CONFLICT(owner_id) DO UPDATE SET revision=CASE WHEN accepted>0 THEN event_id ELSE tracking_private.recent_timer_sync_heads.revision END
 RETURNING revision INTO shared_revision;
 UPDATE tracking_private.recent_timer_exchanges SET revision=shared_revision,acknowledged_revision=least(p_ack,shared_revision) WHERE id=event_id;
 INSERT INTO tracking_private.recent_timer_devices AS d(owner_id,device_id,surface,form_factor,at,revision,acknowledged_revision,uploaded,downloaded,last_upload_at)
 VALUES(p_owner,p_device,p_surface,p_form,clock_timestamp(),shared_revision,least(p_ack,shared_revision),accepted,jsonb_array_length(timers),CASE WHEN accepted>0 THEN clock_timestamp() END)
 ON CONFLICT(owner_id,device_id) DO UPDATE SET surface=excluded.surface,form_factor=excluded.form_factor,at=excluded.at,revision=excluded.revision,
 acknowledged_revision=greatest(d.acknowledged_revision,excluded.acknowledged_revision),uploaded=d.uploaded+accepted,downloaded=excluded.downloaded,last_upload_at=coalesce(excluded.last_upload_at,d.last_upload_at);
 DELETE FROM tracking_private.recent_timer_exchanges WHERE owner_id=p_owner AND id NOT IN
  (SELECT id FROM tracking_private.recent_timer_exchanges WHERE owner_id=p_owner ORDER BY id DESC LIMIT 200);
 RETURN jsonb_build_object('timers',timers,'diagnostic',jsonb_build_object('eventId',event_id,'revision',shared_revision,'uploaded',accepted,'downloaded',jsonb_array_length(timers)));
END $$;
REVOKE ALL ON FUNCTION public.tracking_recent_timer_diagnostics(uuid),public.tracking_recent_timers_exchange(uuid,uuid,text,text,jsonb,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_recent_timer_diagnostics(uuid),public.tracking_recent_timers_exchange(uuid,uuid,text,text,jsonb,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
