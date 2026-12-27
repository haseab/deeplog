// Browsers share a 64 KiB keepalive budget across outstanding requests.
// Leave room for protection metadata, other saves and lifecycle diagnostics.
export function timerKeepalive(body: BodyInit | null | undefined) {
  return typeof body === "string" && body.length <= 16384 &&
    new TextEncoder().encode(body).byteLength <= 16384;
}
