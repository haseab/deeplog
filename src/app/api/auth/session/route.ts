import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { isOwner } from "@/lib/auth/policy";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  try {
    const { data, error } = await context.supabase.auth.getClaims();
    if (!error && data && isOwner(data.claims, context.settings)) {
      return context.finish(NextResponse.json({ authenticated: true }));
    }
  } catch { /* Treat provider failures as unauthenticated. */ }
  context.clear();
  return context.finish(NextResponse.json({ authenticated: false }, { status: 401 }));
}
