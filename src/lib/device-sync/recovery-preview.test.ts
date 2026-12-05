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
