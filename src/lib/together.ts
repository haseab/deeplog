import { browserTrackingBackend } from "./tracking-backend";
import { toast } from "./toast";

export type Pair = {
  partner?: string;
  pair: string;
  expires: string;
  until: string;
  connected: boolean;
  entries: number[];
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
export function setPair(value: Pair | null) {
  generation++;
  current = value;
  listeners.forEach((notify) => notify());
}
export async function refreshPair() {
  const revision = ++generation;
  const state = await pairRequest<Pair | null>("status");
  if (revision === generation && JSON.stringify(current) !== JSON.stringify(state)) setPair(state);
}

const writes = new Map<string, Promise<void>>();
function enqueueSharedWrite(pair: string, source: number, run: () => Promise<void>) {
  const key = pair + ":" + source;
  const work = (writes.get(key) ?? Promise.resolve()).then(run);
  writes.set(key, work);
  void work.finally(() => {
    if (writes.get(key) === work) writes.delete(key);
  });
  return work;
}

// Capture the action shown to the user. Never reverse it while waiting for a write.
export function toggleEntrySharing(pair: Pair, source: number) {
  if (!pair.connected || current?.pair !== pair.pair || !current.connected ||
      !Number.isSafeInteger(source) || source <= 0) return;
  const shared = pair.entries.includes(source);
  if (shared !== current.entries.includes(source)) return;
  return shared ? unlinkEntry(pair.pair, source) : saveForBoth(pair.pair, source);
}

export function unlinkEntry(pair: string, source: number) {
  return enqueueSharedWrite(pair, source, async () => {
    if (current?.pair !== pair || !current.entries.includes(source)) return;
    try {
      await pairRequest("unlink", { pair, source });
      if (current?.pair === pair) {
        setPair({ ...current, entries: current.entries.filter(id => id !== source) });
        toast.success("Entry unlinked. Both copies kept.");
      }
    } catch {
      toast.error("Unlink not confirmed. Check sharing before editing.");
      await refreshPair().catch(() => {});
    }
  });
}

export function saveForBoth(pair: string, source: number, expected?: Expected, create = true, matching: { matchProject?: boolean; matchTags?: boolean } = {}) {
  return enqueueSharedWrite(pair, source, async () => {
    if (current?.pair !== pair || !current.connected) return;
    if (create === current.entries.includes(source)) return;
    try {
      if (localStorage.getItem("e2ee_enabled") === "true") {
        toast.error("Sharing is unavailable with encrypted descriptions.");
        return;
      }
      // A mobile save may commit time and description separately, after Undo.
      // Only a pre-dispatch mismatch (425) can be checked again.
      for (let i = 0; ; i++) {
        if (current?.pair !== pair || Date.parse(current.expires) <= Date.now())
          throw Error("Connection ended.");
        try {
          await pairRequest("save", { pair, source, create, expected, ...matching });
          break;
        } catch (e) {
          if (!(e instanceof PairError) || e.status !== 425 || i >= 6) throw e;
          await new Promise((resolve) => setTimeout(resolve, 1000 + i * 400));
        }
      }
      if (current?.pair === pair && !current.entries.includes(source))
        setPair({ ...current, entries: [...current.entries, source] });
      if (create) toast.success("Saved for both");
    } catch (error) {
      if (!create && current?.pair === pair) {
        await refreshPair().catch(() => {});
        if (current?.pair === pair && !current.entries.includes(source)) return;
      }
      toast.error(
        "Shared save not confirmed. " +
          (error instanceof PairError ? error.message : "Check both timelines."),
      );
    }
  });
}

export async function mirrorSavedEntries(pair: Pair, url: string, response: Response, requestBody?: BodyInit | null) {
  const ids = new Set<number>();
  const id = Number(url.match(/\/time-entries\/(\d+)/)?.[1]);
  const matching: { matchProject?: boolean; matchTags?: boolean } = {};
  if (id) {
    ids.add(id);
    if (typeof requestBody === "string" && /\/time-entries\/\d+(?:\?|$)/.test(url)) {
      try {
        const fields = JSON.parse(requestBody);
        if ("project_id" in fields || "project_name" in fields) matching.matchProject = true;
        if ("tag_ids" in fields) matching.matchTags = true;
      } catch { /* Only confirmed edits request a match. */ }
    }
  }
  const data = await response
    .clone()
    .json()
    .catch(() => null);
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
  for (const source of ids)
    if (linked.includes(source)) await saveForBoth(pair.pair, source, undefined, false, source === id ? matching : {});
}
