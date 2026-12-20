BEGIN;
DO $$
DECLARE
  who uuid := gen_random_uuid();
  report jsonb;
BEGIN
  IF has_table_privilege('authenticated','public.tracking_shares','SELECT')
    OR has_function_privilege('anon','public.claim_tracking_share(uuid,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.read_tracking_share(uuid,text)','EXECUTE')
  THEN RAISE EXCEPTION 'Share privileges leaked'; END IF;
  INSERT INTO auth.users(id) VALUES(who);
  INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
    VALUES(who,47,'UTC','{}',true);
  INSERT INTO public.tracking_workspaces(owner_id,source_id,payload) VALUES(who,51,'{}');
  INSERT INTO public.time_entries(owner_id,workspace_source_id,user_source_id,description,description_sha256,
    start_time,stop_time,duration_ms,source_observed_at,source_local_date)
  SELECT who,51,47,'private',encode(sha256(convert_to('private','UTF8')),'hex'),
    now()-i*interval '1 hour',now()-i*interval '1 hour'+interval '1 minute',60000,now(),current_date
    FROM generate_series(1,3) i;
  INSERT INTO public.tracking_shares(owner_id,label,created_at,expires_at,invite_hash)
    VALUES(who,'private',now()-interval '150 minutes',now()+interval '1 day','invite');
  IF public.claim_tracking_share(gen_random_uuid(),'invite','bad') IS NOT NULL
    THEN RAISE EXCEPTION 'Wrong owner'; END IF;
  IF public.claim_tracking_share(who,'invite','viewer') IS NULL THEN RAISE EXCEPTION 'Claim failed'; END IF;
  IF public.claim_tracking_share(who,'invite','second') IS NOT NULL THEN RAISE EXCEPTION 'Replay'; END IF;
  IF public.read_tracking_share(who,'invite') IS NOT NULL THEN RAISE EXCEPTION 'Invite used as cookie'; END IF;
  report := public.read_tracking_share(who,'viewer');
  IF report->'rows' IS DISTINCT FROM '[{"project":"No project","seconds":120,"start":null,"stop":null}]'::jsonb
    OR report::text LIKE '%private%' THEN RAISE EXCEPTION 'Unsafe totals'; END IF;
  UPDATE public.tracking_shares SET timeline=true WHERE owner_id=who;
  report := public.read_tracking_share(who,'viewer');
  IF jsonb_array_length(report->'rows') IS DISTINCT FROM 2 OR report#>>'{rows,0,start}' IS NULL
    THEN RAISE EXCEPTION 'Timeline incorrect'; END IF;
  UPDATE public.tracking_shares SET expires_at=now()-interval '1 minute' WHERE owner_id=who;
  IF public.read_tracking_share(who,'viewer') IS NOT NULL THEN RAISE EXCEPTION 'Expired session'; END IF;
  UPDATE public.tracking_shares SET expires_at=now()+interval '1 day' WHERE owner_id=who;
  DELETE FROM public.tracking_shares WHERE owner_id=who;
  IF public.read_tracking_share(who,'viewer') IS NOT NULL THEN RAISE EXCEPTION 'Revoked session'; END IF;
END $$;
ROLLBACK;
