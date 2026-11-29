/** Compare source-representable fields without discarding DeepLog's milliseconds. */
export function remoteBody(job,snapshot=job.desired){
 if(job.kind!=="entry")return {...snapshot,...(job.kind==="project"?{color:snapshot.color??"#6b7280",active:snapshot.active??true,is_private:snapshot.is_private??true}:{}),workspace_id:job.workspace};
 const map=(kind,id)=>{if(id==null)return null;const value=job[kind]?.[String(id)];if(value==null)throw Error("unresolved_reference");return value;};
 return {description:snapshot.description??"",start:snapshot.start,stop:snapshot.stop??null,
 duration:snapshot.stop?Math.floor((snapshot.duration_ms??(Date.parse(snapshot.stop)-Date.parse(snapshot.start)))/1000):-Math.floor(Date.parse(snapshot.start)/1000),
 project_id:map("projects",snapshot.project_id??snapshot.pid),task_id:snapshot.task_id??null,
 tag_ids:(snapshot.tag_ids??[]).map(id=>map("tags",id)),billable:snapshot.billable??false,workspace_id:job.workspace,created_with:"DeepLog"};
}
export function sameEntry(actual,expected){
 const second=value=>value==null?null:Math.floor(Date.parse(value)/1000);
 const sorted=values=>[...(values??[])].map(Number).sort((a,b)=>a-b).join(",");
 return actual&&actual.description===expected.description&&second(actual.start)===second(expected.start)&&second(actual.stop)===second(expected.stop)
 &&(actual.project_id??actual.pid??null)===(expected.project_id??null)&&(actual.task_id??null)===(expected.task_id??null)
 &&Boolean(actual.billable)===Boolean(expected.billable)&&sorted(actual.tag_ids)===sorted(expected.tag_ids);
}
/** Dispatch exactly once. Exceptions after dispatch require review, never write replay. */
export async function synchronize(job,{request,rpc}){
 const finish=(state,error=null,remote=null)=>rpc("tracking_sync_finish",{p_id:job.id,p_lease:job.lease,p_state:state,p_error:error,p_remote:remote});
 let dispatched=false;
 try{
  const desired=remoteBody(job);
  if(job.kind==="entry"&&job.operation!=="create"){
   if(!job.remote_id)return finish("attention","missing_remote_identity");
   const current=await request(`/api/v9/me/time_entries/${job.remote_id}`);
   if(current.status===404&&job.operation==="delete")return finish("done");
   if(!current.ok)return finish(current.status===401?"attention":"retry",current.status===401?"session_expired":"source_read_failed");
   const actual=await current.json();
   if(job.operation==="update"&&sameEntry(actual,desired))return finish("done",null,actual);
   if(!sameEntry(actual,remoteBody(job,job.before)))return finish("attention","source_changed");
  }
  if(!await rpc("tracking_sync_dispatch",{p_id:job.id,p_lease:job.lease}))return;
  dispatched=true;
  const type=job.kind==="entry"?"time_entries":job.kind==="project"?"projects":"tags";
  const endpoint=`/api/v9/workspaces/${job.workspace}/${type}`+(job.operation==="create"?"":`/${job.remote_id}`);
  const method=job.operation==="create"?"POST":job.operation==="delete"?"DELETE":"PUT";
  const response=await request(endpoint,{method,...(method!=="DELETE"?{body:JSON.stringify(desired)}:{})});
  if(!response.ok)return finish("attention",response.status===401?"session_expired":response.status===429?"source_rate_limited":response.status===402?"source_quota_or_payment":"source_write_rejected");
  const remote=method==="DELETE"?null:await response.json();
  if(job.kind==="entry"&&method!=="DELETE"&&!sameEntry(remote,desired))return finish("attention","source_fields_differ",remote);
  if(job.kind!=="entry"&&remote?.name!==desired.name)return finish("attention","source_fields_differ",remote);
  return finish("done",null,remote);
 }catch{
  return finish(dispatched?"attention":"retry",dispatched?"acknowledgement_unknown":"source_read_failed");
 }
}
