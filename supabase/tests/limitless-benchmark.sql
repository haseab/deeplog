-- Generated benchmark data, never copied from private recordings.
INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-8000-000000000003');
INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,source)
SELECT '00000000-0000-4000-8000-000000000003',
 'sample-'||lpad(n::text,8,'0'),'Example recording '||n,
 'Example document '||md5(n::text),
 '2024-01-01'::timestamptz+n*interval '1 minute',
 '2024-01-01'::timestamptz+n*interval '1 minute'+interval '2 minutes','generated'
FROM generate_series(1,ceil(__ROWS__/120.0)::integer) n;

DROP INDEX public.transcript_segments_tree_idx;
DROP INDEX public.transcript_segments_timeline_idx;
DROP INDEX public.transcript_segments_time_idx;
DROP INDEX public.transcript_segments_content_trgm_idx;
