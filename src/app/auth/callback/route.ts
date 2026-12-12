import { loginDestination } from "@/lib/auth/destination";
import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { AUTH_COOKIE, AUTH_DESTINATION_COOKIE, isOwner } from "@/lib/auth/policy";
import { ownerSession, sessionUnavailable } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  const { supabase, settings, clear, finish } = context;
  const saved = request.cookies.get(AUTH_DESTINATION_COOKIE)?.value;
  const destination = saved === "tracking" ? "/" : loginDestination(saved);
  const success = () => {
    const response = NextResponse.redirect(settings.origin + destination);
    response.cookies.set(AUTH_DESTINATION_COOKIE, "", { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 0 });
    return finish(response);
  };
  const fail = () => {
    clear();
    return finish(NextResponse.redirect(settings.origin + "/login?error=link"));
  };
  try {
    // Reopening an old email link must not clear a current owner session.
    const hasSession = request.cookies.getAll().some(({ name }) =>
      name === AUTH_COOKIE || name.startsWith(AUTH_COOKIE + "."));
    if (hasSession) {
      const state = await ownerSession(() => supabase.auth.getClaims(), settings);
      if (state === "authenticated") return success();
      if (state === "unavailable") return finish(sessionUnavailable());
    }
    const code = request.nextUrl.searchParams.get("code");
    if (!code || code.length > 4096) return fail();
    if (!request.cookies.get(AUTH_COOKIE + "-code-verifier")?.value) {
      if (destination === "/") return fail();
      const nativeDestination = "deeplog-pendant://auth?code=" + encodeURIComponent(code);
      const html = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open Pendant</title><body style="font:16px system-ui;max-width:420px;margin:15vh auto;padding:24px"><h1>Finish signing in</h1><p>Open Pendant on the iPhone that requested this link.</p><p><a href="' + nativeDestination + '">Open Pendant</a></p><p>If you requested this in your browser, <a href="/login">request a new link</a> in that browser.</p></body></html>';
      return finish(new NextResponse(html, { headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      } }));
    }
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return fail();
    // Callback verifies the current account at the provider before accepting it.
    const { data, error: userError } = await supabase.auth.getUser();
    const user = data.user;
    if (userError || !user?.email_confirmed_at ||
        !isOwner({ ...user, sub: user.id }, settings)) {
      return fail();
    }
    // The stored destination is restricted to known application paths.
    return success();
  } catch {
    return fail();
  }
}
