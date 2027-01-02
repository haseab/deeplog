-- Resolve both identities from the live link. Never accept a counterpart ID.
-- A reconnected copy can contain details edited while private.
create function public.tracking_pair_compare(p_owner uuid,p_actor text,p_pair text,p_source bigint)
returns jsonb language sql security definer set search_path='' as $$
  select jsonb_build_object(
    'guest',l.guest_id,'user',c.guest_user,'workspace',c.guest_workspace,
    'versions',l.versions,
    'entry',jsonb_build_object('description',coalesce(e.description,''),'start',e.start_time,'stop',e.stop_time))
  from tracking_private.pairs c
  join tracking_private.paired_entries l on l.pair=c.id
  join public.time_entries e on e.owner_id=c.owner_id and e.legacy_id=l.native_id
  where c.owner_id=p_owner and c.id::text=p_pair and c.invite is null
    and c.expires>clock_timestamp() and not c.needs_auth and e.deleted_at is null
    and l.guest_id is not null and not (l.versions ? 'link')
    and ((p_actor='owner' and l.native_id=p_source)
      or (p_actor=c.guest_hash and l.guest_id=p_source))
$$;
revoke all on function public.tracking_pair_compare(uuid,text,text,bigint) from public,anon,authenticated;
grant execute on function public.tracking_pair_compare(uuid,text,text,bigint) to service_role;
notify pgrst,'reload schema';
