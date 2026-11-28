import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { archiveAuth } from "@/lib/archive/auth";
import { isOwner } from "@/lib/auth/policy";

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/archive/")) {
    const auth = await archiveAuth(request);
    return auth.response || auth.forward();
  }
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  try {
    const { data, error } = await context.supabase.auth.getClaims();
    if (!error && data && isOwner(data.claims, context.settings)) return context.forward();
  } catch { /* Fail closed without exposing provider details. */ }
  context.clear();
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return context.finish(NextResponse.json({ error: "Sign-in required." }, { status: 401 }));
  }
  return context.finish(NextResponse.redirect(context.settings.origin + "/login"));
}

export const config = {
  matcher: ["/pendant/:path*", "/api/archive/:path*"],
};
