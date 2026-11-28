-- Generated identities and text only. All fixtures roll back.
BEGIN;
INSERT INTO auth.users(id) VALUES
 ('00000000-0000-4000-8000-000000000001'),
 ('00000000-0000-4000-8000-000000000002');
INSERT INTO limitless_private.source_payloads(owner_id,id,source,kind,source_id,payload) VALUES
 ('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',
  'example','lifelog','example-a','{"retainedField":{"enabled":true},"id":"obsolete","contents":[]}');
INSERT INTO public.lifelogs(owner_id,id,title,markdown,start_time,end_time,source,payload_id) VALUES
 ('00000000-0000-4000-8000-000000000001','example-a','Example alpha','Exact 75%_done!',
  '2024-01-02T12:00:00Z','2024-01-02T12:05:00Z','example','10000000-0000-4000-8000-000000000001'),
 ('00000000-0000-4000-8000-000000000001','example-b','Example beta','Exact 75%_done!',
  '2024-01-02T12:00:00Z','2024-01-02T12:05:00Z','example',NULL),
 ('00000000-0000-4000-8000-000000000001','example-c','Example gamma','Earlier record',
  '2024-01-01T12:00:00Z','2024-01-01T12:05:00Z','example',NULL),
 ('00000000-0000-4000-8000-000000000002','foreign','Other account','Exact 75%_done!',
  '2024-01-03T12:00:00Z','2024-01-03T12:05:00Z','example',NULL);
INSERT INTO public.transcript_segments
 (owner_id,lifelog_id,node_path,parent_path,ordinal,type,content,speaker_name,
  speaker_identifier,start_time,end_time,start_offset_ms,end_offset_ms,lifelog_start_time,extra_json)
SELECT '00000000-0000-4000-8000-000000000001','example-a',p,parent,o,t,c,
 'Speaker A',CASE WHEN o=1 THEN 'user' ELSE NULL END,
 '2024-01-02T12:00:00Z'::timestamptz,'2024-01-02T12:01:00Z'::timestamptz,10.5,60000,
 '2024-01-02T12:00:00Z'::timestamptz,
 CASE WHEN o=1 THEN '{"confidence":0.8}'::jsonb ELSE '{}'::jsonb END
FROM (VALUES
 ('0',NULL::text,0,'heading1','Example heading'),
 ('1',NULL,1,'blockquote','Exact 75%_done! isn''t a wildcard.'),
 ('2',NULL,2,'blockquote','exact 75XYZdone! has a different case.'),
 ('3',NULL,3,'blockquote','Café café cafe'),
 ('4',NULL,4,'blockquote',E'A path\\folder with ''quotes'' and two  spaces\nnext line.'),
 ('5',NULL,5,'heading2','Example section'),
 ('6',NULL,6,'heading3','Nested section'),
 ('6/children/0','6',7,'blockquote','Nested sample')
) AS v(p,parent,o,t,c);
INSERT INTO public.transcript_segments
 (owner_id,lifelog_id,node_path,ordinal,type,content,lifelog_start_time)
VALUES
 ('00000000-0000-4000-8000-000000000001','example-b','0',0,'blockquote',
   'Exact 75%_done! another record.','2024-01-02T12:00:00Z'),
 ('00000000-0000-4000-8000-000000000002','foreign','0',0,'blockquote',
   'Exact 75%_done! another account.','2024-01-03T12:00:00Z');
SET CONSTRAINTS ALL IMMEDIATE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
DO $checks$
DECLARE a record; b record; j jsonb; n integer;
BEGIN
  IF (SELECT count(*) FROM public.lifelogs) <> 3 THEN RAISE EXCEPTION 'owner isolation'; END IF;
  IF (SELECT count(*) FROM limitless_private.source_payloads) <> 1 THEN RAISE EXCEPTION 'source access'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('75%_done!')) <> 2 THEN
    RAISE EXCEPTION 'literal percent/underscore/exclamation'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('Exact')) <> 2 THEN
    RAISE EXCEPTION 'case-sensitive positive'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('Exact'' OR true --')) <> 0 THEN
    RAISE EXCEPTION 'query text escaped its bound parameter'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('exact')) <> 1 THEN
    RAISE EXCEPTION 'case-sensitive negative'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('CAFÉ')) <> 0 THEN
    RAISE EXCEPTION 'Unicode case'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('Café')) <> 1 THEN
    RAISE EXCEPTION 'Unicode literal'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments(E'path\\folder')) <> 1 THEN
    RAISE EXCEPTION 'literal backslash'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments(E'spaces\nnext')) <> 1 THEN
    RAISE EXCEPTION 'literal newline'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('two  spaces')) <> 1 OR
     (SELECT count(*) FROM public.search_transcript_segments('two spaces')) <> 0 THEN
    RAISE EXCEPTION 'literal whitespace'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('%',p_lifelog_id=>'example-a')) <> 1 THEN
    RAISE EXCEPTION 'scoped weak pattern'; END IF;
  IF (SELECT count(*) FROM public.search_transcript_segments('%',
      p_from=>'2024-01-02',p_to=>'2024-01-03')) <> 2 THEN
    RAISE EXCEPTION 'bounded weak pattern'; END IF;
  BEGIN
    PERFORM * FROM public.search_transcript_segments('%');
    RAISE EXCEPTION 'unbounded weak pattern was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM * FROM public.search_transcript_segments('Exact',p_before_ordinal=>0);
    RAISE EXCEPTION 'partial cursor was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM * FROM public.search_transcript_segments('Exact',p_limit=>10000);
    RAISE EXCEPTION 'unbounded result page was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  SELECT * INTO a FROM public.search_transcript_segments('Exact',p_limit=>1);
  SELECT * INTO b FROM public.search_transcript_segments('Exact',p_limit=>1,
    p_before_time=>a.lifelog_start_time,p_before_lifelog_id=>a.lifelog_id,p_before_ordinal=>a.ordinal);
  IF a.lifelog_id <> 'example-b' OR b.lifelog_id <> 'example-a' THEN
    RAISE EXCEPTION 'search cursor skipped or repeated tied records'; END IF;
  SELECT * INTO a FROM public.list_lifelogs(p_limit=>1);
  SELECT * INTO b FROM public.list_lifelogs(p_limit=>1,p_before_time=>a.start_time,p_before_id=>a.id);
  IF a.id <> 'example-b' OR b.id <> 'example-a' THEN RAISE EXCEPTION 'list cursor'; END IF;
  IF to_jsonb(a) ? 'markdown' OR to_jsonb(a) ? 'contents' THEN RAISE EXCEPTION 'list payload is too wide'; END IF;
  IF (SELECT count(*) FROM public.search_lifelogs('75%_done!')) <> 2 THEN RAISE EXCEPTION 'document literal'; END IF;
  IF public.get_lifelog('foreign') IS NOT NULL OR
     (SELECT count(*) FROM public.get_transcript_segments('foreign')) <> 0 THEN
    RAISE EXCEPTION 'cross-owner RPC access'; END IF;
  j:=public.get_lifelog('example-a');
  IF j->>'id'<>'example-a' OR j#>>'{retainedField,enabled}'<>'true' THEN
    RAISE EXCEPTION 'canonical fields or source extras'; END IF;
  IF j#>>'{contents,6,children,0,content}'<>'Nested sample' OR
     j#>>'{contents,1,confidence}'<>'0.8' OR j#>>'{contents,1,startOffsetMs}'<>'10.5' THEN
    RAISE EXCEPTION 'content tree, unknown fields, or offsets'; END IF;
  IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('search_lifelogs','search_transcript_segments') AND p.prosecdef) THEN
    RAISE EXCEPTION 'privileged helper was exposed as a public RPC'; END IF;
  j:=public.get_lifelog('example-a',false,false);
  IF j ? 'contents' OR j ? 'markdown' THEN RAISE EXCEPTION 'optional heavy fields'; END IF;
  IF (SELECT ordinal FROM public.get_transcript_segments('example-a',p_after_ordinal=>5,p_limit=>1))<>6 THEN
    RAISE EXCEPTION 'segment cursor'; END IF;
  UPDATE public.lifelogs SET is_starred=true WHERE id='example-a';
  IF (SELECT count(*) FROM public.list_lifelogs(p_starred_only=>true))<>1 THEN RAISE EXCEPTION 'bookmark update'; END IF;
  BEGIN
    UPDATE public.transcript_segments SET content='unauthorized';
    RAISE EXCEPTION 'client changed generated text';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$checks$;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
DO $checks$
BEGIN
  IF public.get_lifelog('example-a') IS NOT NULL OR
     (SELECT count(*) FROM public.search_transcript_segments('Exact'))<>1 OR
     (SELECT count(*) FROM limitless_private.source_payloads)<>0 THEN
    RAISE EXCEPTION 'second owner isolation';
  END IF;
END
$checks$;
SELECT set_config('request.jwt.claim.sub','',true);
DO $checks$
BEGIN
 IF (SELECT count(*) FROM public.list_lifelogs())<>0 OR
    (SELECT count(*) FROM public.search_transcript_segments('Exact'))<>0 THEN
   RAISE EXCEPTION 'missing identity leaked records';
 END IF;
END
$checks$;
SET LOCAL ROLE anon;
DO $checks$
BEGIN
 BEGIN
  PERFORM * FROM public.list_lifelogs();
  RAISE EXCEPTION 'anonymous RPC access';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM * FROM public.lifelogs;
  RAISE EXCEPTION 'anonymous table access';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$checks$;
RESET ROLE;
UPDATE public.lifelogs SET start_time='2024-02-01' WHERE id='example-a';
DO $checks$
BEGIN
 IF EXISTS(SELECT 1 FROM public.transcript_segments
   WHERE lifelog_id='example-a' AND lifelog_start_time<>'2024-02-01'::timestamptz) THEN
  RAISE EXCEPTION 'recording date did not cascade to search order';
 END IF;
END
$checks$;
INSERT INTO public.pendants(owner_id,id) VALUES ('00000000-0000-4000-8000-000000000001','example-device');
DO $checks$
BEGIN
 BEGIN
  INSERT INTO public.device_checkpoints(owner_id,pendant_id,stream_id,first_page,durable_through_page,acknowledged_through_page)
   VALUES('00000000-0000-4000-8000-000000000001','example-device',
    '20000000-0000-4000-8000-000000000001',0,10,11);
  RAISE EXCEPTION 'acknowledgement exceeded durable checkpoint';
 EXCEPTION WHEN check_violation THEN NULL; END;
END
$checks$;
ROLLBACK;
SELECT json_build_object('functional_checks','passed','coverage',
 ARRAY['literal search','Unicode','case','punctuation','whitespace','cursor ties',
 'source preservation','nested nodes','owner isolation','anonymous denial','checkpoint bounds']);
