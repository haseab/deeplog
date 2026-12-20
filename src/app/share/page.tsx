"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

import { Tracker, type Report } from "./tracker";

export default function Viewer() {
  const [invite, setInvite] = useState<string | null>(null);
  const [range, setRange] = useState("");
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
        const response = await fetch("/api/viewer" + range, { cache: "no-store" });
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
        timer = setTimeout(refresh, Math.max(1000, Math.min(10000, Date.parse(data.expires) - Date.now())));
      } catch {
        if (closed) return;
        setReport(undefined);
        setMessage("Unable to check access. Retrying shortly…");
        timer = setTimeout(refresh, 30000);
      }
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [invite, range]);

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
        setMessage("This link is invalid, expired or at its device limit.");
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

  if (!invite && report) return <Tracker key={report.from + report.to + report.expires}
    report={report} navigate={setRange} onDenied={() => {
      setReport(undefined);
      setMessage("No active access in this browser. Ask the owner for a new link.");
    }} />;

  return <main className="mx-auto max-w-xl space-y-5 px-5 py-12">
    <p className="text-sm font-medium text-muted-foreground">DeepLog · Read only</p>
    <h1 className="text-3xl font-semibold">Shared tracker</h1>
    {invite ? <>
      <p>Activate in the browser you want to use. This link supports up to three browser profiles. Activating replaces your current viewer session. Bookmark the page after activation.</p>
      <Button disabled={busy} onClick={activate}>{busy ? "Activating…" : "Activate access"}</Button>
      {message !== "Checking access…" && <p role="alert">{message}</p>}
      <a className="block underline" href="/share">Open existing session</a>
    </> : <p role="status">{message}</p>}
  </main>;
}
