// @vitest-environment jsdom
import { LocalSavesContext } from "@/contexts/sync-activity-context";
import { useLocalSaves } from "@/hooks/use-local-saves";
import type { DescriptionDraft } from "@/lib/description-sync";
import * as React from "react";
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
const drafts = vi.hoisted(() => vi.fn((): unknown => null));
vi.mock("@/contexts/description-drafts-context",()=>({useDescriptionDrafts:drafts}));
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

it.each([
 ["A 👩‍💻 ", "e\u0301", "Your change · 4 chars", "Saved entry · 1 char"],
 ["", "locked", "Your change · 0 chars", "Saved entry"],
 ["Shared prefix " + "x".repeat(100), "Shared prefix ", "Your change · 114 chars", "Saved entry · 14 chars"],
])("compares complete decoded lengths on desktop and mobile (%s)", async (local, remote, mine, saved) => {
 drafts.mockReturnValue({
  drafts: new Map([[41, {status:"conflict",local:"local-wire",remote:"saved-wire"}]]),
  decode: (value: string) => {
   if (value === "local-wire") return local;
   if (remote === "locked") throw Error("locked");
   return remote;
  },
 });
 try {
  const entry = {id:41,description:"",start:"2026-01-01T12:00:00Z",stop:"2026-01-01T12:01:00Z",duration:60,
   project_id:null,project_name:"",project_color:"",tags:[],tag_ids:[]};
  await act(async()=>root.render(<table><tbody><EntrySaveFeedbackRow entry={entry} entryId={41} onRetry={vi.fn()} onReview={vi.fn()} onRefresh={vi.fn()} onReconnect={vi.fn()}/></tbody></table>));
  for (const selector of [".description-cell p", ".conflict-entry p:first-child"]) {
   expect(Array.from(host.querySelectorAll(selector), item => item.textContent)).toEqual([mine, saved]);
  }
 } finally { drafts.mockReset(); }
});

it("shows a durable draft after a slow save or timeout but surfaces storage failures", async () => {
  vi.useFakeTimers();
  const draft: DescriptionDraft = { key: "draft", account: "test", entryId: 41, base: "Original",
    local: "Edited", status: "local", updatedAt: 1, revision: 1 };
  function Tracker() {
    const values = new Map([[41, draft]]);
    drafts.mockReturnValue({ drafts: values });
    const local = useLocalSaves([], "", new Map(), values, false);
    return <LocalSavesContext.Provider value={local}>
      {local.ids.has(41) && <span>Saved locally</span>}
      <table><tbody><EntrySaveFeedbackRow entryId={41} onRetry={vi.fn()} onReview={vi.fn()}
        onRefresh={vi.fn()} onReconnect={vi.fn()}/></tbody></table>
    </LocalSavesContext.Provider>;
  }
  try {
    await act(async () => root.render(<Tracker/>));
    expect(host.textContent).toBe("");
    await act(async () => vi.advanceTimersByTime(3000));
    expect(host.textContent).toBe("Saved locally");
    Object.assign(draft, { status: "error", error: "signal timed out", retryAt: 100 });
    await act(async () => {
      publishSaveFeedback({entryId:41, phase:"failed", code:"SAVE_UNCONFIRMED", message:"Check the saved entry"});
      root.render(<Tracker/>);
    });
    expect(host.textContent).toBe("Saved locally");
    draft.error = "NOT SAVED LOCALLY: Storage full";
    await act(async () => root.render(<Tracker/>));
    expect(host.textContent).toContain("Storage full");
    expect(host.textContent).not.toContain("Saved locally");
  } finally {
    drafts.mockReturnValue(null);
    vi.useRealTimers();
  }
});
