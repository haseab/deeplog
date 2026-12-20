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
    const previous = request.cookies.get(cookie)?.value;
    if (request.method === "POST") {
      if (!sameOrigin(request.headers.get("origin"), settings)) return reply(null, 403);
      const invite = (await request.json().catch(() => null))?.invite;
      if (!validSecret(invite)) return reply(null, 400);
      const session = shareSecret();
      const { data, error } = await client.rpc("activate_tracking_viewer", {
        p_owner: settings.ownerId, p_invite: shareHash(invite),
        p_previous: validSecret(previous) ? shareHash(previous) : null, p_session: shareHash(session),
      });
      if (error) return reply(null, 503);
      if (!data) return reply(null, 410);
      const response = reply(null);
      response.cookies.set(cookie, session, {
        secure: true, httpOnly: true, sameSite: "strict", path: "/api/viewer", expires: new Date(data),
      });
      return response;
    }
    const session = previous;
    if (!validSecret(session)) return reply(null, 401);
    const from = request.nextUrl.searchParams.get("from");
    const to = request.nextUrl.searchParams.get("to");
    const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
    if (from !== null || to !== null) {
      if (!from || !to || !validDay(from) || !validDay(to) || from > to ||
          Date.parse(to) - Date.parse(from) > 30 * 86400000) return reply(null, 400);
    }
    const { data, error } = await client.rpc("tracking_viewer_entries", {
      p_from: from, p_to: to,
      p_owner: settings.ownerId, p_session: shareHash(session),
    });
    if (error) return reply(null, 503);
    return data ? reply(data) : reply(null, 401);
  } catch {
    return reply(null, 503);
  }
}

export { viewer as GET, viewer as POST };
