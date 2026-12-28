import { serializeTimerStart } from "@/lib/serialize-timer-start";
import { protectEntryWrite } from "@/lib/device-sync/guard";
import { providerSteps } from "@/lib/device-sync/provider-steps";
import { trackingRoute, TrackingError } from "@/lib/tracking/runtime";
import { pairedMutation, applyEntryTransform, transformResponse } from "@/lib/device-sync/structural-action";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { type NextRequest } from "next/server";
import { createErrorResponse, setupSessionApi } from "../session-utils";

async function handlePOST(request: NextRequest) {
  let dispatched = false;
  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId } = session;
    const body = await request.json();
    const { currentEntryId, olderEntryId, reverse = false } = body;

    if ((!currentEntryId || !olderEntryId) && !Array.isArray(body.entryIds)) {
      return createErrorResponse("currentEntryId and olderEntryId are required", 400);
    }
    if (Array.isArray(body.entryIds) && body.entryIds.length > 2 && await pairedMutation(session,body.entryIds))
      return createErrorResponse("Combine shared entries two at a time.",409);
    const native = await applyEntryTransform(request, session, "combine", body);
    if (native) return transformResponse(request, session, body._deeplog_pair, native);

    if (![currentEntryId, olderEntryId].every(id => Number.isSafeInteger(id) && id > 0) ||
        currentEntryId === olderEntryId) return createErrorResponse("Invalid combine entries", 400);

    if (body.group && await pairedMutation(session, [currentEntryId, olderEntryId]))
      return createErrorResponse("Combine shared entries two at a time.", 409);

    // Read and change the timer under the same per-user lock as starts.
    return await serializeTimerStart(session.userId, async () => {
      // In reverse mode, keep current entry's metadata instead of older entry's
      const entryToKeepId = reverse ? currentEntryId : olderEntryId;
      const entryToDeleteId = reverse ? olderEntryId : currentEntryId;

      const read = async (id: number | "current") => {
        const response = await togglFetch(
          `https://track.toggl.com/api/v9/me/time_entries/${id}`,
          { headers: { Authorization: `Bearer ${sessionToken}` }, cache: "no-store" }
        );
        if (response.status === 401) throw new TrackingError("Session expired", 401);
        if (!response.ok) throw new TrackingError("Could not verify the saved timer.", response.status);
        const row = await response.json();
        if (!row || (id !== "current" && row.id !== id) ||
            (row.workspace_id ?? row.wid) !== workspaceId ||
            (row.user_id ?? row.uid) !== session.userId ||
            !Number.isFinite(Date.parse(row.start)) ||
            (row.stop !== null && !Number.isFinite(Date.parse(row.stop)))) {
          throw new TrackingError("Could not verify the saved timer.", 409);
        }
        return row;
      };
      const currentEntry = await read(currentEntryId);
      const olderEntry = await read(olderEntryId);

      const step = providerSteps(request, session, "combine");
      for (const row of [currentEntry, olderEntry]) {
        const base = body.expected?.[row.id];
        if (base && (Date.parse(base.start) !== Date.parse(row.start) ||
            (base.stop ? Date.parse(base.stop) : null) !== (row.stop ? Date.parse(row.stop) : null)))
          throw new TrackingError("The entries changed. Refresh before combining.",409,"DEEPLOG_STALE_ENTRY");
        await protectEntryWrite(request,session,row.id);
      }

      // Determine if current entry is running
      const isCurrentEntryRunning = currentEntry.stop === null;
      const clock = isCurrentEntryRunning ? await read("current") : null;
      if (olderEntry.stop === null || Date.parse(olderEntry.start) > Date.parse(currentEntry.start) ||
          (clock && (clock.id !== currentEntryId || clock.stop !== null ||
            Date.parse(clock.start) !== Date.parse(currentEntry.start)))) {
        throw new TrackingError("Review the saved timer order.", 409, "DEEPLOG_STALE_ENTRY");
      }

      // Preserve any concurrent metadata changes on the survivor.
      const earliestStart = olderEntry.start;
      const end = body.group && Date.parse(olderEntry.stop) > Date.parse(currentEntry.stop)
        ? olderEntry.stop : currentEntry.stop;
      const updateBody = { start: earliestStart,
        ...(isCurrentEntryRunning ? {stop:null, duration:-1} : {stop:end}) };

      await step("begin", entryToKeepId);
      dispatched = true;
      const updateResponse = await togglFetch(
        `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${entryToKeepId}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify(updateBody),
        }
      );

      if (!updateResponse.ok) {
        if (updateResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        throw new Error(`Could not extend the entry.`);
      }

      // A 2xx is already an external effect, even if the body is lost or stale.
      await step("updated", entryToKeepId);
      const uncertain = () => new TrackingError(
        "Check both saved entries before continuing.", 409, "DEEPLOG_CHECK_RECEIPT"
      );
      const matches = (row: typeof currentEntry) =>
        row?.id === entryToKeepId && Date.parse(row.start) === Date.parse(earliestStart) &&
        (isCurrentEntryRunning ? row.stop === null : Date.parse(row.stop) === Date.parse(end));
      let updatedEntry = await updateResponse.json().catch(() => null);
      if (!matches(updatedEntry)) updatedEntry = await read(entryToKeepId);
      if (!matches(updatedEntry)) throw uncertain();
      // A running combine transfers ownership of the live clock. Never delete
      // the original clock until the current-entry endpoint confirms the move.
      if (isCurrentEntryRunning && !matches(await read("current"))) throw uncertain();

      const original = reverse ? olderEntry : currentEntry;
      const discard = await read(entryToDeleteId);
      // Starting the survivor can stop the old clock. Any other change to the
      // discarded row requires review, including edits from outside DeepLog.
      if (discard.start !== original.start ||
          (discard.stop !== original.stop && !(isCurrentEntryRunning && !reverse && discard.stop)) ||
          discard.description !== original.description || discard.project_id !== original.project_id ||
          discard.billable !== original.billable || discard.task_id !== original.task_id ||
          discard.server_deleted_at ||
          JSON.stringify(discard.tag_ids) !== JSON.stringify(original.tag_ids)) throw uncertain();
      await protectEntryWrite(request, session, entryToDeleteId);
      await step("deleting", entryToDeleteId);
      const deleteResponse = await togglFetch(
        `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${entryToDeleteId}`,
        {
          method: "DELETE",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
        }
      );

      if (!deleteResponse.ok) {
        throw new TrackingError("Time extended. Check the second entry before trying again.", 503, "DEEPLOG_CHECK_RECEIPT");
      }
      await step("confirmed", entryToKeepId);
      return transformResponse(request, session, body._deeplog_pair, {
        updatedEntry,
        deletedEntryId: entryToDeleteId,
        message: isCurrentEntryRunning
          ? `Combined entries - ${reverse ? "current" : "older"} entry is now running`
          : "Combined entries successfully",
      });
    });
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    if (error instanceof TrackingError && error.status === 401) return createErrorResponse("Session expired", 401);
    if (dispatched && !(error instanceof TrackingError && [402,429].includes(error.status))) {
      return createErrorResponse("Check both saved entries before continuing.", 409, "DEEPLOG_CHECK_RECEIPT");
    }
    if (error instanceof TrackingError) throw error;

    if (error instanceof Error) {
      if (error.message === "Toggl session token is required") {
        return createErrorResponse(error.message, 400);
      }
      if (
        error.message.includes("session expired") ||
        error.message.includes("reauthenticate")
      ) {
        return createErrorResponse(error.message, 401);
      }
      if (error.message === "No workspaces found") {
        return createErrorResponse(error.message, 404);
      }
    }

    return createErrorResponse(
      error instanceof Error ? error.message : "Failed to combine time entries"
    );
  }
}

export const POST = trackingRoute(handlePOST);
