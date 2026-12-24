begin;
do $$
declare
  who uuid:=gen_random_uuid();
  invite jsonb;
  args jsonb;
  saved jsonb;
  cred uuid;
  grant_args jsonb:='{"hash":"fixture","token":"test-only","user":99,"workspace":52}';
begin
  if has_function_privilege('authenticated','public.tracking_pair(uuid,text,text,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.tracking_pair(uuid,text,text,jsonb)','EXECUTE')
    then raise exception 'Exposed RPC'; end if;
  insert into auth.users(id) values(who);
  insert into public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
    values(who,47,'UTC','{}',true);
  insert into public.tracking_workspaces(owner_id,source_id,payload) values(who,51,'{}');
  insert into public.tracking_projects(owner_id,source_id,workspace_source_id,name,active,payload)
    values(who,61,51,'Design',true,'{}'),(who,62,51,'Design',false,'{}'),
          (who,63,51,'Other',true,'{}'),(who,64,51,'other',true,'{}');
  invite:=public.tracking_pair(who,'owner','invite',jsonb_build_object('hash','fixture','expires',now()+interval '1 day'));
  if invite is null or (invite->>'until')::timestamptz>clock_timestamp()+interval '15 minutes' then raise exception 'Invite lifetime'; end if;
  if public.tracking_pair(who,'guest','accept','{"hash":"wrong"}') is not null then raise exception 'Wrong secret'; end if;
  if public.tracking_pair(who,'guest','accept',grant_args) is null then raise exception 'Acceptance'; end if;
  if public.tracking_pair(who,'other','accept',grant_args) is not null then raise exception 'Replay'; end if;
  select vault_id into strict cred from tracking_private.pairs where owner_id=who;
  args:=jsonb_build_object('pair',invite->>'pair','source',103,'create',true);
  if public.tracking_pair(who,'other','native',args) is not null then raise exception 'Foreign session'; end if;
  if public.tracking_pair(who,'owner','dispatch',args)->>'token' is distinct from 'test-only' then raise exception 'Missing grant'; end if;
  if public.tracking_pair(who,'owner','dispatch',args)->>'pending' is distinct from 'true' then raise exception 'Duplicate create'; end if;
  perform public.tracking_pair(who,'owner','finish',args||'{"target":12}');
  if public.tracking_pair(who,'owner','dispatch',args)->>'target' is distinct from '12' then raise exception 'Lost link'; end if;
  args:=args||'{"source":19,"entry":{"description":"sample","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}}';
  perform public.tracking_pair(who,'guest','native',args);
  if exists(select 1 from public.time_entries where owner_id=who and project_source_id is not null)
    then raise exception 'New unmatched entry should be unassigned'; end if;
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":" DESIGN "}');
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":"Other"}');
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":"Missing"}');
  perform public.tracking_pair(who,'guest','native',jsonb_set(args,'{entry,description}','"changed"'));
  if (select count(*) from public.time_entries where owner_id=who)<>1 or
    not exists(select 1 from public.time_entries where owner_id=who and description='changed' and project_source_id=61) then raise exception 'Native mirror'; end if;
  saved:=public.tracking_pair(who,'guest','status','{}');
  if not (saved->'entries' @> '[19,12]') or saved::text like '%test-only%' then raise exception 'Status'; end if;
  perform public.tracking_timer_action(who,51,'start','2026-01-01T11:00:00Z','{"description":"prior"}','prior');
  args:=args||'{"source":20,"project_name":"Design","entry":{"description":"shared","start":"2026-01-01T12:00:00Z","stop":null}}';
  perform public.tracking_pair(who,'guest','native',args);
  perform public.tracking_pair(who,'guest','native',args);
  if not exists(select 1 from public.time_entries where owner_id=who and description='prior'
    and start_time='2026-01-01T11:00:00Z' and stop_time='2026-01-01T12:00:00Z')
    or (select count(*) from public.time_entries where owner_id=who)<>3
    or not exists(select 1 from public.time_entries where owner_id=who and description='shared' and project_source_id=61
    and start_time='2026-01-01T12:00:00Z' and stop_time is null) then raise exception 'Shared switch'; end if;
  perform public.tracking_timer_action(who,51,'start','2026-01-01T13:00:00Z','{"description":"later"}','later');
  if public.tracking_pair(who,'guest','native',args||'{"create":false}')->>'busy' is distinct from 'true'
    or public.tracking_pair(who,'guest','native',args||'{"source":21}')->>'busy' is distinct from 'true'
    or not exists(select 1 from public.time_entries where owner_id=who and description='later' and stop_time is null)
    then raise exception 'Newer timer interrupted'; end if;
  update tracking_private.pairs set expires=now()-interval '1 second' where owner_id=who;
  if public.tracking_pair(who,'guest','native',args) is not null then raise exception 'Expired write'; end if;
  if exists(select 1 from vault.secrets where id=cred) or exists(select 1 from tracking_private.paired_entries where pair=(invite->>'pair')::uuid)
    or not exists(select 1 from public.time_entries where owner_id=who) then raise exception 'Expiry cleanup'; end if;
  invite:=public.tracking_pair(who,'owner','invite',jsonb_build_object('hash','fixture','expires',now()+interval '1 day'));
  perform public.tracking_pair(who,'guest','accept',grant_args);
  select vault_id into strict cred from tracking_private.pairs where owner_id=who;
  perform public.tracking_pair(who,'guest','disconnect',invite);
  if exists(select 1 from vault.secrets where id=cred) then raise exception 'Revoke cleanup'; end if;
  invite:=public.tracking_pair(who,'owner','invite',jsonb_build_object('hash','fixture','expires',now()+interval '1 day'));
  perform public.tracking_pair(who,'guest','decline',grant_args);
  if public.tracking_pair(who,'guest','accept',grant_args) is not null then raise exception 'Decline'; end if;
  invite:=public.tracking_pair(who,'owner','invite',jsonb_build_object('hash','fixture','expires',now()+interval '1 day'));
  perform public.tracking_pair(who,'guest','accept',grant_args);
  select vault_id into strict cred from tracking_private.pairs where owner_id=who;
  update tracking_private.pairs set expires=now()-interval '1 second' where owner_id=who;
  execute (select command from cron.job where command like '%delete from tracking_private.pairs%');
  if exists(select 1 from vault.secrets where id=cred) then raise exception 'Scheduled cleanup'; end if;
end $$;
rollback;
