import { validVersion, type EntryVersion } from "./model";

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
