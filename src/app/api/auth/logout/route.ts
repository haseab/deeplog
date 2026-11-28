import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { sameOrigin } from "@/lib/auth/policy";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  if (!sameOrigin(request.headers.get("origin"), context.settings)) {
    return context.finish(NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 }));
  }
  try {
    const { error } = await context.supabase.auth.signOut({ scope: "local" });
    context.clear();
    if (error && error.status !== 401 && error.status !== 403) {
      return context.finish(NextResponse.json({ error: "Local sign-out completed; server revocation could not be confirmed." }, { status: 503 }));
    }
    return context.finish(NextResponse.json({ ok: true }));
  } catch {
    context.clear();
    return context.finish(NextResponse.json({ error: "Local sign-out completed; server revocation could not be confirmed." }, { status: 503 }));
  }
}
