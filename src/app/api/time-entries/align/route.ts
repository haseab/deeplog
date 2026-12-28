import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { NextRequest } from "next/server";
import { trackingRoute, trackingStore, trackingRequest, TrackingError } from "@/lib/tracking/runtime";
import { setupSessionApi } from "../session-utils";
import { expectedTiming, protectEntryWrite } from "@/lib/device-sync/guard";
import { uuidPattern } from "@/lib/device-sync/model";

export const POST = trackingRoute(async (request: NextRequest) => {
  const store = await trackingStore();
  if (!store) throw new TrackingError("Atomic time alignment requires DeepLog storage.", 400);
  const session = await setupSessionApi(request);
  const { rows } = await request.json();
  const invalid = () => new TrackingError("Invalid time alignment.", 400);
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 3 || new Set(rows.map(row => row?.id)).size !== rows.length) throw invalid();
  const guarded = [];
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.start !== "string" || !Number.isFinite(Date.parse(row.start)) ||
      !(row.stop === null || typeof row.stop === "string" && Number.isFinite(Date.parse(row.stop)) && Date.parse(row.stop) >= Date.parse(row.start)) ||
      !uuidPattern.test(row._deeplog_protection) || !uuidPattern.test(row._deeplog_writer) || !Number.isSafeInteger(row._deeplog_sequence) || row._deeplog_sequence <= 0) throw invalid();
    const expected = expectedTiming(row);
    if (!expected) throw invalid();
    const headers = new Headers(request.headers);
    headers.set("x-deeplog-protection-id", row._deeplog_protection);
    const protection = await protectEntryWrite(new NextRequest(request.url, { headers }), session, row.id);
    guarded.push({ id: row.id, start: row.start, stop: row.stop, _deeplog_expected: expected,
      _deeplog_writer: row._deeplog_writer, _deeplog_sequence: row._deeplog_sequence, ...protection });
  }
  const result = await store.rpc("tracking_align_times", {
    p_workspace: session.workspaceId, p_rows: guarded, p_key: trackingRequest.getStore()!.key,
  });
  return Response.json({ timeEntries: result }, { headers: { "Cache-Control": "no-store" } });
});

// Check every neighbor before the first non-transactional PATCH. Individual
// writes still check their own versions in case another writer intervenes.
export const GET = trackingRoute(async (request: NextRequest) => {
  const ids = request.nextUrl.searchParams.getAll("id").map(Number);
  if (await trackingStore() || ids.length < 2 || ids.length > 3 ||
      new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new TrackingError("Invalid alignment check.", 400);
  }
  const session = await setupSessionApi(request).catch(error => {
    if (error instanceof TogglRateLimitError) return error.response();
    throw error;
  });
  if (session instanceof Response) return session;
  const times = [];
  for (const id of ids) {
    const result = await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`, {
      headers: { Authorization: `Bearer ${session.sessionToken}` },
      cache: "no-store", signal: request.signal,
    }).catch(error => {
      if (error instanceof TogglRateLimitError) return error.response();
      throw error;
    });
    if ([402, 429].includes(result.status)) return result;
    if (!result.ok) throw new TrackingError("Could not check the adjacent timer.", result.status);
    const row = await result.json();
    if (row?.id !== id || (row.workspace_id ?? row.wid) !== session.workspaceId ||
        (row.user_id ?? row.uid) !== session.userId) throw new TrackingError("Could not verify the adjacent timer.", 409);
    times.push({ id, start: row.start, stop: row.stop });
  }
  return Response.json({ times }, { headers: { "Cache-Control": "private, no-store" } });
});
