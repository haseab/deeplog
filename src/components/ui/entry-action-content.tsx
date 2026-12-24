"use client";

import * as React from "react";
import { DialogContent } from "./dialog";
import { MobileDrawerContent } from "./mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";

type Props = React.ComponentPropsWithoutRef<typeof DialogContent> & {
  open: boolean;
  onDismiss: () => void;
  mobileMaxHeight?: number;
  footer?: React.ReactNode;
  compact?: boolean;
};

const mobileQuery = "(max-width: 767px)";
const isMobile = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(mobileQuery).matches;
const subscribe = (notify: () => void) => {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(mobileQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

/** Entry actions share the same mobile sheet, viewport bounds and dismissal. */
export function EntryActionContent({ open, onDismiss, mobileMaxHeight = 560, footer, compact = false, animated, className, children, style, ...props }: Props) {
  const mobile = React.useSyncExternalStore(subscribe, isMobile, () => false);
  const viewport = useMobileDrawerViewport(open && mobile);
  const scrollBody = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const body = scrollBody.current;
    const focused = body?.ownerDocument.activeElement;
    if (!open || !body || !(focused instanceof HTMLElement) || !body.contains(focused)) return;
    const bounds = body.getBoundingClientRect();
    const field = focused.getBoundingClientRect();
    if (field.bottom > bounds.bottom) body.scrollTop += field.bottom - bounds.bottom + 8;
    else if (field.top < bounds.top) body.scrollTop -= bounds.top - field.top + 8;
  }, [open, viewport]);
  if (!mobile) return <DialogContent {...props} animated={animated} className={className} style={style}>{children}{footer}</DialogContent>;
  return <MobileDrawerContent {...props} open={open} onDismiss={onDismiss}
    style={{ height: "auto", ...(viewport ? { maxHeight: Math.min(Number(viewport.height), mobileMaxHeight), bottom: viewport.bottom } : { maxHeight: `min(100dvh, ${mobileMaxHeight}px)` }), ...(compact ? { paddingBottom: Number(viewport?.bottom) > 0 ? 8 : "max(12px, env(safe-area-inset-bottom))" } : {}), ...style }}
    className={`overflow-hidden px-4 pb-[max(1rem,env(safe-area-inset-bottom))] ${compact ? "[&>[data-mobile-drawer-handle]]:h-6" : ""}`}>
    <div ref={scrollBody} data-entry-action-body className={`grid min-h-0 overflow-y-auto overscroll-contain ${compact ? "gap-2" : "gap-4"}`}>{children}</div>
    {footer && <div data-entry-action-footer className="shrink-0 pt-4">{footer}</div>}
  </MobileDrawerContent>;
}
