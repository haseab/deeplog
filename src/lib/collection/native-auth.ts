import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { normalizeEmail, ownerSettings, isOwner } from "@/lib/auth/policy";
import { privateResponse } from "@/lib/archive/auth";

export async function nativeLogin(request: NextRequest) {
  try {
    const settings = ownerSettings();
    const origin = request.headers.get("origin");
    if (origin && origin !== settings.origin) return reply({ error: "Origin not allowed." }, 403);
    const raw = await request.text();
    if (raw.length > 2048) return reply({ error: "Invalid request." }, 400);
    const { email, challenge } = JSON.parse(raw);
    if (typeof email !== "string" || typeof challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return reply({ error: "Invalid request." }, 400);
    if (normalizeEmail(email) !== settings.ownerEmail) return reply({ ok: true });
    const response = await fetch(settings.url + "/auth/v1/otp?redirect_to=" + encodeURIComponent(settings.origin + "/auth/callback"), {
      method: "POST", headers: { apikey: settings.key, "Content-Type": "application/json" },
      body: JSON.stringify({ email: settings.ownerEmail, create_user: false, code_challenge: challenge, code_challenge_method: "s256" }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return reply({ error: response.status === 429 ? "Please wait before requesting another link." : "Email delivery is unavailable." }, response.status === 429 ? 429 : 503);
    return reply({ ok: true });
  } catch { return reply({ error: "Sign-in is unavailable." }, 503); }
}
export async function nativeToken(request: NextRequest) {
  try {
    const settings = ownerSettings();
    const origin = request.headers.get("origin");
    if (origin && origin !== settings.origin) return reply({ error: "Origin not allowed." }, 403);
    const raw = await request.text();
    if (raw.length > 8192) return reply({ error: "Invalid request." }, 400);
    const value = JSON.parse(raw);
    let grant, body;
    if (typeof value.refreshToken === "string" && value.refreshToken.length <= 4096) {
      grant = "refresh_token"; body = { refresh_token: value.refreshToken };
    } else if (typeof value.code === "string" && value.code.length <= 2048 && typeof value.verifier === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(value.verifier)) {
      grant = "pkce"; body = { auth_code: value.code, code_verifier: value.verifier };
    } else return reply({ error: "Invalid sign-in request." }, 400);
    const response = await fetch(settings.url + "/auth/v1/token?grant_type=" + grant, {
      method: "POST", headers: { apikey: settings.key, "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return reply({ error: "This session could not be renewed. Sign in again." }, 401);
    const tokens = await response.json();
    if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string") return reply({ error: "Invalid session response." }, 503);
    const client = createClient(settings.url, settings.key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.auth.getUser(tokens.access_token);
    if (error || !data.user?.email_confirmed_at || !isOwner({ ...data.user, sub: data.user.id }, settings)) return reply({ error: "Account is not permitted." }, 403);
    return reply({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: Math.floor(Date.now()/1000) + Number(tokens.expires_in || 3600) });
  } catch { return reply({ error: "Session service is unavailable." }, 503); }
}
function reply(body: object, status = 200) { return privateResponse(NextResponse.json(body, { status })); }
