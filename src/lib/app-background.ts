import { deepLogFrontendHost } from "./frontend-runtime";

/** Includes switching away from the embedded tracker while BB stays visible. */
export function onAppBackground(submit: () => void): () => void {
  const visibility = () => {
    if (document.visibilityState === "hidden" || deepLogFrontendHost().isTrackingVisible?.() === false) submit();
  };
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", submit);
  const stopHost = deepLogFrontendHost().subscribeTrackingVisibility?.(visibility);
  return () => {
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("pagehide", submit);
    stopHost?.();
  };
}
