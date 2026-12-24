import { protectEntryWrite } from "@/lib/device-sync/guard";
import { applyEntryTransform, transformResponse } from "@/lib/device-sync/structural-action";
import { trackingRoute, TrackingError } from "@/lib/tracking/runtime";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { type NextRequest } from "next/server";
import { createErrorResponse, setupSessionApi } from "../session-utils";

async function handlePOST(request: NextRequest) {
  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId } = session;
    const body = await request.json();
    const { entryId, offsetMinutes, isReverse = false } = body;

    if (!entryId || offsetMinutes === undefined) {
      return createErrorResponse("entryId and offsetMinutes are required", 400);
    }
    const native = await applyEntryTransform(request, session, "split", body);
    if (native) return transformResponse(request, session, body._deeplog_pair, native);

    // Get the time entry
    const getEntryResponse = await togglFetch(
      `https://track.toggl.com/api/v9/me/time_entries/${entryId}`,
      {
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

    if (!entry.start) {
      return createErrorResponse("Entry start time is undefined", 400);
    }

    const isRunning = !entry.stop || entry.duration < 0;
    // Check both segments before saving either one. A blocked running create
    // must not leave the original shortened and then retry a changed split.
    await protectEntryWrite(request, session, entryId);
    const startTime = new Date(entry.start);
    const endTime = isRunning ? new Date() : new Date(entry.stop);

    const offsetMs = offsetMinutes * 60 * 1000;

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
        throw new Error(`Failed to update original entry.`);
      }

      updatedEntry = await updateResponse.json();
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

      if (createResponse.status === 401) {
        return createErrorResponse("Session expired - please reauthenticate", 401);
      }
      throw new Error(`Failed to create second part.`);
    }

    const createdEntry = await createResponse.json();

    return transformResponse(request, session, body._deeplog_pair, {
      updatedEntry,
      createdEntry,
      message: isNegativeSplit
        ? `Created new entry extending ${Math.abs(offsetMinutes)} minutes from the end`
        : `Split into 2 parts with ${offsetMinutes} minutes offset from ${isReverse ? "start" : "end"}`,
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
      error instanceof Error ? error.message : "Failed to split time entry"
    );
  }
}

export const POST = trackingRoute(handlePOST);
