BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000097');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled) VALUES('00000000-0000-4000-8000-000000000097',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000097',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000097';account text:='deeplog:'||owner||':27:37';
 phone uuid:='00000000-0000-4000-8000-000000000091';laptop uuid:='00000000-0000-4000-8000-000000000092';
 draft_id uuid:='00000000-0000-4000-8000-000000000093';row jsonb;entry jsonb;result jsonb;changed jsonb;revision uuid;older uuid;
BEGIN
 entry:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example private activity","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}','seed');
 -- Both devices register before going offline. Inspection by a legacy write guard
 -- must not invent a device that would prevent future consensus.
 PERFORM public.tracking_protections(account,laptop,'list');
 PERFORM public.tracking_protections(account,'00000000-0000-4000-8000-000000000099','inspect');
 row:=jsonb_build_object('id',draft_id,'device',phone,'entryId',entry->'id','version',1,'scope','entry','state','active');
 result:=public.tracking_protections(account,phone,'publish',jsonb_build_array(row),1);
 older:=(result->>'ledger')::uuid;
 IF jsonb_array_length(result->'versions')<>1 OR ((result->'versions'->0)-ARRAY['id','device','entryId','version','scope','state']::text[])<>'{}' THEN RAISE EXCEPTION 'Shared response exceeded metadata allowlist'; END IF;
 IF (SELECT count(*) FROM information_schema.columns WHERE table_schema='tracking_private' AND table_name='protected_versions')<>7 THEN RAISE EXCEPTION 'Shared storage includes extra fields'; END IF;
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='tracking_private' AND table_name IN('protected_versions','protection_devices','protection_ledgers') AND (column_name LIKE '%%expire%%' OR column_name IN('payload','description','base','value'))) THEN RAISE EXCEPTION 'Sync stores timer contents or a timeout'; END IF;
 BEGIN
  PERFORM public.tracking_protections(account,phone,'publish',jsonb_build_array(row||'{"value":"private"}'::jsonb),2);
  RAISE EXCEPTION 'Snapshot contents accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,37,'{"start":"2026-01-01T09:00:00Z"}','blocked-laptop');
  RAISE EXCEPTION 'Laptop bypassed pending phone protection' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,37,jsonb_build_object('start','2026-01-01T09:00:00Z','_deeplog_device',phone,'_deeplog_protection',draft_id,'_deeplog_expected',jsonb_build_object('start','2026-01-01T08:00:00Z','stop',entry->'stop')),'stale-phone');
  RAISE EXCEPTION 'Stale timing accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_protections(account,phone,'ack','[]',2,older);
  RAISE EXCEPTION 'Unsaved local work acknowledged' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 changed:=public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,37,jsonb_build_object('start','2026-01-01T09:00:00Z','_deeplog_device',phone,'_deeplog_protection',draft_id,'_deeplog_expected',jsonb_build_object('start',entry->'start','stop',entry->'stop')),'valid-phone');
 IF (changed->>'start')::timestamptz<>'2026-01-01T09:00:00Z'::timestamptz THEN RAISE EXCEPTION 'Valid phone save failed'; END IF;
 result:=public.tracking_protections(account,phone,'resolve',jsonb_build_array(row||'{"version":2,"state":"resolved"}'::jsonb),2);
 revision:=(result->>'ledger')::uuid;
 BEGIN
  PERFORM public.tracking_protections(account,laptop,'ack','[]',1,older);
  RAISE EXCEPTION 'Old ledger acknowledged new edits' USING ERRCODE='XX001';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 PERFORM public.tracking_protections(account,phone,'ack','[]',3,revision);
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=draft_id AND state='resolved') THEN RAISE EXCEPTION 'One device acknowledgment prematurely deleted pending sync'; END IF;
 -- Arbitrarily many reads cannot age out the record while the laptop is away.
 FOR i IN 1..20 LOOP PERFORM public.tracking_protections(account,phone,'list'); END LOOP;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=draft_id) THEN RAISE EXCEPTION 'Offline device lost its reconciliation record'; END IF;
 BEGIN
  PERFORM public.tracking_protections(account,phone,'publish',jsonb_build_array(row||'{"version":3}'::jsonb),4);
  RAISE EXCEPTION 'Resolved record revived before consensus' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_mutate(owner,'entry','update',(entry->>'id')::bigint,37,jsonb_build_object('start','2026-01-01T07:00:00Z','_deeplog_device',phone,'_deeplog_protection',draft_id),'delayed-original');
  RAISE EXCEPTION 'Released command replayed' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 result:=public.tracking_protections(account,laptop,'ack','[]',1,revision);
 IF jsonb_array_length(result->'versions')<>0 OR EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=draft_id) THEN RAISE EXCEPTION 'Matching ledgers retained settled records'; END IF;
 IF jsonb_array_length(result->'devices')<>2 THEN RAISE EXCEPTION 'Write inspection created a phantom device'; END IF;
 -- The old request has a lower device sequence even after per-timer records
 -- were deleted. No forever-growing per-timer tombstones are needed.
 BEGIN
  PERFORM public.tracking_protections(account,phone,'publish',jsonb_build_array(row),1);
  RAISE EXCEPTION 'Delayed request recreated a deleted record' USING ERRCODE='XX001';
 EXCEPTION WHEN serialization_failure THEN NULL; END;
 result:=public.tracking_protections('toggl:18:32',phone,'list');
 IF jsonb_array_length(result->'versions')<>0 OR jsonb_array_length(result->'devices')<>1 THEN RAISE EXCEPTION 'Ledger leaked across accounts'; END IF;
END $$;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM public.tracking_protections('toggl:17:31','00000000-0000-4000-8000-000000000091','list');RAISE EXCEPTION 'Browser bypassed API account validation' USING ERRCODE='XX001';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
RESET ROLE;
ROLLBACK;
SELECT 'Metadata-only sync, offline retention, ledger consensus deletion and replay rejection passed';
