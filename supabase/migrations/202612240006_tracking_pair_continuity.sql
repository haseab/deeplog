-- A guest switched away from a shared timer. Reuse the native start
-- transaction so its stop and the private successor share one boundary.
create function public.tracking_pair_continue(p_owner uuid,p_actor text,p_args jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  target bigint;
  workspace bigint;
  boundary timestamptz := (p_args#>>'{patch,stop}')::timestamptz;
  result jsonb;
begin
  -- verify locks the pair and checks the caller, link and field version.
  if p_actor='owner' or boundary is null or
     public.tracking_pair(p_owner,p_actor,'verify',p_args) is distinct from 'true'::jsonb
    then return false; end if;
  select l.native_id into target from tracking_private.paired_entries l
    join tracking_private.pair_writes w on w.pair=l.pair and w.source=l.guest_id
    where l.pair=(p_args->>'pair')::uuid and w.operation=(p_args->>'operation')::uuid
      and not w.native and w.kind='continuation' and w.fields='["stop"]'::jsonb;
  if target is null then return false; end if;
  perform 1 from public.tracking_accounts where owner_id=p_owner for update;
  select workspace_source_id into workspace from public.time_entries
    where owner_id=p_owner and legacy_id=target and deleted_at is null and stop_time is null
      and start_time<=boundary;
  -- A delayed switch must not touch the partner's new current entry.
  if not found then return true; end if;
  if exists(select 1 from public.time_entries where owner_id=p_owner and deleted_at is null
      and stop_time is null and legacy_id<>target) then return false; end if;
  result:=public.tracking_timer_action(p_owner,workspace,'start',boundary,
    '{"description":"","project_id":null,"tag_ids":[]}', 'pair:continue:'||(p_args->>'operation'));
  if (result#>>'{stoppedEntry,id}')::bigint is distinct from target
    or (result#>>'{stoppedEntry,stop}')::timestamptz is distinct from boundary
    or (result#>>'{createdEntry,start}')::timestamptz is distinct from boundary
    or result#>>'{createdEntry,stop}' is not null then raise exception 'Shared switch not confirmed'; end if;
  return true;
end $$;
revoke all on function public.tracking_pair_continue(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.tracking_pair_continue(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
