import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE, ownerSettings, SESSION_MAX_AGE } from "./policy";

/**
 * Server-only Supabase access: no browser SDK or localStorage token copy.
 * Create a fresh context per request and finish EVERY response to retain refreshes.
 */
export function authContext(request: NextRequest) {
  const settings = ownerSettings();
  const incoming = new Map(request.cookies.getAll().map(c => [c.name, c.value]));
  const writes = new Map<string, { value: string; options: CookieOptions }>();
  const headers = new Map<string, string>();
  const supabase = createServerClient(settings.url, settings.key, {
    cookieOptions: {
      name: AUTH_COOKIE,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: SESSION_MAX_AGE,
    },
    cookies: {
      getAll: () => [...incoming].map(([name, value]) => ({ name, value })),
      setAll(cookies, cacheHeaders) {
        for (const { name, value, options } of cookies) {
          incoming.set(name, value);
          writes.set(name, { value, options });
        }
        for (const [name, value] of Object.entries(cacheHeaders || {})) headers.set(name, value);
      },
    },
  });

  function clearCookies(includeVerifier: boolean) {
    for (const name of new Set([...incoming.keys(), ...writes.keys()])) {
      if (name === AUTH_COOKIE || name.startsWith(AUTH_COOKIE + ".") ||
          (includeVerifier && name.startsWith(AUTH_COOKIE + "-"))) {
        writes.set(name, { value: "", options: { maxAge: 0 } });
        incoming.delete(name);
      }
    }
  }

  const clear = () => clearCookies(true);
  const clearSession = () => clearCookies(false);

  function finish(response: NextResponse) {
    for (const [name, value] of headers) response.headers.set(name, value);
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("Pragma", "no-cache");
    response.headers.set("Expires", "0");
    for (const [name, { value, options }] of writes) {
      response.cookies.set(name, value, {
        ...options, path: "/", httpOnly: true, secure: true, sameSite: "lax",
      });
    }
    return response;
  }

  // Middleware forwards refreshed cookies to downstream server handlers as well.
  function forward() {
    for (const [name, value] of incoming) request.cookies.set(name, value);
    return finish(NextResponse.next({ request: { headers: request.headers } }));
  }

  return { supabase, settings, clear, clearSession, finish, forward };
}

export function authUnavailable() {
  return NextResponse.json(
    { error: "Sign-in is not configured yet." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
