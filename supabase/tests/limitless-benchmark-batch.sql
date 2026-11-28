WITH inserted AS (
INSERT INTO public.transcript_segments
 (owner_id,lifelog_id,node_path,ordinal,type,content,speaker_name,start_time,end_time,
  start_offset_ms,end_offset_ms,lifelog_start_time)
SELECT '00000000-0000-4000-8000-000000000003',l.id,
 ((n-1)%120)::text,(n-1)%120,'blockquote',
 'Example common sentence with canvas forest harbor meadow '||md5(n::text)||' '||
 md5((n*7)::text)||CASE WHEN n%10007=0 THEN ' archivecheckuniquetoken' ELSE '' END,
 'Speaker A',l.start_time+((n-1)%120)*interval '1 second',
 l.start_time+((n-1)%120+1)*interval '1 second',((n-1)%120)*1000,((n-1)%120+1)*1000,
 l.start_time
FROM generate_series(__FIRST__,__LAST__) n JOIN public.lifelogs l
 ON l.owner_id='00000000-0000-4000-8000-000000000003'
 AND l.id='sample-'||lpad(((n-1)/120+1)::text,8,'0')
RETURNING 1
)
SELECT count(*) FROM inserted;
