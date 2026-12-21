import { browserTrackingBackend } from "./tracking-backend";

/** Browser-only read snapshots. Never store credentials or decrypted entries. */
export async function trackerCacheScope(): Promise<string | null> {
  try {
    const token = localStorage.getItem("toggl_session_token");
    if (!token) return null;
    const backend = browserTrackingBackend();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${backend}:${token}`));
    if (localStorage.getItem("toggl_session_token") !== token || browserTrackingBackend() !== backend) return null;
    return "deeplog.tracker-cache.v1:" + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  } catch { return null; }
}

const storeName = "snapshots";

// Use one transaction for each read/modify/write, including across open tabs.
// A blocked upgrade or disabled browser storage must not stall online reads.
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("deeplog-tracker", 1);
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      reject(new Error("Tracker storage unavailable"));
    }, 1500);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) request.result.close();
      else resolve(request.result);
    };
  });
}

async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, done: (result: T) => void) => void
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(storeName, mode);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
      try { run(tx.objectStore(storeName), value => { result = value; }); }
      catch (error) { tx.abort(); reject(error); }
    });
  } finally { database.close(); }
}

// Only retire the old blob after commit. Never overwrite newer IndexedDB rows
// when another tab still runs a previous version of the application.
async function migrate(scope: string) {
  let raw: string | null;
  try { raw = localStorage.getItem(scope); } catch { return; }
  if (!raw) return;
  let records: Record<string, { value: unknown }>;
  try { records = JSON.parse(raw); } catch { return; }
  if (!records || typeof records !== "object") return;
  await transaction("readwrite", store => {
    for (const [key, record] of Object.entries(records)) {
      if (!record || typeof record !== "object" || !("value" in record)) continue;
      const id = [scope, key];
      const existing = store.getKey(id);
      existing.onsuccess = () => {
        if (existing.result === undefined) store.put(record.value, id);
      };
    }
  });
  if (localStorage.getItem(scope) === raw) localStorage.removeItem(scope);
}

export async function readTrackerCache<T>(scope: string | null, key: string): Promise<T | null> {
  if (!scope) return null;
  try {
    await migrate(scope);
    return await transaction<T | null>("readonly", (store, done) => {
      const request = store.get([scope, key]);
      request.onsuccess = () => done(request.result ?? null);
    });
  } catch { return null; }
}

export async function writeTrackerCache(scope: string | null, key: string, value: unknown) {
  if (!scope) return false;
  try {
    await migrate(scope);
    await transaction("readwrite", store => {
      const id = [scope, key];
      if (key !== "options") { store.put(value, id); return; }
      const previous = store.get(id);
      previous.onsuccess = () => {
        const options = value as { account: string };
        if (previous.result?.account && previous.result.account !== options.account) {
          // Host sessions can use a fixed placeholder token across accounts.
          store.delete(IDBKeyRange.bound([scope], [scope, []]));
          store.put(options, id);
        } else store.put({ ...previous.result, ...options }, id);
      };
    });
    return true;
  } catch { return false; }
}

export async function updateTimeline<T>(
  scope: string | null, key: string, update: (previous: T | undefined) => T | undefined
) {
  if (!scope) return false;
  try {
    await migrate(scope);
    await transaction("readwrite", store => {
      const request = store.get([scope, key]);
      request.onsuccess = () => {
        const next = update(request.result);
        if (!next) return;
        store.put(next, [scope, key]);
        store.put(key, [scope, "latest-timeline"]);
      };
    });
    return true;
  } catch { return false; }
}
