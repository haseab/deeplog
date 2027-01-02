import { comparableFields, differences, type Comparison } from "./shared-comparison";
import { browserTrackingBackend } from "./tracking-backend";
import { undoWindow } from "./undo-window";
import { entryMutations } from "./entry-mutations";
import { markToastSaving, toast } from "./toast";

export type SharedReview = {
  operation: string; source: number; kind: string; fields: string[]; started: string;
  snapshot?: { start?: string; stop?: string | null; absorbed?: { start?:string; stop?:string|null } }; local?: boolean;
};
type Versions = Record<string, string>;
export type Pair = {
  reauthenticate?: boolean;
  detached?: number[];
  versions?: Record<number, Versions>;
  reviews?: SharedReview[];
  partner?: string;
  pair: string;
  expires: string;
  until: string;
  connected: boolean;
  entries: number[];
  pendingSync?: number[];
};
type Expected = { tag_ids?: number[]; project_id?: number | null; description: string; start: string; stop: string | null };
export class PairError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function pairRequest<T>(action: string, args: object = {}, guest?: string): Promise<T> {
  const token = guest ?? localStorage.getItem("toggl_session_token");
  const backend = guest !== undefined ? "toggl" : browserTrackingBackend();
  const response = await fetch("/api/tracking/together", {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
    headers: {
      "Content-Type": "application/json",
      "x-deeplog-backend": backend,
      ...(token && backend === "toggl" ? { "x-toggl-session-token": token } : {}),
    },
    body: JSON.stringify({ action, ...args }),
  });
  const result = await response.json();
  const handle = response.headers.get("x-deeplog-guest");
  if (response.ok && handle && backend === "toggl") {
    if (localStorage.getItem("deeplog.saved-toggl-session") === token)
      localStorage.removeItem("deeplog.saved-toggl-session");
    localStorage.setItem("toggl_session_token", handle);
  }
  if (!response.ok) throw new PairError(result?.error || "Shared tracking is unavailable.", response.status);
  return result;
}

let current: Pair | null = null;
let generation = 0;
const listeners = new Set<() => void>();
export function subscribePair(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const readPair = () => current;
// Only project unconfirmed links into the UI. Mirrors and status writes
// must keep using the confirmed pair, including during a background poll.
let visible: Pair | null = null;
export const readVisiblePair = () => visible;
const pendingLinks = new Map<number, { pair: string; link: boolean; sync?: boolean; cancel: () => void }>();
function publishPair() {
  visible = current;
  for (const [source, change] of pendingLinks) {
    if (!visible?.connected || change.pair !== visible.pair) continue;
    if (change.sync) {
      visible = {...visible, pendingSync:[...visible.pendingSync ?? [], source]};
      continue;
    }
    const entries = new Set(visible.entries);
    const detached = new Set(visible.detached);
    if (change.link) { entries.add(source); detached.delete(source); }
    else { entries.delete(source); detached.add(source); }
    visible = { ...visible, entries: [...entries], detached: [...detached] };
  }
  listeners.forEach((notify) => notify());
}
export function setPair(value: Pair | null) {
  generation++;
  if (current?.pair !== value?.pair || value?.reauthenticate) comparisons.clear();
  else if (value && comparisons.size) {
    const live = new Set(sharedReviews(value).filter(item => canCompare(value,item)).map(item => item.operation));
    for (const op of comparisons.keys()) if (!live.has(op)) comparisons.delete(op);
  }
  current = value;
  for (const change of pendingLinks.values()) {
    if (!value?.connected || change.pair !== value.pair) change.cancel();
  }
  publishPair();
}
export async function refreshPair() {
  const revision = ++generation;
  const state = await pairRequest<Pair | null>("status");
  if (revision === generation && JSON.stringify(current) !== JSON.stringify(state)) setPair(state);
}

// A browser may close between the personal acknowledgement and the shared
// request. Persist only the intent, never the description or a credential.
const reviewPrefix = (pair: string) => "deeplog.review." + browserTrackingBackend() + "." + pair + ".";
const reviewing = new Set<string>();
export function markReviewed(pair: Pair, item: SharedReview) {
  const key = reviewPrefix(pair.pair) + item.operation;
  if (current?.pair !== pair.pair || reviewing.has(key)) return;
  reviewing.add(key);
  setPair({...current});
  const restore = () => {
    reviewing.delete(key);
    if (current?.pair === pair.pair) setPair({...current});
  };
  undoWindow("Marked reviewed", {
    undo: restore,
    commit: async () => {
      if (current?.pair !== pair.pair) throw Error("Connection changed");
      await acknowledgeReview(pair, item);
      reviewing.delete(key);
    },
    failure: "Could not mark the change reviewed. Check sharing again.",
  });
}
export function sharedReviews(pair: Pair) {
  const reviews = new Map((pair.reviews ?? []).map(item => [item.operation, item]));
  const prefix = reviewPrefix(pair.pair);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix)) continue;
    try {
      const item: SharedReview = JSON.parse(localStorage.getItem(key)!);
      if (!reviews.has(item.operation)) reviews.set(item.operation, item);
    } catch { /* Ignore invalid browser data. */ }
  }
  return [...reviews.values()].filter(item => !reviewing.has(prefix + item.operation));
}
export function trackSharedWrite(pair: Pair, source: number, kind: string, fields: string[], operation = crypto.randomUUID() as string,
  snapshot?: SharedReview["snapshot"]) {
  const key = reviewPrefix(pair.pair) + operation;
  localStorage.setItem(key, JSON.stringify({ operation, source, kind, fields, started: new Date().toISOString(), local:true, snapshot }));
  return () => localStorage.removeItem(key);
}
export async function acknowledgeReview(pair: Pair, item: SharedReview) {
  if (!item.local) await pairRequest("reviewed", { pair: pair.pair, source:item.source, operation:item.operation });
  localStorage.removeItem(reviewPrefix(pair.pair) + item.operation);
  if (current?.pair === pair.pair) setPair({...current, reviews:current.reviews?.filter(r => r.operation !== item.operation)});
}

const writes = new Map<string, Promise<unknown>>();
function enqueueSharedWrite<T>(pair: string, source: number, run: () => Promise<T>) {
  const key = pair + ":" + source;
  const work = (writes.get(key) ?? Promise.resolve()).then(run);
  writes.set(key, work);
  void work.finally(() => {
    if (writes.get(key) === work) writes.delete(key);
  });
  return work;
}

// Temporary IDs are UI-only. Never authorize an edit using this preview.
export function previewSharedStart(pair: string, source: number) {
  if (current?.pair !== pair || !current.connected || source >= 0) return;
  const cancel = () => {
    if (pendingLinks.get(source)?.cancel !== cancel) return;
    pendingLinks.delete(source);
    publishPair();
  };
  pendingLinks.set(source, {pair, link:true, cancel});
  publishPair();
  return cancel;
}

export function syncSharedEntry(pair: Pair, source: number) {
  if (pair.entries.includes(source)) stageSharing(pair,source,true);
}

export function toggleEntrySharing(pair: Pair, source: number, expected?: Expected) {
  stageSharing(pair,source,false,expected);
}

function stageSharing(pair: Pair, source: number, sync: boolean, expected?: Expected) {
  if (!pair.connected || visible?.pair !== pair.pair || !visible.connected ||
      !Number.isSafeInteger(source) || source <= 0) return;
  const shared = pair.entries.includes(source);
  if (shared !== visible.entries.includes(source)) return;
  const pending = pendingLinks.get(source);
  if (pending?.sync && !sync) {
    pending.cancel();
    if (pendingLinks.has(source)) return;
  } else if (pending) {
    if (sync) return;
    if (pending.pair === pair.pair && pending.link === shared) pending.cancel();
    return;
  }
  const reconnect = !!pair.detached?.includes(source);
  const label = sync ? "Shared sync" : shared ? "Unlink" : reconnect ? "Reconnect" : "Share";
  const backend = browserTrackingBackend();
  const token = localStorage.getItem("toggl_session_token");
  const unconfirmed = Error("Sharing not confirmed");
  const operation = entryMutations.reserve([source], async () => {
    if (current?.pair !== pair.pair || !current.connected || Date.parse(current.expires) <= Date.now() ||
        backend !== browserTrackingBackend() || token !== localStorage.getItem("toggl_session_token"))
      throw Error("Connection changed");
    if (current.entries.includes(source) !== shared) return;
    if (reconnect !== !!current.detached?.includes(source) ||
        pair.versions?.[source]?.link !== current.versions?.[source]?.link)
      throw Error("Link changed");
    if (sync) {
      await saveForBoth(pair.pair,source,undefined,false,{
        matchProject:true, matchTags:true, versions:pair.versions?.[source] ?? {},
      });
      return;
    }
    const saved = shared ? await unlinkEntry(pair.pair, source)
      : await saveForBoth(pair.pair, source, expected);
    // A failed unlink must also stop dependent private edits.
    if (!saved) throw unconfirmed;
  }, () => {
    clearTimeout(timer);
    if (id !== undefined) markToastSaving(id, "Updating sharing…");
  });
  const finish = () => {
    clearTimeout(timer);
    if (id !== undefined) toast.dismiss(id);
    pendingLinks.delete(source);
    publishPair();
  };
  const cancel = () => { if (operation.cancel()) finish(); };
  const submit = () => { void operation.run().catch(() => {}); };
  pendingLinks.set(source, {pair: pair.pair, link: !shared, sync, cancel});
  const id = toast(label + " pending · Undo available", {
    action: {label: "Undo (⌘Z)", onClick: cancel},
    duration: Infinity,
    submitAction: submit,
  });
  const timer = setTimeout(submit, parseInt(localStorage.getItem("toast_duration") ?? "4000", 10));
  void operation.completion.then(finish, error => {
    finish();
    if (error !== unconfirmed) toast.error("Sharing changed. Check the entry and try again.");
  });
  publishPair();
}

export function unlinkEntry(pair: string, source: number) {
  return enqueueSharedWrite(pair, source, async () => {
    if (current?.pair !== pair || !current.entries.includes(source)) return;
    try {
      await pairRequest("unlink", { pair, source });
      if (current?.pair === pair) {
        setPair({ ...current, detached:[...current.detached ?? [], source], entries: current.entries.filter(id => id !== source) });
        return true;
      }
    } catch {
      toast.error("Unlink not confirmed. Check sharing before editing.");
      await refreshPair().catch(() => {});
    }
  });
}

export function saveForBoth(pair: string, source: number, expected?: Expected, create = true, matching: { continueAt?: string; matchProject?: boolean; matchTags?: boolean; fields?: string[]; versions?: Versions } = {}) {
  return enqueueSharedWrite(pair, source, async () => {
    if (current?.pair !== pair || !current.connected) return;
    if (create === current.entries.includes(source)) return;
    const operation = crypto.randomUUID();
    try {
      if (create && current.detached?.includes(source)) {
        await pairRequest("relink", { pair, source });
        await refreshPair();
        if (current?.pair !== pair || !current.entries.includes(source)) throw Error("Reconnect not confirmed");
        return true;
      }
      if (localStorage.getItem("e2ee_enabled") === "true") {
        toast.error("Sharing is unavailable with encrypted descriptions.");
        return;
      }
      const fields = create ? [] : matching.fields ?? ["description","start","stop","project","tags"];
      const finish = trackSharedWrite(current,source,create ? "share" : matching.continueAt ? "continuation" : "edit",fields,operation);
      // A mobile save may commit time and description separately, after Undo.
      // Only a pre-dispatch mismatch (425) can be checked again.
      for (let i = 0; ; i++) {
        if (current?.pair !== pair || Date.parse(current.expires) <= Date.now())
          throw Error("Connection ended.");
        try {
          await pairRequest("save", { pair, source, create, expected, ...matching, ...(create && { newLink:true, operation }),
            ...(!create && { fields, operation, versions: matching.versions ?? current.versions?.[source] ?? {} }) });
          finish();
          if (!create && current?.pair === pair) {
            const versions = { ...current.versions?.[source], ...Object.fromEntries(fields.map(field => [field,operation])) };
            setPair({...current,versions:{...current.versions,[source]:versions}});
          }
          break;
        } catch (e) {
          if (!(e instanceof PairError) || e.status !== 425 || i >= 6) throw e;
          await new Promise((resolve) => setTimeout(resolve, 1000 + i * 400));
        }
      }
      if (current?.pair === pair && !current.entries.includes(source))
        setPair({ ...current, entries: [...current.entries, source] });
      if (create && !pendingLinks.has(source)) toast.success("Saved for both");
      return true;
    } catch (error) {
      if (current?.pair === pair) {
        setPair({...current});
        await refreshPair().catch(() => {});
        if (!create && current?.pair === pair && !current.entries.includes(source)) return;
      }
      toast.error(
        "Shared save not confirmed. " +
          (error instanceof PairError ? error.message : "Check both timelines."),
      );
    }
  });
}

export async function mirrorSavedEntries(pair: Pair, url: string, response: Response, requestBody?: BodyInit | null,
  before?: import("./device-sync/model").EntryVersion | null, sharingNextWith?: string) {
  const ids = new Set<number>();
  const id = Number(url.match(/\/time-entries\/(\d+)/)?.[1]);
  if (id) ids.add(id);
  const touched = new Set<string>();
  if (url.includes("/description")) touched.add("description");
  if (id && typeof requestBody === "string" && !touched.size) {
    try {
      const body = JSON.parse(requestBody);
      if ("description" in body) touched.add("description");
      if ("start" in body) touched.add("start");
      if ("stop" in body || "duration" in body) touched.add("stop");
      if ("project_id" in body || "project_name" in body) touched.add("project");
      if ("tag_ids" in body) touched.add("tags");
    } catch { /* Never promote an unknown patch to a full sync. */ }
  }
  const data = await response
    .clone()
    .json()
    .catch(() => null);
  // Time editors submit both ends. After reconnecting, the untouched end
  // may intentionally differ on the other timeline.
  const saved = data?.updatedEntry ?? data;
  if (before && before.id === id && saved?.id === id) {
    for (const key of ["start","stop"] as const) {
      if (key in saved && (before[key] === saved[key] ||
          (before[key] && Date.parse(before[key]) === Date.parse(saved[key])))) touched.delete(key);
    }
    if (saved.description === before.description) touched.delete("description");
    if (saved.project_id === before.project_id) touched.delete("project");
    if (Array.isArray(saved.tag_ids) && JSON.stringify(saved.tag_ids) === JSON.stringify(before.tag_ids)) touched.delete("tags");
  }
  // The server has already applied the timing change using the partner's
  // own metadata. Never follow it with an ordinary description mirror.
  if (data?.together && /\/time-entries\/(split|combine)$/.test(url)) {
    if (data.together === "unconfirmed")
      toast.error("Saved on your timeline. Check your partner’s timeline before making more changes.");
    if (data.together !== "unchanged" && current?.pair === pair.pair) {
      if (data.together === "synced") {
        const entries = new Set(current.entries);
        if (data.createdEntry?.id) entries.add(data.createdEntry.id);
        if (data.deletedEntryId) entries.delete(data.deletedEntryId);
        setPair({ ...current, entries: [...entries] });
      }
      await refreshPair();
    }
    return;
  }
  for (const row of [
    data,
    data?.stoppedEntry,
    data?.updatedEntry,
    ...(Array.isArray(data?.timeEntries) ? data.timeEntries : []),
  ])
    if (row?.id) ids.add(row.id);
  // The other account can establish a new link between two status polls.
  if ([...ids].some((id) => !pair.entries.includes(id))) await refreshPair();
  if (current?.pair !== pair.pair) return;
  const linked = current.entries;
  for (const source of ids) {
    if (!linked.includes(source)) continue;
    const fields = source === id ? [...touched] : data?.stoppedEntry?.id === source ? ["stop"] : ["start","stop"];
    if (!fields.length) continue;
    // Save for both already creates the next linked timer. A stop or
    // historical edit alone is not a switch.
    const boundary = data?.stoppedEntry?.stop;
    const continuing = source === data?.stoppedEntry?.id && sharingNextWith !== pair.pair &&
      data?.createdEntry?.id > 0 && data.createdEntry.id !== source &&
      Date.parse(boundary) === Date.parse(data.createdEntry.start);
    await saveForBoth(pair.pair, source, undefined, false, {
      ...(continuing && {continueAt:boundary}),
      fields, versions: pair.versions?.[source] ?? {},
      ...(fields.includes("project") && { matchProject:true }),
      ...(fields.includes("tags") && { matchTags:true }),
    });
  }
}

// Keep comparisons in memory only, outside persisted pair status and entry caches.
const comparisons = new Map<string, Comparison | null>();
export const comparisonFor = (item: SharedReview) => comparisons.get(item.operation);
export function canCompare(pair: Pair, item: SharedReview) {
  return pair.entries.includes(item.source) && !pair.versions?.[item.source]?.link &&
    comparableFields(item).length > 0;
}
export function compareCopies(pair: Pair, item: SharedReview) {
  return pairRequest<Comparison>("compare", { pair: pair.pair, source: item.source });
}

let checking: { pair: string; work: Promise<void> } | undefined;
export function reconcileReviews(pair: Pair) {
  if (checking?.pair === pair.pair) return checking.work;
  const work = checkReviews(pair).finally(() => {
    if (checking?.work === work) checking = undefined;
  });
  checking = { pair: pair.pair, work };
  return work;
}

async function checkReviews(pair: Pair) {
  if (current !== pair || pair.reauthenticate || document.hidden) return;
  const reviews = sharedReviews(pair);
  for (const item of reviews) {
    if (current?.pair !== pair.pair || current.reauthenticate || document.hidden) return;
    if (!canCompare(current,item) || writes.has(pair.pair + ":" + item.source)) continue;
    // A save can still be awaiting a response in another tab.
    if (Date.now() - Date.parse(item.started) < 60000) continue;
    const stillPending = () => current?.pair === pair.pair && !current.reauthenticate &&
      canCompare(current,item) && !writes.has(pair.pair + ":" + item.source) &&
      sharedReviews(current).some(review => review.operation === item.operation);
    try {
      const result = await compareCopies(pair,item);
      if (!stillPending()) continue;
      if (!differences(item,result).length) {
        await acknowledgeReview(pair,item);
        comparisons.delete(item.operation);
        continue;
      }
      comparisons.set(item.operation,result);
    } catch {
      if (!stillPending()) continue;
      comparisons.set(item.operation,null);
    }
    if (current?.pair === pair.pair) setPair({...current});
  }
}
