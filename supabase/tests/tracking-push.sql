BEGIN;
SET LOCAL TIME ZONE 'UTC';
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000086');
INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled) VALUES('00000000-0000-4000-8000-000000000086',26,'UTC','{}',true);
INSERT INTO public.tracking_workspaces(owner_id,source_id,name,payload) VALUES('00000000-0000-4000-8000-000000000086',36,'Example workspace','{}');
SET LOCAL ROLE service_role;
DO $$
DECLARE who uuid:='00000000-0000-4000-8000-000000000086';cursor text;entry jsonb;delta jsonb;
BEGIN
 cursor:=tracking_revision(who);
 IF cursor IS NULL THEN RAISE EXCEPTION 'Missing initial revision'; END IF;
 entry:=tracking_mutate(who,'entry','create',NULL,36,'{"description":"Example activity","start":"2026-01-01T00:00:00Z","duration":0}','push-create');
 IF tracking_revision(who)::bigint<=cursor::bigint THEN RAISE EXCEPTION 'Commit did not advance revision'; END IF;
 delta:=tracking_read(who,'2026-01-01','2026-01-02',cursor::bigint);
 IF jsonb_array_length(delta->'timeEntries')<>1 THEN RAISE EXCEPTION 'Missing pushed delta'; END IF;
 cursor:=tracking_revision(who);
 IF tracking_revision(who)<>cursor THEN RAISE EXCEPTION 'Read changed revision'; END IF;
 PERFORM tracking_mutate(who,'entry','delete',(entry->>'id')::bigint,36,'{}','push-delete');
 delta:=tracking_read(who,'2026-01-01','2026-01-02',cursor::bigint);
 IF jsonb_array_length(delta->'removed')<>1 THEN RAISE EXCEPTION 'Missing deletion marker'; END IF;
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 BEGIN PERFORM tracking_revision('00000000-0000-4000-8000-000000000086');RAISE EXCEPTION 'Revision RPC exposed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
END $$;
ROLLBACK;
SELECT 'Push revision, incremental projection and access isolation passed';
