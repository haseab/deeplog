// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { useLocalRecentTimers } from "./use-local-recent-timers";
import { getRecentTimers, incrementTimerUsage, resetRecentTimerRanking } from "@/lib/recent-timers-cache";

let root: ReturnType<typeof createRoot>, host: HTMLDivElement;
const sample = { id: 1, description: "Example activity", projectId: 2, tagIds: [], usageCount: 5 };
function App({ account = "11:22" }: { account?: string }) { useLocalRecentTimers(account); return null; }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw Error("Local suggestions must not request sync"); }));
  localStorage.clear(); sessionStorage.clear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await React.act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
it("preserves legacy suggestions and rankings locally with no network exchange", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([sample]));
  await React.act(async () => root.render(<App />));
  expect(getRecentTimers()).toEqual([sample]);
  incrementTimerUsage(sample.description, sample.projectId, sample.tagIds);
  expect(getRecentTimers()[0].usageCount).toBe(6);
  resetRecentTimerRanking(sample.description, sample.projectId, sample.tagIds);
  expect(getRecentTimers()[0].usageCount).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});
it("keeps different accounts' histories separate and preserves an existing scoped cache", async () => {
  localStorage.setItem("deeplog_recent_timers", JSON.stringify([sample]));
  localStorage.setItem("deeplog_recent_timers:11:22", JSON.stringify([{ ...sample, usageCount: 9 }]));
  await React.act(async () => root.render(<App />));
  expect(getRecentTimers()[0].usageCount).toBe(9);
  await React.act(async () => root.render(<App account="33:44" />));
  expect(getRecentTimers()).toEqual([]);
  await React.act(async () => root.render(<App />));
  expect(getRecentTimers()[0].usageCount).toBe(9);
});
it("removes retired pairing material without clearing suggestions, drafts or credentials", async () => {
  localStorage.setItem("deeplog_recent_timers:11:22", JSON.stringify([sample]));
  const retired = ["deeplog_private_recent_v1:11:22:pair", "deeplog_private_recent_v1:11:22:document", "deeplog_private_recent_v1:33:44:wire", "deeplog_recent_sync_v1:11:22:operation:example", "deeplog_recent_sync_status:11:22", "deeplog_private_actor_v1", "deeplog_recent_device_v1"];
  for (const key of retired) localStorage.setItem(key, "example-retired-value");
  sessionStorage.setItem("deeplog_pending_private_pair", "example-pair");
  localStorage.setItem("toggl_session_token", "example-session");
  localStorage.setItem("example-draft", "Example draft");
  await React.act(async () => root.render(<App />));
  for (const key of retired) expect(localStorage.getItem(key)).toBeNull();
  expect(sessionStorage.getItem("deeplog_pending_private_pair")).toBeNull();
  expect(localStorage.getItem("toggl_session_token")).toBe("example-session");
  expect(localStorage.getItem("example-draft")).toBe("Example draft");
  expect(getRecentTimers()).toEqual([sample]);
  expect(fetch).not.toHaveBeenCalled();
});
