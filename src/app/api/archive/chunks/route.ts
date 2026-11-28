import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { collectionAdmin } from "@/lib/collection/admin";
import { validateBundle } from "@/lib/collection/flash.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const auth = await archiveAuth(request, true);
  if (auth.response) return auth.response;
  let bundle: ReturnType<typeof validateBundle>;
  try {
    if (Number(request.headers.get("content-length")) > 2097152) throw new Error("Bundle too large");
    const body = await request.text();
    if (Buffer.byteLength(body) > 2097152) throw new Error("Bundle too large");
    bundle = validateBundle(JSON.parse(body), { decodeAudio: false });
  } catch (error) {
    return auth.finish(NextResponse.json({ error: error instanceof Error ? error.message : "Invalid bundle" }, { status: 400 }));
  }
  try {
    const { client, bucket } = collectionAdmin();
    const key = [auth.settings.ownerId,bundle.canonical.pendantId,bundle.canonical.streamId,
      bundle.first + "-" + bundle.last + "-" + bundle.sha256 + ".json"].join("/");
    const uploaded = await client.storage.from(bucket).upload(key, bundle.bytes, { contentType: "application/json", upsert: false });
    if (uploaded.error) {
      // An uncertain upload is accepted only after reading back and verifying it.
      const existing = await client.storage.from(bucket).download(key);
      if (existing.error || !existing.data || !Buffer.from(await existing.data.arrayBuffer()).equals(bundle.bytes)) {
        return auth.finish(NextResponse.json({ error: "Durable upload could not be verified. Keep the local copy and retry." }, { status: 503 }));
      }
    }
    const { data, error } = await client.rpc("register_audio_chunk", {
      p_owner: auth.settings.ownerId, p_pendant: bundle.canonical.pendantId,
      p_stream: bundle.canonical.streamId, p_origin: bundle.canonical.firstPage,
      p_first: bundle.first, p_last: bundle.last, p_object: key, p_sha: bundle.sha256,
      p_size: bundle.bytes.length, p_start: bundle.start, p_end: bundle.end,
    });
    if (error) return auth.finish(NextResponse.json({ error: error.code === "23505" ? "Stored page content conflicts with this bundle." : "Chunk registration is unavailable. Keep the local copy and retry." }, { status: error.code === "23505" ? 409 : 503 }));
    return auth.finish(NextResponse.json({ chunkId: data.id, stored: true, transcribed: Boolean(data.transcribed_at) }));
  } catch {
    return auth.finish(NextResponse.json({ error: "Collection is not configured yet. Keep the local copy." }, { status: 503 }));
  }
}
