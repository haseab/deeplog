-- An explicit local-timer choice is one transaction, including the current stop.
CREATE FUNCTION public.tracking_reconcile_timer(
 p_owner uuid,p_id bigint,p_workspace bigint,p_body jsonb,p_key text,
 p_device uuid,p_protection uuid,p_current jsonb,p_stopped_at timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts; current_entry public.time_entries; candidate public.time_entries;
 ledger_account text; desired jsonb; answer jsonb; stopped jsonb; cached tracking_private.sync_outbox;
BEGIN
 SELECT * INTO a FROM public.tracking_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR NOT a.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 IF p_key IS NULL OR length(p_key)>150 OR jsonb_typeof(p_body)<>'object' OR p_device IS NULL OR p_protection IS NULL OR p_stopped_at IS NULL THEN RAISE EXCEPTION 'Invalid reconciliation'; END IF;
 ledger_account:='deeplog:'||p_owner||':'||a.toggl_user_id||':'||p_workspace;
 PERFORM pg_advisory_xact_lock(hashtextextended(ledger_account,9401));
 desired:=p_body||jsonb_build_object('stop',NULL,'_deeplog_device',p_device,'_deeplog_protection',p_protection);
 -- Replays validate the original mutation intent and never stop a later timer.
 SELECT * INTO cached FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND key=p_key||':apply';
 IF FOUND THEN
  answer:=public.tracking_mutate(p_owner,'entry',CASE WHEN p_id IS NULL THEN 'create' ELSE 'update' END,p_id,p_workspace,desired,p_key||':apply');
  RETURN jsonb_build_object('createdEntry',answer,'stoppedEntry',NULL);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account=ledger_account AND v.id=p_protection AND v.device=p_device AND v.state='active' AND v.entry_id IS NOT DISTINCT FROM p_id) THEN RAISE EXCEPTION 'Timer protection released'; END IF;
 SELECT * INTO current_entry FROM public.time_entries WHERE owner_id=p_owner AND workspace_source_id=p_workspace AND deleted_at IS NULL AND stop_time IS NULL ORDER BY start_time DESC,legacy_id DESC LIMIT 1 FOR UPDATE;
 IF current_entry.legacy_id IS DISTINCT FROM (p_current->>'id')::bigint OR
    date_trunc('milliseconds',current_entry.start_time) IS DISTINCT FROM date_trunc('milliseconds',(p_current->>'start')::timestamptz) THEN
  RAISE EXCEPTION 'Current timer changed; review it again';
 END IF;
 -- Stop every saved running row, except the selected existing timer. The local
 -- original start is retained; the replacement boundary is the explicit choice.
 FOR candidate IN SELECT * FROM public.time_entries WHERE owner_id=p_owner AND workspace_source_id=p_workspace AND deleted_at IS NULL AND stop_time IS NULL AND legacy_id IS DISTINCT FROM p_id ORDER BY legacy_id FOR UPDATE LOOP
  stopped:=public.tracking_mutate(p_owner,'entry','stop',candidate.legacy_id,p_workspace,
   jsonb_build_object('stop',p_stopped_at,'_deeplog_device',p_device,'_deeplog_protection',p_protection,'_deeplog_expected',jsonb_build_object('start',candidate.start_time,'stop',NULL)),p_key||':stop:'||candidate.legacy_id);
 END LOOP;
 -- Explicit stop:null distinguishes this reviewed activation from an ordinary
 -- competing start. Other devices retain their own pending local contents.
 answer:=public.tracking_mutate(p_owner,'entry',CASE WHEN p_id IS NULL THEN 'create' ELSE 'update' END,p_id,p_workspace,desired,p_key||':apply');
 RETURN jsonb_build_object('createdEntry',answer,'stoppedEntry',stopped);
END $$;
REVOKE ALL ON FUNCTION public.tracking_reconcile_timer(uuid,bigint,bigint,jsonb,text,uuid,uuid,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_reconcile_timer(uuid,bigint,bigint,jsonb,text,uuid,uuid,jsonb,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
