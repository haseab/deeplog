import {beforeEach,afterEach,it,expect,vi} from "vitest";
const state=vi.hoisted(()=>({store:null as null|{account:{toggl_user_id:number}},rpc:vi.fn(),fetch:vi.fn()}));
vi.mock("@/lib/tracking/runtime",()=>({trackingRoute:(h:unknown)=>h,trackingStore:async()=>state.store,trackingConfiguration:{getStore:()=>undefined},TrackingError:class extends Error{constructor(m:string,readonly status:number){super(m);}}}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:state.fetch}));vi.mock("@supabase/supabase-js",()=>({createClient:()=>({rpc:state.rpc})}));
import {POST} from "./route";
beforeEach(()=>{vi.stubEnv("SUPABASE_URL","https://database.example.com");vi.stubEnv("SUPABASE_SECRET_KEY","test-key");state.store=null;state.rpc.mockReset().mockResolvedValue({data:{message:null,outgoing:null},error:null});state.fetch.mockReset().mockResolvedValue(Response.json({id:11}));});
afterEach(()=>vi.unstubAllEnvs());
const req=(body:unknown,cap="A".repeat(43),token="example-session")=>new Request("https://example.com/api/tracking/private-relay",{method:"POST",headers:{"x-deeplog-peer-capability":cap,"x-toggl-session-token":token},body:JSON.stringify(body)});
it("requires a verified tracking identity and an unguessable capability",async()=>{
 expect((await POST(req({side:"a"},"short"))).status).toBe(401);expect(state.fetch).not.toHaveBeenCalled();
 state.fetch.mockResolvedValue(new Response(null,{status:401}));expect((await POST(req({side:"a"}))).status).toBe(401);expect(state.rpc).not.toHaveBeenCalled();
});
it("sends only hashed scope and ciphertext to the relay database",async()=>{
 const message={id:"00000000-0000-4000-8000-000000000001",nonce:"A".repeat(16),ciphertext:"A".repeat(30)};
 expect((await POST(req({side:"a",message,owner:"ignored"}))).ok).toBe(true);
 expect(state.fetch).toHaveBeenCalledOnce();const args=state.rpc.mock.calls[0][1];
 expect(args.p_owner_hash).toMatch(/^[0-9a-f]{64}$/);expect(args.p_room_hash).toMatch(/^[0-9a-f]{64}$/);
 expect(args.p_message).toEqual(message);expect(args).not.toHaveProperty("owner");expect(JSON.stringify(args)).not.toContain("example-session");
});
it("accepts existing authenticated storage accounts without a Toggl network request",async()=>{
 state.store={account:{toggl_user_id:11}};await POST(req({side:"b",ack:"00000000-0000-4000-8000-000000000001"}));expect(state.fetch).not.toHaveBeenCalled();expect(state.rpc).toHaveBeenCalledOnce();
});
it("rejects malformed encrypted messages before storage",async()=>{
 await expect(POST(req({side:"a",message:{id:"invalid",nonce:"bad",ciphertext:"plaintext"}}))).rejects.toMatchObject({status:400});expect(state.rpc).not.toHaveBeenCalled();
});
