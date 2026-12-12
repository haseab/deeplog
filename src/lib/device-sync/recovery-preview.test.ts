import {it,expect} from "vitest";
import {previewRecovery,type RecoveryPreview} from "./recovery-preview";
import type {TimeEntry} from "@/types";
const entry=(id:number,start:string,description="Saved activity"):TimeEntry=>({id,start,description,stop:"",duration:0,project_id:null,project_name:"No Project",project_color:"#666666",tag_ids:[],tags:[]});
const preview:RecoveryPreview={at:"2026-01-01T12:00:00Z",entry:entry(-41,"2026-01-01T11:00:00Z","Proposed activity")};
it("immediately previews the chosen running timer and closes the previous current timer",()=>{
 const saved=entry(41,"2026-01-01T10:00:00Z");const result=previewRecovery([saved],[preview]);
 expect(result[0]).toMatchObject({id:-41,description:"Proposed activity",recoverySaving:true,syncStatus:"syncing",stop:""});
 expect(result[1]).toMatchObject({id:41,stop:preview.at,duration:7200,syncStatus:"syncing"});expect(saved.stop).toBe("");expect(result[0].bulkLocked).not.toBe(true);
});
it("rolls back by dropping the overlay while preserving newer authoritative changes",()=>{
 const newer=entry(41,"2026-01-01T10:00:00Z","Changed remotely");const entries=[newer];
 previewRecovery(entries,[preview]);expect(previewRecovery(entries,[])).toBe(entries);expect(entries[0].description).toBe("Changed remotely");
});
it("replaces an existing row once and leaves timers newer than the captured boundary running",()=>{
 const result=previewRecovery([entry(-41,"2026-01-01T09:00:00Z"),entry(42,"2026-01-01T12:01:00Z")],[preview]);
 expect(result.filter(row=>row.id===-41)).toHaveLength(1);expect(result.find(row=>row.id===42)?.stop).toBe("");
});
it("applying a completed historical change does not stop the current timer",()=>{
 const result=previewRecovery([entry(41,"2026-01-01T10:00:00Z")],[{...preview,entry:{...preview.entry,stop:"2026-01-01T11:30:00Z"}}]);
 expect(result.find(row=>row.id===41)?.stop).toBe("");
});

it("preserves edits made during recovery when the older save is acknowledged",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const before=entry(41,"2026-01-01T10:00:00Z");
 const proposed={...before,description:"Recovered draft",stop:"2026-01-01T11:00:00Z",duration:3600,recoverySaving:true};
 const edited={...proposed,description:"Typed while saving",stop:"2026-01-01T11:05:00Z",duration:3900};
 const saved={...proposed,recoverySaving:false};
 expect(settleRecovery([edited],[before],[proposed],[saved])[0]).toMatchObject({description:edited.description,stop:edited.stop,duration:3900,recoverySaving:false});
});
it("rolls back only its own preview fields and retains a later edit",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const before=entry(41,"2026-01-01T10:00:00Z");
 const proposed={...before,description:"Recovered draft",stop:"2026-01-01T11:00:00Z",recoverySaving:true};
 const edited={...proposed,description:"Typed while saving"};
 expect(settleRecovery([edited],[before],[proposed],null)[0]).toMatchObject({description:edited.description,stop:before.stop,recoverySaving:false});
});
it("remaps an optimistic creation without losing edits typed before its identity arrived",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const proposed={...preview.entry,recoverySaving:true};
 const edited={...proposed,description:"A newer description"};
 const saved={...proposed,id:43,tempId:proposed.id,recoverySaving:false};
 expect(settleRecovery([edited],[],[proposed],[saved])).toEqual([{...edited,id:43,tempId:proposed.id,recoverySaving:false}]);
});

it("reconciles a timer created by a queued predecessor while preserving its newer fields",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const proposed={...preview.entry,recoverySaving:true};
 const newlyCreated=entry(90,"2026-01-01T11:30:00Z","Edited after starting");
 const confirmed={...newlyCreated,description:"Earlier server description",stop:"2026-01-01T12:00:00Z",duration:1800};
 const result=settleRecovery([proposed,newlyCreated],[],[proposed],[{...proposed,id:43,tempId:proposed.id},confirmed]);
 expect(result.find(row=>row.id===90)).toMatchObject({description:newlyCreated.description,stop:confirmed.stop,duration:1800});
});

it("does not resurrect a row deleted optimistically by a later queued operation",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const before=entry(41,"2026-01-01T10:00:00Z");
 const proposed={...before,description:"Recovered draft",recoverySaving:true};
 expect(settleRecovery([], [before], [proposed], [proposed])).toEqual([]);
 expect(settleRecovery([], [before], [proposed], null)).toEqual([]);
});

it("keeping the saved version does not optimistically stop another current timer",()=>{
 const current=entry(42,"2026-01-01T12:01:00Z");
 const result=previewRecovery([current],[{...preview,stopCurrent:false}]);
 expect(result.find(row=>row.id===42)?.stop).toBe("");
 expect(result.find(row=>row.id===preview.entry.id)?.recoverySaving).toBe(true);
});

it("restores an unrelated running timer when recovery confirms only a metadata edit",async()=>{
 const {settleRecovery}=await import("./recovery-preview");
 const current=entry(42,"2026-01-01T10:00:00Z");
 const proposed=previewRecovery([current],[preview]);
 const confirmed={...preview.entry,id:43,tempId:preview.entry.id,stop:"2026-01-01T11:30:00Z",duration:1800};
 const result=settleRecovery(proposed,[current],proposed,[confirmed]);
 expect(result.find(row=>row.id===42)).toMatchObject({stop:"",duration:0,recoverySaving:false});
});
