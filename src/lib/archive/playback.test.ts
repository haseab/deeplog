import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { recordingAudio } from "./playback.mjs";
import { pcmWave } from "../../../scripts/limitless/audio.mjs";
const id = "preview:short-lines:" + "a".repeat(64);
function integer(n: number) { const out = []; do { out.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(out); }
const field = (i: number, n: number) => Buffer.concat([integer(i * 8), integer(n)]);
const bytes = (i: number, b: Buffer) => Buffer.concat([integer(i * 8 + 2), integer(b.length), b]);
function fixture({ corrupt = false, missing = false, tooLong = false } = {}) {
  const body = Buffer.concat([field(1, 1767225600000), bytes(3, bytes(2, bytes(4, Buffer.from([0xb0, 0, 1]))))]);
  const page = bytes(2, Buffer.concat([field(2, 1), field(3, 1), field(5, 0), bytes(6, body)]));
  const raw = Buffer.from(JSON.stringify({ pendantId: "example-pendant", streamId: "example-stream", pages: [page.toString("base64")] }));
  const download = vi.fn(async () => ({ data: new Blob([new Uint8Array(raw)]), error: null }));
  const rpc = vi.fn(async () => ({ data: missing ? null : {
    chunk: { id: "chunk-a", object_key: "object-a", sha256: corrupt ? "f".repeat(64) : createHash("sha256").update(raw).digest("hex"), byte_size: raw.length, pendant_id: "example-pendant", stream_id: "example-stream" },
    fromSample: 10, toSample: tooLong ? 16000 * 92 : 150, nextOffsetSamples: 140, clockAnchors: [],
  }, error: null }));
  return { client: { rpc, storage: { from: () => ({ download }) } }, download, rpc };
}
describe("single-upload playback", () => {
  it("uses one owner-scoped joined lookup and downloads exactly one source", async () => {
    const f = fixture(), pcm = Buffer.alloc(320); for (let i = 0; i < 160; i++) pcm.writeInt16LE(i, i * 2);
    const decode = vi.fn(async () => pcmWave(pcm));
    const result = await recordingAudio(f.client, "example-owner", id, "example-bucket", { decode });
    expect(result.audio.subarray(44)).toEqual(pcm.subarray(20, 300));
    expect(result.audio.readUInt32LE(40)).toBe(280);
    expect(result.nextOffsetMs).toBe(8.75);
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("recording_audio_source", { p_owner: "example-owner", p_recording: id, p_offset_samples: 0 });
    expect(f.download).toHaveBeenCalledExactlyOnceWith("object-a");
    expect(decode).toHaveBeenCalledOnce();
  });
  it("passes the clicked position to source selection without fetching adjacent files", async () => {
    const f = fixture();
    await recordingAudio(f.client, "example-owner", id, "bucket", { offsetMs: 2, decode: async () => pcmWave(Buffer.alloc(320)) });
    expect(f.rpc.mock.calls[0]).toEqual(["recording_audio_source", { p_owner: "example-owner", p_recording: id, p_offset_samples: 32 }]);
    expect(f.download).toHaveBeenCalledOnce();
  });
  it("refuses missing or unsupported recordings before accessing storage", async () => {
    const f = fixture({ missing: true });
    await expect(recordingAudio(f.client, "example-owner", "another-recording", "bucket")).rejects.toThrow("audio_not_available");
    await expect(recordingAudio(f.client, "example-owner", id, "bucket")).rejects.toThrow("audio_not_available");
    expect(f.download).not.toHaveBeenCalled();
  });
  it("rejects corrupt sources and invalid sample ranges", async () => {
    const decode = vi.fn(), f = fixture({ corrupt: true });
    await expect(recordingAudio(f.client, "example-owner", id, "bucket", { decode })).rejects.toThrow("audio_integrity_failed");
    expect(decode).not.toHaveBeenCalled();
    const large = fixture({ tooLong: true });
    await expect(recordingAudio(large.client, "example-owner", id, "bucket", { decode })).rejects.toThrow("audio_integrity_failed");
    expect(large.download).not.toHaveBeenCalled();
  });
});
