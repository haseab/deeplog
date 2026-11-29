CREATE TABLE tracking_private.entry_revisions (
 owner_id uuid NOT NULL REFERENCES auth.users(id),entry_id uuid NOT NULL,revision bigint NOT NULL,
 payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(owner_id,entry_id,revision)
);
CREATE TABLE tracking_private.sync_credentials (
 owner_id uuid PRIMARY KEY REFERENCES auth.users(id),secret_id uuid NOT NULL,token_sha256 text NOT NULL,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tracking_private.sync_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),seq bigint GENERATED ALWAYS AS IDENTITY,
 owner_id uuid NOT NULL REFERENCES auth.users(id),entity_kind text NOT NULL CHECK(entity_kind IN('entry','project','tag')),
 local_id bigint NOT NULL,operation text NOT NULL CHECK(operation IN('create','update','delete')),
 desired jsonb NOT NULL,before_snapshot jsonb,key text NOT NULL,intent_sha256 text NOT NULL,reply jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','inflight','retry','done','attention')),
 dispatched boolean NOT NULL DEFAULT false,lease_id uuid,lease_until timestamptz,
 attempts integer NOT NULL DEFAULT 0,next_attempt_at timestamptz NOT NULL DEFAULT now(),
 error_code text CHECK(error_code~'^[a-z_]{1,64}$'),remote_snapshot jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,UNIQUE(owner_id,key)
);
CREATE INDEX tracking_sync_queue ON tracking_private.sync_outbox(owner_id,seq) WHERE state<>'done';
CREATE TABLE public.tracking_worker_status (
 owner_id uuid PRIMARY KEY REFERENCES auth.users(id),updated_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL,error_code text,last_completed_at timestamptz
);
ALTER TABLE public.tracking_worker_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracking_worker_status FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.tracking_worker_status TO authenticated;
GRANT ALL ON public.tracking_worker_status TO service_role;
CREATE POLICY owner_read ON public.tracking_worker_status FOR SELECT TO authenticated USING(owner_id=(SELECT auth.uid()));

CREATE FUNCTION tracking_private.entry_json(p_owner uuid,p_id bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT jsonb_build_object('id',e.legacy_id,'description',e.description,'start',e.start_time,'stop',e.stop_time,
 'duration',CASE WHEN e.stop_time IS NULL THEN -floor(extract(epoch FROM e.start_time))::bigint ELSE floor(e.duration_ms/1000.0)::bigint END,
 'duration_ms',e.duration_ms,'project_id',e.project_source_id,'pid',e.project_source_id,'task_id',e.task_source_id,
 'user_id',e.user_source_id,'uid',e.user_source_id,'workspace_id',e.workspace_source_id,'wid',e.workspace_source_id,
 'billable',coalesce(e.billable,false),'at',e.updated_at,'server_deleted_at',e.deleted_at,
 'tag_ids',coalesce((SELECT jsonb_agg(t.tag_source_id ORDER BY t.ordinal) FROM public.time_entry_tags t WHERE t.owner_id=e.owner_id AND t.entry_legacy_id=e.legacy_id),'[]'::jsonb),
 'tags',coalesce((SELECT jsonb_agg(g.name ORDER BY t.ordinal) FROM public.time_entry_tags t JOIN public.tracking_tags g ON g.owner_id=t.owner_id AND g.source_id=t.tag_source_id WHERE t.owner_id=e.owner_id AND t.entry_legacy_id=e.legacy_id),'[]'::jsonb))
 FROM public.time_entries e WHERE e.owner_id=p_owner AND e.legacy_id=p_id
$$;

CREATE FUNCTION public.tracking_mutate(p_owner uuid,p_kind text,p_operation text,p_id bigint,p_workspace bigint,p_body jsonb,p_key text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts; e public.time_entries; prior tracking_private.sync_outbox;
 old_snapshot jsonb;answer jsonb;new_id bigint;start_at timestamptz;stop_at timestamptz;duration bigint;tags jsonb;
 intent text;desired jsonb;updated_description text;metadata jsonb;
BEGIN
 SELECT * INTO a FROM public.tracking_accounts WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND OR NOT a.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 IF p_key IS NULL OR length(p_key)>200 OR jsonb_typeof(p_body)<>'object' THEN RAISE EXCEPTION 'Invalid mutation'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_workspaces WHERE owner_id=p_owner AND source_id=p_workspace) THEN RAISE EXCEPTION 'Unknown workspace'; END IF;
 intent:=encode(sha256(convert_to(jsonb_build_array(p_kind,p_operation,p_id,p_workspace,p_body)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM tracking_private.sync_outbox WHERE owner_id=p_owner AND key=p_key;
 IF FOUND THEN
  IF prior.intent_sha256<>intent THEN RAISE EXCEPTION 'Idempotency key conflict'; END IF;
  RETURN prior.reply;
 END IF;
 IF p_kind IN('project','tag') THEN
  IF p_operation<>'create' OR coalesce(p_body->>'name','')='' THEN RAISE EXCEPTION 'Invalid metadata mutation'; END IF;
  new_id:=nextval('tracking_private.compatibility_ids');
  metadata:=p_body||jsonb_build_object('id',new_id,'workspace_id',p_workspace,'wid',p_workspace,'deeplog_native',true,'remote_id',null);
  IF p_kind='project' THEN
   INSERT INTO public.tracking_projects(owner_id,source_id,workspace_source_id,name,active,color,payload)
    VALUES(p_owner,new_id,p_workspace,p_body->>'name',true,coalesce(p_body->>'color','#6b7280'),metadata);
  ELSE
   INSERT INTO public.tracking_tags(owner_id,source_id,workspace_source_id,name,payload) VALUES(p_owner,new_id,p_workspace,p_body->>'name',metadata);
  END IF;
  answer:=metadata-'deeplog_native'-'remote_id';desired:=p_body||jsonb_build_object('workspace_id',p_workspace);
 ELSE
  IF p_kind<>'entry' OR p_operation NOT IN('create','update','delete','stop') THEN RAISE EXCEPTION 'Unsupported mutation'; END IF;
  IF p_operation<>'create' THEN
   SELECT * INTO e FROM public.time_entries WHERE owner_id=p_owner AND legacy_id=p_id AND workspace_source_id=p_workspace AND deleted_at IS NULL FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Entry not found'; END IF;
   old_snapshot:=tracking_private.entry_json(p_owner,p_id);
   INSERT INTO tracking_private.entry_revisions(owner_id,entry_id,revision,payload) VALUES(p_owner,e.id,e.revision,old_snapshot) ON CONFLICT DO NOTHING;
  END IF;
  IF p_body?'user_id' AND (p_body->>'user_id')::bigint<>a.toggl_user_id THEN RAISE EXCEPTION 'Source user mismatch'; END IF;
  IF p_operation='delete' THEN
   UPDATE public.time_entries SET deleted_at=now(),revision=revision+1,updated_at=now() WHERE owner_id=p_owner AND legacy_id=p_id RETURNING * INTO e;
  ELSE
   start_at:=coalesce((p_body->>'start')::timestamptz,e.start_time,now());
   stop_at:=CASE WHEN p_operation='stop' THEN coalesce((p_body->>'stop')::timestamptz,now()) WHEN p_body?'stop' THEN (p_body->>'stop')::timestamptz ELSE e.stop_time END;
   IF p_body?'duration' AND NOT p_body?'stop' THEN
    IF (p_body->>'duration')::bigint<0 THEN stop_at:=NULL;
    ELSE stop_at:=start_at+((p_body->>'duration')::bigint*interval '1 second'); END IF;
   END IF;
   duration:=CASE WHEN stop_at IS NULL THEN NULL ELSE round(extract(epoch FROM(stop_at-start_at))*1000)::bigint END;
   IF duration<0 THEN RAISE EXCEPTION 'End is before start'; END IF;
   updated_description:=CASE WHEN p_body?'description' THEN coalesce(p_body->>'description','') ELSE coalesce(e.description,'') END;
   tags:=CASE WHEN p_body?'tag_ids' THEN p_body->'tag_ids' ELSE coalesce(old_snapshot->'tag_ids','[]') END;
   IF jsonb_typeof(tags)<>'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(tags) t(value) WHERE NOT EXISTS(SELECT 1 FROM public.tracking_tags g WHERE g.owner_id=p_owner AND g.source_id=t.value::bigint AND g.workspace_source_id=p_workspace)) THEN RAISE EXCEPTION 'Unknown tag'; END IF;
   IF coalesce(p_body->>'project_id',p_body->>'pid') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.tracking_projects p WHERE p.owner_id=p_owner AND p.source_id=coalesce(p_body->>'project_id',p_body->>'pid')::bigint AND p.workspace_source_id=p_workspace) THEN RAISE EXCEPTION 'Project outside workspace'; END IF;
   IF p_operation='create' THEN
    INSERT INTO public.time_entries(owner_id,workspace_source_id,user_source_id,project_source_id,task_source_id,description,description_sha256,start_time,stop_time,duration_ms,billable,source_observed_at,source_local_date,revision)
     VALUES(p_owner,p_workspace,a.toggl_user_id,coalesce(p_body->>'project_id',p_body->>'pid')::bigint,(p_body->>'task_id')::bigint,updated_description,encode(sha256(convert_to(updated_description,'UTF8')),'hex'),start_at,stop_at,duration,coalesce((p_body->>'billable')::boolean,false),now(),(start_at AT TIME ZONE a.timezone)::date,1) RETURNING * INTO e;
   ELSE
    UPDATE public.time_entries SET description=updated_description,description_sha256=encode(sha256(convert_to(updated_description,'UTF8')),'hex'),
     project_source_id=CASE WHEN p_body?'project_id' THEN(p_body->>'project_id')::bigint WHEN p_body?'pid' THEN(p_body->>'pid')::bigint ELSE project_source_id END,
     task_source_id=CASE WHEN p_body?'task_id' THEN(p_body->>'task_id')::bigint ELSE task_source_id END,
     start_time=start_at,stop_time=stop_at,duration_ms=duration,source_local_date=(start_at AT TIME ZONE a.timezone)::date,
     billable=coalesce((p_body->>'billable')::boolean,billable),revision=revision+1,updated_at=now()
     WHERE owner_id=p_owner AND legacy_id=p_id RETURNING * INTO e;
   END IF;
   DELETE FROM public.time_entry_tags WHERE owner_id=p_owner AND entry_legacy_id=e.legacy_id;
   INSERT INTO public.time_entry_tags(owner_id,entry_legacy_id,tag_source_id,ordinal)
    SELECT p_owner,e.legacy_id,t.value::bigint,(t.ordinality-1)::integer FROM jsonb_array_elements_text(tags) WITH ORDINALITY t(value,ordinality);
  END IF;
  new_id:=e.legacy_id;answer:=tracking_private.entry_json(p_owner,new_id);desired:=answer;
  INSERT INTO tracking_private.entry_revisions(owner_id,entry_id,revision,payload) VALUES(p_owner,e.id,e.revision,answer);
 END IF;
 INSERT INTO tracking_private.sync_outbox(owner_id,entity_kind,local_id,operation,desired,before_snapshot,key,intent_sha256,reply,state,completed_at)
  VALUES(p_owner,p_kind,new_id,CASE WHEN p_operation='stop' THEN'update' ELSE p_operation END,desired,old_snapshot,p_key,intent,answer,CASE WHEN a.sync_enabled THEN'pending' ELSE'done' END,CASE WHEN a.sync_enabled THEN NULL ELSE now() END);
 RETURN answer;
END $$;

CREATE FUNCTION public.tracking_register_session(p_owner uuid,p_user bigint,p_token text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existing tracking_private.sync_credentials;secret uuid;hash text;
BEGIN
 IF length(p_token)<10 OR NOT EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND toggl_user_id=p_user) THEN RAISE EXCEPTION 'Invalid account binding'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,105));
 hash:=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 SELECT * INTO existing FROM tracking_private.sync_credentials WHERE owner_id=p_owner;
 IF FOUND THEN
  IF existing.token_sha256=hash THEN RETURN true; END IF;
  PERFORM vault.update_secret(existing.secret_id,p_token);
  UPDATE tracking_private.sync_credentials SET token_sha256=hash,updated_at=now() WHERE owner_id=p_owner;
 ELSE
  SELECT vault.create_secret(p_token,'deeplog-toggl-'||p_owner::text,'Time-tracking transition credential') INTO secret;
  INSERT INTO tracking_private.sync_credentials(owner_id,secret_id,token_sha256) VALUES(p_owner,secret,hash);
 END IF;
 RETURN true;
END $$;
ALTER TABLE tracking_private.entry_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_private.sync_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_private.sync_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA tracking_private FROM PUBLIC,anon,authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA tracking_private TO service_role;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA tracking_private TO service_role;
REVOKE ALL ON FUNCTION tracking_private.entry_json(uuid,bigint) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.tracking_mutate(uuid,text,text,bigint,bigint,jsonb,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.tracking_register_session(uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_mutate(uuid,text,text,bigint,bigint,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.tracking_register_session(uuid,bigint,text) TO service_role;
NOTIFY pgrst,'reload schema';

CREATE FUNCTION tracking_private.filter_sql(f jsonb,depth integer DEFAULT 0) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE prop text:=f->>'property';op text:=f->>'operator';value text:=f->>'value';expr text;parts text[];child jsonb;ids text;
BEGIN
 IF depth>8 THEN RAISE EXCEPTION 'Filter nesting too deep'; END IF;
 IF op IN('and','or') THEN
  IF jsonb_typeof(f->'conditions')<>'array' OR jsonb_array_length(f->'conditions')>32 THEN RAISE EXCEPTION 'Invalid filter group'; END IF;
  FOR child IN SELECT * FROM jsonb_array_elements(f->'conditions') LOOP parts:=array_append(parts,tracking_private.filter_sql(child,depth+1)); END LOOP;
  RETURN '('||coalesce(array_to_string(parts,' '||upper(op)||' '),CASE WHEN op='and' THEN'true' ELSE'false' END)||')';
 END IF;
 expr:=CASE prop WHEN'description' THEN'e.description' WHEN'workspace_id' THEN'e.workspace_source_id' WHEN'user_id' THEN'e.user_source_id' WHEN'project_id' THEN'e.project_source_id' WHEN'time_entry_id' THEN'e.legacy_id' WHEN'duration' THEN'e.duration_ms' END;
 IF op IN('empty','not empty') AND expr IS NOT NULL THEN
  RETURN CASE WHEN prop='description' THEN format('(coalesce(%s,'''')%s'''')',expr,CASE WHEN op='empty' THEN'=' ELSE'<>' END) ELSE expr||CASE WHEN op='empty' THEN' IS NULL' ELSE' IS NOT NULL' END END;
 END IF;
 IF prop='tag_ids' AND op='contains one of' THEN
  SELECT string_agg(quote_literal(v)||'::bigint',',') INTO ids FROM jsonb_array_elements_text(f->'value')v;
  RETURN 'EXISTS(SELECT 1 FROM public.time_entry_tags t WHERE t.owner_id=e.owner_id AND t.entry_legacy_id=e.legacy_id AND t.tag_source_id IN('||coalesce(ids,'NULL')||'))';
 END IF;
 IF expr IS NULL THEN RAISE EXCEPTION 'Unsupported filter property'; END IF;
 IF prop='description' THEN
  IF value IS NULL OR length(value)>3000 THEN RAISE EXCEPTION 'Invalid text filter'; END IF;
  CASE op
   WHEN'contains' THEN RETURN format('(strpos(lower(%s),lower(%L))>0)',expr,value);
   WHEN'not contains' THEN RETURN format('(strpos(lower(%s),lower(%L))=0)',expr,value);
   WHEN'starts with' THEN RETURN format('(left(lower(%s),length(%L))=lower(%L))',expr,value,value);
   WHEN'ends with' THEN RETURN format('(right(lower(%s),length(%L))=lower(%L))',expr,value,value);
   WHEN'=' THEN RETURN format('(lower(%s)=lower(%L))',expr,value);
   WHEN'!=' THEN RETURN format('(lower(%s)<>lower(%L))',expr,value);
   ELSE RAISE EXCEPTION 'Unsupported text operator';
  END CASE;
 END IF;
 IF op='in' THEN
  SELECT string_agg(quote_literal(v)||'::bigint',',') INTO ids FROM jsonb_array_elements_text(f->'value')v;
  RETURN expr||' IN('||coalesce(ids,'NULL')||')';
 END IF;
 IF op NOT IN('=','!=','>','<','>=','<=') OR value IS NULL THEN RAISE EXCEPTION 'Unsupported numeric operator'; END IF;
 RETURN format('(%s %s %L::bigint)',expr,op,value);
END $$;

CREATE FUNCTION public.tracking_analytics(p_owner uuid,p_query jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.tracking_accounts;from_day date;to_day date;predicate text;f jsonb;prop text;expr text;expressions text[];headers jsonb:='[]';
 limit_rows integer;offset_rows bigint;page bigint;direction text;result jsonb;projects jsonb;tags jsonb;aggregation jsonb;aggregate_parts text[];fn text;
BEGIN
 SELECT * INTO a FROM public.tracking_accounts WHERE owner_id=p_owner;
 IF NOT FOUND OR NOT a.storage_enabled THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 from_day:=(p_query->'period'->>'from')::date;to_day:=(p_query->'period'->>'to')::date;
 IF from_day IS NULL OR to_day IS NULL OR from_day>to_day THEN RAISE EXCEPTION 'Invalid Analytics dates'; END IF;
 predicate:=format('e.owner_id=%L::uuid AND e.deleted_at IS NULL AND e.stop_time IS NOT NULL AND e.source_local_date BETWEEN %L::date AND %L::date',p_owner,from_day,to_day);
 FOR f IN SELECT * FROM jsonb_array_elements(coalesce(p_query->'filters','[]')) LOOP predicate:=predicate||' AND '||tracking_private.filter_sql(f); END LOOP;
 IF p_query?'aggregations' THEN
  FOR aggregation IN SELECT * FROM jsonb_array_elements(p_query->'aggregations') LOOP
   fn:=aggregation->>'function';prop:=aggregation->>'property';
   IF NOT(fn='count' AND prop='time_entry_id' OR fn IN('sum','min','max') AND prop='duration') THEN RAISE EXCEPTION 'Unsupported aggregation'; END IF;
   aggregate_parts:=array_append(aggregate_parts,format('%s(%s) AS %I',fn,CASE WHEN prop='time_entry_id' THEN'*' ELSE'e.duration_ms' END,fn||'_'||prop));
  END LOOP;
  EXECUTE 'SELECT jsonb_build_object(''data_json_row'',jsonb_build_array(to_jsonb(s))) FROM(SELECT '||array_to_string(aggregate_parts,',')||' FROM public.time_entries e WHERE '||predicate||')s' INTO result;
  RETURN result;
 END IF;
 FOR f IN SELECT * FROM jsonb_array_elements(p_query->'attributes') LOOP
  prop:=f->>'property';headers:=headers||jsonb_build_array(prop);
  expr:=CASE prop
   WHEN'time_entry_id' THEN'e.legacy_id' WHEN'description' THEN'e.description' WHEN'duration' THEN'e.duration_ms'
   WHEN'project_id' THEN'e.project_source_id'
   WHEN'start_date' THEN format('to_char(e.start_time AT TIME ZONE %L,''YYYY-MM-DD'')',a.timezone)
   WHEN'start_time' THEN format('to_char(e.start_time AT TIME ZONE %L,''HH24:MI:SS.MS'')',a.timezone)
   WHEN'stop_time' THEN format('to_char(e.stop_time AT TIME ZONE %L,''HH24:MI:SS.MS'')',a.timezone)
   WHEN'tag_ids' THEN'(SELECT coalesce(jsonb_agg(t.tag_source_id ORDER BY t.ordinal),''[]''::jsonb) FROM public.time_entry_tags t WHERE t.owner_id=e.owner_id AND t.entry_legacy_id=e.legacy_id)'
  END;
  IF expr IS NULL OR jsonb_array_length(headers)>16 THEN RAISE EXCEPTION 'Unsupported Analytics attribute'; END IF;
  expressions:=array_append(expressions,expr);
 END LOOP;
 IF expressions IS NULL THEN RAISE EXCEPTION 'Missing Analytics attributes'; END IF;
 limit_rows:=least(coalesce((p_query->'pagination'->>'per_page')::integer,(p_query->>'limit')::integer,1000),1000);
 page:=coalesce((p_query->'pagination'->>'page')::bigint,1);
 offset_rows:=CASE WHEN p_query?'pagination' THEN(page-1)*limit_rows ELSE coalesce((p_query->>'offset')::bigint,0) END;
 IF limit_rows<1 OR offset_rows<0 OR page<1 THEN RAISE EXCEPTION 'Invalid Analytics pagination'; END IF;
 direction:=CASE WHEN p_query->'ordinations'->0->>'direction'='asc' THEN'ASC' ELSE'DESC' END;
 EXECUTE 'SELECT coalesce(jsonb_agg(s.row),''[]''::jsonb) FROM(SELECT jsonb_build_array('||array_to_string(expressions,',')||') row FROM public.time_entries e WHERE '||predicate||' ORDER BY e.start_time '||direction||',e.legacy_id '||direction||format(' LIMIT %s OFFSET %s',limit_rows,offset_rows)||')s' INTO result;
 SELECT coalesce(jsonb_object_agg(source_id::text,jsonb_build_object('name',name,'color',color)),'{}') INTO projects FROM public.tracking_projects WHERE owner_id=p_owner;
 SELECT coalesce(jsonb_object_agg(source_id::text,jsonb_build_object('name',name)),'{}') INTO tags FROM public.tracking_tags WHERE owner_id=p_owner;
 RETURN jsonb_build_object('data_table',jsonb_build_array(headers)||result,'dictionaries',jsonb_build_object('projects',projects,'tags',tags));
END $$;
REVOKE ALL ON FUNCTION tracking_private.filter_sql(jsonb,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.tracking_analytics(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_analytics(uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
