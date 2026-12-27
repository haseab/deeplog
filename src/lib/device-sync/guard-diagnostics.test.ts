import { beforeEach, expect, it, vi } from "vitest";
import { traceTrackingOperation, withTrackingDiagnosticSink, type OperationDiagnostic, diagnosticIdentity } from "../tracking/operation-diagnostics";
const state = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock("./server", () => ({ protectionStore: async () => ({ call: state.inspect }) }));
import { protectEntryWrite } from "./guard";
const device = "10000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000002";
const protection = "30000000-0000-4000-8000-000000000003";
beforeEach(() => vi.clearAllMocks());
it("identifies unrelated timer-scope blockers and the decision without exposing identities", async () => {
  state.inspect.mockResolvedValue({ ledger: protection, versions: [{ id: protection, device: other, entryId: 99, version: 3, scope: "timer", state: "active" }] });
  const request = new Request("https://example.test/api/time-entries/split", { method: "POST", headers: { "x-deeplog-device-id": device } });
  const records: OperationDiagnostic[] = [];
  await withTrackingDiagnosticSink(record => records.push(record), async () => {
    await expect(traceTrackingOperation(request, "split-check", async () => {
      await protectEntryWrite(request as never, {} as never, 41, true);
      return Response.json({});
    })).rejects.toMatchObject({ code: "DEEPLOG_PENDING_VERSION" });
  });
  expect(records.find(record => record.phase === "decision")).toMatchObject({ operation: "split", targetEntryId: 41, reason: "foreign-protection", blockerCount: 1, blockerEntries: [99], blockerScopes: ["timer"], blockerDevices: [diagnosticIdentity(other)], blockerVersions: [3] });
  for (const id of [device, other, protection]) expect(JSON.stringify(records)).not.toContain(id);
});
it("records released selections separately from foreign active protections", async () => {
  state.inspect.mockResolvedValue({ ledger: protection, versions: [] });
  const request = new Request("https://example.test/api/time-entries/41", { method: "PATCH", headers: { "x-deeplog-device-id": device, "x-deeplog-protection-id": protection } });
  const records: OperationDiagnostic[] = [];
  await withTrackingDiagnosticSink(record => records.push(record), async () => {
    await expect(traceTrackingOperation(request, "edit-check", async () => {
      await protectEntryWrite(request as never, {} as never, 41);
      return Response.json({});
    })).rejects.toMatchObject({ code: "DEEPLOG_PROTECTION_RELEASED" });
  });
  expect(records.find(record => record.phase === "decision")).toMatchObject({ reason: "selected-protection-invalid", selectedPresent: false });
});

it("accepts only an absent native backup and never revives a released selection",async()=>{
  const request = new Request("https://example.test/api/time-entries/41",{method:"PATCH",headers:{
    "x-deeplog-device-id":device,"x-deeplog-protection-id":protection,"x-deeplog-backup":"unpublished",
  }});
  state.inspect.mockResolvedValue({versions:[]});
  const check=()=>protectEntryWrite(request as never,{} as never,41,false,false,true);
  expect(await check()).not.toHaveProperty("_deeplog_protection");
  await expect(protectEntryWrite(request as never,{} as never,41)).rejects.toMatchObject({status:409});
  state.inspect.mockResolvedValue({versions:[{id:protection,state:"resolved",device}]});
  await expect(check()).rejects.toMatchObject({status:409});
});
