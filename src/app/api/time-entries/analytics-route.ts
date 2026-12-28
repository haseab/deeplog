import { recheckTimeline } from "./recheck";
import { providerSteps } from "@/lib/device-sync/provider-steps";
import { serializeTimerStart } from "@/lib/serialize-timer-start";
import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import { applyTimerAction } from "@/lib/device-sync/timer-action";
import { protectEntryWrite } from "@/lib/device-sync/guard";
import { trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { trackingRoute } from "@/lib/tracking/runtime";
import { timelineSnapshots, timelinePage, togglCredential } from "@/lib/timeline-snapshots";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { type NextRequest } from "next/server";
import {
  createErrorResponse,
  setupSessionApi,
  transformAnalyticsData,
} from "./session-utils";
import {
  isRunningTimeEntry,
  stopTimeEntryAt,
} from "@/lib/time-entry-state";
import {
  addCalendarDays,
  formatDateInTimeZone,
  intervalsOverlap,
  isValidTimeZone,
} from "@/lib/timezone";
import { parseTimeEntryRange } from "@/lib/time-entry-range";

type Project = {
  id: number;
  name: string;
  color: string;
  active?: boolean;
};

type Tag = {
  id: number;
  name: string;
};

async function handleGET(request: NextRequest) {
  try {
    // Push pagination keeps its boundary stable when other devices change rows.
    const native = await trackingStore();
    if (native && TRACKING_PUSH_ENABLED && request.nextUrl.searchParams.has("before_start")) {
      const params = request.nextUrl.searchParams;
      const zone = params.get("timezone") ?? native.account.timezone;
      const range = isValidTimeZone(zone) ? parseTimeEntryRange(params.get("from_date"), params.get("to_date"), zone) : null;
      const page = Number(params.get("page") ?? 0), limit = Number(params.get("limit") ?? 100);
      if (!range || !Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000 || !Number.isSafeInteger(page * limit)) return createErrorResponse("Invalid time range or pagination", 400);
      const beforeStart = params.get("before_start"), beforeId = params.get("before_id");
      if ((beforeStart !== null || beforeId !== null) && (!beforeStart || !Number.isFinite(Date.parse(beforeStart)) || !beforeId || !/^[1-9]\d*$/.test(beforeId) || !Number.isSafeInteger(Number(beforeId)))) return createErrorResponse("Invalid pagination cursor", 400);
      const data = await native.rpc("tracking_read", { p_from: range.start.toISOString(), p_to: range.endExclusive.toISOString(), p_limit: limit,
        p_offset: beforeStart ? 0 : page * limit, ...(beforeStart ? { p_before_start: beforeStart, p_before_id: beforeId } : {}) });
      return Response.json({ ...data, profileTimeZone: native.account.timezone, displayTimeZone: zone, syncStatus: "synced" }, { headers: { "Cache-Control": "private, no-store" } });
    }
    // End push pagination adapter.
    const { sessionToken, workspaceId, organizationId, userId, profileTimeZone } =
      await setupSessionApi(request);

    const searchParams = request.nextUrl.searchParams;
    const fromDate = searchParams.get("from_date");
    const toDate = searchParams.get("to_date");
    const requestedTimeZone = searchParams.get("timezone");
    const page = Number(searchParams.get("page") ?? "0");
    const limit = Number(searchParams.get("limit") ?? "100");
    if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) return createErrorResponse("Invalid pagination", 400);
    const displayTimeZone = isValidTimeZone(requestedTimeZone)
      ? requestedTimeZone
      : profileTimeZone;
    const requestedRange = parseTimeEntryRange(fromDate, toDate, displayTimeZone);
    if (!requestedRange) {
      return createErrorResponse(
        "from_date and to_date must be valid YYYY-MM-DD dates or ISO datetimes, with the end after the start. Use an explicit offset for ambiguous local times.",
        400
      );
    }

    const credential = togglCredential(`Bearer ${sessionToken}`);
    const scope = JSON.stringify([fromDate, toDate, displayTimeZone, profileTimeZone]);
    const snapshotId = searchParams.get("snapshot");
    if (page > 0 && snapshotId) {
      const cached = timelineSnapshots.get(snapshotId, credential, scope);
      if (cached) return Response.json(timelinePage(cached, page, limit, snapshotId), { headers: { "Cache-Control": "no-store" } });
    }
    const snapshotGeneration = timelineSnapshots.generation();

    // Fetch projects using regular API
    const projectsResponse = await togglFetch(
      `https://track.toggl.com/api/v9/workspaces/${workspaceId}/projects?page=1&per_page=200&active=true&only_me=true&sort_field=client_name&pinned=false`,
      {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        signal: request.signal,
      }
    );

    if (!projectsResponse.ok) {
      if (projectsResponse.status === 401) {
        return createErrorResponse(
          "Session expired - please reauthenticate",
          401
        );
      }
      console.error("Failed to fetch projects:", await projectsResponse.text());
      return createErrorResponse("Failed to fetch projects from Toggl");
    }

    // Fetch all tags with pagination
    let tags: Tag[] = [];
    let currentPage = 1;
    const perPage = 200; // Max per page for tags API
    let hasMoreTags = true;

    while (hasMoreTags) {
      const tagsResponse = await togglFetch(
        `https://track.toggl.com/api/v9/workspaces/${workspaceId}/tags?page=${currentPage}&per_page=${perPage}`,
        {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
          signal: request.signal,
        }
      );

      if (tagsResponse.ok) {
        const pageTags: Tag[] = await tagsResponse.json();
        tags = [...tags, ...pageTags];

        // If we got fewer tags than per_page, we've reached the end
        hasMoreTags = pageTags.length === perPage;
        currentPage++;
      } else if (tagsResponse.status === 401) {
        return createErrorResponse(
          "Session expired - please reauthenticate",
          401
        );
      } else {
        console.error("Failed to fetch tags:", await tagsResponse.text());
        hasMoreTags = false;
      }
    }

    const projects: Project[] = await projectsResponse.json();
    const activeProjects = projects.filter(
      (project) => project.active !== false
    );

    // Analytics periods and wall-clock response fields use the Toggl profile
    // timezone. Query one preceding calendar day so stopped entries that begin
    // before the selected range but overlap it are available for filtering.
    const analyticsFromDate = addCalendarDays(
      formatDateInTimeZone(requestedRange.start, profileTimeZone),
      -1
    );
    const analyticsToDate = formatDateInTimeZone(
      new Date(requestedRange.endExclusive.getTime() - 1),
      profileTimeZone
    );

    const analyticsPayload = {
      period: {
          from: analyticsFromDate,
          to: analyticsToDate,
      },
      filters: [
        {
          property: "workspace_id",
          operator: "=",
          value: parseInt(workspaceId.toString()),
        },
        {
          property: "user_id",
          operator: "=",
          value: parseInt(userId.toString()),
        },
      ],
      attributes: [
        { property: "time_entry_id" },
        { property: "description" },
        { property: "start_date" },
        { property: "start_time" },
        { property: "stop_time" },
        { property: "duration" },
        { property: "project_id" },
        { property: "tag_ids" },
      ],
      limit: 5000, // Analytics API can handle large limits
      offset: 0,
    };

    console.log('[API] Sending to Analytics API:', analyticsPayload);

    const analyticsResponse = await togglFetch(
      `https://track.toggl.com/analytics/api/organizations/${organizationId}/query?response_format=json&include_dicts=true`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify(analyticsPayload),
        signal: request.signal,
      }
    );

    if (!analyticsResponse.ok) {
      if (analyticsResponse.status === 401) {
        return createErrorResponse(
          "Session expired - please reauthenticate",
          401
        );
      }
      console.error(
        "Failed to fetch time entries from Analytics API:",
        await analyticsResponse.text()
      );
      return createErrorResponse("Failed to fetch time entries from Toggl");
    }

    const analyticsData = await analyticsResponse.json();
    let enrichedEntries = transformAnalyticsData(analyticsData, profileTimeZone);

    // A repeated fall-back wall time can represent two distinct instants. The
    // Analytics fields cannot always disambiguate it, so hydrate only those
    // rare rows from the canonical v9 endpoint instead of guessing.
    const ambiguousEntries = enrichedEntries.filter((entry) => entry._timezoneAmbiguous);
    if (ambiguousEntries.length > 0) {
      const canonicalEntries = await Promise.all(
        ambiguousEntries.map(async (entry) => {
          const response = await togglFetch(
            `https://track.toggl.com/api/v9/me/time_entries/${entry.id}`,
            {
              headers: {
                Accept: "application/json",
                Authorization: `Bearer ${sessionToken}`,
              },
              signal: request.signal,
            }
          );
          return response.ok ? response.json() : null;
        })
      );
      const canonicalById = new Map(
        canonicalEntries.filter(Boolean).map((entry) => [entry.id, entry])
      );
      enrichedEntries = enrichedEntries.map((entry) => {
        const canonical = canonicalById.get(entry.id);
        if (!canonical) return entry;
        return {
          ...entry,
          start: new Date(canonical.start).toISOString(),
          stop: canonical.stop ? new Date(canonical.stop).toISOString() : null,
          duration: canonical.duration,
          _timezoneAmbiguous: false,
        };
      });
    }

    console.log('[API] Got entries from Analytics API:', {
      count: enrichedEntries.length,
      firstEntry: enrichedEntries[0]?.start,
      lastEntry: enrichedEntries[enrichedEntries.length - 1]?.start,
    });

    // Fetch current running task
    const currentTaskResponse = await togglFetch(
      "https://track.toggl.com/api/v9/me/time_entries/current",
      {
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        signal: request.signal,
      }
    );

    console.log("[API] Current time entry response:", {
      status: currentTaskResponse.status,
      statusText: currentTaskResponse.statusText,
      ok: currentTaskResponse.ok,
    });

    if (!currentTaskResponse.ok) {
      console.error("[API] Failed to fetch current time entry:", {
        status: currentTaskResponse.status,
        statusText: currentTaskResponse.statusText,
      });

      if (currentTaskResponse.status === 401) {
        return createErrorResponse(
          "Session expired - please reauthenticate",
          401
        );
      }

      return createErrorResponse(
        `Failed to fetch current time entry from Toggl (${currentTaskResponse.status})`,
        502
      );
    }

    const currentTask = await currentTaskResponse.json();

    // Analytics can lag behind the v9 current-entry endpoint. Only the ID
    // reported by that endpoint is allowed to remain live; every other
    // running-looking Analytics row is historical and must be normalized.
    const currentTaskId = currentTask?.id ?? null;
    const currentTaskStart = currentTask?.start as string | undefined;
    enrichedEntries = enrichedEntries
      .filter((entry) => entry.id !== currentTaskId)
      .map((entry) => {
        if (!isRunningTimeEntry(entry)) return entry;

        let stopTime = entry.start;
        if (
          currentTaskStart &&
          new Date(entry.start).getTime() <=
            new Date(currentTaskStart).getTime()
        ) {
          stopTime = currentTaskStart;
        } else if (entry.duration >= 0) {
          stopTime = new Date(
            new Date(entry.start).getTime() + entry.duration * 1000
          ).toISOString();
        }

        return stopTimeEntryAt(entry, stopTime);
      })
      // Normalize lagging running rows before filtering: their actual stop
      // can fall before a precise datetime window, even on the same day.
      .filter((entry) => intervalsOverlap(
        entry.start,
        entry.stop,
        requestedRange.start,
        requestedRange.endExclusive
      ));

    console.log("[API] Current time entry payload:", {
      hasCurrentTask: Boolean(currentTask?.id),
      id: currentTask?.id ?? null,
      start: currentTask?.start ?? null,
      stop: currentTask?.stop ?? null,
      duration: currentTask?.duration ?? null,
      descriptionLength:
        typeof currentTask?.description === "string"
          ? currentTask.description.length
          : 0,
    });

    // If there's a running task, handle it properly
    if (currentTask && currentTask.id) {
      const isCurrentTaskInRange = intervalsOverlap(
        currentTask.start,
        null,
        requestedRange.start,
        requestedRange.endExclusive
      );

      console.log("[API] Current time entry range check:", {
        id: currentTask.id,
        taskStart: currentTask.start,
        rangeStart: requestedRange.start.toISOString(),
        rangeEnd: requestedRange.endExclusive.toISOString(),
        isCurrentTaskInRange,
      });

      // Only include the running task if it started within the date range
      if (isCurrentTaskInRange) {
        // Find project info for the current task
        const project = currentTask.project_id
          ? activeProjects.find((p) => p.id === currentTask.project_id)
          : null;

        // Create the running entry with v9 API data (source of truth)
        const runningEntry = {
          id: currentTask.id,
          description: currentTask.description || "",
          project_id: currentTask.project_id,
          project_name: project?.name || "",
          project_color: project?.color || "#6b7280",
          start: currentTask.start,
          stop: null, // Running tasks have no stop time
          duration: -1, // Always use -1 for running tasks
          tags: currentTask.tags || [],
          tag_ids: currentTask.tag_ids || [],
          _timezoneAmbiguous: false,
        };

        // Add the v9 current entry only if it's within date range
        enrichedEntries.unshift(runningEntry);
      }
    }

    const headers = native ? new Headers() : await recheckTimeline(
      request, { userId, workspaceId, sessionToken }, enrichedEntries,
      activeProjects, currentTaskId, requestedRange
    );
    headers.set("Cache-Control", "no-store, max-age=0");

    // Sort entries by start time (most recent first)
    enrichedEntries.sort(
      (a, b) => new Date(b.start).getTime() - new Date(a.start).getTime()
    );

    const data = {
      timeEntries: enrichedEntries.map(entry => ({ ...entry, _timezoneAmbiguous: undefined })),
      projects: activeProjects,
      tags: tags.map(tag => ({ id: tag.id, name: tag.name })),
      profileTimeZone, displayTimeZone,
    };
    const snapshot = timelineSnapshots.put(credential, scope, data, snapshotGeneration);
    return Response.json(timelinePage(data, page, limit, snapshot), {
      headers,
    });
  } catch (error) {
    if (error instanceof TrackingError) return createErrorResponse(error.message,error.status);
    if (error instanceof TogglRateLimitError) return error.response();
    console.error("Error fetching time entries:", error);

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
      if (error.message.includes("Failed to fetch workspaces")) {
        return createErrorResponse(error.message);
      }
    }

    return createErrorResponse("Internal server error");
  }
}

async function handlePOST(request: NextRequest) {
  let creationAttempted = false;
  const rejectCreation = (error: string, status: number) => Response.json(
    { error, code: "DEEPLOG_CREATE_NOT_APPLIED" },
    { status, headers: { "Cache-Control": "no-store" } },
  );
  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId, userId } = session;
    const body = await request.json();
    const { description, start, stop, project_name, tag_ids, previous_entry_id } = body;
    const hasStop = stop !== undefined && stop !== null;
    const nativeAction = body._deeplog_action === "start" && !!(await trackingStore());
    const requireIdle = body._deeplog_require_idle === true;
    if (requireIdle && (nativeAction || previous_entry_id !== undefined))
      return rejectCreation("An independent start cannot replace another timer.", 400);
    const { verifyCurrent, settleCreation, ...protection } = await protectEntryWrite(request, session, null,
      (!hasStop || previous_entry_id !== undefined || requireIdle) ? { start } : false, nativeAction);
    if (typeof start !== "string" || !Number.isFinite(Date.parse(start)))
      return rejectCreation("A valid start time is required", 400);
    if (
      hasStop &&
      (typeof stop !== "string" ||
        !Number.isFinite(Date.parse(stop)) ||
        Date.parse(stop) < Date.parse(start))
    )
      return rejectCreation("End must be at or after start", 400);
    if (
      body.project_id !== undefined &&
      body.project_id !== null &&
      (!Number.isSafeInteger(body.project_id) || body.project_id <= 0)
    )
      return rejectCreation("Invalid project ID", 400);

    if (previous_entry_id !== undefined && (!Number.isSafeInteger(previous_entry_id) || previous_entry_id <= 0))
      return rejectCreation("Invalid previous entry ID", 400);

    const step = providerSteps(request, session, "start");
    return await serializeTimerStart(userId, async () => {
      // If project_name is provided, find the project_id
      let project_id: number | null | undefined = body.project_id;
      if (project_id === undefined && project_name && project_name !== "No Project") {
        const projectsResponse = await togglFetch(
          `https://track.toggl.com/api/v9/workspaces/${workspaceId}/projects?page=1&per_page=200&active=true&only_me=true&sort_field=client_name&pinned=false`,
          {
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${sessionToken}`,
            },
          },
        );

        if (!projectsResponse.ok) return rejectCreation("Could not check the selected project.", projectsResponse.status);
        const projects: Project[] = await projectsResponse.json();
        const matchedProject = projects.find((p) => p.name === project_name);
        if (!matchedProject) return rejectCreation("The selected project is unavailable.", 422);
        project_id = matchedProject.id;
      }

      let stoppedEntry: Record<string, unknown> | null = null;

      if (!nativeAction && (!hasStop || previous_entry_id !== undefined || requireIdle)) {
        // A queued timer may already be stopped by the next optimistic start.
        // Its predecessor must still end at this timer's original start.
        // Legacy callers without an explicit predecessor use the current timer.
        const currentEntryResponse = await togglFetch(
          `https://track.toggl.com/api/v9/me/time_entries/${verifyCurrent ? "current" : previous_entry_id ?? "current"}`,
          {
            cache: "no-store",
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${sessionToken}`,
            },
          },
        );

        if (!currentEntryResponse.ok) {
          if (currentEntryResponse.status === 401) {
            return createErrorResponse("Session expired - please reauthenticate", 401);
          }
          const errorText = await currentEntryResponse.text();
          console.error("Get current entry error:", currentEntryResponse.status, errorText);
          throw new Error("Failed to fetch current time entry from Toggl");
        }

        const currentEntry = await currentEntryResponse.json();
        // A historical entry lookup cannot prove which timer is running.
        // Require explicit consent for the live predecessor under the start lock.
        if (verifyCurrent && currentEntry !== null &&
            (!Number.isSafeInteger(currentEntry?.id) || currentEntry.id <= 0 ||
             currentEntry.stop !== null || !body._deeplog_current))
          return rejectCreation("Review the running timer before starting another one.", 409);
        if (requireIdle && currentEntry !== null)
          return rejectCreation("Toggl already has a running timer. Your new entry is kept locally.", 409);
        if (!requireIdle && "_deeplog_current" in body) {
          const expected = body._deeplog_current;
          if ((expected?.id ?? null) !== (currentEntry?.id ?? null) || (expected && Date.parse(expected.start) !== Date.parse(currentEntry?.start))) return rejectCreation("The running timer changed while this device was away. Your pending timer is retained for review.",409);
        }
        if (currentEntry?.id) await protectEntryWrite(request,session,currentEntry.id,"stop");

        // Persist the captured transition boundary, even after an offline wait.
        // The dedicated /stop endpoint uses processing time instead of tap time.
        if (previous_entry_id !== undefined && currentEntry?.id !== previous_entry_id)
          return rejectCreation("The previous timer could not be verified", 409);
        if (currentEntry?.id) {
          if (!Number.isFinite(Date.parse(currentEntry.start)) || Date.parse(start) < Date.parse(currentEntry.start))
            return rejectCreation("The new timer cannot start before the previous timer", 409);
          creationAttempted = true;
          await step("begin", currentEntry.id);
          const stopResponse = await togglFetch(
            `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${currentEntry.id}`,
            {
              method: "PUT",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                Authorization: `Bearer ${sessionToken}`,
              },
              body: JSON.stringify({ stop: start,...(await trackingStore() ? {...protection,...(body._deeplog_current ? {_deeplog_expected:{start:body._deeplog_current.start,stop:body._deeplog_current.stop}} : {})} : {}) }),
            },
          );

          if (!stopResponse.ok) {
            if (stopResponse.status === 401) {
              return createErrorResponse("Session expired - please reauthenticate", 401);
            }
            console.error("Stop entry error:", stopResponse.status);
            throw new Error("Failed to stop current time entry");
          }
          stoppedEntry = await stopResponse.json().catch(() => null);
          if (!stoppedEntry || stoppedEntry.id !== currentEntry.id || typeof stoppedEntry.stop !== "string" ||
              Math.floor(Date.parse(stoppedEntry.stop)/1000) !== Math.floor(Date.parse(start)/1000))
            throw new Error("Unconfirmed predecessor stop");
          await step("updated", currentEntry.id);
        }
      }

      // Create new time entry data for Toggl API
      const timeEntryData: {
        description: string;
        start: string;
        wid: string | number;
        duration: number;
        stop?: string;
        created_with: string;
        project_id?: number;
        tag_ids?: number[];
      } = {
        description: description || "",
        start: start,
        wid: workspaceId, // Use 'wid' instead of 'workspace_id'
        duration: hasStop ? Math.floor((Date.parse(stop) - Date.parse(start)) / 1000) : -1,
        ...(hasStop ? { stop } : {}),
        created_with: "deeplog",
      };

      // Add project_id if found
      if (project_id) {
        timeEntryData.project_id = project_id;
      }

      // Add tag_ids if provided
      if (tag_ids && Array.isArray(tag_ids) && tag_ids.length > 0) {
        timeEntryData.tag_ids = tag_ids;
      }

      if (nativeAction) {
        // A database transport failure can hide a committed action. Recovery
        // must check its receipt rather than classify it as never applied.
        creationAttempted = true;
        const result = await applyTimerAction(request, workspaceId, "start", start, {
          description: timeEntryData.description, project_id: project_id ?? null, tag_ids: tag_ids ?? [],
          ...(hasStop ? {stop} : {}), ...protection,
        });
        return Response.json(result, {status:201});
      }

      // Create the new time entry using Toggl API
      creationAttempted = true;
      await step("creating");
      const createResponse = await togglFetch(
        `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
          body: JSON.stringify({...timeEntryData,...(await trackingStore() ? protection : {})}),
        },
      );

      if (!createResponse.ok) {
        if (createResponse.status === 401) {
          return createErrorResponse("Session expired - please reauthenticate", 401);
        }
        console.error("Create API error:", createResponse.status);
        throw new Error("Failed to create time entry in Toggl");
      }

      const createdEntry = await createResponse.json();
      if (!Number.isSafeInteger(createdEntry?.id) || createdEntry.id <= 0) throw new Error("Unconfirmed creation");
      await step("confirmed", createdEntry.id);
      await settleCreation?.(createdEntry);

      return new Response(JSON.stringify({ createdEntry, stoppedEntry }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
  } catch (error) {
    if (error instanceof TrackingError) return creationAttempted || error.code === "DEEPLOG_CHECK_RECEIPT"
      ? createErrorResponse(error.message,error.status)
      : rejectCreation(error.message,error.status);
    if (error instanceof TogglRateLimitError) return error.response();
    console.error("Error creating time entry:", error);

    if (error instanceof Error) {
      if (error.message === "Toggl session token is required") {
        return createErrorResponse(error.message, 400);
      }
      if (error.message.includes("session expired") || error.message.includes("reauthenticate")) {
        return createErrorResponse(error.message, 401);
      }
      if (error.message === "No workspaces found") {
        return createErrorResponse(error.message, 404);
      }
      if (error.message.includes("Failed to fetch workspaces")) {
        return createErrorResponse(error.message);
      }
    }

    return createErrorResponse("Failed to create time entry");
  }
}

export const GET = trackingRoute(handleGET);
export const POST = trackingRoute(handlePOST);
