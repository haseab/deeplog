import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({
  claims: "authenticated",
  accountError: null as null | object,
  account: vi.fn(),
  auth: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            mocks.account();
            return { data: { storage_enabled: true }, error: mocks.accountError };
          },
        }),
      }),
    }),
    rpc: mocks.rpc,
  }),
}));
vi.mock("@/lib/auth/session", () => ({
  ownerSession: async () => {
    mocks.auth();
    return mocks.claims;
  },
}));
vi.mock("@/lib/auth/server", () => ({
  authContext: () => ({
    settings: { origin: "https://example.com" },
    supabase: { auth: { getClaims: vi.fn() } },
    finish: (response: Response) => response,
  }),
}));
import { trackingConfiguration, trackingRoute } from "./runtime";
import { createTogglFetch, type TogglRequestQueue } from "../toggl-fetch";
const config = {
  url: "https://storage.example.com",
  key: "invented-test-key",
  ownerId: "00000000-0000-4000-8000-000000000081",
  trusted: false,
};
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  mocks.claims = "authenticated";
  mocks.accountError = null;
});
function fixture() {
  const upstream = vi.fn(async () => Response.json({ id: 42 }));
  const transport = createTogglFetch(
    { fetch: upstream } as unknown as TogglRequestQueue,
    undefined,
    () => {},
  );
  mocks.rpc.mockResolvedValue({ data: { id: 41 }, error: null });
  const handler = trackingRoute(async (request: NextRequest) =>
    transport("https://track.toggl.com/api/v9/workspaces/31/time_entries", {
      method: "POST",
      headers: { Authorization: "Bearer " + request.headers.get("x-toggl-session-token") },
      body: JSON.stringify({ description: "Example activity", duration: -1 }),
    }),
  );
  const run = (headers: Record<string, string>, trusted = false) =>
    trackingConfiguration.run({ ...config, trusted }, () =>
      handler(
        new NextRequest("https://example.com/api/time-entries", {
          method: "POST",
          headers: { origin: "https://example.com", ...headers },
        }),
      ),
    );
  return { upstream, run };
}
it("public credentials send writes to Toggl without consulting owner auth or storage", async () => {
  const { run, upstream } = fixture();
  const response = await run({ "x-toggl-session-token": "invented-public-session" });
  expect(await response.json()).toEqual({ id: 42 });
  expect(upstream).toHaveBeenCalledOnce();
  expect(mocks.account).not.toHaveBeenCalled();
  expect(mocks.auth).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it("explicit Toggl mode remains available even during owner auth and storage failures", async () => {
  mocks.claims = "unavailable";
  mocks.accountError = { code: "unavailable" };
  const { run, upstream } = fixture();
  expect(
    (
      await run({
        "x-deeplog-backend": "toggl",
        "x-toggl-session-token": "invented-public-session",
      })
    ).status,
  ).toBe(200);
  expect(upstream).toHaveBeenCalledOnce();
  expect(mocks.account).not.toHaveBeenCalled();
});
it("native and public writes stay isolated when they run concurrently", async () => {
  const { run, upstream } = fixture();
  const responses = await Promise.all([
    run({ "x-deeplog-backend": "deeplog", "x-toggl-session-token": "deeplog-storage" }),
    run({ "x-deeplog-backend": "toggl", "x-toggl-session-token": "invented-public-session" }),
  ]);
  expect(await Promise.all(responses.map((r) => r.json()))).toEqual([{ id: 41 }, { id: 42 }]);
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(upstream).toHaveBeenCalledOnce();
});
it("a native failure never falls back to Toggl", async () => {
  mocks.accountError = { code: "unavailable" };
  const { run, upstream } = fixture();
  expect((await run({ "x-deeplog-backend": "deeplog" })).status).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
});
it("the native marker and explicit private mode never bypass owner authentication", async () => {
  mocks.claims = "unauthenticated";
  const { run, upstream } = fixture();
  expect((await run({ "x-toggl-session-token": "deeplog-storage" })).status).toBe(401);
  expect((await run({ "x-deeplog-backend": "deeplog" })).status).toBe(401);
  expect(upstream).not.toHaveBeenCalled();
  expect(mocks.account).not.toHaveBeenCalled();
});
it("public discovery returns no private store without querying the database", async () => {
  const handler = trackingRoute(async (request: NextRequest) => {
    void request;
    return Response.json({ public: true });
  });
  const response = await trackingConfiguration.run(config, () =>
    handler(new NextRequest("https://example.com/api/tracking/status")),
  );
  expect(await response.json()).toEqual({ public: true });
  expect(mocks.account).not.toHaveBeenCalled();
  expect(mocks.auth).not.toHaveBeenCalled();
});
it("the trusted BB owner always uses native storage even if a consumer requests Toggl", async () => {
  const { run, upstream } = fixture();
  const response = await run(
    { "x-deeplog-backend": "toggl", "x-toggl-session-token": "invented-session" },
    true,
  );
  expect(await response.json()).toEqual({ id: 41 });
  expect(upstream).not.toHaveBeenCalled();
});
it("discovers native storage only after verifying an owner cookie", async () => {
  const {run,upstream}=fixture();const response=await run({cookie:"dl-auth=invented-owner-cookie"});expect(await response.json()).toEqual({id:41});expect(mocks.auth).toHaveBeenCalledOnce();expect(upstream).not.toHaveBeenCalled();
});
it("an unrecognized owner cookie reveals no native storage to a public visitor", async () => {
  mocks.claims="unauthenticated";const handler=trackingRoute(async(request:NextRequest)=>{void request;return Response.json({public:true});});const response=await trackingConfiguration.run(config,()=>handler(new NextRequest("https://example.com/api/tracking/status",{headers:{cookie:"dl-auth=invented-invalid-cookie"}})));expect(await response.json()).toEqual({public:true});expect(mocks.account).not.toHaveBeenCalled();
});
it("keeps an authenticated owner's older open tab on native storage", async () => {
  const {run,upstream}=fixture();const response=await run({cookie:"dl-auth=invented-owner-cookie","x-toggl-session-token":"invented-old-session"});expect(await response.json()).toEqual({id:41});expect(upstream).not.toHaveBeenCalled();
});

it("public mode needs no browser cookie API when native storage is not configured", async () => {
  for (const name of ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "APP_OWNER_ID"]) vi.stubEnv(name, "");
  const request=new NextRequest("https://example.com/api/time-entries",{headers:{"x-toggl-session-token":"invented-public-session"}});
  Object.defineProperty(request,"cookies",{get(){throw Error("Cookie API unavailable");}});
  const handler=trackingRoute(async(request:NextRequest)=>{void request;return Response.json({public:true});});
  const response=await trackingConfiguration.run(undefined,()=>handler(request));expect(await response.json()).toEqual({public:true});expect(mocks.auth).not.toHaveBeenCalled();expect(mocks.account).not.toHaveBeenCalled();
});
