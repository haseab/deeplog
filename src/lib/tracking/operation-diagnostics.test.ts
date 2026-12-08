import { expect, it, vi } from "vitest";
import { diagnosticIdentity, operationInput, operationName, recordOperationDecision, traceTrackingOperation, withTrackingDiagnosticSink, type OperationDiagnostic } from "./operation-diagnostics";

it("distinguishes structural operations from generic creates and time edits", () => {
  for (const action of ["split", "combine", "align", "bulk"]) expect(operationName(`/api/time-entries/${action}`, "POST")).toBe(action);
  expect(operationInput("/api/time-entries/41", "PATCH", { start: "private time", description: "private text" })).toEqual({ operation: "edit-time", changedFields: ["start", "description"] });
  expect(operationInput("/api/time-entries", "POST", { _deeplog_action: "start" }).operation).toBe("start");
  expect(operationInput("/api/time-entries/combine", "POST", { currentEntryId: 41, olderEntryId: 42, reverse: true })).toMatchObject({ operation: "combine", currentEntryId: 41, olderEntryId: 42, reverse: true });
});

it("records an ordered split and its actual rejection without private body/header values", async () => {
  const records: OperationDiagnostic[] = [];
  const device = "10000000-0000-4000-8000-000000000001";
  const request = new Request("https://example.test/api/time-entries/split?secret=private-query", {
    method: "POST", headers: { "x-deeplog-device-id": device, authorization: "private-token" },
    body: JSON.stringify({ entryId: 41, offsetMinutes: 5, isReverse: true, description: "private-description", account: "private-account" }),
  });
  const response = await withTrackingDiagnosticSink(record => records.push(record), () => traceTrackingOperation(request, "request-a", async () => {
    await request.json();
    recordOperationDecision({ reason: "foreign-protection", blockerCount: 1 });
    return Response.json({ code: "DEEPLOG_PENDING_VERSION", error: "private-error" }, { status: 409 });
  }));
  expect(response.status).toBe(409);
  await vi.waitFor(() => expect(records.some(record => record.phase === "complete")).toBe(true));
  expect(records[0]).toMatchObject({ operation: "split", phase: "begin", device: diagnosticIdentity(device) });
  expect(records.find(record => record.phase === "input")).toMatchObject({ entryId: 41, offsetMinutes: 5, isReverse: true });
  expect(records.find(record => record.phase === "decision")).toMatchObject({ requestId: "request-a", reason: "foreign-protection" });
  expect(records.at(-1)).toMatchObject({ operation: "split", status: 409, outcome: "rejected", code: "DEEPLOG_PENDING_VERSION" });
  const logged = JSON.stringify(records);
  for (const privateValue of [device, "private-query", "private-token", "private-description", "private-account", "private-error", "example.test"]) expect(logged).not.toContain(privateValue);
});

it("does not change a save or log reads when diagnostics fail", async () => {
  const logger = vi.fn(() => { throw Error("Logger unavailable"); });
  const saved = Response.json({ id: 41 });
  await expect(withTrackingDiagnosticSink(logger, () => traceTrackingOperation(new Request("https://example.test/api/time-entries", { method: "POST", body: "invalid-json" }), "request-b", async () => saved))).resolves.toBe(saved);
  const readLogger = vi.fn();
  await withTrackingDiagnosticSink(readLogger, () => traceTrackingOperation(new Request("https://example.test/api/time-entries"), "read", async () => saved));
  expect(readLogger).not.toHaveBeenCalled();
});

it("bounds body diagnostics and preserves the original payload", async () => {
  const records: OperationDiagnostic[] = [];
  const body = JSON.stringify({ description: "x".repeat(40_000), entryId: 41 });
  const request = new Request("https://example.test/api/time-entries/split", { method: "POST", body });
  await withTrackingDiagnosticSink(record => records.push(record), () => traceTrackingOperation(request, "large", async () => {
    expect(await request.text()).toBe(body);
    return Response.json({ id: 42 });
  }));
  await vi.waitFor(() => expect(records.some(record => record.phase === "complete")).toBe(true));
  expect(records.find(record => record.phase === "input")).not.toHaveProperty("entryId");
  expect(JSON.stringify(records).length).toBeLessThan(2000);
});

it("keeps concurrent request contexts separate and reports thrown failures", async () => {
  const records: OperationDiagnostic[] = [];
  await withTrackingDiagnosticSink(record => records.push(record), async () => {
    await Promise.all(["split", "combine"].map(action => traceTrackingOperation(new Request(`https://example.test/api/time-entries/${action}`, { method: "POST" }), action, async () => {
      await Promise.resolve();
      recordOperationDecision({ reason: action });
      return Response.json({});
    })));
    const failure = Object.assign(Error("private-message"), { code: "DEEPLOG_STORAGE_ERROR" });
    await expect(traceTrackingOperation(new Request("https://example.test/api/time-entries/41", { method: "PATCH" }), "throw", async () => { throw failure; })).rejects.toBe(failure);
  });
  expect(records.filter(record => record.phase === "decision").map(record => [record.requestId, record.reason])).toEqual([["split", "split"], ["combine", "combine"]]);
  expect(records.find(record => record.outcome === "threw")).toMatchObject({ requestId: "throw", code: "DEEPLOG_STORAGE_ERROR" });
  expect(JSON.stringify(records)).not.toContain("private-message");
});
