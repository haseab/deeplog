import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const state = vi.hoisted(() => ({ auth: vi.fn(), from: vi.fn(), eq: vi.fn(), checkpoint: { transcribed_through_page: 9 } as { transcribed_through_page: number | null }, sourceError: false }));
vi.mock("@/lib/archive/auth", () => ({ archiveAuth: state.auth }));
import { GET } from "@/app/api/archive/checkpoint/route";
const request = () => new NextRequest("https://example.com/api/archive/checkpoint?pendant=example-device&stream=00000000-0000-4000-8000-000000000001");
beforeEach(() => {
  vi.clearAllMocks(); state.checkpoint = { transcribed_through_page: 9 }; state.sourceError = false;
  state.auth.mockResolvedValue({ client: { from: state.from }, finish: (r: NextResponse) => r });
  state.from.mockImplementation((table: string) => {
    const query = { select: vi.fn(), eq: vi.fn(), not: vi.fn(), maybeSingle: vi.fn() };
    query.select.mockReturnValue(query); query.eq.mockImplementation((...args) => { state.eq(...args); return query; }); query.not.mockReturnValue(query);
    query.maybeSingle.mockImplementation(async () => table === "device_checkpoints"
      ? { data: state.checkpoint, error: null }
      : { data: { recorded_end: "2026-01-01T01:00:00Z" }, error: state.sourceError ? { code: "unavailable" } : null });
    return query;
  });
});
it("resolves recording time at the contiguous page boundary, not the newest completed source", async () => {
  const response = await GET(request());
  expect((await response.json()).processed_through_recorded_at).toBe("2026-01-01T01:00:00Z");
  expect(state.eq).toHaveBeenCalledWith("last_page", 9);
});
it("preserves safe acknowledgement checkpoint reads when optional timestamp lookup fails", async () => {
  state.sourceError = true;
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ transcribed_through_page: 9, processed_through_recorded_at: null });
});
it("does not invent a timestamp before any contiguous processing is confirmed", async () => {
  state.checkpoint = { transcribed_through_page: null };
  const response = await GET(request());
  expect((await response.json()).processed_through_recorded_at).toBeNull();
  expect(state.from).not.toHaveBeenCalledWith("audio_chunks");
});
it("requires authentication before reading recording times", async () => {
  state.auth.mockResolvedValue({ response: NextResponse.json({}, { status: 401 }) });
  expect((await GET(request())).status).toBe(401);
  expect(state.from).not.toHaveBeenCalled();
});
