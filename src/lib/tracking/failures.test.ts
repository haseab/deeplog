import {expect,it} from "vitest";
import {storageFailure} from "./failures";
it.each([
 ["Pending timer on another device","DEEPLOG_PENDING_VERSION",409],
 ["Timer changed on another device","DEEPLOG_STALE_ENTRY",409],
 ["Timer protection released","DEEPLOG_PROTECTION_RELEASED",409],
 ["End is before start","DEEPLOG_INVALID_TIME",422],
 ["Entry not found","DEEPLOG_ENTRY_MISSING",404],
])("classifies the known storage rejection %s",(message,code,status)=>{expect(storageFailure({code:"P0001",message})).toMatchObject({code,status});});
it("does not expose unexpected database details",()=>{expect(storageFailure({code:"XX000",message:"private query data"})).toEqual({code:"DEEPLOG_STORAGE_ERROR",status:503,message:"DeepLog storage is temporarily unavailable. Your local edit is retained."});});
it("reports only the allowlisted conflict source from database attribution",()=>{
 expect(storageFailure({message:"Timer changed on another device",details:JSON.stringify({source:"other-session",private:"ignored"})})).toMatchObject({source:"other-session",code:"DEEPLOG_STALE_ENTRY"});
 expect(storageFailure({message:"Timer changed on another device",details:'{"source":"private data"}'})).not.toHaveProperty("source");
});
