import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const state = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/archive/auth", () => ({ archiveAuth: state.auth }));
import { GET } from "@/app/api/archive/status/route";
beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  state.auth.mockResolvedValue({ client: { rpc: state.rpc }, finish: (r: NextResponse) => r });
});
it("does not collect diagnostics before owner authentication", async () => {
  state.auth.mockResolvedValue({ response: NextResponse.json({}, { status: 401 }) });
  expect((await GET(new NextRequest("https://example.com/api/archive/status"))).status).toBe(401);
  expect(state.rpc).not.toHaveBeenCalled();
});
it("keeps queue status available when the diagnostics migration is unavailable", async () => {
  state.rpc.mockImplementation(async (name: string) => name === "collection_status"
    ? { data: { queued: 2 }, error: null } : { data: null, error: { code: "PGRST202" } });
  const response = await GET(new NextRequest("https://example.com/api/archive/status"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ queued: 2, processingEnabled: true, diagnostics: null });
});
it("returns owner-scoped diagnostics without accepting an owner parameter", async () => {
  state.rpc.mockImplementation(async (name: string) => ({ data: name === "collection_status"
    ? { queued: 2 } : { errorCode: "database_unavailable" }, error: null }));
  const response = await GET(new NextRequest("https://example.com/api/archive/status?owner=another-account"));
  expect(await response.json()).toEqual({ queued: 2, processingEnabled: true, diagnostics: { errorCode: "database_unavailable" } });
  expect(state.rpc).toHaveBeenCalledWith("collection_diagnostics");
});

it("exposes an intentional processing pause independently of old errors and worker heartbeats", async () => {
  vi.stubEnv("PENDANT_WORKER_ENABLED", "false");
  state.rpc.mockImplementation(async (name: string) => ({ data: name === "collection_status"
    ? { queued: 2, workerAvailable: false } : { errorCode: "transcription_interrupted" }, error: null }));
  const response = await GET(new NextRequest("https://example.com/api/archive/status"));
  expect(await response.json()).toMatchObject({ processingEnabled: false, queued: 2 });
});
