// @vitest-environment jsdom
import {afterEach,expect,it,vi} from "vitest";
import {entryVersion} from "./model";
import {observeCurrent,runningBaseline,acknowledgeEntries,baselineReadVersion,baseline,captureProtection,localProtections,observeEntries,putProtection,resolveLocal,syncDevice,selectBaselineAccount} from "./local";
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

it("keeps a newer own acknowledgement when an older list response arrives later", async () => {
  selectBaselineAccount(account); observeEntries([value]);
  const readVersion = baselineReadVersion();
  const pending = captureProtection(account, 41, { ...value, start: "2026-01-01T08:00:00Z" }, value);
  const confirmed = { ...value, start: "2026-01-01T09:00:00Z" };
  acknowledgeEntries([confirmed]);
  observeEntries([value], readVersion);
  expect(baseline(41)).toEqual(confirmed);
  expect(localProtections(account).find(row => row.id === pending.id)?.base).toEqual(confirmed);
  expect(localProtections(account).find(row => row.id === pending.id)?.value?.start).toBe("2026-01-01T08:00:00Z");
});

it("advances untouched fields with a sibling write", async () => {
  selectBaselineAccount(account); observeEntries([value]);
  const own = captureProtection(account, 41, value, value);
  const other = { ...own, id: crypto.randomUUID(), writer: crypto.randomUUID() };
  putProtection(account, other);
  acknowledgeEntries([{ ...value, start: "2026-01-01T09:00:00Z" }]);
  expect(localProtections(account).find(row => row.id === other.id)?.base).toEqual({ ...value, start: "2026-01-01T09:00:00Z" });
  expect(localProtections(account).find(row => row.id === other.id)?.value).toEqual({...value,start:"2026-01-01T09:00:00Z"});
});


it("ignores an older idempotency receipt after this session has acknowledged a newer time edit", () => {
  selectBaselineAccount(account);
  const writer = "00000000-0000-4000-8000-000000000083";
  const latest = { ...value, start: "2026-01-01T09:00:00Z" };
  acknowledgeEntries([{ ...latest, _deeplog_write: { writer, sequence: 2 } }]);
  acknowledgeEntries([{ ...value, _deeplog_write: { writer, sequence: 1 } }]);
  expect(baseline(41)).toEqual(latest);
});

it("rejects late list and current reads even when no local write intervened",async()=>{
 const older=baselineReadVersion(),newer=baselineReadVersion();
 const running={...value,stop:null,duration:-1};
 observeCurrent(null,newer);
 observeEntries([running],older);
 expect(runningBaseline()).toBeNull();
 observeCurrent(running,older);
 expect(runningBaseline()).toBeNull();
});
it("retains damaged keys and reads independent healthy versions",async()=>{
 const {journalDamaged,localProtections:read}=await import("./local");
 const key="deeplog.protected-versions.v1:"+account+":broken";
 localStorage.setItem(key,"{");
 const row=captureProtection(account,41,value,value);
 expect(read(account)).toEqual([row]);
 expect(journalDamaged(account)).toBe(true);
 expect(localStorage.getItem(key)).toBe("{");
});
it("rejects lower database revisions even when a later request returns them",()=>{
 selectBaselineAccount(account);
 const stopped={...value,stop:"2026-01-01T11:00:00Z",duration:3600,revision:"3"};
 const old={...value,revision:"2"};
 observeEntries([stopped]);observeEntries([old]);acknowledgeEntries([old]);
 expect(baseline(41)?.stop).toBe(stopped.stop);
});
it("never rebases a sibling writer's overlapping edit onto our own write",()=>{
 selectBaselineAccount(account);
 const row=captureProtection(account,41,{...value,description:"Second tab"},value);
 putProtection(account,{...row,writer:crypto.randomUUID()});
 acknowledgeEntries([{...value,description:"First tab"}]);
 expect(localProtections(account)[0].base).toEqual(value);
});
it("does not resurrect a deletion from an older read",async()=>{
 const local=await import("./local");
 local.selectBaselineAccount(account);
 local.observeEntries([value]);
 const before=local.baselineReadVersion();
 local.acknowledgeDeletions([value.id]);
 local.observeEntries([value],before);
 expect(local.baseline(value.id)).toBeNull();
});
it("does not release a newer edit from a stale review",()=>{
 const prior=captureProtection(account,41,value,value);
 const latest=captureProtection(account,41,{...value,description:"Later"},value);
 expect(()=>resolveLocal(account,prior)).toThrow("newer timer edit");
 expect(localProtections(account)).toEqual([latest]);
});
it("rejects stale cross-tab updates and reactivation of a resolved journal",()=>{
 const first=captureProtection(account,41,value,value);
 const next=captureProtection(account,41,{...value,description:"Later"},value);
 expect(()=>putProtection(account,{...first,sharedAcknowledged:true})).toThrow();
 expect(()=>putProtection(account,{...first,version:next.version})).toThrow();
 resolveLocal(account,next);
 expect(()=>putProtection(account,{...next,version:next.version+2})).toThrow();
 expect(localProtections(account)[0].state).toBe("resolved");
});
