-- Populated deployments may prebuild this index CONCURRENTLY before applying
-- the transactional migration, so active timer writes are not blocked.
CREATE INDEX IF NOT EXISTS time_entries_running
  ON public.time_entries(owner_id, start_time DESC, legacy_id DESC)
  WHERE deleted_at IS NULL AND stop_time IS NULL;
