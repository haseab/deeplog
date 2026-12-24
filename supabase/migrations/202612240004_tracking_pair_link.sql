-- Resolve a link from the caller's own ID. Never change either time entry.
create function public.tracking_pair_link(p_owner uuid,p_actor text,p_pair text,p_source bigint,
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
    delete from tracking_private.paired_entries where pair=connection.id
      and guest_id is not null and native_id is not null
      and (case when native then native_id else guest_id end)=p_source;
    return true;
  end if;
  return exists(select 1 from tracking_private.paired_entries where pair=connection.id
    and (case when native then native_id else guest_id end)=p_source
    and (case when native then guest_id else native_id end)=p_target);
end $$;
revoke all on function public.tracking_pair_link(uuid,text,text,bigint,boolean,bigint) from public,anon,authenticated;
grant execute on function public.tracking_pair_link(uuid,text,text,bigint,boolean,bigint) to service_role;
notify pgrst,'reload schema';
