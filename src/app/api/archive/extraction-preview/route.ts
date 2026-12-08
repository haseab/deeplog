import { activityFilter } from "@/lib/task-extraction/activity-filter";
import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { historyPage } from "@/lib/archive/history";
import { createTaskAI } from "@/lib/task-extraction/ai";
import { LedgerBusyError } from "@/lib/task-extraction/ledger";
import { previewBatch, PreviewError } from "@/lib/task-extraction/preview";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const auth = await archiveAuth(request, true);
  if (auth.response) return auth.response;
  const json = (value: unknown, status = 200) => auth.finish(NextResponse.json(value, { status }));
  if (!process.env.OPENAI_API_KEY) return json({ error: "Task extraction is not configured on the server." }, 503);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(key => !["startDate", "endDate", "runId"].includes(key))) {
    return json({ error: "Provide only startDate/endDate or a preview runId." }, 400);
  }
  for (const key of ["startDate", "endDate", "runId"]) {
    if (body[key] !== undefined && (typeof body[key] !== "string" || !body[key])) {
      return json({ error: "Invalid preview request." }, 400);
    }
  }
  try {
    const reader = {
      ...createTaskAI(process.env.OPENAI_API_KEY),
      prepare: activityFilter(auth.client, auth.settings.ownerId),
      async page(start: string, end: string, cursor?: string | null) {
        const params = new URLSearchParams({ start, end, limit: "20" });
        if (cursor) params.set("cursor", cursor);
        const page = await historyPage(auth.client, params, true);
        return { transcripts: page.data.lifelogs, nextCursor: page.meta.lifelogs.nextCursor };
      },
    };
    return json(await previewBatch(body, "archive:" + auth.settings.ownerId, reader));
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Preview unavailable." },
      error instanceof PreviewError ? error.status : error instanceof LedgerBusyError ? 409 : 500);
  }
}
