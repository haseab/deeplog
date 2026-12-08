import {beforeEach,expect,it,vi} from "vitest";
const state=vi.hoisted(()=>({native:true,rpc:vi.fn(),protect:vi.fn()}));
vi.mock("../tracking/runtime",()=>({trackingStore:async()=>state.native?{rpc:state.rpc}:null,TrackingError:class extends Error {constructor(message:string,public status=503){super(message);}}}));
vi.mock("./guard",()=>({protectEntryWrite:state.protect,expectedTiming:(body:{_deeplog_expected:unknown})=>body._deeplog_expected}));
import {applyEntryTransform} from "./structural-action";
const session={workspaceId:31,userId:17} as never;
function request(){return new Request("https://example.test/api/time-entries/split",{method:"POST",headers:{"x-deeplog-request-id":"00000000-0000-4000-8000-000000000091","x-deeplog-device-id":"00000000-0000-4000-8000-000000000081","x-deeplog-writer-id":"00000000-0000-4000-8000-000000000082","x-deeplog-operation-sequence":"7"}}) as never;}
beforeEach(()=>{vi.clearAllMocks();state.native=true;state.rpc.mockResolvedValue({updatedEntry:{id:41},createdEntry:{id:42}});});
it("guards only actual inputs and dispatches a split as one atomic RPC with stable identity",async()=>{
 const input={entryId:41,clientEntryId:-3,offsetMinutes:5,isReverse:true,at:"2026-01-01T10:10:00Z"};
 await applyEntryTransform(request(),session,"split",input);
 expect(state.protect).toHaveBeenCalledExactlyOnceWith(expect.anything(),session,41);
 expect(state.rpc).toHaveBeenCalledExactlyOnceWith("tracking_entry_transform",expect.objectContaining({p_workspace:31,p_action:"split",p_key:"00000000-0000-4000-8000-000000000091",p_sequence:7,p_body:{entryIds:[41],offsetMinutes:5,isReverse:true,at:input.at,expected:{}}}));
});
it("checks every combine input before any mutation and never starts a partial fallback",async()=>{
 state.protect.mockRejectedValueOnce(Error("Input protected"));
 await expect(applyEntryTransform(request(),session,"combine",{entryIds:[41,42,43]})).rejects.toThrow("Input protected");
 expect(state.rpc).not.toHaveBeenCalled();
 state.protect.mockResolvedValue(undefined);
 await applyEntryTransform(request(),session,"combine",{entryIds:[41,42,43],reverse:true});
 expect(state.rpc.mock.calls[0][1].p_body).toMatchObject({entryIds:[41,42,43],reverse:true});
});
it("validates targets before dispatch and preserves the direct upstream backend",async()=>{
 await expect(applyEntryTransform(request(),session,"combine",{entryIds:[41,41]})).rejects.toMatchObject({status:400});
 expect(state.rpc).not.toHaveBeenCalled();state.native=false;
 await expect(applyEntryTransform(request(),session,"split",{entryId:41,offsetMinutes:5})).resolves.toBeNull();
});
