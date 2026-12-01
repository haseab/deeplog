"use client";
import * as React from "react";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";

/** Convert the top-level visible viewport into iframe-local fixed coordinates. */
export function mobileDrawerBounds(frameTop: number, frameHeight: number, viewportTop: number, viewportHeight: number) {
  const top = Math.max(0, viewportTop - frameTop);
  const end = Math.max(0, Math.min(frameHeight, viewportTop + viewportHeight - frameTop));
  const height = Math.max(0, end - top);
  return { height, maxHeight: height, bottom: Math.max(0, frameHeight - end) };
}

export function useMobileDrawerViewport(open: boolean, fullscreen = false) {
  const [bounds, setBounds] = React.useState<React.CSSProperties>();
  React.useLayoutEffect(() => {
    if (open && fullscreen) return deepLogFrontendHost().enterMobileEditor?.();
  }, [open, fullscreen]);
  React.useLayoutEffect(() => {
    if (!open) return;
    let frame: Element | null = null;
    let owner = window;
    try {
      // BB embeds the app on the same origin. Cross-origin hosts use local metrics.
      frame = window.frameElement;
      if (frame?.ownerDocument.defaultView) owner = frame.ownerDocument.defaultView;
    } catch { frame = null; }
    const view = owner.visualViewport;
    const update = () => {
      const top = frame?.getBoundingClientRect().top ?? 0;
      const next = mobileDrawerBounds(top, window.innerHeight, view?.offsetTop ?? 0, view?.height ?? owner.innerHeight);
      const keyboard = next.bottom > 0 || (view?.height ?? owner.innerHeight) < owner.innerHeight - 80;
      setBounds({ ...next, "--mobile-editor-footer-padding": keyboard ? "8px" : "max(8px, env(safe-area-inset-bottom))" } as React.CSSProperties);
    };
    update();
    view?.addEventListener("resize", update);
    view?.addEventListener("scroll", update);
    owner.addEventListener("resize", update);
    owner.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      view?.removeEventListener("resize", update);
      view?.removeEventListener("scroll", update);
      owner.removeEventListener("resize", update);
      owner.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open]);
  return bounds;
}
