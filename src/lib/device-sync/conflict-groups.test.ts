import {expect,it} from "vitest";
import {conflictGroups} from "./conflict-groups";
import type {ProtectedVersion} from "./model";
const row=(id:string,entryId:number,running=false):ProtectedVersion=>({id,entryId,device:"example-device",version:1,state:"active",base:null,updatedAt:1,value:{id:entryId,start:"2026-01-01T10:00:00Z",stop:running?null:"2026-01-01T11:00:00Z",duration:running?-1:3600,description:id,project_id:null,tag_ids:[]}});
it("groups all alternatives for an identity, including deletion",()=>{
 const a=row("a",41),b=row("b",41),c={...row("c",41),value:null};
 expect(conflictGroups([a,b,c,row("unrelated",42)]).map(g=>g.map(r=>r.id))).toEqual([["a","b","c"],["unrelated"]]);
});
it("joins competing running timers and their same-entry alternatives transitively",()=>{
 expect(conflictGroups([row("a",41,true),row("b",42,true),row("c",42)]).map(g=>g.map(r=>r.id))).toEqual([["a","b","c"]]);
});
it("does not mistake overlapping historical entries for a conflict",()=>{
 expect(conflictGroups([row("a",41),row("b",42)])).toHaveLength(2);
});
it("deduplicates local/shared copies and excludes resolved versions",()=>{
 const a=row("a",41);expect(conflictGroups([a,{...a},{...row("b",41),state:"resolved"}])).toEqual([[a]]);
});

it("joins a pending stop with the alternative starts that replace the same current timer",()=>{
 const stopped=row("stop",90),first={...row("start-a",-1,true),runningBase:{...row("base",90,true).value!}},second={...row("start-b",-2,true),runningBase:first.runningBase};
 expect(conflictGroups([stopped,first,second]).map(group=>group.map(copy=>copy.id))).toEqual([["start-a","start-b","stop"]]);
});
it("uses the current authoritative timer to connect groups after a stale running baseline",()=>{
 const stopped=row("stop",90),first=row("start",-1,true);
 expect(conflictGroups([stopped,first],90)).toHaveLength(1);
 expect(conflictGroups([stopped,first],91)).toHaveLength(2);
});
it("does not merge unrelated completed entries just because they were edited while a timer ran",()=>{
 const first={...row("a",41),runningBase:row("base",90,true).value},second={...row("b",42),runningBase:first.runningBase};
 expect(conflictGroups([first,second],90)).toHaveLength(2);
});
