// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberAction, resumeActions } from "./action-journal";
import { captureProtection, localProtections, putProtection, syncWriter } from "./local";
import { entryVersion } from "./model";
import { pendingSnapshot } from "./snapshot";
const ns = "deeplog:17:31";
const draft = entryVersion({
  id: -1,
  start: "2026-01-01T10:00:00Z",
  description: "Example",
  stop: null,
  duration: -1,
});
beforeEach(() => localStorage.setItem("toggl_session_token", "deeplog-storage"));
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
function submit() {
  const id = crypto.randomUUID();
  const row = { ...captureProtection(ns, -1, draft, null), createRequestId: id };
  putProtection(ns, row);
  rememberAction(ns, row, {
    id,
    writer: syncWriter(),
    sequence: 1,
    protection: row.id,
    body: { _deeplog_action: "start", start: draft.start, description: draft.description },
  });
  return id;
}
it("resumes an explicitly submitted start with its exact key and retires the original once", async () => {
  const id = submit();
  expect(pendingSnapshot(localProtections(ns)[0])).not.toHaveProperty("action");
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    Response.json({ createdEntry: { ...draft, id: 41 } }),
  );
  vi.stubGlobal("fetch", send);
  await resumeActions(ns, () => true);
  await resumeActions(ns, () => true);
  expect(send).toHaveBeenCalledOnce();
  expect(new Headers(send.mock.calls[0][1].headers).get("x-deeplog-request-id")).toBe(id);
  expect(localProtections(ns)[0].state).toBe("resolved");
});
it("never replays an undo preview, changed action, stale account or provider", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  captureProtection(ns, -1, draft, null);
  await resumeActions(ns, () => true);
  submit();
  await resumeActions(ns, () => false);
  localStorage.setItem("toggl_session_token", "other");
  await resumeActions(ns, () => true);
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  captureProtection(ns, -1, { ...draft, description: "Later" }, null);
  await resumeActions(ns, () => true);
  expect(send).not.toHaveBeenCalled();
});
it("does not replay unchanged stop requests forever after a permanent rejection", async () => {
  const stop = "2026-01-01T11:00:00Z";
  const row = captureProtection(
    ns,
    42,
    { ...draft, id: 42, stop, duration: 3600 },
    { ...draft, id: 42 },
  );
  rememberAction(ns, row, {
    id: crypto.randomUUID(),
    writer: syncWriter(),
    sequence: 2,
    protection: row.id,
    body: { _deeplog_action: "stop", stop },
  });
  const send = vi.fn(async () => Response.json({ code: "DEEPLOG_STALE_ENTRY" }, { status: 409 }));
  vi.stubGlobal("fetch", send);
  await resumeActions(ns, () => true);
  await resumeActions(ns, () => true);
  expect(send).toHaveBeenCalledOnce();
  expect(localProtections(ns)[0].state).toBe("active");
});

it("settles a delayed native start bounded by a later action, only after its own publication", async () => {
  submit();
  const send = vi.fn(async () => Response.json({
    createdEntry: { ...draft, id: 41, stop: "2026-01-01T10:15:00Z", duration: 900 },
  }));
  vi.stubGlobal("fetch", send);
  await resumeActions(ns, () => true, () => false);
  expect(send).not.toHaveBeenCalled();
  await resumeActions(ns, () => true, () => true);
  expect(localProtections(ns)[0].state).toBe("resolved");
});
