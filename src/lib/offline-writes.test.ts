// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { connectedWrite, offlineWriteCount } from "./offline-writes";
import { apiFetch } from "./api-fetch";
vi.mock("./device-sync/transport",()=>({protectionNamespace:()=>"test-account",reserveProtectedWrite:(_url:unknown,init:RequestInit)=>({prepare:async()=>init,complete:async()=>{},uncertain:()=>{}})}));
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
it("retries temporary native service errors with backoff and reports waiting", async () => {
  vi.useFakeTimers();
  const waiting=vi.fn(),send=vi.fn().mockResolvedValueOnce(new Response("",{status:503})).mockResolvedValueOnce(new Response("",{status:502})).mockResolvedValue(new Response("{}"));
  const result=connectedWrite(send,{native:true,validate:()=>{},onWaiting:waiting});
  await vi.advanceTimersByTimeAsync(999);expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);expect(send).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2000);expect((await result).ok).toBe(true);
  expect(waiting).toHaveBeenCalledTimes(2);expect(offlineWriteCount()).toBe(0);
});
it("honors Retry-After and bounds repeated service retries", async () => {
  vi.useFakeTimers();
  const send=vi.fn(async()=>new Response("",{status:503,headers:{"Retry-After":"10"}}));
  const result=connectedWrite(send,{native:true,validate:()=>{}});
  await vi.advanceTimersByTimeAsync(9999);expect(send).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(20001);expect((await result).status).toBe(503);
  expect(send).toHaveBeenCalledTimes(4);expect(offlineWriteCount()).toBe(0);
});
it.each([400,401,403,409,422])("does not retry HTTP %s even for native writes",async status=>{
  const send=vi.fn(async()=>new Response("",{status}));
  expect((await connectedWrite(send,{native:true,validate:()=>{}})).status).toBe(status);expect(send).toHaveBeenCalledOnce();
});
it("does not retry temporary direct Toggl failures",async()=>{
  const send=vi.fn(async()=>new Response("",{status:503}));
  expect((await connectedWrite(send,{native:false,validate:()=>{}})).status).toBe(503);expect(send).toHaveBeenCalledOnce();
});
it("releases the queue after repeated online transport failures",async()=>{
 vi.useFakeTimers();
 const send=vi.fn(async()=>{throw new TypeError("Disconnected");});
 const rejected=expect(connectedWrite(send,{native:true,validate:()=>{}})).rejects.toThrow("Disconnected");
 await vi.advanceTimersByTimeAsync(16000);await rejected;
 expect(send).toHaveBeenCalledTimes(4);expect(offlineWriteCount()).toBe(0);
});

it("recovers a confirmed start by receipt without dispatching a duplicate after wake", async () => {
  vi.useFakeTimers();
  localStorage.setItem("deeplog.tracking-backend","deeplog");
  const entry = { id: 42, start: "2026-01-01T00:00:00Z", stop: null, duration: -1 };
  const network = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "POST") throw new TypeError("Response lost");
    expect(url).toBe("/api/time-entries/requests?requestId=" + requestId);
    return Response.json({ entry });
  });
  const requestId = crypto.randomUUID();
  vi.stubGlobal("fetch", network);
  const result = apiFetch("/api/time-entries", { method:"POST", headers:{"x-deeplog-request-id":requestId},
    body: JSON.stringify({ _deeplog_action:"start", start:entry.start }) });
  await vi.advanceTimersByTimeAsync(5000);
  expect(await (await result).json()).toEqual({createdEntry:entry});
  expect(network).toHaveBeenCalledTimes(2);
});

it.each(["TimeoutError","AbortError"])("keeps dependent native starts ordered after an internal %s",async name=>{
  vi.useFakeTimers();
  const events:string[]=[];
  const send=vi.fn(async()=>{
    events.push("first");
    if(events.length===1)throw new DOMException("Interrupted",name);
    return new Response("{}");
  });
  const result=connectedWrite(send,{native:true,validate:()=>{}}).then(()=>events.push("next"));
  await vi.advanceTimersByTimeAsync(5000);
  await result;
  expect(events).toEqual(["first","first","next"]);
});

it("bounds each entry request while preserving caller cancellation", async () => {
  const caller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const network = vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.signal).not.toBe(caller.signal);
    caller.abort();
    expect(init.signal?.aborted).toBe(true);
    throw init.signal?.reason;
  });
  vi.stubGlobal("fetch", network);
  try {
    await expect(apiFetch("/api/time-entries/41", { method: "PATCH", body: "{}", signal: caller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(timeout).toHaveBeenCalledWith(12000);
    expect(network).toHaveBeenCalledOnce();
  } finally {
    timeout.mockRestore();
  }
});
