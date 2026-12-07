"use client";
import * as React from "react";
import { Play } from "lucide-react";
import { MobileContinueActions } from "./mobile-continue-actions";
const WIDTH = 256;
type Gesture = { id: number; x: number; y: number; base: number; axis: "x" | "y" | null; width: number; full: number };
type TrackpadGesture = { dx: number; dy: number; base: number; axis: "x" | "y" | null; width: number; full: number };
/** Short swipes reveal actions; a full right swipe plays on release. */
export function MobileEntrySwipe({ children, disabled, onStart, onSplit, onCombine, surfaceClassName = "bg-card", actions, fullSwipeLabel="Release to start" }: { children: React.ReactNode; disabled: boolean; onStart: (minutesAgo: number) => void; onSplit?: () => void; onCombine?: () => void; surfaceClassName?: string; actions?:React.ReactNode;fullSwipeLabel?:string }) {
  const host = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const gesture = React.useRef<Gesture | null>(null);
  const trackpad = React.useRef<TrackpadGesture | null>(null);
  const wheelTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wheelCooldown = React.useRef(0);
  const stopTracking = React.useRef<(() => void) | undefined>(undefined);
  const suppressClick = React.useRef(false);
  const clickOrigin = React.useRef<Node | null>(null);
  const [offset, setOffset] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [fullDistance, setFullDistance] = React.useState(260);
  const armed = dragging && offset >= fullDistance;
  const live = React.useRef({disabled,onStart,offset});live.current={disabled,onStart,offset};
  const close = React.useCallback(() => { clearTimeout(wheelTimer.current);trackpad.current=null;stopTracking.current?.(); stopTracking.current = undefined; setOffset(0); setOpen(false); setDragging(false); gesture.current = null; }, []);
  React.useEffect(() => { if (disabled) close(); }, [disabled, close]);
  React.useEffect(() => () => { clearTimeout(wheelTimer.current);trackpad.current=null;stopTracking.current?.(); gesture.current = null; }, []);
  React.useEffect(() => {
    const node=host.current;if(!node)return;
    const wheel=(event:WheelEvent)=>{
      if(live.current.disabled||gesture.current||event.ctrlKey||event.metaKey||event.altKey||
        (event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable="true"],[data-entry-selection],[data-bulk-status]')))return;
      const width=node.getBoundingClientRect().width||360;
      const unit=event.deltaMode===1?16:event.deltaMode===2?width:1;
      // Natural horizontal scrolling moves the card right for negative deltaX.
      const dx=-event.deltaX*unit,dy=event.deltaY*unit;
      if(Date.now()<wheelCooldown.current){
        if(Math.abs(dx)>Math.abs(dy)*1.2&&event.cancelable)event.preventDefault();
        return;
      }
      const current=trackpad.current??={dx:0,dy:0,base:live.current.offset,axis:null,width,full:Math.max(WIDTH+24,width*0.72)};
      current.dx+=dx;current.dy+=dy;
      clearTimeout(wheelTimer.current);
      if(!current.axis&&Math.max(Math.abs(current.dx),Math.abs(current.dy))>=8)
        current.axis=Math.abs(current.dx)>Math.abs(current.dy)*1.2?"x":"y";
      if(current.axis==="x"){
        if(event.cancelable)event.preventDefault();
        setFullDistance(current.full);setDragging(true);
        setOffset(Math.min(current.width,Math.max(0,current.base+current.dx)));
        window.dispatchEvent(new CustomEvent("deeplog-entry-swipe",{detail:id}));
      }
      // Wheel events have no pointer-up. A quiet interval ends one gesture,
      // including its momentum; cancellation never starts a timer.
      wheelTimer.current=setTimeout(()=>{
        if(trackpad.current!==current)return;
        trackpad.current=null;
        if(current.axis!=="x")return;
        setDragging(false);
        const distance=current.base+current.dx;
        if(distance>=current.full){
          wheelCooldown.current=Date.now()+400;close();live.current.onStart(0);return;
        }
        const next=current.base>0?current.dx>-12:distance>WIDTH/3;
        setOpen(next);setOffset(next?WIDTH:0);
      },180);
    };
    // A native non-passive listener lets horizontal gestures stay on the row
    // without cancelling ordinary vertical scrolling or browser pinch zoom.
    node.addEventListener("wheel",wheel,{passive:false});
    const blur=()=>close();window.addEventListener("blur",blur);
    return()=>{node.removeEventListener("wheel",wheel);window.removeEventListener("blur",blur);clearTimeout(wheelTimer.current);trackpad.current=null;};
  },[id,close]);
  React.useEffect(() => {
    const other = (event: Event) => { if ((event as CustomEvent).detail !== id) close(); };
    const outside = (event: PointerEvent) => { if (host.current && !host.current.contains(event.target as Node)) close(); };
    window.addEventListener("deeplog-entry-swipe", other);
    document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("deeplog-entry-swipe", other); document.removeEventListener("pointerdown", outside); };
  }, [id, close]);
  const finish = (event: PointerEvent, cancel = false) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    stopTracking.current?.(); stopTracking.current = undefined;
    gesture.current = null; setDragging(false);
    if (start.axis !== "x") return;
    suppressClick.current = true;
    const distance = start.base + event.clientX - start.x;
    if (!cancel && distance >= start.full) {
      close();
      onStart(0);
      return;
    }
    const next = !cancel && (start.base > 0 ? event.clientX - start.x > -12 : distance > WIDTH / 3);
    setOpen(next); setOffset(next ? WIDTH : 0);
    if (next) window.dispatchEvent(new CustomEvent("deeplog-entry-swipe", { detail: id }));
  };
  const move = (event: PointerEvent) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId || start.axis === "y") return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!start.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      start.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
      if (start.axis === "y") return;
      suppressClick.current = true; setDragging(true);
    }
    if (event.cancelable) event.preventDefault();
    setOffset(Math.min(start.width, Math.max(0, start.base + dx)));
  };
  const track = () => {
    stopTracking.current?.();
    const up = (event: PointerEvent) => finish(event);
    const cancel = (event: PointerEvent) => finish(event, true);
    const blur = () => close();
    // Track only the active gesture. Capture transfers and a translated row must
    // not cut off movement/release, and native vertical scrolling remains free.
    document.addEventListener("pointermove", move, { capture: true, passive: false });
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", blur);
    stopTracking.current = () => {
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", blur);
    };
  };
  // Nested horizontal actions own this gesture; parent drawers must not drag too.
  return <div ref={host} className="relative min-w-0 overflow-hidden touch-pan-y" data-vaul-no-drag="" data-mobile-entry-swipe data-open={open} data-full-swipe-ready={armed}
    onClickCapture={event => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      const target = event.target as Node;
      const origin = clickOrigin.current;
      if (origin && (origin.contains(target) || target.contains(origin))) { event.preventDefault(); event.stopPropagation(); }
    }}
      onPointerDown={event => {
        clearTimeout(wheelTimer.current);trackpad.current=null;
        suppressClick.current = false;
        if (!host.current?.contains(event.target as Node) || disabled || event.isPrimary === false || event.button !== 0 || (event.target as Element).closest("[data-entry-selection],[data-bulk-status]")) return;
        clickOrigin.current = event.target as Node;
        const width = host.current?.getBoundingClientRect().width || 360;
        const full = Math.max(WIDTH + 24, width * 0.72);
        setFullDistance(full);
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, base: offset, axis: null, width, full };
        track();
      }}
    onKeyDown={event => { if (event.key === "Escape") close(); }}>
    {armed && <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center gap-3 bg-emerald-600/15 px-5 text-sm font-medium text-emerald-700 dark:text-emerald-400"><span className="grid size-9 place-items-center rounded-full bg-emerald-600 text-white"><Play className="size-4 fill-current" /></span>{fullSwipeLabel}</div>}
    <div className={`absolute inset-y-0 left-0 flex w-[256px] items-stretch ${armed ? "invisible" : ""}`} aria-hidden={!open || armed} inert={!open || armed} onClick={actions?close:undefined}>
      {actions??<MobileContinueActions swipe disabled={disabled} onSplit={() => { close(); onSplit?.(); }} onCombine={() => { close(); onCombine?.(); }} onStart={minutes => { close(); onStart(minutes); }}/>}
    </div>
    <div className={`relative transition-transform duration-200 ease-out motion-reduce:transition-none ${surfaceClassName}`} style={{ transform: `translate3d(${offset}px,0,0)`, transition: dragging ? "none" : undefined, touchAction: "pan-y" }}

      onClickCapture={event => {
        if (open) { event.preventDefault(); event.stopPropagation(); close(); }
      }}>{children}</div>
  </div>;
}
