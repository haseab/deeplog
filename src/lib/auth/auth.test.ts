import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { AUTH_COOKIE, AUTH_DESTINATION_COOKIE, isOwner, ownerSettings, SESSION_MAX_AGE } from "./policy";

const sdk = vi.hoisted(() => ({
  signInWithOtp: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  getUser: vi.fn(),
  getClaims: vi.fn(),
  signOut: vi.fn(),
  options: undefined as unknown as {
    cookieOptions: Record<string, unknown>;
    cookies: {
      getAll: () => { name: string; value: string }[];
      setAll: (values: { name: string; value: string; options: Record<string, unknown> }[], headers: Record<string, string>) => void;
    };
  },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn((_url, _key, options) => {
    sdk.options = options;
    return { auth: sdk };
  }),
}));

import { POST as magicLink } from "@/app/api/auth/magic-link/route";
import { GET as callback } from "@/app/auth/callback/route";
import { GET as session } from "@/app/api/auth/session/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { middleware } from "@/middleware";

const origin = "https://archive.example.com";
const ownerId = "11111111-1111-4111-8111-111111111111";
const ownerEmail = "owner@example.com";
const claims = { sub: ownerId, email: ownerEmail, role: "authenticated", is_anonymous: false };

function request(path: string, body?: unknown, requestOrigin: string | null = origin) {
  const headers = new Headers();
  if (requestOrigin) headers.set("Origin", requestOrigin);
  headers.set("Cookie", AUTH_COOKIE + "=old-cookie; " + AUTH_COOKIE + "-code-verifier=test-verifier");
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return new NextRequest(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_URL", "https://project.example.com");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "public-test-key");
  vi.stubEnv("APP_OWNER_EMAIL", ownerEmail);
  vi.stubEnv("APP_OWNER_ID", ownerId);
  vi.stubEnv("APP_AUTH_ORIGIN", origin);
  vi.stubEnv("DEV_SESSION_ID", "");
  sdk.signInWithOtp.mockResolvedValue({ error: null });
  sdk.exchangeCodeForSession.mockResolvedValue({ error: null });
  sdk.getUser.mockResolvedValue({ data: { user: { id: ownerId, email: ownerEmail, role: "authenticated", email_confirmed_at: "2026-01-01", is_anonymous: false } }, error: null });
  sdk.getClaims.mockResolvedValue({ data: { claims }, error: null });
  sdk.signOut.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("owner policy", () => {
  it("requires both signed identity fields and an authenticated non-anonymous role", () => {
    const settings = ownerSettings();
    expect(isOwner(claims, settings)).toBe(true);
    for (const overrides of [
      { sub: "another-account" }, { email: "other@example.com" },
      { role: "anon" }, { is_anonymous: true }, { email: undefined },
    ]) expect(isOwner({ ...claims, ...overrides }, settings)).toBe(false);
  });
  it("compares the exact normalized email rather than its domain", () => {
    expect(isOwner({ ...claims, email: " OWNER@EXAMPLE.COM " }, ownerSettings())).toBe(true);
    expect(isOwner({ ...claims, email: "owner+other@example.com" }, ownerSettings())).toBe(false);
  });
  it("fails closed without an owner ID", async () => {
    vi.stubEnv("APP_OWNER_ID", "");
    expect((await session(request("/api/auth/session"))).status).toBe(503);
  });
  it("requires an explicit HTTPS origin", () => {
    vi.stubEnv("APP_AUTH_ORIGIN", "http://archive.example.com");
    expect(() => ownerSettings()).toThrow();
  });
  it("uses only the launcher's explicit origin in a development session", () => {
    vi.stubEnv("DEV_SESSION_ID", "preview-example");
    vi.stubEnv("APP_ORIGIN", "https://preview.example.com");
    expect(ownerSettings().origin).toBe("https://preview.example.com");
  });
});

describe("magic links", () => {
  it("does not contact the provider for an unapproved address", async () => {
    const response = await magicLink(request("/api/auth/magic-link", { email: "other@example.com" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(sdk.signInWithOtp).not.toHaveBeenCalled();
  });
  it.each([null, "https://evil.example.com"])("rejects missing or foreign Origin: %s", async value => {
    expect((await magicLink(request("/api/auth/magic-link", { email: ownerEmail }, value))).status).toBe(403);
    expect(sdk.signInWithOtp).not.toHaveBeenCalled();
  });
  it("requests only an existing owner account using a fixed trusted callback", async () => {
    const response = await magicLink(request("/api/auth/magic-link?next=https://evil.example.com", { email: " OWNER@EXAMPLE.COM " }));
    expect(response.status).toBe(200);
    expect(sdk.signInWithOtp).toHaveBeenCalledWith({
      email: ownerEmail, options: { shouldCreateUser: false, emailRedirectTo: origin + "/auth/callback" },
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each(["", "invalid", "a".repeat(2000)])("rejects invalid or oversized input", async email => {
    expect((await magicLink(request("/api/auth/magic-link", { email }))).status).toBe(400);
    expect(sdk.signInWithOtp).not.toHaveBeenCalled();
  });
  it("reports a provider throttle without returning provider internals", async () => {
    sdk.signInWithOtp.mockResolvedValue({ error: { status: 429, message: "internal-detail" } });
    const response = await magicLink(request("/api/auth/magic-link", { email: ownerEmail }));
    expect(response.status).toBe(429);
    expect(await response.text()).not.toContain("internal-detail");
  });
});

describe("callback", () => {
  beforeEach(() => sdk.getClaims.mockResolvedValue({ data: null, error: null }));

  it("keeps an existing owner signed in when an old email link is reopened", async () => {
    sdk.getClaims.mockResolvedValue({ data: { claims }, error: null });
    const response = await callback(request("/auth/callback?code=already-used"));
    expect(response.headers.get("location")).toBe(origin + "/pendant");
    expect(sdk.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(response.cookies.get(AUTH_COOKIE)).toBeUndefined();
  });

  it("hands native codes back without exchanging another device's verifier", async () => {
    const request = new NextRequest(origin + "/auth/callback?code=" + encodeURIComponent('code"><script>'));
    const response = await callback(request);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("deeplog-pendant://auth?code=code%22%3E%3Cscript%3E");
    expect(html).not.toContain('<script>');
    expect(sdk.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("exchanges the PKCE code and verifies the actual user before access", async () => {
    const response = await callback(request("/auth/callback?code=one-time-code&next=https://evil.example.com"));
    expect(sdk.exchangeCodeForSession).toHaveBeenCalledWith("one-time-code");
    expect(sdk.getUser).toHaveBeenCalledOnce();
    expect(response.headers.get("location")).toBe(origin + "/pendant");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each(["/auth/callback", "/auth/callback?error=expired"])("rejects missing codes", async path => {
    const response = await callback(request(path));
    expect(response.headers.get("location")).toBe(origin + "/login?error=link");
    expect(sdk.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(response.cookies.get(AUTH_COOKIE)?.value).toBe("");
  });
  it("clears any staged session if another account was exchanged", async () => {
    sdk.getUser.mockResolvedValue({ data: { user: { id: "another-account", email: ownerEmail, role: "authenticated", email_confirmed_at: "2026-01-01" } }, error: null });
    const response = await callback(request("/auth/callback?code=other-code"));
    expect(response.headers.get("location")).toBe(origin + "/login?error=link");
    expect(response.cookies.get(AUTH_COOKIE)?.maxAge).toBe(0);
  });
  it("rejects unconfirmed owner email", async () => {
    sdk.getUser.mockResolvedValue({ data: { user: { id: ownerId, email: ownerEmail, role: "authenticated", email_confirmed_at: null } }, error: null });
    expect((await callback(request("/auth/callback?code=code"))).headers.get("location")).toContain("/login?error=link");
  });
  it("handles expired/used codes without exposing errors", async () => {
    sdk.exchangeCodeForSession.mockResolvedValue({ error: { message: "provider detail" } });
    const response = await callback(request("/auth/callback?code=expired"));
    expect(response.headers.get("location")).toContain("/login?error=link");
    expect(sdk.getUser).not.toHaveBeenCalled();
  });
});

describe("session verification and refresh", () => {
  it("returns no tokens or user details", async () => {
    const response = await session(request("/api/auth/session"));
    expect(await response.json()).toEqual({ authenticated: true });
    expect(sdk.getClaims).toHaveBeenCalledOnce();
  });
  it("writes refreshed tokens as long-lived HttpOnly secure cookies", async () => {
    sdk.getClaims.mockImplementationOnce(async () => {
      sdk.options.cookies.setAll([{ name: AUTH_COOKIE, value: "refreshed-test-cookie", options: { maxAge: SESSION_MAX_AGE } }], { "Expires": "0" });
      return { data: { claims }, error: null };
    });
    const response = await session(request("/api/auth/session"));
    const cookie = response.cookies.get(AUTH_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE });
    expect(sdk.options.cookieOptions).toMatchObject({ httpOnly: true, maxAge: SESSION_MAX_AGE });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("forwards refreshed cookies to downstream handlers", async () => {
    sdk.getClaims.mockImplementationOnce(async () => {
      sdk.options.cookies.setAll([{ name: AUTH_COOKIE, value: "fresh-cookie", options: {} }], {});
      return { data: { claims }, error: null };
    });
    const response = await middleware(request("/pendant"));
    expect(response.headers.get("x-middleware-request-cookie")).toContain("fresh-cookie");
    expect(response.cookies.get(AUTH_COOKIE)?.value).toBe("fresh-cookie");
  });
  it("rejects a signed-in account with another ID", async () => {
    sdk.getClaims.mockResolvedValue({ data: { claims: { ...claims, sub: "another-account" } }, error: null });
    expect((await session(request("/api/auth/session"))).status).toBe(401);
    expect((await middleware(request("/api/archive/lifelogs"))).status).toBe(401);
    expect((await middleware(request("/pendant"))).headers.get("location")).toBe(origin + "/login?app=pendant");
  });
  it.each([
    new Error("connection unavailable"),
    new AuthRetryableFetchError("temporary provider failure", 503),
    new AuthApiError("throttled", 429, "over_request_rate_limit"),
    new AuthApiError("temporary provider failure", 500, "unexpected_failure"),
  ])("denies access without deleting cookies when verification is temporarily unavailable: %s", async error => {
    sdk.getClaims.mockResolvedValue({ data: null, error });
    for (const response of [
      await session(request("/api/auth/session")),
      await middleware(request("/pendant")),
      await middleware(request("/api/archive/lifelogs")),
      await middleware(request("/login")),
    ]) {
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(response.headers.get("location")).toBeNull();
      expect(response.cookies.getAll()).toEqual([]);
      expect(await response.text()).not.toContain(error.message);
    }
  });

  it("preserves the session after a thrown connection failure", async () => {
    sdk.getClaims.mockRejectedValue(new TypeError("fetch failed"));
    const response = await session(request("/api/auth/session"));
    expect(response.status).toBe(503);
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("clears a revoked session while retaining an in-progress sign-in verifier", async () => {
    sdk.getClaims.mockResolvedValue({ data: null, error: new AuthApiError("revoked", 400, "refresh_token_not_found") });
    const response = await session(request("/api/auth/session"));
    expect(response.status).toBe(401);
    expect(response.cookies.get(AUTH_COOKIE)?.maxAge).toBe(0);
    expect(response.cookies.get(AUTH_COOKIE + "-code-verifier")).toBeUndefined();
  });

  it("redirects a signed-in owner away from the login form", async () => {
    const response = await middleware(request("/login"));
    expect(response.headers.get("location")).toBe(origin + "/");
    expect(response.cookies.get(AUTH_COOKIE)).toBeUndefined();
  });

  it("allows the login form without destroying a pending magic link", async () => {
    sdk.getClaims.mockResolvedValue({ data: null, error: new AuthSessionMissingError() });
    const response = await middleware(new NextRequest(origin + "/login", {
      headers: { cookie: AUTH_COOKIE + "-code-verifier=pending-verifier" },
    }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.cookies.get(AUTH_COOKIE + "-code-verifier")).toBeUndefined();
    expect(response.headers.get("x-middleware-request-cookie")).toContain("pending-verifier");
  });
});

describe("logout", () => {
  it("revokes only this session and deletes cookies", async () => {
    const response = await logout(request("/api/auth/logout", {}));
    expect(sdk.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(response.cookies.get(AUTH_COOKIE)?.maxAge).toBe(0);
  });
  it("rejects cross-origin logout", async () => {
    expect((await logout(request("/api/auth/logout", {}, "https://evil.example.com"))).status).toBe(403);
    expect(sdk.signOut).not.toHaveBeenCalled();
  });
});

it("remembers only a fixed web login destination without changing the provider callback", async () => {
  const response = await magicLink(request("/api/auth/magic-link", {email: ownerEmail, destination: "tracking"}));
  expect(response.cookies.get(AUTH_DESTINATION_COOKIE)).toMatchObject({value:"tracking",httpOnly:true,secure:true});
  const link = request("/auth/callback?code=example-code");
  link.cookies.set(AUTH_DESTINATION_COOKIE,"tracking");
  sdk.getClaims.mockResolvedValue({data:null,error:null});
  const result = await callback(link);
  expect(result.headers.get("location")).toBe(origin + "/");
  expect(result.cookies.get(AUTH_DESTINATION_COOKIE)?.maxAge).toBe(0);
});
it("keeps Pendant destinations fixed and rejects arbitrary redirect cookie values", async () => {
  const link=request("/auth/callback?code=example-code");link.cookies.set(AUTH_DESTINATION_COOKIE,"https://evil.example.com");
  const result=await callback(link);expect(result.headers.get("location")).toBe(origin+"/pendant");
  expect((await middleware(request("/login?app=pendant"))).headers.get("location")).toBe(origin+"/pendant");
});


it("preserves an archive interval through login, magic link and callback", async () => {
 const destination = "/pendant?" + new URLSearchParams({q:"Example range",from:"2026-01-01T10:00:00.000Z",to:"2026-01-01T11:00:00.000Z"});
 sdk.getClaims.mockResolvedValue({data:null,error:null});
 const redirect = await middleware(request(destination));
 const login = new URL(redirect.headers.get("location")!);
 expect(login.pathname).toBe("/login"); expect(login.searchParams.get("next")).toBe(destination);
 const sent = await magicLink(request("/api/auth/magic-link", {email:ownerEmail,destination:"pendant",next:login.searchParams.get("next")}));
 const link = request("/auth/callback?code=example-code");
 link.cookies.set(AUTH_DESTINATION_COOKIE,sent.cookies.get(AUTH_DESTINATION_COOKIE)!.value);
 expect((await callback(link)).headers.get("location")).toBe(origin+destination);
 sdk.getClaims.mockResolvedValue({data:{claims},error:null});
 expect((await middleware(request(login.pathname+login.search))).headers.get("location")).toBe(origin+destination);
});
it.each(["https://evil.example/pendant","//evil.example/pendant","/auth/callback?code=bad","/pendant/../../login","/\\evil.example/pendant"])("rejects unsafe login return destinations: %s", async next => {
 const response = await magicLink(request("/api/auth/magic-link", {email:ownerEmail,destination:"pendant",next}));
 expect(response.cookies.get(AUTH_DESTINATION_COOKIE)?.value).toBe("/pendant");
 const login = "/login?" + new URLSearchParams({app:"pendant",next});
 expect((await middleware(request(login))).headers.get("location")).toBe(origin+"/pendant");
});
