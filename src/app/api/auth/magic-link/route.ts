import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { normalizeEmail, sameOrigin } from "@/lib/auth/policy";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return authUnavailable(); }
  const { supabase, settings, finish } = context;
  if (!sameOrigin(request.headers.get("origin"), settings)) {
    return finish(NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 }));
  }
  let email: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 1024) throw new Error("Body too large");
    email = JSON.parse(raw).email;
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
    return finish(NextResponse.json({ ok: true }));
  } catch {
    return finish(NextResponse.json({ error: "Sign-in is temporarily unavailable." }, { status: 503 }));
  }
}
