// @vitest-environment jsdom
import * as React from "react";
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
vi.mock("@/contexts/description-drafts-context",()=>({useDescriptionDrafts:()=>null}));
vi.mock("@/lib/sync-diagnostics",()=>({recordSyncDiagnostic:()=>{}}));
import {EntrySaveFeedbackRow} from "./entry-save-feedback";
import {publishSaveFeedback,setSaveFeedbackScope} from "@/lib/save-feedback";
let host:HTMLDivElement,root:Root;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});host=document.createElement("div");document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();setSaveFeedbackScope(crypto.randomUUID());});
it("keeps routine progress in the entry icon and shows actionable details only for a rejection",async()=>{
 const review=vi.fn(),retry=vi.fn();
 await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={retry} onReview={review} onRefresh={()=>{}} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase:"sending",message:"Saving your changes…",requestId:"example-request"}));
 expect(host.querySelector("tbody")?.children).toHaveLength(0);
 await act(async()=>publishSaveFeedback({entryId:41,phase:"failed",code:"DEEPLOG_STALE_ENTRY",message:"This timer changed since you loaded it.",status:409,requestId:"example-request"}));
 expect(host.querySelector("tbody")?.children).toHaveLength(0);expect(review).not.toHaveBeenCalled();expect(retry).not.toHaveBeenCalled();
});
it("does not offer a blind write retry after a lost acknowledgement",async()=>{
 const refresh=vi.fn(),retry=vi.fn();await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={retry} onReview={()=>{}} onRefresh={refresh} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase:"failed",code:"SAVE_UNCONFIRMED",message:"The server did not confirm the save."}));
 expect(host.querySelector('button')?.textContent).toBe("Check saved entry");await act(async()=>host.querySelector('button')!.click());expect(refresh).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();
});

it.each(["queued","preparing","sending","waiting","saved"] as const)("does not add a feedback row for routine %s state",async phase=>{
 await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={()=>{}} onReview={()=>{}} onRefresh={()=>{}} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase,message:phase==="saved"?"Saved to DeepLog.":"Saving your changes…"}));
 expect(host.querySelector("tbody")?.children).toHaveLength(0);expect(host.textContent).toBe("");
});

it.each(["DEEPLOG_PROTECTION_RELEASED","DEEPLOG_PENDING_VERSION","DEEPLOG_STALE_ENTRY"])("leaves %s to the conflict group without an extra warning",async code=>{
 await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={()=>{}} onReview={()=>{}} onRefresh={()=>{}} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase:"conflict",code,message:"Internal synchronization warning"}));
 expect(host.textContent).toBe("");
});
