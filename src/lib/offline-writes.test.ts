// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { connectedWrite, offlineWriteCount } from "./offline-writes";
import { apiFetch } from "./api-fetch";
vi.mock("./device-sync/transport",()=>({reserveProtectedWrite:(_url:unknown,init:RequestInit)=>({prepare:async()=>init,complete:async()=>{}})}));
vi.mock("./toast-diagnostics", () => ({recordToastDiagnostic:vi.fn()}));
let online = true;
Object.defineProperty(navigator, "onLine", {configurable:true,get:()=>online});
afterEach(() => {online=true;localStorage.clear();vi.useRealTimers();vi.unstubAllGlobals();});
it("holds an unsent entry write offline and sends once when connectivity returns", async () => {
  online=false;
  const send=vi.fn(async()=>new Response("{}"));
  const result=connectedWrite(send,{native:false,validate:()=>{}});
  expect(send).not.toHaveBeenCalled();expect(offlineWriteCount()).toBe(1);
  online=true;window.dispatchEvent(new Event("online"));
  expect((await result).ok).toBe(true);expect(send).toHaveBeenCalledOnce();expect(offlineWriteCount()).toBe(0);
});
it("retries a lost native response with the same idempotency key", async () => {
  vi.useFakeTimers();
  localStorage.setItem("deeplog.tracking-backend","deeplog");
  const requests:RequestInit[]=[];
  vi.stubGlobal("fetch",vi.fn(async (_url,init)=>{
    requests.push(init);if(requests.length===1)throw new TypeError("Network disconnected");return new Response("{}");
  }));
  const result=apiFetch("/api/time-entries",{method:"POST",body:JSON.stringify({description:"Example work"})});
  await vi.advanceTimersByTimeAsync(0);expect(offlineWriteCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);await result;
  expect(requests).toHaveLength(2);
  expect(new Headers(requests[0].headers).get("x-deeplog-request-id")).toBe(new Headers(requests[1].headers).get("x-deeplog-request-id"));
  expect(new Headers(requests[0].headers).get("x-deeplog-request-id")).toBeTruthy();
});
it("does not replay ambiguous direct Toggl writes or HTTP validation failures", async () => {
  const send=vi.fn(async()=>{throw new TypeError("Lost response");});
  await expect(connectedWrite(send,{native:false,validate:()=>{}})).rejects.toThrow("Lost response");expect(send).toHaveBeenCalledOnce();
  const invalid=vi.fn(async()=>new Response("{}",{status:409}));
  expect((await connectedWrite(invalid,{native:true,validate:()=>{}})).status).toBe(409);expect(invalid).toHaveBeenCalledOnce();
});
it("aborts offline waits cleanly and refuses changed identities before sending", async () => {
  online=false;const controller=new AbortController(),send=vi.fn(async()=>new Response("{}"));
  const cancelled=connectedWrite(send,{native:true,signal:controller.signal,validate:()=>{}});
  controller.abort();await expect(cancelled).rejects.toMatchObject({name:"AbortError"});expect(offlineWriteCount()).toBe(0);
  const changed=connectedWrite(send,{native:true,validate:()=>{throw Error("Account changed");}});
  online=true;window.dispatchEvent(new Event("online"));await expect(changed).rejects.toThrow("Account changed");expect(send).not.toHaveBeenCalled();
});
