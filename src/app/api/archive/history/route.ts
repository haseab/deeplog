import { NextRequest, NextResponse } from "next/server";
import { archiveAuth } from "@/lib/archive/auth";
import { historyPage } from "@/lib/archive/history";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await archiveAuth(request);
  if (auth.response) return auth.response;
  try {
    return auth.finish(NextResponse.json(await historyPage(auth.client, request.nextUrl.searchParams)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "History unavailable.";
    const invalid = /Invalid|cursor|page size|Dates must/.test(message);
    return auth.finish(NextResponse.json({ error: message }, { status: invalid ? 400 : 503 }));
  }
}
