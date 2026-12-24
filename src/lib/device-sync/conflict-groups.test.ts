import {expect,it} from "vitest";
import {conflictGroups,timelineRecoveries} from "./conflict-groups";
import type {ProtectedVersion} from "./model";
const row=(id:string,entryId:number,running=false):ProtectedVersion=>({id,entryId,device:"example-device",version:1,state:"active",base:null,updatedAt:1,value:{id:entryId,start:"2026-01-01T10:00:00Z",stop:running?null:"2026-01-01T11:00:00Z",duration:running?-1:3600,description:id,project_id:null,tag_ids:[]}});
it("groups all alternatives for an identity, including deletion",()=>{
 const a=row("a",41),b=row("b",41),c={...row("c",41),value:null};
 expect(conflictGroups([a,b,c,row("unrelated",42)]).map(g=>g.map(r=>r.id))).toEqual([["a","b","c"],["unrelated"]]);
});
it("separates unrelated starts while grouping same-entry alternatives",()=>{
 expect(conflictGroups([row("a",41,true),row("b",42,true),row("c",42)]).map(g=>g.map(r=>r.id))).toEqual([["a"],["b","c"]]);
});
it("does not mistake overlapping historical entries for a conflict",()=>{
 expect(conflictGroups([row("a",41),row("b",42)])).toHaveLength(2);
});
it("deduplicates local/shared copies and excludes resolved versions",()=>{
 const a=row("a",41);expect(conflictGroups([a,{...a},{...row("b",41),state:"resolved"}])).toEqual([[a]]);
});

it("keeps each start independent from its pending predecessor stop",()=>{
 const stopped=row("stop",90),first={...row("start-a",-1,true),runningBase:{...row("base",90,true).value!}},second={...row("start-b",-2,true),runningBase:first.runningBase};
 expect(conflictGroups([stopped,first,second]).map(group=>group.map(copy=>copy.id))).toEqual([["stop"],["start-a"],["start-b"]]);
});
it("never settles a start when keeping a stop",()=>{
 const stopped=row("stop",90),first=row("start",-1,true);
 expect(conflictGroups([stopped,first])).toHaveLength(2);
});
it("does not merge unrelated completed entries just because they were edited while a timer ran",()=>{
 const first={...row("a",41),runningBase:row("base",90,true).value},second={...row("b",42),runningBase:first.runningBase};
 expect(conflictGroups([first,second])).toHaveLength(2);
});

it("uses operation identity even when two tabs allocate the same temporary number",()=>{
 const a=row("a",-1,true), b=row("b",-1,true);
 expect(conflictGroups([a,b])).toHaveLength(2);
 expect(conflictGroups([a,b].map(copy=>({...copy,createRequestId:"same"})))).toHaveLength(1);
 expect(conflictGroups([{...a,state:"resolved",version:2},a])).toHaveLength(0);
});

it("only promotes remote Toggl copies when this browser has a competing change",()=>{
 const local=row("local",41), other={...row("other",41),device:"phone"};
 const running={...row("running",-1,true),device:"phone"};
 expect(timelineRecoveries([other,running],local.device,"toggl")).toEqual([]);
 expect(timelineRecoveries([local,other,running],local.device,"toggl")).toEqual([local,other]);
 expect(timelineRecoveries([other,running],local.device,"deeplog")).toEqual([other,running]);
});

it("retains interrupted blank Toggl starts together off the timeline without masking another edit",()=>{
 const first=row("a",-51,true);
 first.value!.description="";
 const rejected={...first,id:"b",createRequestId:"attempt",dispatched:false,creationUncertain:false};
 const preview={...first,id:"c",createRequestId:"preview"};
 const copies=[first,rejected,preview];
 expect(conflictGroups(copies,true)).toEqual([copies]);
 expect(timelineRecoveries(copies,first.device,"toggl")).toEqual([]);
 expect(timelineRecoveries(copies,first.device,"deeplog")).toEqual(copies);
 for(const extra of [{...preview,creationUncertain:true},{...preview,dispatched:true},
   {...preview,value:{...first.value!,description:"Edited"}},{...preview,device:"other"}]){
   expect(conflictGroups([first,rejected,extra],true)).toHaveLength(2);
 }
 expect(timelineRecoveries([first,preview],first.device,"toggl")).toEqual([first,preview]);
});
