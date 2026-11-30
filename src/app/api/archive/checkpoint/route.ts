import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { collectionAdmin } from "@/lib/collection/admin";

export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  const p = request.nextUrl.searchParams;
  const pendant = p.get("pendant"), stream = p.get("stream");
  if (!pendant || !/^[A-Za-z0-9_-]{1,200}$/.test(pendant) || !stream || !/^[0-9a-f-]{36}$/i.test(stream)) {
    return auth.finish(NextResponse.json({ error: "Invalid stream" }, { status: 400 }));
  }
  const { data, error } = await auth.client.from("device_checkpoints")
    .select("first_page,durable_through_page,transcribed_through_page,acknowledged_through_page")
    .eq("pendant_id", pendant).eq("stream_id", stream).maybeSingle();
  if (error) return auth.finish(NextResponse.json({ error: "Checkpoint unavailable" }, { status: 503 }));
  // Resolve recording time from the contiguous checkpoint, never the newest
  // completed object: newer objects may sit beyond an earlier missing range.
  let processedThroughRecordedAt: string | null = null;
  if (data?.transcribed_through_page != null) {
    const source = await auth.client.from("audio_chunks").select("recorded_end")
      .eq("pendant_id", pendant).eq("stream_id", stream)
      .eq("last_page", data.transcribed_through_page).not("transcribed_at", "is", null).maybeSingle();
    if (!source.error) processedThroughRecordedAt = source.data?.recorded_end ?? null;
  }
  return auth.finish(NextResponse.json({ ...(data || { first_page: null, durable_through_page: null, transcribed_through_page: null, acknowledged_through_page: null }),
    processed_through_recorded_at: processedThroughRecordedAt }));
}
export async function POST(request: NextRequest) {
  const auth = await archiveAuth(request, true);
  if (auth.response) return auth.response;
  try {
    const { pendant, stream, through } = await request.json();
    if (typeof pendant !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(pendant) ||
        typeof stream !== "string" || !/^[0-9a-f-]{36}$/i.test(stream) ||
        !Number.isSafeInteger(through) || through < 0) throw new Error("Invalid acknowledgement");
    const { client } = collectionAdmin();
    const { data, error } = await client.rpc("record_device_ack", { p_owner: auth.settings.ownerId, p_pendant: pendant, p_stream: stream, p_through: through });
    if (error || !data) return auth.finish(NextResponse.json({ error: "Acknowledgement exceeds the verified transcript checkpoint." }, { status: 409 }));
    return auth.finish(NextResponse.json({ ok: true }));
  } catch {
    return auth.finish(NextResponse.json({ error: "Acknowledgement could not be recorded." }, { status: 400 }));
  }
}
