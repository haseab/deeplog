"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Copy, Ellipsis, Users } from "lucide-react";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { Pair, pairRequest, readPair, refreshPair, setPair, subscribePair } from "@/lib/together";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "./ui/dropdown-menu";

export function usePair() {
  return useSyncExternalStore(subscribePair, readPair, () => null);
}

// Only invalidate a memoized timeline row when its own link changes.
export function useSharedEntry(entryId: number | null) {
  return useSyncExternalStore(subscribePair, () => {
    const pair = readPair();
    return entryId !== null && !!pair?.connected && pair.entries.includes(entryId);
  }, () => false);
}

export function SharedCombineNotice({ keep, remove }: { keep: number; remove: number }) {
  const sharedKeep = useSharedEntry(keep);
  const sharedRemove = useSharedEntry(remove);
  if (!sharedKeep && !sharedRemove) return null;
  return <p className="text-sm font-medium text-teal-700 dark:text-teal-300">
    {sharedKeep && sharedRemove ? "These entries will be combined on both timelines."
      : sharedRemove ? "Your partner’s shared copy will also be deleted. The combined entry stays private."
      : "The shared time range will change on both timelines. Your personal details stay private."}
  </p>;
}

export function PairMonitor() {
  const state = usePair();
  const waiting = !!state && !state.connected;
  useEffect(() => {
    const load = () => {
      if (!document.hidden) void refreshPair().catch(() => {});
    };
    load();
    const timer = setInterval(load, waiting ? 5000 : 30000);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [waiting]);
  useEffect(() => {
    if (!state) return;
    const end = Date.parse(state.connected ? state.expires : state.until);
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      if (Date.now() >= end) setPair(null);
      else timer = setTimeout(check, Math.min(end - Date.now(), 2147483647));
    };
    check();
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => () => setPair(null), []);
  return null;
}

export function SharedSaveMenu({
  onSave,
  snap,
  disabled,
}: {
  onSave: (pair: string, snap: boolean) => void;
  snap?: boolean;
  disabled?: boolean;
}) {
  const state = usePair();
  if (!state?.connected || localStorage.getItem("e2ee_enabled") === "true") return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          aria-label="More save options"
          variant="outline"
          disabled={disabled}
          className="size-11 shrink-0 rounded-lg"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="z-[80] min-w-48 rounded-xl p-1.5 shadow-lg">
        <DropdownMenuItem className="min-h-11" onSelect={() => onSave(state.pair, false)}>
          <Users />
          Save for both
        </DropdownMenuItem>
        {snap && (
          <DropdownMenuItem className="min-h-11" onSelect={() => onSave(state.pair, true)}>
            <Users />
            Save &amp; snap for both
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function tonight() {
  const date = new Date();
  date.setHours(24, 0, 0, 0);
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function PairSettings() {
  const state = usePair();
  const owner = browserTrackingBackend() === "deeplog";
  const [expires, setExpires] = useState(tonight);
  const [invite, setInvite] = useState<{ pair: string; link: string }>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void refreshPair().catch(() => setError("Could not check your connection."));
  }, []);
  async function change() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      if (state) {
        await pairRequest("disconnect", { pair: state.pair });
        setPair(null);
        setInvite(undefined);
      } else {
        if (!(Date.parse(expires) > Date.now())) throw Error("Choose a future date and time.");
        const { link, ...next } = await pairRequest<Pair & { link: string }>("invite", {
          expires: new Date(expires).toISOString(),
        });
        setInvite({ pair: next.pair, link });
        setPair(next);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update shared tracking.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mb-6 space-y-3 rounded-xl border p-4 text-sm">
      <h3 className="flex items-center gap-2 font-semibold">
        <Users className="size-4" />
        Shared tracking
      </h3>
      {state ? (
        <>
          <div role="status" className="space-y-1">
            <div className="flex items-center gap-2 font-medium">
              <span
                className={
                  state.connected ? "size-2 rounded-full bg-emerald-500" : "size-2 rounded-full bg-amber-500"
                }
              />
              {state.connected
                ? state.partner
                  ? "Connected with " + state.partner
                  : "Connected"
                : "Waiting for acceptance"}
            </div>
            <p>Sharing ends {new Date(state.expires).toLocaleString()}</p>
            {state.connected ? (
              <p className="text-muted-foreground">
                Press U or choose Share it in the ••• menu. Sharing a running timer switches both accounts. Project changes apply only when exactly one active project matches by name. Matching tags are added to the other entry. Press U again or choose Unlink entry to keep both copies and edit them independently. Other shared entries stay connected.
              </p>
            ) : (
              <p className="text-muted-foreground">
                Send this single-use link privately. Accept by {new Date(state.until).toLocaleTimeString()}.
              </p>
            )}
          </div>
          {!state.connected && invite?.pair === state.pair && (
            <div className="flex gap-2">
              <Input
                readOnly
                aria-label="Invitation link"
                onFocus={(e) => e.target.select()}
                value={invite.link}
              />
              <Button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(invite.link);
                    setCopied(true);
                  } catch {
                    setError("Select and copy the link manually.");
                  }
                }}
              >
                {copied ? <Check /> : <Copy />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
          <Button type="button" disabled={busy} variant="outline" onClick={change}>
            {state.connected ? "Disconnect" : "Cancel invite"}
          </Button>
        </>
      ) : owner ? (
        <>
          <p className="text-muted-foreground">
            Invite one Toggl user. Either of you can share selected entries. Shared entries use a matching project name when available. Matching tags are added without removing existing tags.
          </p>
          <label className="block space-y-1">
            <span>End sharing (local time)</span>
            <Input type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </label>
          <Button type="button" disabled={busy} onClick={change}>
            Create invite link
          </Button>
        </>
      ) : (
        <p>Open a shared tracking invitation to connect this Toggl account.</p>
      )}
      {typeof window !== "undefined" && localStorage.getItem("e2ee_enabled") === "true" && (
        <p className="text-muted-foreground">Encrypted descriptions cannot be shared.</p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
