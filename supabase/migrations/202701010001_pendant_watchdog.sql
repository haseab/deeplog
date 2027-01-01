-- One opted-in collector per archive owner. No audio, transcripts or authentication
-- credentials in the history. Registration and dispatch are separate capabilities.
create schema if not exists pendant_watch;
revoke all on schema pendant_watch from public, anon, authenticated;
create table pendant_watch.devices (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  dispatcher_hash bytea unique,
  received_at timestamptz, phone jsonb, push_token text,
  importing_since timestamptz, uploading_since timestamptz,
  checked_at timestamptz, health jsonb, dispatch_at timestamptz, dispatch_ready boolean default false,
  incident text, attempts integer not null default 0, notified boolean not null default false,
  due timestamptz, claim uuid, result text
);
create table pendant_watch.samples (
  owner_id uuid references pendant_watch.devices on delete cascade,
  checked_at timestamptz, health jsonb not null, primary key(owner_id,checked_at)
);
revoke all on all tables in schema pendant_watch from public,anon,authenticated;

create function public.pendant_heartbeat(report jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  d pendant_watch.devices;
  t timestamptz := now();
  waiting boolean;
  active boolean;
  payload jsonb;
begin
  select * into d from pendant_watch.devices where owner_id=auth.uid() for update;
  if not found then raise exception 'collector not enrolled'; end if;
  if jsonb_typeof(report) is distinct from 'object' or octet_length(report::text)>3000
    or (report->>'token' is not null and report->>'token' !~ '^[0-9a-f]{64,200}$') then
    raise exception 'invalid heartbeat';
  end if;
  -- Reconstruct from typed fields, dropping unknown keys and refusing arbitrary text.
  payload := jsonb_strip_nulls(jsonb_build_object(
    'enabled',(report->>'enabled')::boolean,'connected',(report->>'connected')::boolean,
    'recording',(report->>'recording')::int,'battery',(report->>'battery')::int,
    'charging',(report->>'charging')::boolean,'used',(report->>'used')::bigint,
    'total',(report->>'total')::bigint,'missing',(report->>'missing')::bigint,
    'pending',(report->>'pending')::int,'contact',(report->>'contact')::bigint,
    'audio',(report->>'audio')::bigint,'imported',(report->>'imported')::bigint,
    'upload',(report->>'upload')::bigint,'mask',(report->>'mask')::int,
    'local',(report->>'local')::int,'sandbox',(report->>'sandbox')::boolean));
  if not (payload ?& array['enabled','connected','mask','local','sandbox'])
    or coalesce((payload->>'battery')::int,0) not between 0 and 100
    or coalesce((payload->>'missing')::bigint,0)<0
    or coalesce((payload->>'pending')::int,0)<0 then raise exception 'invalid counters'; end if;
  active := (payload->>'enabled')::boolean;
  waiting := active and (payload->>'missing')::bigint>0;
  update pendant_watch.devices set received_at=t, phone=payload,
    push_token=coalesce(report->>'token',push_token),
    importing_since=case when waiting and (payload->>'recording')::int in (1,2) then
      case when d.phone->>'audio' is distinct from payload->>'audio'
        then t else coalesce(d.importing_since,t) end end,
    uploading_since=case when active and (payload->>'pending')::int>0 then
      case when d.phone->>'upload' is distinct from payload->>'upload'
        then t else coalesce(d.uploading_since,t) end end
    where owner_id=d.owner_id;
  return jsonb_build_object('retry',case
    when active and waiting and d.checked_at>t-interval '12 minutes'
      and (d.health->>'uploadStalled')::boolean and (payload->>'pending')::int>0
      and payload->>'upload' is not distinct from d.phone->>'upload' then 'upload'
    when active and waiting and d.checked_at>t-interval '12 minutes'
      and (d.health->>'importStalled')::boolean and (payload->>'recording')::int=1
      and payload->>'audio' is not distinct from d.phone->>'audio' then 'import' else null end);
end $$;
revoke all on function public.pendant_heartbeat(jsonb) from public,anon;
grant execute on function public.pendant_heartbeat(jsonb) to authenticated;

create function pendant_watch.evaluate() returns void
language plpgsql security definer set search_path='' as $$
declare
  d pendant_watch.devices; t timestamptz:=now(); p jsonb; h jsonb;
  last_upload timestamptz; last_processed timestamptz; latest_recording timestamptz;
  oldest_waiting timestamptz; queue_count bigint; worker timestamptz;
  stale boolean; active boolean; missing boolean; blocked boolean;
  slow_import boolean; slow_upload boolean; full_storage boolean; reason text;
begin
  if not pg_try_advisory_xact_lock(hashtext('pendant_watch.evaluate')) then return; end if;
  for d in select * from pendant_watch.devices for update loop
    p:=d.phone;
    active:=coalesce((p->>'enabled')::boolean,false);
    stale:=active and d.received_at<=t-interval '1 hour';
    missing:=coalesce((p->>'missing')::bigint>0,false);
    select max(uploaded_at),max(transcribed_at),max(recorded_end),
      min(uploaded_at) filter(where transcribed_at is null),
      count(*) filter(where transcribed_at is null and uploaded_at is not null)
      into last_upload,last_processed,latest_recording,oldest_waiting,queue_count
      from public.audio_chunks where owner_id=d.owner_id;
    select max(seen_at) into worker from public.collection_workers
      where owner_id=d.owner_id and state in ('processing','idle');
    blocked:=coalesce(oldest_waiting<=t-interval '2 hours'
      and (last_processed is null or last_processed<=t-interval '2 hours'),false);
    -- Never take over a live lease, skip a failed recording or bypass retry backoff.
    if blocked then
      update public.continuous_transcription_control set lease_id=null,lease_expires_at=null
        where owner_id=d.owner_id and lease_id is not null and lease_expires_at<=t;
    end if;
    slow_import:=coalesce(active and missing and (p->>'recording')::int=1
      and d.importing_since<=t-interval '30 minutes',false);
    slow_upload:=coalesce(active and missing and d.uploading_since<=t-interval '1 hour'
      and (last_upload is null or last_upload<=t-interval '1 hour'),false);
    full_storage:=coalesce(active and (p->>'total')::bigint>0
      and (p->>'used')::numeric >= (p->>'total')::numeric*0.98,false);
    -- Bits 1,2,4 correspond to import, upload and storage. Other signals are diagnostic.
    reason:=case when full_storage then 'storage'
      when slow_upload then 'upload' when slow_import then 'import'
      when stale then 'heartbeat' when blocked then 'transcription' end;
    h:=jsonb_build_object('phone',p,'heartbeat',d.received_at,'stale',stale,
      'latestRecording',latest_recording,'uploaded',last_upload,'processed',last_processed,
      'worker',worker,'pending',queue_count,'importStalled',slow_import,
      'uploadStalled',slow_upload,'storageCritical',full_storage,'transcriptionStalled',blocked);
    insert into pendant_watch.samples values(d.owner_id,t,h) on conflict do nothing;
    update pendant_watch.devices set checked_at=t,health=h,incident=reason,
      attempts=case when reason is distinct from d.incident then 0 else attempts end,
      notified=case when reason is distinct from d.incident then false else notified end,
      due=case when reason is distinct from d.incident then t else due end,
      claim=case when reason is distinct from d.incident then null else claim end,
      result=case when reason is distinct from d.incident then null else result end
      where owner_id=d.owner_id;
  end loop;
  delete from pendant_watch.samples where checked_at<t-interval '14 days';
end $$;
revoke all on function pendant_watch.evaluate() from public,anon,authenticated;

-- Only a provisioned dispatcher can claim a push. Claims expire after five minutes.
create function pendant_watch.take(target uuid,channel text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d pendant_watch.devices; bit_value int; visible boolean; ticket uuid; t timestamptz:=now();
begin
  select * into d from pendant_watch.devices where owner_id=target for update;
  if not found or d.incident is null or d.notified or d.checked_at<t-interval '12 minutes'
    or d.due>t or not coalesce((d.phone->>'enabled')::boolean,false)
    or d.received_at>d.checked_at and d.incident='heartbeat' then return null; end if;
  if (channel='apns') <> (d.push_token is not null and coalesce(d.dispatch_ready and d.dispatch_at>t-interval '12 minutes',false)) then return null; end if;
  bit_value:=case d.incident when 'import' then 1 when 'upload' then 2 when 'storage' then 4 else 0 end;
  visible:=d.incident='storage' or d.attempts>=3 or channel='bb';
  if visible and (bit_value=0 or ((d.phone->>'mask')::int & bit_value)=0
    or ((d.phone->>'local')::int & bit_value)<>0
    or (channel='bb' and d.incident<>'storage' and t-d.due<interval '15 minutes' and d.claim is null))
    then return null; end if;
  if d.incident='storage' and not coalesce((d.phone->>'total')::bigint>0 and
    (d.phone->>'used')::numeric>=(d.phone->>'total')::numeric*0.98,false) then return null; end if;
  if d.incident='import' and (d.importing_since is null or d.importing_since>t-interval '30 minutes') then return null; end if;
  if d.incident='upload' and (d.uploading_since is null or d.uploading_since>t-interval '1 hour') then return null; end if;
  if d.incident in ('upload','import') and coalesce((d.phone->>'missing')::bigint,0)=0 then return null; end if;
  if d.incident='upload' and coalesce((d.phone->>'pending')::int,0)=0 then return null; end if;
  if d.incident='transcription' then return null; end if;
  ticket:=gen_random_uuid();
  update pendant_watch.devices set claim=ticket,due=t+interval '5 minutes',
    attempts=attempts+1,result=case when visible then 'alert' else 'wake' end
    where owner_id=target;
  return jsonb_build_object('ticket',ticket,'reason',d.incident,'visible',visible,
    'token',case when channel='apns' then d.push_token end,'sandbox',d.phone->'sandbox');
end $$;

create function pendant_watch.finish(target uuid,ticket uuid,outcome text) returns void
language sql security definer set search_path='' as $$
  update pendant_watch.devices set notified=(result='alert' and outcome='accepted'),
    push_token=case when outcome='unregistered' then null else push_token end,
    result=case when outcome='accepted' then result||'_accepted' else 'delivery_failed' end,
    claim=null
    where owner_id=target and claim=ticket and outcome in ('accepted','unregistered','failed');
$$;

create function public.pendant_dispatch(secret text,ready boolean,ticket uuid default null,outcome text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  update pendant_watch.devices set dispatch_at=now(),dispatch_ready=coalesce(ready,false)
    where dispatcher_hash=extensions.digest(secret,'sha256') returning owner_id into target;
  if target is null then raise exception 'dispatcher unavailable'; end if;
  if ticket is not null then perform pendant_watch.finish(target,ticket,outcome); return null; end if;
  if exists(select 1 from pendant_watch.devices where owner_id=target and
    (checked_at is null or checked_at<now()-interval '6 minutes')) then
    perform pendant_watch.evaluate();
  end if;
  if ready then return pendant_watch.take(target,'apns'); end if;
  return null;
end $$;
revoke all on all functions in schema pendant_watch from public,anon,authenticated;
revoke all on function public.pendant_dispatch(text,boolean,uuid,text) from public,authenticated;
grant execute on function public.pendant_dispatch(text,boolean,uuid,text) to anon;
select cron.schedule('pendant-health-check','*/5 * * * *','select pendant_watch.evaluate()');
notify pgrst,'reload schema';
