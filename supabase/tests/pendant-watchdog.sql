-- Execute inside a rollback-only transaction with an enrolled test owner.
do $$
declare
  id uuid := auth.uid();
  summary jsonb;
  ticket jsonb;
  p jsonb := '{"enabled":true,"connected":true,"mask":7,"local":0,"sandbox":true,"missing":42,"pending":3,"total":100,"used":50,"recording":1}';
begin
  assert not has_function_privilege('anon','public.pendant_heartbeat(jsonb)','execute');
  assert not has_function_privilege('authenticated','pendant_watch.evaluate()','execute');
  assert not has_table_privilege('authenticated','pendant_watch.devices','select');
  perform public.pendant_heartbeat(p || '{"discarded":"ignored"}');
  update pendant_watch.devices set importing_since=now()-interval '31 minutes', uploading_since=now()-interval '2 hours' where owner_id=id;
  perform pendant_watch.evaluate();
  select health into strict summary from pendant_watch.devices where owner_id=id;
  assert summary->>'importStalled'='true' and not (summary->'phone' ? 'discarded');
  assert public.pendant_heartbeat(p)->>'retry' in ('import','upload');
  perform public.pendant_heartbeat(p || '{"used":98}');
  perform pendant_watch.evaluate();
  assert public.pendant_heartbeat(p)->>'retry' in ('import','upload');
  update pendant_watch.devices set dispatcher_hash=extensions.digest('test','sha256'),
    checked_at=now()-interval '15 minutes',push_token=repeat('a',64) where owner_id=id;
  assert public.pendant_dispatch('test',false) is null;
  assert (select checked_at=now() from pendant_watch.devices where owner_id=id);
  perform public.pendant_heartbeat(p || '{"missing":0}');
  perform pendant_watch.evaluate();
  select health into summary from pendant_watch.devices where owner_id=id;
  assert summary->>'uploadStalled'='false' and summary->>'importStalled'='false';
  perform public.pendant_heartbeat(p || '{"used":98,"local":4}');
  perform pendant_watch.evaluate();
  assert pendant_watch.take(id,'bb') is null;
  perform public.pendant_heartbeat(p || '{"used":98}');
  perform pendant_watch.evaluate();
  ticket:=pendant_watch.take(id,'bb');
  assert ticket->>'reason'='storage' and ticket->>'visible'='true';
  assert pendant_watch.take(id,'bb') is null;
  perform pendant_watch.finish(id,(ticket->>'ticket')::uuid,'accepted');
  assert (select notified from pendant_watch.devices where owner_id=id);
  perform public.pendant_heartbeat(p || '{"enabled":false}');
  update pendant_watch.devices set received_at=now()-interval '3 hours' where owner_id=id;
  perform pendant_watch.evaluate();
  assert (select health->>'stale'='false' and not notified from pendant_watch.devices where owner_id=id);
end $$;
