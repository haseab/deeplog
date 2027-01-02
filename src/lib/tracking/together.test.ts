import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/tracking/together/route";
import { shareHash } from "./share";

const fixture = vi.hoisted(() => ({ owner: true, rpc: vi.fn(), entries: vi.fn(), rows: vi.fn(), external: vi.fn() }));
vi.mock("./runtime", () => ({
  trackingRoute: (handler: unknown) => handler,
  trackingStore: () => (fixture.owner ? { entries: fixture.entries, rows: fixture.rows, client: { rpc: fixture.rpc } } : null),
  trackingRequest: { exit: (run: () => unknown) => run() },
  configuredTrackingClient: () => ({ rpc: fixture.rpc }),
}));
vi.mock("@/lib/auth/policy", () => ({
  ownerSettings: () => ({ ownerId: "test", origin: "https://example.com" }),
}));
vi.mock("@/lib/toggl-fetch", () => ({ togglFetch: fixture.external }));
const entry = { description: "Review", start: "2026-01-01T10:00:00Z", stop: "2026-01-01T11:00:00Z" };
const row = { ...entry, id: 21, workspace_id: 17, user_id: 9, project_id: 12, tag_ids: [] as number[] };
const save = { action: "save", pair: "test", source: 21, create: true };
const call = (body: object, origin = "https://example.com") =>
  POST(
    new NextRequest("https://example.com/api/tracking/together", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-toggl-session-token": "test-session" },
      body: JSON.stringify(body),
    }),
  );
const active = { expires: new Date(Date.now() + 3600000).toISOString(), workspace: 17, user: 9 };
beforeEach(() => {
  vi.stubEnv("SUPABASE_SECRET_KEY", "fixture");
  fixture.owner = true;
  fixture.entries.mockResolvedValue([row]);
  fixture.rows.mockResolvedValue([]);
  fixture.rpc.mockImplementation(async (_, args) => ({
    data:
      args.p_action === "active"
        ? active
        : args.p_action === "dispatch"
          ? { token: "private-fixture", workspace: 17 }
          : args.p_action === "record" ? {recorded:true} : true,
  }));
  fixture.external.mockImplementation(async (_, init) => {
    await init.authorize?.();
    return Response.json({ id: 33 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("rejects foreign origins before accessing the credential", async () => {
  expect((await call(save, "https://other.example.com")).status).toBe(403);
  expect(fixture.rpc).not.toHaveBeenCalled();
});
it("requires consent and validates the accepting identity before vault storage", async () => {
  fixture.owner = false;
  const invite = { action: "accept", secret: "a".repeat(43) };
  expect((await call(invite)).status).toBe(400);
  expect(fixture.external).not.toHaveBeenCalled();
  fixture.external
    .mockResolvedValueOnce(Response.json({ id: 9 }))
    .mockResolvedValueOnce(Response.json([{ id: 17 }]));
  expect((await call({ ...invite, consent: true })).ok).toBe(true);
  expect(fixture.rpc).toHaveBeenLastCalledWith(
    "tracking_pair",
    expect.objectContaining({
      p_actor: shareHash("test-session"),
      p_action: "accept",
      p_args: { user: 9, workspace: 17, hash: shareHash(invite.secret), token: "test-session" },
    }),
  );
});
it("copies only confirmed time and text to the partner workspace, retaining the real target", async () => {
  const response = await call({ ...save, target: 88, description: "forged" });
  expect(await response.json()).toBe(true);
  const [url, init] = fixture.external.mock.calls[0];
  expect(url).toBe("https://track.toggl.com/api/v9/workspaces/17/time_entries");
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toEqual({
    ...entry,
    duration: 3600,
    workspace_id: 17,
    created_with: "deeplog",
  });
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_args).toEqual({ source: 21, pair: "test", target: 33 });
});
it("uses only the linked target on edits", async () => {
  fixture.rpc
    .mockResolvedValueOnce({ data: active })
    .mockResolvedValueOnce({ data: { target: 33, workspace: 17, token: "fixture" } });
  expect((await call({ ...save, create: false, target: 19 })).ok).toBe(true);
  expect(fixture.external.mock.calls[0][0]).toMatch(/time_entries\/33$/);
  expect(fixture.external.mock.calls[0][1].method).toBe("PUT");
});
const previous = { ...row, id: 32, start: "2026-01-01T09:00:00Z", stop: null };
it("stops the previous timer at the shared start before creating and linking the new one", async () => {
  fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
  fixture.external
    .mockResolvedValueOnce(Response.json(previous))
    .mockResolvedValueOnce(Response.json({ ...previous, stop: row.start }));
  expect((await call(save)).ok).toBe(true);
  const [read, stop, start] = fixture.external.mock.calls;
  expect(read[0]).toMatch(/time_entries\/current$/);
  expect(stop[0]).toMatch(/workspaces\/17\/time_entries\/32$/);
  expect(stop[1].method).toBe("PUT");
  expect(JSON.parse(stop[1].body)).toEqual({ stop: row.start });
  expect(start[1].method).toBe("POST");
  expect(JSON.parse(start[1].body)).toMatchObject({ start: row.start, duration: -1 });
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_args.target).toBe(33);
});
it.each([{ start: row.stop }, { workspace_id: 18 }, { user_id: 10 }])(
  "leaves newer or unrelated timers alone (%j)", async (change) => {
    fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
    fixture.external.mockResolvedValueOnce(Response.json({ ...previous, ...change }));
    expect((await call(save)).status).toBe(409);
    expect(fixture.external).toHaveBeenCalledOnce();
    expect(fixture.rpc.mock.calls.at(-1)?.[1].p_action).toBe("release");
  },
);
it("never switches on a linked edit", async () => {
  fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
  fixture.rpc.mockResolvedValueOnce({ data: active })
    .mockResolvedValueOnce({ data: { target: 33, workspace: 17, token: "fixture" } });
  fixture.external.mockResolvedValueOnce(Response.json(previous));
  expect((await call({ ...save, create: false })).status).toBe(409);
  expect(fixture.external).toHaveBeenCalledOnce();
});
it("does not create a timer when the stop is unconfirmed", async () => {
  fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
  fixture.external.mockResolvedValueOnce(Response.json(previous)).mockResolvedValueOnce(Response.json(previous));
  expect((await call(save)).status).toBe(409);
  expect(fixture.external).toHaveBeenCalledTimes(2);
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_action).toBe("release");
});
it("reports a partial switch without replaying a failed start", async () => {
  fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
  fixture.external
    .mockResolvedValueOnce(Response.json(previous))
    .mockResolvedValueOnce(Response.json({ ...previous, stop: row.start }))
    .mockImplementationOnce(async (_, init) => {
      await init.authorize();
      return new Response(null, { status: 503 });
    });
  const operation = crypto.randomUUID();
  expect((await (await call({...save,operation})).json()).error).toContain("previous timer stopped");
  expect(fixture.rpc.mock.calls.map(([,args])=>args.p_args)).toContainEqual({
    operation,pair:"test",source:21,kind:"switch",fields:[],snapshot:{start:row.start},
  });
  expect(fixture.rpc.mock.calls.some(([,args])=>args.p_action==="done")).toBe(false);
  expect(fixture.external).toHaveBeenCalledTimes(3);
  expect(fixture.rpc.mock.calls.some(([, args]) => args.p_action === "release")).toBe(false);
});
it("does not release an uncertain creation or replay it", async () => {
  fixture.external.mockImplementationOnce(async (_, init) => {
    await init.authorize();
    throw Error("lost");
  });
  expect((await call(save)).status).toBe(503);
  expect(fixture.external).toHaveBeenCalledOnce();
  expect(fixture.rpc.mock.calls.some(([, args]) => args.p_action === "release")).toBe(false);
});
it("blocks stale requests in the transport queue", async () => {
  fixture.rpc
    .mockResolvedValueOnce({ data: active })
    .mockResolvedValueOnce({ data: { workspace: 17, token: "fixture" } })
    .mockResolvedValueOnce({ data: null });
  expect((await call(save)).status).toBe(503);
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_action).toBe("release");
});
it("prevents a pending edit from sharing an earlier description", async () => {
  expect((await call({ ...save, expected: { ...entry, description: "New" } })).status).toBe(425);
  expect(fixture.external).not.toHaveBeenCalled();
});
it("verifies workspace and user before a Toggl to native save", async () => {
  fixture.owner = false;
  fixture.external
    .mockResolvedValueOnce(Response.json({ ...row, user_id: 7 }))
    .mockResolvedValueOnce(Response.json({ ...row, project_id: null }));
  expect((await call(save)).status).toBe(403);
  expect((await call(save)).ok).toBe(true);
  expect(fixture.rpc.mock.calls.at(-1)?.[1]).toMatchObject({
    p_action: "native",
    p_args: { pair: "test", source: 21, entry, create: true },
  });
});

it("uses the partner's unique active project ID on a running share", async () => {
  fixture.entries.mockResolvedValue([{ ...row, stop: null }]);
  fixture.rows.mockResolvedValue([{ name: " Design " }]);
  fixture.external
    .mockResolvedValueOnce(Response.json([
      { id: 60, name: "Design", active: false },
      { id: 61, name: "DESIGN", workspace_id: 17, active: true },
      { id: 62, name: "Design", workspace_id: 18 },
    ]))
    .mockResolvedValueOnce(Response.json(null));
  expect((await call({ ...save, project_id: 91, project_name: "Forged" })).ok).toBe(true);
  const calls = fixture.external.mock.calls;
  expect(calls[0][0]).toContain("workspaces/17/projects?");
  expect(JSON.parse(calls[2][1].body)).toEqual({
    ...entry, stop: null, project_id: 61, duration: -1, workspace_id: 17, created_with: "deeplog",
  });
});

it.each(["missing", "ambiguous", "matched"])("handles a %s project on linked edits", async kind => {
  fixture.rows.mockResolvedValue([{ name: "Design" }]);
  fixture.rpc.mockImplementation(async (_, args) => ({
    data: args.p_unlink === false ? true : args.p_action === "dispatch" ? { target: 33, workspace: 17, token: "fixture" } : active,
  }));
  const projects = [{ id: 61, name: "Design" }, { id: 62, name: "design" }];
  fixture.external.mockResolvedValueOnce(Response.json(projects.slice(0,
    kind === "missing" ? 0 : kind === "matched" ? 1 : 2)));
  expect((await call({ ...save, create: false, matchProject: true })).ok).toBe(true);
  const [, init] = fixture.external.mock.calls[1];
  expect(init.method).toBe("PUT");
  expect(JSON.parse(init.body)).toEqual(kind === "matched" ? { ...entry, project_id: 61 } : entry);
});

it("matches from the verified Toggl project name without forwarding the sender ID", async () => {
  fixture.owner = false;
  fixture.external.mockResolvedValueOnce(Response.json(row))
    .mockResolvedValueOnce(Response.json([{ id: 12, name: "Design" }]));
  expect((await call({ ...save, project_name: "Forged" })).ok).toBe(true);
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_args).toEqual({
    pair: "test", source: 21, entry, create: true, project_name: "Design",
  });
});

it("waits for the mobile project edit before sharing", async () => {
  expect((await call({ ...save, expected: { ...entry, project_id: 42 } })).status).toBe(425);
  expect(fixture.external).not.toHaveBeenCalled();
});

it("leaves a new entry unassigned when a second project matches on the next page", async () => {
  fixture.rows.mockResolvedValue([{ name: "Design" }]);
  const page = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, name: i ? "Other" : "Design" }));
  fixture.external.mockResolvedValueOnce(Response.json(page))
    .mockResolvedValueOnce(Response.json([{ id: 201, name: "design" }]));
  expect((await call(save)).ok).toBe(true);
  expect(fixture.external.mock.calls[1][0]).toContain("page=2&");
  expect(JSON.parse(fixture.external.mock.calls[2][1].body)).not.toHaveProperty("project_id");
});

it.each([false, true])("uses only unique recipient tag IDs and adds on linked edits (linked=%s)", async linked => {
  fixture.entries.mockResolvedValue([{ ...row, project_id: null, tag_ids: [5, 6, 7, 8] }]);
  fixture.rows.mockResolvedValue([
    { name: " Focus " }, { name: "Unavailable" }, { name: "Duplicate" }, { name: "Review" },
  ]);
  if (linked) fixture.rpc.mockImplementation(async (_, args) => ({
    data: args.p_unlink === false ? true : args.p_action === "dispatch" ? { target: 33, workspace: 17, token: "fixture" } : active,
  }));
  fixture.external.mockResolvedValueOnce(Response.json([
    { id: 71, name: "focus" }, { id: 72, name: "REVIEW" }, { id: 73, name: "duplicate" },
    { id: 74, name: "Duplicate" }, { id: 75, name: "Unavailable", workspace_id: 45 },
    { id: 76, name: "Other" },
  ]));
  expect((await call({ ...save, create: !linked, matchTags: linked, tag_ids: [76] })).ok).toBe(true);
  const [lookup, write] = fixture.external.mock.calls;
  expect(lookup[0]).toContain("/workspaces/17/tags?page=1");
  expect(write[1].method).toBe(linked ? "PUT" : "POST");
  expect(JSON.parse(write[1].body)).toEqual({
    ...entry, tag_ids: [71, 72],
    ...(linked ? { tag_action: "add" } : { duration: 3600, workspace_id: 17, created_with: "deeplog" }),
  });
});

it("omits tag fields when no tags match on the linked entry", async () => {
  fixture.entries.mockResolvedValue([{ ...row, tag_ids: [5] }]);
  fixture.rows.mockResolvedValue([{ name: "Focus" }]);
  fixture.rpc.mockImplementation(async (_, args) => ({
    data: args.p_unlink === false ? true : args.p_action === "dispatch" ? { target: 33, workspace: 17, token: "fixture" } : active,
  }));
  fixture.external.mockResolvedValueOnce(Response.json([{ id: 5, name: "Other" }]));
  expect((await call({ ...save, create: false, matchTags: true })).ok).toBe(true);
  expect(JSON.parse(fixture.external.mock.calls[1][1].body)).toEqual(entry);
});

it("resolves only the verified source tags before the native transaction", async () => {
  fixture.owner = false;
  fixture.external.mockResolvedValueOnce(Response.json({ ...row, project_id: null, tag_ids: [5] }))
    .mockResolvedValueOnce(Response.json([{ id: 4, name: "Unrelated" }, { id: 5, name: "Focus" }]));
  expect((await call({ ...save, tag_names: ["Forged"] })).ok).toBe(true);
  expect(fixture.rpc.mock.calls.at(-1)?.[1].p_args).toEqual({
    pair: "test", source: 21, entry, create: true, tag_names: ["Focus"],
  });
});

it("waits for a pending mobile tag change before sharing", async () => {
  expect((await call({ ...save, expected: { ...entry, tag_ids: [8] } })).status).toBe(425);
  expect(fixture.external).not.toHaveBeenCalled();
});

it.each([true, false])("unlinks only the authenticated side's source without touching Toggl (owner=%s)", async owner => {
  fixture.owner = owner;
  expect((await call({ action: "unlink", pair: "test", source: 21, target: 88 })).ok).toBe(true);
  expect(fixture.rpc).toHaveBeenCalledWith("tracking_pair_link", {
    p_owner: "test", p_actor: owner ? "owner" : shareHash("test-session"),
    p_pair: "test", p_source: 21, p_unlink: true, p_target: null,
  });
  expect(fixture.external).not.toHaveBeenCalled();
});

it("rejects a queued description update when its link has been removed", async () => {
  fixture.rpc.mockResolvedValueOnce({ data: active })
    .mockResolvedValueOnce({ data: { target: 33, workspace: 17, token: "fixture" } })
    .mockResolvedValueOnce({ data: false });
  expect((await call({ ...save, create: false })).ok).toBe(false);
  expect(fixture.rpc).toHaveBeenLastCalledWith("tracking_pair_link",
    expect.objectContaining({ p_source: 21, p_target: 33, p_unlink: false }));
});

it("only sends the changed field and records the acknowledgement", async () => {
  const operation = crypto.randomUUID();
  fixture.rpc.mockResolvedValueOnce({data: active})
    .mockResolvedValueOnce({data: {recorded:true}})
    .mockResolvedValueOnce({data: {target:33,workspace:17,token:"fixture"}});
  expect((await call({...save,create:false,operation,fields:["description"]})).ok).toBe(true);
  expect(JSON.parse(fixture.external.mock.calls[0][1].body)).toEqual({description:entry.description});
  expect(fixture.rpc.mock.lastCall?.[1]).toMatchObject({p_action:"done",p_args:{operation}});
});

it("stops a stale field write before dispatch", async () => {
  fixture.rpc.mockResolvedValueOnce({data:active}).mockResolvedValueOnce({data:{conflict:true}});
  expect((await call({...save,create:false,operation:crypto.randomUUID(),fields:["stop"]})).status).toBe(409);
  expect(fixture.external).not.toHaveBeenCalled();
});

it("reconnects by verified ID without updating the other entry",async()=>{
  fixture.rpc.mockResolvedValueOnce({data:{guest:33,workspace:17,user:9,token:"fixture"}});
  fixture.external.mockResolvedValueOnce(Response.json({...row,id:33}));
  expect((await call({action:"relink",source:21,pair:"test"})).ok).toBe(true);
  expect(fixture.external).toHaveBeenCalledOnce();
  expect(fixture.external.mock.calls[0][1].method).toBeUndefined();
  expect(fixture.rpc.mock.lastCall?.[1]).toMatchObject({p_action:"relink",p_args:{confirmed:33}});
});

it("requires the same guest and workspace and returns only a sealed session",async()=>{
  fixture.owner=false;
  const rotate={action:"rotate",pair:"test",replacement:"replacement-secret"};
  fixture.external.mockResolvedValueOnce(Response.json({id:8}));
  expect((await call(rotate)).status).toBe(403);
  fixture.external.mockResolvedValueOnce(Response.json({id:9})).mockResolvedValueOnce(Response.json([{id:18}]));
  expect((await call(rotate)).status).toBe(403);
  fixture.external.mockResolvedValueOnce(Response.json({id:9})).mockResolvedValueOnce(Response.json([{id:17}]));
  const response=await call(rotate);
  expect(response.ok).toBe(true);
  expect(response.headers.get("set-cookie")).toContain("Secure; HttpOnly; SameSite=Strict");
  expect(response.headers.get("set-cookie")).not.toContain(rotate.replacement);
  const handle=response.headers.get("x-deeplog-guest")!;
  const request=new NextRequest("https://example.com/api/time-entries",{headers:{cookie:response.headers.get("set-cookie")!.split(";")[0]}});
  const {resolveGuestSession}=await import("./share");
  expect(resolveGuestSession(request,handle)).toBe(rotate.replacement);
  expect(resolveGuestSession(request,handle+"x")).toBe("");
  expect(await response.json()).toBe(true);
});

it("alerts both sides of a rejected session without returning the guest key",async()=>{
  fixture.rpc.mockResolvedValueOnce({data:{connected:true,pair:"test"}})
    .mockResolvedValueOnce({data:{token:"fixture"}});
  fixture.external.mockResolvedValueOnce(new Response(null,{status:401}));
  expect(await (await call({action:"status"})).json()).toEqual({connected:true,pair:"test",reauthenticate:true});
  expect(fixture.rpc.mock.lastCall?.[1].p_action).toBe("expired");
});

const continuation = () => ({...save,create:false,operation:crypto.randomUUID(),fields:["stop"],continueAt:entry.stop});
function prepareSwitch() {
  fixture.rpc.mockResolvedValueOnce({data:active}).mockResolvedValueOnce({data:{recorded:true}})
    .mockResolvedValueOnce({data:{target:33,workspace:17,token:"fixture"}});
}
const currentShared = {...row,id:33,stop:null};
it("starts one unlinked private timer at the confirmed partner stop",async()=>{
  prepareSwitch();
  const replies=[currentShared,{id:33,stop:entry.stop},null,{id:34,start:entry.stop,stop:null}];
  fixture.external.mockImplementation(async (_,init)=>{
    await init.authorize();
    return Response.json(replies.shift());
  });
  expect((await call(continuation())).ok).toBe(true);
  expect(fixture.external.mock.calls.map(([,init])=>init.method)).toEqual(["GET","PUT","GET","POST"]);
  expect(JSON.parse(fixture.external.mock.calls[1][1].body)).toEqual({stop:entry.stop});
  expect(JSON.parse(fixture.external.mock.calls[3][1].body)).toEqual({
    workspace_id:17,created_with:"deeplog",start:entry.stop,duration:-1,description:"",project_id:null,tag_ids:[],
  });
  expect(fixture.rpc.mock.calls.some(([,args])=>args.p_action==="finish")).toBe(false);
  expect(fixture.rpc.mock.lastCall?.[1].p_action).toBe("done");
});
it.each([null, {id:44}])("leaves the partner alone if the shared timer is no longer current (%j)",async current=>{
  prepareSwitch();
  fixture.external.mockResolvedValueOnce(Response.json(current));
  expect((await call(continuation())).ok).toBe(true);
  expect(fixture.external).toHaveBeenCalledOnce();
});
it("does not displace a new partner timer between stop and start",async()=>{
  prepareSwitch();
  fixture.external.mockResolvedValueOnce(Response.json(currentShared))
    .mockResolvedValueOnce(Response.json({id:33,stop:entry.stop})).mockResolvedValueOnce(Response.json({id:44}));
  expect((await call(continuation())).ok).toBe(true);
  expect(fixture.external.mock.calls.map(([,init])=>init.method)).toEqual(["GET","PUT","GET"]);
});
it("leaves a lost private start for review without replay",async()=>{
  prepareSwitch();
  fixture.external.mockResolvedValueOnce(Response.json(currentShared))
    .mockResolvedValueOnce(Response.json({id:33,stop:entry.stop})).mockResolvedValueOnce(Response.json(null))
    .mockRejectedValueOnce(Error("lost response"));
  expect((await call(continuation())).status).toBe(503);
  expect(fixture.external).toHaveBeenCalledTimes(4);
  expect(fixture.rpc.mock.calls.some(([,args])=>args.p_action==="done")).toBe(false);
});
it("uses only the verified stop for the atomic native switch",async()=>{
  fixture.owner=false;
  fixture.external.mockResolvedValueOnce(Response.json(row));
  const change=continuation();
  expect((await call(change)).ok).toBe(true);
  expect(fixture.rpc).toHaveBeenCalledWith("tracking_pair_continue",expect.objectContaining({
    p_args:{pair:save.pair,source:save.source,operation:change.operation,patch:{stop:entry.stop}},
  }));
});

const compare = {action:"compare", pair:"test", source:21};
const lookup = {guest:33, user:9, workspace:17, entry, versions:{}};
it.each([true,false])("compares only the linked copies with owner=%s", async owner => {
  fixture.owner = owner;
  fixture.rpc.mockImplementation(async name => ({data:name === "tracking_pair_compare" ? lookup : {token:"fixture"}}));
  fixture.external.mockResolvedValueOnce(Response.json({...row,id:33,description:"Other"}));
  const result = await call({...compare, source:owner ? 21 : 33, target:888});
  const other = {...entry,description:"Other"};
  expect(await result.json()).toEqual({mine:owner ? entry : other,theirs:owner ? other : entry,versions:{}});
  expect(fixture.external).toHaveBeenCalledOnce();
  expect(fixture.external.mock.calls[0][0]).toMatch(/me\/time_entries\/33$/);
  expect(fixture.external.mock.calls[0][1].method).toBeUndefined();
});
it("withholds both copies if unlinked during the read or in a different workspace", async () => {
  fixture.rpc.mockResolvedValueOnce({data:lookup}).mockResolvedValueOnce({data:{token:"fixture"}})
    .mockResolvedValueOnce({data:null});
  fixture.external.mockResolvedValueOnce(Response.json({...row,id:33}));
  expect((await call(compare)).ok).toBe(false);
  fixture.rpc.mockImplementation(async name => ({data:name === "tracking_pair_compare" ? lookup : {token:"fixture"}}));
  fixture.external.mockResolvedValueOnce(Response.json({...row,id:33,workspace_id:18}));
  expect((await call(compare)).ok).toBe(false);
});
