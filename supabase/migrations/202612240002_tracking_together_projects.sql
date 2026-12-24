-- Service only. The route supplies the verified native owner or the digest of
-- the accepting session. No direct client access to the Vault or link table.
create or replace function public.tracking_pair(p_owner uuid,p_actor text,p_action text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  c tracking_private.pairs;
  n boolean := p_actor='owner';
  source_id bigint := (p_args->>'source')::bigint;
  target bigint;
  ws bigint;
  matched_project bigint;
  merged_tags jsonb;
  entry jsonb := p_args->'entry';
  result jsonb;
  deadline timestamptz;
begin
  select * into c from tracking_private.pairs where owner_id=p_owner for update;
  if found and (c.expires<=clock_timestamp() or
      (c.invite is not null and c.invite_until<=clock_timestamp())) then
    delete from tracking_private.pairs where id=c.id;
    c:=null;
  end if;
  if p_action='invite' and n and c.id is null then
    deadline:=(p_args->>'expires')::timestamptz;
    if not isfinite(deadline) or deadline<=clock_timestamp() then return null; end if;
    insert into tracking_private.pairs(owner_id,expires,invite,invite_until)
    values(p_owner,deadline,p_args->>'hash',least(deadline,clock_timestamp()+interval '15 minutes'))
    returning * into c;
  elsif c.id is null then return null;
  elsif p_action in ('preview','accept','decline') then
    if c.invite is null or c.invite is distinct from p_args->>'hash' then return null; end if;
    if p_action='decline' then
      delete from tracking_private.pairs where id=c.id;
      return 'true'::jsonb;
    end if;
    if p_action='preview' then
      return jsonb_build_object('expires',c.expires,'until',c.invite_until,'inviter',
        (select left(profile->>'fullname',80) from public.tracking_accounts where owner_id=p_owner));
    end if;
    if n or p_actor is null or nullif(p_args->>'token','') is null or
      (p_args->>'user')::bigint is not distinct from
      (select toggl_user_id from public.tracking_accounts where owner_id=p_owner)
      then return null; end if;
    update tracking_private.pairs set invite=null,guest_hash=p_actor,guest_name=left(p_args->>'name',80),
      guest_user=(p_args->>'user')::bigint,guest_workspace=(p_args->>'workspace')::bigint,
      vault_id=vault.create_secret(p_args->>'token')
      where id=c.id returning * into c;
  elsif not coalesce(n or c.guest_hash=p_actor,false) then return null;
  elsif p_action='disconnect' and c.id::text=p_args->>'pair' then
    delete from tracking_private.pairs where id=c.id;
    return 'true'::jsonb;
  elsif p_action<>'status' then
    if c.invite is not null or c.id::text is distinct from p_args->>'pair' then return null; end if;
    if p_action='active' then
      return jsonb_build_object('expires',c.expires,'user',c.guest_user,'workspace',c.guest_workspace);
    end if;
    select case when n then guest_id else native_id end into target
      from tracking_private.paired_entries where pair=c.id
      and (case when n then native_id else guest_id end)=source_id;
    if p_action='finish' and n then
      update tracking_private.paired_entries set guest_id=(p_args->>'target')::bigint
        where pair=c.id and native_id=source_id and guest_id is null;
      return to_jsonb(found);
    elsif p_action='release' and n then
      delete from tracking_private.paired_entries where pair=c.id and native_id=source_id and guest_id is null;
      return 'true'::jsonb;
    elsif p_action='dispatch' and n then
      if found and target is null then return '{"pending":true}'::jsonb; end if;
      if target is null then
        if not coalesce((p_args->>'create')::boolean,false) then return null; end if;
        insert into tracking_private.paired_entries(pair,native_id) values(c.id,source_id);
      end if;
      return jsonb_build_object('target',target,'workspace',c.guest_workspace,'expires',c.expires,
        'token',(select decrypted_secret from vault.decrypted_secrets where id=c.vault_id));
    elsif p_action='native' and not n then
      if target is null and not coalesce((p_args->>'create')::boolean,false) then return null; end if;
      perform 1 from public.tracking_accounts where owner_id=p_owner for update;
      if c.expires<=clock_timestamp() then return null; end if;
      select w.source_id into ws from public.tracking_workspaces w where w.owner_id=p_owner order by w.source_id limit 1;
      -- The route derives the name from the authenticated source entry.
      -- Omit project_id entirely on ambiguity or absence, including on updates.
      entry:=jsonb_build_object('description',entry->>'description','start',entry->>'start','stop',entry->>'stop');
      if nullif(btrim(p_args->>'project_name'),'') is not null then
        select min(p.source_id) into matched_project from public.tracking_projects p
          where owner_id=p_owner and workspace_source_id=ws and active
            and lower(btrim(name))=lower(btrim(p_args->>'project_name'))
          having count(*)=1;
        if matched_project is not null then
          entry:=entry||jsonb_build_object('project_id',matched_project);
        end if;
      end if;
      -- Preserve existing tags in order under the account lock. Append only
      -- unique matches from this workspace, never inserting catalog rows.
      if p_args ? 'tag_names' then
        with matches as (
          select min(t.source_id) as id from public.tracking_tags t
          where t.owner_id=p_owner and t.workspace_source_id=ws
            and lower(btrim(t.name)) in (
              select lower(btrim(value)) from jsonb_array_elements_text(p_args->'tag_names')
              where btrim(value)<>'')
          group by lower(btrim(t.name)) having count(*)=1
        ), existing as (
          select tag_source_id as id, ordinal from public.time_entry_tags
          where owner_id=p_owner and entry_legacy_id=target
        )
        select jsonb_agg(id order by ordinal nulls last,id) into merged_tags from (
          select * from existing
          union all
          select id,null::integer from matches where id not in (select id from existing)
        ) combined;
        if merged_tags is not null then
          entry:=entry||jsonb_build_object('tag_ids',merged_tags);
        end if;
      end if;
      -- A new running share switches timers atomically under the account lock.
      -- Reject delayed starts and never switch on a linked edit.
      if p_args->'entry'->>'stop' is null and exists(select 1 from public.time_entries
        where owner_id=p_owner and deleted_at is null and stop_time is null and legacy_id is distinct from target
          and (target is not null or workspace_source_id<>ws or start_time>(p_args->'entry'->>'start')::timestamptz))
        then return '{"busy":true}'::jsonb; end if;
      if target is null and p_args->'entry'->>'stop' is null then
        result:=public.tracking_timer_action(p_owner,ws,'start',(p_args->'entry'->>'start')::timestamptz,
          entry-'start'-'stop','pair:'||gen_random_uuid()::text)->'createdEntry';
      else
        result:=public.tracking_mutate(p_owner,'entry',case when target is null then 'create' else 'update' end,
          target,ws,entry,'pair:'||gen_random_uuid()::text);
      end if;
      if target is null then
        insert into tracking_private.paired_entries(pair,native_id,guest_id) values(c.id,(result->>'id')::bigint,source_id);
      end if;
      return 'true'::jsonb;
    else return null;
    end if;
  end if;
  return jsonb_build_object('pair',c.id,'partner',case when n then c.guest_name else
    (select left(profile->>'fullname',80) from public.tracking_accounts where owner_id=p_owner) end,'expires',c.expires,'until',c.invite_until,'connected',c.invite is null,
    'entries',coalesce((select jsonb_agg(case when n then native_id else guest_id end)
      from tracking_private.paired_entries where pair=c.id and guest_id is not null),'[]'::jsonb));
end $$;
revoke all on function public.tracking_pair(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_pair(uuid,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
