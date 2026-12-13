import { apiFetch } from "./api-fetch";
import { baseline } from "./device-sync/local";
import { saveResponseError } from "./save-feedback";
import { saveTimeAlignment, type TimePatch } from "./time-alignment";

function checkTimes(expected: TimePatch) {
  const saved = baseline(expected.id);
  if (!saved || Date.parse(saved.start) !== Date.parse(expected.start) ||
      (saved.stop ? Date.parse(saved.stop) : null) !== (expected.stop ? Date.parse(expected.stop) : null))
    throw new Error("This timer changed. Refresh before undoing.");
}

export async function undoTimes(before: TimePatch[], after: TimePatch[], token: string) {
  after.forEach(checkTimes);
  await saveTimeAlignment(before, token);
}

// Combine keeps the original entry's identity and metadata, removes the new
// segment, and reopens the original in one native transaction.
export async function undoStart(created: TimePatch, previous: TimePatch | null, token: string) {
  checkTimes(created);
  if (created.stop) throw new Error("This timer has already stopped.");
  if (previous) checkTimes(previous);
  const headers = { "Content-Type": "application/json", "x-toggl-session-token": token };
  const response = previous
    ? await apiFetch("/api/time-entries/combine", {
        method: "POST", headers,
        body: JSON.stringify({ currentEntryId: created.id, olderEntryId: previous.id }),
      })
    : await apiFetch(`/api/time-entries/${created.id}`, { method: "DELETE", headers });
  if (!response.ok) throw saveResponseError(response);
}
