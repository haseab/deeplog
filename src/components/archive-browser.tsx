"use client";
import { initialArchiveQuery } from "@/lib/archive/link-range";
import { useCallback, useEffect, useRef, useState } from "react";

type Row = {
  id?: string; lifelog_id?: string; title?: string; snippet?: string; content?: string;
  node_path?: string; ordinal?: number; start_time?: string; lifelog_start_time?: string; speaker_name?: string;
};
type Page = { items: Row[]; nextCursor?: string | null; nextAfter?: number | null; kind?: string };
async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (response.status === 401) { window.location.assign("/login"); throw new Error("Sign-in required."); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load the archive.");
  return result;
}
function time(value?: string) { return value ? new Date(value).toLocaleString() : ""; }

export function ArchiveBrowser({ initialQuery = "", initialFrom, initialTo }: { initialQuery?: string; initialFrom?: string; initialTo?: string }) {
  const initial = initialArchiveQuery(initialQuery, initialFrom, initialTo);
  const [input, setInput] = useState(initial.query), [query, setQuery] = useState(initial.query);
  const [range, setRange] = useState({ from: initial.from, to: initial.to });
  const [page, setPage] = useState<Page>({ items: [] });
  const [recording, setRecording] = useState<Row | null>(null);
  const [segments, setSegments] = useState<Page>({ items: [] });
  const [loading, setLoading] = useState(true), [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState(""), [detailError, setDetailError] = useState("");
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor?: string) => {
    listRequest.current?.abort();
    const control = new AbortController(); listRequest.current = control;
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (query) params.set("q", query);
      if (range.from) params.set("from", range.from);
      if (range.to) params.set("to", range.to);
      if (cursor) params.set("cursor", cursor);
      const data = await read<Page>("/api/archive/lifelogs?" + params, control.signal);
      setPage(previous => ({ ...data, items: cursor ? [...previous.items, ...data.items] : data.items }));
    } catch (cause) {
      if (!control.signal.aborted) setError(cause instanceof Error ? cause.message : "Archive unavailable.");
    } finally { if (!control.signal.aborted) setLoading(false); }
  }, [query, range]);
  useEffect(() => { setPage({ items: [] }); void load(); return () => listRequest.current?.abort(); }, [load]);
  useEffect(() => () => detailRequest.current?.abort(), []);

  async function open(row: Row) {
    detailRequest.current?.abort();
    const control = new AbortController(); detailRequest.current = control;
    setRecording(row); setSegments({ items: [] }); setDetailLoading(true); setDetailError("");
    const id = encodeURIComponent(row.lifelog_id || row.id || "");
    try {
      const [metadata, transcript] = await Promise.all([
        read<Row>("/api/archive/lifelogs/" + id, control.signal),
        read<Page>("/api/archive/lifelogs/" + id + "/segments" + (range.from ? "?at=" + encodeURIComponent(range.from) : ""), control.signal),
      ]);
      setRecording(metadata); setSegments(transcript);
    } catch (cause) { if (!control.signal.aborted) setDetailError(cause instanceof Error ? cause.message : "Transcript unavailable."); }
    finally { if (!control.signal.aborted) setDetailLoading(false); }
  }
  async function moreTranscript() {
    if (!recording?.id || segments.nextAfter == null) return;
    detailRequest.current?.abort();
    const control = new AbortController(); detailRequest.current = control;
    setDetailLoading(true); setDetailError("");
    try {
      const next = await read<Page>("/api/archive/lifelogs/" + encodeURIComponent(recording.id) + "/segments?after=" + segments.nextAfter, control.signal);
      if (!control.signal.aborted) setSegments(previous => ({ ...next, items: [...previous.items, ...next.items] }));
    } catch (cause) { if (!control.signal.aborted) setDetailError(cause instanceof Error ? cause.message : "Could not load more."); }
    finally { if (!control.signal.aborted) setDetailLoading(false); }
  }
  async function logout() {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (response.ok) window.location.assign("/login");
    else setError("Sign-out could not be confirmed. Please retry.");
  }

  return <main className="mx-auto max-w-6xl px-5 py-8">
    <header className="mb-8 flex items-center justify-between">
      <div><p className="text-sm text-muted-foreground">deeplog</p><h1 className="text-2xl font-semibold tracking-tight">Your archive</h1></div>
      <button onClick={logout} className="text-sm text-muted-foreground underline underline-offset-4">Sign out</button>
    </header>
    <form onSubmit={event => { event.preventDefault(); setRange({ from: "", to: "" }); setQuery(input); }} className="mb-6 flex gap-2">
      <input aria-label="Search transcripts" value={input} onChange={event => setInput(event.target.value)} placeholder="Search exact text…" className="h-11 min-w-0 flex-1 rounded-md border bg-background px-3" />
      <button className="rounded-md bg-primary px-5 text-sm text-primary-foreground">Search</button>
    </form>
    {range.from && <p className="mb-4 text-sm text-muted-foreground">Recordings around {time(range.from)} <button className="ml-2 underline" onClick={() => setRange({ from: "", to: "" })}>Clear dates</button></p>}
    {error && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
    <div className="grid gap-6 md:grid-cols-[minmax(240px,1fr)_2fr]">
      <section aria-label="Recordings" className="space-y-2">
        {page.items.map((row, index) => <button key={(row.id || row.lifelog_id || "") + ":" + (row.node_path || index)} onClick={() => void open(row)}
          className="block w-full rounded-lg border p-4 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
          <span className="block text-sm font-medium">{row.title || (row.lifelog_id ? "Transcript match" : "Untitled recording")}</span>
          <span className="mt-1 block text-xs text-muted-foreground">{time(row.lifelog_start_time || row.start_time)}</span>
          {row.snippet && <span className="mt-2 block whitespace-pre-wrap text-sm">{row.snippet}</span>}
        </button>)}
        {loading && <p role="status" className="py-4 text-sm text-muted-foreground">Loading…</p>}
        {!loading && !error && page.items.length === 0 && <p className="py-4 text-sm text-muted-foreground">{query ? "No matching text." : "No recordings imported yet."}</p>}
        {page.nextCursor && <button disabled={loading} onClick={() => void load(page.nextCursor!)} className="w-full rounded-md border py-3 text-sm">Load more</button>}
      </section>
      <section aria-label="Transcript" className="min-w-0 rounded-lg border p-5">
        {!recording ? <p className="text-sm text-muted-foreground">Open a recording to read its transcript.</p> : <>
          <h2 className="mb-1 text-lg font-semibold">{recording.title || "Recording"}</h2>
          <p className="mb-6 text-xs text-muted-foreground">{time(recording.start_time)}</p>
          {segments.items.map((row, index) => row.content ? <p key={row.node_path || index} className="mb-4 whitespace-pre-wrap break-words text-sm leading-6">
            {row.speaker_name && <span className="mr-2 font-medium">{row.speaker_name}</span>}{row.content}
          </p> : null)}
          {detailError && <p role="alert" className="text-sm text-destructive">{detailError}</p>}
          {detailLoading && <p role="status" className="text-sm text-muted-foreground">Loading transcript…</p>}
          {segments.nextAfter != null && <button disabled={detailLoading} onClick={() => void moreTranscript()} className="mt-4 rounded-md border px-4 py-2 text-sm">Continue transcript</button>}
        </>}
      </section>
    </div>
  </main>;
}
