import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { dateBound, pageSize } from "@/lib/archive/parameters";

export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  try {
    const { id } = await params;
    if (!id || id.length > 2048) throw new Error("Invalid recording ID");
    const limit = pageSize(request.nextUrl.searchParams.get("limit"), 200, 1000);
    const value = request.nextUrl.searchParams.get("after") || "-1";
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < -1) throw new Error("Invalid segment cursor");
    let after = Number(value);
    const at = dateBound(request.nextUrl.searchParams.get("at"));
    if (at && after === -1) {
      const anchor = await auth.client.rpc("transcript_time_cursor", { p_lifelog_id: id, p_at: at });
      if (anchor.error) throw new Error("Time cursor could not be read");
      after = anchor.data;
    }
    const { data, error } = await auth.client.rpc("get_transcript_segments", { p_lifelog_id: id, p_limit: limit, p_after_ordinal: after });
    if (error) return auth.finish(NextResponse.json({ error: "Transcript could not be retrieved." }, { status: 503 }));
    const rows = data || [];
    return auth.finish(NextResponse.json({ items: rows, nextAfter: rows.length === limit ? rows[rows.length - 1].ordinal : null }));
  } catch (error) {
    return auth.finish(NextResponse.json({ error: error instanceof Error ? error.message : "Invalid request" }, { status: 400 }));
  }
}
