
SET statement_timeout='5min';
SET maintenance_work_mem='256MB';
CREATE INDEX transcript_segments_tree_idx
 ON public.transcript_segments(owner_id,lifelog_id,parent_path,ordinal);
CREATE INDEX transcript_segments_timeline_idx
 ON public.transcript_segments(owner_id,lifelog_start_time DESC,lifelog_id DESC,ordinal DESC);
CREATE INDEX transcript_segments_time_idx
 ON public.transcript_segments(owner_id,start_time,lifelog_id,ordinal) WHERE start_time IS NOT NULL;
CREATE INDEX transcript_segments_content_trgm_idx
 ON public.transcript_segments USING gin(content extensions.gin_trgm_ops);
VACUUM (ANALYZE) public.lifelogs;
VACUUM (ANALYZE) public.transcript_segments;
SELECT json_build_object('benchmark_rows',count(*),'database_bytes',pg_database_size(current_database()),'server_version',current_setting('server_version_num'))
 FROM public.transcript_segments;
