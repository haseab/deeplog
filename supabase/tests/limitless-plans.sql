-- Capture actual plan nodes and execution time, not EXPLAIN estimates alone.
CREATE TEMP TABLE measured_plans(name text, result jsonb);
DO $measure$
DECLARE item record; plan jsonb;
BEGIN
 FOR item IN SELECT * FROM (VALUES
 ('rare_literal',
  'SELECT s.lifelog_id,s.ordinal FROM public.transcript_segments s WHERE owner_id=''00000000-0000-4000-8000-000000000003'' AND content LIKE ''%archivecheckuniquetoken%'' ESCAPE ''!'' ORDER BY lifelog_start_time DESC,lifelog_id DESC,ordinal DESC LIMIT 50'),
 ('common_literal',
  'SELECT s.lifelog_id,s.ordinal FROM public.transcript_segments s WHERE owner_id=''00000000-0000-4000-8000-000000000003'' AND content LIKE ''%common sentence%'' ESCAPE ''!'' ORDER BY lifelog_start_time DESC,lifelog_id DESC,ordinal DESC LIMIT 50'),
 ('recent_records',
  'SELECT id,title,start_time FROM public.lifelogs WHERE owner_id=''00000000-0000-4000-8000-000000000003'' ORDER BY start_time DESC,id DESC LIMIT 50'),
 ('record_segments',
  'SELECT ordinal,content FROM public.transcript_segments WHERE owner_id=''00000000-0000-4000-8000-000000000003'' AND lifelog_id=''sample-00000001'' ORDER BY ordinal LIMIT 200')
 ) AS queries(name,sql)
 LOOP
  EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '||item.sql INTO plan;
  INSERT INTO measured_plans VALUES(item.name,plan->0);
 END LOOP;
END
$measure$;
SELECT json_build_object('query',name,'execution_ms',result->'Execution Time',
 'planning_ms',result->'Planning Time','plan',result->'Plan') FROM measured_plans;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false);
DO $measure$
DECLARE before_at timestamptz; rows_count integer; elapsed numeric;
BEGIN
 before_at:=clock_timestamp();
 SELECT count(*) INTO rows_count FROM public.search_transcript_segments('archivecheckuniquetoken');
 elapsed:=extract(epoch FROM clock_timestamp()-before_at)*1000;
 PERFORM set_config('limitless_bench.rare_ms',elapsed::text,false);
 PERFORM set_config('limitless_bench.rare_rows',rows_count::text,false);
 before_at:=clock_timestamp();
 SELECT count(*) INTO rows_count FROM public.search_transcript_segments('common sentence');
 elapsed:=extract(epoch FROM clock_timestamp()-before_at)*1000;
 PERFORM set_config('limitless_bench.common_ms',elapsed::text,false);
 PERFORM set_config('limitless_bench.common_rows',rows_count::text,false);
END
$measure$;
SELECT json_build_object('rpc_rows',count(*)) FROM public.search_transcript_segments('archivecheckuniquetoken');
RESET ROLE;

SELECT json_build_object('rpc','rare','execution_ms',current_setting('limitless_bench.rare_ms')::numeric,'rows',current_setting('limitless_bench.rare_rows')::integer);
SELECT json_build_object('rpc','common','execution_ms',current_setting('limitless_bench.common_ms')::numeric,'rows',current_setting('limitless_bench.common_rows')::integer);
