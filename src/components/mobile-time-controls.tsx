"use client";

import { preserveInputFocus } from "./preserve-input-focus";

import * as React from "react";
import { ArrowLeft, ArrowRight, CalendarDays } from "lucide-react";
import { Button } from "./ui/button";
import { useTimeFieldScroll } from "@/hooks/use-time-field-scroll";

/** Wall-clock edits stay local; the owning editor resolves timezone/DST on Save. */
export function shiftWallTime(value: string, seconds: number) {
  const instant = Date.parse(`${value}Z`);
  return Number.isFinite(instant) ? new Date(instant + seconds * 1000).toISOString().slice(0, 19) : value;
}
function Digit({ label, value, max, ticking = false, compact = false, original, onStep }: { label: string; value: number; max: number; ticking?: boolean; compact?: boolean; original?: number; onStep: (steps: number) => void }) {
  const changed = original !== undefined && value !== original;
  const drag = React.useRef<{ id: number; y: number; steps: number } | null>(null);
  const suppress = React.useRef(false);
  const display = React.useRef<HTMLSpanElement>(null);
  const previous = React.useRef(value);
  const direction = React.useRef(1);
  const [editing, setEditing] = React.useState(false);
  const step = (amount: number) => { direction.current = Math.sign(amount) || 1; onStep(amount); };
  React.useLayoutEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    if (editing || !display.current?.animate || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    const animation = display.current.animate([
      { transform: `translateY(${(ticking ? 1 : direction.current) * 14}px)`, opacity: 0.3, ...(ticking ? { color: "#10b981" } : {}) },
      { transform: "translateY(0)", opacity: 1, ...(ticking ? { color: "#10b981", offset: 0.7 } : {}) },
      { transform: "translateY(0)", opacity: 1 },
    ], { duration: ticking ? 350 : 140, easing: "cubic-bezier(.2,.8,.2,1)" });
    return () => animation.cancel();
  }, [value, editing, ticking]);
  return <div data-time-changed={changed ? "true" : undefined} className={`relative min-w-0 overflow-hidden rounded-lg ${changed ? "bg-primary/10 ring-1 ring-inset ring-primary/20" : ""}`}>
    <input aria-label={label} aria-description={changed ? `Changed from ${String(original).padStart(2,"0")}` : undefined} type="number" inputMode="numeric" min={0} max={max} value={String(value).padStart(2,"0")}
      onChange={event => { const n = Number(event.target.value); if (Number.isInteger(n) && n >= 0 && n <= max) step(n - value); }}
      onFocus={event => { setEditing(true); event.currentTarget.select(); }} onBlur={() => setEditing(false)}
      onKeyDown={event => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); step(event.key === "ArrowUp" ? 1 : -1); } }}
      onPointerDown={event => { if (event.button !== 0 || event.isPrimary === false) return; event.preventDefault(); suppress.current = false; drag.current = { id:event.pointerId,y:event.clientY,steps:0 }; try {event.currentTarget.setPointerCapture(event.pointerId);} catch {} }}
      onPointerMove={event => { const d=drag.current;if(!d||d.id!==event.pointerId)return;const steps=Math.trunc((d.y-event.clientY)/12);if(steps!==d.steps){event.preventDefault();event.currentTarget.blur();setEditing(false);suppress.current=true;step(steps-d.steps);d.steps=steps;} }}
      onPointerUp={event => { if(drag.current?.id===event.pointerId)drag.current=null; }}
      onPointerCancel={() => {drag.current=null;suppress.current=true;}} onLostPointerCapture={() => {drag.current=null;}}
      onClick={event => { if(suppress.current){event.preventDefault();suppress.current=false;}else{event.currentTarget.focus({preventScroll:true});event.currentTarget.select();} }}
      className={`h-14 min-w-0 w-full touch-none select-none appearance-none bg-transparent px-0 pb-3 text-center tabular-nums outline-none hover:bg-muted/30 focus:bg-muted/30 focus:ring-2 focus:ring-inset focus:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${compact ? "text-xl" : "text-2xl"} ${editing ? "text-foreground" : "text-transparent caret-transparent"}`} />
    {!editing && <span ref={display} data-time-digit-display aria-hidden="true" className={`pointer-events-none absolute inset-0 grid place-items-center pb-3 tabular-nums ${compact ? "text-xl" : "text-2xl"}`}>{String(value).padStart(2,"0")}</span>}
    <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-1 text-center text-[9px] uppercase tracking-widest text-muted-foreground">{label.endsWith("hours") ? "hh" : label.endsWith("minutes") ? "mm" : "ss"}</span>
  </div>;
}
function Digits({ label, seconds, onStep, duration = false, ticking = false, original }: {original?:number;label:string;seconds:number;onStep:(seconds:number)=>void;duration?:boolean;ticking?:boolean}) {
  return <div className="grid grid-cols-[minmax(0,1fr)_10px_minmax(0,1fr)_10px_minmax(0,1fr)] items-center" role="group" aria-label={`${label} controls`}>
    {[{unit:"hours",value:Math.floor(seconds/3600),scale:3600,max:duration?999:23},{unit:"minutes",value:Math.floor(seconds/60)%60,scale:60,max:59},{unit:"seconds",value:seconds%60,scale:1,max:59}].map((slot,index)=><React.Fragment key={slot.unit}>{index > 0 && <span aria-hidden="true" className="pb-3 text-center text-xl text-muted-foreground/70">:</span>}<Digit label={`${label} ${slot.unit}`} value={slot.value} max={slot.max} ticking={ticking} compact={duration} original={original === undefined ? undefined : slot.unit === "hours" ? Math.floor(original/3600) : slot.unit === "minutes" ? Math.floor(original/60)%60 : original%60} onStep={step=>onStep(step*slot.scale)}/></React.Fragment>)}
  </div>;
}
const secondsOf = (value:string) => { const [h=0,m=0,s=0]=(value.split("T")[1]||"").split(":").map(Number);return h*3600+m*60+s; };
export function MobileTimeControls({ start, end, running, duration, onStart, onEnd, onDuration, onShift, onRange, startExtra, endExtra, beforeStart, original, changed, onReset }: {
  original:{start:string;end:string;duration:number};changed:boolean;onReset:()=>void;
  startExtra?:React.ReactNode;endExtra?:React.ReactNode;beforeStart?:React.ReactNode;
  start:string;end:string;running:boolean;duration:number;onStart:(value:string)=>void;onEnd:(value:string)=>void;onDuration:(seconds:number)=>void;onShift:(seconds:number)=>void;onRange:(start:string,end:string)=>void;
}) {
  const [editDates, setEditDates] = React.useState(false);
  const separateDates = editDates || start.split("T")[0] !== end.split("T")[0];
  const controls = React.useRef<HTMLElement>(null);
  const keepFocus = preserveInputFocus(controls);
  useTimeFieldScroll(controls);
  const live = React.useRef({ start, end, duration });
  React.useLayoutEffect(() => { live.current = { start, end, duration }; }, [start, end, duration]);
  const stepTime = (label: string, seconds: number) => {
    const key = label === "Start" ? "start" : "end";
    const next = shiftWallTime(live.current[key], seconds);
    live.current[key] = next;
    if (key === "start") onStart(next); else onEnd(next);
  };
  const stepDuration = (seconds: number) => {
    const next = Math.max(0, live.current.duration + seconds);
    live.current.duration = next;
    onDuration(next);
  };
  return <section ref={controls} className="flex min-h-full flex-1 flex-col justify-evenly gap-6 py-6" aria-label="Time controls" data-vaul-no-drag="" data-time-design="timeline">
    {beforeStart}
    <div className="min-w-0 space-y-5">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <div className="flex items-center gap-1"><p className="text-xs font-medium text-muted-foreground">Time</p><button type="button" aria-label="Reset times" disabled={!changed} {...keepFocus} onClick={onReset} className="h-11 min-w-11 rounded-lg px-2 text-xs font-medium text-primary hover:bg-primary/10 disabled:cursor-default disabled:text-muted-foreground disabled:opacity-40">Reset</button></div>
        <div className="flex min-w-0 items-center gap-2">
          {!separateDates && <input aria-label="Entry date" type="date" data-time-changed={start.split("T")[0] !== original.start.split("T")[0] ? "true" : undefined} value={start.split("T")[0]} onChange={event => {
            if (event.target.value) onRange(`${event.target.value}T${start.split("T")[1]}`, running ? "" : `${event.target.value}T${end.split("T")[1]}`);
          }} className={`h-9 min-w-0 max-w-28 rounded-lg px-1 text-right text-xs text-muted-foreground ${start.split("T")[0] !== original.start.split("T")[0] ? "bg-primary/10 ring-1 ring-inset ring-primary/20" : "bg-transparent"}`}/>}
          <button type="button" aria-label="Edit dates" aria-expanded={separateDates} {...keepFocus} onClick={()=>setEditDates(value=>!value)} title="Edit start and end dates" className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted/30"><CalendarDays aria-hidden="true" className="size-3.5"/></button>
        </div>
      </div>
      <div className="ml-1 space-y-6 border-l border-primary/30 pl-5" data-time-timeline>
        {[{label:"Start",value:start,set:onStart,extra:startExtra},{label:"End",value:end,set:onEnd,extra:endExtra}].map(({label,value,set,extra})=><div key={label} className="relative min-w-0 space-y-2" data-time-row={label.toLowerCase()}>
          <span aria-hidden="true" className={`absolute -left-[25px] top-1 size-2 rounded-full ring-[3px] ring-background ${label === "End" && running ? "bg-emerald-500" : "bg-primary/80"}`}/>
          <div data-time-row-heading className="flex min-h-5 items-center justify-between gap-2">
            <p className="text-sm font-medium">{label}</p>
            {label === "End" && running && <span className="flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400"><span aria-hidden="true" className="size-1 rounded-full bg-current"/>Running</span>}
            {separateDates && <input aria-label={`${label} date`} type="date" data-time-changed={value.split("T")[0] !== original[label === "Start" ? "start" : "end"].split("T")[0] ? "true" : undefined} value={value.split("T")[0]} onChange={event=>{if(event.target.value)set(`${event.target.value}T${value.split("T")[1]||"00:00:00"}`);}} className={`ml-auto h-9 min-w-0 w-36 max-w-[55%] rounded-lg border border-border/60 px-2 text-center text-xs ${value.split("T")[0] !== original[label === "Start" ? "start" : "end"].split("T")[0] ? "bg-primary/10 ring-1 ring-inset ring-primary/20" : "bg-transparent"}`}/>}
          </div>
          <Digits label={label} original={secondsOf(original[label === "Start" ? "start" : "end"])} ticking={running && label === "End"} seconds={secondsOf(value)} onStep={seconds=>stepTime(label,seconds)}/>
          {extra}
        </div>)}
      </div>
    </div>
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-primary/20 bg-primary/5 p-3" data-time-row="duration">
        <div data-time-row-heading className="flex items-center justify-between gap-2"><p className="text-sm font-medium">Duration</p><span className="text-[11px] text-muted-foreground">Shift by 1 min</span></div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="icon" className="size-11 shrink-0 rounded-full border-border/70 bg-background/40" aria-label="Move time block earlier by one minute" {...keepFocus} onClick={()=>onShift(-60)}><ArrowLeft className="size-4"/></Button>
          <div className="min-w-0 flex-1"><Digits label="Duration" original={original.duration} seconds={Math.max(0,Math.floor(duration))} duration ticking={running} onStep={stepDuration}/></div>
          <Button type="button" variant="outline" size="icon" className="size-11 shrink-0 rounded-full border-border/70 bg-background/40" aria-label="Move time block later by one minute" {...keepFocus} onClick={()=>onShift(60)}><ArrowRight className="size-4"/></Button>
        </div>
      </div>
      <p className="text-center text-[11px] leading-5 text-muted-foreground">Swipe a number to adjust · Tap to type</p>
    </div>
  </section>;
}
