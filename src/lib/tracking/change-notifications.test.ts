import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import { trackingNotifications } from "./change-notifications";
afterEach(()=>vi.useRealTimers());
function fixture(){
 let change!:(value:{new:{revision:unknown}})=>void,status!:(value:string)=>void;
 const channel={on:vi.fn().mockImplementation((_event,_filter,handler)=>{change=handler;return channel;}),subscribe:vi.fn().mockImplementation(handler=>{status=handler;return channel;})};
 const client={channel:vi.fn(()=>channel),removeChannel:vi.fn()} as unknown as SupabaseClient;
 return {client,change:(value:unknown)=>change({new:{revision:value}}),status:(value:string)=>status(value)};
}
it("shares one owner subscription, publishes only versions, and ignores duplicate changes",()=>{
 vi.useFakeTimers();const f=fixture(),one=vi.fn(),two=vi.fn();
 const closeOne=trackingNotifications(f.client,"example-owner").subscribe(one),closeTwo=trackingNotifications(f.client,"example-owner").subscribe(two);
 f.status("SUBSCRIBED");f.change(3);f.change(2);
 expect(f.client.channel).toHaveBeenCalledOnce();expect(one).toHaveBeenLastCalledWith({state:"connected",revision:"3"});expect(one).toHaveBeenCalledTimes(3);
 closeOne();closeTwo();
});
it("releases the socket only after its last subscriber and supports reconnection",async()=>{
 vi.useFakeTimers();const f=fixture();const source=trackingNotifications(f.client,"example-owner");
 const one=source.subscribe(vi.fn()),two=source.subscribe(vi.fn());one();await vi.advanceTimersByTimeAsync(5000);expect(f.client.removeChannel).not.toHaveBeenCalled();
 two();await vi.advanceTimersByTimeAsync(4999);const three=source.subscribe(vi.fn());await vi.advanceTimersByTimeAsync(1);expect(f.client.removeChannel).not.toHaveBeenCalled();
 three();await vi.advanceTimersByTimeAsync(5000);expect(f.client.removeChannel).toHaveBeenCalledOnce();
});
it("reports subscription errors without inventing a revision",()=>{
 vi.useFakeTimers();const f=fixture(),listener=vi.fn();const close=trackingNotifications(f.client,"example-owner").subscribe(listener);
 f.status("CHANNEL_ERROR");expect(listener).toHaveBeenLastCalledWith({state:"degraded",revision:undefined});close();
});
