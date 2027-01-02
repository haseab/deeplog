begin;
do $$
declare
  who uuid:=gen_random_uuid();
  invite jsonb;
  args jsonb;
  saved jsonb;
  cred uuid;
  change jsonb;
  grant_args jsonb:='{"hash":"fixture","token":"test-only","user":99,"workspace":52}';
begin
  if has_function_privilege('authenticated','public.tracking_pair(uuid,text,text,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.tracking_pair(uuid,text,text,jsonb)','EXECUTE')
    then raise exception 'Exposed RPC'; end if;
  insert into auth.users(id) values(who);
  insert into public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
    values(who,47,'UTC','{}',true);
  insert into public.tracking_workspaces(owner_id,source_id,payload) values(who,51,'{}');
  insert into public.tracking_tags(owner_id,source_id,workspace_source_id,name,payload)
    values(who,71,51,'Local','{}'),(who,72,51,'Focus','{}'),(who,73,51,'Repeat','{}'),(who,74,51,'repeat','{}');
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
  args:=args||'{"source":19,"tag_names":["Local"],"entry":{"description":"sample","start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:00:00Z"}}';
  perform public.tracking_pair(who,'guest','native',args);
  if exists(select 1 from public.time_entries where owner_id=who and project_source_id is not null)
    then raise exception 'New unmatched entry should be unassigned'; end if;
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":" DESIGN "}');
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":"Other"}');
  perform public.tracking_pair(who,'guest','native',args||'{"project_name":"Missing"}');
  perform public.tracking_pair(who,'guest','native',jsonb_set(args,'{entry,description}','"changed"'));
  if (select count(*) from public.time_entries where owner_id=who)<>1 or
    not exists(select 1 from public.time_entries where owner_id=who and description='changed' and project_source_id=61) then raise exception 'Native mirror'; end if;
  perform public.tracking_pair(who,'guest','native',args||'{"tag_names":[" FOCUS ","Repeat","Missing","Focus"]}');
  perform public.tracking_pair(who,'guest','native',args||'{"tag_names":["Focus"]}');
  if (select array_agg(tag_source_id order by ordinal) from public.time_entry_tags where owner_id=who)
    is distinct from array[71,72]::bigint[] then raise exception 'Shared tags must be additive and unique'; end if;
  if (select count(*) from public.tracking_tags where owner_id=who)<>4 then raise exception 'Unexpected catalog edit'; end if;
  saved:=public.tracking_pair_compare(who,'guest',invite->>'pair',19);
  if saved#>>'{entry,description}' is distinct from 'sample' or saved::text like '%test-only%'
    or public.tracking_pair_compare(who,'other',invite->>'pair',19) is not null
    or public.tracking_pair_compare(who,'guest',invite->>'pair',999) is not null
    or has_function_privilege('authenticated','public.tracking_pair_compare(uuid,text,text,bigint)','EXECUTE')
    then raise exception 'Comparison scope'; end if;
  saved:=public.tracking_pair(who,'guest','status','{}');
  if not (saved->'entries' @> '[19,12]') or saved::text like '%test-only%' then raise exception 'Status'; end if;
  change:=invite||jsonb_build_object('source',999,'removed',103,'operation',gen_random_uuid());
  if public.tracking_pair_transform(who,'owner',change)->>'discarded' is distinct from '12'
    then raise exception 'Missing delete grant'; end if;
  if public.tracking_pair_transform(who,'owner',change) is distinct from '{"complete":false}'::jsonb
    then raise exception 'Duplicate grant'; end if;
  perform public.tracking_pair_transform(who,'owner',change||'{"phase":"unlink","confirmed":12}');
  perform public.tracking_pair_transform(who,'owner',change||'{"phase":"complete"}');
  if public.tracking_pair_transform(who,'owner',change) is distinct from '{"complete":true}'::jsonb
    or exists(select 1 from tracking_private.paired_entries where pair=(invite->>'pair')::uuid and guest_id=12)
    then raise exception 'Lost receipt or stale link'; end if;
  perform public.tracking_timer_action(who,51,'start','2026-01-01T11:00:00Z','{"description":"prior"}','prior');
  args:=args||'{"source":20,"tag_names":["focus","unknown"],"project_name":"Design","entry":{"description":"shared","start":"2026-01-01T12:00:00Z","stop":null}}';
  perform public.tracking_pair(who,'guest','native',args);
  perform public.tracking_pair(who,'guest','native',args);
  if not exists(select 1 from public.time_entry_tags t join public.time_entries e
      on e.owner_id=t.owner_id and e.legacy_id=t.entry_legacy_id
      where e.owner_id=who and e.description='shared' and t.tag_source_id=72)
    then raise exception 'Shared running timer missing tag'; end if;
  if not exists(select 1 from public.time_entries where owner_id=who and description='prior'
    and start_time='2026-01-01T11:00:00Z' and stop_time='2026-01-01T12:00:00Z')
    or (select count(*) from public.time_entries where owner_id=who)<>3
    or not exists(select 1 from public.time_entries where owner_id=who and description='shared' and project_source_id=61
    and start_time='2026-01-01T12:00:00Z' and stop_time is null) then raise exception 'Shared switch'; end if;
  if has_function_privilege('authenticated','public.tracking_pair_transform(uuid,text,jsonb)','EXECUTE') or
     has_function_privilege('anon','public.tracking_pair_transform(uuid,text,jsonb)','EXECUTE')
     then raise exception 'Exposed pair transform'; end if;
  change:=invite||'{"source":20,"child":22,"start":"2026-01-01T12:00:00Z","stop":"2026-01-01T12:30:00Z","childStart":"2026-01-01T12:30:00Z","childStop":null}';
  if public.tracking_pair_transform(who,'other',change) is not null then raise exception 'Foreign transform'; end if;
  perform public.tracking_pair_transform(who,'guest',change);
  perform public.tracking_pair_transform(who,'guest',change);
  if (select count(*) from public.time_entries where owner_id=who and deleted_at is null)<>4
    or not exists(select 1 from public.time_entries e join public.time_entry_tags t on t.owner_id=e.owner_id
      and t.entry_legacy_id=e.legacy_id join tracking_private.paired_entries l on l.native_id=e.legacy_id
      where e.owner_id=who and l.guest_id=22 and e.project_source_id=61 and t.tag_source_id=72
      and e.start_time='2026-01-01T12:30:00Z' and e.stop_time is null and e.description='shared')
    then raise exception 'Split child not linked'; end if;
  change:=invite||'{"source":20,"removed":22,"start":"2026-01-01T12:00:00Z","stop":null}';
  perform public.tracking_pair_transform(who,'guest',change);
  if (select count(*) from public.time_entries where owner_id=who and deleted_at is null)<>3
    or not exists(select 1 from public.time_entries where owner_id=who and description='shared'
      and start_time='2026-01-01T12:00:00Z' and stop_time is null and deleted_at is null)
    or exists(select 1 from tracking_private.paired_entries where pair=(invite->>'pair')::uuid and guest_id=22)
    then raise exception 'Two shared timers did not combine'; end if;
  perform public.tracking_pair_transform(who,'guest',invite||'{"source":19,"removed":23,"start":"2026-01-01T10:00:00Z","stop":"2026-01-01T11:15:00Z","description":"private"}');
  if not exists(select 1 from public.time_entries where owner_id=who and description='sample'
    and stop_time='2026-01-01T11:15:00Z' and project_source_id=61)
    then raise exception 'Mixed combine changed shared details'; end if;
  perform public.tracking_pair_transform(who,'guest',invite||'{"source":24,"removed":19}');
  if exists(select 1 from public.time_entries where owner_id=who and description='sample' and deleted_at is null)
    or exists(select 1 from tracking_private.paired_entries where pair=(invite->>'pair')::uuid and guest_id in (19,24))
    then raise exception 'Shared copy survived absorption into private entry'; end if;
  -- Only requested fields change. A duplicate or stale claim must not dispatch again.
  declare
    op uuid:=gen_random_uuid();
    request jsonb:=invite||jsonb_build_object('operation',op,'source',20,'kind','edit','fields',jsonb_build_array('description'));
    linkid bigint;
    state jsonb;
  begin
    select native_id into strict linkid from tracking_private.paired_entries where pair=(invite->>'pair')::uuid and guest_id=20;
    if public.tracking_pair(who,'guest','record',request)->>'recorded' is distinct from 'true' then raise exception 'No claim'; end if;
    if public.tracking_pair(who,'guest','record',request)->>'completed' is distinct from 'false' then raise exception 'Replay'; end if;
    if public.tracking_pair(who,'owner','record',request||jsonb_build_object('source',linkid,'operation',gen_random_uuid()))->>'conflict' is distinct from 'true' then raise exception 'Stale field accepted'; end if;
    if public.tracking_pair(who,'guest','native',request||'{"create":false,"patch":{"description":"New description"},"entry":{"start":"2026-01-01T08:00:00Z","stop":"2026-01-01T09:00:00Z"}}') is distinct from 'true'::jsonb then raise exception 'Patch not applied'; end if;
    state:=tracking_private.entry_json(who,linkid);
    if state->>'description' is distinct from 'New description' or (state->>'start')::timestamptz<>'2026-01-01T12:00:00Z' or state->>'stop' is not null then raise exception 'Patch changed unrelated times'; end if;
    if jsonb_array_length(public.tracking_pair(who,'guest','status','{}')->'reviews')<>1 then raise exception 'Missing review'; end if;
    perform public.tracking_pair(who,'guest','done',request);
    if public.tracking_pair(who,'guest','record',request)->>'completed' is distinct from 'true' then raise exception 'Lost acknowledgement'; end if;
    if public.tracking_pair(who,'owner','record',request||jsonb_build_object('source',linkid,'operation',gen_random_uuid(),'fields',jsonb_build_array('stop')))->>'recorded' is distinct from 'true' then raise exception 'Unrelated field blocked'; end if;
  end;
  -- Unlink in either direction. Only the association disappears.
  declare
    pid text:=invite->>'pair';
    original bigint;
    snapshot jsonb;
  begin
    select native_id into strict original from tracking_private.paired_entries where pair=pid::uuid and guest_id=20;
    snapshot:=tracking_private.entry_json(who,original);
    if public.tracking_pair_link(who,'other',pid,20,true)
      or public.tracking_pair_link(who,'owner','wrong',original,true)
      or not public.tracking_pair_link(who,'owner',pid,original,false,20)
      then raise exception 'Wrong authorization'; end if;
    perform public.tracking_pair_link(who,'guest',pid,20,true);
    if public.tracking_pair_link(who,'owner',pid,original,false,20)
      or public.tracking_pair(who,'guest','native',args||'{"create":false}') is not null
      or public.tracking_pair(who,'owner','dispatch',jsonb_build_object('pair',pid,'source',original,'create',false)) is not null
      or tracking_private.entry_json(who,original) is distinct from snapshot
      then raise exception 'Unlinked entry changed or still linked'; end if;
    if public.tracking_pair(who,'guest','relink',invite||'{"source":20,"confirmed":20}') is distinct from 'true'::jsonb
      or tracking_private.entry_json(who,original) is distinct from snapshot then raise exception 'Guest relink'; end if;
    if public.tracking_pair_compare(who,'guest',invite->>'pair',20) is not null
      or public.tracking_pair_compare(who,'owner',invite->>'pair',original) is not null
      then raise exception 'Private details exposed after relink'; end if;
    insert into tracking_private.paired_entries(pair,native_id,guest_id) values(pid::uuid,333,444);
    perform public.tracking_pair_link(who,'owner',pid,original,true);
    if public.tracking_pair_link(who,'guest',pid,20,false,original)
      or not public.tracking_pair_link(who,'guest',pid,444,false,333)
      or tracking_private.entry_json(who,original) is distinct from snapshot
      then raise exception 'Owner unlink changed unrelated data'; end if;
    if public.tracking_pair(who,'owner','relink',invite||jsonb_build_object('source',original,'confirmed',20)) is distinct from 'true'::jsonb
      or tracking_private.entry_json(who,original) is distinct from snapshot then raise exception 'Owner relink'; end if;
  end;
  -- A private switch keeps the shared history and starts one unlinked blank.
  declare
    state jsonb:=public.tracking_pair(who,'guest','status','{}');
    request jsonb:=invite||jsonb_build_object('operation',gen_random_uuid(),'source',20,
      'kind','continuation','fields',jsonb_build_array('stop'),'versions',state#>'{versions,20}',
      'patch',jsonb_build_object('stop','2026-01-01T12:30:00Z'));
    successor bigint;
  begin
    if public.tracking_pair(who,'guest','record',request)->>'recorded' is distinct from 'true'
      or public.tracking_pair_continue(who,'other',request) then raise exception 'Bad continuation grant'; end if;
    if not public.tracking_pair_continue(who,'guest',request) then raise exception 'Missing continuation'; end if;
    select legacy_id into strict successor from public.time_entries where owner_id=who and deleted_at is null
      and stop_time is null and start_time='2026-01-01T12:30:00Z' and coalesce(description,'')='' and project_source_id is null;
    if exists(select 1 from tracking_private.paired_entries where native_id=successor)
      or exists(select 1 from public.time_entry_tags where owner_id=who and entry_legacy_id=successor)
      or not exists(select 1 from public.time_entries where owner_id=who and description='New description'
        and stop_time='2026-01-01T12:30:00Z') then raise exception 'Wrong private successor'; end if;
    perform public.tracking_pair_continue(who,'guest',request);
    if not exists(select 1 from public.time_entries where owner_id=who and legacy_id=successor and stop_time is null)
      then raise exception 'Replaced private timer'; end if;
    perform public.tracking_pair(who,'guest','done',request);
  end;
  perform public.tracking_timer_action(who,51,'start','2026-01-01T13:00:00Z','{"description":"later"}','later');
  if public.tracking_pair(who,'guest','native',args||'{"create":false}')->>'busy' is distinct from 'true'
    or public.tracking_pair(who,'guest','native',args||'{"source":21}')->>'busy' is distinct from 'true'
    or not exists(select 1 from public.time_entries where owner_id=who and description='later' and stop_time is null)
    then raise exception 'Newer timer interrupted'; end if;
  if public.tracking_pair(who,'guest','rotate',invite||grant_args||'{"user":101}') is not null then raise exception 'Account change'; end if;
  perform public.tracking_pair(who,'owner','expired',invite);
  if public.tracking_pair(who,'guest','status','{}')->>'reauthenticate' is distinct from 'true' then raise exception 'Missing expired status'; end if;
  perform public.tracking_pair(who,'guest','rotate',invite||grant_args||'{"hash":"new-guest","token":"replacement"}');
  if public.tracking_pair(who,'guest','status','{}') is not null
    or public.tracking_pair(who,'new-guest','status','{}')->>'reauthenticate' is distinct from 'false'
    or exists(select 1 from vault.secrets where id=cred) then raise exception 'Rotation failed'; end if;
  select vault_id into strict cred from tracking_private.pairs where owner_id=who;
  saved:=public.tracking_pair(who,'new-guest','status','{}');
  if public.tracking_pair(who,'new-guest','record',invite||jsonb_build_object('source',20,'operation',gen_random_uuid(),'kind','delete','fields','[]'::jsonb)) is not null
    then raise exception 'Stale confirmation accepted'; end if;
  if public.tracking_pair(who,'new-guest','delete',invite||'{"source":20}') is not null then raise exception 'Stale deletion'; end if;
  saved:=public.tracking_pair(who,'new-guest','delete',invite||jsonb_build_object('source',20,'generation',saved#>>'{versions,20,link}'));
  if saved is distinct from 'true'::jsonb
    or exists(select 1 from tracking_private.paired_entries where pair=(invite->>'pair')::uuid and guest_id=20)
    or not exists(select 1 from public.time_entries where owner_id=who and description='New description' and deleted_at is not null)
    then raise exception 'Missing shared deletion'; end if;
  update tracking_private.pairs set expires=now()-interval '1 second' where owner_id=who;
  if public.tracking_pair(who,'new-guest','native',args) is not null then raise exception 'Expired write'; end if;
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
