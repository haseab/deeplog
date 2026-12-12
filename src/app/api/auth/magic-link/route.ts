import { loginDestination } from "@/lib/auth/destination";
import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { AUTH_DESTINATION_COOKIE, normalizeEmail, sameOrigin } from "@/lib/auth/policy";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  const { supabase, settings, finish } = context;
  if (!sameOrigin(request.headers.get("origin"), settings)) {
    return finish(NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 }));
  }
  let email: unknown;
  let destination = "pendant";
  let next: string | undefined;
  try {
    const raw = await request.text();
    if (raw.length > 4096) throw new Error("Body too large");
    const body = JSON.parse(raw);
    email = body.email;
    destination = body.destination === "tracking" ? "tracking" : "pendant";
    if (body.next !== undefined) next = loginDestination(body.next, destination === "tracking" ? "/" : "/pendant");
  } catch {
    return finish(NextResponse.json({ error: "Enter a valid email address." }, { status: 400 }));
  }
  if (typeof email !== "string" || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return finish(NextResponse.json({ error: "Enter a valid email address." }, { status: 400 }));
  }
  // No registration and no outbound request at all for another email.
  if (normalizeEmail(email) !== settings.ownerEmail) {
    return finish(NextResponse.json({ ok: true }));
  }
  try {
    const { error } = await supabase.auth.signInWithOtp({
      email: settings.ownerEmail,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: settings.origin + "/auth/callback",
      },
    });
    if (error) {
      const status = error.status === 429 ? 429 : 503;
      return finish(NextResponse.json({
        error: status === 429
          ? "Please wait before requesting another sign-in link."
          : "Could not send the sign-in link. Check the email delivery settings.",
      }, { status }));
    }
    const response = NextResponse.json({ ok: true });
    response.cookies.set(AUTH_DESTINATION_COOKIE, next ?? destination, { path: "/", httpOnly: true, secure: true, sameSite: "lax", maxAge: 3600 });
    return finish(response);
  } catch {
    return finish(NextResponse.json({ error: "Sign-in is temporarily unavailable." }, { status: 503 }));
  }
}
