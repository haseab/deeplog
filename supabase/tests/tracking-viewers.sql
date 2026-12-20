BEGIN;
SET LOCAL TIME ZONE 'UTC';
DO $$
DECLARE
  who uuid := gen_random_uuid();
  report jsonb;
  cutoff timestamptz := now()+interval '1 day';
BEGIN
  IF has_function_privilege('anon','public.activate_tracking_viewer(uuid,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.tracking_viewer_entries(uuid,text,date,date)','EXECUTE')
  THEN RAISE EXCEPTION 'Viewer privileges leaked'; END IF;
  INSERT INTO auth.users(id) VALUES(who);
  INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
    VALUES(who,47,'UTC','{}',true);
  INSERT INTO public.tracking_workspaces(owner_id,source_id,payload) VALUES(who,51,'{}');
  INSERT INTO public.time_entries(owner_id,workspace_source_id,user_source_id,description,description_sha256,
    start_time,stop_time,duration_ms,source_observed_at,source_local_date)
  SELECT who,51,47,'Example',encode(sha256(convert_to('Example','UTF8')),'hex'),
    now()-i*interval '1 day',CASE WHEN i>0 THEN now()-i*interval '1 day'+interval '1 minute' END,
    CASE WHEN i>0 THEN 60000 END,now(),current_date
    FROM unnest(array[0,1,20]) i;
  INSERT INTO public.tracking_shares(owner_id,label,expires_at,session_hash,activated_at)
    VALUES(who,'Legacy',cutoff,'first',now());
  report := public.tracking_viewer_entries(who,'first',NULL,NULL);
  IF jsonb_array_length(report->'rows') IS DISTINCT FROM 2 OR report#>>'{rows,0,stop}' IS NOT NULL
    OR report#>>'{rows,1,description}' IS DISTINCT FROM 'Example' THEN RAISE EXCEPTION 'Legacy upgrade'; END IF;
  report := public.tracking_viewer_entries(who,'first',current_date-20,current_date-20);
  IF jsonb_array_length(report->'rows') IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'History unavailable'; END IF;
  UPDATE public.tracking_shares SET invite_hash='replacement' WHERE owner_id=who;
  IF public.activate_tracking_viewer(who,'replacement','second',NULL) IS DISTINCT FROM cutoff THEN RAISE EXCEPTION 'Second'; END IF;
  IF public.activate_tracking_viewer(who,'replacement','third',NULL) IS DISTINCT FROM cutoff THEN RAISE EXCEPTION 'Third'; END IF;
  IF public.activate_tracking_viewer(who,'replacement','fourth',NULL) IS NOT NULL THEN RAISE EXCEPTION 'Fourth'; END IF;
  IF public.activate_tracking_viewer(who,'replacement','rotated','second') IS DISTINCT FROM cutoff THEN RAISE EXCEPTION 'Reopen'; END IF;
  IF public.tracking_viewer_entries(who,'second',NULL,NULL) IS NOT NULL
    OR public.tracking_viewer_entries(who,'rotated',NULL,NULL) IS NULL
    OR public.tracking_viewer_entries(who,'third',NULL,NULL) IS NULL
    OR public.tracking_viewer_entries(who,'first',NULL,NULL) IS NULL
    OR public.tracking_viewer_entries(who,'replacement',NULL,NULL) IS NOT NULL
    THEN RAISE EXCEPTION 'Session isolation'; END IF;
  DELETE FROM public.tracking_shares WHERE owner_id=who;
  IF public.tracking_viewer_entries(who,'third',NULL,NULL) IS NOT NULL THEN RAISE EXCEPTION 'Revocation'; END IF;
  INSERT INTO public.tracking_shares(owner_id,label,expires_at,invite_hash)
    VALUES(who,'New',cutoff,'fresh');
  FOR i IN 1..3 LOOP
    IF public.activate_tracking_viewer(who,'fresh',i::text,NULL) IS DISTINCT FROM cutoff THEN RAISE EXCEPTION 'Fresh activation'; END IF;
  END LOOP;
  IF public.activate_tracking_viewer(who,'fresh','fourth',NULL) IS NOT NULL THEN RAISE EXCEPTION 'Cap'; END IF;
  UPDATE public.tracking_shares SET created_at=now()-interval '1 day',expires_at=now()-interval '1 minute' WHERE owner_id=who;
  IF public.tracking_viewer_entries(who,'1',NULL,NULL) IS NOT NULL
    OR public.activate_tracking_viewer(who,'fresh','reactivate','1') IS NOT NULL THEN RAISE EXCEPTION 'Expiry'; END IF;
END $$;
ROLLBACK;
