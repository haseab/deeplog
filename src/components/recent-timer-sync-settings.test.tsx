// @vitest-environment jsdom
import {webcrypto} from "node:crypto";
import {act} from "react";
import {createRoot} from "react-dom/client";
import {it,expect,vi} from "vitest";
import {RecentTimerSyncSettings} from "./recent-timer-sync-settings";
import {readPairing} from "@/lib/private-sync/client";
vi.mock("@/lib/api-fetch",()=>({apiFetch:vi.fn()}));
it("starts local-only and lets Settings enable a private QR pair",async()=>{
 vi.stubGlobal("crypto",webcrypto);vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
 Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_name:string,work:()=>unknown)=>work()}});
 localStorage.clear();localStorage.setItem("deeplog_recent_active_account","11:22");
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 try{
  await act(async()=>root.render(<RecentTimerSyncSettings/>));
  const toggle=host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");expect(readPairing("11:22")).toBeNull();
  await act(async()=>{toggle.click();await new Promise(resolve=>setTimeout(resolve,20));});
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector("svg title")?.textContent).toBe("Private device pairing QR code");expect(host.textContent).toContain("Copy code");
  expect(readPairing("11:22")).toBeTruthy();
 }finally{await act(async()=>root.unmount());host.remove();localStorage.clear();vi.unstubAllGlobals();}
});
