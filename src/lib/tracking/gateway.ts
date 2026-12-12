import { trackingStore, trackingRequest } from "./runtime";
/** Compatibility transport for existing route handlers; private storage remains authoritative. */
export async function trackingFetch(input:string|URL|Request,init?:RequestInit,expectedFields?:object):Promise<Response|null>{
 const url=new URL(input instanceof Request?input.url:String(input));
 if(!["track.toggl.com","api.track.toggl.com"].includes(url.hostname))return null;
 const store=await trackingStore();if(!store)return null;
 const method=(init?.method??(input instanceof Request?input.method:"GET")).toUpperCase();
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","x-deeplog-storage":"supabase"}});
 if(method==="GET"&&url.pathname==="/api/v9/me")return json({...store.account.profile,id:store.account.toggl_user_id,timezone:store.account.timezone});
 if(method==="GET"&&url.pathname==="/api/v9/workspaces")return json((await store.rows("tracking_workspaces",q=>q.order("source_id"))).map((w)=>({...w.payload,id:w.source_id,name:w.name,organization_id:w.organization_id})));
 const metadata=url.pathname.match(/^\/api\/v9\/workspaces\/(\d+)\/(projects|tags)$/);
 if(metadata&&method==="GET"){
  const kind=metadata[2],page=Math.max(1,Number(url.searchParams.get("page")??1)),limit=Math.min(1000,Math.max(1,Number(url.searchParams.get("per_page")??200)));
  const rows=await store.rows(kind==="projects"?"tracking_projects":"tracking_tags",q=>{
   q=q.eq("workspace_source_id",Number(metadata[1])).order("source_id");
   if(kind==="projects"&&url.searchParams.get("active")!=="both")q=q.eq("active",true);
   return q.range((page-1)*limit,page*limit-1);
  });
  return json(rows.map((row)=>{const{deeplog_native,remote_id,...payload}=row.payload;void deeplog_native;void remote_id;return {...payload,id:row.source_id,name:row.name,workspace_id:row.workspace_source_id,wid:row.workspace_source_id,...(kind==="projects"?{color:row.color,active:row.active}:{})};}));
 }
 if(method==="POST"&&/^\/analytics\/api\/organizations\/\d+\/query$/.test(url.pathname))return json(await store.rpc("tracking_analytics",{p_query:JSON.parse(String(init?.body??"{}"))}));
 const single=url.pathname.match(/^\/api\/v9\/me\/time_entries\/(\d+|current)$/);
 if(single&&method==="GET"){
  const rows=await store.entries(q=>single[1]==="current"?q.is("stop_time",null).order("start_time",{ascending:false}).limit(1):q.eq("legacy_id",Number(single[1])).limit(1));
  return rows.length?json(rows[0]):single[1]==="current"?json(null):json({error:"Entry not found"},404);
 }
 if(method==="GET"&&url.pathname==="/api/v9/me/time_entries"){
  const rows=await store.entries(q=>{
   const from=url.searchParams.get("start_date"),to=url.searchParams.get("end_date"),since=url.searchParams.get("since");
   if(from)q=q.gte("start_time",from);if(to)q=q.lte("start_time",to);if(since)q=q.gte("updated_at",new Date(Number(since)*1000).toISOString());
   return q.order("start_time",{ascending:false}).order("legacy_id",{ascending:false}).limit(1000);
  });return json(rows);
 }
 const entry=url.pathname.match(/^\/api\/v9\/workspaces\/(\d+)\/time_entries(?:\/(\d+)(\/stop)?)?$/);
 if(["POST","PUT","PATCH","DELETE"].includes(method)&&(entry||metadata)){
  const scope=trackingRequest.getStore()!;const body=method==="DELETE"?{}:JSON.parse(String(init?.body??"{}"));
  if(entry){
   if(expectedFields)body._deeplog_fields=expectedFields;
   const device=scope.request.headers.get("x-deeplog-device-id");
   const protection=scope.request.headers.get("x-deeplog-protection-id");
   if(device)body._deeplog_device=device;
   if(protection)body._deeplog_protection=protection;
   const writer=scope.request.headers.get("x-deeplog-writer-id");
   const sequence=Number(scope.request.headers.get("x-deeplog-operation-sequence"));
   if(writer&&/^[0-9a-f-]{36}$/i.test(writer)&&Number.isSafeInteger(sequence)&&sequence>0){body._deeplog_writer=writer;body._deeplog_sequence=sequence;}
  }
  const kind=entry?"entry":metadata![2]==="projects"?"project":"tag";
  const operation=entry?.[3]?"stop":method==="POST"?"create":method==="DELETE"?"delete":"update";
  const result=await store.rpc("tracking_mutate",{p_kind:kind,p_operation:operation,p_id:entry?.[2]?Number(entry[2]):null,p_workspace:Number((entry??metadata)![1]),p_body:body,p_key:`${scope.key}:${++scope.mutation}`});
  return method==="DELETE"?new Response(null,{status:204,headers:{"x-deeplog-storage":"supabase"}}):json(result);
 }
 return json({error:"This operation is not supported by DeepLog storage."},400);
}
