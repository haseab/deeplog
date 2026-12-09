BEGIN;
DO $$
#variable_conflict use_variable
DECLARE
 account text:='atomic-publication-fixture';
 device uuid:='00000000-0000-4000-8000-000000000081';
 first_id uuid:='00000000-0000-4000-8000-000000000082';
 second_id uuid:='00000000-0000-4000-8000-000000000083';
 snapshot jsonb; second_snapshot jsonb; result jsonb; before_revision uuid; rejected boolean;
BEGIN
 snapshot:=jsonb_build_object('id',first_id,'device',device,'entryId',41,'version',1,'state','active','updatedAt',1,
  'value',jsonb_build_object('id',41,'description','Synthetic draft','start','2026-01-01T10:00:00Z','stop',NULL,'duration',-1,'project_id',NULL,'tag_ids','[]'::jsonb),'base',NULL);
 result:=public.tracking_publish_pending(account,device,jsonb_build_array(snapshot),1);
 IF jsonb_array_length(result->'pendingVersions')<>1 OR (result->'pendingVersions'->0)<>snapshot THEN RAISE EXCEPTION 'Draft not returned with its protection'; END IF;
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=first_id AND state='active' AND version=1 AND scope='timer') OR
    NOT EXISTS(SELECT 1 FROM tracking_private.pending_versions s WHERE s.id=first_id AND s.snapshot=snapshot) THEN RAISE EXCEPTION 'Atomic draft or protection missing'; END IF;
 SELECT revision INTO before_revision FROM tracking_private.protection_ledgers WHERE protection_ledgers.account=account;
 -- Fail during snapshot storage, after both metadata rows and the first new
 -- snapshot have been processed. Neither the batch nor watermark may advance.
 second_snapshot:=snapshot||jsonb_build_object('id',second_id,'entryId',42,'value',(snapshot->'value')||'{"id":42}');
 rejected:=false;
 BEGIN
  PERFORM public.tracking_publish_pending(account,device,jsonb_build_array(second_snapshot,jsonb_set(snapshot,'{value,description}','"Changed at same version"')),2);
 EXCEPTION WHEN raise_exception THEN rejected:=true;
 END;
 IF NOT rejected THEN RAISE EXCEPTION 'Same-version edit was accepted'; END IF;
 IF EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=second_id) OR EXISTS(SELECT 1 FROM tracking_private.pending_versions WHERE id=second_id) THEN RAISE EXCEPTION 'Failed batch left partial publication'; END IF;
 IF (SELECT sequence FROM tracking_private.protection_devices d WHERE d.account=account AND d.device=device)<>1 OR
    (SELECT revision FROM tracking_private.protection_ledgers l WHERE l.account=account)<>before_revision THEN RAISE EXCEPTION 'Failed publication advanced ledger or watermark'; END IF;
 -- Losing the response does not lose either committed half. A repeated device
 -- sequence is rejected while the full copy remains available to another browser.
 rejected:=false;
 BEGIN PERFORM public.tracking_publish_pending(account,device,jsonb_build_array(snapshot),1);
 EXCEPTION WHEN serialization_failure THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Replayed sequence accepted'; END IF;
 result:=public.tracking_pending_versions(account,'00000000-0000-4000-8000-000000000084','list');
 IF result->'versions'<>jsonb_build_array(snapshot) THEN RAISE EXCEPTION 'Committed draft not recoverable after lost response'; END IF;
 snapshot:=jsonb_set(snapshot,'{version}','2');
 PERFORM public.tracking_publish_pending(account,device,jsonb_build_array(snapshot),2);
 rejected:=false;
 BEGIN PERFORM public.tracking_publish_pending(account,device,jsonb_build_array(jsonb_set(snapshot,'{version}','1')),3);
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected OR (SELECT version FROM tracking_private.protected_versions WHERE id=first_id)<>2 THEN RAISE EXCEPTION 'Older snapshot replaced newer publication'; END IF;
 rejected:=false;
 BEGIN PERFORM public.tracking_protections(account,device,'publish',jsonb_build_array(jsonb_build_object('id',second_id,'device',device,'entryId',42,'version',1,'scope','entry','state','active')),3);
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected OR EXISTS(SELECT 1 FROM tracking_private.protected_versions WHERE id=second_id) THEN RAISE EXCEPTION 'Legacy publication created an orphan'; END IF;
 rejected:=false;
 BEGIN PERFORM public.tracking_publish_pending(account,'00000000-0000-4000-8000-000000000084',jsonb_build_array(snapshot),1);
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Foreign device published a draft'; END IF;
 IF has_function_privilege('anon','public.tracking_publish_pending(text,uuid,jsonb,bigint)','EXECUTE') OR
    has_function_privilege('authenticated','public.tracking_publish_pending(text,uuid,jsonb,bigint)','EXECUTE') OR
    has_function_privilege('service_role','tracking_private.tracking_protections(text,uuid,text,jsonb,bigint,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Publication privileges too broad'; END IF;
 PERFORM public.tracking_protections(account,device,'resolve',jsonb_build_array(jsonb_build_object('id',first_id,'device',device,'entryId',41,'version',3,'scope','timer','state','resolved')),3);
 IF EXISTS(SELECT 1 FROM tracking_private.pending_versions WHERE id=first_id) THEN RAISE EXCEPTION 'Resolved draft contents retained'; END IF;
 rejected:=false;
 BEGIN PERFORM public.tracking_publish_pending(account,device,jsonb_build_array(jsonb_set(snapshot,'{version}','4')),4);
 EXCEPTION WHEN raise_exception THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'Resolved draft revived'; END IF;
END $$;
ROLLBACK;
