BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000077');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000077',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000077',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000077';
 foreign_device uuid:='00000000-0000-4000-8000-000000000072';
 pending_id uuid:='00000000-0000-4000-8000-000000000073'; snapshot jsonb; account_key text;
 k uuid:='00000000-0000-4000-8000-000000000071'; a bigint; b bigint; result jsonb;
BEGIN
 a:=(public.tracking_timer_action(owner,37,'start','2026-01-01T09:00Z','{}',k::text)->'createdEntry'->>'id')::bigint;
 b:=(public.tracking_timer_action(owner,37,'start','2026-01-01T10:00Z','{"description":"initial"}','second')->'createdEntry'->>'id')::bigint;
 IF public.tracking_creation_results(owner,37,ARRAY[k])->k::text->'id' IS DISTINCT FROM to_jsonb(a) THEN RAISE EXCEPTION 'Missing receipt'; END IF;
 BEGIN
  PERFORM public.tracking_stop_entry(owner,37,'stop','2026-01-01T11:00Z','{}','stale',a);
  RAISE EXCEPTION 'Wrong timer stopped' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF; END;
 PERFORM public.tracking_mutate(owner,'entry','update',b,37,'{"description":"new","_deeplog_fields":{"description":"initial"}}','edit');
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',b,37,'{"description":"lost","_deeplog_fields":{"description":"initial"}}','race');
  RAISE EXCEPTION 'Lost edit' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Timer changed on another device' THEN RAISE; END IF; END;
 account_key:='deeplog:'||owner||':27:37';
 snapshot:=tracking_private.entry_json(owner,b);
 PERFORM public.tracking_publish_pending(account_key,foreign_device,jsonb_build_array(jsonb_build_object(
    'id',pending_id,'device',foreign_device,'entryId',b,'version',1,'state','active',
    'base',snapshot,'value',snapshot||'{"project_id":91}'::jsonb,'updatedAt',1)),1);
 -- A pending project edit does not block a conditional description patch.
 PERFORM public.tracking_mutate(owner,'entry','update',b,37,'{"description":"merged","_deeplog_fields":{"description":"new"}}','disjoint');
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',b,37,'{"project_id":92,"_deeplog_fields":{"project_id":null}}','overlap');
  RAISE EXCEPTION 'Unseen project edit ignored' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'Pending timer on another device' THEN RAISE; END IF; END;
 BEGIN
  PERFORM public.tracking_pending_batch(account_key,k,'discard',jsonb_build_array(
    jsonb_build_object('id',pending_id,'version',1),jsonb_build_object('id',k,'version',9)));
  RAISE EXCEPTION 'Expected batch rejection' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Pending version changed%' THEN RAISE; END IF; END;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.pending_versions WHERE id=pending_id) THEN RAISE EXCEPTION 'Partial discard'; END IF;
 PERFORM public.tracking_pending_batch(account_key,k,'discard',jsonb_build_array(jsonb_build_object('id',pending_id,'version',1)));
 result:=public.tracking_stop_entry(owner,37,'stop','2026-01-01T11:00Z','{}','stop',b);
 IF result->'stoppedEntry'->>'description' IS DISTINCT FROM 'merged' OR result IS DISTINCT FROM public.tracking_stop_entry(owner,37,'stop','2026-01-01T11:00Z','{}','stop',b) THEN RAISE EXCEPTION 'Incorrect replay'; END IF;
END $$;
ROLLBACK;
