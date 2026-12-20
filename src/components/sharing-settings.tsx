"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Share = {
  id: string;
  label: string;
  timeline: boolean;
  expires_at: string;
  activated_at: string | null;
};

function defaultExpiry() {
  const date = new Date(Date.now() + 14 * 86400000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

async function request(method: string, body?: unknown) {
  const response = await fetch("/api/tracking/shares", {
    method, cache: "no-store", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", "x-deeplog-backend": "deeplog" },
  });
  if (response.status === 401) throw new Error("Sign in as the DeepLog owner to manage sharing.");
  if (!response.ok) throw new Error("Could not update sharing. Reopen Sharing to check the latest status.");
  return response.json();
}

export function SharingSettings() {
  const [shares, setShares] = useState<Share[]>();
  const [label, setLabel] = useState("");
  const [expires, setExpires] = useState(defaultExpiry);
  const [timeline, setTimeline] = useState(false);
  const [invite, setInvite] = useState<{ id: string; link: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void request("GET").then(setShares).catch(e => setError(e.message));
  }, []);

  async function update(id?: string) {
    setError("");
    setBusy(true);
    try {
      if (id) {
        await request("DELETE", { id });
        setShares(current => current?.filter(s => s.id !== id));
        if (invite?.id === id) setInvite(undefined);
      } else {
        const cutoff = new Date(expires);
        if (!(cutoff.getTime() > Date.now())) throw new Error("Choose a future expiry.");
        const { share, link } = await request("POST", { label, expires: cutoff.toISOString(), timeline });
        setShares(current => [share, ...(current ?? [])]);
        setInvite({ id: share.id, link });
        setCopied(false);
        setLabel("");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sharing unavailable.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="space-y-5 text-sm">
    <h3 className="text-xl font-semibold">Sharing</h3>
    <p>Share project names and totals for completed timers started after link creation.
      Descriptions, tags, running timers and earlier history stay private.</p>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void update(); }}>
      <label className="block">Private label
        <Input className="mt-1" required maxLength={80} placeholder="Weekly review"
          value={label} onChange={e => setLabel(e.target.value)} />
      </label>
      <label className="block">Link and access expire ({Intl.DateTimeFormat().resolvedOptions().timeZone})
        <Input className="mt-1" required type="datetime-local" value={expires}
          onChange={e => setExpires(e.target.value)} />
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={timeline} onChange={e => setTimeline(e.target.checked)} />
        Show individual timers with start and stop times
      </label>
      <p className="text-muted-foreground">The first person to activate this link gets read-only access in that browser until the selected time.</p>
      <Button disabled={!shares || busy || !label.trim()}>Create single-use link</Button>
    </form>
    {error && <p role="alert">{error}</p>}
    {invite && <div className="rounded-lg border p-4 space-y-2">
      <p>Copy this link now. It cannot be retrieved later.</p>
      <Input readOnly aria-label="Single-use link" value={invite.link} onFocus={e => e.target.select()} />
      <Button variant="outline" onClick={async () => {
        try { await navigator.clipboard.writeText(invite.link); setCopied(true); }
        catch { setError("Select the link and copy it manually."); }
      }}>{copied ? "Copied" : "Copy link"}</Button>
    </div>}
    <h4 className="font-semibold">Shared access</h4>
    {shares?.length === 0 && <p>No active or pending links.</p>}
    {shares?.map(s => <div key={s.id} className="flex items-center gap-3 border-t pt-3">
      <div className="min-w-0 flex-1 break-words">
        <strong>{s.label}</strong> · {s.activated_at ? "Active" : "Pending"} · {s.timeline ? "Timeline" : "Totals"}
        <p className="text-muted-foreground">Expires {new Date(s.expires_at).toLocaleString()}</p>
      </div>
      <Button variant="outline" disabled={busy} onClick={() => void update(s.id)}>Revoke</Button>
    </div>)}
  </section>;
}
