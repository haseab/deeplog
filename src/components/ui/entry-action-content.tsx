"use client";

import * as React from "react";
import { DialogContent } from "./dialog";
import { MobileDrawerContent } from "./mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";

type Props = React.ComponentPropsWithoutRef<typeof DialogContent> & {
  open: boolean;
  onDismiss: () => void;
  mobileHeight?: number;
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
export function EntryActionContent({ open, onDismiss, mobileHeight = 560, className, children, style, ...props }: Props) {
  const mobile = React.useSyncExternalStore(subscribe, isMobile, () => false);
  const viewport = useMobileDrawerViewport(open && mobile);
  if (!mobile) return <DialogContent {...props} className={className} style={style}>{children}</DialogContent>;
  return <MobileDrawerContent {...props} open={open} onDismiss={onDismiss}
    style={{ ...(viewport ? { height: Math.min(Number(viewport.height), mobileHeight), maxHeight: viewport.maxHeight, bottom: viewport.bottom } : { height: mobileHeight }), ...style }}
    className="overflow-hidden px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
    <div className="grid min-h-0 gap-4 overflow-y-auto overscroll-contain">{children}</div>
  </MobileDrawerContent>;
}
