import {it,expect} from "vitest";
import {applyChange,emptyDocument,materialize,mergeDocuments,validateDocument} from "./document";
const left="00000000-0000-4000-8000-000000000001",right="00000000-0000-4000-8000-000000000002";
const timer={id:1,description:"Example activity",projectId:2,tagIds:[3],usageCount:5};
it("merges independent usage increments without double counting shared history or retries",()=>{
 const a=emptyDocument("11:22"),b=emptyDocument("11:22");applyChange(a,left,{kind:"seed",timer});applyChange(b,right,{kind:"seed",timer});
 applyChange(a,left,{kind:"increment",timer:{...timer,usageCount:6}});applyChange(b,right,{kind:"increment",timer:{...timer,usageCount:6}});
 const ab=mergeDocuments(a,b);expect(materialize(ab)[0].usageCount).toBe(7);expect(materialize(mergeDocuments(ab,b))[0].usageCount).toBe(7);
 expect(materialize(mergeDocuments(b,a))).toEqual(materialize(ab));
});
it("preserves ranking resets and deletions against stale imports",()=>{
 const a=emptyDocument("11:22"),stale=emptyDocument("11:22");for(const d of [a,stale])applyChange(d,left,{kind:"seed",timer});
 applyChange(a,left,{kind:"reset",timer:{...timer,usageCount:0}});expect(materialize(mergeDocuments(a,stale))[0].usageCount).toBe(0);
 applyChange(a,left,{kind:"delete",timer});expect(materialize(mergeDocuments(a,stale))).toEqual([]);
});
it("permits a new observed source entry to restore an activity after deletion",()=>{
 const a=emptyDocument("11:22");applyChange(a,left,{kind:"seed",timer});applyChange(a,left,{kind:"delete",timer});
 applyChange(a,left,{kind:"observe",timer:{...timer,id:2}});expect(materialize(a)[0].id).toBe(2);
});
it("rejects account mixing and malformed counter maps",()=>{
 const a=emptyDocument("11:22"),b=emptyDocument("33:44");expect(()=>mergeDocuments(a,b)).toThrow();
 applyChange(a,left,{kind:"seed",timer});Object.values(a.records)[0].counts={invalid:1};expect(validateDocument(a,"11:22")).toBe(false);
});
