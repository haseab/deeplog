import { NextRequest } from "next/server";
import { isEncryptedDescription } from "@/lib/ai-summary";
import { ownerSettings } from "@/lib/auth/policy";
import { togglFetch } from "@/lib/toggl-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import {
  configuredTrackingClient,
  trackingRequest,
  trackingRoute,
  trackingStore,
} from "@/lib/tracking/runtime";
import { shareHash, shareSecret, validSecret } from "@/lib/tracking/share";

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
  if (host && !["invite", "status", "save", "unlink", "disconnect"].includes(action))
    return fail("Open the invitation on the website.", 403);
  try {
    if (action === "preview" || action === "accept" || action === "decline") {
      if (!validSecret(body.secret)) return ended();
      const hash = shareHash(body.secret);
      if (action === "decline") return (await rpc("decline", { hash })) ? reply(true) : ended();
      const preview = await rpc("preview", { hash });
      if (!preview) return ended();
      if (action === "preview") return reply(preview);
      if (store || !token || body.consent !== true)
        return fail("Connect a Toggl account and confirm sharing.", 400);
      const me = await external(token, "me");
      if (!me.ok) return fail("Check your Toggl session key.", 401);
      const { id: user, fullname: name } = await me.json();
      const workspaces = await external(token, "workspaces");
      const workspace = workspaces.ok ? (await workspaces.json())[0]?.id : null;
      if (!validId(user) || !validId(workspace)) return fail("No Toggl workspace available.");
      const connected = await rpc("accept", { hash, token, user, workspace, name });
      return connected ? reply(connected) : fail("Invite used, expired or for the same account.");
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
    if (action === "status") return reply(await rpc("status"));
    if (typeof pair !== "string") return ended();
    if (action === "disconnect") return (await rpc("disconnect", { pair })) ? reply(null) : ended();
    if (!validId(source)) return fail("Invalid entry.", 400);
    async function link(unlink: boolean, target?: number) {
      const { data, error } = await db.rpc("tracking_pair_link", {
        p_owner: settings.ownerId, p_actor: actor, p_pair: pair, p_source: source,
        p_unlink: unlink, p_target: target ?? null,
      });
      if (error) throw Error("Could not check sharing");
      return data === true;
    }
    if (action === "unlink") return (await link(true)) ? reply(true) : ended();
    if (action !== "save") return fail("Invalid entry.", 400);
    const args = { pair, source, create: body.create === true };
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
    const busy = () => fail("Your partner already has a timer running. Their timer was left alone.");
    if (!store) {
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
        ...args, entry, ...(project && { project_name: project.name }), ...(names.length && { tag_names: names }),
      });
      if (result?.busy) return busy();
      return result ? reply(true) : ended();
    }
    const grant = await rpc("dispatch", args);
    if (!grant) return ended();
    if (grant.pending)
      return fail("A previous share is unconfirmed. Check both timelines before continuing.");
    const { workspace, target } = grant;
    let dispatched = false;
    let switchedFromPrevious = false;
    try {
      if (!grant.token || !validId(workspace)) return ended();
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
      if (!entry.stop) {
        const current = await external(grant.token, "me/time_entries/current", { authorize });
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
          const stopped = await external(grant.token, "workspaces/" + workspace + "/time_entries/" + running.id, {
            method: "PUT",
            authorize,
            body: JSON.stringify({ stop: entry.start }),
          });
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
      const response = await external(
        grant.token,
        "workspaces/" + workspace + "/time_entries" + (target ? "/" + target : ""),
        {
          method: target ? "PUT" : "POST",
          authorize: async () => {
            // A queued edit can outlive the link while the pair stays active.
            if (!target) await authorize();
            else if (!(await link(false, target))) throw Error("Entry unlinked");
            dispatched = true;
          },
          body: JSON.stringify(
            target ? entry : { ...entry, duration, workspace_id: workspace, created_with: "deeplog" },
          ),
        },
      );
      if (!response.ok) {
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
      return reply(true);
    } finally {
      // A lost POST acknowledgement must never lead to an automatic duplicate.
      if (!target && !dispatched) await rpc("release", { pair, source });
    }
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    return fail("Shared tracking could not confirm this action. Check both timelines.", 503);
  }
});
