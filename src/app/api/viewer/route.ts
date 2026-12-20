import { NextRequest, NextResponse } from "next/server";
import { ownerSettings, sameOrigin } from "@/lib/auth/policy";
import { configuredTrackingClient } from "@/lib/tracking/runtime";
import { shareHash, shareSecret, validSecret } from "@/lib/tracking/share";

const cookie = "__Secure-dl-viewer";
function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function viewer(request: NextRequest) {
  try {
    const settings = ownerSettings();
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!key) return reply(null, 503);
    const client = configuredTrackingClient({ url: settings.url, key, ownerId: settings.ownerId });
    if (request.method === "POST") {
      if (!sameOrigin(request.headers.get("origin"), settings)) return reply(null, 403);
      const invite = (await request.json().catch(() => null))?.invite;
      if (!validSecret(invite)) return reply(null, 400);
      const session = shareSecret();
      const { data, error } = await client.rpc("claim_tracking_share", {
        p_owner: settings.ownerId, p_invite: shareHash(invite), p_session: shareHash(session),
      });
      if (error) return reply(null, 503);
      if (!data) return reply(null, 410);
      const response = reply(null);
      response.cookies.set(cookie, session, {
        secure: true, httpOnly: true, sameSite: "strict", path: "/api/viewer", expires: new Date(data),
      });
      return response;
    }
    const session = request.cookies.get(cookie)?.value;
    if (!validSecret(session)) return reply(null, 401);
    const { data, error } = await client.rpc("read_tracking_share", {
      p_owner: settings.ownerId, p_session: shareHash(session),
    });
    if (error) return reply(null, 503);
    return data ? reply(data) : reply(null, 401);
  } catch {
    return reply(null, 503);
  }
}

export { viewer as GET, viewer as POST };
