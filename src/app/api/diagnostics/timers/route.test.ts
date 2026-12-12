import test from "node:test";
import assert from "node:assert/strict";
import { POST } from "./route";

test("timer batches reject private fields, cross-site input and oversized streams", async t=>{
  const logs:string[]=[];
  t.mock.method(console,"info",(_tag:string,value:string)=>logs.push(value));
  const row={version:1,id:crypto.randomUUID(),at:Date.now(),sequence:1,pageId:crypto.randomUUID(),event:"timer.choice",fields:{saved:true}};
  const post=(data:unknown,origin="https://example.test")=>POST(new Request("https://example.test/api/diagnostics/timers",{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(data)}));
  assert.equal((await post([row])).status,204);
  assert.equal(logs.length,1);
  assert.ok(JSON.parse(logs[0]).receivedAt>=row.at);
  assert.equal((await post([{...row,fields:{description:"private text"}}])).status,400);
  assert.equal((await post([row,{...row,account:"private-account"}])).status,400);
  assert.equal(logs.length,1,"Invalid batches must be rejected atomically");
  assert.equal((await post([row],"https://foreign.example")).status,403);
  assert.equal((await post(Array(31).fill(row))).status,400);
  assert.equal((await post([{...row,extra:"x".repeat(60001)}])).status,413);
  assert.equal((await post([])).status,400);
  assert.ok(!logs.join("").includes("private"));
});
