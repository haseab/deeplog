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

/** Preserve changes outside the user's edit. Start, stop and duration are a
 * single unit: never manufacture a time range from two incompatible edits. */
export function mergeEntryIntent(base: EntryVersion|null, desired: EntryVersion, saved?: EntryVersion|null) {
  if(!base || !saved || base.id<=0 || desired.id!==base.id || saved.id!==base.id)return desired;
  const unchangedTime=Date.parse(base.start)===Date.parse(desired.start) &&
    (base.stop?Date.parse(base.stop):null)===(desired.stop?Date.parse(desired.stop):null) &&
    (base.stop?base.duration===desired.duration:desired.duration<0);
  const sameTags=JSON.stringify([...base.tag_ids].sort())===JSON.stringify([...desired.tag_ids].sort());
  return {
    ...desired,
    ...(unchangedTime?{start:saved.start,stop:saved.stop,duration:saved.duration}:{}),
    description:base.description===desired.description?saved.description:desired.description,
    project_id:base.project_id===desired.project_id?saved.project_id:desired.project_id,
    tag_ids:sameTags?saved.tag_ids:desired.tag_ids,
  };
}

/** An unchanged snapshot is not evidence of intent. For a real patch every
 * field it changed must be present in storage, even if other fields advanced. */
export function savedIntent(base:EntryVersion|null, desired:EntryVersion|null, saved:EntryVersion) {
  if(matchesSavedVersion(desired,saved))return true;
  if(!desired || !base || matchesSavedVersion(desired,base))return false;
  return matchesSavedVersion(mergeEntryIntent(base,desired,saved),saved);
}
