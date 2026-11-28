import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { dateBound, decodeCursor, encodeCursor, pageSize } from "@/lib/archive/parameters";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  try {
    const params = request.nextUrl.searchParams;
    const limit = pageSize(params.get("limit"));
    const from = dateBound(params.get("from")), to = dateBound(params.get("to"));
    if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error("Invalid time range");
    const query = params.get("q") || "";
    if (query.length > 1024) throw new Error("Search is too long");
    if (query && query.length < 3 && !from && !to) throw new Error("Use at least 3 characters, or restrict the dates");
    const cursor = decodeCursor(params.get("cursor"));
    const mode = params.get("mode") || "transcript";
    if (!["transcript", "recording"].includes(mode)) throw new Error("Invalid search mode");
    const segments = Boolean(query) && mode === "transcript";
    if (segments && cursor && cursor.ordinal === undefined) throw new Error("Invalid search cursor");
    const args = {
      p_limit: limit, p_from: from, p_to: to,
      p_before_time: cursor?.time || null,
      ...(segments ? {
        p_query: query, p_before_lifelog_id: cursor?.id || null,
        p_before_ordinal: cursor?.ordinal ?? null,
      } : {
        p_before_id: cursor?.id || null,
        ...(query ? { p_query: query } : { p_starred_only: params.get("starred") === "true" }),
      }),
    };
    const rpc = !query && from && to ? "list_recording_overlaps" : query ? (segments ? "search_transcript_segments" : "search_lifelogs") : "list_lifelogs";
    if (rpc === "list_recording_overlaps") delete (args as Record<string, unknown>).p_starred_only;
    const { data, error } = await auth.client.rpc(rpc, args);
    if (error) return auth.finish(NextResponse.json({
      error: ["PGRST202", "PGRST205", "42P01"].includes(error.code)
        ? "The archive schema has not been installed yet." : "Archive query failed.",
    }, { status: 503 }));
    const rows = data || [];
    const last = rows[rows.length - 1];
    const nextCursor = rows.length === limit && last
      ? encodeCursor({ time: last.lifelog_start_time || last.start_time, id: last.lifelog_id || last.id,
          ...(segments ? { ordinal: last.ordinal } : {}) }) : null;
    return auth.finish(NextResponse.json({ kind: segments ? "segments" : "lifelogs", items: rows, nextCursor }));
  } catch (error) {
    return auth.finish(NextResponse.json({ error: error instanceof Error ? error.message : "Invalid query" }, { status: 400 }));
  }
}
