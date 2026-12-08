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
