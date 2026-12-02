"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "./ui/button";
import { useTimeFieldScroll } from "@/hooks/use-time-field-scroll";

/** Wall-clock edits stay local; the owning editor resolves timezone/DST on Save. */
export function shiftWallTime(value: string, seconds: number) {
  const instant = Date.parse(`${value}Z`);
  return Number.isFinite(instant) ? new Date(instant + seconds * 1000).toISOString().slice(0, 19) : value;
}
function Digit({ label, value, max, ticking = false, onStep }: { label: string; value: number; max: number; ticking?: boolean; onStep: (steps: number) => void }) {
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
  return <div className="relative min-w-0 overflow-hidden rounded-xl border bg-muted/30">
    <input aria-label={label} type="number" inputMode="numeric" min={0} max={max} value={String(value).padStart(2,"0")}
      onChange={event => { const n = Number(event.target.value); if (Number.isInteger(n) && n >= 0 && n <= max) step(n - value); }}
      onFocus={event => { setEditing(true); event.currentTarget.select(); }} onBlur={() => setEditing(false)}
      onKeyDown={event => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); step(event.key === "ArrowUp" ? 1 : -1); } }}
      onPointerDown={event => { if (event.button !== 0 || event.isPrimary === false) return; event.preventDefault(); suppress.current = false; drag.current = { id:event.pointerId,y:event.clientY,steps:0 }; try {event.currentTarget.setPointerCapture(event.pointerId);} catch {} }}
      onPointerMove={event => { const d=drag.current;if(!d||d.id!==event.pointerId)return;const steps=Math.trunc((d.y-event.clientY)/12);if(steps!==d.steps){event.preventDefault();event.currentTarget.blur();setEditing(false);suppress.current=true;step(steps-d.steps);d.steps=steps;} }}
      onPointerUp={event => { if(drag.current?.id===event.pointerId)drag.current=null; }}
      onPointerCancel={() => {drag.current=null;suppress.current=true;}} onLostPointerCapture={() => {drag.current=null;}}
      onClick={event => { if(suppress.current){event.preventDefault();suppress.current=false;}else{event.currentTarget.focus({preventScroll:true});event.currentTarget.select();} }}
      className={`h-14 min-w-0 w-full touch-none select-none appearance-none bg-transparent px-0 pb-3 text-center text-xl tabular-nums outline-none focus:ring-2 focus:ring-inset focus:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${editing ? "text-foreground" : "text-transparent caret-transparent"}`} />
    {!editing && <span ref={display} data-time-digit-display aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center pb-3 text-xl tabular-nums">{String(value).padStart(2,"0")}</span>}
    <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-1 text-center text-[10px] uppercase tracking-wide text-muted-foreground">{label.split(" ").at(-1)}</span>
  </div>;
}
function Digits({ label, seconds, onStep, duration = false, ticking = false }: {label:string;seconds:number;onStep:(seconds:number)=>void;duration?:boolean;ticking?:boolean}) {
  return <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={`${label} controls`}>
    {[{unit:"hours",value:Math.floor(seconds/3600),scale:3600,max:duration?999:23},{unit:"minutes",value:Math.floor(seconds/60)%60,scale:60,max:59},{unit:"seconds",value:seconds%60,scale:1,max:59}].map(slot=><Digit key={slot.unit} label={`${label} ${slot.unit}`} value={slot.value} max={slot.max} ticking={ticking} onStep={step=>onStep(step*slot.scale)}/>)}
  </div>;
}
const secondsOf = (value:string) => { const [h=0,m=0,s=0]=(value.split("T")[1]||"").split(":").map(Number);return h*3600+m*60+s; };
export function MobileTimeControls({ start, end, running, duration, onStart, onEnd, onDuration, onShift, startExtra, endExtra, beforeStart }: {
  startExtra?:React.ReactNode;endExtra?:React.ReactNode;beforeStart?:React.ReactNode;
  start:string;end:string;running:boolean;duration:number;onStart:(value:string)=>void;onEnd:(value:string)=>void;onDuration:(seconds:number)=>void;onShift:(seconds:number)=>void;
}) {
  const controls = React.useRef<HTMLElement>(null);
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
  return <section ref={controls} className="flex min-h-full flex-1 flex-col justify-evenly gap-6 py-6" aria-label="Time controls" data-vaul-no-drag="">
    {[{label:"Start",value:start,set:onStart,extra:startExtra},{label:"End",value:end,set:onEnd,extra:endExtra}].map(({label,value,set,extra})=><div key={label} className="min-w-0 space-y-2" data-time-row={label.toLowerCase()}>
      {label === "Start" && beforeStart && <div className="pb-3">{beforeStart}</div>}
      <div data-time-row-heading className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{label}</p>
        {label === "End" && running && <span className="ml-auto text-xs text-emerald-600 dark:text-emerald-400">Running</span>}
        <input aria-label={`${label} date`} type="date" value={value.split("T")[0]} onChange={event=>{if(event.target.value)set(`${event.target.value}T${value.split("T")[1]||"00:00:00"}`);}} className="h-9 min-w-0 w-36 max-w-[50%] rounded-xl border bg-muted/30 px-2 text-center text-sm"/>
      </div>
      <Digits label={label} ticking={running && label === "End"} seconds={secondsOf(value)} onStep={seconds=>stepTime(label,seconds)}/>
      {extra}
    </div>)}
    <div className="space-y-2" data-time-row="duration"><p data-time-row-heading className="text-sm font-medium">Duration</p><div className="flex items-center gap-2">
      <Button type="button" variant="outline" size="icon" className="size-11 rounded-full" aria-label="Move time block earlier by one minute" onClick={()=>onShift(-60)}><ArrowLeft className="size-4"/></Button>
      <div className="min-w-0 flex-1"><Digits label="Duration" seconds={Math.max(0,Math.floor(duration))} duration ticking={running} onStep={stepDuration}/></div>
      <Button type="button" variant="outline" size="icon" className="size-11 rounded-full" aria-label="Move time block later by one minute" onClick={()=>onShift(60)}><ArrowRight className="size-4"/></Button>
    </div><p className="text-xs leading-5 text-muted-foreground">Swipe digits to adjust. Arrows shift both times by one minute.</p></div>
  </section>;
}
