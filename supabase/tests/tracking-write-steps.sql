DO $$
DECLARE k uuid:='10000000-0000-4000-8000-000000000001';
BEGIN
  ASSERT public.tracking_provider_step(11,22,k,'split','claimed',41)->>'duplicate'='true';
  ASSERT public.tracking_provider_step(12,22,k,NULL,'read')='{}'::jsonb;
  ASSERT public.tracking_provider_step(11,23,k,NULL,'read')='{}'::jsonb;
  ASSERT public.tracking_provider_step(11,22,k,'split','updated',41)->>'phase'='updated';
  ASSERT public.tracking_provider_step(11,22,k,'split','creating')->>'phase'='creating';
  ASSERT public.tracking_provider_step(11,22,k,'split','confirmed',42)->>'result'='42';
  ASSERT public.tracking_provider_step(11,22,k,NULL,'read')->>'result'='42';
  ASSERT NOT has_function_privilege('authenticated','public.tracking_provider_step(bigint,bigint,uuid,text,text,bigint)','EXECUTE');
  ASSERT NOT has_table_privilege('anon','tracking_private.provider_operations','SELECT');
  BEGIN
    PERFORM public.tracking_provider_step(11,22,k,'split','creating');
    RAISE EXCEPTION 'Repeated write' USING ERRCODE='22000';
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
END $$;

BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000081');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled)
 VALUES('00000000-0000-4000-8000-000000000081',27,'UTC','{}',true,false);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload)
 VALUES('00000000-0000-4000-8000-000000000081',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000081'; device uuid:=gen_random_uuid();
 writer text:=gen_random_uuid()::text; protection uuid:=gen_random_uuid(); k text:=gen_random_uuid()::text;
 source jsonb; snapshot jsonb; body jsonb; result jsonb;
BEGIN
 source:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example","start":"2026-01-01T10:00:00Z","duration":-1}','seed-running');
 snapshot:=jsonb_build_object('id',protection,'device',device,'entryId',-1,'version',1,'state','active','updatedAt',1,
  'createRequestId',k,'value',jsonb_build_object('id',-1,'description','Example','start','2026-01-01T10:09:00Z','stop',NULL,
  'duration',-1,'project_id',NULL,'tag_ids','[]'::jsonb),'base',NULL);
 PERFORM public.tracking_publish_pending('deeplog:'||owner||':27:37',device,jsonb_build_array(snapshot),1);
 body:=jsonb_build_object('entryIds',jsonb_build_array(source->'id'),'offsetMinutes',1,'isReverse',false,'at','2026-01-01T10:10:00Z',
   'expected',jsonb_build_object(source->>'id',jsonb_build_object('start',source->'start','stop',NULL)));
 BEGIN
   PERFORM public.tracking_resume_split(owner,37,'split',k,device::text,writer,body,1,protection,2);
   RAISE EXCEPTION 'Stale recovery accepted' USING ERRCODE='22000';
 EXCEPTION WHEN raise_exception THEN NULL;
 END;
 result:=public.tracking_resume_split(owner,37,'split',k,device::text,writer,body,1,protection,1);
 ASSERT result=public.tracking_transform_receipt(owner,37,k);
 ASSERT public.tracking_transform_receipt(owner,38,k) IS NULL;
 ASSERT (result->'createdEntry'->>'start')::timestamptz='2026-01-01T10:09:00Z';
 ASSERT (result->'updatedEntry'->>'stop')::timestamptz='2026-01-01T10:09:00Z';
END $$;
ROLLBACK;
