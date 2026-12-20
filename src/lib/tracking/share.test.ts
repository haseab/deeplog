import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST, GET } from "@/app/api/viewer/route";
import { GET as list, POST as create, PATCH as replace, DELETE as revoke } from "@/app/api/tracking/shares/route";
import { shareHash, shareSecret } from "./share";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ rpc }) }));
const origin = "https://example.com";
const invite = shareSecret();
const request = (method: string, cookie = "", site = origin) => new NextRequest(origin + "/api/viewer", {
  method, headers: { origin: site, cookie },
  body: method === "GET" ? undefined : JSON.stringify({ invite }),
});

beforeEach(() => {
  vi.stubEnv("APP_AUTH_ORIGIN", origin);
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("APP_OWNER_ID", "owner");
  vi.stubEnv("APP_OWNER_EMAIL", "owner@example.com");
  vi.stubEnv("SUPABASE_URL", origin);
  vi.stubEnv("SUPABASE_SECRET_KEY", shareSecret());
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", shareSecret());
});
afterEach(() => { vi.unstubAllEnvs(); rpc.mockReset(); });

it("checks origin and never treats invitations as owner access", async () => {
  expect((await POST(request("POST", "", "https://other.example"))).status).toBe(403);
  expect((await GET(request("GET"))).status).toBe(401);
  const cookie = "__Secure-dl-viewer=" + invite;
  for (const [method, handler] of [["GET", list], ["POST", create], ["PATCH", replace], ["DELETE", revoke]] as const) {
    expect((await handler(request(method, cookie))).status).toBe(401);
  }
  expect(rpc).not.toHaveBeenCalled();
});

it("exchanges the invitation for a distinct scoped cookie with the owner's cutoff", async () => {
  const expires = new Date(Date.now() + 3600000);
  rpc.mockResolvedValueOnce({ data: expires.toISOString() });
  const result = await POST(request("POST"));
  const header = result.headers.get("set-cookie")!;
  for (const value of ["HttpOnly","Secure","SameSite=strict","Path=/api/viewer",expires.toUTCString()]) {
    expect(header).toContain(value);
  }
  const cookie = header.split(";")[0];
  const session = cookie.split("=")[1];
  expect(session).not.toBe(invite);
  expect(rpc).toHaveBeenCalledWith("activate_tracking_viewer", {
    p_owner: "owner", p_invite: shareHash(invite), p_previous: null, p_session: shareHash(session),
  });
  rpc.mockResolvedValueOnce({ data: null });
  expect((await POST(request("POST"))).status).toBe(410);
  rpc.mockResolvedValueOnce({ data: null });
  const denied = await GET(request("GET", cookie));
  expect(denied.status).toBe(401);
  expect(denied.headers.get("cache-control")).toContain("no-store");
  expect(rpc).toHaveBeenLastCalledWith("tracking_viewer_entries", { p_from: null, p_to: null, p_owner: "owner", p_session: shareHash(session) });
});
