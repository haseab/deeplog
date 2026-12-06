// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTimelineToolbar } from "./use-timeline-toolbar";
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
let resize: () => void, height = 56;
let media: MediaQueryList;
const disconnect = vi.fn();
function Layout() {
  const scroll = React.useRef<HTMLDivElement>(null), toolbar = React.useRef<HTMLDivElement>(null);
  useTimelineToolbar(scroll, toolbar);
  return <div ref={scroll} data-scroller><div ref={toolbar}/><button>Example entry</button></div>;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  height = 56;
  media = Object.assign(new EventTarget(), { matches: true }) as MediaQueryList;
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect = disconnect; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height } as DOMRect));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await React.act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it("reserves the full toolbar height when scrolling focused entries, including expanded controls", async () => {
  await React.act(async () => root.render(<Layout/>));
  const scroller = host.querySelector<HTMLElement>("[data-scroller]")!;
  expect(scroller.style.scrollPaddingTop).toBe("64px");
  height = 120.5; resize(); expect(scroller.style.scrollPaddingTop).toBe("129px");
  Object.defineProperty(media, "matches", { value: false }); media.dispatchEvent(new Event("change"));
  expect(scroller.style.scrollPaddingTop).toBe("0px");
});
it("releases measurement and restores prior scroll styling on unmount", async () => {
  await React.act(async () => root.render(<Layout/>));
  const scroller = host.querySelector<HTMLElement>("[data-scroller]")!;
  await React.act(async () => root.unmount());
  expect(scroller.style.scrollPaddingTop).toBe(""); expect(disconnect).toHaveBeenCalled();
  root = createRoot(host);
});
