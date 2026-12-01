// @vitest-environment jsdom
import * as React from "react";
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
function Harness({ entries = [] }: { entries?: TimeEntry[] }) {
  const state = useMobileCurrentEntry(
    entries,
    [{ id: 31, name: "Example project", color: "#123456" }],
    [{ id: 51, name: "Example tag" }],
    generation,
    "example-account",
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
  writeTrackerCache(await trackerCacheScope(), "current", { entry: remote });
  request.mockReturnValue(new Promise(() => {}));
  await React.act(async () => root.render(<Harness />));
  await vi.waitFor(async () => {
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector("[data-current]")?.getAttribute("data-current")).toBe("41");
  });
  expect(host.textContent).toContain("Example running entry");
});
