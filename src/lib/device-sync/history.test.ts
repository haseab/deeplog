import {expect,it} from "vitest";
import {timerHistoryRows} from "./history";
import type {TimeEntry} from "@/types";
import type {ProtectedVersion} from "./model";
const entry=(id:number,start:string):TimeEntry=>({id,start,stop:"2026-01-01T13:00:00Z",duration:3600,description:"Saved activity",project_id:null,project_name:"No Project",project_color:"#666666",tags:[],tag_ids:[]});
const draft=(id:number,start:string):ProtectedVersion=>({id:`draft-${id}`,device:"example-device",entryId:id,version:1,state:"active",value:{...entry(id,start),stop:null},base:null,updatedAt:1});
it.each([41,-1])("keeps the saved running timer visible when recovery loads for entry %i",id=>{
 const running:TimeEntry={...entry(41,"2026-01-01T12:00:00Z"),stop:"",duration:-1};
 const entries=[running,entry(42,"2026-01-01T10:00:00Z")];
 const initial=timerHistoryRows(entries,[],new Map());
 const rows=timerHistoryRows(entries,[draft(id,running.start)],new Map());
 expect(initial.filter(row=>row.kind==="saved")).toHaveLength(2);
 expect(rows.filter(row=>row.kind==="saved")).toEqual(initial);
 expect(rows.filter(row=>row.kind==="local")).toHaveLength(1);
 expect(entries[0]).toBe(running);
});
it("still hides unchosen temporary timers during an explicit recovery choice",()=>{
 const running:TimeEntry={...entry(-41,"2026-01-01T12:00:00Z"),stop:"",duration:-1};
 expect(timerHistoryRows([running],[],new Map(),undefined,new Set([-41]))).toEqual([]);
});
it("restores locally persisted timers in chronological history after live progress resets",()=>{
 const versions=JSON.parse(JSON.stringify([draft(-1,"2026-01-01T12:00:00Z"),draft(-2,"2026-01-01T10:00:00Z")]));
 const rows=timerHistoryRows([entry(41,"2026-01-01T11:00:00Z")],versions,new Map());
 expect(rows.map(row=>row.kind==="local"?row.version.entryId:row.entry.id)).toEqual([-1,41,-2]);
 expect(versions).toHaveLength(2);
});
it("shows one recovery row per timer without changing other editor indices",()=>{
 const rows=timerHistoryRows([entry(41,"2026-01-01T11:00:00Z"),entry(42,"2026-01-01T09:00:00Z")],[draft(41,"2026-01-01T12:00:00Z")],new Map());
 expect(rows).toHaveLength(2);expect(rows[0].kind).toBe("local");expect(rows[1]).toMatchObject({kind:"saved",index:1});
});
it("does not replace actively saving rows or mutate the live timer data",()=>{
 const entries=[entry(41,"2026-01-01T11:00:00Z")],versions=[draft(41,"2026-01-01T12:00:00Z")];
 expect(timerHistoryRows(entries,versions,new Map([[41,"syncing"]]))[0]).toMatchObject({kind:"saved"});
 expect(entries[0].description).toBe("Saved activity");expect(versions[0].value?.stop).toBeNull();
});
it("groups pending deletions and local alternatives at one history position",()=>{
 const first=draft(41,"2026-01-01T12:00:00Z"),second={...first,id:"other-draft",base:first.value,value:null};
 expect(timerHistoryRows([entry(41,"2026-01-01T11:00:00Z")],[first,second],new Map()).map(row=>row.kind)).toEqual(["local"]);
});
it("renders one copy of a protection briefly present in both local and shared lists",()=>{
 const row=draft(-41,"2026-01-01T12:00:00Z");
 expect(timerHistoryRows([], [row,{...row}],new Map())).toHaveLength(1);
});

it("keeps the optimistic recovery row visible while its pending protection still exists",()=>{
 const chosen={...entry(41,"2026-01-01T11:00:00Z"),description:"Chosen version",recoverySaving:true};
 const rows=timerHistoryRows([chosen,entry(42,"2026-01-01T09:00:00Z")],[draft(41,chosen.start)],new Map());
 expect(rows).toHaveLength(2);expect(rows[0]).toMatchObject({kind:"saved",entry:{id:41,description:"Chosen version",recoverySaving:true}});
 expect(rows[1]).toMatchObject({kind:"saved",index:1});
});
