import { createHash, createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { trackingRoute, trackingStore, trackingConfiguration, TrackingError } from "@/lib/tracking/runtime";
import { togglFetch } from "@/lib/toggl-fetch";
import { UUID } from "@/lib/private-sync/crypto";
const buckets=new Map<string,{at:number;count:number}>();
export const POST=trackingRoute(async(request:Request)=>{
 const cap=request.headers.get("x-deeplog-peer-capability");
 if(!cap||!/^[A-Za-z0-9_-]{43}$/.test(cap))return Response.json({error:"Pair this device before syncing.",code:"PRIVATE_PAIR_REQUIRED"},{status:401});
 const config=trackingConfiguration.getStore();
 const url=config?.url??process.env.SUPABASE_URL,key=config?.key??process.env.SUPABASE_SECRET_KEY;
 if(!url||!key)throw new TrackingError("Private device sync is not configured.",503);
 const text=await request.text();if(text.length>1_800_000)throw new TrackingError("Encrypted message is too large.",413);
 let body;try{body=JSON.parse(text);}catch{throw new TrackingError("Invalid relay request.",400);}
 if(!body||!["a","b"].includes(body.side)||(body.ack!==undefined&&!UUID.test(body.ack))||(body.forget!==undefined&&typeof body.forget!=="boolean"))throw new TrackingError("Invalid relay request.",400);
 if(body.message&&(!UUID.test(body.message.id)||!/^[A-Za-z0-9_-]{16}$/.test(body.message.nonce)||typeof body.message.ciphertext!=="string"||body.message.ciphertext.length>1_600_024||!/^[A-Za-z0-9_-]{22,}$/.test(body.message.ciphertext)))throw new TrackingError("Invalid encrypted message.",400);
 const store=await trackingStore();let user=store?.account.toggl_user_id;
 if(!user){
  const token=request.headers.get("x-toggl-session-token");
  if(!token||token==="deeplog-storage"||token.length>4096)return Response.json({error:"Connect your Toggl account to sync.",code:"TOGGL_RECONNECT_REQUIRED"},{status:401});
  const verified=await togglFetch("https://track.toggl.com/api/v9/me",{headers:{Authorization:`Bearer ${token}`,Accept:"application/json"}});
  if(!verified.ok)return Response.json({error:"Your Toggl session could not be verified.",code:"TOGGL_RECONNECT_REQUIRED"},{status:verified.status===401?401:503});
  user=(await verified.json()).id;
 }
 if(!Number.isSafeInteger(user)||Number(user)<=0)return Response.json({error:"Your tracking account could not be verified.",code:"TOGGL_RECONNECT_REQUIRED"},{status:401});
 const owner=createHmac("sha256",key).update(`private-peer-v1:${user}`).digest("hex");
 const now=Date.now(),bucket=buckets.get(owner);
 if(bucket&&now-bucket.at<60000&&bucket.count>=60)return Response.json({error:"Please wait before syncing again."},{status:429,headers:{"Retry-After":"60","Cache-Control":"no-store"}});
 buckets.set(owner,bucket&&now-bucket.at<60000?{...bucket,count:bucket.count+1}:{at:now,count:1});
 if(buckets.size>2000)for(const [id,b]of buckets)if(now-b.at>=60000)buckets.delete(id);
 const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await client.rpc("tracking_private_peer_exchange",{p_owner_hash:owner,p_room_hash:createHash("sha256").update(cap).digest("hex"),p_side:body.side,p_message:body.message??null,p_ack:body.ack??null,p_forget:body.forget??false});
 if(error)throw new TrackingError("Private relay is temporarily unavailable.",503);
 return Response.json(data,{headers:{"Cache-Control":"private, no-store"}});
});
