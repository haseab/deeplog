-- Reserve each native operation once before contacting Toggl. A lost
-- acknowledgement must never replay a partner write.
create table tracking_private.pair_transforms (
  pair uuid references tracking_private.pairs(id) on delete cascade,
  operation uuid,
  completed boolean not null default false,
  primary key(pair,operation)
);
revoke all on tracking_private.pair_transforms from public,anon,authenticated;

-- Called only by the server after a successful local transform. Source IDs
-- belong to the caller. Counterpart IDs always come from the active pair.
create function public.tracking_pair_transform(p_owner uuid,p_actor text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  c tracking_private.pairs;
  n boolean := p_actor='owner';
  src bigint := (p_args->>'source')::bigint;
  child bigint := (p_args->>'child')::bigint;
  removed bigint := (p_args->>'removed')::bigint;
  op uuid := (p_args->>'operation')::uuid;
  done boolean;
  target bigint;
  discarded bigint;
  ws bigint;
  original jsonb;
  result jsonb;
  timing jsonb := jsonb_build_object('start',p_args->>'start','stop',p_args->>'stop');
  key text := 'pair:'||gen_random_uuid();
begin
  select * into c from tracking_private.pairs where owner_id=p_owner
    and id::text=p_args->>'pair' and invite is null and (n or guest_hash=p_actor) for update;
  if not found or c.expires<=clock_timestamp() then return null; end if;
  if (child is null)=(removed is null) or src=coalesce(child,removed) then
    raise exception 'Invalid pair transform';
  end if;
  select case when n then guest_id else native_id end into target
    from tracking_private.paired_entries where pair=c.id and
    (case when n then native_id else guest_id end)=src;
  if removed is not null then
    select case when n then guest_id else native_id end into discarded
      from tracking_private.paired_entries where pair=c.id and
      (case when n then native_id else guest_id end)=removed;
  end if;
  if n then
    select completed into done from tracking_private.pair_transforms where pair=c.id and operation=op;
    if p_args->>'phase'='complete' then
      update tracking_private.pair_transforms set completed=true where pair=c.id and operation=op;
      return to_jsonb(found);
    elsif p_args->>'phase'='unlink' then
      if done is distinct from false then return null; end if;
    elsif done is not null then
      return jsonb_build_object('complete',done);
    end if;
  end if;
  if n and p_args->>'phase'='unlink' then
    if discarded is distinct from (p_args->>'confirmed')::bigint then return null; end if;
    delete from tracking_private.paired_entries where pair=c.id and native_id=removed and guest_id=discarded;
    return 'true';
  end if;
  if target is null and discarded is null then return '{"skip":true}'; end if;
  if child is not null and exists(select 1 from tracking_private.paired_entries
      where pair=c.id and (case when n then native_id else guest_id end)=child) then
    return '{"skip":true}';
  end if;
  if n then
    insert into tracking_private.pair_transforms(pair,operation) values(c.id,op);
    return jsonb_build_object('target',target,'discarded',discarded,'workspace',c.guest_workspace,
      'user',c.guest_user,'token',(select decrypted_secret from vault.decrypted_secrets where id=c.vault_id));
  end if;
  perform 1 from public.tracking_accounts where owner_id=p_owner for update;
  if c.expires<=clock_timestamp() then return null; end if;
  select source_id into ws from public.tracking_workspaces where owner_id=p_owner order by source_id limit 1;
  if target is not null then
    original:=tracking_private.entry_json(p_owner,target);
    if original is null or original->>'server_deleted_at' is not null then raise exception 'Missing linked entry'; end if;
    if (p_args->>'stop' is null or (child is not null and p_args->>'childStop' is null))
      and exists(select 1 from public.time_entries where owner_id=p_owner and deleted_at is null
        and stop_time is null and legacy_id<>target and legacy_id is distinct from discarded)
      then raise exception 'Unrelated running timer'; end if;
  end if;
  if discarded is not null then
    perform public.tracking_mutate(p_owner,'entry','delete',discarded,ws,'{}',key||':delete');
    delete from tracking_private.paired_entries where pair=c.id and guest_id=removed;
  end if;
  if target is null then return 'true'; end if;
  perform public.tracking_mutate(p_owner,'entry','update',target,ws,timing,key||':keep');
  if child is not null then
    result:=public.tracking_mutate(p_owner,'entry','timer_start',null,ws,
      jsonb_build_object('description',original->>'description','project_id',original->'project_id',
        'tag_ids',original->'tag_ids','billable',original->'billable',
        'start',p_args->>'childStart','stop',p_args->>'childStop'),key||':child');
    insert into tracking_private.paired_entries(pair,native_id,guest_id)
      values(c.id,(result->>'id')::bigint,child);
  end if;
  return 'true';
end $$;
revoke all on function public.tracking_pair_transform(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_pair_transform(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
