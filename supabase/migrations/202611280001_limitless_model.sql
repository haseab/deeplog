-- Limitless-compatible records. Original payloads stay outside hot query rows.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE SCHEMA IF NOT EXISTS limitless_private;
REVOKE ALL ON SCHEMA limitless_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA limitless_private TO authenticated, service_role;

CREATE TABLE limitless_private.source_payloads (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL,
  kind text NOT NULL,
  source_id text NOT NULL,
  revision text NOT NULL DEFAULT '',
  payload jsonb NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, source, kind, source_id, revision)
);

CREATE TABLE public.lifelogs (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text COLLATE "C" NOT NULL,
  title text COLLATE "C",
  markdown text COLLATE "C",
  start_time timestamptz NOT NULL,
  end_time timestamptz,
  updated_at timestamptz,
  is_starred boolean NOT NULL DEFAULT false,
  source text NOT NULL,
  payload_id uuid,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, id, start_time),
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);
CREATE INDEX lifelogs_timeline_idx
  ON public.lifelogs(owner_id, start_time DESC, id DESC);
CREATE INDEX lifelogs_starred_idx
  ON public.lifelogs(owner_id, start_time DESC, id DESC) WHERE is_starred;
CREATE INDEX lifelogs_title_trgm_idx ON public.lifelogs USING gin
  (title extensions.gin_trgm_ops);
CREATE INDEX lifelogs_markdown_trgm_idx ON public.lifelogs USING gin
  (markdown extensions.gin_trgm_ops);

CREATE TABLE public.transcript_segments (
  owner_id uuid NOT NULL,
  lifelog_id text COLLATE "C" NOT NULL,
  node_path text COLLATE "C" NOT NULL,
  parent_path text COLLATE "C",
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  type text NOT NULL,
  content text COLLATE "C",
  speaker_name text,
  speaker_identifier text,
  start_time timestamptz,
  end_time timestamptz,
  start_offset_ms numeric,
  end_offset_ms numeric,
  lifelog_start_time timestamptz NOT NULL,
  extra_json jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(extra_json) = 'object'),
  PRIMARY KEY (owner_id, lifelog_id, node_path),
  UNIQUE (owner_id, lifelog_id, ordinal),
  FOREIGN KEY (owner_id, lifelog_id, lifelog_start_time)
    REFERENCES public.lifelogs(owner_id, id, start_time)
    ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (owner_id, lifelog_id, parent_path)
    REFERENCES public.transcript_segments(owner_id, lifelog_id, node_path)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  -- Strictly increasing path lengths rule out cycles without a write-time scan.
  CHECK (parent_path IS NULL OR
    (length(node_path) > length(parent_path) AND starts_with(node_path, parent_path)))
);
CREATE INDEX transcript_segments_tree_idx
  ON public.transcript_segments(owner_id, lifelog_id, parent_path, ordinal);
CREATE INDEX transcript_segments_timeline_idx
  ON public.transcript_segments
    (owner_id, lifelog_start_time DESC, lifelog_id DESC, ordinal DESC);
CREATE INDEX transcript_segments_time_idx
  ON public.transcript_segments(owner_id, start_time, lifelog_id, ordinal)
  WHERE start_time IS NOT NULL;
CREATE INDEX transcript_segments_content_trgm_idx
  ON public.transcript_segments USING gin
    (content extensions.gin_trgm_ops);

CREATE TABLE public.chats (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text COLLATE "C" NOT NULL,
  summary text COLLATE "C",
  created_at timestamptz,
  started_at timestamptz,
  visibility text,
  payload_id uuid,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);
CREATE INDEX chats_timeline_idx ON public.chats(owner_id, created_at DESC, id DESC);
CREATE TABLE public.chat_messages (
  owner_id uuid NOT NULL,
  chat_id text COLLATE "C" NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  message_id text,
  text text COLLATE "C",
  role text,
  user_name text,
  created_at timestamptz,
  tool_calls_json jsonb,
  tool_results_json jsonb,
  extra_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (owner_id, chat_id, ordinal),
  FOREIGN KEY (owner_id, chat_id) REFERENCES public.chats(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX chat_messages_text_trgm_idx ON public.chat_messages USING gin
  (text extensions.gin_trgm_ops);

CREATE TABLE public.meetings (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text COLLATE "C" NOT NULL,
  title text,
  start_time timestamptz,
  end_time timestamptz,
  description text,
  participants jsonb,
  notes jsonb,
  summaries jsonb,
  transcript text COLLATE "C",
  payload_id uuid,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);
CREATE INDEX meetings_timeline_idx ON public.meetings(owner_id, start_time DESC, id DESC);
CREATE INDEX meetings_transcript_trgm_idx ON public.meetings USING gin
  (transcript extensions.gin_trgm_ops);

CREATE TABLE public.reminders (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text COLLATE "C" NOT NULL,
  title text,
  message_body text,
  status text,
  created_at timestamptz,
  updated_at timestamptz,
  due_at timestamptz,
  completed_at timestamptz,
  source_reference jsonb,
  payload_id uuid,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);
CREATE INDEX reminders_due_idx ON public.reminders(owner_id, status, due_at, id);

CREATE TABLE public.pendants (
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  id text COLLATE "C" NOT NULL,
  device_serial text,
  firmware_version text,
  payload_id uuid,
  PRIMARY KEY (owner_id, id),
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);
CREATE TABLE public.user_preferences (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id),
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_id uuid,
  FOREIGN KEY (owner_id, payload_id)
    REFERENCES limitless_private.source_payloads(owner_id, id)
);

-- Collection state is server-written. These tables do not send device commands.
CREATE TABLE public.audio_chunks (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  pendant_id text COLLATE "C" NOT NULL,
  stream_id uuid NOT NULL,
  first_page bigint NOT NULL CHECK (first_page >= 0),
  last_page bigint NOT NULL CHECK (last_page >= first_page),
  object_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  recorded_start timestamptz,
  recorded_end timestamptz,
  uploaded_at timestamptz,
  transcribed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, pendant_id, stream_id, first_page, last_page),
  UNIQUE (owner_id, object_key),
  FOREIGN KEY (owner_id, pendant_id) REFERENCES public.pendants(owner_id, id)
);
CREATE INDEX audio_chunks_pending_idx ON public.audio_chunks(owner_id, created_at, id)
  WHERE transcribed_at IS NULL;

CREATE TABLE public.transcription_jobs (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  chunk_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','processing','retry','complete','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  run_after timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, chunk_id),
  FOREIGN KEY (owner_id, chunk_id) REFERENCES public.audio_chunks(owner_id, id),
  CHECK ((state = 'processing' AND lease_id IS NOT NULL AND lease_expires_at IS NOT NULL) OR
    (state <> 'processing' AND lease_id IS NULL AND lease_expires_at IS NULL)),
  CHECK ((state = 'complete') = (completed_at IS NOT NULL))
);
CREATE INDEX transcription_jobs_ready_idx ON public.transcription_jobs(run_after, id)
  WHERE state IN ('queued','retry');
CREATE INDEX transcription_jobs_lease_idx ON public.transcription_jobs(lease_expires_at, id)
  WHERE state = 'processing';

CREATE TABLE public.device_checkpoints (
  owner_id uuid NOT NULL,
  pendant_id text COLLATE "C" NOT NULL,
  stream_id uuid NOT NULL,
  first_page bigint NOT NULL CHECK (first_page >= 0),
  durable_through_page bigint,
  transcribed_through_page bigint,
  acknowledged_through_page bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, pendant_id, stream_id),
  FOREIGN KEY (owner_id, pendant_id) REFERENCES public.pendants(owner_id, id),
  CHECK (durable_through_page IS NULL OR durable_through_page >= first_page),
  CHECK (transcribed_through_page IS NULL OR
    (durable_through_page IS NOT NULL AND transcribed_through_page BETWEEN first_page AND durable_through_page)),
  CHECK (acknowledged_through_page IS NULL OR
    (durable_through_page IS NOT NULL AND acknowledged_through_page BETWEEN first_page AND durable_through_page))
);

DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'lifelogs','transcript_segments','chats','chat_messages','meetings','reminders',
    'pendants','user_preferences','audio_chunks','transcription_jobs','device_checkpoints'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format(
      'CREATE POLICY owner_read ON public.%I FOR SELECT TO authenticated USING (owner_id = (SELECT auth.uid()))', t);
  END LOOP;
END
$policies$;
ALTER TABLE limitless_private.source_payloads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON limitless_private.source_payloads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON limitless_private.source_payloads TO authenticated;
GRANT ALL ON limitless_private.source_payloads TO service_role;
CREATE POLICY owner_read ON limitless_private.source_payloads
  FOR SELECT TO authenticated USING (owner_id = (SELECT auth.uid()));
GRANT UPDATE (is_starred) ON public.lifelogs TO authenticated;
CREATE POLICY owner_star ON public.lifelogs FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid())) WITH CHECK (owner_id = (SELECT auth.uid()));
NOTIFY pgrst, 'reload schema';
