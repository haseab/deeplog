import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { decodeCursor, encodeCursor } from "@/lib/archive/parameters";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const auth = await archiveAuth(request, true);
  if (auth.response) return auth.response;
  try {
    const body = await request.json();
    if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 200 ||
        body.ids.some((id: unknown) => typeof id !== "string" || !id || id.length > 2048)) {
      throw new Error("Invalid recordings");
    }
    const cursor = decodeCursor(body.cursor || null);
    if (cursor && cursor.ordinal === undefined) throw new Error("Invalid cursor");
    const { data, error } = await auth.client.rpc("read_timeline_transcript", {
      p_ids: [...new Set(body.ids)], p_limit: 500,
      p_after_time: cursor?.time || null, p_after_id: cursor?.id || null, p_after_ordinal: cursor?.ordinal ?? null,
    });
    if (error) return auth.finish(NextResponse.json({ error: "Transcript unavailable." }, { status: 503 }));
    const items = data || [], last = items[items.length - 1];
    return auth.finish(NextResponse.json({ items,
      nextCursor: items.length === 500 && last
        ? encodeCursor({ time: last.lifelog_start_time, id: last.lifelog_id, ordinal: last.ordinal }) : null,
    }));
  } catch {
    return auth.finish(NextResponse.json({ error: "Invalid transcript request." }, { status: 400 }));
  }
}
