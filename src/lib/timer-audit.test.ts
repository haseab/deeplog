import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { parseTimerAuditReport } from "./timer-audit-data";
import { configureDeepLogFrontend } from "./frontend-runtime";
import { recordTimelineTransition } from "./timeline-diagnostics";
import { readSyncDiagnostics } from "./sync-diagnostics";

const safe = () => ({version:1,id:crypto.randomUUID(),at:Date.now(),sequence:1,pageId:crypto.randomUUID(),deviceId:crypto.randomUUID(),event:"timer.protection-saved",entryId:42,fields:{protectionId:crypto.randomUUID(),originDevice:crypto.randomUUID(),protectionVersion:2,state:"active",running:true}});
test("audit boundary accepts structural facts and rejects arbitrary content and identifiers",()=>{
  const value=safe();
  assert.deepEqual(parseTimerAuditReport(value),value);
  for(const extra of [{description:"private text"},{token:"secret"},{reason:"private error"},{originDevice:"account-name"},{protectionVersion:NaN}])
    assert.equal(parseTimerAuditReport({...value,fields:{...value.fields,...extra}}),null);
  assert.equal(parseTimerAuditReport({...value,account:"private-account"}),null);
  assert.equal(parseTimerAuditReport({...value,deviceId:"private-device-name"}),null);
  assert.equal(parseTimerAuditReport({...value,event:"timer.unknown"}),null);
});
test("same-ID stopped timers becoming running are recorded without exposing their contents",async()=>{
  Object.defineProperty(globalThis,"window",{configurable:true,value:{}});
  Object.defineProperty(globalThis,"indexedDB",{configurable:true,value:new IDBFactory()});
  const reports:unknown[]=[];
  configureDeepLogFrontend({reportSyncDiagnostic:report=>reports.push(report)});
  try {
    const row={id:42,start:"2026-01-01T12:00:00Z",stop:"2026-01-01T12:01:00Z",duration:60,description:"private description"};
    recordTimelineTransition([row],[{...row,stop:null,duration:-1}],{source:"refresh",timeZone:"UTC",rolling:false});
    const events=(await readSyncDiagnostics("")).events;
    const changed=events.find(event=>event.event==="timeline.row-changed");
    assert.ok(changed);
    assert.equal(changed.fields?.previousRunning,false);
    assert.equal(changed.fields?.running,true);
    assert.equal(changed.fields?.stopChanged,true);
    assert.ok(!JSON.stringify(reports).includes(row.description));
    assert.ok(!JSON.stringify(reports).includes(row.start));
    const count=events.length;
    recordTimelineTransition([{...row,stop:null,duration:-1}],[{...row,stop:null,duration:-2}],{source:"local",timeZone:"UTC",rolling:false});
    assert.equal((await readSyncDiagnostics("")).events.length,count,"A ticking clock must not flood the audit trail");
  } finally {configureDeepLogFrontend({});Reflect.deleteProperty(globalThis,"window");Reflect.deleteProperty(globalThis,"indexedDB");}
});
