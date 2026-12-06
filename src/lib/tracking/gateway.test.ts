import {afterEach,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const mock=vi.hoisted(()=>({account:{toggl_user_id:17,timezone:'UTC',profile:{},storage_enabled:true},rpc:vi.fn(),claims:'authenticated'}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:mock.account,error:null})})})}),rpc:mock.rpc})}));
vi.mock('@/lib/auth/session',()=>({ownerSession:async()=>mock.claims}));
vi.mock('@/lib/auth/server',()=>({authContext:()=>({settings:{origin:'https://example.com'},supabase:{auth:{getClaims:vi.fn()}},finish:(response:Response)=>response})}));
import {trackingConfiguration,trackingRoute} from './runtime';
import {trackingFetch} from './gateway';
const config={url:'https://storage.example.com',key:'invented-test-key',ownerId:'00000000-0000-4000-8000-000000000081',trusted:true};
afterEach(()=>{mock.claims='authenticated';vi.clearAllMocks();});
it('saves a mutation with stable idempotency key and explicit owner',async()=>{
 mock.rpc.mockResolvedValue({data:{id:41,description:'Example 界'},error:null});
 const handler=trackingRoute(async(request:NextRequest)=> {void request;return (await trackingFetch('https://track.toggl.com/api/v9/workspaces/31/time_entries',{method:'POST',body:JSON.stringify({description:'Example 界',duration:0})}))!;});
 const request=new NextRequest('https://example.com/api/time-entries',{method:'POST',headers:{'x-deeplog-request-id':'00000000-0000-4000-8000-000000000091'}});
 const response=await trackingConfiguration.run(config,()=>handler(request));
 expect(await response.json()).toEqual({id:41,description:'Example 界'});
 expect(mock.rpc).toHaveBeenCalledWith('tracking_mutate',expect.objectContaining({p_owner:config.ownerId,p_workspace:31,p_operation:'create',p_key:'00000000-0000-4000-8000-000000000091:1'}));
});
it('denies unauthenticated browser access before invoking the route',async()=>{
 mock.claims='unauthenticated';const underlying=vi.fn(async(request:NextRequest)=>{void request;return Response.json({secret:'unreachable'});});
 const response=await trackingConfiguration.run({...config,trusted:false},()=>trackingRoute(underlying)(new NextRequest('https://example.com/api/tracking/status',{headers:{'x-deeplog-backend':'deeplog'}})));
 expect(response.status).toBe(401);expect(underlying).not.toHaveBeenCalled();expect((await response.json()).isSessionExpired).toBe(false);
});
it('auth provider outages preserve a recoverable session',async()=>{
 mock.claims='unavailable';const underlying=vi.fn(async(request:NextRequest)=>{void request;return Response.json({});});
 const response=await trackingConfiguration.run({...config,trusted:false},()=>trackingRoute(underlying)(new NextRequest('https://example.com/api/tracking/status',{headers:{'x-deeplog-backend':'deeplog'}})));
 expect(response.status).toBe(503);expect(underlying).not.toHaveBeenCalled();
});
it('rejects browser writes from another origin',async()=>{
 const underlying=vi.fn(async(request:NextRequest)=>{void request;return Response.json({});});const response=await trackingConfiguration.run({...config,trusted:false},()=>trackingRoute(underlying)(new NextRequest('https://example.com/api/time-entries',{method:'POST',headers:{origin:'https://other.example','x-deeplog-backend':'deeplog'}})));
 expect(response.status).toBe(403);expect(underlying).not.toHaveBeenCalled();
});
it('unsupported active operations never fall through to Toggl',async()=>{
 const response=await trackingConfiguration.run(config,()=>trackingRoute(async(request:NextRequest)=> {void request;return (await trackingFetch('https://track.toggl.com/api/v9/unsupported'))!;})(new NextRequest('https://example.com/api/time-entries')));
 expect(response.status).toBe(400);
});
it('captures the initial revision before a list query starts',async()=>{
 let handled=false;
 mock.rpc.mockImplementation(async()=>{expect(handled).toBe(false);return {data:'7',error:null};});
 const handler=trackingRoute(async(request:NextRequest)=>{void request;handled=true;return Response.json({timeEntries:[]});});
 const response=await trackingConfiguration.run(config,()=>handler(new NextRequest('https://example.com/api/time-entries')));
 expect(response.headers.get('x-deeplog-tracking-revision')).toBe('7');
 expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('tracking_revision',{p_owner:config.ownerId});
});
it('keeps list reads working without advertising push before the migration exists',async()=>{
 mock.rpc.mockResolvedValue({data:null,error:{code:'PGRST202'}});
 const handler=trackingRoute(async(request:NextRequest)=>{void request;return Response.json({timeEntries:[]});});
 const response=await trackingConfiguration.run(config,()=>handler(new NextRequest('https://example.com/api/time-entries')));
 expect(response.status).toBe(200);expect(response.headers.has('x-deeplog-tracking-revision')).toBe(false);
});
