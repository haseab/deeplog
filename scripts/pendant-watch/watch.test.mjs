import {test} from "node:test";
import assert from "node:assert/strict";
import {check,requestFor} from "./worker.mjs";
import {card} from "./card.mjs";

const now = Date.parse("2026-01-01T12:00:00Z");
const row = {checked_at:new Date(now).toISOString(),history:[],health:{pending:4,worker:new Date(now).toISOString()}};
test("an unenrolled phone and a stale evaluator cannot appear healthy",()=>{
  assert.equal(card(row,now).status,"needs-attention");
  assert.match(card(row,now+900000).phase,/overdue/);
});
test("display only measured storage and time series",()=>{
  const report = card({...row,history:[[now-300000,4],[now,2]],health:{...row.health,
    phone:{enabled:true,connected:true,recording:1,used:98,total:100},storageCritical:true}},now);
  assert.equal(report.metrics[0].done,98);
  assert.equal(report.chart.points.length,2);
  assert.equal(report.status,"needs-attention");
  assert.equal(card({...row,health:{...row.health,stale:true,phone:{used:23,total:25}}},now).metrics.length,0);
});
test("silent recovery does not display an alert or include phone metadata",()=>{
  const packet=requestFor({reason:"heartbeat",sandbox:true,token:"a".repeat(64),visible:false},"example");
  assert.equal(packet.headers["apns-push-type"],"background");
  assert.equal(packet.headers["apns-priority"],"5");
  assert.deepEqual(JSON.parse(packet.body),{aps:{"content-available":1},pendantWake:"heartbeat"});
  assert.match(packet.url,/sandbox/);
});
test("only approved visible categories",()=>{
  for(const reason of ["storage","upload","import"]) {
    const packet=requestFor({reason,token:"a".repeat(64),visible:true},"example");
    assert.equal(packet.headers["apns-push-type"],"alert");
  }
  assert.throws(()=>requestFor({reason:"transcription",token:"a".repeat(64),visible:true},"example"));
});
test("no dispatch claim without Apple configuration", async()=>{
  let calls=0;
  await check({HEALTH_URL:"https://archive.example",DISPATCH_SECRET:"test",PUBLISHABLE_KEY:"test"},
    async (endpoint,options)=>{
      calls++;
      assert.equal(endpoint.pathname,"/rest/v1/rpc/pendant_dispatch");
      assert.equal(JSON.parse(options.body).ready,false);
      return Response.json(null);
    });
  assert.equal(calls,1);
});
test("mock Apple acceptance, revoked registration and transport failure",async()=>{
  const key=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const privateKey=Buffer.from(await crypto.subtle.exportKey("pkcs8",key.privateKey)).toString("base64");
  for(const [code,expected] of [[200,"accepted"],[410,"unregistered"],[503,"failed"]]) {
    let outcome;
    const result=check({HEALTH_URL:"https://archive.example",DISPATCH_SECRET:"test",PUBLISHABLE_KEY:"test",
      APNS_PRIVATE_KEY:privateKey,APNS_TOPIC:"example",APNS_TEAM_ID:"test",APNS_KEY_ID:"test"},
      async(url,opts)=>{
        if(String(url).startsWith("https://api.push.apple.com")) {
          assert.match(opts.headers.authorization,/^bearer /);
          return new Response(null,{status:code});
        }
        const args=JSON.parse(opts.body);
        if(args.ticket){outcome=args.outcome;return Response.json(null);}
        return Response.json({ticket:"example",reason:"import",token:"b".repeat(64),visible:true});
      });
    if(code===503)await assert.rejects(result);else await result;
    assert.equal(outcome,expected);
  }
});
