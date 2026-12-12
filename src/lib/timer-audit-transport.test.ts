import test from "node:test";
import assert from "node:assert/strict";
import { reportTimerAudit } from "./timer-audit-transport";

test("batching bounds traffic, excludes invalid payloads and never retries transport failure",async t=>{
 const batches:unknown[][]=[];
 t.mock.method(globalThis,"fetch",async(_url:unknown,init:RequestInit)=>{batches.push(JSON.parse(String(init.body)));throw new TypeError("offline");});
 const row={version:1,id:crypto.randomUUID(),at:Date.now(),sequence:1,event:"timer.write-attempt",fields:{attempt:1}};
 reportTimerAudit({...row,fields:{description:"private text"}});
 for(let i=0;i<40;i++)reportTimerAudit({...row,id:crypto.randomUUID(),sequence:i});
 await new Promise(resolve=>setTimeout(resolve,150));
 assert.equal(batches.length,1);assert.equal(batches[0].length,30);
 assert.ok(!JSON.stringify(batches).includes("private"));
 await new Promise(resolve=>setTimeout(resolve,150));assert.equal(batches.length,1);
});
