// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ request: vi.fn(), subscribe: vi.fn(), close: vi.fn(), notify: undefined as undefined | ((event: {state?: string; revision?: string}) => void) }));
vi.mock("@/lib/api-fetch", () => ({ apiFetch: mock.request }));
vi.mock("@/lib/sync-diagnostics", () => ({ recordSyncDiagnostic: vi.fn() }));
vi.mock("@/lib/tracking-notifications", () => ({ subscribeTrackingNotifications: mock.subscribe }));
import { baseline, observeEntries, runningBaseline, selectBaselineAccount } from "@/lib/device-sync/local";
import { useTrackingChanges } from "./use-tracking-changes";
const generation = { current: 0 }, revision = { current: "1" as string | null };
let root: ReturnType<typeof createRoot>, host: HTMLDivElement;
const apply = vi.fn(), reset = vi.fn();
const delta = (version: string) => ({ revision: version, timeEntries: [], removed: [], current: null, projects: null, tags: null, hasMoreChanges: false });
function Harness() {
  const state = useTrackingChanges({ enabled: true, account: "example-account", from: "2026-01-01", to: "2026-01-02", timeZone: "UTC", generation, revision, apply, reset });
  return <div>{state}</div>;
}
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(document,"visibilityState",{ configurable:true,value:"visible" });
  Object.defineProperty(navigator,"onLine",{ configurable:true,value:true });
  mock.request.mockReset().mockImplementation(() => Promise.resolve(Response.json({revision:"1"})));
  mock.close.mockReset();mock.subscribe.mockReset().mockImplementation(listener=>{mock.notify=listener;return mock.close;});
  apply.mockReset();reset.mockReset();generation.current=0;revision.current="1";
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();});
const tick=async(ms=0)=>{await React.act(async()=>vi.advanceTimersByTimeAsync(ms));};
const launch=async()=>{await React.act(async()=>root.render(<Harness/>));await tick();};
const notify=async(event:{state?:string;revision?:string})=>{await React.act(async()=>mock.notify?.(event));};
it("makes revision-only recovery checks once a minute while push is connected",async()=>{
  await launch();await notify({state:"connected"});await tick(100);
  mock.request.mockClear();
  await tick(59999);expect(mock.request).not.toHaveBeenCalled();
  await tick(1);expect(mock.request).toHaveBeenCalledOnce();
  expect(mock.request.mock.calls[0][0]).toBe("/api/tracking/revision");expect(apply).not.toHaveBeenCalled();
});
it("coalesces revision notifications into one delta fetch, without a preliminary revision query",async()=>{
  await launch();mock.request.mockClear();mock.request.mockResolvedValue(Response.json(delta("4")));
  await notify({state:"connected",revision:"2"});await notify({state:"connected",revision:"3"});await notify({state:"connected",revision:"4"});
  await tick(100);expect(mock.request).toHaveBeenCalledOnce();
  expect(mock.request.mock.calls[0][0]).toContain("/api/tracking/changes?");
  expect(mock.request.mock.calls[0][0]).not.toContain("wait=");expect(revision.current).toBe("4");
  await notify({revision:"3"});await tick(1000);expect(mock.request).toHaveBeenCalledOnce();
});
it("fetches changed entries after a missed notification on return to the app",async()=>{
  await launch();mock.request.mockResolvedValueOnce(Response.json({revision:"2"})).mockResolvedValueOnce(Response.json(delta("2")));
  await React.act(async()=>window.dispatchEvent(new Event("focus")));await tick();
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({revision:"2"}));expect(revision.current).toBe("2");
});
it("discards a delta overtaken by a local mutation without advancing its cursor",async()=>{
  await launch();let resolve!:(value:Response)=>void;mock.request.mockReturnValueOnce(new Promise<Response>(done=>resolve=done));
  await notify({revision:"2"});await tick(100);generation.current++;
  await React.act(async()=>resolve(Response.json({
    ...delta("2"), timeEntries: [{ id: 73, start: "2026-01-01T09:00:00Z", stop: "2026-01-01T10:00:00Z" }],
  })));
  expect(baseline(73)).toBeNull();
  expect(apply).not.toHaveBeenCalled();expect(revision.current).toBe("1");
});
it("does not regress a cursor advanced by a manual refresh",async()=>{
  await launch();let resolve!:(value:Response)=>void;mock.request.mockReturnValueOnce(new Promise<Response>(done=>resolve=done));
  await notify({revision:"2"});await tick(100);revision.current="3";
  await React.act(async()=>resolve(Response.json(delta("2"))));expect(apply).not.toHaveBeenCalled();expect(revision.current).toBe("3");
});
it("releases push while hidden, does no hidden database reads, and catches up on visibility",async()=>{
  await launch();mock.request.mockClear();Object.defineProperty(document,"visibilityState",{configurable:true,value:"hidden"});
  await React.act(async()=>document.dispatchEvent(new Event("visibilitychange")));await tick(60000);
  expect(mock.close).toHaveBeenCalledOnce();expect(mock.request).not.toHaveBeenCalled();
  Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
  await React.act(async()=>document.dispatchEvent(new Event("visibilitychange")));await tick();expect(mock.request).toHaveBeenCalledOnce();
});
it("uses five-second revision recovery during a push outage, backing off failed reads",async()=>{
  await launch();await notify({state:"degraded"});mock.request.mockClear();await tick(4999);expect(mock.request).not.toHaveBeenCalled();
  mock.request.mockRejectedValueOnce(Error("Offline transport"));await tick(1);expect(host.textContent).toBe("error");
  await tick(4999);expect(mock.request).toHaveBeenCalledOnce();await tick(1);expect(mock.request).toHaveBeenCalledTimes(2);
});

it("checks for changes on a cached page restore without waiting for polling", async () => {
  await launch();
  mock.request.mockClear();
  mock.request.mockResolvedValueOnce(Response.json({ revision: "2" }))
    .mockResolvedValueOnce(Response.json(delta("2")));
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  await tick();
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenCalledWith(delta("2"));
});

it("uses the stopped time from a live switch for the next edit", async () => {
  selectBaselineAccount("example-account");
  const first = { id: 41, start: "2026-01-01T10:00:00.125Z", stop: null, duration: -1 };
  const boundary = "2026-01-01T11:00:00.375Z";
  const current = { ...first, id: 42, start: boundary };
  try {
    observeEntries([first]);
    await launch();
    mock.request.mockResolvedValueOnce(Response.json({
      ...delta("2"), current,
      timeEntries: [current, { ...first, stop: boundary, duration: 3600 }],
    }));
    await notify({ revision: "2" });
    await tick(100);
    expect(apply).toHaveBeenCalledOnce();
    expect(baseline(first.id)?.stop).toBe(boundary);
    expect(runningBaseline()?.id).toBe(current.id);
  } finally {
    selectBaselineAccount("");
  }
});
