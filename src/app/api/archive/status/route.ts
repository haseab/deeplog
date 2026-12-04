import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  const [{ data, error }, diagnostics] = await Promise.all([
    auth.client.rpc("collection_status"),
    auth.client.rpc("collection_diagnostics"),
  ]);
  if (error) return auth.finish(NextResponse.json({ error: "Processing status unavailable." }, { status: 503 }));
  return auth.finish(NextResponse.json({ ...data, processingEnabled: process.env.PENDANT_WORKER_ENABLED !== "false", diagnostics: diagnostics.error ? null : diagnostics.data }));
}

export async function POST(request: NextRequest) {
  const auth = await archiveAuth(request, true);
  if (auth.response) return auth.response;
  try {
    const body = await request.json();
    if (body.action !== "recheck") throw new Error("Invalid action");
    const { data, error } = await auth.client.rpc("requeue_review_jobs", { p_limit: 100 });
    if (error) return auth.finish(NextResponse.json({ error: "Could not queue a recheck." }, { status: 503 }));
    return auth.finish(NextResponse.json({ queued: data }));
  } catch {
    return auth.finish(NextResponse.json({ error: "Invalid processing action." }, { status: 400 }));
  }
}
