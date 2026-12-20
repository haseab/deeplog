import { NextRequest } from "next/server";
import { ownerSettings } from "@/lib/auth/policy";
import { trackingRoute, trackingStore } from "@/lib/tracking/runtime";
import { shareHash, shareSecret } from "@/lib/tracking/share";

const fields = "id,label,timeline,created_at,expires_at,activated_at";
function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

const manage = trackingRoute(async (request: NextRequest) => {
  const store = await trackingStore();
  if (!store) return reply(null, 401);
  const table = store.client.from("tracking_shares");
  const owner = store.config.ownerId;
  if (request.method === "GET") {
    const { data, error } = await table.select(fields).eq("owner_id", owner)
      .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false });
    return error ? reply(null, 503) : reply(data);
  }
  const body = await request.json().catch(() => null);
  if (request.method === "DELETE") {
    if (typeof body?.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return reply(null, 400);
    const { error } = await table.delete().eq("owner_id", owner).eq("id", body.id);
    return reply(null, error ? 503 : 200);
  }
  if (typeof body?.label !== "string" || !body.label.trim() || body.label.length > 80 ||
      typeof body.timeline !== "boolean" || typeof body.expires !== "string" ||
      !(Date.parse(body.expires) > Date.now())) return reply(null, 400);
  const origin = ownerSettings().origin;
  const secret = shareSecret();
  const { data, error } = await table.insert({
    owner_id: owner, label: body.label.trim(), timeline: body.timeline,
    expires_at: new Date(body.expires).toISOString(), invite_hash: shareHash(secret),
  }).select(fields).single();
  return error ? reply(null, 503) : reply({ share: data, link: origin + "/share#" + secret }, 201);
});

export { manage as GET, manage as POST, manage as DELETE };
