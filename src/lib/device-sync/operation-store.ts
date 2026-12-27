import { uuidPattern } from "./model";
import { baseline, localProtections, syncDevice, syncWriter } from "./local";
import { changedFields } from "./saved-version";
import { pendingSnapshot, validSnapshot } from "./snapshot";

// IndexedDB is the durable outbox for submitted commands. Never put a session,
// URL, callback, arbitrary body or rendered (possibly decrypted) row in it.
// The existing encrypted draft journal remains readable by older clients.
export type Operation = {
  account: string;
  id: string;
  device: string;
  writer: string;
  sequence: number;
  kind:
    | "start"
    | "stop"
    | "edit"
    | "delete"
    | "split"
    | "combine"
    | "align"
    | "bulk"
    | "description"
    | "reconcile";
  targets: number[];
  at: number;
  phase: "queued" | "sending" | "checking";
  draft?: ReturnType<typeof pendingSnapshot>;
  split?: { offsetMinutes: number; isReverse: boolean; at: string };
  source?: { start: string; stop: string | null };
  reverse?: boolean;
  conditionalEdit?: true;
};
const storeName = "operations";
function storage<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("deeplog-entry-operations", 1);
    open.onupgradeneeded = () => {
      const object = open.result.createObjectStore(storeName, {
        keyPath: ["account", "id"],
      });
      object.createIndex("account", "account");
    };
    open.onerror = () => reject(open.error);
    let blocked = false;
    open.onblocked = () => {
      blocked = true;
      reject(new Error("Operation storage is busy."));
    };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) {
        db.close();
        return;
      }
      try {
        const tx = db.transaction(storeName, mode);
        const request = action(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}
export const pendingOperations = async (
  account: string,
): Promise<Operation[]> => {
  if (typeof indexedDB === "undefined") return [];
  const rows: Operation[] = await storage("readonly", (store) =>
    store.index("account").getAll(account),
  );
  return rows
    .filter(
      (row) =>
        row.account === account &&
        uuidPattern.test(row.id) &&
        row.device === syncDevice(),
    )
    .sort((a, b) => a.sequence - b.sequence);
};
export const retireOperation = (row: Operation) =>
  storage("readwrite", (store) => store.delete([row.account, row.id]));
export function command(
  account: string,
  url: string,
  init: RequestInit,
): Operation | undefined {
  if (typeof indexedDB === "undefined" || account === "unverified") return;
  if (/^https?:/.test(url)) {
    const parsed = new URL(url);
    if (parsed.origin !== window.location.origin) return;
    url = parsed.pathname;
  }
  const route = url.match(
    /^\/api\/time-entries(?:\/(\d+|split|combine|align|bulk|reconcile))?(\/description)?(?:\?|$)/,
  );
  if (!route) return;
  const headers = new Headers(init.headers);
  const id = headers.get("x-deeplog-request-id");
  const sequence = Number(headers.get("x-deeplog-operation-sequence"));
  if (
    !id ||
    !uuidPattern.test(id) ||
    !Number.isSafeInteger(sequence) ||
    sequence <= 0
  )
    return;
  const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
  if (body.reviewOnly) return;
  const kind: Operation["kind"] = route[2]
    ? "description"
    : !route[1]
      ? "start"
      : /^\d+$/.test(route[1])
        ? init.method === "DELETE"
          ? "delete"
          : body._deeplog_action === "stop"
            ? "stop"
            : "edit"
        : (route[1] as Operation["kind"]);
  const targets = (
    Array.isArray(body.entryIds)
      ? body.entryIds
      : [
          Number(route[1]),
          body.entryId,
          body.currentEntryId,
          body.olderEntryId,
          body.id,
        ]
  ).filter((n: unknown) => Number.isSafeInteger(n) && Number(n) > 0);
  const client =
    body.clientEntryId ?? Number(headers.get("x-deeplog-client-entry"));
  const target = kind === "split" || kind === "start" ? client : targets[0];
  const writer = syncWriter(),
    device = syncDevice();
  const draft = localProtections(account).find(
    (row) =>
      row.writer === writer &&
      row.device === device &&
      row.state === "active" &&
      !row.queuedWrite &&
      row.entryId === target,
  );
  const source =
    kind === "split" &&
    !init.signal &&
    !body._deeplog_pair &&
    targets.length === 1
      ? baseline(targets[0], account)
      : null;
  // Only an explicit metadata submission is recoverable. A protection can
  // also include a separate Undo preview, so require the complete delta.
  const changes =
    draft?.value && draft.base ? changedFields(draft.base, draft.value) : [];
  const conditionalEdit =
    kind === "edit" &&
    !init.signal &&
    !headers.has("x-deeplog-protection-id") &&
    account.startsWith("deeplog:") &&
    changes.length > 0 &&
    changes.every(
      (field) =>
        field !== "time" &&
        Object.hasOwn(body, field) &&
        JSON.stringify(body[field]) === JSON.stringify(draft?.value?.[field]),
    ) &&
    Object.keys(body).every((key) =>
      ["description", "project_id", "tag_ids"].includes(key),
    );
  return {
    account,
    id,
    sequence,
    kind,
    device,
    writer,
    targets,
    phase: "queued",
    at: Date.now(),
    ...(conditionalEdit ? { conditionalEdit: true } : {}),
    ...(source ? { source: { start: source.start, stop: source.stop } } : {}),
    ...(draft ? { draft: pendingSnapshot(draft) } : {}),
    ...(kind === "split" &&
    Number.isFinite(body.offsetMinutes) &&
    typeof body.at === "string" &&
    Number.isFinite(Date.parse(body.at))
      ? {
          split: {
            at: new Date(body.at).toISOString(),
            offsetMinutes: body.offsetMinutes,
            isReverse: body.isReverse === true,
          },
        }
      : {}),
    ...(kind === "combine" ? { reverse: body.reverse === true } : {}),
  };
}

export async function stageOperation(
  op: Operation,
  phase: Operation["phase"],
  init?: RequestInit,
) {
  const headers = new Headers(init?.headers);
  const key = headers.get("x-deeplog-request-id");
  const protection = headers.get("x-deeplog-protection-id") ?? op.draft?.id;
  const draft =
    phase === "sending" &&
    protection &&
    localProtections(op.account).find(
      (row) => row.id === protection && row.state === "active",
    );
  const old = op.id;
  if (key && uuidPattern.test(key)) op.id = key;
  if (draft) op.draft = pendingSnapshot(draft);
  if (op.draft && !validSnapshot(op.draft))
    throw new Error("Could not safely store the pending entry.");
  op.phase = phase;
  await storage("readwrite", (store) => {
    if (old !== op.id) store.delete([op.account, old]);
    return store.put(op);
  });
  if (
    phase === "sending" &&
    op.draft &&
    !localProtections(op.account).some(
      (row) =>
        row.id === op.draft?.id &&
        row.state === "active" &&
        row.device === op.device,
    )
  ) {
    throw new Error("The pending entry was released before it could be sent.");
  }
}
