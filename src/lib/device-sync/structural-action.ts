import type { NextRequest } from "next/server";
import { trackingStore, TrackingError } from "../tracking/runtime";
import { protectEntryWrite, expectedTiming } from "./guard";
import { uuidPattern } from "./model";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";

/** Native structural changes have one receipt and one database transaction. */
export async function applyEntryTransform(request: NextRequest, session: SessionApiSetup, action: "split" | "combine", input: Record<string, unknown>) {
  const store = await trackingStore();
  if (!store) return null;
  const key = request.headers.get("x-deeplog-request-id");
  if (!key || !uuidPattern.test(key)) throw new TrackingError("A stable entry operation ID is required.", 400);
  const writer = request.headers.get("x-deeplog-writer-id");
  const sequenceHeader = request.headers.get("x-deeplog-operation-sequence");
  const sequence = sequenceHeader === null ? null : Number(sequenceHeader);
  if (writer && !uuidPattern.test(writer)) throw new TrackingError("Invalid operation writer.", 400);
  if (sequence !== null && (!Number.isSafeInteger(sequence) || sequence <= 0)) throw new TrackingError("Invalid operation sequence.", 400);
  const ids = action === "split" ? [input.entryId] : Array.isArray(input.entryIds) ? input.entryIds : [input.currentEntryId, input.olderEntryId];
  if (ids.length < (action === "split" ? 1 : 2) || ids.length > 100 || new Set(ids).size !== ids.length || !ids.every(id => Number.isSafeInteger(id) && Number(id) > 0)) throw new TrackingError("Invalid entry operation targets.", 400);
  if (action === "split" && (typeof input.offsetMinutes !== "number" || !Number.isFinite(input.offsetMinutes))) throw new TrackingError("Invalid split offset.", 400);
  if (input.at !== undefined && (typeof input.at !== "string" || !Number.isFinite(Date.parse(input.at)))) throw new TrackingError("Invalid operation time.", 400);
  const expected: Record<string, unknown> = {};
  if (input.expected && typeof input.expected === "object" && !Array.isArray(input.expected)) {
    for (const id of ids) {
      const baseline = (input.expected as Record<string, unknown>)[String(id)];
      if (baseline !== undefined) expected[String(id)] = expectedTiming({ _deeplog_expected: baseline });
    }
  }
  for (const id of ids) await protectEntryWrite(request, session, Number(id));
  return await store.rpc("tracking_entry_transform", {
    p_workspace: session.workspaceId, p_action: action, p_key: key,
    p_device: request.headers.get("x-deeplog-device-id") ?? "00000000-0000-4000-8000-000000000000",
    p_writer: writer,
    p_sequence: sequence,
    p_body: { entryIds: ids, expected, ...(action === "split" ? { offsetMinutes: input.offsetMinutes, isReverse: input.isReverse === true } : { reverse: input.reverse === true }), at: input.at ?? null },
  });
}
