-- A valid dated page anchors pre-sync pages from the same device boot run.
CREATE TABLE public.device_clock_anchors (
  owner_id uuid NOT NULL,
  pendant_id text NOT NULL,
  stream_id uuid NOT NULL,
  run_id bigint NOT NULL CHECK(run_id>=0),
  boot_epoch_ms bigint NOT NULL CHECK(boot_epoch_ms>=1577836800000 AND boot_epoch_ms<4102444800000),
  observed_page bigint NOT NULL CHECK(observed_page>=0 AND observed_page<4294967295),
  source_chunk_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,pendant_id,stream_id,run_id),
  FOREIGN KEY(owner_id,pendant_id,stream_id) REFERENCES public.device_checkpoints(owner_id,pendant_id,stream_id),
  FOREIGN KEY(owner_id,source_chunk_id) REFERENCES public.audio_chunks(owner_id,id)
);
ALTER TABLE public.device_clock_anchors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_clock_anchors FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.device_clock_anchors TO authenticated;
GRANT ALL ON public.device_clock_anchors TO service_role;
CREATE POLICY own_device_clock_anchors ON public.device_clock_anchors
  FOR SELECT TO authenticated USING(owner_id=auth.uid());
NOTIFY pgrst,'reload schema';
