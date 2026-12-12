// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it} from "vitest";
import {baseline,captureProtection,localProtections,observeEntries,putProtection,selectBaselineAccount,syncDevice} from "./local";
import {entryVersion} from "./model";
import {deviceAcknowledgements,observeDeviceAcknowledgements,publishDeviceAcknowledgements,selectDeviceAcknowledgements} from "./acknowledged-writes";
const namespace="deeplog:17:31",key="deeplog.confirmed-entry-writes.v1:"+namespace;
const original=entryVersion({id:41,description:"Example activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
beforeEach(()=>{localStorage.clear();selectBaselineAccount("");selectBaselineAccount(namespace);observeEntries([original]);selectDeviceAcknowledgements(namespace);});
afterEach(()=>{localStorage.clear();selectBaselineAccount("");});
it("advances same-device pending baselines after a different tab's acknowledged write, retaining desired edits",()=>{
  const own=captureProtection(namespace,41,{...original,description:"Pending intent"},original);
  const other={...own,id:crypto.randomUUID(),device:crypto.randomUUID()};putProtection(namespace,other);
  const confirmed={...original,stop:"2026-01-01T11:00:00Z",duration:3600};
  localStorage.setItem(key,JSON.stringify({device:syncDevice(),revision:1,entries:[confirmed]}));
  observeDeviceAcknowledgements(namespace);
  expect(baseline(41)).toEqual(confirmed);
  expect(localProtections(namespace).find(row=>row.id===own.id)?.base).toEqual(confirmed);
  expect(localProtections(namespace).find(row=>row.id===own.id)?.value?.description).toBe("Pending intent");
  expect(localProtections(namespace).find(row=>row.id===other.id)?.base).toEqual(original);
});
it("does not replay an old same-device acknowledgement over a newer server read",()=>{
  const confirmed={...original,description:"Acknowledged locally"};
  publishDeviceAcknowledgements(namespace,[confirmed]);
  const remote={...original,description:"Later server change"};observeEntries([remote]);
  expect(observeDeviceAcknowledgements(namespace)).toEqual([]);
  expect(baseline(41)).toEqual(remote);
});
it("bounds the shared cache and refuses another logical device's acknowledgements",()=>{
  publishDeviceAcknowledgements(namespace,Array.from({length:300},(_,i)=>({...original,id:i+1})));
  expect(deviceAcknowledgements(namespace)).toHaveLength(256);
  const value=JSON.parse(localStorage.getItem(key)!);value.device=crypto.randomUUID();localStorage.setItem(key,JSON.stringify(value));
  expect(deviceAcknowledgements(namespace)).toEqual([]);
});

it("does not resurrect a stopped timer when another tab writes an unrelated entry",()=>{
  publishDeviceAcknowledgements(namespace,[original]);
  const stopped={...original,stop:"2026-01-01T10:01:00Z",duration:60};
  observeEntries([stopped]);
  captureProtection(namespace,41,{...stopped,description:"Pending"},stopped);
  const cache=JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key,JSON.stringify({...cache,revision:2,entries:[original,{...stopped,id:42}]}));
  observeDeviceAcknowledgements(namespace);
  expect(baseline(41)).toEqual(stopped);
  expect(localProtections(namespace)[0].base).toEqual(stopped);
});

it("distinguishes deletion from cache eviction and fences reads started before deletion",async()=>{
 const {baselineReadVersion,runningBaseline}=await import("./local");
 const ticket=baselineReadVersion();
 localStorage.setItem(key,JSON.stringify({device:syncDevice(),revision:2,deleted:[[41,1]],entries:[]}));
 observeDeviceAcknowledgements(namespace);
 observeEntries([original],ticket);
 expect(baseline(41)).toBeNull();
 expect(runningBaseline()).toBeNull();
});

it("does not let the receiving tab overwrite a sibling's conflicting interval",()=>{
 const own=captureProtection(namespace,41,{...original,start:"2026-01-01T09:00:00Z"},original);
 const stopped={...original,stop:"2026-01-01T11:00:00Z",duration:3600};
 localStorage.setItem(key,JSON.stringify({device:syncDevice(),revision:1,entries:[stopped]}));
 observeDeviceAcknowledgements(namespace);
 expect(localProtections(namespace).find(row=>row.id===own.id)?.base).toEqual(original);
});
