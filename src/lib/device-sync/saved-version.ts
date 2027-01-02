import { validVersion, type EntryVersion, type ProtectedVersion } from "./model";

/** Compare saved content, allowing equivalent timestamp and running-clock encodings. */
export function matchesSavedVersion(local: EntryVersion | null, saved: EntryVersion) {
  if (!validVersion(local) || !validVersion(saved)) return false;
  return local.id === saved.id && local.id > 0 &&
    local.description === saved.description && local.project_id === saved.project_id &&
    Date.parse(local.start) === Date.parse(saved.start) &&
    (local.stop ? Date.parse(local.stop) : null) === (saved.stop ? Date.parse(saved.stop) : null) &&
    (local.stop ? local.duration === saved.duration : local.duration < 0 && saved.duration < 0) &&
    JSON.stringify([...local.tag_ids].sort((a,b)=>a-b)) === JSON.stringify([...saved.tag_ids].sort((a,b)=>a-b));
}

/** Preserve changes outside the user's edit. Start, stop and duration are a
 * single unit: never manufacture a time range from two incompatible edits. */
export function mergeEntryIntent(base: EntryVersion|null, desired: EntryVersion, saved?: EntryVersion|null) {
  if(!base || !saved || base.id<=0 || desired.id!==base.id || saved.id!==base.id)return desired;
  return applyFields(saved,desired,changedFields(base,desired));
}

/** An unchanged snapshot is not evidence of intent. For a real patch every
 * field it changed must be present in storage, even if other fields advanced. */
export function savedIntent(base:EntryVersion|null, desired:EntryVersion|null, saved:EntryVersion) {
  if(matchesSavedVersion(desired,saved))return true;
  if(!desired || !base || matchesSavedVersion(desired,base))return false;
  return matchesSavedVersion(mergeEntryIntent(base,desired,saved),saved);
}

/** A time interval is one edit. Running durations are provider-specific. */
export const editFields = ["description","project_id","tag_ids","time"] as const;
export type EditField = typeof editFields[number];
export function changedFields(base:EntryVersion, value:EntryVersion):EditField[] {
  return editFields.filter(field=>{
    if(field==="time")return Date.parse(base.start)!==Date.parse(value.start) ||
      (base.stop?Date.parse(base.stop):null)!==(value.stop?Date.parse(value.stop):null) ||
      (base.stop ? base.duration!==value.duration : value.duration>=0);
    if(field==="tag_ids")return JSON.stringify([...base.tag_ids].sort())!==JSON.stringify([...value.tag_ids].sort());
    return base[field]!==value[field];
  });
}

export function applyFields(saved:EntryVersion, desired:EntryVersion, fields:EditField[]) {
  const result={...saved};
  for(const field of fields){
    if(field==="time")Object.assign(result,{start:desired.start,stop:desired.stop,duration:desired.duration});
    else Object.assign(result,{[field]:desired[field]});
  }
  return result;
}

/** Older create requests omitted duration even when a second start had
 * already supplied a stop. Repair only the temporary running sentinel.
 * A real duration edit, invalid range or live clock must remain unchanged. */
export function stoppedCreation(value: EntryVersion): EntryVersion {
  if (value.id >= 0 || !value.stop || value.duration !== -1) return value;
  const elapsed = Date.parse(value.stop) - Date.parse(value.start);
  return Number.isFinite(elapsed) && elapsed >= 0
    ? { ...value, duration: Math.floor(elapsed / 1000) }
    : value;
}

/** Only use with an immutable receipt for this request, never a live list row. */
export function matchesCreationReceipt(desired:EntryVersion, receipt:EntryVersion, bounded:boolean) {
  if(!validVersion(receipt)||receipt.id<=0)return false;
  const expected={...stoppedCreation(desired),id:receipt.id};
  if(bounded && desired.stop===null && desired.duration<0 && receipt.stop &&
    Date.parse(receipt.stop)>=Date.parse(receipt.start) && receipt.duration>=0){
    expected.stop=receipt.stop;
    expected.duration=receipt.duration;
  }
  return matchesSavedVersion(expected,receipt);
}

/** A single unsent start following the exact running entry seen by its author. */
export function followsRunningTimer(row: ProtectedVersion, current?: EntryVersion | null) {
  return !!current && current.stop === null && row.entryId < 0 && !row.base &&
    !row.dispatched && !row.creationUncertain && row.value?.stop === null &&
    Date.parse(row.value.start) >= Date.parse(current.start) &&
    matchesSavedVersion(row.runningBase ?? null, current);
}

/** Toggl encodes a running clock as the negative start timestamp. The UI
 * also uses -1. Only the representation changed, never the user's fields. */
export function isRunningClockPreview(row: ProtectedVersion) {
  const { base, value } = row;
  return !!base && !!value && base.id === row.entryId && !row.creationUncertain &&
    !row.action && !row.protectionInvalid && base.stop === null && value.stop === null &&
    base.duration < -1 && value.duration === -1 && matchesSavedVersion(base, value);
}

/** Old recovery overlays captured a running clock as -1 or painted a
 * millisecond stop over Toggl's already stopped, second-precision entry.
 * Require an authoritative read of that same entry before releasing either. */
export function redundantTogglPreview(row: ProtectedVersion, saved: EntryVersion) {
  const { base, value } = row;
  if (!base || !value || row.entryId !== saved.id || base.id !== saved.id ||
      value.id !== saved.id || row.action || row.creationUncertain || row.protectionInvalid ||
      !saved.stop || saved.duration < 0) return false;
  if (isRunningClockPreview(row))
    return matchesSavedVersion({ ...value, stop: saved.stop, duration: saved.duration }, saved);
  return !!base.stop && !!value.stop && matchesSavedVersion(base, saved) &&
    Date.parse(saved.stop) % 1000 === 0 &&
    Math.floor(Date.parse(value.stop) / 1000) === Date.parse(saved.stop) / 1000 &&
    matchesSavedVersion({ ...value, stop: saved.stop }, saved);
}

/** One pending start and a distinct live entry form a sequence. Never infer
 * a switch from two versions of the same entry or override a recorded stop. */
export function timerHandoff(row: ProtectedVersion, snapshot?: { current: EntryVersion | null; saved: EntryVersion[] } | null) {
  const current = snapshot?.current;
  // Only called for a single protection. A temporary ID can already have
  // a permanent identity from a receipt or an acknowledged creation.
  const saved = snapshot?.saved[0];
  const pending = row.value;
  if (!pending || pending.stop !== null || !current || current.stop !== null ||
      current.id === row.entryId || row.base?.id === current.id || saved?.id === current.id ||
      row.protectionInvalid || row.base?.stop || (row.creationUncertain && !row.dispatched)) return null;
  const start = Date.parse(pending.start), liveStart = Date.parse(current.start);
  const seconds = Math.floor(Math.abs(start - liveStart) / 1000);
  if (!Number.isFinite(seconds) || seconds < 1 || Math.max(start, liveStart) > Date.now()) return null;
  if (saved && (Date.parse(saved.start) !== start || (row.entryId > 0 && saved.id !== row.entryId))) return null;
  if (!saved && (row.entryId > 0 || (row.base && row.base.id > 0))) return null;
  const desired = saved && row.base?.id === saved.id
    ? mergeEntryIntent(row.base, { ...pending, id: saved.id }, saved)
    : pending;
  if (saved?.stop) {
    if (start >= liveStart) return null;
    return { pending: { ...desired, id: pending.id, stop: saved.stop, duration: saved.duration }, current };
  }
  const draft = { ...desired, id: pending.id };
  return start < liveStart
    ? { pending: { ...draft, stop: current.start, duration: seconds }, current }
    : { pending: draft, current: { ...current, stop: pending.start, duration: seconds } };
}
