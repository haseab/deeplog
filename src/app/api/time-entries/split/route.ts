import { serializeTimerStart } from "@/lib/serialize-timer-start";
import { providerSteps } from "@/lib/device-sync/provider-steps";
import { protectEntryWrite } from "@/lib/device-sync/guard";
import { applyEntryTransform, transformResponse } from "@/lib/device-sync/structural-action";
import { trackingRoute, trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { type NextRequest } from "next/server";
import { createErrorResponse, setupSessionApi } from "../session-utils";

async function handlePOST(request: NextRequest) {
  // Only the direct Toggl path can attest that no write was attempted.
  let beforeWrite = !(await trackingStore());
  const failure = (response: Response) => {
    if (beforeWrite) response.headers.set("x-deeplog-split", "not-applied");
    return response;
  };
  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId } = session;
    const body = await request.json();
    const { entryId, offsetMinutes, isReverse = false } = body;

    if (!Number.isSafeInteger(entryId) || entryId <= 0 || offsetMinutes === undefined) {
      return createErrorResponse("entryId and offsetMinutes are required", 400);
    }
    const native = await applyEntryTransform(request, session, "split", body);
    if (native) return transformResponse(request, session, body._deeplog_pair, native);

    // Read and change the timer under the same per-user lock as starts.
    return await serializeTimerStart(session.userId, async () => {
      const step = providerSteps(request, session, "split");
      const expected = body.expected?.[entryId];
      const current = expected?.stop === null;
      // The active timer is authoritative for a running split. Never start a
      // replacement if the source changed while waiting for Undo or connectivity.
      const getEntryResponse = await togglFetch(
        `https://track.toggl.com/api/v9/me/time_entries/${current ? "current" : entryId}`,
        {
          cache: "no-store",
          signal: request.signal,
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
        }
      );

      if (!getEntryResponse.ok) {
        if (getEntryResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        throw new Error("Failed to fetch time entry");
      }

      const entry = await getEntryResponse.json();

      if (expected && (entry?.id !== entryId ||
          Date.parse(entry.start) !== Date.parse(expected.start) ||
          (entry.stop ? Date.parse(entry.stop) : null) !== (current ? null : Date.parse(expected.stop)))) {
        return failure(createErrorResponse("The timer changed. Refresh before splitting.", 409, "DEEPLOG_STALE_ENTRY"));
      }
      if (entry?.id !== entryId || !entry.start) {
        return createErrorResponse("Entry start time is undefined", 400);
      }

      const isRunning = !entry.stop || entry.duration < 0;
      // Check both segments before saving either one. A blocked running create
      // must not leave the original shortened and then retry a changed split.
      await protectEntryWrite(request, session, entryId);
      const startTime = new Date(entry.start);
      const endTime = isRunning ? new Date(body.at ?? Date.now()) : new Date(entry.stop);

      const offsetMs = offsetMinutes * 60 * 1000;

      const elapsed = endTime.getTime() - startTime.getTime();
      if (typeof offsetMinutes !== "number" || !Number.isFinite(offsetMs) ||
          !Number.isFinite(elapsed) || elapsed < 0 || offsetMs > elapsed ||
          (isRunning && endTime.getTime() > Date.now() + 60_000)) {
        return failure(createErrorResponse("Invalid split time.", 400));
      }

      // Check if this is a negative split (extending beyond the end)
      const isNegativeSplit = offsetMinutes < 0;

      let updatedEntry = entry;
      let splitPoint: number;

      if (isNegativeSplit) {
        // For negative splits: don't modify original entry, create new entry extending forward
        // Split point is at the end time (where new entry starts)
        splitPoint = endTime.getTime();
      } else {
        // Normal split: split point is offsetMinutes from the end (or from now if running)
        // OR offsetMinutes from the start if isReverse is true
        splitPoint = isReverse
          ? startTime.getTime() + offsetMs
          : endTime.getTime() - offsetMs;


        // Update the original entry to end at the split point
        const newEndTime = new Date(splitPoint);

        const updateBody = { stop: newEndTime.toISOString() };
        beforeWrite = false;
        await step("begin", entryId);
        const updateResponse = await togglFetch(
          `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${entryId}`,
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
          if ([400, 403, 404, 422].includes(updateResponse.status)) {
            return createErrorResponse("Toggl rejected the split time or source entry.", updateResponse.status);
          }
          throw new Error("Failed to update original entry.");
        }

        updatedEntry = await updateResponse.json();
        if (updatedEntry?.id !== entryId || !updatedEntry.stop ||
            Math.floor(Date.parse(updatedEntry.stop)/1000) !== Math.floor(splitPoint/1000))
          throw new Error("Unconfirmed split boundary");
        await step("updated", entryId);
      }

      // Create the second part
      const requestBody: Record<string, string | number | boolean | number[] | undefined> = {
        description: entry.description,
        start: new Date(splitPoint).toISOString(),
        billable: entry.billable,
        wid: workspaceId,
        created_with: "deeplog",
      };

      if (isNegativeSplit) {
        // For negative splits: new entry starts at end time and extends forward
        const extensionMs = Math.abs(offsetMs); // Make it positive
        requestBody.stop = new Date(splitPoint + extensionMs).toISOString();
      } else if (isRunning) {
        // Make the second part a running timer
        requestBody.duration = -1;
      } else {
        // Make the second part end at the original stop time
        requestBody.stop = entry.stop;
      }

      // Only include project_id if it exists and is valid
      if (entry.project_id) {
        requestBody.project_id = entry.project_id;
      }

      // Only include tag_ids if they exist
      if (entry.tag_ids && entry.tag_ids.length > 0) {
        requestBody.tag_ids = entry.tag_ids;
      }


      beforeWrite = false;
      await step("creating", entryId);
      const createResponse = await togglFetch(
        `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify(requestBody),
        }
      );

      if (!createResponse.ok) {
        // Once the source was shortened, even a rejected create is a partial
        // save. Keep the child for recovery instead of discarding the preview.
        if (!isNegativeSplit) {
          return createErrorResponse("The original entry was shortened, but the second entry was not saved.", 502);
        }
        if (createResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        throw new Error(`Failed to create second part.`);
      }

      const createdEntry = await createResponse.json();
      if (!Number.isSafeInteger(createdEntry?.id) || createdEntry.id <= 0) throw new Error("Unconfirmed creation");
      await step("confirmed", createdEntry.id);

      return transformResponse(request, session, body._deeplog_pair, {
        updatedEntry,
        createdEntry,
        message: isNegativeSplit
          ? `Created new entry extending ${Math.abs(offsetMinutes)} minutes from the end`
          : `Split into 2 parts with ${offsetMinutes} minutes offset from ${isReverse ? "start" : "end"}`,
      });
    });
  } catch (error) {
    if (error instanceof TrackingError) {
      if (!beforeWrite || error.status === 409) throw error;
      return failure(createErrorResponse(error.message, error.status, error.code));
    }
    if (error instanceof TogglRateLimitError) return failure(error.response());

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

    return failure(createErrorResponse("Failed to split time entry"));
  }
}

export const POST = trackingRoute(handlePOST);
