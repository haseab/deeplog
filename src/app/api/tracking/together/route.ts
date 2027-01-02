import { NextRequest } from "next/server";
import { isEncryptedDescription } from "@/lib/ai-summary";
import { ownerSettings } from "@/lib/auth/policy";
import { serializeTimerStart } from "@/lib/serialize-timer-start";
import { togglFetch } from "@/lib/toggl-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import {
  configuredTrackingClient,
  trackingRequest,
  trackingRoute,
  trackingStore,
} from "@/lib/tracking/runtime";
import { guestSession, shareHash, shareSecret, validSecret } from "@/lib/tracking/share";

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}
const fail = (error: string, status = 409) => reply({ error }, status);
const ended = () => fail("This invitation or connection has ended.");
const validId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

// Exit the native compatibility gateway, but keep the shared credential queue.
function external(token: string, path: string, init: RequestInit & { authorize?: () => Promise<void> } = {}) {
  return trackingRequest.exit(() =>
    togglFetch("https://track.toggl.com/api/v9/" + path, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    }),
  );
}

// Match inside the verified workspace without sending private names as
// search terms or reusing IDs between accounts.
type NamedItem = { id: number; name: string; workspace_id?: number; wid?: number; active?: boolean };
const nameKey = (name: string) => name.trim().toLowerCase();
async function* workspaceItems(
  token: string, workspace: number, kind: "projects" | "tags", authorize: () => Promise<void>,
) {
  const filters = kind === "projects" ? "&active=true&only_me=true&sort_field=client_name&pinned=false" : "";
  const seen = new Set<number>();
  for (let page = 1; ; page++) {
    await authorize();
    const response = await external(token,
      `workspaces/${workspace}/${kind}?page=${page}&per_page=200${filters}`, { authorize });
    if (!response.ok) throw Error("Could not verify workspace metadata");
    const items: NamedItem[] = await response.json();
    if (!Array.isArray(items)) throw Error("Invalid workspace metadata");
    const before = seen.size;
    for (const item of items) {
      if (!validId(item?.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      if ((item.workspace_id ?? item.wid ?? workspace) !== workspace ||
          item.active === false || typeof item.name !== "string" || !item.name.trim()) continue;
      yield item;
    }
    if (items.length < 200) return;
    if (seen.size === before) throw Error("Incomplete workspace metadata");
  }
}

async function togglProject(
  token: string, workspace: number, lookup: number | string, authorize: () => Promise<void>,
) {
  let match: NamedItem | undefined;
  for await (const project of workspaceItems(token, workspace, "projects", authorize)) {
    if (typeof lookup === "number") {
      if (project.id === lookup) return project;
    } else if (nameKey(project.name) === nameKey(lookup)) {
      if (match) return undefined;
      match = project;
    }
  }
  return match;
}

async function matchingTagIds(items: AsyncIterable<NamedItem>, names: string[]) {
  const wanted = new Set(names.map(nameKey));
  const matches = new Map<string, number | null>();
  for await (const tag of items) {
    const key = nameKey(tag.name);
    if (wanted.has(key)) matches.set(key, matches.has(key) ? null : tag.id);
  }
  return [...matches.values()].filter(validId);
}

export const POST = trackingRoute(async (request: NextRequest) => {
  const store = await trackingStore();
  // Trusted embeds authenticate the caller at their RPC boundary. Never
  // infer this privilege or the invitation origin from browser headers.
  const host = store?.config?.trusted ? store.config : null;
  if (host && !host.invitationOrigin) return fail("Sharing is not configured.", 503);
  const settings = host ? { ...host, origin: host.invitationOrigin! } : ownerSettings();
  if (
    (!host && request.headers.get("origin") !== settings.origin) ||
    !request.headers.get("content-type")?.startsWith("application/json")
  )
    return fail("Invalid request.", 403);
  const body = await request.json().catch(() => null);
  if (!body) return fail("Invalid request.", 400);
  const key = host?.key ?? process.env.SUPABASE_SECRET_KEY;
  if (!key) return fail("Shared tracking is unavailable.", 503);
  const db = store?.client ?? configuredTrackingClient({ ...settings, key });
  const token = request.headers.get("x-toggl-session-token")?.trim() || "";
  const actor = store ? "owner" : token ? shareHash(token) : "";
  async function rpc(action: string, args: object = {}) {
    const { data, error } = await db.rpc("tracking_pair", {
      p_owner: settings.ownerId,
      p_actor: actor,
      p_action: action,
      p_args: args,
    });
    if (error) throw Error("Pair operation failed");
    return data;
  }
  const { action, pair, source } = body;
  if (host && !["invite", "status", "compare", "save", "unlink", "relink", "reviewed", "disconnect"].includes(action))
    return fail("Open the invitation on the website.", 403);
  try {
    if (action === "preview" || action === "accept" || action === "decline") {
      if (!validSecret(body.secret)) return ended();
      const hash = shareHash(body.secret);
      if (action === "decline") return (await rpc("decline", { hash })) ? reply(true) : ended();
      const preview = await rpc("preview", { hash });
      if (!preview) return ended();
      if (action === "preview") return reply(preview);
      if (store || !token || token.length > 2500 || body.consent !== true)
        return fail("Connect a Toggl account and confirm sharing.", 400);
      const me = await external(token, "me");
      if (!me.ok) return fail("Check your Toggl session key.", 401);
      const { id: user, fullname: name } = await me.json();
      const workspaces = await external(token, "workspaces");
      const workspace = workspaces.ok ? (await workspaces.json())[0]?.id : null;
      if (!validId(user) || !validId(workspace)) return fail("No Toggl workspace available.");
      const connected = await rpc("accept", { hash, token, user, workspace, name });
      return connected ? guestSession(reply(connected), token, request.headers.get("x-deeplog-guest-handle") ?? undefined) : fail("Invite used, expired or for the same account.");
    }
    if (!actor) return fail("Sign in first.", 401);
    if (action === "invite" && store) {
      const secret = shareSecret();
      const expires = Date.parse(body.expires);
      if (!(expires > Date.now())) return fail("Choose a future date and time.", 400);
      const state = await rpc("invite", {
        hash: shareHash(secret),
        expires: new Date(expires).toISOString(),
      });
      return state
        ? reply({ ...state, link: settings.origin + "/together#" + secret })
        : fail("End your current connection first.");
    }
    if (action === "status") {
      const state = await rpc("status");
      if (state?.connected && !state.reauthenticate) {
        // Profile reads are coalesced and cached by the credential transport.
        const credential = store ? (await rpc("health",{pair:state.pair}))?.token : token;
        const me = credential ? await external(credential, "me").catch(() => null) : null;
        if (me?.status === 401) {
          await rpc("expired", { pair: state.pair });
          state.reauthenticate = true;
        }
      }
      if (!store && state?.connected && !request.headers.get("x-deeplog-guest-handle"))
        return guestSession(reply(state),token);
      return reply(state);
    }
    if (typeof pair !== "string") return ended();
    if (action === "disconnect") return (await rpc("disconnect", { pair })) ? reply(null) : ended();
    if (action === "rotate" && !store) {
      const active = await rpc("active", { pair });
      if (!active) return ended();
      const replacement = typeof body.replacement === "string" ? body.replacement.trim() : "";
      if (!replacement || replacement.length > 2500 || replacement.startsWith("dl-session-")) return fail("Enter a new session key.", 400);
      const profile = await external(replacement, "me");
      if (!profile.ok || (await profile.json()).id !== active.user) return fail("Use the same Toggl account.", 403);
      const spaces = await external(replacement, "workspaces");
      if (!spaces.ok || !(await spaces.json()).some((w: {id:number}) => w.id === active.workspace))
        return fail("The connected workspace is unavailable.", 403);
      const rotated = await rpc("rotate", { pair, user: active.user, workspace: active.workspace,
        hash: shareHash(replacement), token: replacement });
      return rotated ? guestSession(reply(true), replacement, request.headers.get("x-deeplog-guest-handle") ?? undefined) : ended();
    }
    if (!validId(source)) return fail("Invalid entry.", 400);
    const operation = typeof body.operation === "string" && /^[a-f0-9-]{36}$/i.test(body.operation) ? body.operation : undefined;
    if (action === "compare") {
      const lookup = async () => {
        const { data, error } = await db.rpc("tracking_pair_compare", {
          p_owner: settings.ownerId, p_actor: actor, p_pair: pair, p_source: source,
        });
        if (error) throw Error("Comparison unavailable");
        return data;
      };
      const grant = await lookup();
      if (!validId(grant?.guest) || !validId(grant.user) || !validId(grant.workspace)) return ended();
      const credential = store ? (await rpc("health", { pair }))?.token : token;
      if (!credential) return ended();
      const verify = async () => {
        if (JSON.stringify(await lookup()) !== JSON.stringify(grant)) throw Error("Link changed");
      };
      const response = await external(credential, "me/time_entries/" + grant.guest, { authorize: verify });
      if (response.status === 401) await rpc("expired", { pair });
      if (!response.ok) return fail("Could not read the linked entry.");
      const row = await response.json();
      if (row?.id !== grant.guest || row.server_deleted_at ||
          (row.user_id ?? row.uid) !== grant.user || (row.workspace_id ?? row.wid) !== grant.workspace)
        return ended();
      const guest = { description: row.description ?? "", start: row.start, stop: row.stop };
      for (const entry of [guest, grant.entry]) {
        if (typeof entry?.description !== "string" || isEncryptedDescription(entry.description) ||
            !Number.isFinite(Date.parse(entry.start)) ||
            (entry.stop !== null && !Number.isFinite(Date.parse(entry.stop)))) return ended();
      }
      await verify();
      return reply({ mine: store ? grant.entry : guest, theirs: store ? guest : grant.entry, versions: grant.versions });
    }
    if (action === "reviewed" && operation) return (await rpc("reviewed", { pair, source, operation })) ? reply(true) : ended();
    async function link(unlink: boolean, target?: number) {
      const { data, error } = await db.rpc("tracking_pair_link", {
        p_owner: settings.ownerId, p_actor: actor, p_pair: pair, p_source: source,
        p_unlink: unlink, p_target: target ?? null,
      });
      if (error) throw Error("Could not check sharing");
      return data === true;
    }
    if (action === "unlink") return (await link(true)) ? reply(true) : ended();
    if (action === "relink") {
      const grant = await rpc("relink", {pair, source});
      if (!validId(grant?.guest) || !grant.token) return fail("The original entry is unavailable.");
      const check = await external(grant.token, "me/time_entries/" + grant.guest, {
        authorize: async () => { if (!await rpc("active", {pair})) throw Error("Expired"); },
      });
      if (check.status === 401) await rpc("expired", {pair});
      const row = check.ok ? await check.json() : null;
      if (row?.id !== grant.guest || row.server_deleted_at || (row.user_id ?? row.uid) !== grant.user ||
          (row.workspace_id ?? row.wid) !== grant.workspace) return fail("Could not verify the original copy. Nothing was changed.");
      return await rpc("relink", { pair, source, confirmed: grant.guest }) ? reply(true) : ended();
    }
    if (action !== "save") return fail("Invalid entry.", 400);
    const fields: string[] = Array.isArray(body.fields) ? ["description","start","stop","project","tags"].filter(key => body.fields.includes(key)) : [];
    const partial = body.create !== true && fields.length > 0;
    const args = { pair, source, create: body.create === true, ...(body.create === true && body.newLink === true && { newLink:true }), ...(partial && operation && { operation }) };
    const active = await rpc("active", { pair });
    if (!active) return ended();
    const authorize = async () => {
      if (!(await rpc("active", { pair })) || Date.parse(active.expires) <= Date.now())
        throw Error("Connection expired");
    };
    // Never accept the counterpart ID, text or time range from a caller.
    const row = store
      ? (await store.entries((q) => q.eq("legacy_id", source)))[0]
      : await external(token, "me/time_entries/" + source, { authorize }).then((r) =>
          r.ok ? r.json() : null,
        );
    if (row?.id !== source || !Number.isFinite(Date.parse(row.start)) || row.server_deleted_at)
      return fail("Could not verify the saved entry.");
    if (
      !store &&
      ((row.user_id ?? row.uid) !== active.user || (row.workspace_id ?? row.wid) !== active.workspace)
    )
      return fail("This timer is outside your connected workspace.", 403);
    const entry: { description: string; start: string; stop: string | null; project_id?: number; tag_ids?: number[]; tag_action?: "add" } = {
      description: row.description ?? "", start: row.start, stop: row.stop ?? null,
    };
    if (isEncryptedDescription(entry.description)) return fail("Encrypted descriptions cannot be shared.");
    const projectId = row.project_id ?? row.pid ?? null;
    const matchProject = (args.create || body.matchProject === true) && validId(projectId);
    const tagIds: number[] = Array.isArray(row.tag_ids) ? row.tag_ids.filter(validId) : [];
    const matchTags = args.create || body.matchTags === true;
    const expected = body.expected;
    if (
      expected &&
      ((Object.hasOwn(expected, "project_id") && expected.project_id !== projectId) ||
        (expected.tag_ids !== undefined && (!Array.isArray(expected.tag_ids) ||
          JSON.stringify([...expected.tag_ids].sort()) !== JSON.stringify([...tagIds].sort()))) ||
        expected.description !== entry.description ||
        Math.floor(Date.parse(expected.start) / 1000) !== Math.floor(Date.parse(entry.start) / 1000) ||
        (expected.stop ? Math.floor(Date.parse(expected.stop) / 1000) : null) !==
          (entry.stop ? Math.floor(Date.parse(entry.stop) / 1000) : null))
    )
      return fail("Waiting for your changes to save.", 425);
    const patch = partial ? Object.fromEntries(Object.entries(entry).filter(([name]) => fields.includes(name))) : entry;
    const identity = {pair, source, operation};
    const continuing = partial && !!operation && fields.length === 1 && fields[0] === "stop" &&
      typeof body.continueAt === "string";
    if (continuing && (!entry.stop || Date.parse(entry.stop) !== Date.parse(body.continueAt)))
      return fail("The switch time changed. Check both timelines.");
    if (partial && operation) {
      const claim = await rpc("record", { ...identity, kind: continuing ? "continuation" : "edit", fields, versions: body.versions ?? {} });
      if (claim?.completed) return reply(true);
      if (!claim?.recorded) return fail("A shared field changed or is awaiting review. Check both timelines.");
    }
    let switchRecorded = false;
    const complete = async () => {
      if ((partial || switchRecorded) && operation && !(await rpc("done", identity))) return fail("Review this shared edit.");
      return reply(true);
    };
    const busy = () => fail("Your partner already has a timer running. Their timer was left alone.");
    if (!store) {
      if (continuing) {
        const {data,error} = await db.rpc("tracking_pair_continue", {
          p_owner: settings.ownerId, p_actor: actor, p_args: {...identity, patch:{stop:entry.stop}},
        });
        if (error || data !== true) return fail("Could not confirm the timer switch. Check both timelines.");
        return complete();
      }
      const project = matchProject ? await togglProject(token, active.workspace, projectId, authorize) : undefined;
      const names: string[] = [];
      if (matchTags && tagIds.length) {
        const wanted = new Set(tagIds);
        for await (const tag of workspaceItems(token, active.workspace, "tags", authorize)) {
          if (wanted.delete(tag.id)) names.push(tag.name);
          if (!wanted.size) break;
        }
      }
      const result = await rpc("native", {
        ...args, entry, ...(partial && {patch}), ...(project && { project_name: project.name }), ...(names.length && { tag_names: names }),
      });
      if (result?.detached || result?.conflict) return fail("The link changed. Refresh before sharing again.");
      if (result?.busy) return busy();
      return result ? complete() : ended();
    }
    const grant = await rpc("dispatch", args);
    if (!grant) return ended();
    if (grant.detached || grant.conflict || (grant.target && args.newLink)) return fail("The link changed. Refresh before sharing again.");
    if (grant.pending)
      return fail("A previous share is unconfirmed. Check both timelines before continuing.");
    const { workspace, target } = grant;
    let dispatched = false;
    let switchedFromPrevious = false;
    try {
      if (!grant.token || !validId(workspace)) return ended();
      if (continuing && entry.stop) {
        if (!validId(target) || !validId(active.user)) return ended();
        const boundary = entry.stop;
        const checkLink = async () => {
          if (!await link(false, target) || !await rpc("verify",identity)) throw Error("Link changed");
        };
        const send = async (path:string, method = "GET", payload?:object) => {
          const response = await external(grant.token,path,{
            method, authorize:checkLink, ...(payload && {body:JSON.stringify(payload)}),
          });
          if (response.status === 401) await rpc("expired",{pair});
          if (!response.ok) throw Error("Unconfirmed timer switch");
          return response.json();
        };
        return await serializeTimerStart(active.user,async () => {
          const currentPath = "me/time_entries/current";
          const running = await send(currentPath);
          // Never restart an idle account or replace a newer timer.
          if (running === null || (validId(running?.id) && running.id !== target)) return complete();
          if (running?.id !== target || running.stop != null || running.server_deleted_at ||
              (running.user_id ?? running.uid) !== active.user ||
              (running.workspace_id ?? running.wid) !== workspace ||
              !(Date.parse(running.start) <= Date.parse(boundary))) return fail("Could not verify the shared timer.");
          const base = "workspaces/" + workspace + "/time_entries";
          const stopped = await send(base + "/" + target,"PUT",{stop:boundary});
          // Toggl may normalize the timestamp to whole seconds. Start from
          // its acknowledged value so both entries on this timeline touch.
          if (stopped?.id !== target ||
              Math.floor(Date.parse(stopped.stop)/1000) !== Math.floor(Date.parse(boundary)/1000))
            return fail("Could not confirm the shared stop. Check both timelines.");
          const latest = await send(currentPath);
          if (latest !== null) {
            if (validId(latest?.id) && latest.id !== target) return complete();
            return fail("Check whether the shared timer stopped.");
          }
          const next = await send(base,"POST",{
            workspace_id:workspace, created_with:"deeplog", start:stopped.stop, duration:-1,
            description:"", project_id:null, tag_ids:[],
          });
          if (!validId(next?.id) || next.id === target || next.stop != null ||
              Date.parse(next.start) !== Date.parse(stopped.stop))
            return fail("Could not confirm the private timer. Check both timelines.");
          return complete();
        });
      }
      // Finish lookup before stopping a predecessor. Omission preserves an
      // existing assignment on PUT and creates an unassigned entry on POST.
      if (matchProject) {
        const [sourceProject] = await store.rows("tracking_projects", q =>
          q.eq("workspace_source_id", row.workspace_id).eq("source_id", projectId).limit(1));
        if (sourceProject?.name?.trim()) {
          const project = await togglProject(grant.token, workspace, sourceProject.name, authorize);
          if (project) entry.project_id = project.id;
        }
      }
      if (matchTags && tagIds.length) {
        const tags = await store.rows("tracking_tags", q =>
          q.eq("workspace_source_id", row.workspace_id).in("source_id", tagIds));
        const names = tags.map(tag => tag.name).filter(name => name?.trim());
        if (names.length) {
          const ids = await matchingTagIds(workspaceItems(grant.token, workspace, "tags", authorize), names);
          if (ids.length) {
            entry.tag_ids = ids;
            // Add at the provider so a concurrent recipient edit cannot be lost.
            if (target) entry.tag_action = "add";
          }
        }
      }
      if (!entry.stop && (!partial || fields.includes("stop"))) {
        const current = await external(grant.token, "me/time_entries/current", { authorize });
        if (current.status === 401) await rpc("expired", { pair });
        if (!current.ok) return fail("Could not check your partner’s current timer.");
        const running = await current.json();
        if (running && running.id !== target) {
          // Only the first explicit share may switch timers. A later mirror
          // must never interrupt a timer the partner started independently.
          if (target || !args.create) return busy();
          if (
            !validId(running.id) ||
            (running.workspace_id ?? running.wid) !== workspace ||
            (running.user_id ?? running.uid) !== active.user ||
            !(Date.parse(running.start) <= Date.parse(entry.start))
          )
            return fail("Cannot switch a newer timer or one outside the connected workspace.");
          // Keep the partner's unrelated timer private. The shared start is
          // the only timestamp needed to locate the switch for review.
          if (operation) {
            const claim = await rpc("record", { ...identity, kind:"switch", fields:[],
              snapshot:{start:entry.start} });
            if (!claim?.recorded) return fail("Check the previous timer switch before sharing again.");
            switchRecorded = true;
          }
          const stopped = await external(grant.token, "workspaces/" + workspace + "/time_entries/" + running.id, {
            method: "PUT",
            authorize,
            body: JSON.stringify({ stop: entry.start }),
          });
          if (stopped.status === 401) await rpc("expired",{pair});
          const previous = stopped.ok ? await stopped.json() : null;
          if (
            previous?.id !== running.id ||
            Math.floor(Date.parse(previous.stop) / 1000) !== Math.floor(Date.parse(entry.start) / 1000)
          )
            return fail("Could not confirm your partner’s timer stopped. Check both timelines.");
          switchedFromPrevious = true;
        }
      }
      const duration = entry.stop
        ? Math.floor((Date.parse(entry.stop) - Date.parse(entry.start)) / 1000)
        : -1;
      const update = partial ? { ...patch,
        ...(entry.project_id && { project_id: entry.project_id }),
        ...(entry.tag_ids && { tag_ids: entry.tag_ids, tag_action: entry.tag_action }),
      } : entry;
      if (target && !Object.keys(update).length) return complete();
      const response = await external(
        grant.token,
        "workspaces/" + workspace + "/time_entries" + (target ? "/" + target : ""),
        {
          method: target ? "PUT" : "POST",
          authorize: async () => {
            // A queued edit can outlive the link while the pair stays active.
            if (!target) await authorize();
            else if (!(await link(false, target))) throw Error("Entry unlinked");
            if (target && partial && operation && !await rpc("verify",identity)) throw Error("Shared edit superseded");
            dispatched = true;
          },
          body: JSON.stringify(
            target ? update : { ...entry, duration, workspace_id: workspace, created_with: "deeplog" },
          ),
        },
      );
      if (!response.ok) {
        if (response.status === 401) await rpc("expired", { pair });
        if (response.status >= 400 && response.status < 500) dispatched = false;
        if (switchedFromPrevious)
          return fail("Your partner’s previous timer stopped, but Toggl did not confirm the new timer. Check both timelines.");
        return fail(
          response.status === 401
            ? "Your partner needs to reconnect Toggl."
            : "Toggl did not confirm the shared save.",
        );
      }
      const saved = await response.json();
      if (
        !validId(saved?.id) ||
        (target ? saved.id !== target : !(await rpc("finish", { pair, source, target: saved.id })))
      )
        return fail("Could not confirm the link. Check both timelines.");
      return await complete();
    } finally {
      // A lost POST acknowledgement must never lead to an automatic duplicate.
      if (!target && !dispatched) await rpc("release", { pair, source });
    }
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    return fail("Shared tracking could not confirm this action. Check both timelines.", 503);
  }
});
