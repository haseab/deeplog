import { apiFetch } from "./api-fetch";
import { reviewTogglRows } from "./device-sync/toggl-review";
import { protectionNamespace, reserveProtectedWrite } from "./device-sync/transport";
import { acknowledgeEntries, baseline } from "./device-sync/local";
import { entryVersion, validVersion } from "./device-sync/model";
import { browserTrackingBackend } from "./tracking-backend";
import { publishSaveFeedback, responseFailure, setSaveFeedbackScope, saveResponseError } from "./save-feedback";

export type TimePatch = { id: number; start: string; stop: string | null };

/** Reserve every row in EntryMutations before calling this after its predecessors. */
export async function saveTimeAlignment(patches: TimePatch[], sessionToken: string) {
  const headers = { "Content-Type": "application/json", "x-toggl-session-token": sessionToken };
  // Toggl has no transactional multi-entry API. Preserve its existing write policy.
  if (browserTrackingBackend() !== "deeplog") {
    const account = protectionNamespace();
    const ids = patches.map(row => row.id);
    const checkAccount = () => {
      if (account !== protectionNamespace() || sessionToken !== localStorage.getItem("toggl_session_token"))
        throw new Error("The tracking account changed.");
    };
    try {
      if (ids.length > 1) {
        checkAccount();
        const query = new URLSearchParams();
        for (const id of ids) query.append("id", String(id));
        const check = await apiFetch(`/api/time-entries/align?${query}`, { headers, cache: "no-store" });
        if (!check.ok) throw saveResponseError(check);
        const { times } = await check.json();
        for (const [index, id] of ids.entries()) {
          const saved = times?.[index];
          const base = baseline(id, account);
          if (!base || saved?.id !== id || Date.parse(saved.start) !== Date.parse(base.start) ||
              (saved.stop === null ? null : Date.parse(saved.stop)) !== (base.stop === null ? null : Date.parse(base.stop)))
            throw new Error("An adjacent timer changed. Review the saved times before aligning.");
        }
      }
      for (const { id, ...body } of patches) {
        checkAccount();
        const response = await apiFetch(`/api/time-entries/${id}`, { method: "PATCH", headers, body: JSON.stringify(body) });
        if (!response.ok) throw saveResponseError(response);
      }
    } catch (error) {
      reviewTogglRows(account, ids);
      setTimeout(() => {
        if (account === protectionNamespace()) window.dispatchEvent(new Event("deeplog-timers-reconciled"));
      }, 0);
      throw error;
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
