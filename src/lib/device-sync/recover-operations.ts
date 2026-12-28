import { reviewable, reviewTogglRows } from "./toggl-review";
import { entryWriteOrder } from "../entry-operation-order";
import {
  browserTrackingBackend,
  TRACKING_BACKEND_HEADER,
} from "../tracking-backend";
import {
  localProtections,
  resolveLocal,
  syncDevice,
  syncWriter,
} from "./local";
import {
  pendingOperations,
  retireOperation,
  stageOperation,
  type Operation,
} from "./operation-store";
import {
  entryVersion,
  validVersion,
  uuidPattern,
  type ProtectedVersion,
} from "./model";
import { matchesCreationReceipt, savedIntent } from "./saved-version";
import { auditTimer } from "../timer-audit";

// Use the request receipt only as evidence. A response may predate another
// device's newer edits and must never be installed over the current timeline.
export function provesSave(
  op: Operation,
  row: ProtectedVersion,
  data: Record<string, unknown>,
) {
  if (
    !row.value ||
    row.protectionInvalid ||
    row.queuedWrite ||
    row.state !== "active" ||
    op.draft?.id !== row.id ||
    row.writer !== op.writer ||
    row.device !== op.device ||
    JSON.stringify(row.value) !== JSON.stringify(op.draft.value)
  )
    return false;
  const native = op.account.startsWith("deeplog:");
  if (!native && (data.phase !== "confirmed" || data.kind !== op.kind))
    return false;
  const raw = native
    ? (data.createdEntry ?? data.original ?? data.entry)
    : data.entry;
  if (
    !raw ||
    typeof raw !== "object" ||
    !("id" in raw) ||
    typeof raw.id !== "number" ||
    !("start" in raw) ||
    !("duration" in raw) ||
    !("stop" in raw)
  )
    return false;
  const entry = entryVersion(raw as Parameters<typeof entryVersion>[0]);
  if (!validVersion(entry) || (!native && data.result !== entry.id))
    return false;
  if (op.kind === "start" || op.kind === "split") {
    if (
      row.entryId >= 0 ||
      row.createRequestId !== op.id ||
      (!row.dispatched &&
        !(native && op.kind === "split" && op.phase === "sending"))
    )
      return false;
    if (
      op.kind === "split" &&
      (native ? (data.updatedEntry as { id?: number })?.id : data.source) !==
        op.targets[0]
    )
      return false;
    // A confirmed provider receipt supplies the exact child identity. Only
    // tolerate a provider truncating a millisecond boundary to whole seconds.
    const original = row.value;
    const rounded = (input: string, stored: string) =>
      Date.parse(stored) % 1000 === 0 &&
      Math.floor(Date.parse(input) / 1000) === Date.parse(stored) / 1000;
    const desired = native
      ? original
      : {
          ...original,
          start: rounded(original.start, entry.start)
            ? entry.start
            : original.start,
          stop:
            original.stop && entry.stop && rounded(original.stop, entry.stop)
              ? entry.stop
              : original.stop,
        };
    return matchesCreationReceipt(desired, entry, false);
  }
  return (
    op.kind === "edit" &&
    op.targets[0] === entry.id &&
    row.entryId === entry.id &&
    savedIntent(row.base, row.value, entry)
  );
}

const checks = new Map<string, number>();
export async function recoverOperations(
  account: string,
  current: () => boolean,
  signal: AbortSignal,
  released: (id: number) => void,
  confirmed: (row: ProtectedVersion) => boolean = () => false,
  restoreEdit?: (row: ProtectedVersion, request: string) => void,
  hasDependents: (id: number) => boolean = () => false,
) {
  const token = localStorage.getItem("toggl_session_token");
  const backend = browserTrackingBackend();
  const ready = () =>
    !signal.aborted &&
    current() &&
    account.startsWith(backend + ":") &&
    backend === browserTrackingBackend() &&
    token === localStorage.getItem("toggl_session_token");
  if (!ready() || !navigator.onLine) return;
  const operations = await pendingOperations(account);
  if (!operations.length || !ready()) return;
  await entryWriteOrder.run(
    account,
    async () => {
      let budget = 6;
      const deadline = Date.now() + 5000;
      // A save can finish between the initial read and acquiring the cross-tab lock.
      let refreshRequested = false;
      for (const op of await pendingOperations(account)) {
        if (!ready() || !budget || Date.now() >= deadline) return;
        // The tab may have disappeared after sending, before recording the
        // response. Recover multi-row operations even without a draft owner.
        if (reviewable(op)) {
          const key = account + ":" + op.id;
          if ((checks.get(key) ?? 0) > Date.now()) continue;
          checks.set(key, Date.now() + 60_000);
          if (checks.size > 500) checks.delete(checks.keys().next().value!);
          budget--;
          if (op.phase === "sending") await stageOperation(op, "checking");
          if (!ready()) return;
          reviewTogglRows(account, op.targets);
          if (!refreshRequested) window.dispatchEvent(new Event("deeplog-timers-reconciled"));
          refreshRequested = true;
          continue;
        }
        const get = () =>
          localProtections(account).find(
            (r) =>
              r.id === op.draft?.id &&
              r.device === syncDevice() &&
              r.state === "active",
          );
        const row = get();
        // Never resurrect a released backup. Unsubmitted previews have no
        // receipt and are left to the local recovery UI.
        if (!row || !op.draft) {
          if (op.draft || Date.now() - op.at > 86400000)
            await retireOperation(op);
          continue;
        }
        // The editor still owns a dependent change until it has been
        // remapped. Do not retire its temporary identity underneath it.
        if (
          hasDependents(row.entryId) ||
          JSON.stringify(row.value) !== JSON.stringify(op.draft.value)
        )
          continue;
        if (
          op.phase === "queued" &&
          op.conditionalEdit &&
          op.kind === "edit" &&
          backend === "deeplog" &&
          row.writer !== syncWriter() &&
          row.writer === op.writer &&
          op.targets[0] === row.entryId &&
          row.version === op.draft.version &&
          confirmed(row) &&
          !row.protectionInvalid &&
          JSON.stringify([row.base, row.value]) ===
            JSON.stringify([op.draft.base, op.draft.value])
        ) {
          restoreEdit?.(row, op.id);
          continue;
        }
        if (
          op.phase === "queued" &&
          op.kind === "split" &&
          backend === "deeplog" &&
          op.source &&
          op.split &&
          op.targets.length === 1 &&
          Number.isSafeInteger(op.targets[0]) &&
          op.targets[0] > 0 &&
          row.createRequestId === op.id &&
          !row.dispatched &&
          !row.creationUncertain &&
          !row.protectionInvalid &&
          !row.queuedWrite &&
          row.version === op.draft.version &&
          op.writer === row.writer &&
          uuidPattern.test(op.writer) &&
          Number.isSafeInteger(op.sequence) &&
          op.sequence > 0 &&
          JSON.stringify(row.value) === JSON.stringify(op.draft.value) &&
          confirmed(row)
        ) {
          // Only a command which passed Undo and obtained an account sequence
          // reaches this path. This endpoint locks the original source and exact
          // backup together. A paired operation never carries a replay source.
          await stageOperation(op, "sending");
          if (!ready() || get()?.version !== row.version) continue;
          budget--;
          const result = await fetch("/api/time-entries/split", {
            method: "POST",
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
            headers: {
              [TRACKING_BACKEND_HEADER]: backend,
              "Content-Type": "application/json",
              "x-toggl-session-token": token ?? "",
              "x-deeplog-device-id": op.device,
              "x-deeplog-writer-id": op.writer,
              "x-deeplog-request-id": op.id,
              "x-deeplog-operation-sequence": String(op.sequence),
              "x-deeplog-resume-split": row.id,
              "x-deeplog-resume-version": String(row.version),
            },
            body: JSON.stringify({
              entryId: op.targets[0],
              offsetMinutes: op.split.offsetMinutes,
              isReverse: op.split.isReverse,
              at: op.split.at,
              expected: {
                [op.targets[0]]: {
                  start: op.source.start,
                  stop: op.source.stop,
                },
              },
            }),
          }).catch(() => null);
          if (!result?.ok || !ready()) continue;
          const answer = await result.json().catch(() => null);
          if (
            answer &&
            ready() &&
            !hasDependents(row.entryId) &&
            get()?.version === row.version &&
            provesSave(op, row, answer)
          ) {
            resolveLocal(account, row);
            released(row.entryId);
            window.dispatchEvent(new Event("deeplog-timers-reconciled"));
            await retireOperation(op);
          }
          continue;
        }
        if (
          op.phase === "queued" ||
          op.device !== row.device ||
          op.writer !== row.writer ||
          (backend === "deeplog"
            ? !["start", "split"].includes(op.kind)
            : !["start", "split", "edit"].includes(op.kind))
        )
          continue;
        const key = account + ":" + op.id;
        if ((checks.get(key) ?? 0) > Date.now()) continue;
        checks.set(key, Date.now() + 60000);
        if (checks.size > 500) checks.delete(checks.keys().next().value!);
        budget--;
        const query =
          backend === "deeplog" && op.kind === "start"
            ? ""
            : "&verify=operation";
        const response = await fetch(
          "/api/time-entries/requests?requestId=" +
            encodeURIComponent(op.id) +
            query,
          {
            headers: {
              [TRACKING_BACKEND_HEADER]: backend,
              "x-toggl-session-token": token ?? "",
            },
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          },
        ).catch(() => null);
        if (!response?.ok || !ready()) continue;
        const data = await response.json().catch(() => null);
        if (!data || !ready()) continue;
        const latest = get();
        if (
          !latest ||
          hasDependents(row.entryId) ||
          latest.version !== row.version ||
          !provesSave(op, latest, data)
        )
          continue;
        auditTimer(
          "reconciled",
          row.entryId,
          { reason: "write-acknowledged", protectionId: row.id },
          op.id,
        );
        resolveLocal(account, latest);
        released(row.entryId);
        window.dispatchEvent(new Event("deeplog-timers-reconciled"));
        await retireOperation(op);
        checks.delete(key);
      }
    },
    signal,
  );
}
