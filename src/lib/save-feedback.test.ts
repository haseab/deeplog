// @vitest-environment jsdom
import {afterEach,expect,it,vi} from "vitest";
vi.mock("./device-sync/transport",()=>({protectionNamespace:()=>"test-account",reserveProtectedWrite:()=>({prepare:async()=>undefined,complete:async()=>{},uncertain:()=>{}})}));
vi.mock("./sync-diagnostics",()=>({recordSyncDiagnostic:vi.fn()}));
import {apiFetch} from "./api-fetch";
import {entrySaveFeedback,publishSaveFeedback,responseFailure,saveResponseError,setSaveFeedbackScope} from "./save-feedback";
import {recordSyncDiagnostic} from "./sync-diagnostics";
afterEach(()=>{setSaveFeedbackScope(crypto.randomUUID());vi.unstubAllGlobals();vi.clearAllMocks();localStorage.clear();});
it("retains a specific rejection for generic handlers without changing response semantics",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>Response.json({error:"Pending timer on another device",code:"DEEPLOG_PENDING_VERSION"},{status:409})));
 const response=await apiFetch("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({duration:180})});
 expect(response.status).toBe(409);expect(saveResponseError(response).message).toContain("Another device");
 expect(entrySaveFeedback(41)).toMatchObject({phase:"failed",status:409,code:"DEEPLOG_PENDING_VERSION"});
 expect(JSON.stringify(vi.mocked(recordSyncDiagnostic).mock.calls)).not.toContain('"duration":180');
});
it("keeps semantic description conflicts distinct from rejected writes",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>Response.json({description:"Other saved text"},{status:409})));
 await apiFetch("/api/time-entries/41/description",{method:"POST",body:JSON.stringify({local:"Private proposed text"})});
 expect(entrySaveFeedback(41)?.phase).toBe("conflict");
 expect(JSON.stringify(vi.mocked(recordSyncDiagnostic).mock.calls)).not.toContain("Private proposed text");
 expect(JSON.stringify(vi.mocked(recordSyncDiagnostic).mock.calls)).not.toContain("Other saved text");
});
it("reports unconfirmed transport failures without claiming that nothing saved",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>{throw new TypeError("Network failed");}));
 await expect(apiFetch("/api/time-entries/41",{method:"PATCH",body:"{}"})).rejects.toThrow();
 expect(entrySaveFeedback(41)).toMatchObject({phase:"failed",code:"SAVE_UNCONFIRMED"});expect(entrySaveFeedback(41)?.message).toContain("did not confirm");
});
it("does not expose arbitrary upstream bodies or SQL details as feedback",()=>{
 expect(responseFailure(503,{error:"secret-value private SQL contents"}).message).not.toContain("secret-value");
 expect(responseFailure(409,{code:"DEEPLOG_STALE_ENTRY"}).message).toContain("changed since");
});
it("labels a native acknowledgement as saved to DeepLog rather than synced to Toggl",async()=>{
 localStorage.setItem("toggl_session_token","deeplog-storage");vi.stubGlobal("fetch",vi.fn(async()=>Response.json({id:41})));
 await apiFetch("/api/time-entries/41",{method:"PATCH",body:"{}"});expect(entrySaveFeedback(41)?.message).toBe("Saved to DeepLog.");
});

it("does not let an older acknowledgement mark a newer queued edit as saved",()=>{
 publishSaveFeedback({entryId:41,phase:"sending",message:"Saving first edit",requestId:"first-request"},true);
 publishSaveFeedback({entryId:41,phase:"queued",message:"Newer edit pending"});
 publishSaveFeedback({entryId:41,phase:"saved",message:"Saved",requestId:"first-request"});
 expect(entrySaveFeedback(41)?.phase).toBe("queued");
 publishSaveFeedback({entryId:41,phase:"sending",message:"Saving newer edit",requestId:"second-request"},true);
 publishSaveFeedback({entryId:41,phase:"failed",message:"Older failure",requestId:"first-request"});
 expect(entrySaveFeedback(41)?.requestId).toBe("second-request");
});

it("distinguishes another editing session from another device in stale-save feedback", () => {
 expect(responseFailure(409,{code:"DEEPLOG_STALE_ENTRY",source:"other-session"}).message).toContain("Another editing session on this device");
 expect(responseFailure(409,{code:"DEEPLOG_STALE_ENTRY",source:"other-device"}).message).toContain("Another device changed");
 expect(responseFailure(409,{code:"DEEPLOG_STALE_ENTRY",source:"unknown"}).message).toContain("could not be determined");
});

it("does not announce a mismatched description response as saved", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ description: "different" })));
  const response = await apiFetch("/api/time-entries/41/description", {
    method: "POST", body: JSON.stringify({ local: "requested" }),
  });
  expect(await response.json()).toEqual({ description: "different" });
  expect(entrySaveFeedback(41)?.phase).toBe("conflict");
});
