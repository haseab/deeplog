import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export const shareSecret = () => randomBytes(32).toString("base64url");
export const shareHash = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const validSecret = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

// Together guests keep only a random browser handle in application storage.
// The handle alone grants no access and cannot select a different cookie.
export function guestSession(response: Response, token: string, existing?: string) {
  const handle = existing && /^dl-session-[a-zA-Z0-9_-]{43}$/.test(existing)
    ? existing : "dl-session-" + shareSecret();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", cookieKey(handle), nonce);
  const sealed = Buffer.concat([nonce,cipher.update(token,"utf8"),cipher.final(),cipher.getAuthTag()]);
  response.headers.set("x-deeplog-guest", handle);
  response.headers.append("Set-Cookie", "__Host-dl-guest=" + handle + "." +
    sealed.toString("base64url") + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000");
  return response;
}

function cookieKey(handle: string) {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw Error("Shared session storage unavailable");
  return Buffer.from(hkdfSync("sha256",key,handle,"deeplog-guest-v1",32));
}

export function resolveGuestSession(request: import("next/server").NextRequest, value: string) {
  if (!value.startsWith("dl-session-")) return value;
  const cookie = request.cookies.get("__Host-dl-guest")?.value;
  if (!cookie?.startsWith(value + ".")) return "";
  try {
    const sealed = Buffer.from(cookie.slice(value.length + 1), "base64url");
    const cipher = createDecipheriv("aes-256-gcm",cookieKey(value),sealed.subarray(0,12));
    cipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([cipher.update(sealed.subarray(12,-16)),cipher.final()]).toString();
  } catch { return ""; }
}
