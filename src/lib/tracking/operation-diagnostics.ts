import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

type Scalar = string | number | boolean | null;
export type OperationDiagnostic = Record<string, Scalar | Scalar[]>;
export type OperationDiagnosticSink = (record: OperationDiagnostic) => void;
const sinks = new AsyncLocalStorage<OperationDiagnosticSink>();
const operations = new AsyncLocalStorage<OperationDiagnostic>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const numericId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const code = (value: unknown) => typeof value === "string" && /^[A-Z][A-Z0-9_]{1,70}$/.test(value) ? value : undefined;

/** Correlate random client identities without logging their original values. */
export function diagnosticIdentity(value: string | null | undefined): string | null {
  return value && uuid.test(value)
    ? createHash("sha256").update("deeplog-operation-v1:" + value.toLowerCase()).digest("hex").slice(0, 16)
    : null;
}

export function withTrackingDiagnosticSink<T>(sink: OperationDiagnosticSink, run: () => T): T {
  return sinks.run(sink, run);
}

let logSequence=0;
const serverInstance=randomUUID();
function emit(record: OperationDiagnostic) {
  record = { ...record, at: Date.now(), serverInstance, serverSequence: ++logSequence };
  try {
    const sink = sinks.getStore();
    if (sink) sink(record);
    else console.info("[deeplog-operation]", JSON.stringify(record));
  } catch { /* Diagnostics must never reject a timer operation. */ }
}

export function operationName(path: string, method: string): string {
  const action = path.match(/^\/api\/time-entries\/(split|combine|align|bulk|reconcile|actions)$/)?.[1];
  if (action) return action === "actions" ? "stop" : action === "reconcile" ? "recover" : action;
  if (/^\/api\/time-entries\/\d+\/description$/.test(path)) return "description";
  if (/^\/api\/time-entries\/\d+$/.test(path)) return method === "DELETE" ? "delete" : "edit";
  if (path === "/api/time-entries") return "create";
  if (path === "/api/tracking/protections") return "protection";
  if (path === "/api/tracking/pending-versions") return "pending-version";
  return "other";
}

/** Only fixed field names and structural values leave the parsed body. */
export function operationInput(path: string, method: string, body: unknown): OperationDiagnostic {
  const result: OperationDiagnostic = { operation: operationName(path, method) };
  if (!body || typeof body !== "object" || Array.isArray(body)) return result;
  const input = body as Record<string, unknown>;
  if (input._deeplog_action === "start" || input._deeplog_action === "stop") result.operation = input._deeplog_action;
  if(result.operation==="description")result.reviewOnly=input.reviewOnly===true;
  const fields = ["start", "stop", "duration", "description", "project_id", "project_name", "tag_ids", "billable"];
  result.changedFields = fields.filter(field => Object.hasOwn(input, field));
  if (result.operation === "edit" && result.changedFields.some(field => ["start", "stop", "duration"].includes(String(field)))) result.operation = "edit-time";
  for (const field of ["entryId", "entry_id", "currentEntryId", "olderEntryId", "previous_entry_id"]) {
    if (numericId(input[field])) result[field] = input[field];
  }
  if (typeof input.offsetMinutes === "number" && Number.isFinite(input.offsetMinutes)) result.offsetMinutes = input.offsetMinutes;
  for (const field of ["reverse", "isReverse"]) if (typeof input[field] === "boolean") result[field] = input[field];
  if (Object.hasOwn(input, "_deeplog_expected")) result.hasExpectedVersion = true;
  if (Object.hasOwn(input, "_deeplog_current")) result.hasCurrentBaseline = true;
  if (Array.isArray(input.rows)) {
    result.rowCount = input.rows.length;
    if (["protection", "pending-version"].includes(String(result.operation))) {
      const rows = input.rows.slice(0, 10).map(row => row && typeof row === "object" ? row as Record<string, unknown> : {});
      result.protectionIds = rows.map(row => diagnosticIdentity(typeof row.id === "string" ? row.id : null));
      result.protectionDevices = rows.map(row => diagnosticIdentity(typeof row.device === "string" ? row.device : null));
      result.protectionEntries = rows.map(row => numericId(row.entryId) ? row.entryId : null);
      result.protectionVersions = rows.map(row => numericId(row.version) ? row.version : null);
      result.protectionStates = rows.map(row => ["active", "resolved"].includes(String(row.state)) ? String(row.state) : null);
      result.protectionScopes = rows.map(row => ["entry", "timer"].includes(String(row.scope)) ? String(row.scope) : null);
    }
  }
  if (Array.isArray(input.entryIds)) {
    result.entryCount = input.entryIds.length;
    result.entryIds = input.entryIds.filter(numericId).slice(0, 20);
  }
  if (["protection", "pending-version"].includes(String(result.operation)) && ["publish", "publish-pending", "resolve", "ack", "claim", "discard", "list"].includes(String(input.operation))) result.exchange = String(input.operation);
  if (["protection", "pending-version"].includes(String(result.operation))) {
    if (numericId(input.sequence)) result.deviceSequence = input.sequence;
    if (typeof input.id === "string") result.selectedProtection = diagnosticIdentity(input.id);
    if (numericId(input.version)) result.selectedVersion = input.version;
  }
  return result;
}

async function boundedJson(message: Request | Response): Promise<unknown> {
  const reader = message.clone().body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32_768) return null;
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return null; }
  finally { void reader.cancel().catch(() => {}); }
}

export function recordOperationDecision(fields: OperationDiagnostic) {
  const operation = operations.getStore();
  if (operation) emit({ ...operation, ...fields, phase: "decision" });
}

/** Runs only for writes. Reads, body contents and full URLs are never logged. */
export async function traceTrackingOperation(request: Request, requestId: string, run: () => Promise<Response>): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (["GET", "HEAD", "OPTIONS"].includes(request.method) || !/^\/api\/(time-entries|tracking\/protections|tracking\/pending-versions)(\/|$)/.test(path) || operations.getStore()) return run();
  const base: OperationDiagnostic = {
    revision: 1, requestId, method: request.method, operation: operationName(path, request.method),
    device: diagnosticIdentity(request.headers.get("x-deeplog-device-id")),
    writer: diagnosticIdentity(request.headers.get("x-deeplog-writer-id")),
    protection: diagnosticIdentity(request.headers.get("x-deeplog-protection-id")),
    hasDeviceHeader: request.headers.has("x-deeplog-device-id"),
    hasProtectionHeader: request.headers.has("x-deeplog-protection-id"),
  };
  const entry = path.match(/^\/api\/time-entries\/(\d+)(?:\/|$)/)?.[1];
  if (entry && numericId(Number(entry))) base.entryId = Number(entry);
  const started = performance.now();
  // Parse in parallel with the handler, capped at 32 KiB. Neither logging nor
  // a broken logger delays the response or participates in save success.
  const input = boundedJson(request).then(body => {
    Object.assign(base, operationInput(path, request.method, body));
    emit({ ...base, phase: "input" });
  }).catch(() => {});
  emit({ ...base, phase: "begin" });
  return operations.run(base, async () => {
    try {
      const response = await run();
      const elapsedMs = Math.round(performance.now() - started);
      void Promise.all([input, response.ok ? null : boundedJson(response)]).then(([, failure]) => {
        const failureCode = code((failure as { code?: unknown } | null)?.code);
        emit({ ...base, phase: "complete", status: response.status, elapsedMs,
          outcome: response.ok ? "succeeded" : "rejected", ...(failureCode ? { code: failureCode } : {}) });
      }).catch(() => {});
      return response;
    } catch (error) {
      const elapsedMs = Math.round(performance.now() - started);
      const failureCode = code((error as { code?: unknown } | null)?.code);
      emit({ ...base, phase: "complete", outcome: "threw", elapsedMs, ...(failureCode ? { code: failureCode } : {}) });
      throw error;
    }
  });
}
