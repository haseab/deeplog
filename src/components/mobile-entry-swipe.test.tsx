// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileEntrySwipe } from "./mobile-entry-swipe";
import { MobileContinueActions } from "./mobile-continue-actions";
let root:ReturnType<typeof createRoot>,host:HTMLDivElement;
beforeEach(()=>{vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);host=document.createElement("div");document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const pointer=async(el:Element,type:string,x:number,y=0)=>React.act(async()=>{
 const event=new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0});Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}});el.dispatchEvent(event);
});
it("reveals explicit start offsets without starting or opening the editor after a swipe",async()=>{
 const start=vi.fn(),edit=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button onClick={edit}>Edit</button></MobileEntrySwipe>));
 const row=host.querySelector('[style] button')!;
 const surface=host.querySelector('[style]')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);
 await React.act(async()=>row.dispatchEvent(new MouseEvent("click",{bubbles:true})));
 expect(host.querySelector('[data-open="true"]')).not.toBeNull();expect(start).not.toHaveBeenCalled();expect(edit).not.toHaveBeenCalled();
 await React.act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="Continue now"]')!.click());
 expect(start).toHaveBeenCalledExactlyOnceWith(0);expect(host.querySelector('[data-open="false"]')).not.toBeNull();
});
it("preserves vertical scrolling, cancels incomplete gestures and disables selection-mode swipes",async()=>{
 const start=vi.fn();const render=async(disabled=false)=>React.act(async()=>root.render(<MobileEntrySwipe disabled={disabled} onStart={start}><button>Edit</button></MobileEntrySwipe>));await render();
 const surface=host.querySelector('[style]')!;
 await pointer(surface,"pointerdown",20,20);await pointer(surface,"pointermove",35,120);await pointer(surface,"pointerup",35,120);
 expect(host.querySelector('[data-open="true"]')).toBeNull();
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointercancel",150);
 expect(host.querySelector('[data-open="true"]')).toBeNull();
 await render(true);await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);
 expect(host.querySelector('[data-open="true"]')).toBeNull();expect(start).not.toHaveBeenCalled();
});
it("offers four actions and closes other rows and outside taps",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<><MobileEntrySwipe disabled={false} onStart={start}><button>A</button></MobileEntrySwipe><MobileEntrySwipe disabled={false} onStart={start}><button>B</button></MobileEntrySwipe></>));
 for(const row of host.querySelectorAll('[data-mobile-entry-swipe]')){const surface=row.querySelector('[style]')!;await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);}
 expect(host.querySelectorAll('[data-open="true"]')).toHaveLength(1);
 await React.act(async()=>host.querySelector('[data-open="true"] [aria-label="Choose how many minutes ago to start"]')!.dispatchEvent(new MouseEvent("click",{bubbles:true})));
 expect(start).not.toHaveBeenCalled();
 const input=document.querySelector<HTMLInputElement>('[aria-label="Minutes ago"]')!;
 expect(input.inputMode).toBe("numeric");
 await React.act(async()=>{ const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!;setter.call(input,"12");input.dispatchEvent(new Event("input",{bubbles:true})); });
 await React.act(async()=>{input.closest("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));input.closest("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));});
 expect(start).toHaveBeenCalledExactlyOnceWith(12);
 const surface=host.querySelector('[style]')!;await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);
 await pointer(document.body,"pointerdown",0);expect(host.querySelectorAll('[data-open="true"]')).toHaveLength(0);
});

it("keeps a touch swipe active when implicit capture transfers from the row button",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[style]')!,row=surface.querySelector('button')!;
 await pointer(row,"pointerdown",20);await pointer(row,"pointermove",100);
 // Touch browsers implicitly capture on the pressed descendant before the
 // swipe container takes capture. The descendant's loss bubbles to it.
 await pointer(row,"lostpointercapture",100);
 await pointer(surface,"pointermove",160);await pointer(surface,"pointerup",160);
 expect(host.querySelector('[data-open="true"]')).not.toBeNull();expect(start).not.toHaveBeenCalled();
});

it("plays once on full right-swipe release and snaps closed without opening the editor",async()=>{
 const start=vi.fn(),edit=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button onClick={edit}>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[style]')!,row=surface.querySelector('button')!;
 await pointer(row,"pointerdown",20);await pointer(surface,"pointermove",330);
 expect(host.querySelector('[data-full-swipe-ready="true"]')).not.toBeNull();expect(host.textContent).toContain("Release to start");expect(start).not.toHaveBeenCalled();
 await pointer(surface,"pointerup",330);await pointer(surface,"lostpointercapture",330);
 await React.act(async()=>row.dispatchEvent(new MouseEvent("click",{bubbles:true})));
 expect(start).toHaveBeenCalledExactlyOnceWith(0);expect(edit).not.toHaveBeenCalled();
 expect(host.querySelector('[data-open="false"]')).not.toBeNull();expect(surface.getAttribute("style")).toContain("translate3d(0px,0,0)");
});
it("does not play after cancellation or retreating from the full-swipe threshold",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[style]')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",330);await pointer(surface,"pointercancel",330);
 expect(start).not.toHaveBeenCalled();expect(host.querySelector('[data-open="false"]')).not.toBeNull();
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",330);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);
 expect(start).not.toHaveBeenCalled();expect(host.querySelector('[data-open="true"]')).not.toBeNull();
});
it("can finish a full swipe from an already revealed row",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[style]')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",150);await pointer(surface,"pointerup",150);
 await pointer(surface,"pointerdown",210);await pointer(surface,"pointermove",330);await pointer(surface,"pointerup",330);
 expect(start).toHaveBeenCalledExactlyOnceWith(0);expect(host.querySelector('[data-open="false"]')).not.toBeNull();
});

it("finishes a swipe across the row after capture loss and movement outside its surface", async () => {
 const start=vi.fn(),edit=vi.fn(); await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button onClick={edit}>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[style]')!,row=surface.querySelector('button')!;
 await pointer(row,"pointerdown",20); await pointer(row,"pointermove",100);
 await pointer(surface,"lostpointercapture",100);
 await pointer(document.body,"pointermove",330); await pointer(document.body,"pointerup",330);
 await pointer(surface,"pointerup",330);
 await React.act(async()=>row.dispatchEvent(new MouseEvent("click",{bubbles:true})));
 expect(start).toHaveBeenCalledExactlyOnceWith(0); expect(edit).not.toHaveBeenCalled();
 expect(host.querySelector('[data-open="false"]')).not.toBeNull();
});
it("does not handle another pointer or a release after the row unmounts", async () => {
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const row=host.querySelector('[style] button')!;
 await pointer(row,"pointerdown",20);
 const foreign=new MouseEvent("pointerup",{bubbles:true,clientX:330});Object.defineProperty(foreign,"pointerId",{value:2});
 await React.act(async()=>document.body.dispatchEvent(foreign));expect(start).not.toHaveBeenCalled();
 await pointer(document.body,"pointermove",330);
 await React.act(async()=>root.render(null));await pointer(document.body,"pointerup",330);
 expect(start).not.toHaveBeenCalled();
});

it("reserves row gestures from a parent drawer without blocking unrelated navigation or scrolling", async () => {
 const start=vi.fn(),drawer=vi.fn();
 // The host's drawer recognizer opts out before starting either pointer or touch
 // tracking when a descendant owns a nested gesture.
 const recognize=(event:Event)=>{if(!(event.target as Element).closest('[data-vaul-no-drag]'))drawer();};
 document.addEventListener("pointerdown",recognize,true); document.addEventListener("touchstart",recognize,true);
 try {
  await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button><span>Edit</span></button></MobileEntrySwipe>));
  const text=host.querySelector('[data-mobile-entry-swipe] > div:last-child button span')!;
  await pointer(text,"pointerdown",20,40);
  const touch=new Event("touchstart",{bubbles:true,cancelable:true});text.dispatchEvent(touch);
  expect(touch.defaultPrevented).toBe(false);expect(drawer).not.toHaveBeenCalled();
  await pointer(document.body,"pointermove",330,40);await pointer(document.body,"pointerup",330,40);
  expect(start).toHaveBeenCalledExactlyOnceWith(0);expect(drawer).not.toHaveBeenCalled();
  await pointer(text,"pointerdown",20,40);
  const scroll=new MouseEvent("pointermove",{bubbles:true,cancelable:true,clientX:25,clientY:150});Object.defineProperty(scroll,"pointerId",{value:1});
  document.body.dispatchEvent(scroll);expect(scroll.defaultPrevented).toBe(false);
  await pointer(document.body,"pointercancel",25,150);
  await pointer(document.body,"pointerdown",20,40);expect(drawer).toHaveBeenCalledTimes(1);
 } finally {document.removeEventListener("pointerdown",recognize,true);document.removeEventListener("touchstart",recognize,true);}
});

it("routes split and combine without starting a timer",async()=>{
 const start=vi.fn(),split=vi.fn(),combine=vi.fn();
 await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start} onSplit={split} onCombine={combine}><button>Edit</button></MobileEntrySwipe>));
 for(const label of ["Split","Combine"]){
  const surface=host.querySelector('[style]')!;await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",170);await pointer(surface,"pointerup",170);
  const action=Array.from(host.querySelectorAll("button")).find(button=>button.textContent===label)!;
  await React.act(async()=>action.click());
 }
 expect(split).toHaveBeenCalledTimes(1);expect(combine).toHaveBeenCalledTimes(1);expect(start).not.toHaveBeenCalled();
});

it("closes with a 12px reverse swipe over revealed actions without activating them",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[data-mobile-entry-swipe] > div:last-child')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",160);await pointer(surface,"pointerup",160);
 const action=host.querySelector<HTMLButtonElement>('[aria-label="Continue now"]')!;
 await pointer(action,"pointerdown",60);await pointer(action,"pointermove",48);await pointer(action,"pointerup",48);
 await React.act(async()=>action.click());
 expect(host.querySelector('[data-open="false"]')).not.toBeNull();expect(start).not.toHaveBeenCalled();
});
it("keeps an open menu open during vertical scrolling or a tiny reverse movement",async()=>{
 const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
 const surface=host.querySelector('[data-mobile-entry-swipe] > div:last-child')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",160);await pointer(surface,"pointerup",160);
 await pointer(surface,"pointerdown",300,0);await pointer(surface,"pointermove",297,60);await pointer(surface,"pointerup",297,60);
 expect(host.querySelector('[data-open="true"]')).not.toBeNull();
 await pointer(surface,"pointerdown",300);await pointer(surface,"pointermove",291);await pointer(surface,"pointerup",291);
 expect(host.querySelector('[data-open="true"]')).not.toBeNull();expect(start).not.toHaveBeenCalled();
});


it("keeps earlier-start controls compact and side by side at keyboard height", async () => {
 vi.stubGlobal("matchMedia",()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 vi.stubGlobal("visualViewport",Object.assign(new EventTarget(),{height:240,offsetTop:0}));
 const start=vi.fn();await React.act(async()=>root.render(<MobileContinueActions disabled={false} onStart={start}/>));
 await React.act(async()=>host.querySelector<HTMLButtonElement>('[aria-label="Choose how many minutes ago to start"]')!.click());
 const sheet=document.querySelector<HTMLElement>('[role="dialog"]')!;
 const input=sheet.querySelector<HTMLInputElement>('[aria-label="Minutes ago"]')!;
 const body=sheet.querySelector('[data-entry-action-body]')!;
 const button=sheet.querySelector<HTMLButtonElement>('button[type="submit"]')!;
 expect(sheet.style.maxHeight).toBe("240px");expect(input.className).toContain("h-14");expect(input.className).toContain("w-28");
 expect(body.contains(input)).toBe(true);expect(input.closest("form")!.contains(button)).toBe(true);expect(button.className).not.toContain("w-full");expect(button.form).toBe(input.closest("form"));
 await React.act(async()=>{const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!;setter.call(input,"12");input.dispatchEvent(new Event("input",{bubbles:true}));});
 expect(button.getAttribute("aria-label")).toBe("Start 12 min ago");
 await React.act(async()=>button.click());expect(start).toHaveBeenCalledExactlyOnceWith(12);
});
it("reveals local reconciliation choices and applies a full swipe exactly once",async()=>{
 const use=vi.fn(),keep=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={use} fullSwipeLabel="Release to use local" actions={<><button onClick={use}>Use local</button><button onClick={keep}>Keep saved</button></>}><button>Local activity</button></MobileEntrySwipe>));
 const surface=host.querySelector('[data-mobile-entry-swipe] > div:last-child')!;
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",160);await pointer(surface,"pointerup",160);
 expect(host.querySelector('[data-open="true"]')).not.toBeNull();await React.act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent==="Keep saved")!.click());expect(keep).toHaveBeenCalledOnce();expect(use).not.toHaveBeenCalled();
 await pointer(surface,"pointerdown",20);await pointer(surface,"pointermove",330);expect(host.textContent).toContain("Release to use local");await pointer(surface,"pointerup",330);expect(use).toHaveBeenCalledExactlyOnceWith(0);
});

const wheel=async(el:Element,deltaX:number,deltaY=0,extra:WheelEventInit={})=>{
 const event=new WheelEvent("wheel",{bubbles:true,cancelable:true,deltaX,deltaY,...extra});
 await React.act(async()=>el.dispatchEvent(event));return event;
};
it("reveals and closes row actions with horizontal trackpad gestures without click dragging",async()=>{
 vi.useFakeTimers();
 try{
  const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
  const row=host.querySelector('[data-mobile-entry-swipe]')!;
  expect((await wheel(row,-120,3)).defaultPrevented).toBe(true);
  await React.act(async()=>vi.advanceTimersByTimeAsync(180));
  expect(row.getAttribute('data-open')).toBe('true');expect(start).not.toHaveBeenCalled();
  await wheel(row,100);await React.act(async()=>vi.advanceTimersByTimeAsync(180));
  expect(row.getAttribute('data-open')).toBe('false');
 }finally{vi.useRealTimers();}
});
it("starts once after a full trackpad swipe ends and ignores its trailing momentum",async()=>{
 vi.useFakeTimers();
 try{
  const start=vi.fn();await React.act(async()=>root.render(<MobileEntrySwipe disabled={false} onStart={start}><button>Edit</button></MobileEntrySwipe>));
  const row=host.querySelector('[data-mobile-entry-swipe]')!;
  await wheel(row,-150);await wheel(row,-160);
  expect(row.getAttribute('data-full-swipe-ready')).toBe('true');expect(start).not.toHaveBeenCalled();
  await React.act(async()=>vi.advanceTimersByTimeAsync(179));expect(start).not.toHaveBeenCalled();
  await React.act(async()=>vi.advanceTimersByTimeAsync(1));expect(start).toHaveBeenCalledExactlyOnceWith(0);
  await wheel(row,-320);await React.act(async()=>vi.advanceTimersByTimeAsync(400));
  expect(start).toHaveBeenCalledOnce();expect(row.getAttribute('data-open')).toBe('false');
 }finally{vi.useRealTimers();}
});
it("preserves vertical scrolling and pinch zoom and ignores disabled trackpad swipes",async()=>{
 vi.useFakeTimers();
 try{
  const start=vi.fn();const render=async(disabled=false)=>React.act(async()=>root.render(<MobileEntrySwipe disabled={disabled} onStart={start}><button>Edit</button></MobileEntrySwipe>));await render();
  const row=host.querySelector('[data-mobile-entry-swipe]')!;
  expect((await wheel(row,3,120)).defaultPrevented).toBe(false);
  await wheel(row,-180,2);await React.act(async()=>vi.advanceTimersByTimeAsync(180));
  expect(row.getAttribute('data-open')).toBe('false');
  expect((await wheel(row,-320,0,{ctrlKey:true})).defaultPrevented).toBe(false);
  await render(true);expect((await wheel(row,-320)).defaultPrevented).toBe(false);
  await React.act(async()=>vi.advanceTimersByTimeAsync(180));expect(start).not.toHaveBeenCalled();
 }finally{vi.useRealTimers();}
});
it.each(['Escape','blur','disable','outside'])("cancels an armed trackpad swipe on %s without starting",async action=>{
 vi.useFakeTimers();
 try{
  const start=vi.fn();const render=async(disabled=false)=>React.act(async()=>root.render(<MobileEntrySwipe disabled={disabled} onStart={start}><button>Edit</button></MobileEntrySwipe>));await render();
  const row=host.querySelector('[data-mobile-entry-swipe]')!;await wheel(row,-320);
  if(action==='Escape')await React.act(async()=>row.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'})));
  else if(action==='blur')await React.act(async()=>window.dispatchEvent(new Event('blur')));
  else if(action==='disable')await render(true);
  else await pointer(document.body,'pointerdown',0);
  await React.act(async()=>vi.advanceTimersByTimeAsync(180));expect(start).not.toHaveBeenCalled();
  expect(row.getAttribute('data-open')).toBe('false');
 }finally{vi.useRealTimers();}
});
it("keeps only the last trackpad row open and cancels a full swipe abandoned for another row",async()=>{
 vi.useFakeTimers();
 try{
  const start=vi.fn();await React.act(async()=>root.render(<><MobileEntrySwipe disabled={false} onStart={start}><button>A</button></MobileEntrySwipe><MobileEntrySwipe disabled={false} onStart={start}><button>B</button></MobileEntrySwipe></>));
  const [a,b]=host.querySelectorAll('[data-mobile-entry-swipe]');await wheel(a,-320);await wheel(b,-120);
  await React.act(async()=>vi.advanceTimersByTimeAsync(180));expect(start).not.toHaveBeenCalled();
  expect(a.getAttribute('data-open')).toBe('false');expect(b.getAttribute('data-open')).toBe('true');
 }finally{vi.useRealTimers();}
});
