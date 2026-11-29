import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { dateBound, decodeCursor, encodeCursor, pageSize } from "@/lib/archive/parameters";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  try {
    const p = request.nextUrl.searchParams;
    const from = dateBound(p.get("from")), to = dateBound(p.get("to"));
    if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error("Invalid date range");
    const limit = pageSize(p.get("limit"), 50, 100);
    const cursor = decodeCursor(p.get("cursor"));
    const { data, error } = await auth.client.rpc("list_recording_timeline", {
      p_limit: limit, p_from: from, p_to: to,
      p_before_time: cursor?.time || null, p_before_id: cursor?.id || null,
    });
    if (error) return auth.finish(NextResponse.json({ error: "Timeline unavailable." }, { status: 503 }));
    const items = data || [], last = items[items.length - 1];
    return auth.finish(NextResponse.json({
      items, nextCursor: items.length === limit && last ? encodeCursor({ time: last.start_time, id: last.id }) : null,
    }));
  } catch {
    return auth.finish(NextResponse.json({ error: "Invalid timeline query." }, { status: 400 }));
  }
}
