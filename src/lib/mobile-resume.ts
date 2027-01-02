import { deepLogFrontendHost } from "./frontend-runtime";

export const mobileQuery = "(max-width: 767px)";
export function isMobileTrackingLayout() {
  return typeof window !== "undefined" && window.matchMedia?.(mobileQuery)?.matches === true;
}

export function trackerVisible() {
  return document.visibilityState !== "hidden" && deepLogFrontendHost().isTrackingVisible?.() !== false;
}

// A single return can fire pageshow, visibilitychange and focus together.
// Retry locally blocked reads without issuing requests while editing or hidden.
export function onMobileResume(refresh: () => void | "defer") {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const active = () => isMobileTrackingLayout() && trackerVisible() && navigator.onLine;
  const run = () => {
    if (active() && refresh() === "defer") timer = setTimeout(run, 1000);
  };
  const wake = () => {
    clearTimeout(timer);
    if (active()) timer = setTimeout(run, 75);
  };
  const restore = (event: PageTransitionEvent) => {
    if (event.persisted) wake();
  };
  const stop = deepLogFrontendHost().subscribeTrackingVisibility?.(wake);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  window.addEventListener("pageshow", restore);
  return () => {
    clearTimeout(timer);
    stop?.();
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("focus", wake);
    window.removeEventListener("online", wake);
    window.removeEventListener("pageshow", restore);
  };
}
