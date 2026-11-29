import { afterEach, expect, it, vi } from "vitest";
import { configureDeepLogFrontend, deepLogFrontendHost, useFrontendConnection } from "./frontend-runtime";
import { openBbAnalytics } from "./bb-analytics";
afterEach(() => configureDeepLogFrontend({}));
it("keeps standalone behavior inactive until an embedded host supplies adapters", () => {
  expect(deepLogFrontendHost()).toEqual({});
  expect(useFrontendConnection(true).active).toBe(false);
});
it("uses a host analytics callback without opening a website popup", async () => {
  const openAnalytics = vi.fn(async () => {});
  configureDeepLogFrontend({ openAnalytics });
  const entry = { start: "2026-01-01T00:00:00Z", stop: "2026-01-01T00:01:00Z" };
  await openBbAnalytics(entry);
  expect(openAnalytics).toHaveBeenCalledWith(entry);
});
