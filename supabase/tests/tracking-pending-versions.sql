BEGIN;
DO $$
DECLARE account text:='toggl:27:37'; phone uuid:='00000000-0000-4000-8000-000000000071'; desktop uuid:='00000000-0000-4000-8000-000000000072';
 draft uuid:='00000000-0000-4000-8000-000000000073'; claimed uuid:='00000000-0000-4000-8000-000000000074';
 metadata jsonb; snapshot jsonb; result jsonb;
BEGIN
 metadata:=jsonb_build_object('id',draft,'device',phone,'entryId',NULL,'version',1,'scope','timer','state','active');
 snapshot:=metadata-'scope'||jsonb_build_object('entryId',-41,'updatedAt',1,'base',NULL,'value',jsonb_build_object('id',-41,'description','Example pending activity','start','2026-01-01T10:00:00Z','stop',NULL,'duration',-1,'project_id',NULL,'tag_ids','[]'::jsonb),'createRequestId','00000000-0000-4000-8000-000000000075');
 PERFORM public.tracking_protections(account,phone,'publish',jsonb_build_array(metadata),1);
 PERFORM public.tracking_pending_versions(account,phone,'publish',jsonb_build_array(snapshot));
 result:=public.tracking_pending_versions(account,desktop,'list');
 IF result->'versions'->0->'value'->>'description'<>'Example pending activity' THEN RAISE EXCEPTION 'Other device cannot read draft'; END IF;
 IF public.tracking_pending_versions('toggl:28:37',desktop,'list')->'versions'<>'[]'::jsonb THEN RAISE EXCEPTION 'Draft leaked between accounts'; END IF;
 BEGIN
  PERFORM public.tracking_pending_versions(account,desktop,'claim','[]',draft,2,claimed,-42);
  RAISE EXCEPTION 'Stale choice accepted' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_pending_versions(account,desktop,'publish',jsonb_build_array(snapshot));
  RAISE EXCEPTION 'Other device overwrote draft' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 result:=public.tracking_pending_versions(account,desktop,'claim','[]',draft,1,claimed,-42);
 IF result->'claimed'->>'device'<>desktop::text OR (result->'claimed'->>'entryId')::bigint<>-42 OR result->'claimed'->'value'->>'id'<>'-42' THEN RAISE EXCEPTION 'Handoff identity mismatch'; END IF;
 IF NOT (result->'claimed'->>'creationUncertain')::boolean THEN RAISE EXCEPTION 'Handoff lost create uncertainty'; END IF;
 IF EXISTS(SELECT 1 FROM tracking_private.pending_versions WHERE id=draft) THEN RAISE EXCEPTION 'Resolved draft contents retained'; END IF;
 BEGIN
  PERFORM public.tracking_pending_versions(account,phone,'claim','[]',draft,1,gen_random_uuid(),-43);
  RAISE EXCEPTION 'Two devices claimed same version' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 BEGIN
  PERFORM public.tracking_protections(account,phone,'publish',jsonb_build_array(metadata||'{"version":2}'::jsonb),2);
  RAISE EXCEPTION 'Delayed source request revived resolved draft' USING ERRCODE='XX001';
 EXCEPTION WHEN raise_exception THEN NULL; END;
 PERFORM public.tracking_pending_versions(account,phone,'discard','[]',claimed,1);
 IF public.tracking_pending_versions(account,desktop,'list')->'versions'<>'[]'::jsonb THEN RAISE EXCEPTION 'Remote discard did not settle both devices'; END IF;
 IF has_table_privilege('authenticated','tracking_private.pending_versions','SELECT') THEN RAISE EXCEPTION 'Draft storage publicly readable'; END IF;
END $$;
ROLLBACK;
