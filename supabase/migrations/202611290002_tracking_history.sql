-- Native identities and source provenance are separate, so Toggl can be retired.
CREATE SCHEMA IF NOT EXISTS tracking_private;
REVOKE ALL ON SCHEMA tracking_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA tracking_private TO service_role;

CREATE TABLE public.tracking_accounts (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id),
  toggl_user_id bigint NOT NULL UNIQUE,
  timezone text NOT NULL,
  profile jsonb NOT NULL,
  storage_enabled boolean NOT NULL DEFAULT false,
  sync_enabled boolean NOT NULL DEFAULT false,
  imported_at timestamptz,
  source_watermark timestamptz
);
CREATE TABLE public.tracking_workspaces (
  owner_id uuid NOT NULL REFERENCES auth.users(id), source_id bigint NOT NULL,
  name text, organization_id bigint, payload jsonb NOT NULL,
  PRIMARY KEY(owner_id,source_id)
);
CREATE TABLE public.tracking_projects (
  owner_id uuid NOT NULL REFERENCES auth.users(id), source_id bigint NOT NULL,
  workspace_source_id bigint NOT NULL, name text, active boolean,
  color text, payload jsonb NOT NULL, partial_metadata boolean NOT NULL DEFAULT false,
  PRIMARY KEY(owner_id,source_id),
  FOREIGN KEY(owner_id,workspace_source_id) REFERENCES public.tracking_workspaces(owner_id,source_id)
);
CREATE TABLE public.tracking_tags (
  owner_id uuid NOT NULL REFERENCES auth.users(id), source_id bigint NOT NULL,
  workspace_source_id bigint NOT NULL, name text, payload jsonb NOT NULL,
  PRIMARY KEY(owner_id,source_id),
  FOREIGN KEY(owner_id,workspace_source_id) REFERENCES public.tracking_workspaces(owner_id,source_id)
);
CREATE TABLE public.tracking_tasks (
  owner_id uuid NOT NULL REFERENCES auth.users(id), source_id bigint NOT NULL,
  project_source_id bigint, name text, payload jsonb NOT NULL,
  partial_metadata boolean NOT NULL DEFAULT false,
  PRIMARY KEY(owner_id,source_id),
  FOREIGN KEY(owner_id,project_source_id) REFERENCES public.tracking_projects(owner_id,source_id)
);
-- Compatibility IDs keep existing callers stable. UUIDs remain the canonical IDs.
CREATE SEQUENCE tracking_private.compatibility_ids START WITH 8000000000000000 MAXVALUE 9007199254740991;
CREATE TABLE public.time_entries (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  legacy_id bigint NOT NULL DEFAULT nextval('tracking_private.compatibility_ids'),
  toggl_id bigint,
  workspace_source_id bigint NOT NULL, user_source_id bigint NOT NULL,
  project_source_id bigint, task_source_id bigint,
  description text NOT NULL,
  description_sha256 text NOT NULL CHECK(length(description_sha256)=64),
  start_time timestamptz NOT NULL, stop_time timestamptz,
  duration_ms bigint, source_duration_seconds bigint,
  billable boolean, deleted_at timestamptz,
  source_updated_at timestamptz, source_observed_at timestamptz NOT NULL,
  source_local_date date NOT NULL,
  revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,id), UNIQUE(owner_id,legacy_id), UNIQUE(owner_id,toggl_id),
  FOREIGN KEY(owner_id,workspace_source_id) REFERENCES public.tracking_workspaces(owner_id,source_id),
  FOREIGN KEY(owner_id,project_source_id) REFERENCES public.tracking_projects(owner_id,source_id),
  FOREIGN KEY(owner_id,task_source_id) REFERENCES public.tracking_tasks(owner_id,source_id),
  CHECK(legacy_id>0 AND legacy_id<=9007199254740991),
  CHECK(description_sha256=encode(sha256(convert_to(description,'UTF8')),'hex'))
);
CREATE INDEX time_entries_timeline ON public.time_entries(owner_id,start_time DESC,legacy_id DESC) WHERE deleted_at IS NULL;
CREATE INDEX time_entries_project ON public.time_entries(owner_id,project_source_id,start_time DESC) WHERE deleted_at IS NULL;
CREATE INDEX time_entries_local_date ON public.time_entries(owner_id,source_local_date) WHERE deleted_at IS NULL;
CREATE INDEX time_entries_description ON public.time_entries USING gin(description extensions.gin_trgm_ops);
CREATE TABLE public.time_entry_tags (
  owner_id uuid NOT NULL, entry_legacy_id bigint NOT NULL, tag_source_id bigint NOT NULL,
  ordinal integer NOT NULL CHECK(ordinal>=0),
  PRIMARY KEY(owner_id,entry_legacy_id,tag_source_id),
  FOREIGN KEY(owner_id,entry_legacy_id) REFERENCES public.time_entries(owner_id,legacy_id),
  FOREIGN KEY(owner_id,tag_source_id) REFERENCES public.tracking_tags(owner_id,source_id)
);
CREATE INDEX time_entry_tags_lookup ON public.time_entry_tags(owner_id,tag_source_id,entry_legacy_id);
CREATE TABLE tracking_private.source_records (
  owner_id uuid NOT NULL REFERENCES auth.users(id), kind text NOT NULL,
  source_id text NOT NULL, sha256 text NOT NULL CHECK(length(sha256)=64),
  payload_text text NOT NULL, payload jsonb NOT NULL, observed_at timestamptz NOT NULL,
  PRIMARY KEY(owner_id,kind,source_id,sha256),
  CHECK(sha256=encode(sha256(convert_to(payload_text,'UTF8')),'hex')),
  CHECK(payload=payload_text::jsonb)
);
CREATE TABLE tracking_private.import_batches (
  owner_id uuid NOT NULL REFERENCES auth.users(id), archive_id text NOT NULL,
  batch_no integer NOT NULL, sha256 text NOT NULL, counts jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,archive_id,batch_no)
);
CREATE TABLE tracking_private.schema_migrations (
  name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
);
DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tracking_accounts','tracking_workspaces','tracking_projects','tracking_tags','tracking_tasks','time_entries','time_entry_tags'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated',t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role',t);
    EXECUTE format('CREATE POLICY owner_read ON public.%I FOR SELECT TO authenticated USING(owner_id=(SELECT auth.uid()))',t);
  END LOOP;
END $policies$;
ALTER TABLE tracking_private.source_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_private.import_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA tracking_private FROM PUBLIC,anon,authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA tracking_private TO service_role;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA tracking_private TO service_role;
NOTIFY pgrst,'reload schema';
