import { expect, it, vi } from "vitest";
import { EntryMutations, CURRENT_TIMER_RESOURCE } from "../entry-mutations";
import { EntryProjection } from "../entry-projection";
import { EntryDependencyError, EntryWriteOrder } from "../entry-operation-order";

function deferred() { let resolve!: () => void; const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve}; }
it("explicit recovery waits for an uncertain creation, then verifies it despite failure",async()=>{
 const queue=new EntryMutations(),gate=deferred(),verify=vi.fn(async()=>{});
 const earlier=queue.reserve([-1,CURRENT_TIMER_RESOURCE],async()=>{await gate.promise;throw new TypeError("Network lost");},undefined,{kind:"start",creates:[-1]});
 const recovery=queue.reserve([-1,CURRENT_TIMER_RESOURCE],verify,undefined,{kind:"recover",requires:[]});
 const result=recovery.run();
 await Promise.resolve();await Promise.resolve();expect(verify).not.toHaveBeenCalled();
 gate.resolve();await result;await expect(earlier.completion).rejects.toThrow("Network lost");
 expect(verify).toHaveBeenCalledOnce();
 await expect(queue.run([-1],async()=>{})).rejects.toBeInstanceOf(EntryDependencyError);
});
it("failed recovery preserves the failed identity and can be retried explicitly",async()=>{
 const queue=new EntryMutations();
 await expect(queue.run([-1],async()=>{throw Error("create failed");},{creates:[-1]})).rejects.toThrow("create failed");
 await expect(queue.run([-1],async()=>{throw Error("verification failed");},{kind:"recover",requires:[]})).rejects.toThrow("verification failed");
 await expect(queue.run([-1],async()=>{})).rejects.toBeInstanceOf(EntryDependencyError);
 await queue.run([-1],async()=>{queue.identify(-1,42);},{kind:"recover",requires:[]});
 await expect(queue.run([42],async()=>"saved")).resolves.toBe("saved");
});
it("flushes an earlier open-editor intent into the chain before reserving a later operation", async () => {
  const queue=new EntryMutations(), gate=deferred(), events:string[]=[];
  let editorPending=true;
  const dispose=queue.prepareWith(ids=>{
    if(!editorPending||!ids.includes(41))return;
    editorPending=false;
    queue.reserve([41],async()=>{events.push("edit");await gate.promise;});
  });
  const split=queue.reserve([41,-1],async()=>{events.push("split");},undefined,{kind:"split",creates:[-1]});
  await vi.waitFor(()=>expect(events).toEqual(["edit"]));
  gate.resolve();await split.run();expect(events).toEqual(["edit","split"]);dispose();
});
it("orders split, new entry and combine against acknowledged identities", async () => {
  const queue=new EntryMutations(), gate=deferred(), events:string[]=[];
  const split=queue.reserve([41,-1],async()=>{events.push("split");await gate.promise;queue.identify(-1,42);},undefined,{kind:"split",creates:[-1],requires:[41]});
  const start=queue.reserve([-2,-1,CURRENT_TIMER_RESOURCE],async()=>{events.push("start");queue.identify(-2,43);},undefined,{kind:"start",creates:[-2],requires:[],rebaseAfterRejection:true});
  const combine=queue.reserve([-1,-2],async()=>{events.push("combine");},undefined,{kind:"combine"});
  await vi.waitFor(()=>expect(events).toEqual(["split"]));
  gate.resolve(); await combine.run(); await Promise.all([split.completion,start.completion]);
  expect(events).toEqual(["split","start","combine"]);
});
it("rebases a new start after rejected split rollback, without inventing the missing split child", async () => {
  const queue=new EntryMutations(), gate=deferred(), projection=new EntryProjection();
  const original=[{id:41,start:0,stop:10,description:"original"}];
  let rows=[{...original[0],stop:5},{id:-1,start:5,stop:10,description:"split draft"}];
  projection.observe(original,rows);const restore=projection.capture(rows,[41,-1]);
  const events:string[]=[];
  const rejection=Object.assign(Error("split rejected"),{definitive:true});
  const split=queue.reserve([41,-1],async()=>{await gate.promise;throw rejection;},undefined,{kind:"split",creates:[-1],requires:[41],onRejected:()=>{rows=restore(rows,original);events.push("rollback");}});
  const next=[...rows.map(row=>row.id===-1?{...row,stop:8}:row),{id:-2,start:8,stop:20,description:"new work"}];
  projection.observe(rows,next);rows=next;
  const start=queue.reserve([-2,-1,CURRENT_TIMER_RESOURCE],async()=>{events.push("start");expect(rows.map(row=>row.id)).toEqual([41,-2]);},undefined,{kind:"start",creates:[-2],requires:[],rebaseAfterRejection:true});
  const combine=queue.reserve([-1,-2],async()=>{events.push("combine");},undefined,{kind:"combine"});
  gate.resolve();await start.run();
  await expect(combine.run()).rejects.toBeInstanceOf(EntryDependencyError);
  await expect(split.completion).rejects.toBe(rejection);
  expect(events).toEqual(["rollback","start"]);
  expect(rows.find(row=>row.id===-2)?.description).toBe("new work");
});
it("does not rebase past an unconfirmed request", async () => {
  const queue=new EntryMutations(), gate=deferred(), send=vi.fn();
  queue.reserve([41],async()=>{await gate.promise;throw new TypeError("Network lost");});
  const next=queue.reserve([41,-2],async()=>{send();},undefined,{kind:"start",creates:[-2],requires:[],rebaseAfterRejection:true});
  gate.resolve();await expect(next.run()).rejects.toBeInstanceOf(EntryDependencyError);expect(send).not.toHaveBeenCalled();
});
it("rolls back only owned fields and preserves ABA edits, newer rows and acknowledgements", () => {
  const projection=new EntryProjection();
  const before=[{id:1,start:0,stop:10,description:"before"},{id:2,start:10,stop:20,description:"neighbor"}];
  const after=[{...before[0],stop:5,description:"edited"},before[1]];
  projection.observe(before,after);const restore=projection.capture(after,[1]);
  const newer=[{...after[0],description:"newer"},after[1],{id:3,start:20,stop:30,description:"new row"}];
  projection.observe(after,newer);
  const aba=[{...newer[0],description:"edited"},...newer.slice(1)];projection.observe(newer,aba);
  const restored=restore(aba,before);
  expect(restored).toEqual([{...aba[0],stop:10},aba[1],aba[2]]);
});
it("serializes every network write through its acknowledgement and keeps independent accounts separate", async () => {
  const order=new EntryWriteOrder(), gate=deferred(), events:string[]=[];
  const first=order.run("account-a",async()=>{events.push("send");await gate.promise;events.push("ack");});
  const second=order.run("account-a",async()=>{events.push("next");});
  await order.run("account-b",async()=>{events.push("independent");});
  expect(events).toEqual(["send","independent"]);gate.resolve();await Promise.all([first,second]);
  expect(events).toEqual(["send","independent","ack","next"]);
});
