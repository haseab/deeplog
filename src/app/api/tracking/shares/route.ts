import { NextRequest } from "next/server";
import { ownerSettings } from "@/lib/auth/policy";
import { trackingRoute, trackingStore } from "@/lib/tracking/runtime";
import { shareHash, shareSecret } from "@/lib/tracking/share";

const fields = "id,label,viewer_count,expires_at";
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
  if (request.method === "DELETE" || request.method === "PATCH") {
    if (typeof body?.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) return reply(null, 400);
    if (request.method === "PATCH") {
      const secret = shareSecret();
      const { data, error } = await table.update({ invite_hash: shareHash(secret) })
        .eq("owner_id", owner).eq("id", body.id).lt("viewer_count", 3)
        .gt("expires_at", new Date().toISOString()).select(fields).maybeSingle();
      if (error || !data) return reply(null, error ? 503 : 409);
      return reply({ share: data, link: ownerSettings().origin + "/share#" + secret });
    }
    const { error } = await table.delete().eq("owner_id", owner).eq("id", body.id);
    return reply(null, error ? 503 : 200);
  }
  if (typeof body?.label !== "string" || !body.label.trim() || body.label.length > 80 ||
      body.access !== "tracker" || typeof body.expires !== "string" ||
      !(Date.parse(body.expires) > Date.now())) return reply(null, 400);
  const origin = ownerSettings().origin;
  const secret = shareSecret();
  const { data, error } = await table.insert({
    owner_id: owner, label: body.label.trim(), timeline: true,
    expires_at: new Date(body.expires).toISOString(), invite_hash: shareHash(secret),
  }).select(fields).single();
  return error ? reply(null, 503) : reply({ share: data, link: origin + "/share#" + secret }, 201);
});

export { manage as GET, manage as POST, manage as PATCH, manage as DELETE };
