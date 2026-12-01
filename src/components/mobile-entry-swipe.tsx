"use client";
import * as React from "react";
import { Play, RotateCcw } from "lucide-react";
const WIDTH = 180;
type Gesture = { id: number; x: number; y: number; base: number; axis: "x" | "y" | null; width: number; full: number };
/** Short swipes reveal actions; a full right swipe plays on release. */
export function MobileEntrySwipe({ children, disabled, onStart }: { children: React.ReactNode; disabled: boolean; onStart: (minutesAgo: number) => void }) {
  const host = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const gesture = React.useRef<Gesture | null>(null);
  const suppressClick = React.useRef(false);
  const [offset, setOffset] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [fullDistance, setFullDistance] = React.useState(260);
  const armed = dragging && offset >= fullDistance;
  const close = React.useCallback(() => { setOffset(0); setOpen(false); setDragging(false); gesture.current = null; }, []);
  React.useEffect(() => { if (disabled) close(); }, [disabled, close]);
  React.useEffect(() => {
    const other = (event: Event) => { if ((event as CustomEvent).detail !== id) close(); };
    const outside = (event: PointerEvent) => { if (host.current && !host.current.contains(event.target as Node)) close(); };
    window.addEventListener("deeplog-entry-swipe", other);
    document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("deeplog-entry-swipe", other); document.removeEventListener("pointerdown", outside); };
  }, [id, close]);
  const finish = (event: React.PointerEvent, cancel = false) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null; setDragging(false);
    if (start.axis !== "x") return;
    suppressClick.current = true;
    const distance = start.base + event.clientX - start.x;
    if (!cancel && distance >= start.full) {
      close();
      onStart(0);
      return;
    }
    const next = !cancel && distance > WIDTH / 3;
    setOpen(next); setOffset(next ? WIDTH : 0);
    if (next) window.dispatchEvent(new CustomEvent("deeplog-entry-swipe", { detail: id }));
  };
  return <div ref={host} className="relative min-w-0 overflow-hidden" data-mobile-entry-swipe data-open={open} data-full-swipe-ready={armed} onKeyDown={event => { if (event.key === "Escape") close(); }}>
    {armed && <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center gap-3 bg-emerald-600/15 px-5 text-sm font-medium text-emerald-700 dark:text-emerald-400"><span className="grid size-9 place-items-center rounded-full bg-emerald-600 text-white"><Play className="size-4 fill-current" /></span>Release to start</div>}
    <div className={`absolute inset-y-0 left-0 flex w-[180px] items-stretch ${armed ? "invisible" : ""}`} aria-hidden={!open || armed} inert={!open || armed}>
      {[0, 1, 5].map(minutes => <button key={minutes} type="button" disabled={disabled} aria-label={minutes ? `Continue ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` : "Continue now"} onClick={() => { close(); onStart(minutes); }} className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <span className={`grid size-9 place-items-center rounded-full text-white ${minutes === 0 ? "bg-emerald-600" : minutes === 1 ? "bg-sky-600" : "bg-indigo-600"}`}>{minutes ? <RotateCcw className="size-4" /> : <Play className="size-4 fill-current" />}</span>
        {minutes ? `−${minutes} min` : "Start"}
      </button>)}
    </div>
    <div className="relative bg-card transition-transform duration-200 ease-out motion-reduce:transition-none" style={{ transform: `translate3d(${offset}px,0,0)`, transition: dragging ? "none" : undefined, touchAction: "pan-y" }}
      onPointerDown={event => {
        suppressClick.current = false;
        if (disabled || event.isPrimary === false || event.button !== 0 || (event.target as Element).closest("[data-entry-selection],[data-bulk-status]")) return;
        const width = host.current?.getBoundingClientRect().width || 360;
        const full = Math.max(WIDTH + 48, width * 0.72);
        setFullDistance(full);
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, base: offset, axis: null, width, full };
      }}
      onPointerMove={event => {
        const start = gesture.current;
        if (!start || start.id !== event.pointerId || start.axis === "y") return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        if (!start.axis) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
          start.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
          if (start.axis === "y") return;
          suppressClick.current = true; setDragging(true);
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Pointer remains local on older engines. */ }
        }
        setOffset(Math.min(start.width, Math.max(0, start.base + dx)));
      }}
      onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event, true); }}
      onClickCapture={event => {
        if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; return; }
        if (open) { event.preventDefault(); event.stopPropagation(); close(); }
      }}>{children}</div>
  </div>;
}
