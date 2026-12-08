import { acknowledgeEntries, syncDevice } from "./local";
import { entryVersion, validVersion, type EntryVersion } from "./model";

const prefix = "deeplog.confirmed-entry-writes.v1:";
const observed = new Map<string, number>();
function revision(namespace: string) {
  try { const value=JSON.parse(localStorage.getItem(prefix+namespace)??"null"); return Number.isSafeInteger(value?.revision) ? value.revision as number : 0; }
  catch { return 0; }
}
export function selectDeviceAcknowledgements(namespace: string) { observed.set(namespace, revision(namespace)); }
/** Shared only inside this device's account storage; never a network baseline. */
export function deviceAcknowledgements(namespace: string): EntryVersion[] {
  try {
    const value = JSON.parse(localStorage.getItem(prefix + namespace) ?? "null");
    if (value?.device !== syncDevice() || !Array.isArray(value.entries) || value.entries.length > 256 || !value.entries.every(validVersion)) return [];
    return value.entries;
  } catch { return []; }
}
export function observeDeviceAcknowledgements(namespace: string) {
  const current=revision(namespace);
  if (observed.get(namespace) === current) return [];
  observed.set(namespace,current);
  const rows = deviceAcknowledgements(namespace);
  if (rows.length) acknowledgeEntries(rows);
  return rows;
}
export function publishDeviceAcknowledgements(namespace: string, rows: EntryVersion[], deletedIds: number[] = []) {
  if (typeof localStorage === "undefined" || !rows.length && !deletedIds.length) return;
  try {
    const all = new Map(deviceAcknowledgements(namespace).map(row => [row.id, row]));
    for (const id of deletedIds) all.delete(id);
    for (const row of rows) if (validVersion(row)) { all.delete(row.id); all.set(row.id, entryVersion(row)); }
    const next=revision(namespace)+1;
    localStorage.setItem(prefix + namespace, JSON.stringify({ device: syncDevice(), revision: next, entries: [...all.values()].slice(-256) }));
    observed.set(namespace,next);
  } catch { /* A committed write must not fail because an acknowledgement cache is full. */ }
}
