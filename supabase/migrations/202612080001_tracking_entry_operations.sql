-- Structural operations are single transactions. Their receipts survive lost
-- responses, so replay cannot shorten a source twice or delete only half a pair.
CREATE TABLE tracking_private.entry_operations (
 owner_id uuid NOT NULL REFERENCES public.tracking_accounts(owner_id),
 key text NOT NULL, intent text NOT NULL, reply jsonb NOT NULL,
 PRIMARY KEY(owner_id,key)
);
ALTER TABLE tracking_private.entry_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tracking_private.entry_operations FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.tracking_entry_transform(
 p_owner uuid,p_workspace bigint,p_action text,p_key text,p_device text,p_writer text,p_body jsonb,p_sequence bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE account public.tracking_accounts; source public.time_entries; item public.time_entries;
 receipt tracking_private.entry_operations; origin tracking_private.entry_time_writers;
 ids bigint[]; target bigint; keep_id bigint; first_at timestamptz; last_at timestamptz;
 boundary timestamptz; at_time timestamptz; end_time timestamptz; offset_ms numeric;
 intent text; expected jsonb; before jsonb; updated jsonb; created jsonb; answer jsonb;
 kept jsonb; changes jsonb:='[]'; deleted jsonb:='[]'; metadata jsonb;
 running boolean:=false; same_device boolean;
BEGIN
 SELECT * INTO account FROM public.tracking_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR NOT account.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 IF p_key IS NULL OR length(p_key)>150 OR p_action NOT IN('split','combine') OR jsonb_typeof(p_body)<>'object'
  OR jsonb_typeof(p_body->'entryIds')<>'array' OR jsonb_array_length(p_body->'entryIds') NOT BETWEEN 1 AND 100
  OR p_device IS NULL OR p_device!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN RAISE EXCEPTION 'Invalid entry operation'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_workspaces WHERE owner_id=p_owner AND source_id=p_workspace) THEN RAISE EXCEPTION 'Unknown workspace'; END IF;
 IF p_sequence IS NOT NULL AND (p_sequence<1 OR p_sequence>9007199254740991) THEN RAISE EXCEPTION 'Invalid entry operation'; END IF;
 intent:=encode(sha256(convert_to(jsonb_build_array(p_workspace,p_action,p_body)::text,'UTF8')),'hex');
 SELECT * INTO receipt FROM tracking_private.entry_operations WHERE owner_id=p_owner AND key=p_key;
 IF FOUND THEN
  IF receipt.intent<>intent THEN RAISE EXCEPTION 'Idempotency key conflict'; END IF;
  RETURN receipt.reply;
 END IF;
 SELECT array_agg(value::bigint ORDER BY ordinal) INTO ids FROM jsonb_array_elements_text(p_body->'entryIds') WITH ORDINALITY a(value,ordinal);
 IF cardinality(ids)<>(SELECT count(DISTINCT value) FROM unnest(ids) value) OR EXISTS(SELECT 1 FROM unnest(ids) value WHERE value<=0)
  OR (p_action='split' AND cardinality(ids)<>1) OR (p_action='combine' AND cardinality(ids)<2) THEN RAISE EXCEPTION 'Invalid entry operation'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('deeplog:'||p_owner||':'||account.toggl_user_id||':'||p_workspace,9401));
 -- Only the actual inputs matter. An unrelated pending timer is not an input
 -- to a split/combine and must not block it.
 FOREACH target IN ARRAY ids LOOP
  SELECT * INTO item FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=target AND workspace_source_id=p_workspace AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Entry not found'; END IF;
  IF EXISTS(SELECT 1 FROM tracking_private.protected_versions v WHERE v.account='deeplog:'||p_owner||':'||account.toggl_user_id||':'||p_workspace
    AND v.state='active' AND v.device::text<>p_device AND v.entry_id=target) THEN RAISE EXCEPTION 'Pending timer on another device'; END IF;
  expected:=p_body->'expected'->target::text;
  IF expected IS NOT NULL THEN
   SELECT * INTO origin FROM tracking_private.entry_time_writers WHERE owner_id=p_owner AND entry_id=target;
   same_device:=origin.device=p_device
    AND date_trunc('milliseconds',origin.start_time) IS NOT DISTINCT FROM date_trunc('milliseconds',item.start_time)
    AND date_trunc('milliseconds',origin.stop_time) IS NOT DISTINCT FROM date_trunc('milliseconds',item.stop_time);
   IF (date_trunc('milliseconds',item.start_time) IS DISTINCT FROM date_trunc('milliseconds',(expected->>'start')::timestamptz)
    OR date_trunc('milliseconds',item.stop_time) IS DISTINCT FROM date_trunc('milliseconds',(expected->>'stop')::timestamptz)) AND NOT coalesce(same_device,false)
   THEN RAISE EXCEPTION 'Timer changed on another device'; END IF;
  END IF;
 END LOOP;
 at_time:=coalesce((p_body->>'at')::timestamptz,now());
 -- Inner writes still run the normal validation/revision machinery. The
 -- outer transaction has checked every target before any row is changed.
 metadata:=jsonb_build_object('_deeplog_device',p_device,'_deeplog_writer',p_writer,'_deeplog_sequence',p_sequence);
 IF p_action='split' THEN
  SELECT * INTO source FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=ids[1];
  before:=tracking_private.entry_json(p_owner,source.legacy_id);
  offset_ms:=(p_body->>'offsetMinutes')::numeric*60000;
  IF offset_ms IS NULL OR offset_ms::text IN('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid split offset'; END IF;
  end_time:=coalesce(source.stop_time,at_time);
  IF end_time<source.start_time THEN RAISE EXCEPTION 'End is before start'; END IF;
  IF offset_ms<0 THEN
   boundary:=end_time;
   updated:=before;
  ELSE
   boundary:=CASE WHEN coalesce((p_body->>'isReverse')::boolean,false) THEN source.start_time+offset_ms*interval '1 millisecond' ELSE end_time-offset_ms*interval '1 millisecond' END;
   IF boundary<source.start_time OR boundary>end_time THEN RAISE EXCEPTION 'Split outside entry'; END IF;
   updated:=public.tracking_mutate(p_owner,'entry','update',source.legacy_id,p_workspace,metadata||jsonb_build_object('stop',boundary),p_key||':source');
  END IF;
  created:=public.tracking_mutate(p_owner,'entry','timer_start',NULL,p_workspace,
   metadata||jsonb_build_object('description',source.description,'project_id',source.project_source_id,
     'tag_ids',before->'tag_ids','billable',source.billable,'start',boundary,
     'stop',CASE WHEN offset_ms<0 THEN end_time-offset_ms*interval '1 millisecond' ELSE source.stop_time END),p_key||':child');
  answer:=jsonb_build_object('updatedEntry',updated,'createdEntry',created);
 ELSE
  SELECT min(start_time),max(stop_time),bool_or(stop_time IS NULL) INTO first_at,last_at,running
   FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=ANY(ids);
  SELECT legacy_id INTO keep_id FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=ANY(ids)
   ORDER BY CASE WHEN coalesce((p_body->>'reverse')::boolean,false) THEN start_time END DESC,
            CASE WHEN NOT coalesce((p_body->>'reverse')::boolean,false) THEN start_time END ASC,legacy_id LIMIT 1;
  FOREACH target IN ARRAY ids LOOP
   IF target=keep_id THEN CONTINUE; END IF;
   PERFORM public.tracking_mutate(p_owner,'entry','delete',target,p_workspace,metadata,p_key||':delete:'||target);
   deleted:=deleted||to_jsonb(target);
  END LOOP;
  kept:=public.tracking_mutate(p_owner,'entry','update',keep_id,p_workspace,metadata||jsonb_build_object('start',first_at,'stop',CASE WHEN running THEN NULL ELSE last_at END),p_key||':keep');
  answer:=jsonb_build_object('updatedEntry',kept,'deletedEntryIds',deleted,'deletedEntryId',deleted->0);
 END IF;
 INSERT INTO tracking_private.entry_operations(owner_id,key,intent,reply) VALUES(p_owner,p_key,intent,answer);
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.tracking_entry_transform(uuid,bigint,text,text,text,text,jsonb,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_entry_transform(uuid,bigint,text,text,text,text,jsonb,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.tracking_creation_receipt(p_owner uuid,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE entry_id bigint;
BEGIN
 IF p_key IS NULL OR p_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid save request'; END IF;
 PERFORM 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 SELECT (reply->'createdEntry'->>'id')::bigint INTO entry_id FROM tracking_private.entry_operations
  WHERE owner_id=p_owner AND key=p_key AND reply->'createdEntry' IS NOT NULL;
 IF entry_id IS NULL THEN
  SELECT local_id INTO entry_id FROM tracking_private.sync_outbox
   WHERE owner_id=p_owner AND entity_kind='entry' AND operation='create'
   AND key IN(p_key||':1',p_key||':2',p_key||':apply',p_key||':start') ORDER BY created_at DESC LIMIT 1;
 END IF;
 RETURN jsonb_build_object('entry_id',entry_id);
END $$;

-- Retain the proven timer-boundary implementation and add shared operation
-- provenance without changing its accepted intent or replay semantics.
ALTER FUNCTION public.tracking_timer_action(uuid,bigint,text,timestamptz,jsonb,text) RENAME TO timer_action_v1;
ALTER FUNCTION public.timer_action_v1(uuid,bigint,text,timestamptz,jsonb,text) SET SCHEMA tracking_private;
REVOKE ALL ON FUNCTION tracking_private.timer_action_v1(uuid,bigint,text,timestamptz,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.tracking_timer_action(p_owner uuid,p_workspace bigint,p_action text,p_at timestamptz,p_body jsonb,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cached boolean;answer jsonb;item jsonb;field text;seq bigint;operation_writer text;
BEGIN
 PERFORM 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 SELECT EXISTS(SELECT 1 FROM tracking_private.timer_actions WHERE owner_id=p_owner AND key=p_key) INTO cached;
 answer:=tracking_private.timer_action_v1(p_owner,p_workspace,p_action,p_at,p_body-ARRAY['_deeplog_writer','_deeplog_sequence']::text[],p_key);
 IF cached THEN RETURN answer; END IF;
 operation_writer:=p_body->>'_deeplog_writer';seq:=(p_body->>'_deeplog_sequence')::bigint;
 IF operation_writer IS NULL OR seq IS NULL THEN RETURN answer; END IF;
 IF operation_writer!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR seq<1 OR seq>9007199254740991 THEN RAISE EXCEPTION 'Invalid timer action'; END IF;
 FOREACH field IN ARRAY ARRAY['createdEntry','stoppedEntry'] LOOP
  item:=answer->field;
  IF item IS NULL OR item='null'::jsonb THEN CONTINUE; END IF;
  UPDATE tracking_private.entry_time_writers SET device=p_body->>'_deeplog_device',writer=operation_writer,sequence=seq,request_id=p_key
   WHERE owner_id=p_owner AND entry_id=(item->>'id')::bigint;
  answer:=jsonb_set(answer,ARRAY[field],item||jsonb_build_object('_deeplog_write',jsonb_build_object('device',p_body->>'_deeplog_device','writer',operation_writer,'sequence',seq,'requestId',p_key)));
 END LOOP;
 UPDATE tracking_private.timer_actions SET reply=answer WHERE owner_id=p_owner AND key=p_key;
 RETURN answer;
END $$;
REVOKE ALL ON FUNCTION public.tracking_timer_action(uuid,bigint,text,timestamptz,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_timer_action(uuid,bigint,text,timestamptz,jsonb,text) TO service_role;
NOTIFY pgrst,'reload schema';
