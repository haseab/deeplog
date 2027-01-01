const age = (date, now) => date ? Math.max(0, Math.floor((now - Date.parse(date)) / 60000)) : null;
export function card(row, now = Date.now()) {
  const h = row.health, p = h.phone, checked = age(row.checked_at, now);
  const old = checked == null || checked >= 12;
  const workerMissing = h.pending > 0 && (!h.worker || age(h.worker, now) >= 5);
  const phone = !p ? "Awaiting phone setup" : !p.enabled ? "Collection paused" :
    h.stale ? "Phone heartbeat overdue" : !p.connected ? "Pendant disconnected" :
    ["Recording stopped", "Recording", "Listening"][p.recording] ?? "Connected";
  const trouble = old ? "Watchdog check overdue" : h.storageCritical ? "Storage critical" :
    h.stale ? "Phone heartbeat overdue" : h.importStalled ? "Import stalled" :
    h.uploadStalled ? "Upload stalled" : h.transcriptionStalled ? "Transcription stalled" :
    workerMissing ? "Processor offline" : row.result === "delivery_failed" ? "Alert delivery failed" : null;
  const minute = t => t ? age(t,now) + "m ago" : "unknown";
  const stages = [];
  const add = (label, ok) => stages.push({label,state:ok && !old ? "complete" : "pending"});
  add(phone + (h.heartbeat ? " · " + minute(h.heartbeat) : ""), p?.connected && !h.stale);
  if (p && p.enabled && !h.stale) {
    if (p.battery != null) add("Battery " + p.battery + "%" + (p.charging ? " · charging" : ""), true);
    if (p.missing != null) add("Import · " + p.missing.toLocaleString("en-US") + " pages waiting", p.missing === 0);
  }
  add("Last upload · " + minute(h.uploaded), h.uploaded && !h.uploadStalled);
  add("Transcription · " + h.pending + " queued · last saved " + minute(h.processed),
    !h.transcriptionStalled && !workerMissing && !!h.processed);
  if (row.attempts) add("Delivery attempts · " + row.attempts, row.notified);
  const metrics = p?.total > 0 && p.used != null && !h.stale ?
    [{label:"Storage used",done:p.used,total:p.total,unit:"pages",detail:"Last phone reading"}] : [];
  const points = row.history.map(([at,value]) => ({at, value})).filter(point=>point.at<=now && point.at>=now-86400000);
  return {
    status:trouble || !p ? "needs-attention" : "running",
    phase:trouble ?? (!p ? "Waiting for first heartbeat" : "Checking every five minutes"),
    stages, metrics,
    chart:points.length>=2 ? {label:"Transcription backlog",unit:"recordings",from:now-86400000,to:now,points} : undefined,
    detail:"Last database check " + minute(row.checked_at) + " · Cloudflare " + minute(row.dispatch_at)
      + " · " + (row.direct ? "Apple push registered" : "BB fallback")
  };
}
export const messages = {
  storage:"Pendant storage reached 98%. Check sync before recording stops.",
  import:"New recordings have stopped reaching the phone. Check the Pendant connection.",
  upload:"Uploads have stalled and more recordings are waiting on the Pendant. Check sign-in and connectivity."
};
