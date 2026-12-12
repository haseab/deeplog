// @vitest-environment jsdom
import {afterEach,expect,it,vi} from "vitest";
import {entryVersion} from "./model";
import {mergeEntryIntent} from "./saved-version";

const namespace="deeplog:17:31";
const running=entryVersion({id:41,start:"2025-01-01T12:00:00Z",stop:null,duration:-1});
const stopped={...running,stop:"2025-01-01T12:15:00Z",duration:900,project_id:12,tag_ids:[4]};
afterEach(()=>{localStorage.clear();vi.restoreAllMocks();});

// Module resets isolate tab memory. The same origin shares its durable journal.
// A separate device communicates only via snapshots and server observations.
async function tab(){
  vi.resetModules();
  const local=await import("./local");
  local.selectBaselineAccount(namespace);
  return local;
}
it.each([false,true])("preserves only the intended fields across a sibling stop and reload (reload=%s)",async reload=>{
  const editor=await tab(),timer=await tab();
  const rendered={...running,description:"Draft"};
  editor.captureProtection(namespace,41,rendered,running);
  timer.acknowledgeEntries([stopped]);
  editor.captureProtection(namespace,41,{...rendered,description:"Final"},running,rendered);
  const reader=reload?await tab():editor;
  const [draft]=reader.localProtections(namespace);
  expect(draft.changedFields).toEqual(["description"]);
  expect(mergeEntryIntent(draft.base,draft.value!,stopped)).toEqual({...stopped,description:"Final"});
});
it.each([[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]])(
  "converges under delayed device responses %i %i %i",async(a,b,c)=>{
    const phone=await tab();
    const draft=phone.captureProtection(namespace,41,{...running,description:"Edit"},running);
    const {pendingSnapshot}=await import("./snapshot");
    const shared=pendingSnapshot(draft);
    localStorage.clear();
    const laptop=await tab();
    expect(laptop.syncDevice()).not.toBe(draft.device);
    const versions=[running,stopped,{...stopped,project_id:13}];
    const tickets=versions.map(()=>laptop.baselineReadVersion());
    for(const index of [a,b,c]) laptop.observeEntries([{...versions[index],revision:index+1}],tickets[index]);
    expect(laptop.runningBaseline()).toBeNull();
    expect(mergeEntryIntent(shared.base,shared.value!,laptop.baseline(41))).toEqual({...versions[2],description:"Edit"});
  });
it("does not issue another creation identity after a lost response and reload",async()=>{
  const phone=await tab();
  const row={...phone.captureProtection(namespace,-1,{...running,id:-1},null),createRequestId:crypto.randomUUID(),dispatched:true};
  phone.putProtection(namespace,row);
  const reopened=await tab();
  const retry=reopened.recheckLocalProtection(namespace,row,null,true);
  expect(retry.createRequestId).toBe(row.createRequestId);
});
