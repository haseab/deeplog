import { isAuthError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { isOwner, type OwnerSettings } from "./policy";

type Identity = Parameters<typeof isOwner>[0];
type ClaimsCheck = () => Promise<{ data: { claims: Identity } | null; error: unknown }>;
export type OwnerSession = "authenticated" | "unauthenticated" | "unavailable";

/** A failed provider request denies access without destroying a recoverable session. */
export async function ownerSession(check: ClaimsCheck, settings: OwnerSettings): Promise<OwnerSession> {
  try {
    const { data, error } = await check();
    if (error) return temporaryAuthFailure(error) ? "unavailable" : "unauthenticated";
    return data && isOwner(data.claims, settings) ? "authenticated" : "unauthenticated";
  } catch (error) {
    return temporaryAuthFailure(error) ? "unavailable" : "unauthenticated";
  }
}

function temporaryAuthFailure(error: unknown): boolean {
  if (!isAuthError(error) || isAuthRetryableFetchError(error)) return true;
  const status = error.status;
  // Missing/invalid sessions are definitive. Unknown failures, throttling and
  // provider outages can recover, so they must never become a local sign-out.
  return status === undefined || ![400, 401, 403, 404, 422].includes(status);
}

export function sessionUnavailable() {
  return NextResponse.json(
    { error: "Sign-in could not be checked. Please try again." },
    { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "5" } },
  );
}
