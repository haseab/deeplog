import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const state = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), preview: vi.fn(), ai: vi.fn() }));
vi.mock("@/lib/archive/auth", () => ({ archiveAuth: state.auth }));
vi.mock("@/lib/task-extraction/ai", () => ({ createTaskAI: state.ai }));
vi.mock("@/lib/task-extraction/preview", () => ({
  previewBatch: state.preview, PreviewError: class extends Error { status = 400; },
}));
import { GET } from "@/app/api/archive/history/route";
import { POST } from "@/app/api/archive/extraction-preview/route";
beforeEach(() => {
  vi.clearAllMocks();
  state.auth.mockResolvedValue({
    client: { rpc: state.rpc }, settings: { ownerId: "00000000-0000-4000-8000-000000000001" },
    finish: (response: NextResponse) => response,
  });
  state.rpc.mockResolvedValue({ data: [], error: null });
  state.ai.mockReturnValue({ extract: vi.fn(), review: vi.fn() });
  state.preview.mockResolvedValue({ dryRun: true, todoistEnabled: false });
  vi.stubEnv("OPENAI_API_KEY", "example-server-key");
});
afterEach(() => vi.unstubAllEnvs());
describe("restored dashboard API authorization", () => {
  it("denies history and preview before querying data or selecting provider credentials", async () => {
    state.auth.mockResolvedValue({ response: NextResponse.json({ error: "Sign-in required" }, { status: 401 }) });
    expect((await GET(new NextRequest("https://example.com/api/archive/history"))).status).toBe(401);
    expect((await POST(new NextRequest("https://example.com/api/archive/extraction-preview", { method: "POST", body: "{}" }))).status).toBe(401);
    expect(state.rpc).not.toHaveBeenCalled(); expect(state.ai).not.toHaveBeenCalled(); expect(state.preview).not.toHaveBeenCalled();
  });
  it("rejects invalid range input before database reads", async () => {
    const result = await GET(new NextRequest("https://example.com/api/archive/history?start=invalid"));
    expect(result.status).toBe(400); expect(state.rpc).not.toHaveBeenCalled();
  });
  it("uses server-held preview credentials and enforces write-origin authentication", async () => {
    const body = { startDate: "2026-01-05T00:00:00Z", endDate: "2026-01-06T00:00:00Z" };
    const result = await POST(new NextRequest("https://example.com/api/archive/extraction-preview", {
      method: "POST", body: JSON.stringify(body), headers: { "x-openai-api-key": "example-client-key" },
    }));
    expect(result.status).toBe(200); expect(state.auth.mock.calls[0][1]).toBe(true);
    expect(state.ai).toHaveBeenCalledWith("example-server-key");
    expect(state.preview.mock.calls[0][1]).toBe("archive:00000000-0000-4000-8000-000000000001");
    expect(state.preview.mock.calls[0][2]).not.toHaveProperty("create");
  });
  it("does not accept a caller-supplied owner or delivery options", async () => {
    const result = await POST(new NextRequest("https://example.com/api/archive/extraction-preview", {
      method: "POST", body: JSON.stringify({ owner: "someone-else", createTasks: true }),
    }));
    expect(result.status).toBe(400); expect(state.preview).not.toHaveBeenCalled();
  });
});
