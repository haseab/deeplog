// @vitest-environment jsdom
import * as React from "react";
import { configureDeepLogFrontend } from "./src/lib/frontend-runtime";
import { IDBFactory } from "fake-indexeddb";
import { trackerCacheScope, writeTrackerCache } from "./src/lib/local-tracker-cache";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("./src/lib/api-fetch", () => ({ apiFetch: request }));
import { useMobileCurrentEntry } from "./src/hooks/use-mobile-current-entry";
import type { TimeEntry } from "./src/types";
let host: HTMLDivElement,
  root: ReturnType<typeof createRoot>,
  mobile = true;
const generation = { current: 0 };
const remote = {
  id: 41,
  description: "Example running entry",
  project_id: 31,
  start: "2026-01-01T00:00:00Z",
  stop: null,
  duration: -1,
  tag_ids: [51],
};
const local: TimeEntry = {
  ...remote,
  stop: "",
  project_name: "Example project",
  project_color: "#123456",
  tags: ["Example tag"],
};
function Harness({ entries = [], native = false, pending = false }: { entries?: TimeEntry[]; native?: boolean; pending?: boolean }) {
  const state = useMobileCurrentEntry(
    entries,
    [{ id: 31, name: "Example project", color: "#123456" }],
    [{ id: 51, name: "Example tag" }],
    generation,
    "example-account", native, pending,
  );
  return <div data-checking={String(state.checking)} data-current={state.current?.id ?? "none"}>{state.current?.description}</div>;
}
beforeEach(() => {
  localStorage.clear();
  generation.current = 0;
  mobile = true;
  request.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: mobile,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("loads a running timer even when the visible history has no running entry", async () => {
  request.mockResolvedValue(Response.json({ entry: remote }));
  await React.act(async () => root.render(<Harness />));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("41");
});
it("does not let a stale current response replace a new optimistic timer", async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValue(
    new Promise<Response>((done) => {
      resolve = done;
    }),
  );
  await React.act(async () => root.render(<Harness />));
  generation.current++;
  await React.act(async () => {
    root.render(<Harness entries={[{ ...local, id: -91 }]} />);
    resolve(Response.json({ entry: remote }));
  });
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("-91");
});
it("keeps an optimistic stop ahead of an older server snapshot", async () => {
  request.mockResolvedValue(Response.json({ entry: remote }));
  await React.act(async () => root.render(<Harness />));
  await React.act(async () =>
    root.render(<Harness entries={[{ ...local, stop: "2026-01-01T01:00:00Z", duration: 3600 }]} />),
  );
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("none");
});
it("does not add current-entry polling requests on desktop", async () => {
  mobile = false;
  await React.act(async () => root.render(<Harness />));
  expect(request).not.toHaveBeenCalled();
});

it("distinguishes an unchecked current timer from a confirmed idle state", async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValue(new Promise<Response>(done => {resolve=done;}));
  await React.act(async () => root.render(<Harness />));
  expect(host.querySelector('[data-checking]')?.getAttribute('data-checking')).toBe("true");
  await React.act(async () => resolve(Response.json({entry:null})));
  expect(host.querySelector('[data-checking]')?.getAttribute('data-checking')).toBe("false");
});

it("restores the saved current timer while the network read remains pending", async () => {
  localStorage.setItem("toggl_session_token", "invented-cached-session");
  vi.stubGlobal("indexedDB", new IDBFactory());
  await writeTrackerCache(await trackerCacheScope(), "current", { entry: remote });
  request.mockReturnValue(new Promise(() => {}));
  await React.act(async () => root.render(<Harness />));
  await vi.waitFor(async () => {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("41");
  });
  expect(host.textContent).toContain("Example running entry");
});

it("replaces stale running history with the native database timer", async () => {
  request.mockResolvedValue(Response.json({ entry: { ...remote, id: 42 } }));
  await React.act(async () => root.render(<Harness entries={[local]} native />));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("42");
});
it("honors a confirmed idle native database over stale running history", async () => {
  request.mockResolvedValue(Response.json({ entry: null }));
  await React.act(async () => root.render(<Harness entries={[local]} native />));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("none");
});
it("protects an unsaved native timer switch until the originating write settles", async () => {
  request.mockResolvedValue(Response.json({ entry: remote }));
  await React.act(async () => root.render(<Harness entries={[{...local,id:-91}]} native pending />));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("-91");
});
it("applies a change-feed notification and ignores one from an earlier mutation", async () => {
  request.mockResolvedValue(Response.json({ entry: remote }));
  await React.act(async () => root.render(<Harness entries={[local]} native />));
  await React.act(async () => window.dispatchEvent(new CustomEvent("deeplog-tracking-current", { detail: { generation: 0, entry: { ...remote, id: 42 } } })));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("42");
  await React.act(async () => window.dispatchEvent(new CustomEvent("deeplog-tracking-current", { detail: { generation: -1, entry: remote } })));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("42");
});

it("does not let a delayed timer poll regress a newer change-feed revision", async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise<Response>(done => resolve = done));
  await React.act(async () => root.render(<Harness entries={[local]} native />));
  await React.act(async () => window.dispatchEvent(new CustomEvent("deeplog-tracking-current", { detail: { generation: 0, revision: "3", entry: { ...remote, id: 42 } } })));
  await React.act(async () => resolve(Response.json({ entry: remote, revision: "2" })));
  expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("42");
});

it.each([false, true])("refreshes the timer on each mobile return (native=%s)", async native => {
  vi.useFakeTimers();
  let visible = true;
  let changed: (() => void) | undefined;
  configureDeepLogFrontend({
    isTrackingVisible: () => visible,
    subscribeTrackingVisibility: listener => {
      changed = listener;
      return () => { changed = undefined; };
    },
  });
  try {
    request.mockImplementation(() => Promise.resolve(Response.json({ entry: remote })));
    await React.act(async () => root.render(<Harness native={native} />));
    expect(request).toHaveBeenCalledTimes(1);
    visible = false;
    changed?.();
    window.dispatchEvent(new Event("focus"));
    await React.act(async () => vi.advanceTimersByTimeAsync(100));
    expect(request).toHaveBeenCalledTimes(1);
    visible = true;
    changed?.();
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    await React.act(async () => vi.advanceTimersByTimeAsync(100));
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce(Response.json({ entry: null }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    await React.act(async () => vi.advanceTimersByTimeAsync(100));
    expect(request).toHaveBeenCalledTimes(3);
    expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("none");
  } finally {
    configureDeepLogFrontend({});
    vi.useRealTimers();
  }
});

it("checks again after a pre-resume timer request settles", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (response: Response) => void;
    request.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ entry: remote }));
    await React.act(async () => root.render(<Harness />));
    window.dispatchEvent(new Event("focus"));
    await React.act(async () => vi.advanceTimersByTimeAsync(100));
    expect(request).toHaveBeenCalledTimes(1);
    await React.act(async () => finish(Response.json({ entry: null })));
    await React.act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(request).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("41");
  } finally {
    vi.useRealTimers();
  }
});
