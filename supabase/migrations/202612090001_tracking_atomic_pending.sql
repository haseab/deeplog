-- Publish the recoverable draft and its blocking metadata in one transaction.
-- Stage one preserves legacy clients during the API/frontend rollout.
ALTER FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) SET SCHEMA tracking_private;
REVOKE ALL ON FUNCTION tracking_private.tracking_protections(text,uuid,text,jsonb,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.tracking_protections(p_account text,p_device uuid,p_operation text,p_rows jsonb DEFAULT '[]',p_sequence bigint DEFAULT 0,p_ledger uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 RETURN tracking_private.tracking_protections(p_account,p_device,p_operation,p_rows,p_sequence,p_ledger);
END $$;
REVOKE ALL ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_protections(text,uuid,text,jsonb,bigint,uuid) TO service_role;

CREATE FUNCTION public.tracking_publish_pending(p_account text,p_device uuid,p_rows jsonb,p_sequence bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE row jsonb; metadata jsonb:='[]'; published jsonb; pending jsonb;
BEGIN
 IF p_account IS NULL OR length(p_account)>200 OR p_device IS NULL OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows)>20 THEN
  RAISE EXCEPTION 'Invalid pending timer batch';
 END IF;
 FOR row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
  IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR
     (row-ARRAY['id','device','entryId','version','state','value','base','runningBase','updatedAt','createRequestId','dispatched','creationUncertain']::text[])<>'{}'::jsonb OR
     NOT row?&ARRAY['id','device','entryId','version','state','value','base','updatedAt'] OR
     (row->>'device')::uuid IS DISTINCT FROM p_device OR row->>'state' IS DISTINCT FROM 'active' OR
     coalesce((row->>'entryId')::bigint=0,true) OR
     jsonb_typeof(row->'updatedAt') IS DISTINCT FROM 'number' OR
     jsonb_typeof(row->'value') NOT IN('object','null') OR jsonb_typeof(row->'base') NOT IN('object','null') THEN
   RAISE EXCEPTION 'Invalid pending snapshot';
  END IF;
  metadata:=metadata||jsonb_build_array(jsonb_build_object(
   'id',row->'id','device',row->'device','entryId',CASE WHEN (row->>'entryId')::bigint>0 THEN row->'entryId' ELSE 'null'::jsonb END,
   'version',row->'version','state','active','scope',CASE WHEN row->'value'<>'null'::jsonb AND row->'value'->'stop'='null'::jsonb THEN 'timer' ELSE 'entry' END));
 END LOOP;
 -- Both functions take the same account advisory lock. An error storing any
 -- snapshot rolls back metadata, revision and device watermark changes too.
 published:=tracking_private.tracking_protections(p_account,p_device,'publish',metadata,p_sequence,NULL);
 pending:=public.tracking_pending_versions(p_account,p_device,'publish',p_rows);
 RETURN published||jsonb_build_object('pendingVersions',pending->'versions');
END $$;
REVOKE ALL ON FUNCTION public.tracking_publish_pending(text,uuid,jsonb,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_publish_pending(text,uuid,jsonb,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
