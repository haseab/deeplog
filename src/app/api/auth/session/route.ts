import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { ownerSession, sessionUnavailable } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  const state = await ownerSession(() => context.supabase.auth.getClaims(), context.settings);
  if (state === "authenticated") {
    return context.finish(NextResponse.json({ authenticated: true }));
  }
  if (state === "unavailable") return context.finish(sessionUnavailable());
  context.clearSession();
  return context.finish(NextResponse.json({ authenticated: false }, { status: 401 }));
}
