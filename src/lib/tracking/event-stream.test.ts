import { afterEach, expect, it, vi } from "vitest";
import { trackingEventStream } from "./event-stream";
import type { TrackingNotification } from "./change-notifications";
afterEach(()=>vi.useRealTimers());
function fixture(){
 let notify!:(event:TrackingNotification)=>void;
 const detach=vi.fn();const source={subscribe:vi.fn(listener=>{notify=listener;listener({state:"connected"});return detach;})};
 const read=vi.fn(async()=>"2");const controller=new AbortController();
 const response=trackingEventStream(controller.signal,source,read);
 return {response,read,detach,controller,notify:(event:TrackingNotification)=>notify(event)};
}
it("sends revision events and idle heartbeats without repeated database reads",async()=>{
 vi.useFakeTimers();const f=fixture();const reader=f.response.body!.getReader();const decoder=new TextDecoder();
 expect(f.response.headers.get("Content-Type")).toBe("text/event-stream");
 const first=decoder.decode((await reader.read()).value);expect(first).toContain('"state":"connected"');
 const initial=decoder.decode((await reader.read()).value);expect(initial).toContain('"revision":"2"');
 await vi.advanceTimersByTimeAsync(20000);expect(decoder.decode((await reader.read()).value)).toBe(": heartbeat\n\n");
 f.notify({state:"connected",revision:"3"});expect(decoder.decode((await reader.read()).value)).toContain('"revision":"3"');
 expect(f.read).toHaveBeenCalledOnce();await reader.cancel();expect(f.detach).toHaveBeenCalledOnce();
});
it("releases the upstream listener when the request aborts",async()=>{
 vi.useFakeTimers();const f=fixture();f.controller.abort();expect(f.detach).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(300000);expect(f.read).toHaveBeenCalledOnce();
});
it("bounds queued events for a slow consumer and expires authentication",async()=>{
 vi.useFakeTimers();const f=fixture();for(let i=0;i<20;i++)f.notify({state:"connected",revision:String(i)});
 expect(f.detach).toHaveBeenCalledOnce();
 const other=fixture();await vi.advanceTimersByTimeAsync(300000);expect(other.detach).toHaveBeenCalledOnce();
});
