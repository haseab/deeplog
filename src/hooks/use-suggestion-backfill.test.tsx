// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const page = vi.hoisted(() => vi.fn());
vi.mock("@/lib/recent-suggestion-backfill", () => ({ backfillRecentSuggestions: page, BACKFILL_PAGE_DELAY: 15_000 }));
import { useLocalRecentTimers } from "./use-local-recent-timers";
let root: ReturnType<typeof createRoot>, host: HTMLDivElement;
function App({ enabled = true }: { enabled?: boolean }) { useLocalRecentTimers("11:22", enabled); return null; }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  localStorage.clear(); sessionStorage.clear(); page.mockReset(); page.mockResolvedValue(null);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await React.act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("delays initial work and spaces pages without blocking rendering", async () => {
  page.mockResolvedValueOnce(15_000).mockResolvedValue(null);
  await React.act(async () => root.render(<App />));
  expect(page).not.toHaveBeenCalled();
  await React.act(async () => vi.advanceTimersByTimeAsync(15_000)); expect(page).toHaveBeenCalledTimes(1);
  await React.act(async () => vi.advanceTimersByTimeAsync(14_999)); expect(page).toHaveBeenCalledTimes(1);
  await React.act(async () => vi.advanceTimersByTimeAsync(1)); expect(page).toHaveBeenCalledTimes(2);
});
it("pauses while locked and aborts active work when the component is removed", async () => {
  await React.act(async () => root.render(<App enabled={false} />));
  await React.act(async () => vi.advanceTimersByTimeAsync(30_000)); expect(page).not.toHaveBeenCalled();
  page.mockImplementation(() => new Promise(() => {}));
  await React.act(async () => root.render(<App />));
  await React.act(async () => vi.advanceTimersByTimeAsync(15_000));
  const signal = page.mock.calls[0][1] as AbortSignal;
  expect(signal.aborted).toBe(false);
  await React.act(async () => root.render(<App enabled={false} />));
  expect(signal.aborted).toBe(true);
});
