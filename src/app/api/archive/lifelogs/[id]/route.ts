import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";

export const dynamic = "force-dynamic";
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  const { id } = await params;
  if (!id || id.length > 2048) return auth.finish(NextResponse.json({ error: "Invalid recording ID" }, { status: 400 }));
  const { data, error } = await auth.client.rpc("get_lifelog", {
    p_id: id, p_include_contents: false, p_include_markdown: false,
  });
  if (error) return auth.finish(NextResponse.json({ error: "Recording could not be retrieved." }, { status: 503 }));
  return auth.finish(NextResponse.json(data || { error: "Recording not found." }, { status: data ? 200 : 404 }));
}
