// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { Dialog, DialogTitle, DialogDescription } from "./dialog";
import { MobileDrawerContent } from "./mobile-drawer";
let root: ReturnType<typeof createRoot>, host: HTMLDivElement;
let dismiss: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true); host=document.createElement("div");document.body.append(host);root=createRoot(host);dismiss=vi.fn();});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
function Sheet() {
 const [open,setOpen]=React.useState(true);
 const close=()=>{dismiss();setOpen(false);};
 return <Dialog open={open} onOpenChange={v=>{if(!v)close();}}><MobileDrawerContent open={open} onDismiss={close} style={{height:400,bottom:250}}><DialogTitle>Example entry</DialogTitle><DialogDescription>Edit details</DialogDescription><textarea aria-label="Description"/><button type="button">Save</button></MobileDrawerContent></Dialog>;
}
const handle=()=>document.querySelector<HTMLElement>('[data-mobile-drawer-handle]')!;
const sheet=()=>document.querySelector<HTMLElement>('[role="dialog"]')!;
async function pointer(target:Element,type:string,y:number,at:number,id=1) {
 const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientY:y});
 Object.defineProperties(event,{pointerId:{value:id},isPrimary:{value:true},timeStamp:{value:at+1000}});
 await React.act(async()=>target.dispatchEvent(event));
}
it("follows a captured downward drag and never moves upward or imports centered dialog animations",async()=>{
 await React.act(async()=>root.render(<Sheet/>));const grip=handle();
 expect(sheet().className).not.toMatch(/zoom-|slide-out-to-left|translate-x-/);
 expect(sheet().style.getPropertyValue("--sheet-bottom")).toBe("250px");
 await pointer(grip,"pointerdown",100,0);await pointer(grip,"pointermove",170,100);
 expect(sheet().style.transform).toBe("translate3d(0, 70px, 0)");
 await pointer(grip,"pointermove",80,200);expect(sheet().style.transform).toBe("translate3d(0, 0px, 0)");
});
it("snaps a short drag back and suppresses the resulting click",async()=>{
 await React.act(async()=>root.render(<Sheet/>));const grip=handle();
 await pointer(grip,"pointerdown",100,0);await pointer(grip,"pointermove",108,200);await pointer(grip,"pointerup",108,300);
 expect(dismiss).not.toHaveBeenCalled();expect(sheet().style.transform).toBe("translate3d(0, 0px, 0)");
 await React.act(async()=>grip.click());expect(dismiss).not.toHaveBeenCalled();
});
it("dismisses after a small pull or a tiny quick flick",async()=>{
 await React.act(async()=>root.render(<Sheet/>));const grip=handle();
 await pointer(grip,"pointerdown",100,0);await pointer(grip,"pointerup",124,500);
 expect(dismiss).toHaveBeenCalledOnce();expect(document.querySelector('[role="dialog"]')).toBeNull();
 await React.act(async()=>root.render(<Sheet key="flick"/>));const next=handle();dismiss.mockClear();
 await pointer(next,"pointerdown",100,0);await pointer(next,"pointerup",112,20);expect(dismiss).toHaveBeenCalledOnce();
});
it("does not dismiss on a cancelled gesture or a drag that starts in the editor",async()=>{
 await React.act(async()=>root.render(<Sheet/>));const grip=handle();
 await pointer(grip,"pointerdown",100,0);await pointer(grip,"pointermove",280,100);await pointer(grip,"pointercancel",280,110);
 expect(dismiss).not.toHaveBeenCalled();expect(sheet().style.transform).toBe("translate3d(0, 0px, 0)");
 const input=document.querySelector("textarea")!;
 await pointer(input,"pointerdown",100,0);await pointer(input,"pointermove",300,100);await pointer(input,"pointerup",300,200);
 expect(dismiss).not.toHaveBeenCalled();
});
it("keeps both the grabber tap and close button accessible",async()=>{
 await React.act(async()=>root.render(<Sheet/>));await React.act(async()=>handle().click());expect(dismiss).toHaveBeenCalledOnce();
 await React.act(async()=>root.render(<Sheet key="close"/>));dismiss.mockClear();
 await React.act(async()=>document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());expect(dismiss).toHaveBeenCalledOnce();
});
