import {expect,it} from "vitest";
import {entryVersion} from "./model";
import {matchesSavedVersion} from "./saved-version";
const saved=entryVersion({id:41,description:"Example activity",start:"2026-01-01T10:00:00+00:00",stop:"2026-01-01T10:02:13+00:00",duration:133,project_id:7,tag_ids:[3,9]});
it("recognizes equivalent timestamps and tag order without mutating either version",()=>{
 const local={...saved,start:"2026-01-01T10:00:00.000Z",stop:"2026-01-01T02:02:13-08:00",tag_ids:[9,3]};
 expect(matchesSavedVersion(local,saved)).toBe(true);expect(local.tag_ids).toEqual([9,3]);
});
it("recognizes a saved running timer despite different negative duration encodings",()=>{
 expect(matchesSavedVersion({...saved,stop:null,duration:-1},{...saved,stop:null,duration:-1767261600})).toBe(true);
});
it.each([
 {description:"Edited activity"},{project_id:8},{tag_ids:[3]},
 {start:"2026-01-01T10:00:00.001Z"},{stop:"2026-01-01T10:02:14Z"},
 {stop:null,duration:-1},{duration:134},{id:42},
])("retains genuine changes: %j",change=>{
 expect(matchesSavedVersion({...saved,...change},saved)).toBe(false);
});
it("does not infer deletion or uncertain creation success from another saved timer",()=>{
 expect(matchesSavedVersion(null,saved)).toBe(false);
 expect(matchesSavedVersion({...saved,id:-41},saved)).toBe(false);
});
