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
it("shows live progress and a specific rejection beside its entry with an actionable comparison",async()=>{
 const review=vi.fn(),retry=vi.fn();
 await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={retry} onReview={review} onRefresh={()=>{}} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase:"sending",message:"Saving your changes…",requestId:"example-request"}));
 expect(host.querySelector('[role="status"]')?.textContent).toContain("Saving");
 await act(async()=>publishSaveFeedback({entryId:41,phase:"failed",code:"DEEPLOG_STALE_ENTRY",message:"This timer changed since you loaded it.",status:409,requestId:"example-request"}));
 expect(host.querySelector('[role="alert"]')?.textContent).toContain("changed since");expect(host.querySelector('details')?.textContent).toContain("HTTP 409");
 await act(async()=>host.querySelector('button')!.click());expect(review).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();
});
it("does not offer a blind write retry after a lost acknowledgement",async()=>{
 const refresh=vi.fn(),retry=vi.fn();await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={retry} onReview={()=>{}} onRefresh={refresh} onReconnect={()=>{}}/></tbody></table>));
 await act(async()=>publishSaveFeedback({entryId:41,phase:"failed",code:"SAVE_UNCONFIRMED",message:"The server did not confirm the save."}));
 expect(host.querySelector('button')?.textContent).toBe("Check saved entry");await act(async()=>host.querySelector('button')!.click());expect(refresh).toHaveBeenCalledOnce();expect(retry).not.toHaveBeenCalled();
});
