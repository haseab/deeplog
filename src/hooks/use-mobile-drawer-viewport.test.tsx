// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { mobileDrawerBounds, useMobileDrawerViewport } from "./use-mobile-drawer-viewport";

it("uses the parent's visible keyboard space rather than the iframe's unchanged height", () => {
  expect(mobileDrawerBounds(100, 700, 0, 500)).toEqual({height:400, maxHeight:400, bottom:300});
});
it("accounts for viewport panning and never extends through the keyboard", () => {
  expect(mobileDrawerBounds(100, 700, 120, 360)).toEqual({height:360, maxHeight:360, bottom:320});
  expect(mobileDrawerBounds(100, 700, 0, 90)).toEqual({height:0, maxHeight:0, bottom:700});
});
it("fills a keyboard-free drawer and respects an already resized iframe", () => {
  expect(mobileDrawerBounds(100,700,0,844)).toEqual({height:700,maxHeight:700,bottom:0});
  expect(mobileDrawerBounds(100,400,0,500)).toEqual({height:400,maxHeight:400,bottom:0});
});
it("updates an open drawer when the visual viewport shrinks and removes listeners on close", async () => {
  const viewport = Object.assign(new EventTarget(), {height:844,offsetTop:0});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true); vi.stubGlobal("visualViewport",viewport); vi.stubGlobal("innerHeight",844);
  const remove = vi.spyOn(viewport,"removeEventListener");
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  function Drawer({open}:{open:boolean}) {const style=useMobileDrawerViewport(open);return <div style={style}/>;}
  try {
    await React.act(async()=>root.render(<Drawer open/>));
    expect(host.firstElementChild?.getAttribute("style")).toContain("height: 844px");
    await React.act(async()=>{viewport.height=360;viewport.dispatchEvent(new Event("resize"));});
    const node=host.firstElementChild as HTMLElement;
    expect(node.style.height).toBe("360px"); expect(node.style.bottom).toBe("484px");
    await React.act(async()=>root.render(<Drawer open={false}/>));expect(remove).toHaveBeenCalledWith("resize",expect.any(Function));
  } finally {await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});


it("expands the host while a mobile editor is open and restores it on close", async () => {
  const { configureDeepLogFrontend } = await import("@/lib/frontend-runtime");
  const leave = vi.fn(), enter = vi.fn(() => leave);
  configureDeepLogFrontend({ enterMobileEditor: enter });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  function Editor({ open }: { open: boolean }) { useMobileDrawerViewport(open, true); return null; }
  try {
    await React.act(async () => root.render(<Editor open/>));
    expect(enter).toHaveBeenCalledOnce();
    await React.act(async () => root.render(<Editor open={false}/>));
    expect(leave).toHaveBeenCalledOnce();
  } finally { await React.act(async () => root.unmount()); host.remove(); configureDeepLogFrontend({}); vi.unstubAllGlobals(); }
});
