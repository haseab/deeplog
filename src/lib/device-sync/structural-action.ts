import { ownerSettings } from "../auth/policy";
import { shareHash } from "../tracking/share";
import { togglFetch } from "../toggl-fetch";
import type { NextRequest } from "next/server";
import { configuredTrackingClient, trackingRequest, trackingStore, TrackingError } from "../tracking/runtime";
import { protectEntryWrite, expectedTiming } from "./guard";
import { uuidPattern } from "./model";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";

/** Native structural changes have one receipt and one database transaction. */
export async function applyEntryTransform(request: NextRequest, session: SessionApiSetup, action: "split" | "combine", input: Record<string, unknown>) {
  const store = await trackingStore();
  if (!store) return null;
  const key = request.headers.get("x-deeplog-request-id");
  if (!key || !uuidPattern.test(key)) throw new TrackingError("A stable entry operation ID is required.", 400);
  const writer = request.headers.get("x-deeplog-writer-id");
  const sequenceHeader = request.headers.get("x-deeplog-operation-sequence");
  const sequence = sequenceHeader === null ? null : Number(sequenceHeader);
  if (writer && !uuidPattern.test(writer)) throw new TrackingError("Invalid operation writer.", 400);
  if (sequence !== null && (!Number.isSafeInteger(sequence) || sequence <= 0)) throw new TrackingError("Invalid operation sequence.", 400);
  const ids = action === "split" ? [input.entryId] : Array.isArray(input.entryIds) ? input.entryIds : [input.currentEntryId, input.olderEntryId];
  if (ids.length < (action === "split" ? 1 : 2) || ids.length > 100 || new Set(ids).size !== ids.length || !ids.every(id => Number.isSafeInteger(id) && Number(id) > 0)) throw new TrackingError("Invalid entry operation targets.", 400);
  if (action === "split" && (typeof input.offsetMinutes !== "number" || !Number.isFinite(input.offsetMinutes))) throw new TrackingError("Invalid split offset.", 400);
  if (input.at !== undefined && (typeof input.at !== "string" || !Number.isFinite(Date.parse(input.at)))) throw new TrackingError("Invalid operation time.", 400);
  const expected: Record<string, unknown> = {};
  if (input.expected && typeof input.expected === "object" && !Array.isArray(input.expected)) {
    for (const id of ids) {
      const baseline = (input.expected as Record<string, unknown>)[String(id)];
      if (baseline !== undefined) expected[String(id)] = expectedTiming({ _deeplog_expected: baseline });
    }
  }
  for (const id of ids) await protectEntryWrite(request, session, Number(id));
  const resume=request.headers.get("x-deeplog-resume-split");
  const version=Number(request.headers.get("x-deeplog-resume-version"));
  if(resume && (action!=="split" || !uuidPattern.test(resume) || !Number.isSafeInteger(version) ||
     version<1 || input._deeplog_pair || !writer || !sequence || !input.at || !expected[String(ids[0])]))
    throw new TrackingError("Invalid split recovery.",400);
  return await store.rpc(resume?"tracking_resume_split":"tracking_entry_transform", {
    ...(resume?{p_protection:resume,p_version:version}:{}),
    p_workspace: session.workspaceId, p_action: action, p_key: key,
    p_device: request.headers.get("x-deeplog-device-id") ?? "00000000-0000-4000-8000-000000000000",
    p_writer: writer,
    p_sequence: sequence,
    p_body: { entryIds: ids, expected, ...(action === "split" ? { offsetMinutes: input.offsetMinutes, isReverse: input.isReverse === true } : { reverse: input.reverse === true }), at: input.at ?? null },
  });
}

type Segment = { id: number; start: string; stop?: string | null };
type SavedTransform = {
  updatedEntry: Segment;
  createdEntry?: Segment;
  deletedEntryId?: number;
  deletedEntryIds?: number[];
  message?: string;
};
const validId = (id: unknown): id is number => Number.isSafeInteger(id) && Number(id) > 0;

// Only a server-confirmed operation can affect a counterpart. A partial partner
// failure must never cause the client to replay its own split or deletion.
export async function transformResponse(
  request: NextRequest, session: SessionApiSetup, pair: unknown, saved: SavedTransform,
) {
  if (typeof pair !== "string" || !uuidPattern.test(pair) || (saved.deletedEntryIds?.length ?? 0) > 1)
    return Response.json(saved);
  try {
    const together = await mirrorTransform(request, session, pair, saved);
    return Response.json({ ...saved, together });
  } catch {
    return Response.json({ ...saved, together: "unconfirmed" });
  }
}

async function mirrorTransform(request: NextRequest, session: SessionApiSetup, pair: string, saved: SavedTransform) {
  const { updatedEntry: kept, createdEntry: child, deletedEntryId: removed } = saved;
  if (!validId(kept.id) || !validId(child?.id ?? removed)) throw Error("Missing transform result");
  const store = await trackingStore();
  const settings = store ? null : ownerSettings();
  const config = store?.config ?? settings!;
  const key = store?.config.key ?? process.env.SUPABASE_SECRET_KEY;
  if (!key || (settings && request.headers.get("origin") !== settings.origin))
    throw Error("Invalid sharing context");
  const client = store?.client ?? configuredTrackingClient({ ...config, key });
  const actor = store ? "owner" : shareHash(session.sessionToken);
  const args = {
    ...(store && { operation: request.headers.get("x-deeplog-request-id") }),
    pair, source: kept.id, start: kept.start, stop: kept.stop ?? null,
    ...(child ? { child: child.id, childStart: child.start, childStop: child.stop ?? null } : { removed }),
  };
  async function rpc(action: string, fields: object) {
    const transform = action === "transform";
    const { data, error } = await client.rpc(transform ? "tracking_pair_transform" : "tracking_pair", {
      p_owner: config.ownerId, p_actor: actor, p_args: fields, ...(!transform && { p_action: action }),
    });
    if (error || !data) throw Error("Sharing unavailable");
    return data;
  }
  if (!store) {
    const active = await rpc("active", { pair });
    if (session.userId !== active.user || session.workspaceId !== active.workspace)
      throw Error("Outside connected workspace");
  }
  const grant = await rpc("transform", args);
  if (typeof grant.complete === "boolean") return grant.complete ? "synced" : "unconfirmed";
  if (grant.skip) return "unchanged";
  if (!store) return "synced";
  const { target, discarded, user, workspace, token } = grant;
  if (!token || !validId(user) || !validId(workspace)) throw Error("Invalid grant");
  const base = `workspaces/${workspace}/time_entries`;
  const external = async (path: string, method = "GET", body?: object) => {
    const response = await trackingRequest.exit(() => togglFetch("https://track.toggl.com/api/v9/" + path, {
      method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      authorize: async () => {
        if (method === "GET") {
          await rpc("active", { pair });
          return;
        }
        // Recheck the specific link after waiting in the credential queue.
        const deleting = method === "DELETE";
        const { data, error } = await client.rpc("tracking_pair_link", {
          p_owner: config.ownerId, p_actor: actor, p_pair: pair, p_unlink: false,
          p_source: deleting ? removed : kept.id, p_target: deleting ? discarded : target,
        });
        if (error || data !== true) throw Error("Entry unlinked");
      },
    }));
    if (response.status === 401) await rpc("expired", {pair});
    if (!response.ok) throw Error("Partner action unconfirmed");
    return response;
  };
  const read = async (id: number) => {
    const row = await (await external("me/time_entries/" + id)).json();
    if (row?.id !== id || (row.user_id ?? row.uid) !== user ||
        (row.workspace_id ?? row.wid) !== workspace || row.server_deleted_at)
      throw Error("Invalid partner entry");
    return row;
  };
  const original = target ? await read(target) : null;
  const absorbed = discarded ? await read(discarded) : null;
  if (target && (!kept.stop || (child && !child.stop))) {
    const running = await (await external("me/time_entries/current")).json();
    if (running !== null && running.id !== target && running.id !== discarded)
      throw Error("Unrelated timer running");
  }
  const identity = { pair, source: target ? kept.id : removed, operation: args.operation };
  const prior = original ?? absorbed;
  const claim = await rpc("record", { ...identity, kind: child ? "split" : "combine", fields: [],
    snapshot: { start: prior.start, stop: prior.stop ?? null, ...(absorbed && {
      absorbed: { start: absorbed.start, stop: absorbed.stop ?? null },
    }) },
  });
  if (!claim.recorded) throw Error("Transform needs review");
  if (child) {
    if (!original) throw Error("Missing split source");
    const reservation = await rpc("dispatch", { pair, source: child.id, create: true });
    if (reservation.pending || reservation.target) throw Error("Split already submitted");
  }
  let attemptedCreate = false;
  try {
    if (target) {
      const updated = await (await external(base + "/" + target, "PUT", {
        start: kept.start, stop: kept.stop ?? null, ...(!kept.stop && { duration: -1 }),
      })).json();
      if (updated?.id !== target ||
          Date.parse(updated.start) !== Date.parse(kept.start) ||
          (kept.stop ? Date.parse(updated.stop) !== Date.parse(kept.stop) : updated.stop != null)) throw Error("Unconfirmed update");
    }
    if (discarded) {
      await external(base + "/" + discarded, "DELETE");
      await rpc("transform", { ...args, phase: "unlink", confirmed: discarded });
    }
    if (child) {
      attemptedCreate = true;
      const created = await (await external(base, "POST", {
        start: child.start, ...(child.stop ? { stop: child.stop } : { duration: -1 }),
        workspace_id: workspace, created_with: "deeplog", description: original.description ?? "",
        project_id: original.project_id ?? original.pid ?? null, tag_ids: original.tag_ids ?? [],
        billable: original.billable ?? false,
      })).json();
      if (!validId(created?.id)) throw Error("Unconfirmed split");
      await rpc("finish", { pair, source: child.id, target: created.id });
    }
  } finally {
    // Once the create may have reached Toggl, keep its reservation for review.
    if (child && !attemptedCreate) await rpc("release", { pair, source: child.id });
  }
  await rpc("transform", { ...args, phase: "complete" });
  await rpc("done", identity);
  return "synced";
}

// Check the authoritative link at commit time, including after the undo window.
export async function pairedMutation(session: SessionApiSetup, ids: number[]) {
  const store = await trackingStore();
  if (!store && (!process.env.SUPABASE_SECRET_KEY || !process.env.APP_OWNER_ID)) return null;
  const config = store?.config ?? ownerSettings();
  const client = store?.client ?? configuredTrackingClient({ ...config, key: process.env.SUPABASE_SECRET_KEY! });
  const actor = store ? "owner" : shareHash(session.sessionToken);
  const identity = { p_owner: config.ownerId, p_actor: actor };
  async function rpc(action: string, args: object) {
    const {data,error} = await client.rpc("tracking_pair", {...identity,p_action: action,p_args: args});
    if (error) throw new TrackingError("Could not check shared entries. Refresh and try again.",503);
    return data;
  }
  const state = await rpc("status", {});
  if (!state?.connected || !ids.some(id => state.entries.includes(id))) return null;
  const pair: string = state.pair;
  if (!store) {
    const active = await rpc("active", {pair});
    if (active?.user !== session.userId || active.workspace !== session.workspaceId)
      throw new TrackingError("Connected workspace changed.",409);
  }
  return {pair, versions:state.versions, rpc, native: !!store};
}

export async function deleteSharedCopy(context: NonNullable<Awaited<ReturnType<typeof pairedMutation>>>, source: number) {
  const {rpc, pair, native} = context;
  const generation = context.versions?.[source]?.link;
  const grant = await rpc("delete", {pair,source,generation});
  if (!grant) throw Error("Link changed");
  if (!native) return;
  const { target, token, user, workspace } = grant;
  if (!validId(target) || !token || !validId(user) || !validId(workspace)) throw Error("Invalid grant");
  async function send(path: string, method: string) {
    const response = await trackingRequest.exit(() => togglFetch("https://track.toggl.com/api/v9/"+path, {
      method, cache:"no-store", redirect:"error", signal:AbortSignal.timeout(15000),
      headers:{Authorization:"Bearer "+token},
      authorize:async () => {
        const latest = await rpc("delete", {pair,source,generation});
        if (latest?.target !== target || latest.token !== token) throw Error("Link changed");
      },
    }));
    if (response.status === 401) await rpc("expired",{pair});
    if (!response.ok) throw Error("Unconfirmed partner deletion");
    return response;
  }
  const row = await (await send("me/time_entries/"+target,"GET")).json();
  if (row?.id !== target || (row.user_id ?? row.uid) !== user || (row.workspace_id ?? row.wid) !== workspace)
    throw Error("Wrong partner entry");
  await send("workspaces/"+workspace+"/time_entries/"+target,"DELETE");
  if (!await rpc("delete",{pair,source,generation,confirmed:target})) throw Error("Unconfirmed unlink");
}
