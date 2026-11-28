import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { authContext, authUnavailable } from "@/lib/auth/server";
import { isOwner, ownerSettings, sameOrigin } from "@/lib/auth/policy";

export async function archiveAuth(request: NextRequest, write = false) {
  const bearer = request.headers.get("authorization");
  if (bearer) {
    try {
      if (!/^Bearer [^\s]+$/.test(bearer)) return { response: denied() };
      const settings = ownerSettings();
      const client = createClient(settings.url, settings.key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: bearer } },
      });
      const { data, error } = await client.auth.getClaims(bearer.slice(7));
      if (error || !data || !isOwner(data.claims, settings)) return { response: denied() };
      return { client, settings, finish: privateResponse, forward: () => privateResponse(NextResponse.next()) };
    } catch { return { response: denied() }; }
  }
  let context: ReturnType<typeof authContext>;
  try { context = authContext(request); } catch { return { response: authUnavailable() }; }
  if (write && !sameOrigin(request.headers.get("origin"), context.settings)) {
    return { response: context.finish(NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 })) };
  }
  try {
    const { data, error } = await context.supabase.auth.getClaims();
    if (!error && data && isOwner(data.claims, context.settings)) {
      return { client: context.supabase, settings: context.settings, finish: context.finish, forward: context.forward };
    }
  } catch { /* Fail closed. */ }
  context.clear();
  return { response: context.finish(denied()) };
}

export function privateResponse(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}
function denied() {
  return privateResponse(NextResponse.json({ error: "Sign-in required." }, { status: 401 }));
}
