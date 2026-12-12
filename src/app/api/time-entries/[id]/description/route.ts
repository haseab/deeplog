import { trackingRoute,TrackingError } from "@/lib/tracking/runtime";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { NextRequest, NextResponse } from "next/server";
import { setupSessionApi } from "../../session-utils";
import { compareDescription } from "@/lib/description-sync";
import { makeSyncDiagnostic } from "@/lib/sync-diagnostics";

// This check is deliberately next to the write. Toggl does not document atomic
// conditional updates, so edits in other Toggl clients can still race this PUT.
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const started = Date.now();
  const validId = (value: string | null) => value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
  const requestId = validId(request.headers.get("x-deeplog-sync-request-id")) ?? crypto.randomUUID();
  const tabId = validId(request.headers.get("x-deeplog-tab-id"));
  const revisionHeader = request.headers.get("x-deeplog-revision") ?? "";
  const revision = /^\d{1,10}$/.test(revisionHeader) ? Number(revisionHeader) : undefined;
  let entryId: number | undefined, account: string | undefined;
  let base: string | undefined, local: string | undefined, remote: string | undefined, returned: string | undefined;
  let reviewOnly = false;
  const reply = async (body: Record<string, unknown>, status: number, outcome: string, upstreamStatus?: number) => {
    try {
      const log = await makeSyncDiagnostic({ event: "api.description", account, entryId, requestId,
        fields: { tabId, revision, status, outcome, upstreamStatus, reviewOnly, durationMs: Date.now() - started,
          remoteMatchesBase: remote !== undefined && remote === base, remoteMatchesLocal: remote !== undefined && remote === local },
        texts: { base, local, remote, returned } });
      console.info("[description-sync]", JSON.stringify(log));
    } catch { /* Diagnostic failures must never change the sync result. */ }
    return NextResponse.json(body, { status, headers: { "x-deeplog-sync-request-id": requestId } });
  };
  try {
    const { id } = await params;
    if (/^\d+$/.test(id)) entryId = Number(id);
    const { sessionToken, userId, workspaceId } = await setupSessionApi(request);
    account = `${userId}:${workspaceId}`;
    const body = await request.json();
    if (body.account !== account) return reply({ error: "Account changed. Sign in to the draft's account." }, 403, "account-mismatch");
    if (!/^\d+$/.test(id) || typeof body.base !== "string" || typeof body.local !== "string") return reply({ error: "Invalid description update" }, 400, "invalid-input");
    if (body.uncertainUploads !== undefined && (!Array.isArray(body.uncertainUploads) || body.uncertainUploads.length > 16 || body.uncertainUploads.some((value: unknown) => typeof value !== "string"))) return reply({ error: "Invalid recovery evidence" }, 400, "invalid-input");
    base = body.base; local = body.local; reviewOnly = !!body.reviewOnly;
    const headers = { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" };
    const current = await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`, { headers, cache: "no-store", signal: request.signal });
    if (current.status === 404) {
      // A combined/recreated entry has a new ID. Only suggest a unique exact
      // time-and-text match; never transfer a draft or write to a guessed ID.
      let matchingEntry: { entryId: number; start: string } | undefined;
      const startMs = typeof body.start === "string" ? Date.parse(body.start) : NaN;
      if (reviewOnly && Number.isFinite(startMs) && body.local.trim()) {
        const range = new URL("https://track.toggl.com/api/v9/me/time_entries");
        range.searchParams.set("start_date", new Date(startMs - 1000).toISOString());
        range.searchParams.set("end_date", new Date(startMs + 1000).toISOString());
        const response = await togglFetch(range, { headers, cache: "no-store", signal: request.signal });
        if (!response.ok) return reply({ error: "Could not check for a matching Toggl entry. Your draft is retained." }, response.status, "matching-read-rejected", response.status);
        const entries = await response.json();
        if (!Array.isArray(entries)) throw new Error("Unexpected matching-entry response");
        const matches = entries.filter(entry => Number.isSafeInteger(entry.id) && entry.id > 0 && String(entry.id) !== id &&
          (entry.workspace_id ?? entry.wid) === workspaceId && (entry.user_id ?? entry.uid) === userId &&
          !entry.server_deleted_at && Date.parse(entry.start) === startMs && entry.description === body.local);
        if (matches.length === 1) matchingEntry = { entryId: matches[0].id, start: matches[0].start };
      }
      return reply({ deleted: true, ...(matchingEntry ? { matchingEntry } : {}) }, 409, matchingEntry ? "matching-entry-found" : "entry-not-found", 404);
    }
    if (!current.ok) return reply({ error: "Could not read Toggl description" }, current.status, "read-rejected", current.status);
    const entry = await current.json();
    if ((entry.workspace_id ?? entry.wid) !== workspaceId || (entry.user_id ?? entry.uid) !== userId) return reply({ error: "Entry belongs to another account or workspace" }, 403, "entry-account-mismatch");
    if (entry.server_deleted_at) return reply({ deleted: true, deletionConfirmed: true, start: entry.start }, 409, "deletion-confirmed");
    remote = entry.description ?? "";
    if (reviewOnly) return reply({ description: remote, start: entry.start }, 200, "review-read");
    // A lost acknowledgement may have committed `sent` while newer typing
    // changed `local`. Only that exact prior upload is a safe alternate base.
    const recovered = (typeof body.sent === "string" && remote === body.sent) || body.uncertainUploads?.includes(remote) === true;
    const comparison = compareDescription(recovered ? remote! : body.base, body.local, remote!);
    if (comparison === "conflict") return reply({ description: remote, start: entry.start }, 409, "remote-changed");
    if (comparison === "synced") return reply({ description: remote }, 200, "already-matches");
    if (body.local.length > 3000) return reply({ error: "Description exceeds Toggl's 3000-character limit." }, 400, "description-too-long");
    const updated = await togglFetch(`https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${id}`, {
      method: "PUT", headers, expectedFields:{description:remote}, body: JSON.stringify({ description: body.local }), signal: request.signal,
    });
    if (!updated.ok) return reply({ error: `Toggl rejected the description (${updated.status}). Your draft is retained.` }, updated.status, "write-rejected", updated.status);
    const result = await updated.json();
    returned = result.description ?? "";
    return reply({ description: result.description ?? "" }, 200, "uploaded", updated.status);
  } catch (error) {
    if (error instanceof TogglRateLimitError) {
      await reply({ error: error.message, code: error.code, retryAfter: error.retryAfter }, error.status, error.reason === "quota" ? "quota-exhausted" : "rate-limited", error.status);
      return error.response({ "x-deeplog-sync-request-id": requestId });
    }
    if(error instanceof TrackingError && error.code==="DEEPLOG_STALE_ENTRY"){
      // The atomic comparison lost a race. Never resubmit the old draft.
      return reply({error:error.message,code:error.code},409,"changed-during-save");
    }
    if(error instanceof TrackingError)return reply({error:error.message,code:error.code},error.status,"storage-rejected");
    const message = error instanceof Error ? error.message : "Description sync failed";
    return reply({ error: message }, /session|authenticate/i.test(message) ? 401 : 503, "request-failed");
  }
}

export const POST = trackingRoute(handlePOST);
