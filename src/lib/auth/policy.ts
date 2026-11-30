export type OwnerSettings = {
  url: string;
  key: string;
  ownerEmail: string;
  ownerId: string;
  origin: string;
};

export const SESSION_MAX_AGE = 400 * 24 * 60 * 60;
export const AUTH_COOKIE = "dl-auth";
export const AUTH_DESTINATION_COOKIE = "dl-auth-destination";

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function ownerSettings(env: NodeJS.ProcessEnv = process.env): OwnerSettings {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  const ownerEmail = normalizeEmail(env.APP_OWNER_EMAIL || "");
  const ownerId = env.APP_OWNER_ID || "";
  // The versioned preview launcher supplies APP_ORIGIN, never a request header.
  const originValue = env.DEV_SESSION_ID ? env.APP_ORIGIN : env.APP_AUTH_ORIGIN;
  if (!url || !key || !ownerEmail || !ownerId || !originValue) {
    throw new Error("Owner authentication is not configured");
  }
  const origin = new URL(originValue);
  if (
    origin.protocol !== "https:" ||
    origin.username || origin.password || origin.search || origin.hash ||
    origin.pathname !== "/"
  ) {
    throw new Error("Authentication requires a configured HTTPS origin");
  }
  return { url, key, ownerEmail, ownerId, origin: origin.origin };
}

export function isOwner(
  identity: { sub?: unknown; email?: unknown; role?: unknown; is_anonymous?: unknown },
  settings: OwnerSettings,
): boolean {
  return identity.sub === settings.ownerId &&
    typeof identity.email === "string" &&
    normalizeEmail(identity.email) === settings.ownerEmail &&
    identity.role === "authenticated" && identity.is_anonymous !== true;
}

export function sameOrigin(origin: string | null, settings: OwnerSettings): boolean {
  return origin === settings.origin;
}
