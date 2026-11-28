import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const sdk = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: sdk }) }));
import { nativeLogin, nativeToken } from "./native-auth";
const origin = "https://archive.example.com";
const email = "owner@example.com";
const id = "11111111-1111-4111-8111-111111111111";
const fetcher = vi.fn();
function request(body: unknown, requestOrigin?: string) {
  return new NextRequest(origin + "/api/collector/login", { method: "POST",
    headers: { "Content-Type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}) },
    body: JSON.stringify(body) });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_URL", "https://project.example.com");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "test-public-key");
  vi.stubEnv("APP_OWNER_EMAIL", email);
  vi.stubEnv("APP_OWNER_ID", id);
  vi.stubEnv("APP_AUTH_ORIGIN", origin);
  vi.stubEnv("DEV_SESSION_ID", "");
  vi.stubGlobal("fetch", fetcher);
  sdk.getUser.mockResolvedValue({ data: { user: { id, email, role: "authenticated", email_confirmed_at: "2026-01-01" } }, error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("native owner sign-in", () => {
  it("keeps unknown addresses away from the email provider", async () => {
    expect((await nativeLogin(request({ email: "other@example.com", challenge: "a".repeat(43) }))).status).toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects foreign browser origins before provider access", async () => {
    expect((await nativeLogin(request({ email, challenge: "a".repeat(43) }, "https://evil.example.com"))).status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uses existing-account PKCE and the fixed HTTPS callback", async () => {
    fetcher.mockResolvedValue(new Response("{}", { status: 200 }));
    const response = await nativeLogin(request({ email, challenge: "a".repeat(43) }));
    expect(response.status).toBe(200);
    const [url, init] = fetcher.mock.calls[0];
    expect(new URL(url).searchParams.get("redirect_to")).toBe(origin + "/auth/callback");
    expect(JSON.parse(init.body)).toMatchObject({ email, create_user: false, code_challenge_method: "s256" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("rejects malformed challenges without requesting email", async () => {
    expect((await nativeLogin(request({ email, challenge: "bad" }))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("validates the confirmed owner after PKCE exchange", async () => {
    fetcher.mockResolvedValue(new Response(JSON.stringify({ access_token: "test-access", refresh_token: "test-refresh", expires_in: 3600 })));
    const response = await nativeToken(request({ code: "example-code", verifier: "a".repeat(43) }));
    expect(response.status).toBe(200);
    expect(sdk.getUser).toHaveBeenCalledWith("test-access");
    expect(await response.json()).toMatchObject({ accessToken: "test-access", refreshToken: "test-refresh" });
  });
  it("never returns tokens belonging to another account", async () => {
    fetcher.mockResolvedValue(new Response(JSON.stringify({ access_token: "test-access", refresh_token: "test-refresh" })));
    sdk.getUser.mockResolvedValue({ data: { user: { id: "another-account", email, email_confirmed_at: "2026-01-01", role: "authenticated" } }, error: null });
    const response = await nativeToken(request({ refreshToken: "test-refresh" }));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("test-access");
  });
  it("sanitizes failed refresh responses", async () => {
    fetcher.mockResolvedValue(new Response("private-provider-detail", { status: 401 }));
    const response = await nativeToken(request({ refreshToken: "test-refresh" }));
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("private-provider-detail");
  });
});
