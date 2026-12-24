"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Users } from "lucide-react";
import { Pair, pairRequest } from "@/lib/together";
import { NATIVE_TRACKING_TOKEN, selectBrowserTrackingBackend } from "@/lib/tracking-backend";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function Invitation() {
  const [secret, setSecret] = useState("");
  const [preview, setPreview] = useState<Pick<Pair, "expires" | "until"> & { inviter?: string }>();
  const [key, setKey] = useState("");
  const [account, setAccount] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  useEffect(() => {
    const invite = location.hash.slice(1);
    setSecret(invite);
    const saved = localStorage.getItem("toggl_session_token");
    if (saved && saved !== NATIVE_TRACKING_TOKEN) setKey(saved);
    void pairRequest<Pick<Pair, "expires" | "until"> & { inviter?: string }>(
      "preview",
      { secret: invite },
      "",
    )
      .then(setPreview)
      .catch(() => setError("This invitation is unavailable. Ask for a new link."));
  }, []);
  useEffect(() => {
    if (!preview || !key) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/validate-session-token", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-deeplog-backend": "toggl" },
          body: JSON.stringify({ sessionToken: key }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data.valid) throw Error();
        if (!controller.signal.aborted) setAccount(data.user.fullname || data.user.email || "Toggl user");
      } catch {
        if (!controller.signal.aborted) setError("Check your Toggl session key.");
      }
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, preview]);
  async function decline() {
    setBusy(true);
    try {
      await pairRequest("decline", { secret }, "");
      location.replace("/");
    } catch {
      setBusy(false);
      setError("Could not decline this link. You have not joined.");
    }
  }
  async function accept() {
    setBusy(true);
    setError("");
    try {
      await pairRequest("accept", { secret, consent }, key);
      history.replaceState(null, "", "/together");
      setAccepted(true);
      setKey("");
      setSecret("");
      // The response installs a browser handle, never the raw Toggl credential.
      selectBrowserTrackingBackend("toggl");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not accept invitation.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center bg-muted/30 p-4">
      <section className="w-full max-w-md space-y-5 rounded-2xl border bg-background p-6 shadow-sm">
        <Users className="size-10 rounded-xl bg-muted p-2" />
        <h1 className="text-xl font-semibold">
          {accepted ? "Shared tracking connected" : "Track time together"}
        </h1>
        {preview ? (
          <>
            <p className="text-sm">
              Share selected entries with {preview.inviter || "the DeepLog owner"} until{" "}
              <strong>{new Date(preview.expires).toLocaleString()}</strong>.
            </p>
            {accepted ? (
              <Button asChild>
                <Link href="/" replace>
                  Open DeepLog
                </Link>
              </Button>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Either person can add entries and edit shared descriptions and times. Sharing a running
                  timer stops the other person’s current timer at the shared start time. Switching to a private timer starts a blank private timer for the other person. Splitting applies to both copies. Confirming a shared deletion or combining away a shared entry deletes the other copy, too. Unlink to edit separately. Shared entries and project changes use a matching active project by name.
                  Without a unique match, your project stays as it is. Matching tags are added without removing your existing tags. Disconnect anytime in Settings → Sharing. Both copies remain.
                </p>
                <label className="block space-y-2 text-sm">
                  <span>Toggl session key</span>
                  <Input
                    type="password"
                    autoComplete="off"
                    value={key}
                    disabled={busy}
                    onChange={(e) => {
                      setKey(e.target.value.trim());
                      setAccount("");
                      setConsent(false);
                      setError("");
                    }}
                  />
                </label>
                {account && (
                  <p role="status" className="text-sm font-medium">
                    Connected as {account}
                  </p>
                )}
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0"
                    checked={consent}
                    disabled={!account || busy}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  I agree to encrypted server storage of my Toggl session key. It grants broader account
                  access. DeepLog will use it for shared tracking and block access when sharing ends. It
                  deletes the server copy on disconnect or during the next scheduled cleanup, which runs every
                  minute.
                </label>
                <div className="flex gap-2">
                  <Button disabled={!account || !consent || busy} onClick={accept}>
                    {busy ? "Connecting…" : "Accept invitation"}
                  </Button>
                  <Button disabled={busy} variant="ghost" onClick={decline}>
                    Decline
                  </Button>
                </div>
              </>
            )}
          </>
        ) : (
          !error && <p>Checking invitation…</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
