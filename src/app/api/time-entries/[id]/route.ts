import { providerSteps } from "@/lib/device-sync/provider-steps";
import { pairedMutation, deleteSharedCopy } from "@/lib/device-sync/structural-action";
import { applyTimerAction } from "@/lib/device-sync/timer-action";
import { protectEntryWrite, expectedTiming } from "@/lib/device-sync/guard";
import { trackingStore, TrackingError } from "@/lib/tracking/runtime";
import { trackingRoute } from "@/lib/tracking/runtime";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { type NextRequest } from "next/server";
import { createErrorResponse, setupSessionApi } from "../session-utils";

function fieldGuard(input:unknown){
  if(!input || typeof input!=="object" || Array.isArray(input))return undefined;
  const fields=Object.entries(input).filter(([key])=>["description","project_id","tag_ids","start","stop"].includes(key));
  return fields.length?Object.fromEntries(fields):undefined;
}

type Project = {
  id: number;
  name: string;
};

async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId } = session;
    const body = await request.json();
    const { description, project_name, start, stop, tag_ids, duration } = body;
    const nativeStop = body._deeplog_action === "stop" && !!(await trackingStore());
    if (nativeStop) {
      if (typeof stop !== "string" || !Number.isFinite(Date.parse(stop)) || Object.keys(body).some(key => !["stop","_deeplog_action"].includes(key))) return createErrorResponse("Invalid stop action",400);
      const protection = await protectEntryWrite(request,session,Number(id),false,true);
      if(!Number.isSafeInteger(Number(id))||Number(id)<=0)return createErrorResponse("Invalid stop target",400);
      const result = await applyTimerAction(request,workspaceId,"stop",stop,protection,Number(id));
      if(result.stoppedEntry?.id!==Number(id)||!result.stoppedEntry.stop)throw new TrackingError("The running timer changed. Refresh before stopping.",409,"DEEPLOG_STALE_ENTRY");
      return Response.json(result.stoppedEntry);
    }
    const fields=fieldGuard(body._deeplog_fields);
    // Native metadata patches compare only the touched fields under the row
    // lock. SQL still checks foreign snapshots for overlapping edits.
    const guarded=!!fields && !("start" in body || "stop" in body || "duration" in body) && !!(await trackingStore());
    const stopOnly = typeof stop === "string" && Number.isFinite(Date.parse(stop)) &&
      Object.keys(body).every(key => ["stop","_deeplog_expected","_deeplog_writer","_deeplog_sequence"].includes(key));
    const touched = (["description","project_id","tag_ids"] as const).filter(key =>
      key in body || (key === "project_id" && "project_name" in body));
    const conditional = !guarded && fields && touched.length && touched.every(key=>key in fields) &&
      !("start" in body || "stop" in body || "duration" in body) ? touched : undefined;
    const protection = await protectEntryWrite(request, session, Number(id),stopOnly ? "stop" : false,false,guarded,conditional);
    const expected = expectedTiming(body);
    const writer = body._deeplog_writer;
    const sequence = body._deeplog_sequence;
    if (writer !== undefined && (typeof writer !== "string" || !/^[0-9a-f-]{36}$/i.test(writer) || !Number.isSafeInteger(sequence) || sequence <= 0)) return createErrorResponse("Invalid edit identity",400);
    if ((expected || conditional) && !(await trackingStore())) {
      const current = await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`, {headers:{Authorization:`Bearer ${sessionToken}`},cache:"no-store"});
      if (!current.ok) return createErrorResponse("Could not verify the saved timer. Your pending copy is retained.",current.status);
      const saved = await current.json();
      if ((saved.workspace_id ?? saved.wid) !== workspaceId || (saved.user_id ?? saved.uid) !== session.userId) return createErrorResponse("Timer belongs to another account",403);
      if (saved.id !== Number(id)) return createErrorResponse("Could not verify the saved entry.",409);
      if (fields && touched.some(key=>{
        if (!(key in fields)) return false;
        if(key==="tag_ids")return !Array.isArray(fields[key]) || JSON.stringify([...fields[key]].sort()) !== JSON.stringify([...(saved.tag_ids??[])].sort());
        return fields[key] !== (saved[key] ?? (key==="description"?"":null));
      })) return createErrorResponse("The edited field changed. Review the saved entry.",409,"DEEPLOG_STALE_ENTRY");
      if (expected && (Date.parse(saved.start)!==Date.parse(expected.start) || (saved.stop?Date.parse(saved.stop):null)!==(expected.stop?Date.parse(expected.stop):null) || (expected.description!==undefined && expected.description!==(saved.description??"")) || (expected.project_id!==undefined && expected.project_id!==(saved.project_id??null)) || (expected.tag_ids!==undefined && JSON.stringify([...expected.tag_ids].sort())!==JSON.stringify([...(saved.tag_ids??[])].sort())))) return createErrorResponse("This timer changed on another device. Your pending copy is retained for review.",409);
    }

    if (!/^\d+$/.test(id)) return createErrorResponse("Invalid entry ID", 400);
    if (body.project_id !== undefined && body.project_id !== null && (!Number.isSafeInteger(body.project_id) || body.project_id <= 0)) return createErrorResponse("Invalid project ID", 400);
    // Direct field updates are authorized by Toggl's workspace PUT endpoint.
    let project_id: number | null | undefined = body.project_id;
    if (project_id === undefined && project_name !== undefined) {
      if (project_name === "No Project" || project_name === "") {
        project_id = null;
      } else {
        // Fetch projects to find the matching project ID
        const projectsResponse = await togglFetch(
          `https://track.toggl.com/api/v9/workspaces/${workspaceId}/projects?page=1&per_page=200&active=true`,
          {
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${sessionToken}`,
            },
          }
        );

        if (!projectsResponse.ok) {
          if (projectsResponse.status === 401) {
            return createErrorResponse("Session expired - please reauthenticate", 401);
          }
          throw new Error("Failed to fetch projects");
        }

        const projects: Project[] = await projectsResponse.json();
        const project = projects.find((p) => p.name === project_name);
        if (!project) return createErrorResponse("The selected project is unavailable.",422,"DEEPLOG_INVALID_PROJECT");
        project_id = project.id;
      }
    }

    // Update the time entry using the workspace-based PUT endpoint
    const updateData = {
      ...(await trackingStore() ? {...protection,...(expected ? {_deeplog_expected:expected}: {}),...(writer ? {_deeplog_writer:writer,_deeplog_sequence:sequence}: {})} : {}),
      ...(description !== undefined && { description }),
      ...(project_id !== undefined && { project_id }),
      ...(tag_ids !== undefined && { tag_ids }),
      ...(start !== undefined && { start }),
      ...(stop !== undefined && { stop }),
      ...(duration !== undefined && { duration }),
    };

    // Remove duration if we're updating start or stop times
    // Toggl will calculate it automatically and mismatches cause errors
    if (start !== undefined || stop !== undefined) {
      delete updateData.duration;
    }

    // If updating duration, remove stop time so there's no mismatch
    if (duration !== undefined && start === undefined && stop === undefined) {
      delete updateData.stop;
    }

    const step = providerSteps(request, session, "edit");
    await step("begin", Number(id));
    const updateResponse = await togglFetch(
      `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${id}`,
      {
        method: "PUT", expectedFields:fields,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify(updateData),
      }
    );

    if (!updateResponse.ok) {
      if (updateResponse.status === 401) {
        return createErrorResponse("Session expired - please reauthenticate", 401);
      }
      return createErrorResponse("Could not update the time entry.", updateResponse.status);
    }

    const updatedEntry = await updateResponse.json();
    if (updatedEntry?.id === Number(id)) await step("confirmed", Number(id));
    return new Response(JSON.stringify(updatedEntry), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    if (error instanceof TrackingError) return createErrorResponse(error.message,error.status,error.code,error.source);
    if (error instanceof TogglRateLimitError) return error.response();


    // Handle specific error cases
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

    return createErrorResponse(
      error instanceof Error ? error.message : "Failed to update time entry"
    );
  }
}

async function handleDELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  try {
    const session = await setupSessionApi(request);
    const { sessionToken, workspaceId } = session;
    await protectEntryWrite(request,session,Number(id));

    const fields=request.body && await trackingStore()?fieldGuard((await request.json())._deeplog_fields):undefined;
    const shared = await pairedMutation(session,[Number(id)]);
    const confirmation = request.headers.get("x-deeplog-delete-both");
    const version = shared?.versions?.[id]?.link ?? "initial";
    if ((shared ? shared.pair + ":" + version : null) !== confirmation)
      return createErrorResponse("Sharing changed. Review the deletion again.",409);
    const operation = request.headers.get("x-deeplog-request-id") ?? crypto.randomUUID();
    const identity = {pair:shared?.pair,source:Number(id),operation};
    if (shared) {
      const claim = await shared.rpc("record",{...identity,kind:"delete",fields:[],generation:shared.versions?.[id]?.link});
      if (!claim?.recorded) return createErrorResponse("This deletion needs review. Check both timelines.",409);
    }
    const step = providerSteps(request, session, "delete");
    await step("begin", Number(id));
    const deleteResponse = await togglFetch(
      `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${id}`,
      {
        method: "DELETE", expectedFields:fields,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
      }
    );

    if (!deleteResponse.ok) {
      if (deleteResponse.status === 401) {
        return createErrorResponse("Session expired - please reauthenticate", 401);
      }
      throw new Error("Failed to delete time entry from Toggl");
    }

    await step("confirmed", Number(id));
    if (shared) {
      try {
        await deleteSharedCopy(shared, Number(id));
        await shared.rpc("done",identity);
      } catch {
        // Never restore the local row or retry DELETE after it was acknowledged.
        return Response.json({together:"unconfirmed"});
      }
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof TrackingError) return createErrorResponse(error.message,error.status,error.code,error.source);
    if (error instanceof TogglRateLimitError) return error.response();


    // Handle specific error cases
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

    return createErrorResponse("Failed to delete time entry");
  }
}
export const PATCH = trackingRoute(handlePATCH);
export const DELETE = trackingRoute(handleDELETE);

export const GET = trackingRoute(async (request: NextRequest, {params}: {params:Promise<{id:string}>}) => {
  const {id}=await params;
  if(!/^\d+$/.test(id))return createErrorResponse("Invalid timer identity",400);
  try {
    const session=await setupSessionApi(request);
    const response=await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`,{headers:{Authorization:`Bearer ${session.sessionToken}`},cache:"no-store"});
    if(response.status===404)return Response.json({error:"This saved timer was deleted. Your local copy is retained.",code:"DEEPLOG_ENTRY_MISSING"},{status:404,headers:{"Cache-Control":"no-store"}});
    if(!response.ok)return createErrorResponse("Could not read the saved timer",response.status);
    const entry=await response.json();
    if((entry.workspace_id??entry.wid)!==session.workspaceId||(entry.user_id??entry.uid)!==session.userId)return createErrorResponse("Timer belongs to another account",403);
    return Response.json(entry,{headers:{"Cache-Control":"private, no-store"}});
  } catch(error) {if(error instanceof TogglRateLimitError)return error.response();return createErrorResponse("Could not read the saved timer",503);}
});
