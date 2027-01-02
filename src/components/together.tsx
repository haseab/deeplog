"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, Copy, Ellipsis, Unlink, Users } from "lucide-react";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { differences, type TimelineCopy } from "@/lib/shared-comparison";
import { canCompare, compareCopies, comparisonFor, readPair, reconcileReviews, Pair, sharedReviews, markReviewed, acknowledgeReview, saveForBoth, pairRequest, readVisiblePair, refreshPair, setPair, subscribePair } from "@/lib/together";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverTrigger, PopoverContent } from "./ui/popover";

export function usePair() {
  return useSyncExternalStore(subscribePair, readVisiblePair, () => null);
}

// Only invalidate a memoized timeline row when its own link changes.
export function useSharedEntry(entryId: number | null) {
  return useSyncExternalStore(subscribePair, () => {
    const pair = readVisiblePair();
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
  const queue = state?.connected ? JSON.stringify([state.pair,state.reauthenticate,
    sharedReviews(state).map(item => [item.operation, canCompare(state,item)])]) : "";
  useEffect(() => {
    if (!queue) return;
    const check = () => {
      const pair = readPair();
      if (pair) void reconcileReviews(pair);
    };
    const initial = setTimeout(check, 0);
    const timer = setInterval(check, 60000);
    document.addEventListener("visibilitychange",check);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener("visibilitychange",check);
    };
  }, [queue]);
  useEffect(() => () => setPair(null), []);
  return state?.connected ? <SharedReviewDialog key={state.pair} state={state} /> : null;
}

function EntryCopy({label, entry}: {label: string; entry: TimelineCopy}) {
  return <div className="min-w-0 rounded-md bg-muted p-2">
    <p className="text-xs font-medium text-muted-foreground">{label}</p>
    <p className="whitespace-pre-wrap break-words">{entry.description || "Untitled activity"}</p>
    <p>{new Date(entry.start).toLocaleString()} to {entry.stop ? new Date(entry.stop).toLocaleString() : "running"}</p>
  </div>;
}

function SharedReviewDialog({state}: {state:Pair}) {
  const [open,setOpen] = useState(false);
  const [key,setKey] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const guest = browserTrackingBackend() === "toggl";
  const [showAll,setShowAll] = useState(false);
  const reviews = sharedReviews(state).filter(item =>
    showAll || state.reauthenticate || (canCompare(state,item) && comparisonFor(item)));
  useEffect(() => {
    if (!reviews.length && !state.reauthenticate) setOpen(false);
  },[reviews.length,state.reauthenticate]);
  useEffect(() => {
    const show = (event: Event) => {
      setShowAll(event instanceof CustomEvent && event.detail === "all");
      setOpen(true);
    };
    window.addEventListener("deeplog-shared-session",show);
    return () => window.removeEventListener("deeplog-shared-session",show);
  },[]);
  const run = async (work:()=>Promise<void>) => {
    setBusy(true); setError("");
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not confirm this action."); }
    finally { setBusy(false); }
  };
  return <Dialog open={open} onOpenChange={value => { setOpen(value); setKey(""); setError(""); }}>
    <DialogContent className="max-h-[85dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{state.reauthenticate ? "Reauthenticate shared tracking" : "Review shared entries"}</DialogTitle>
        <DialogDescription>{state.reauthenticate
          ? guest ? "Your Toggl session expired. Use a new session key for the same account. Existing links will stay intact."
            : "Your partner’s Toggl session expired. They need to reauthenticate on their device. Your own session is unchanged."
          : "Matching changes clear automatically. Keeping both leaves each timeline as it is."}</DialogDescription>
      </DialogHeader>
      {guest && state.reauthenticate && <form className="space-y-3" onSubmit={event=>{
        event.preventDefault();
        void run(async()=>{
          await pairRequest("rotate",{pair:state.pair,replacement:key.trim()});
          setKey(""); await refreshPair(); setOpen(false);
          window.dispatchEvent(new Event("deeplog-shared-refreshed"));
        });
      }}>
        <Input type="password" aria-label="New Toggl session key" autoComplete="off" placeholder="New Toggl session key"
          value={key} onChange={event=>setKey(event.target.value)} />
        <Button disabled={busy || !key.trim()}>Reauthenticate</Button>
      </form>}
      {reviews.map(item => {
        const comparable = canCompare(state,item);
        const result = comparable && !state.reauthenticate ? comparisonFor(item) : null;
        const fields = result ? differences(item,result) : [];
        return <div className="space-y-2 rounded-md border p-3 text-sm" key={item.operation}>
        {result ? <>
          <p className="font-medium">{fields.map(f => f === "description" ? "Description" : f === "start" ? "Start time" : "Stop time").join(", ")} {fields.length === 1 ? "differs" : "differ"}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <EntryCopy label="Yours" entry={result.mine} />
            <EntryCopy label="Partner’s" entry={result.theirs} />
          </div>
        </> : <>
          <p className="font-medium">Unconfirmed {item.kind} {item.fields.join(", ")}</p>
          <p className="text-muted-foreground">Entry {item.source} · {new Date(item.started).toLocaleString()}</p>
          <p>{!state.entries.includes(item.source)
            ? "No confirmed link. Check for an existing copy before sharing again."
            : comparable ? result === undefined ? "Checking both timelines…" : "Couldn’t verify both copies. We’ll check again automatically."
            : "This change can’t be verified automatically. Check both timelines before dismissing."}</p>
        {item.kind === "continuation" && <p>Check that your partner’s private timer started when the shared timer ended.</p>}
        {item.kind === "switch" && item.snapshot?.start && <p>Check whether the previous timer stopped and the new one started at {new Date(item.snapshot.start).toLocaleString()}.</p>}
        {item.snapshot?.absorbed?.start && <p>Second entry · {new Date(item.snapshot.absorbed.start).toLocaleString()} to {item.snapshot.absorbed.stop ? new Date(item.snapshot.absorbed.stop).toLocaleString() : "running"}</p>}
        {item.kind !== "switch" && item.snapshot?.start && <p>Before the change · {new Date(item.snapshot.start).toLocaleString()} to {item.snapshot.stop ? new Date(item.snapshot.stop).toLocaleString() : "running"}</p>}
        </>}
        <div className="flex flex-wrap gap-2">
          {result && fields.length > 0 && <Button size="sm" disabled={busy} onClick={()=>void run(async()=>{
            const latest = await compareCopies(state,item);
            if (JSON.stringify(latest) !== JSON.stringify(result)) {
              const pair = readPair();
              if (pair) await reconcileReviews(pair);
              throw Error("The entries changed. Check the latest versions before sending.");
            }
            const success = await saveForBoth(state.pair,item.source,result.mine,false,{
              fields, versions: result.versions,
            });
            if (!success) throw Error("Couldn’t confirm the update. Both timelines will be checked again.");
            await acknowledgeReview(state,item);
          })}>Send my {fields.length === 3 ? "version" : fields.map(f => f === "description" ? f : f + " time").join(", ")}</Button>}
          {!comparable && item.kind === "edit" && state.entries.includes(item.source) &&
            !state.versions?.[item.source]?.link && item.fields.length > 0 &&
            item.fields.every(field => field === "project" || field === "tags") &&
            <Button size="sm" disabled={busy || state.reauthenticate} onClick={()=>void run(async()=>{
              const success = await saveForBoth(state.pair,item.source,undefined,false,{
                fields:item.fields, matchProject:item.fields.includes("project"),matchTags:item.fields.includes("tags"),
              });
              if (success) await acknowledgeReview(state,item);
            })}>Send my {item.fields.join(", ")}</Button>}
          {comparable && !result && !state.reauthenticate && <Button size="sm" disabled={busy}
            onClick={()=>void run(async()=>{ await refreshPair(); const pair = readPair(); if (pair) await reconcileReviews(pair); })}>Check again</Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            markReviewed(state, item);
            setError("");
            if (reviews.length === 1 && !state.reauthenticate) setOpen(false);
          }}>{result ? "Keep both as is" : "Dismiss reminder"}</Button>
        </div>
      </div>; })}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </DialogContent>
  </Dialog>;
}

type SaveOptions = {
  label?: string;
  onSave: (pair: string, snap: boolean) => void;
  snap?: boolean;
} | { onUnlink: () => void };

export function SharedSaveMenu(props: SaveOptions & { disabled?: boolean }) {
  const state = usePair();
  const [open, setOpen] = useState(false);
  const linked = "onUnlink" in props;
  if (!state?.connected || (!linked && localStorage.getItem("e2ee_enabled") === "true")) return null;

  // Touch should leave the keyboard and caret in place. Keyboard navigation
  // from the trigger still uses the popover's normal focus management.
  const keepEditorFocus = (event: Event) => {
    if (document.activeElement?.matches("input, textarea")) event.preventDefault();
  };
  const options = linked
    ? [{ label: "Unlink entry", action: props.onUnlink }]
    : [
        { label: props.label ?? "Save and link", action: () => props.onSave(state.pair, false) },
        ...(props.snap ? [{ label: "Save & snap for both", action: () => props.onSave(state.pair, true) }] : []),
      ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          aria-label="More save options"
          variant="outline"
          disabled={props.disabled}
          onPointerDown={event => event.preventDefault()}
          className="size-11 shrink-0 rounded-lg"
        >
          <Ellipsis />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Save options"
        align="end"
        side="top"
        className="z-[80] w-auto min-w-48 rounded-xl p-1.5 shadow-lg"
        onOpenAutoFocus={keepEditorFocus}
        onCloseAutoFocus={keepEditorFocus}
      >
        {linked && <p className="px-2 py-1 text-xs text-muted-foreground">Shared · Saves update both</p>}
        {options.map(({ label, action }) => (
          <Button
            key={label}
            type="button"
            variant="ghost"
            className="min-h-11 w-full justify-start"
            disabled={props.disabled}
            onClick={() => { setOpen(false); action(); }}
          >
            {linked ? <Unlink /> : <Users />}
            {label}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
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
            {state.connected && sharedReviews(state).length > 0 && (
              <Button variant="outline" size="sm" onClick={() =>
                window.dispatchEvent(new CustomEvent("deeplog-shared-session", {detail:"all"}))}>
                Unconfirmed changes ({sharedReviews(state).length})
              </Button>
            )}
            <p>Sharing ends {new Date(state.expires).toLocaleString()}</p>
            {state.connected ? (
              <p className="text-muted-foreground">
                Press U or choose Share it in the ••• menu. Sharing a running timer switches both accounts. Switching from a shared timer to a private one starts a blank private timer for your partner. Project changes apply only when exactly one active project matches by name. Matching tags are added to the other entry. Press U again or choose Unlink entry to keep both copies and edit them independently. Other shared entries stay connected.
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
