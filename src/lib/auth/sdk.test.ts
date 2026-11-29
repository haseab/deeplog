import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { authContext } from "./server";
import { AUTH_COOKIE, SESSION_MAX_AGE } from "./policy";
import { GET as sessionStatus } from "@/app/api/auth/session/route";

const origin = "https://archive.example.com";
const provider = "https://auth.example.com";
const ownerId = "22222222-2222-4222-8222-222222222222";
const user = { id: ownerId, email: "owner@example.com", role: "authenticated", aud: "authenticated", email_confirmed_at: "2026-01-01" };
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicKey = { ...keys.publicKey.export({ format: "jwk" }), kid: "generated-test-key", alg: "ES256", use: "sig" };

function token(expiresAt: number) {
  const header = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT", kid: publicKey.kid })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: ownerId, email: user.email, role: "authenticated", aud: "authenticated", iss: provider + "/auth/v1", iat: expiresAt - 3600, exp: expiresAt })).toString("base64url");
  const input = header + "." + payload;
  return input + "." + sign("sha256", Buffer.from(input), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", provider);
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "public-test-key");
  vi.stubEnv("APP_OWNER_EMAIL", user.email);
  vi.stubEnv("APP_OWNER_ID", ownerId);
  vi.stubEnv("APP_AUTH_ORIGIN", origin);
  vi.stubEnv("DEV_SESSION_ID", "");
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("refreshes an expired session through the real SDK and persists the replacement securely", async () => {
  const now = Math.floor(Date.now() / 1000);
  const freshAccess = token(now + 3600);
  let refreshCalls = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/token?grant_type=refresh_token")) {
      refreshCalls++;
      expect(JSON.parse(String(init?.body))).toMatchObject({ refresh_token: "expired-session-refresh-token" });
      return Response.json({ access_token: freshAccess, refresh_token: "replacement-refresh-token", expires_in: 3600, token_type: "bearer", user });
    }
    if (url.endsWith("/.well-known/jwks.json")) return Response.json({ keys: [publicKey] });
    throw new Error("Unexpected provider request in refresh test");
  }));
  const old = { access_token: token(now - 300), refresh_token: "expired-session-refresh-token", expires_at: now - 300, token_type: "bearer", user };
  const encoded = "base64-" + Buffer.from(JSON.stringify(old)).toString("base64url");
  const context = authContext(new NextRequest(origin + "/api/auth/session", { headers: { cookie: AUTH_COOKIE + "=" + encoded } }));
  const { data, error } = await context.supabase.auth.getClaims();
  expect(error).toBeNull();
  expect(data?.claims.sub).toBe(ownerId);
  expect(refreshCalls).toBe(1);
  const response = context.finish(NextResponse.json({ ok: true }));
  const cookie = response.cookies.get(AUTH_COOKIE);
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", maxAge: SESSION_MAX_AGE });
  const stored = JSON.parse(Buffer.from(cookie!.value.slice(7), "base64url").toString());
  expect(stored.refresh_token).toBe("replacement-refresh-token");
  expect(response.headers.get("cache-control")).toContain("no-store");
});

it("uses PKCE and an HttpOnly verifier cookie with the real passwordless SDK", async () => {
  let calls = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe("/auth/v1/otp");
    expect(url.searchParams.get("redirect_to")).toBe(origin + "/auth/callback");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ email: user.email, create_user: false, code_challenge_method: "s256" });
    expect(body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    calls++;
    return Response.json({});
  }));
  const context = authContext(new NextRequest(origin + "/api/auth/magic-link"));
  const { error } = await context.supabase.auth.signInWithOtp({
    email: user.email,
    options: { shouldCreateUser: false, emailRedirectTo: origin + "/auth/callback" },
  });
  expect(error).toBeNull();
  expect(calls).toBe(1);
  const response = context.finish(NextResponse.json({ ok: true }));
  expect(response.cookies.get(AUTH_COOKIE + "-code-verifier")).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax" });
});

it("recovers an expired session after a provider outage without another sign-in", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const now = Math.floor(Date.now() / 1000);
  let available = false;
  let successfulRefreshes = 0;
  const freshAccess = token(now + 3600);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/token?grant_type=refresh_token")) {
      if (!available) return Response.json({ message: "temporarily unavailable" }, { status: 503 });
      successfulRefreshes++;
      return Response.json({
        access_token: freshAccess, refresh_token: "recovered-refresh-token",
        expires_in: 3600, token_type: "bearer", user,
      });
    }
    if (url.endsWith("/.well-known/jwks.json")) return Response.json({ keys: [publicKey] });
    throw new Error("Unexpected provider request");
  }));
  const old = {
    access_token: token(now - 300), refresh_token: "recoverable-refresh-token",
    expires_at: now - 300, token_type: "bearer", user,
  };
  const cookie = AUTH_COOKIE + "=base64-" + Buffer.from(JSON.stringify(old)).toString("base64url");
  const request = () => new NextRequest(origin + "/api/auth/session", { headers: { cookie } });
  const pending = sessionStatus(request());
  await vi.advanceTimersByTimeAsync(60000);
  const unavailable = await pending;
  expect(unavailable.status).toBe(503);
  expect(unavailable.cookies.getAll()).toEqual([]);

  available = true;
  const recovered = await sessionStatus(request());
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toEqual({ authenticated: true });
  expect(successfulRefreshes).toBe(1);
  expect(recovered.cookies.get(AUTH_COOKIE)).toMatchObject({
    httpOnly: true, secure: true, maxAge: SESSION_MAX_AGE,
  });
}, 20000);
