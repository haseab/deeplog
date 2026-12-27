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

    // Read and change the timer under the same per-user lock as starts.
    return await serializeTimerStart(session.userId, async () => {
      // In reverse mode, keep current entry's metadata instead of older entry's
      const entryToKeepId = reverse ? currentEntryId : olderEntryId;
      const entryToDeleteId = reverse ? olderEntryId : currentEntryId;

      // Fetch both entries
      const [currentEntryResponse, olderEntryResponse] = await Promise.all([
        togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${currentEntryId}`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
        }),
        togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${olderEntryId}`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
        }),
      ]);

      if (!currentEntryResponse.ok) {
        if (currentEntryResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        throw new Error("Failed to fetch current entry");
      }

      if (!olderEntryResponse.ok) {
        if (olderEntryResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        throw new Error("Failed to fetch older entry");
      }

      const currentEntry = await currentEntryResponse.json();
      const olderEntry = await olderEntryResponse.json();

      if (currentEntry?.id !== currentEntryId || olderEntry?.id !== olderEntryId)
        return createErrorResponse("Could not verify both entries", 409);

      const step = providerSteps(request, session, "combine");
      for (const row of [currentEntry, olderEntry]) {
        const base = body.expected?.[row.id];
        if (base && (Date.parse(base.start) !== Date.parse(row.start) ||
            (base.stop ? Date.parse(base.stop) : null) !== (row.stop ? Date.parse(row.stop) : null)))
          throw new TrackingError("The entries changed. Refresh before combining.",409,"DEEPLOG_STALE_ENTRY");
        await protectEntryWrite(request,session,row.id);
      }

      // Determine if current entry is running
      const isCurrentEntryRunning = !currentEntry.stop || currentEntry.duration === -1;

      // Preserve any concurrent metadata changes on the survivor.
      const earliestStart = olderEntry.start;
      const updateBody = { start: earliestStart,
        ...(isCurrentEntryRunning ? {duration:-1} : {stop:currentEntry.stop}) };

      await step("begin", entryToKeepId);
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

      const updatedEntry = await updateResponse.json();

      if (updatedEntry?.id !== entryToKeepId || Date.parse(updatedEntry.start) !== Date.parse(earliestStart) ||
          (isCurrentEntryRunning ? updatedEntry.stop != null : Date.parse(updatedEntry.stop) !== Date.parse(currentEntry.stop))) return createErrorResponse("Could not confirm the extension. Both entries were kept.",409);

      // Delete the entry we're not keeping
      await step("updated", entryToKeepId);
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
    if (error instanceof TrackingError) throw error;
    if (error instanceof TogglRateLimitError) return error.response();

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
