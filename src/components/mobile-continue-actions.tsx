"use client";

import * as React from "react";
import { Play, RotateCcw, Scissors, Combine } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogTitle, DialogDescription } from "./ui/dialog";
import { MobileDrawerContent } from "./ui/mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";

/** Shared start shortcuts for the swipe menu and entry editor. */
export function MobileContinueActions({ disabled, onStart, swipe = false, onSplit, onCombine }: {
  disabled: boolean;
  onStart: (minutesAgo: number) => void;
  swipe?: boolean;
  onSplit?: () => void;
  onCombine?: () => void;
}) {
  const inputId = React.useId();
  const [open, setOpen] = React.useState(false);
  const [minutes, setMinutes] = React.useState("5");
  const viewport = useMobileDrawerViewport(open);
  const valid = Number.isFinite(Number(minutes)) && Number(minutes) > 0 && Number(minutes) <= 10080;
  const submitted = React.useRef(false);
  React.useEffect(() => { if (open) submitted.current = false; }, [open]);
  const start = (value: number) => { if (submitted.current) return; submitted.current = true; setOpen(false); onStart(value); };
  return <>
    {([0, null] as const).map(value => {
      const label = value === null ? "X min ago" : swipe ? "Start" : "Start now";
      const click = () => { submitted.current = false; if (value === null) setOpen(true); else start(value); };
      const accessible = value === null ? "Choose how many minutes ago to start" : "Continue now";
      return swipe ? <button key={value ?? "custom"} type="button" disabled={disabled} aria-label={accessible} onClick={click} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 text-xs leading-4 font-medium text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span className={`grid size-11 shrink-0 place-items-center rounded-full text-white ${value === 0 ? "bg-emerald-600" : "bg-indigo-600"}`}>{value === 0 ? <Play className="size-4 fill-current"/> : <RotateCcw className="size-4"/>}</span>{label}
      </button> : <Button key={value ?? "custom"} type="button" variant="outline" size="sm" className="flex-1" disabled={disabled} aria-label={accessible} onClick={click}><Play className="size-3 fill-current"/>{label}</Button>;
    })}
    {swipe && [{ label: "Split", icon: Scissors, action: onSplit }, { label: "Combine", icon: Combine, action: onCombine }].map(({ label, icon: Icon, action }) => <button key={label} type="button" disabled={disabled || !action} onClick={action} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 text-xs leading-4 font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"><span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-foreground"><Icon className="size-4"/></span>{label}</button>)}
    <Dialog open={open} onOpenChange={setOpen}>
      <MobileDrawerContent open={open} onDismiss={() => setOpen(false)} style={viewport ? { height: Math.min(Number(viewport.height), 280), maxHeight: viewport.maxHeight, bottom: viewport.bottom } : { height: 280 }} onOpenAutoFocus={event => { event.preventDefault(); const input = document.getElementById(inputId) as HTMLInputElement | null; input?.focus({ preventScroll: true }); }} className="overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <DialogTitle className="pr-10 text-base">Start earlier</DialogTitle>
        <DialogDescription className="text-sm">Start this activity this many minutes before now, splitting the existing time backwards.</DialogDescription>
        <form className="mt-3 flex flex-col gap-3" onSubmit={event => { event.preventDefault(); if (valid && !disabled) start(Number(minutes)); }}>
          <label className="space-y-1 text-sm"><span>Minutes ago</span><input id={inputId} aria-label="Minutes ago" type="number" inputMode="numeric" min="0.01" max="10080" step="any" required value={minutes} onFocus={event => event.currentTarget.select()} onChange={event => setMinutes(event.target.value)} className="h-11 w-full rounded-xl border bg-background px-3 text-base"/></label>
          <Button type="submit" disabled={!valid || disabled} className="h-11">Start {valid ? `${Number(minutes)} min ago` : "earlier"}</Button>
        </form>
      </MobileDrawerContent>
    </Dialog>
  </>;
}
