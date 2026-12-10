import { afterEach, expect, it, vi } from "vitest";
import { configureDeepLogFrontend } from "./frontend-runtime";
import { verifyAutomationAccess } from "./automation-access";

afterEach(() => { configureDeepLogFrontend({}); vi.unstubAllGlobals(); });
it("accepts only a verified owner session on the website", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ authenticated: true })));
  vi.stubGlobal("fetch", fetch);
  expect(await verifyAutomationAccess()).toBe(true);
  expect(fetch).toHaveBeenCalledWith("/api/auth/session", expect.objectContaining({ credentials: "same-origin", cache: "no-store" }));
});
it.each([
  new Response(JSON.stringify({ authenticated: false }), { status: 401 }),
  new Response(JSON.stringify({ authenticated: true }), { status: 503 }),
  new Response(JSON.stringify({ authenticated: "true" })),
  new Response("invalid json"),
])("does not unlock for failed or malformed verification", async response => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  expect(await verifyAutomationAccess()).toBe(false);
});
it("denies access during a network failure", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  expect(await verifyAutomationAccess()).toBe(false);
});
it("uses the authenticated host without calling a website endpoint", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  configureDeepLogFrontend({ verifyAutomationAccess: async () => true });
  expect(await verifyAutomationAccess()).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  configureDeepLogFrontend({ verifyAutomationAccess: async () => false });
  expect(await verifyAutomationAccess()).toBe(false);
});
