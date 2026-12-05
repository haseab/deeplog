BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000087'),('00000000-0000-4000-8000-000000000088');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled,sync_enabled)
SELECT id,CASE WHEN id='00000000-0000-4000-8000-000000000087' THEN 27 ELSE 28 END,'UTC','{}',true,false FROM auth.users WHERE id IN('00000000-0000-4000-8000-000000000087','00000000-0000-4000-8000-000000000088');
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000087',37,'Example workspace','{}');
DO $$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000087';other uuid:='00000000-0000-4000-8000-000000000088';key text:='00000000-0000-4000-8000-000000000083';answer jsonb;
BEGIN
 IF public.tracking_creation_receipt(owner,key)->>'entry_id' IS NOT NULL THEN RAISE EXCEPTION 'Invented receipt';END IF;
 answer:=public.tracking_mutate(owner,'entry','create',NULL,37,'{"description":"Example activity","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}',key||':2');
 IF public.tracking_creation_receipt(owner,key)->'entry_id'<>answer->'id' THEN RAISE EXCEPTION 'Lost creation receipt';END IF;
 IF public.tracking_creation_receipt(other,key)->>'entry_id' IS NOT NULL THEN RAISE EXCEPTION 'Cross-owner receipt exposed';END IF;
 IF has_function_privilege('authenticated','public.tracking_creation_receipt(uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'Receipt directly exposed';END IF;
END $$;
ROLLBACK;
