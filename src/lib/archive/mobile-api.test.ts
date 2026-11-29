import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const state = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/archive/auth", () => ({ archiveAuth: state.auth }));
import { POST } from "@/app/api/archive/transcript/route";
import { GET as timeline } from "@/app/api/archive/timeline/route";

beforeEach(() => {
  vi.clearAllMocks();
  state.auth.mockResolvedValue({ client: { rpc: state.rpc }, finish: (response: NextResponse) => response });
  state.rpc.mockResolvedValue({ data: [], error: null });
});
describe("private mobile archive", () => {
  it("does not query transcripts before authorization", async () => {
    state.auth.mockResolvedValue({ response: NextResponse.json({ error: "Sign-in required" }, { status: 401 }) });
    const response = await POST(new NextRequest("https://example.com/api/archive/transcript", { method: "POST", body: JSON.stringify({ ids: ["example-recording"] }) }));
    expect(response.status).toBe(401); expect(state.rpc).not.toHaveBeenCalled();
  });
  it("bounds conversation requests and rejects malformed cursors", async () => {
    for (const body of [{ ids: [] }, { ids: Array(201).fill("example-recording") }, { ids: ["example-recording"], cursor: "broken" }]) {
      const response = await POST(new NextRequest("https://example.com/api/archive/transcript", { method: "POST", body: JSON.stringify(body) }));
      expect(response.status).toBe(400);
    }
    expect(state.rpc).not.toHaveBeenCalled();
  });
  it("uses owner-scoped database reads without accepting a caller's owner ID", async () => {
    const response = await POST(new NextRequest("https://example.com/api/archive/transcript", { method: "POST",
      body: JSON.stringify({ ids: ["example-recording", "example-recording"], owner: "untrusted-owner" }) }));
    expect(response.status).toBe(200);
    expect(state.rpc.mock.calls[0][1].p_ids).toEqual(["example-recording"]);
    expect(state.rpc.mock.calls[0][1]).not.toHaveProperty("p_owner");
    expect(state.auth.mock.calls[0][1]).toBe(true);
  });
  it("rejects reversed timeline bounds without a database query", async () => {
    const response = await timeline(new NextRequest("https://example.com/api/archive/timeline?from=2026-01-03T00:00:00Z&to=2026-01-02T00:00:00Z"));
    expect(response.status).toBe(400); expect(state.rpc).not.toHaveBeenCalled();
  });
});
