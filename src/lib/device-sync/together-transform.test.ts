import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { transformResponse } from "./structural-action";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), upstream: vi.fn(), native: true }));
vi.mock("../tracking/runtime", () => ({
  trackingRequest: { exit: (run: () => unknown) => run() },
  trackingStore: async () => mocks.native ? { client: { rpc: mocks.rpc }, config: { ownerId: "owner", key: "test" } } : null,
  configuredTrackingClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock("../auth/policy", () => ({ ownerSettings: () => ({ ownerId: "owner", origin: "https://example.com" }) }));
vi.mock("../toggl-fetch", () => ({ togglFetch: mocks.upstream }));
const pair = "00000000-0000-4000-8000-000000000081";
const request = new NextRequest("https://example.com/api/time-entries/combine", {headers: { origin: "https://example.com", "x-deeplog-request-id": "00000000-0000-4000-8000-000000000082" }});
const session = { userId: 11, workspaceId: 12, sessionToken: "fixture" } as never;
const kept = { id: 21, start: "2026-01-01T10:00:00Z", stop: "2026-01-01T11:00:00Z", description: "Private", tag_ids: [2] };
const combined = { updatedEntry: kept, deletedEntryId: 22 };
const split = { updatedEntry: kept, createdEntry: { id: 23, start: kept.stop, stop: null } };
const account = { user: 11, workspace: 12, token: "fixture" };
const grant = (target: number | null, discarded: number | null) =>
  mocks.rpc.mockResolvedValueOnce({ data: { ...account, target, discarded } });
const writes = () => mocks.upstream.mock.calls.filter(([,init]) => init.method !== "GET")
  .map(([url,init]) => [init.method, url.split("/").at(-1), init.body && JSON.parse(init.body)]);
beforeEach(() => {
  mocks.native = true;
  mocks.rpc.mockReset().mockImplementation(async (_, args) => ({ data: args.p_action === "record" ? {recorded:true} : true }));
  mocks.upstream.mockReset().mockImplementation(async (url, init) => {
    await init.authorize();
    if (url.endsWith("/current")) return Response.json(null);
    if (init.method === "POST") return Response.json({ id: 33 });
    return Response.json({ start:kept.start, stop:kept.stop, id: Number(url.split("/").at(-1)), user_id: 11, workspace_id: 12,
      description: "Partner", project_id: 4, tag_ids: [7] });
  });
});

it("links the new segment with the partner's own metadata", async () => {
  grant(31, null);
  expect(await (await transformResponse(request, session, pair, split)).json()).toMatchObject({ together: "synced" });
  expect(writes()).toEqual([
    ["PUT", "31", { start: kept.start, stop: kept.stop }],
    ["POST", "time_entries", expect.objectContaining({
      start: kept.stop, duration: -1, description: "Partner", project_id: 4, tag_ids: [7],
    })],
  ]);
  expect(mocks.rpc.mock.calls.at(-3)?.[1]).toMatchObject({ p_action: "finish", p_args: {pair, source: 23, target: 33} });
});
it.each([
  [31, 32, ["PUT", "DELETE"]],
  [null, 32, ["DELETE"]],
  [31, null, ["PUT"]],
] as const)("limits the partner combine to linked IDs (%s, %s)", async (target, discarded, methods) => {
  grant(target, discarded);
  const result = await transformResponse(request, session, pair, combined);
  expect(await result.json()).toMatchObject({ together: "synced" });
  expect(writes().map(([method]) => method)).toEqual(methods);
  if (target) expect(writes()[0]).toEqual(["PUT", "31", { start: kept.start, stop: kept.stop }]);
  if (discarded) {
    expect(writes().at(-1)).toEqual(["DELETE", "32", undefined]);
    expect(mocks.rpc.mock.calls.map(([, params]) => params.p_args)).toContainEqual(expect.objectContaining({ phase:"unlink", confirmed:32 }));
  }
  expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain("Private");
});
it("does not replay the local operation after a failed partner write", async () => {
  grant(null, 32);
  mocks.upstream.mockResolvedValueOnce(Response.json({ id: 32, user_id: 11, workspace_id: 12 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  const response = await transformResponse(request, session, pair, combined);
  expect(response.ok).toBe(true);
  expect(await response.json()).toEqual({ ...combined, together: "unconfirmed" });
  expect(writes()).toHaveLength(1);
  expect(mocks.rpc.mock.lastCall?.[1]).toMatchObject({p_action:"record"});
});
it("does not touch an unrelated running timer on split", async () => {
  grant(31, null);
  mocks.upstream.mockResolvedValueOnce(Response.json({ id: 31, user_id: 11, workspace_id: 12 }))
    .mockResolvedValueOnce(Response.json({ id: 99 }));
  expect(await (await transformResponse(request, session, pair, split)).json()).toMatchObject({together:"unconfirmed"});
  expect(writes()).toEqual([]);
});
it("sends only verified IDs and times from Toggl to native storage", async () => {
  mocks.native = false;
  vi.stubEnv("SUPABASE_SECRET_KEY", "test");
  try {
    mocks.rpc.mockResolvedValueOnce({data:account});
    await transformResponse(request, session, pair, combined);
    expect(mocks.rpc.mock.lastCall?.[1].p_args).toEqual({
      pair, source:21, removed:22, start:kept.start, stop:kept.stop,
    });
    expect(mocks.upstream).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});

it.each([true, false])("does not repeat partner writes on a cached operation (completed=%s)", async complete => {
  mocks.rpc.mockResolvedValueOnce({ data: { complete } });
  const response = await transformResponse(request, session, pair, combined);
  expect(await response.json()).toMatchObject({ together: complete ? "synced" : "unconfirmed" });
  expect(mocks.upstream).not.toHaveBeenCalled();
});

it("never deletes a partner entry when extending the survivor fails",async()=>{
  grant(31,32);
  mocks.upstream.mockResolvedValueOnce(Response.json({id:31,user_id:11,workspace_id:12}))
    .mockResolvedValueOnce(Response.json({id:32,user_id:11,workspace_id:12}))
    .mockResolvedValueOnce(new Response(null,{status:503}));
  expect(await (await transformResponse(request,session,pair,combined)).json()).toMatchObject({together:"unconfirmed"});
  expect(writes().map(w=>w[0])).toEqual(["PUT"]);
});

it("rechecks the original link immediately before sending a partner deletion",async()=>{
  const {deleteSharedCopy}=await import("./structural-action");
  const linked={...account,target:31};
  const rpc=vi.fn().mockResolvedValueOnce(linked).mockResolvedValueOnce(linked).mockResolvedValueOnce(null);
  await expect(deleteSharedCopy({pair,native:true,versions:{21:{link:"original"}},rpc},21)).rejects.toThrow("Link changed");
  expect(rpc).toHaveBeenLastCalledWith("delete",{pair,source:21,generation:"original"});
  expect(rpc).toHaveBeenCalledTimes(3);
  // The transport failed authorization before the request could go upstream.
  expect(mocks.upstream.mock.calls.map(([,init])=>init.method)).toEqual(["GET","DELETE"]);
});
