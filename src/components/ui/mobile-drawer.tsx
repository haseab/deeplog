"use client";
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { DialogPortal, DialogOverlay } from "./dialog";
import { cn } from "@/lib/utils";

type Props = React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  open: boolean;
  onDismiss: () => void;
};
type Gesture = { id: number; y: number; at: number; base: number; height: number };

/** Modal semantics from Radix; sheet positioning, motion and gestures stay local. */
export function MobileDrawerContent({ open, onDismiss, className, style, children, ...props }: Props) {
  const content = React.useRef<HTMLDivElement>(null);
  const gesture = React.useRef<Gesture | null>(null);
  const ignoreClick = React.useRef(false);
  const [offset, setOffset] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const [interacted, setInteracted] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!open) return;
    gesture.current = null;
    ignoreClick.current = false;
    setOffset(0); setDragging(false); setInteracted(false);
  }, [open]);
  const begin = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.isPrimary === false || event.button !== 0) return;
    event.preventDefault();
    const matrix = content.current ? getComputedStyle(content.current).transform : "none";
    const values = matrix.match(/^matrix(?:3d)?\((.+)\)$/)?.[1].split(",").map(Number);
    const base = Math.max(0, values?.[values.length === 16 ? 13 : 5] ?? 0);
    gesture.current = {id:event.pointerId,y:event.clientY,at:event.timeStamp,base,height:content.current?.getBoundingClientRect().height || 560};
    ignoreClick.current = false;
    setOffset(base); setInteracted(true); setDragging(true);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Older engines still deliver local handle events. */ }
  };
  const move = (event: React.PointerEvent<HTMLButtonElement>) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    const distance = event.clientY - start.y;
    if (Math.abs(distance) > 3) ignoreClick.current = true;
    setOffset(Math.max(0, start.base + distance));
  };
  const finish = (event: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    setDragging(false);
    const distance = Math.max(0, event.clientY - start.y);
    const next = Math.max(0, start.base + event.clientY - start.y);
    const velocity = distance / Math.max(1, event.timeStamp - start.at);
    const dismiss = !cancelled && (next >= Math.min(120, Math.max(64, start.height * 0.25)) || (distance >= 24 && velocity >= 0.6));
    ignoreClick.current = cancelled || ignoreClick.current || distance > 3;
    if (dismiss) { setOffset(next); onDismiss(); }
    else setOffset(0);
  };
  const sheetStyle = {
    ...style,
    "--sheet-bottom": typeof style?.bottom === "number" ? `${style.bottom}px` : style?.bottom ?? "0px",
    "--sheet-drag": `${offset}px`,
    transform: `translate3d(0, ${offset}px, 0)`,
    transition: dragging ? "none" : undefined,
  } as React.CSSProperties;
  return <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content {...props} ref={content} style={sheetStyle} data-interacted={interacted || undefined} data-dragging={dragging || undefined} className={cn("mobile-bottom-sheet fixed inset-x-0 bottom-0 z-50 flex w-full flex-col rounded-t-2xl border border-b-0 bg-background shadow-lg outline-none", className)}>
      <button type="button" aria-label="Drag down to close" data-mobile-drawer-handle className="flex h-8 w-full shrink-0 touch-none select-none items-center justify-center" onPointerDown={begin} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)} onKeyDown={event => {if (event.key === "Enter" || event.key === " ") ignoreClick.current = false;}} onClick={event => {if (ignoreClick.current) {ignoreClick.current=false;event.preventDefault();return;} onDismiss();}}>
        <span aria-hidden className="h-1 w-10 rounded-full bg-muted-foreground/40" />
      </button>
      {children}
      <DialogPrimitive.Close aria-label="Close" className="absolute right-3 top-9 grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><X className="h-4 w-4" /></DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPortal>;
}
