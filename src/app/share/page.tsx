"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Report = {
  since: string;
  expires: string;
  timeline: boolean;
  rows: { project: string; seconds: number; start: string | null; stop: string | null }[];
};
const format = (value: string) => new Date(value).toLocaleString();
function duration(seconds: number) {
  return Math.floor(seconds / 3600) + "h " + Math.floor(seconds / 60 % 60) + "m " + seconds % 60 + "s";
}

export default function Viewer() {
  const [invite, setInvite] = useState<string | null>(null);
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState("Checking access…");
  const [busy, setBusy] = useState(false);

  useEffect(() => { setInvite(location.hash.slice(1)); }, []);
  useEffect(() => {
    if (invite !== "") return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      clearTimeout(timer);
      try {
        const response = await fetch("/api/viewer", { cache: "no-store" });
        if (closed) return;
        if (response.status === 401) {
          setReport(undefined);
          setMessage("No active access in this browser. Ask the owner for a new link.");
          return;
        }
        if (!response.ok) throw new Error();
        const data: Report = await response.json();
        if (closed) return;
        setReport(data);
        timer = setTimeout(refresh, Math.max(1000, Math.min(30000, Date.parse(data.expires) - Date.now())));
      } catch {
        if (closed) return;
        setReport(undefined);
        setMessage("Unable to check access. Retrying shortly…");
        timer = setTimeout(refresh, 30000);
      }
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [invite]);

  useEffect(() => {
    if (!report) return;
    const remaining = Date.parse(report.expires) - Date.now();
    if (remaining > 2147483647) return; // Rechecked on every refresh.
    const timeout = setTimeout(() => {
      setReport(undefined);
      setMessage("Access expired.");
    }, Math.max(0, remaining));
    return () => clearTimeout(timeout);
  }, [report]);

  async function activate() {
    setBusy(true);
    try {
      const response = await fetch("/api/viewer", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invite }),
      });
      if (response.status === 410 || response.status === 400) {
        setMessage("This link is invalid, already used or expired.");
        return;
      }
      if (!response.ok) throw new Error();
      history.replaceState(null, "", "/share");
      setMessage("Checking access…");
      setInvite("");
    } catch {
      setMessage("Could not activate. Try again or open /share in this browser to check access.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="mx-auto max-w-xl space-y-5 px-5 py-12">
    <p className="text-sm font-medium text-muted-foreground">DeepLog · Read only</p>
    <h1 className="text-3xl font-semibold">Shared time</h1>
    {invite ? <>
      <p>Activate in the browser you want to use. This link works once and replaces any previous viewer session in this browser. Bookmark the page after activation.</p>
      <Button disabled={busy} onClick={activate}>{busy ? "Activating…" : "Activate access"}</Button>
      {message !== "Checking access…" && <p role="alert">{message}</p>}
      <a className="block underline" href="/share">Open existing session</a>
    </> : report ? <>
      <div className="rounded-xl bg-muted p-5">
        <p className="text-sm">Completed timers since {format(report.since)}</p>
        <p className="mt-2 text-2xl font-semibold tabular-nums">{duration(report.rows.reduce((sum, row) => sum + row.seconds, 0))}</p>
      </div>
      <p className="text-sm text-muted-foreground">Access expires {format(report.expires)} · Times shown in your local time</p>
      <h2 className="font-semibold">{report.timeline ? "Timeline" : "Project totals"}</h2>
      {!report.rows.length && <p>No completed timers yet.</p>}
      {report.rows.map((row, index) => <div key={index} className="border-t pt-3">
        <div className="flex justify-between gap-4">
          <span className="min-w-0 break-words">{row.project}</span>
          <span className="shrink-0 tabular-nums">{duration(row.seconds)}</span>
        </div>
        {row.start && row.stop && <p className="text-sm text-muted-foreground">{format(row.start)} to {format(row.stop)}</p>}
      </div>)}
    </> : <p role="status">{message}</p>}
  </main>;
}
