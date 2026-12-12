import { parseTimerAuditReport } from "@/lib/timer-audit-data";

let windowStarted = 0;
let reports = 0;

/** Content-free, untrusted client timings. Never authenticate against Toggl for telemetry. */
export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return new Response(null, { status: 403 });
  const origin = request.headers.get("origin");
  if (origin) {
    // Next can expose an internal listen address behind a reverse proxy.
    // Validate against the public request host rather than that internal URL.
    const host = request.headers.get("x-forwarded-host")?.split(",")[0].trim()
      || request.headers.get("host") || new URL(request.url).host;
    try {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.host !== host.toLowerCase()) return new Response(null, { status: 403 });
    } catch { return new Response(null, { status: 403 }); }
  }
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return new Response(null, { status: 415 });
  if (Date.now() - windowStarted >= 60_000) { windowStarted = Date.now(); reports = 0; }
  if (++reports > 300) return new Response(null, { status: 429 });
  // Bound streamed bodies too; do not rely on the caller's Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 60_000) { void reader.cancel().catch(() => {}); return new Response(null, { status: 413 }); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const data:unknown=JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(data) || !data.length || data.length>30) return new Response(null, {status:400});
    const reports=data.map(parseTimerAuditReport);
    if (reports.some(report=>!report)) return new Response(null, {status:400});
    for (const report of reports) {
      try { console.info("[deeplog-timer-audit]", JSON.stringify({...report,receivedAt:Date.now()})); } catch { /* Best effort. */ }
    }
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch { return new Response(null, { status: 400 }); }
  finally { reader.releaseLock(); }
}
