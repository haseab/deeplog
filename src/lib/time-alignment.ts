import { apiFetch } from "./api-fetch";
import { reserveProtectedWrite } from "./device-sync/transport";
import { acknowledgeEntries } from "./device-sync/local";
import { entryVersion, validVersion } from "./device-sync/model";
import { browserTrackingBackend } from "./tracking-backend";
import { publishSaveFeedback, responseFailure, setSaveFeedbackScope, saveResponseError } from "./save-feedback";

export type TimePatch = { id: number; start: string; stop: string | null };

/** Reserve every row in EntryMutations before calling this after its predecessors. */
export async function saveTimeAlignment(patches: TimePatch[], sessionToken: string) {
  const headers = { "Content-Type": "application/json", "x-toggl-session-token": sessionToken };
  // Toggl has no transactional multi-entry API. Preserve its existing write policy.
  if (browserTrackingBackend() !== "deeplog") {
    for (const { id, ...body } of patches) {
      const response = await apiFetch(`/api/time-entries/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
      if (!response.ok) throw saveResponseError(response);
    }
    return;
  }
  const requestId = crypto.randomUUID();
  const batchHeaders = { ...headers, "x-deeplog-request-id": requestId };
  setSaveFeedbackScope(`${browserTrackingBackend()}:${sessionToken}`);
  for (const { id: entryId } of patches) publishSaveFeedback({ entryId, requestId, phase: "preparing", message: "Checking the aligned entries before saving…" }, true);
  const reservations = patches.map(({ id, ...body }) => reserveProtectedWrite(`/api/time-entries/${id}`, {
    method: "PATCH", headers, body: JSON.stringify(body),
  }));
  const rows = [];
  for (let index = 0; index < patches.length; index++) {
    const request = await reservations[index].prepare();
    rows.push({ id: patches[index].id, ...JSON.parse(String(request.body)),
      _deeplog_protection: new Headers(request.headers).get("x-deeplog-protection-id") });
  }
  const response = await apiFetch("/api/time-entries/align", {
    method: "POST", headers: batchHeaders, body: JSON.stringify({ rows }),
  });
  if (!response.ok) {
    const failure = responseFailure(response.status, await response.clone().json().catch(() => null));
    for (const { id: entryId } of patches) publishSaveFeedback({ entryId, requestId, phase: "failed", message: failure.message, code: failure.code, status: response.status });
    throw saveResponseError(response);
  }
  const result = await response.json();
  if (!Array.isArray(result.timeEntries) || result.timeEntries.length !== patches.length ||
    result.timeEntries.some((row: TimePatch, index: number) => row.id !== patches[index].id || !validVersion(entryVersion(row)))) {
    throw new Error("The server did not confirm all aligned entries. Your local changes are kept.");
  }
  for (let index = 0; index < reservations.length; index++)
    await reservations[index].complete(Response.json(result.timeEntries[index]));
  acknowledgeEntries(result.timeEntries);
  for (const { id: entryId } of patches) publishSaveFeedback({ entryId, requestId, phase: "saved", message: "Aligned entries saved.", status: response.status });
}
