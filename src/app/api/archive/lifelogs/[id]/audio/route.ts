import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { collectionAdmin } from "@/lib/collection/admin";
import { recordingAudio } from "@/lib/archive/playback.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const cache = new Map<string, { at: number; ready: boolean; audio: Promise<{ audio: Buffer; nextOffsetMs: number }> }>();

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  const { id } = await context.params;
  if (!/^(?:window:|preview:short-lines:)[a-f0-9]{64}$/.test(id)) {
    return auth.finish(NextResponse.json({ error: "Saved audio is unavailable for this recording." }, { status: 404 }));
  }
  const rawOffset = request.nextUrl.searchParams.get("offsetMs") ?? "0";
  const offsetMs = Number(rawOffset);
  if (!rawOffset.trim() || !Number.isFinite(offsetMs) || offsetMs < 0 || offsetMs >= 91000) {
    return auth.finish(NextResponse.json({ error: "Invalid audio position." }, { status: 400 }));
  }
  const key = auth.settings.ownerId + ":" + id + ":" + Math.round(offsetMs * 16);
  try {
    for (const [key, value] of cache) if (value.ready && Date.now() - value.at > 120_000) cache.delete(key);
    let entry = cache.get(key);
    if (!entry) {
      // Bound decoding work and memory, and coalesce repeat clicks on the same recording.
      if (cache.size >= 4) {
        const finished = [...cache].find(([, value]) => value.ready);
        if (finished) cache.delete(finished[0]);
        else return auth.finish(NextResponse.json({ error: "Audio is busy. Try again shortly." }, { status: 503 }));
      }
      const { client, bucket } = collectionAdmin();
      entry = { at: Date.now(), ready: false, audio: recordingAudio(client, auth.settings.ownerId, id, bucket, { binary: process.env.FFMPEG_BIN || "ffmpeg", offsetMs }) };
      cache.set(key, entry);
    }
    const { audio, nextOffsetMs } = await entry.audio;
    entry.ready = true;
    return auth.finish(new NextResponse(new Uint8Array(audio), { headers: {
      "Content-Type": "audio/wav", "Content-Length": String(audio.length),
      "X-Audio-Next-Offset-Ms": String(nextOffsetMs),
      "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    } }));
  } catch {
    cache.delete(key);
    return auth.finish(NextResponse.json({ error: "Saved audio could not be played. Please try again." }, { status: 503 }));
  }
}
