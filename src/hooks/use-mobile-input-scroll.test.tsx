// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useMobileInputScroll } from "./use-mobile-input-scroll";
it("keeps appended text visible without jumping away from a caret in the middle",async()=>{
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 function Draft(){const ref=React.useRef<HTMLTextAreaElement>(null),[value,setValue]=React.useState("A");useMobileInputScroll(ref,value);return <textarea ref={ref} value={value} onChange={event=>setValue(event.target.value)}/>;}
 try{
  await React.act(async()=>root.render(<Draft/>));const input=host.querySelector("textarea")!;
  Object.defineProperty(input,"scrollHeight",{configurable:true,value:200});input.focus();
  const type=async(value:string,caret:number)=>React.act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,value);input.setSelectionRange(caret,caret);input.dispatchEvent(new Event("input",{bubbles:true}));});
  await type("A longer draft with another line",32);expect(input.scrollTop).toBe(200);
  input.scrollTop=17;await type("AX longer draft with another line",2);expect(input.scrollTop).toBe(17);
 }finally{await React.act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});


it("grows and shrinks the description to its text height", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  let height = 36;
  const size = vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(() => height);
  function Draft({ value }: { value: string }) { const ref = React.useRef<HTMLTextAreaElement>(null); useMobileInputScroll(ref, value, true); return <textarea ref={ref} value={value} readOnly/>; }
  try {
    await React.act(async () => root.render(<Draft value="Short"/>));
    const input = host.querySelector("textarea")!;
    expect(input.style.height).toBe("36px");
    height = 96; await React.act(async () => root.render(<Draft value="Multiple\nlines\nof text"/>));
    expect(input.style.height).toBe("96px");
    height = 36; await React.act(async () => root.render(<Draft value="Short again"/>));
    expect(input.style.height).toBe("36px");
  } finally { await React.act(async () => root.unmount()); host.remove(); size.mockRestore(); vi.unstubAllGlobals(); }
});
