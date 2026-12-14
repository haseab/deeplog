// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { apiFetch } from "./api-fetch";
import { DEEPLOG_SIGN_IN_REQUIRED_EVENT } from "./tracking-backend";
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("./toast", () => ({ toast }));
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("reports private auth failures to the recovery UI without repeated toasts", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "DEEPLOG_SIGN_IN_REQUIRED" }, { status: 401 })));
  const listener = vi.fn();
  window.addEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener);
  try {
    expect((await apiFetch("/api/tracking/status")).status).toBe(401);
    await apiFetch("/api/tracking/status");
    expect(listener).toHaveBeenCalledTimes(2);
    expect(toast.error).not.toHaveBeenCalled();
  } finally { window.removeEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener); }
});

it("routes a real Toggl token past a stale private preference and leaves Toggl 401s alone", async () => {
  localStorage.setItem("toggl_session_token", "invented-public-session");
  localStorage.setItem("deeplog.tracking-backend", "deeplog");
  const fetch = vi.fn(async (_url, init: RequestInit) => {
    expect(new Headers(init.headers).get("x-deeplog-backend")).toBe("toggl");
    return Response.json({ isSessionExpired: true }, { status: 401 });
  });
  vi.stubGlobal("fetch", fetch);
  const listener = vi.fn();
  window.addEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener);
  try {
    await apiFetch("/api/time-entries");
    expect(listener).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  } finally { window.removeEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener); }
});

it("ignores an old private response after the user changes accounts", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  vi.stubGlobal("fetch", vi.fn(async () => {
    localStorage.setItem("toggl_session_token", "invented-public-session");
    return Response.json({ code: "DEEPLOG_SIGN_IN_REQUIRED" }, { status: 401 });
  }));
  const listener = vi.fn();
  window.addEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener);
  try {
    await apiFetch("/api/tracking/status");
    expect(listener).not.toHaveBeenCalled();
  } finally { window.removeEventListener(DEEPLOG_SIGN_IN_REQUIRED_EVENT, listener); }
});
