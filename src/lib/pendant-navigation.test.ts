import { afterEach, expect, it, vi } from "vitest";
import { configureDeepLogFrontend, openPendant } from "./frontend-runtime";

afterEach(() => { configureDeepLogFrontend({}); vi.unstubAllGlobals(); });

it("lets the embedded host open Pendant with the complete selected query", () => {
  const open = vi.fn();
  vi.stubGlobal("window", { open });
  const embedded = vi.fn();
  configureDeepLogFrontend({ openPendant: embedded });
  const url = "/pendant?q=2026-01-01%20from%2010%3A00%20to%2011%3A00";
  openPendant(url);
  expect(embedded).toHaveBeenCalledWith(url);
  expect(open).not.toHaveBeenCalled();
});

it("preserves the standalone website's new-tab behavior", () => {
  const open = vi.fn();
  vi.stubGlobal("window", { open });
  openPendant("/pendant?q=today");
  expect(open).toHaveBeenCalledWith("/pendant?q=today", "_blank");
});

// Exercise the actual table branch to prevent the old local-key gate returning.
it("opens the selected entry without a local Limitless key", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../components/time-tracker-table.tsx", import.meta.url), "utf8");
  const branch = source.slice(source.indexOf("      // Cmd+P:"), source.indexOf("      // Cmd+Period:"));
  const embedded = vi.fn();
  configureDeepLogFrontend({ openPendant: embedded });
  const entry = { start: "2026-01-01T10:00:00Z", stop: "2026-01-01T11:00:00Z" };
  const { transpile } = await import("typescript");
  const run = new Function("e", "isInInput", "selectedCell", "getSelectedCellEntry", "formatDateInTimeZone", "formatTimeInTimeZone", "formatDateTimeInTimeZone", "timeZone", "openPendant", transpile(branch));
  const event = { code: "KeyP", key: "p", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const invoke = (input = false, selected: object | null = {}) => run(event, input, selected, () => entry, () => "2026-01-01", () => "10am", () => "", "UTC", openPendant);
  invoke();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(embedded).toHaveBeenCalledWith(expect.stringContaining("/pendant?q="));
  embedded.mockClear();
  invoke(true); invoke(false, null);
  event.altKey = true; invoke();
  expect(embedded).not.toHaveBeenCalled();
});
