BEGIN;
INSERT INTO auth.users(id) VALUES('00000000-0000-4000-8000-000000000071'),('00000000-0000-4000-8000-000000000072');
DO $test$
DECLARE owner uuid:='00000000-0000-4000-8000-000000000071'; other_owner uuid:='00000000-0000-4000-8000-000000000072';
 old_stream uuid:='00000000-0000-4000-8000-000000000073'; new_stream uuid:='00000000-0000-4000-8000-000000000074';
 s public.audio_chunks; t public.audio_chunks; dup public.audio_chunks; changed public.audio_chunks; lease uuid; pages jsonb; before_total numeric;
BEGIN
 s:=public.register_audio_chunk(owner,'example-pendant',old_stream,0,0,1,owner::text||'/old-a.json',repeat('a',64),1,'2026-01-01T00:00:00Z','2026-01-01 00:00:02Z');
 t:=public.register_audio_chunk(owner,'example-pendant',old_stream,0,2,2,owner::text||'/old-b.json',repeat('b',64),1,'2026-01-01 00:00:02Z','2026-01-01 00:00:03Z');
 UPDATE public.audio_chunks SET audio_seconds=last_page-first_page+1,transcribed_at=now() WHERE owner_id=owner;
 UPDATE public.transcription_jobs SET state='complete',completed_at=now() WHERE owner_id=owner;
 PERFORM public.register_audio_page_fingerprints(owner,s.id,s.sha256,'[{"page":0,"sha256":"0000000000000000000000000000000000000000000000000000000000000000"},{"page":1,"sha256":"1111111111111111111111111111111111111111111111111111111111111111"}]');
 PERFORM public.register_audio_page_fingerprints(owner,t.id,t.sha256,'[{"page":2,"sha256":"2222222222222222222222222222222222222222222222222222222222222222"}]');
 dup:=public.register_audio_chunk(owner,'example-pendant',new_stream,0,0,2,owner::text||'/new.json',repeat('c',64),1,'2026-01-01T00:00:00Z','2026-01-01 00:00:03Z');
 UPDATE public.audio_chunks SET audio_seconds=3 WHERE owner_id=owner AND id=dup.id;
 SELECT jsonb_agg(jsonb_build_object('page',page,'sha256',sha256)) INTO pages FROM public.audio_page_fingerprints WHERE owner_id=owner;
 BEGIN
  PERFORM public.register_audio_page_fingerprints(owner,dup.id,repeat('f',64),pages);
  RAISE EXCEPTION 'Wrong checksum indexed';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM public.register_audio_page_fingerprints(owner,dup.id,dup.sha256,pages-1);
  RAISE EXCEPTION 'Partial fingerprint set indexed';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM public.register_audio_page_fingerprints(owner,dup.id,dup.sha256,pages);
 PERFORM public.register_audio_page_fingerprints(owner,dup.id,dup.sha256,pages);
 BEGIN
  PERFORM public.register_audio_page_fingerprints(owner,dup.id,dup.sha256,jsonb_set(pages,'{0,sha256}',to_jsonb(repeat('f',64))));
  RAISE EXCEPTION 'Fingerprint proof overwritten';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 lease:=public.claim_continuous_transcription(owner);
 IF public.reuse_audio_transcription(owner,gen_random_uuid(),dup.id) THEN RAISE EXCEPTION 'Wrong lease reused audio'; END IF;
 IF public.reuse_audio_transcription(other_owner,lease,dup.id) THEN RAISE EXCEPTION 'Other owner reused audio'; END IF;
 UPDATE public.transcription_jobs SET error_code='audio_needs_review' WHERE owner_id=owner AND chunk_id=t.id;
 IF public.reuse_audio_transcription(owner,lease,dup.id) THEN RAISE EXCEPTION 'Unreviewed source reused'; END IF;
 IF EXISTS(SELECT 1 FROM public.reused_audio_pages) THEN RAISE EXCEPTION 'Partial coverage was committed'; END IF;
 UPDATE public.transcription_jobs SET error_code=NULL WHERE owner_id=owner AND chunk_id=t.id;
 INSERT INTO public.continuous_transcription_streams(owner_id,stream_key,cursor_json) VALUES(owner,'example-pendant:'||new_stream,'{"sample":1}');
 IF public.reuse_audio_transcription(owner,lease,dup.id) THEN RAISE EXCEPTION 'Active overlap abandoned'; END IF;
 UPDATE public.continuous_transcription_streams SET cursor_json=NULL WHERE owner_id=owner;
 SELECT processed_seconds INTO before_total FROM public.collection_totals WHERE owner_id=owner;
 IF NOT public.reuse_audio_transcription(owner,lease,dup.id) THEN RAISE EXCEPTION 'Cross-bundle duplicate not reused'; END IF;
 IF NOT public.reuse_audio_transcription(owner,lease,dup.id) THEN RAISE EXCEPTION 'Reuse not idempotent'; END IF;
 IF (SELECT count(*) FROM public.reused_audio_pages WHERE owner_id=owner)<>3 THEN RAISE EXCEPTION 'Missing provenance'; END IF;
 IF EXISTS(SELECT 1 FROM public.lifelogs WHERE owner_id=owner) THEN RAISE EXCEPTION 'Reuse created duplicate transcript'; END IF;
 IF (SELECT processed_seconds FROM public.collection_totals WHERE owner_id=owner)<>before_total THEN RAISE EXCEPTION 'Reuse counted new processed audio'; END IF;
 IF NOT public.record_device_ack(owner,'example-pendant',new_stream,2) THEN RAISE EXCEPTION 'Proven source did not advance checkpoint'; END IF;
 IF (SELECT count(*) FROM public.audio_chunks WHERE owner_id=owner)<>3 THEN RAISE EXCEPTION 'Original source deleted'; END IF;
 changed:=public.register_audio_chunk(owner,'example-pendant',gen_random_uuid(),0,0,2,owner::text||'/changed.json',repeat('d',64),1,'2026-01-01T00:00:00Z','2026-01-01 00:00:03Z');
 PERFORM public.register_audio_page_fingerprints(owner,changed.id,changed.sha256,jsonb_set(pages,'{1,sha256}',to_jsonb(repeat('f',64))));
 IF public.reuse_audio_transcription(owner,lease,changed.id) THEN RAISE EXCEPTION 'Changed page was skipped'; END IF;
 IF (SELECT transcribed_at IS NOT NULL FROM public.audio_chunks WHERE owner_id=owner AND id=changed.id) THEN RAISE EXCEPTION 'Unmatched source completed'; END IF;
END $test$;
SET LOCAL ROLE authenticated;
DO $test$ BEGIN
 BEGIN
  PERFORM * FROM public.audio_page_fingerprints;
  RAISE EXCEPTION 'Browser read private fingerprint proofs';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN
  PERFORM public.reuse_audio_transcription(gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
  RAISE EXCEPTION 'Browser completed source';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
ROLLBACK;
SELECT 'Duplicate coverage, changed pages, review state, leases, provenance, checkpoint and privacy checks passed';
