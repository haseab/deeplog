import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { archiveAuth } from "@/lib/archive/auth";
import { ownerSession, sessionUnavailable } from "@/lib/auth/session";

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/archive/")) {
    const auth = await archiveAuth(request);
    return auth.response || auth.forward();
  }
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  const login = request.nextUrl.pathname === "/login";
  const state = await ownerSession(() => context.supabase.auth.getClaims(), context.settings);
  if (state === "authenticated") {
    return login
      ? context.finish(NextResponse.redirect(context.settings.origin + (request.nextUrl.searchParams.get("app") === "pendant" ? "/pendant" : "/")))
      : context.forward();
  }
  if (state === "unavailable") return context.finish(sessionUnavailable());
  context.clearSession();
  if (login) return context.forward();
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return context.finish(NextResponse.json({ error: "Sign-in required." }, { status: 401 }));
  }
  return context.finish(NextResponse.redirect(context.settings.origin + "/login?app=pendant"));
}

export const config = {
  matcher: ["/login", "/pendant/:path*", "/api/archive/:path*"],
};
