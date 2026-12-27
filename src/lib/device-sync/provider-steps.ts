import { createClient } from "@supabase/supabase-js";
import type { SessionApiSetup } from "@/app/api/time-entries/session-utils";
import {
  trackingConfiguration,
  trackingStore,
  TrackingError,
} from "../tracking/runtime";
import { uuidPattern } from "./model";

type Kind = "start" | "split" | "combine" | "edit" | "delete";
type Phase = "claimed" | "updated" | "creating" | "deleting" | "confirmed";
type Receipt = {
  kind?: Kind;
  phase?: Phase;
  source?: number;
  result?: number;
  duplicate?: boolean;
};

async function step(
  session: SessionApiSetup,
  key: string,
  kind: Kind | null,
  phase: Phase | "read",
  id?: number,
): Promise<Receipt> {
  const config = trackingConfiguration.getStore();
  const url = config?.url ?? process.env.SUPABASE_URL;
  const secret = config?.key ?? process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret)
    throw new TrackingError("Save verification unavailable.");
  const client = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.rpc("tracking_provider_step", {
    p_actor: session.userId,
    p_workspace: session.workspaceId,
    p_operation: key,
    p_kind: kind,
    p_phase: phase,
    p_id: id ?? null,
  });
  if (
    error ||
    !data ||
    (phase !== "read" && !data.duplicate && data.phase !== phase)
  )
    throw new TrackingError("Could not verify the save step.");
  return data;
}

export function providerReceipt(session: SessionApiSetup, key: string) {
  return step(session, key, null, "read");
}

// A duplicate may represent an interrupted request. Never issue a second
// upstream write, even when the earlier caller did not receive its reply.
export function providerSteps(
  request: Request,
  session: SessionApiSetup,
  kind: Kind,
) {
  const key = request.headers.get("x-deeplog-request-id");
  let claimed = false;
  return async (phase: Exclude<Phase, "claimed"> | "begin", id?: number) => {
    if (!key || (await trackingStore())) return; // legacy clients and native transactions
    if (!uuidPattern.test(key))
      throw new TrackingError("Invalid request ID.", 400);
    if (!claimed) {
      const result = await step(session, key, kind, "claimed", id);
      if (result.duplicate)
        throw new TrackingError(
          "Check the previous save before continuing.",
          503,
          "DEEPLOG_CHECK_RECEIPT",
        );
      claimed = true;
    }
    if (phase !== "begin") await step(session, key, kind, phase, id);
  };
}
