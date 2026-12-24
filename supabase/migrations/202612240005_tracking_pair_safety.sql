-- Keep detached identities only until this connection ends. They cannot authorize edits.
create table tracking_private.detached_entries (
  pair uuid references tracking_private.pairs on delete cascade,
  native_id bigint not null, guest_id bigint not null,
  primary key(pair,native_id), unique(pair,guest_id)
);
alter table tracking_private.pairs add column needs_auth boolean not null default false;
alter table tracking_private.paired_entries add column versions jsonb not null default '{}';
-- Only store field names and timestamps, never descriptions, secrets or raw provider responses.
create table tracking_private.pair_writes (
  pair uuid references tracking_private.pairs on delete cascade,
  operation uuid not null, native boolean not null, source bigint not null,
  kind text not null, fields jsonb not null, snapshot jsonb,
  started timestamptz not null default clock_timestamp(), completed boolean not null default false,
  primary key(pair,operation)
);
revoke all on tracking_private.detached_entries,tracking_private.pair_writes from public,anon,authenticated;

create or replace function public.tracking_pair_link(p_owner uuid,p_actor text,p_pair text,p_source bigint,
  p_unlink boolean,p_target bigint default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  connection tracking_private.pairs;
  native boolean := p_actor='owner';
begin
  select * into connection from tracking_private.pairs where owner_id=p_owner
    and id::text=p_pair and invite is null and (native or guest_hash=p_actor) for update;
  if not found or connection.expires<=clock_timestamp() then return false; end if;
  if p_unlink then
    with detached as (
      delete from tracking_private.paired_entries where pair=connection.id
        and guest_id is not null and native_id is not null
        and (case when native then native_id else guest_id end)=p_source returning *
    ) insert into tracking_private.detached_entries(pair,native_id,guest_id)
      select pair,native_id,guest_id from detached on conflict do nothing;
    return true;
  end if;
  return exists(select 1 from tracking_private.paired_entries where pair=connection.id
    and (case when native then native_id else guest_id end)=p_source
    and (case when native then guest_id else native_id end)=p_target);
end $$;

alter function public.tracking_pair(uuid,text,text,jsonb) set schema tracking_private;
revoke all on function tracking_private.tracking_pair(uuid,text,text,jsonb) from service_role;
create function public.tracking_pair(p_owner uuid,p_actor text,p_action text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  c tracking_private.pairs;
  n boolean := p_actor='owner';
  src bigint := (p_args->>'source')::bigint;
  op uuid := (p_args->>'operation')::uuid;
  link tracking_private.paired_entries;
  detached tracking_private.detached_entries;
  job tracking_private.pair_writes;
  result jsonb;
  target bigint;
  ws bigint;
  original jsonb;
  field text;
begin
  if p_action in ('invite','preview','accept','decline','disconnect','status') then
    result:=tracking_private.tracking_pair(p_owner,p_actor,p_action,p_args);
    if p_action<>'status' or result is null then return result; end if;
    select * into c from tracking_private.pairs where id=(result->>'pair')::uuid;
    return result||jsonb_build_object('reauthenticate',c.needs_auth,
      'versions',coalesce((select jsonb_object_agg(case when n then native_id else guest_id end,versions)
        from tracking_private.paired_entries where pair=c.id and guest_id is not null and versions<>'{}'),'{}'),
      'detached',coalesce((select jsonb_agg(case when n then native_id else guest_id end)
        from tracking_private.detached_entries where pair=c.id),'[]'),
      'reviews',coalesce((select jsonb_agg(jsonb_build_object('operation',operation,'source',source,
        'kind',kind,'fields',fields,'snapshot',snapshot,'started',started))
        from tracking_private.pair_writes where pair=c.id and native=n and not completed),'[]'));
  end if;
  select * into c from tracking_private.pairs where owner_id=p_owner and invite is null
    and id::text=p_args->>'pair' and (n or guest_hash=p_actor) for update;
  if not found then return null; end if;
  if c.expires<=clock_timestamp() then
    delete from tracking_private.pairs where id=c.id;
    return null;
  end if;
  if p_action='health' and n then
    return jsonb_build_object('token',(select decrypted_secret from vault.decrypted_secrets where id=c.vault_id));
  elsif p_action='expired' then
    update tracking_private.pairs set needs_auth=true where id=c.id;
    return 'true';
  elsif p_action='rotate' and not n then
    if (p_args->>'user')::bigint is distinct from c.guest_user or
      (p_args->>'workspace')::bigint is distinct from c.guest_workspace or
      nullif(p_args->>'token','') is null or nullif(p_args->>'hash','') is null then return null; end if;
    update tracking_private.pairs set vault_id=vault.create_secret(p_args->>'token'),
      guest_hash=p_args->>'hash',needs_auth=false where id=c.id;
    delete from vault.secrets where id=c.vault_id;
    return 'true';
  end if;
  select * into link from tracking_private.paired_entries where pair=c.id
    and (case when n then native_id else guest_id end)=src;
  target:=case when n then link.guest_id else link.native_id end;
  if p_action='relink' then
    select * into detached from tracking_private.detached_entries where pair=c.id
      and (case when n then native_id else guest_id end)=src;
    if not found then return null; end if;
    if not exists(select 1 from public.time_entries where owner_id=p_owner and legacy_id=detached.native_id and deleted_at is null)
      then return null; end if;
    if p_args->>'confirmed' is null then
      return jsonb_build_object('guest',detached.guest_id,'user',c.guest_user,'workspace',c.guest_workspace,
        'token',(select decrypted_secret from vault.decrypted_secrets where id=c.vault_id));
    end if;
    if (p_args->>'confirmed')::bigint<>detached.guest_id then return null; end if;
    insert into tracking_private.paired_entries(pair,native_id,guest_id,versions)
      values(c.id,detached.native_id,detached.guest_id,jsonb_build_object('link',gen_random_uuid()));
    delete from tracking_private.detached_entries where pair=c.id and native_id=detached.native_id;
    return 'true';
  end if;
  if op is not null then
    select * into job from tracking_private.pair_writes where pair=c.id and operation=op;
    if found and (job.native<>n or job.source<>src) then return null; end if;
    if p_action='verify' then
      if job.operation is null or job.completed or target is null or exists(
        select 1 from jsonb_array_elements_text(job.fields) where link.versions->>value is distinct from op::text)
        then return null; end if;
      return 'true';
    elsif p_action='reviewed' then
      delete from tracking_private.pair_writes where pair=c.id and operation=op and native=n and source=src;
      return 'true';
    elsif p_action='record' then
      if job.operation is not null then return jsonb_build_object('completed',job.completed); end if;
      if p_args->>'kind' in ('edit','delete') and target is null then return null; end if;
      if p_args->>'kind'='delete' and (link.versions->>'link') is distinct from (p_args->>'generation')
        then return null; end if;
      for field in select jsonb_array_elements_text(p_args->'fields') loop
        if (link.versions->field) is distinct from (p_args->'versions'->field)
          or (link.versions->'link') is distinct from (p_args->'versions'->'link') then
          return '{"conflict":true}';
        end if;
      end loop;
      insert into tracking_private.pair_writes(pair,operation,native,source,kind,fields,snapshot)
        values(c.id,op,n,src,p_args->>'kind',p_args->'fields',p_args->'snapshot');
      if target is not null and job.operation is null then
        update tracking_private.paired_entries set versions=versions||coalesce(
          (select jsonb_object_agg(value,op) from jsonb_array_elements_text(p_args->'fields')),'{}')
          where pair=c.id and native_id=link.native_id;
      end if;
      return '{"recorded":true}';
    elsif p_action='done' then
      update tracking_private.pair_writes set completed=true,snapshot=null where pair=c.id and operation=op;
      return to_jsonb(found);
    end if;
  end if;
  if p_action='delete' then
    if (link.versions->>'link') is distinct from (p_args->>'generation') then return null; end if;
    if target is null then return null; end if;
    if n and p_args->>'confirmed' is null then
      return jsonb_build_object('target',target,'user',c.guest_user,'workspace',c.guest_workspace,
        'token',(select decrypted_secret from vault.decrypted_secrets where id=c.vault_id));
    elsif n then
      if (p_args->>'confirmed')::bigint<>target then return null; end if;
    else
      select workspace_source_id into strict ws from public.time_entries where owner_id=p_owner and legacy_id=target and deleted_at is null;
      perform public.tracking_mutate(p_owner,'entry','delete',target,ws,'{}','pair:'||gen_random_uuid());
    end if;
    delete from tracking_private.paired_entries where pair=c.id and native_id=link.native_id;
    return 'true';
  end if;
  if p_action in ('native','dispatch') then
    if target is not null and p_args->>'newLink'='true' then return '{"conflict":true}'; end if;
    if exists(select 1 from tracking_private.detached_entries where pair=c.id
        and (case when n then native_id else guest_id end)=src) then if coalesce((p_args->>'create')::boolean,false) then return '{"detached":true}'; end if; return null; end if;
    if op is not null and (job.operation is null or job.completed or exists(
      select 1 from jsonb_array_elements_text(job.fields) where link.versions->>value is distinct from op::text))
      then return '{"conflict":true}'; end if;
    if p_action='native' and not n and target is not null and p_args ? 'patch' then
      perform 1 from public.tracking_accounts where owner_id=p_owner for update;
      original:=tracking_private.entry_json(p_owner,target);
      if original is null or original->>'server_deleted_at' is not null then return null; end if;
      p_args:=jsonb_set(p_args,'{entry}',original||(p_args->'patch'));
    end if;
  end if;
  return tracking_private.tracking_pair(p_owner,p_actor,p_action,p_args);
end $$;
revoke all on function public.tracking_pair(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_pair(uuid,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
