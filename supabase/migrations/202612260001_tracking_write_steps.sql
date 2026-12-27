-- One durable, account-scoped claim before any external effect. No tokens,
-- descriptions, request bodies or client-supplied account selectors.
CREATE TABLE tracking_private.provider_operations (
  actor bigint NOT NULL, workspace bigint NOT NULL, operation uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('start','split','combine','edit','delete')),
  phase text NOT NULL CHECK (phase IN ('claimed','updated','creating','deleting','confirmed')),
  source_id bigint, result_id bigint, changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor,workspace,operation)
);
REVOKE ALL ON tracking_private.provider_operations FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.tracking_provider_step(p_actor bigint,p_workspace bigint,p_operation uuid,
  p_kind text,p_phase text,p_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r tracking_private.provider_operations;
BEGIN
  IF p_phase='read' THEN
    SELECT * INTO r FROM tracking_private.provider_operations
    WHERE actor=p_actor AND workspace=p_workspace AND operation=p_operation;
    IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
  ELSIF p_phase='claimed' THEN
    INSERT INTO tracking_private.provider_operations(actor,workspace,operation,kind,phase,source_id)
    VALUES(p_actor,p_workspace,p_operation,p_kind,p_phase,p_id)
    ON CONFLICT DO NOTHING RETURNING * INTO r;
    IF NOT FOUND THEN RETURN jsonb_build_object('duplicate',true); END IF;
  ELSE
    UPDATE tracking_private.provider_operations SET phase=p_phase,changed_at=now(),
      result_id=CASE WHEN p_phase='confirmed' THEN p_id ELSE NULL END
    WHERE actor=p_actor AND workspace=p_workspace AND operation=p_operation AND kind=p_kind AND (
      (p_phase='updated' AND phase='claimed' AND source_id=p_id) OR
      (p_phase='creating' AND phase IN ('updated','claimed') AND kind IN ('start','split')) OR
      (p_phase='deleting' AND phase='updated' AND kind='combine') OR
      (p_phase='confirmed' AND p_id>0 AND
        (phase='creating' OR (phase='deleting' AND source_id=p_id) OR
        (phase='claimed' AND kind IN ('edit','delete') AND source_id=p_id))))
    RETURNING * INTO r;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected provider operation phase'; END IF;
  END IF;
  RETURN jsonb_build_object('kind',r.kind,'phase',r.phase,'source',r.source_id,'result',r.result_id);
END $$;
REVOKE ALL ON FUNCTION public.tracking_provider_step(bigint,bigint,uuid,text,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_provider_step(bigint,bigint,uuid,text,text,bigint) TO service_role;

CREATE FUNCTION public.tracking_transform_receipt(p_owner uuid,p_workspace bigint,p_key text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT reply FROM tracking_private.entry_operations
  WHERE owner_id=p_owner AND key=p_key AND (reply->'updatedEntry'->>'workspace_id')::bigint=p_workspace
$$;
REVOKE ALL ON FUNCTION public.tracking_transform_receipt(uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_transform_receipt(uuid,bigint,text) TO service_role;

-- Replay only a submitted, still-owned split. Lock in the same order as the
-- original transaction. An old receipt proves completion, never current state.
CREATE FUNCTION public.tracking_resume_split(p_owner uuid,p_workspace bigint,p_action text,p_key text,
  p_device text,p_writer text,p_body jsonb,p_sequence bigint,p_protection uuid,p_version bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor bigint; account_key text; saved jsonb; pending jsonb; target bigint; expected jsonb;
BEGIN
  SELECT toggl_user_id INTO actor FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
  IF NOT FOUND OR p_action IS DISTINCT FROM 'split' THEN RAISE EXCEPTION 'Invalid split recovery'; END IF;
  account_key:='deeplog:'||p_owner||':'||actor||':'||p_workspace;
  PERFORM pg_advisory_xact_lock(hashtextextended(account_key,9401));
  SELECT v.snapshot INTO pending FROM tracking_private.protected_versions p
    JOIN tracking_private.pending_versions v ON v.id=p.id
    WHERE p.account=account_key AND p.id=p_protection AND p.version=p_version AND p.device::text=p_device
      AND p.state='active' AND p.entry_id IS NULL AND v.snapshot->>'createRequestId'=p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Timer protection released'; END IF;
  target:=(p_body->'entryIds'->>0)::bigint;
  expected:=p_body->'expected'->target::text;
  saved:=tracking_private.entry_json(p_owner,target);
  IF saved IS NULL OR expected IS NULL OR (saved->>'workspace_id')::bigint IS DISTINCT FROM p_workspace
    OR (saved->>'start')::timestamptz IS DISTINCT FROM (expected->>'start')::timestamptz
    OR (saved->>'stop')::timestamptz IS DISTINCT FROM (expected->>'stop')::timestamptz
    OR saved->>'description' IS DISTINCT FROM pending->'value'->>'description'
    OR saved->>'project_id' IS DISTINCT FROM pending->'value'->>'project_id'
    OR saved->'tag_ids' IS DISTINCT FROM pending->'value'->'tag_ids'
  THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
  RETURN public.tracking_entry_transform(p_owner,p_workspace,p_action,p_key,p_device,p_writer,p_body,p_sequence);
END $$;
REVOKE ALL ON FUNCTION public.tracking_resume_split(uuid,bigint,text,text,text,text,jsonb,bigint,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_resume_split(uuid,bigint,text,text,text,text,jsonb,bigint,uuid,bigint) TO service_role;
