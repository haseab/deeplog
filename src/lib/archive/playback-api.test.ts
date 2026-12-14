import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const state = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), audio: vi.fn() }));
vi.mock("@/lib/archive/auth", () => ({ archiveAuth: state.auth }));
vi.mock("@/lib/collection/admin", () => ({ collectionAdmin: state.admin }));
vi.mock("@/lib/archive/playback.mjs", () => ({ recordingAudio: state.audio }));
import { GET } from "@/app/api/archive/lifelogs/[id]/audio/route";
const id = "window:" + "b".repeat(64);
beforeEach(() => {
  vi.clearAllMocks();
  state.auth.mockResolvedValue({ settings: { ownerId: "example-owner" }, finish: (r: NextResponse) => r });
  state.admin.mockReturnValue({ client: {}, bucket: "example-bucket" });
  state.audio.mockResolvedValue({ audio: Buffer.from("RIFFexample"), nextOffsetMs: 12000 });
});
it("requires authentication before reading saved audio", async () => {
  state.auth.mockResolvedValue({ response: NextResponse.json({ error: "Sign-in required" }, { status: 401 }) });
  const result = await GET(new NextRequest("https://example.com/api/archive/audio"), { params: Promise.resolve({ id }) });
  expect(result.status).toBe(401); expect(state.admin).not.toHaveBeenCalled(); expect(state.audio).not.toHaveBeenCalled();
});
it("serves owner-scoped private audio and coalesces repeat requests", async () => {
  const request = new NextRequest("https://example.com/api/archive/audio");
  const [a, b] = await Promise.all([GET(request, { params: Promise.resolve({ id }) }), GET(request, { params: Promise.resolve({ id }) })]);
  expect(a.status).toBe(200); expect(b.status).toBe(200);
  expect(a.headers.get("content-type")).toBe("audio/wav");
  expect(a.headers.get("x-audio-next-offset-ms")).toBe("12000");
  expect(a.headers.get("cache-control")).toBe("private, no-store");
  expect(state.audio).toHaveBeenCalledOnce();
  expect(state.audio.mock.calls[0].slice(1, 4)).toEqual(["example-owner", id, "example-bucket"]);
});
it("rejects unsupported IDs without accessing privileged storage", async () => {
  const result = await GET(new NextRequest("https://example.com/api/archive/audio"), { params: Promise.resolve({ id: "imported-recording" }) });
  expect(result.status).toBe(404); expect(state.admin).not.toHaveBeenCalled();
});
