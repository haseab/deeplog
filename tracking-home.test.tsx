// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("./src/lib/api-fetch", () => ({ apiFetch: request }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span>{alt}</span> }));
vi.mock("./src/components/time-tracker-table", () => ({
  TimeTrackerTable: () => <div data-testid="tracker">Entries</div>,
}));
vi.mock("./src/components/app-settings", () => ({ AppSettings: () => null }));
vi.mock("./src/components/tracking-sync-status", () => ({ TrackingSyncStatus: () => null }));
vi.mock("./src/contexts/encryption-context", () => ({
  EncryptionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("./src/contexts/description-drafts-context", () => ({
  DescriptionDraftsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
import { DEEPLOG_SIGN_IN_REQUIRED_EVENT } from "./src/lib/tracking-backend";
import Home from "./src/app/(timetracking)/page";
import { configureDeepLogFrontend } from "./src/lib/frontend-runtime";
import { browserTrackingBackend } from "./src/lib/tracking-backend";
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request.mockReset();
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  configureDeepLogFrontend({});
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = async () => {
  await React.act(async () => root.render(<Home />));
};
it("shows the public Toggl session form with no sign-in links when native storage is deployed", async () => {
  request.mockResolvedValue(Response.json({ storage_enabled: false, sync_enabled: false }));
  await render();
  expect(host.querySelector("#sessionToken")).not.toBeNull();
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toContain("Connect to Toggl");
  expect(request).toHaveBeenCalledWith(
    "/api/tracking/status",
    expect.objectContaining({ headers: { "x-deeplog-backend": "auto" } }),
  );
});
it("keeps an existing public Toggl connection after reload", async () => {
  localStorage.setItem("toggl_session_token", "invented-public-session");
  request.mockResolvedValue(Response.json({ storage_enabled: false }));
  await render();
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
  expect(browserTrackingBackend()).toBe("toggl");
  expect(localStorage.getItem("toggl_session_token")).toBe("invented-public-session");
});
it("uses private storage after owner login while preserving a previous public key separately", async () => {
  localStorage.setItem("toggl_session_token", "invented-public-session");
  request.mockResolvedValue(Response.json({ storage_enabled: true }));
  await render();
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
  expect(browserTrackingBackend()).toBe("deeplog");
  expect(localStorage.getItem("toggl_session_token")).toBe("deeplog-storage");
  expect(localStorage.getItem("deeplog.saved-toggl-session")).toBe("invented-public-session");
});
it("restores the public connection after the private session ends without reusing its marker", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  localStorage.setItem("deeplog.saved-toggl-session", "invented-public-session");
  request.mockResolvedValue(Response.json({ storage_enabled: false }));
  await render();
  expect(browserTrackingBackend()).toBe("toggl");
  expect(localStorage.getItem("toggl_session_token")).toBe("invented-public-session");
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
});
it("keeps public connection available if native discovery is unavailable", async () => {
  request.mockRejectedValue(Error("unavailable"));
  await render();
  expect(host.querySelector("#sessionToken")).not.toBeNull();
  expect(host.querySelector('a[href="/login"]')).toBeNull();
});
it("does not silently switch a private session to Toggl during an outage", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  request.mockResolvedValue(Response.json({ error: "unavailable" }, { status: 503 }));
  await render();
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("#sessionToken")).toBeNull();
  expect(browserTrackingBackend()).toBe("deeplog");
});

it("renders the saved tracker while connection discovery is still pending", async () => {
  localStorage.setItem("toggl_session_token", "invented-public-session");
  request.mockReturnValue(new Promise(() => {}));
  await render();
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
});

it.each(["container", "window"] as const)("sizes the tracker to its %s viewport", async viewport => {
  configureDeepLogFrontend({ viewport });
  localStorage.setItem("toggl_session_token", "invented-public-session");
  request.mockResolvedValue(Response.json({ storage_enabled: false }));
  await render();
  const main = host.querySelector("main")!;
  expect(main.classList.contains("h-full")).toBe(viewport === "container");
  expect(main.classList.contains("h-dvh")).toBe(viewport === "window");
  expect(main.classList.contains("overflow-hidden")).toBe(viewport === "container");
});

it("ignores a stale private preference when a real Toggl credential is saved", async () => {
  localStorage.setItem("toggl_session_token", "invented-public-session");
  localStorage.setItem("deeplog.tracking-backend", "deeplog");
  request.mockReturnValue(new Promise(() => {}));
  await render();
  expect(browserTrackingBackend()).toBe("toggl");
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
});

it("requires private sign-in on reload without restoring the saved Toggl account", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  localStorage.setItem("deeplog.saved-toggl-session", "invented-public-session");
  request.mockResolvedValue(Response.json({ code: "DEEPLOG_SIGN_IN_REQUIRED" }, { status: 401 }));
  await render();
  expect(host.querySelector('a[href="/login"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="tracker"]')).toBeNull();
  expect(browserTrackingBackend()).toBe("deeplog");
  expect(localStorage.getItem("deeplog.saved-toggl-session")).toBe("invented-public-session");
  expect(request).toHaveBeenCalledWith("/api/tracking/status", expect.objectContaining({
    headers: { "x-deeplog-backend": "auto", "x-toggl-session-token": "deeplog-storage" },
  }));
});

it("stops the tracker when a running private session expires, even during discovery", async () => {
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  let resolve!: (response: Response) => void;
  request.mockReturnValue(new Promise<Response>(done => { resolve = done; }));
  await render();
  expect(host.querySelector('[data-testid="tracker"]')).not.toBeNull();
  await React.act(async () => window.dispatchEvent(new Event(DEEPLOG_SIGN_IN_REQUIRED_EVENT)));
  expect(host.querySelector('[data-testid="tracker"]')).toBeNull();
  expect(host.querySelector('a[href="/login"]')).not.toBeNull();
  await React.act(async () => resolve(Response.json({ storage_enabled: false })));
  expect(browserTrackingBackend()).toBe("deeplog");
  expect(localStorage.getItem("toggl_session_token")).toBe("deeplog-storage");
});
