import {messages} from "./card.mjs";

let provider;
function base64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
}
async function bearer(env) {
  const now = Math.floor(Date.now()/1000);
  if (provider && provider.until > now && provider.key === env.APNS_KEY_ID) return provider.value;
  const encode = value => base64(new TextEncoder().encode(JSON.stringify(value)));
  const input = encode({alg:"ES256", kid:env.APNS_KEY_ID})+"."+encode({iss:env.APNS_TEAM_ID,iat:now});
  const bytes = Uint8Array.from(atob(env.APNS_PRIVATE_KEY.replace(/-----[^-]+-----|\s/g,"")),c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8",bytes,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,new TextEncoder().encode(input));
  provider={value:input+"."+base64(new Uint8Array(signature)),key:env.APNS_KEY_ID,until:now+2700};
  return provider.value;
}

export function requestFor(job,topic) {
  if (!/^[0-9a-f]{64,200}$/.test(job.token)) throw Error("Invalid registration");
  if (job.visible && !Object.hasOwn(messages,job.reason)) throw Error("Unapproved alert");
  return {
    url:"https://"+(job.sandbox?"api.sandbox":"api")+".push.apple.com/3/device/"+job.token,
    headers:{"apns-topic":topic,"apns-push-type":job.visible?"alert":"background",
      "apns-priority":job.visible?"10":"5","apns-collapse-id":"pendant-"+job.reason,
      "apns-expiration":String(Math.floor(Date.now()/1000)+300)},
    body:JSON.stringify(job.visible ? {aps:{alert:{title:"Pendant",body:messages[job.reason]},sound:"default"}} :
      {aps:{"content-available":1},pendantWake:job.reason})
  };
}

export async function check(env, send=fetch) {
  const ready=Boolean(env.APNS_TOPIC && env.APNS_PRIVATE_KEY && env.APNS_TEAM_ID && env.APNS_KEY_ID);
  const endpoint=new URL("/rest/v1/rpc/pendant_dispatch",env.HEALTH_URL);
  if(endpoint.protocol!=="https:" || !env.DISPATCH_SECRET || !env.PUBLISHABLE_KEY) throw Error("Watch configuration incomplete");
  async function rpc(extra={}) {
    const r=await send(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"content-type":"application/json",apikey:env.PUBLISHABLE_KEY},
      body:JSON.stringify({secret:env.DISPATCH_SECRET,ready,...extra})});
    if(!r.ok) throw Error("Health check failed: "+r.status);
    return r.json();
  }
  const job=await rpc();
  if(!job || !ready) return;
  let outcome="failed";
  try {
    const {url,headers,body}=requestFor(job,env.APNS_TOPIC);
    headers.authorization="bearer "+await bearer(env);
    const result=await send(url,{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10000)});
    if(result.ok) outcome="accepted";
    else if(result.status===410) outcome="unregistered";
    else if(result.status===403) provider=null;
  } finally {await rpc({ticket:job.ticket,outcome});}
  if(outcome==="failed") throw Error("Apple delivery failed");
}
export default {async scheduled(_event,env){await check(env);}};
