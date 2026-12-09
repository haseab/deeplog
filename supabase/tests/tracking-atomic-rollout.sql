BEGIN;
DO $$
#variable_conflict use_variable
DECLARE device uuid:='00000000-0000-4000-8000-000000000085'; id uuid:='00000000-0000-4000-8000-000000000086'; snapshot jsonb;
BEGIN
 -- Stage one must leave old clients working until the new builds are loaded.
 PERFORM public.tracking_protections('atomic-rollout-fixture',device,'publish',jsonb_build_array(jsonb_build_object('id',id,'device',device,'entryId',41,'version',1,'scope','entry','state','active')),1);
 snapshot:=jsonb_build_object('id',id,'device',device,'entryId',41,'version',1,'state','active','updatedAt',1,
  'value',jsonb_build_object('id',41,'description','Synthetic draft','start','2026-01-01T10:00:00Z','stop','2026-01-01T11:00:00Z','duration',3600,'project_id',NULL,'tag_ids','[]'::jsonb),'base',NULL);
 PERFORM public.tracking_pending_versions('atomic-rollout-fixture',device,'publish',jsonb_build_array(snapshot));
 IF NOT EXISTS(SELECT 1 FROM tracking_private.pending_versions p WHERE p.id=id) THEN RAISE EXCEPTION 'Legacy draft upload failed during rollout'; END IF;
 -- The same legacy identity can be upgraded to atomic publication without
 -- deleting, recreating or discarding its pending contents.
 PERFORM public.tracking_publish_pending('atomic-rollout-fixture',device,jsonb_build_array(jsonb_set(snapshot,'{version}','2')),2);
 IF NOT EXISTS(SELECT 1 FROM tracking_private.protected_versions v JOIN tracking_private.pending_versions p ON p.id=v.id WHERE v.id=id AND v.version=2 AND p.snapshot->>'version'='2') THEN RAISE EXCEPTION 'Legacy draft did not upgrade atomically'; END IF;
END $$;
ROLLBACK;
