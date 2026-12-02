BEGIN;
INSERT INTO auth.users(id) VALUES
 ('00000000-0000-4000-8000-000000000091'),('00000000-0000-4000-8000-000000000092');
INSERT INTO public.lifelogs(owner_id,id,start_time,source)
SELECT '00000000-0000-4000-8000-000000000091',id,'2026-01-02T12:00:00Z','example'
FROM unnest(ARRAY['ready','late','provisional','review','long']) id;
INSERT INTO public.lifelogs(owner_id,id,start_time,source) VALUES
 ('00000000-0000-4000-8000-000000000092','foreign','2026-01-02T12:00:00Z','example');
INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,lifelog_start_time,extra_json)
SELECT owner_id,id,'0',0,'blockquote','I will send the proposal tomorrow.',start_time,
 CASE id WHEN 'provisional' THEN '{"provisional":true}'::jsonb WHEN 'review' THEN '{"needsReview":true}'::jsonb ELSE '{}'::jsonb END
FROM public.lifelogs WHERE owner_id IN ('00000000-0000-4000-8000-000000000091','00000000-0000-4000-8000-000000000092') AND id<>'late';
INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,lifelog_start_time)
SELECT '00000000-0000-4000-8000-000000000091','long',i::text,i,'blockquote','Example segment '||i,'2026-01-02T12:00:00Z'
FROM generate_series(1,1001) i;
SET LOCAL ROLE service_role;
DO $test$
DECLARE j jsonb; ids text[]; owner uuid := '00000000-0000-4000-8000-000000000091';
BEGIN
 j:=public.list_task_extraction_sources(owner,'2026-01-01T00:00:00Z');
 IF (j->>'remainingRecordings')::int<>5 OR (j->>'waitingRecordings')::int<>3
  OR jsonb_array_length(j->'recordings')<>2 THEN RAISE EXCEPTION 'discovery readiness or isolation'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(j->'recordings') r WHERE r->>'id'='foreign') THEN
  RAISE EXCEPTION 'owner isolation'; END IF;
 IF (SELECT jsonb_array_length(r->'contents') FROM jsonb_array_elements(j->'recordings') r WHERE r->>'id'='long')<>1002 THEN
  RAISE EXCEPTION 'transcript truncated'; END IF;
 SELECT array_agg(r->>'id') INTO ids FROM jsonb_array_elements(j->'recordings') r;
 PERFORM public.acknowledge_task_extraction_sources(owner,ids);
 PERFORM public.acknowledge_task_extraction_sources(owner,ids);
 j:=public.list_task_extraction_sources(owner,'2026-01-01T00:00:00Z');
 IF jsonb_array_length(j->'recordings')<>0 THEN RAISE EXCEPTION 'acknowledgement not idempotent'; END IF;
 BEGIN
  PERFORM public.acknowledge_task_extraction_sources(owner,ARRAY['foreign']);
  RAISE EXCEPTION 'foreign acknowledgement accepted';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $test$;
RESET ROLE;
-- Speech/finalization arriving after an empty discovery remains discoverable.
INSERT INTO public.transcript_segments(owner_id,lifelog_id,node_path,ordinal,type,content,lifelog_start_time)
VALUES('00000000-0000-4000-8000-000000000091','late','0',0,'blockquote','A delayed transcript.','2026-01-02T12:00:00Z');
UPDATE public.transcript_segments SET extra_json='{}' WHERE owner_id='00000000-0000-4000-8000-000000000091' AND lifelog_id='provisional';
SET LOCAL ROLE service_role;
DO $test$
DECLARE j jsonb;
BEGIN
 j:=public.list_task_extraction_sources('00000000-0000-4000-8000-000000000091','2026-01-01T00:00:00Z');
 IF jsonb_array_length(j->'recordings')<>2 OR (j->>'waitingRecordings')::int<>1 THEN
  RAISE EXCEPTION 'delayed sources were lost'; END IF;
 j:=public.list_task_extraction_sources('00000000-0000-4000-8000-000000000091','2026-01-01T00:00:00Z','2026-01-02T00:00:00Z');
 IF jsonb_array_length(j->'recordings')<>0 THEN RAISE EXCEPTION 'range bound'; END IF;
END $test$;
RESET ROLE;
DO $test$
BEGIN
 IF has_function_privilege('authenticated','public.list_task_extraction_sources(uuid,timestamptz,timestamptz,integer)','EXECUTE')
  OR has_function_privilege('anon','public.acknowledge_task_extraction_sources(uuid,text[])','EXECUTE')
  OR has_table_privilege('authenticated','limitless_private.task_extraction_receipts','SELECT') THEN
  RAISE EXCEPTION 'extraction discovery must be server-only'; END IF;
END $test$;
ROLLBACK;
SELECT 'Task extraction archive checks passed';
