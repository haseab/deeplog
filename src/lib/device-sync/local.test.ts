// @vitest-environment jsdom
import {afterEach,expect,it,vi} from "vitest";
import {entryVersion} from "./model";
import {baseline,captureProtection,localProtections,observeEntries,putProtection,resolveLocal,syncDevice,selectBaselineAccount} from "./local";
const account="toggl:17:31",other="toggl:18:32";
const value=entryVersion({id:41,description:"Example work",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
afterEach(()=>{localStorage.clear();selectBaselineAccount("");vi.restoreAllMocks();});
it("retains an offline timer and its original base after a module reload",async()=>{
  const row=captureProtection(account,-41,{...value,id:-41},null);
  vi.resetModules();
  const reopened=await import("./local");
  expect(reopened.localProtections(account)).toEqual([row]);
  expect(reopened.syncDevice()).toBe(row.device);
  expect(reopened.localProtections(other)).toEqual([]);
});
it("keeps the acknowledged baseline while optimistic edits and server reads advance",()=>{
  observeEntries([value]);
  const first=captureProtection(account,41,{...value,start:"2026-01-01T09:00:00Z"},baseline(41));
  observeEntries([{...value,start:"2026-01-01T08:00:00Z"}]);
  const next=captureProtection(account,41,{...value,start:"2026-01-01T07:00:00Z"},baseline(41));
  expect(next.base).toEqual(value);expect(next.id).toBe(first.id);expect(next.version).toBe(first.version+1);
});
it("uses separate durable keys so independent browser writers retain both versions",()=>{
  const first=captureProtection(account,41,value,value);
  const second={...first,id:crypto.randomUUID(),writer:crypto.randomUUID(),value:{...value,description:"Other tab"}};
  putProtection(account,second);
  resolveLocal(account,first);
  expect(localProtections(account).find(d=>d.id===second.id)?.state).toBe("active");
  expect(localProtections(account)).toHaveLength(2);
  expect(localProtections(account).find(d=>d.id===first.id)?.value).toBeNull();
});
it("surfaces storage failure instead of silently claiming an offline save",()=>{
  syncDevice();
  vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw new DOMException("Full","QuotaExceededError");});
  expect(()=>captureProtection(account,41,value,value)).toThrow("Full");
});
it("does not reuse baselines from a different tracking account",()=>{
  selectBaselineAccount(account);observeEntries([value]);expect(baseline(41)).toBeTruthy();
  selectBaselineAccount(other);expect(baseline(41)).toBeNull();
});

it("removes resolved contents immediately but retains release metadata until acknowledged",()=>{
  const row=captureProtection(account,41,value,value);
  resolveLocal(account,row);
  const pending=localProtections(account)[0];expect(pending.value).toBeNull();expect(pending.base).toBeNull();
  expect(JSON.stringify(pending)).not.toContain(value.description);
  vi.spyOn(Date,"now").mockReturnValue(Date.now()+90*24*60*60*1000);
  expect(localProtections(account)).toEqual([pending]);
});
