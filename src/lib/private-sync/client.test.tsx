// @vitest-environment jsdom
import {webcrypto} from "node:crypto";
import {afterEach,beforeEach,it,expect,vi} from "vitest";
import {beginPairing,joinPairing,readPairing,startPrivateSync} from "./client";
import {pairingCode,type SealedMessage} from "./crypto";
import {getRecentTimers,replaceRecentTimers} from "../recent-timers-cache";
const fetcher=vi.hoisted(()=>vi.fn());vi.mock("../api-fetch",()=>({apiFetch:fetcher}));
const account="11:22",sample={id:1,description:"Example peer activity",projectId:2,tagIds:[],usageCount:5};
let stop:(()=>void)|undefined;
beforeEach(()=>{
 vi.stubGlobal("crypto",webcrypto);localStorage.clear();sessionStorage.clear();fetcher.mockReset();
 Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(_name:string,work:()=>unknown)=>work()}});
 Object.defineProperty(navigator,"onLine",{configurable:true,value:true});Object.defineProperty(document,"visibilityState",{configurable:true,value:"visible"});
});
afterEach(()=>{stop?.();stop=undefined;vi.unstubAllGlobals();});
it("transfers a history between separately stored peers using only ciphertext and acknowledges after persistence",async()=>{
 localStorage.setItem("deeplog_recent_active_account",account);replaceRecentTimers([sample]);
 const left=await beginPairing(account);let leftMessage:SealedMessage|undefined;
 fetcher.mockImplementation(async(_url:string,init:RequestInit)=>{const body=JSON.parse(String(init.body));leftMessage=body.message;return Response.json({message:null,outgoing:leftMessage?{id:leftMessage.id,acknowledged:false}:null});});
 stop=startPrivateSync(account,left);
 await vi.waitFor(()=>expect(leftMessage).toBeTruthy(),{timeout:2000});stop();stop=undefined;
 for(const call of fetcher.mock.calls){expect(String(call[1].body)).not.toContain(sample.description);expect(JSON.stringify(call[1])).not.toContain(left.secret);expect(call[0]).toBe("/api/tracking/private-relay");}
 localStorage.clear();localStorage.setItem("deeplog_recent_active_account",account);replaceRecentTimers([]);
 await joinPairing(account,pairingCode(left));const right=readPairing(account)!;let acknowledged=false;
 fetcher.mockReset().mockImplementation(async(_url:string,init:RequestInit)=>{
  const body=JSON.parse(String(init.body));if(body.ack===leftMessage!.id){expect(getRecentTimers()).toEqual([sample]);acknowledged=true;}
  return Response.json({message:acknowledged?null:leftMessage,outgoing:body.message?{id:body.message.id,acknowledged:false}:null});
 });
 stop=startPrivateSync(account,right);
 await vi.waitFor(()=>expect(acknowledged).toBe(true),{timeout:2000});expect(getRecentTimers()).toEqual([sample]);
 expect(fetcher.mock.calls.every(call=>!String(call[1].body).includes(sample.description))).toBe(true);
});
it("rejects pairing under another tracking account without replacing local suggestions",async()=>{
 const pair=await beginPairing(account);replaceRecentTimers([sample]);
 await expect(joinPairing("33:44",pairingCode(pair))).rejects.toThrow("same Toggl account");expect(getRecentTimers()).toEqual([sample]);
});

it("offers expired history again only after reopening or an explicit sync",async()=>{
 localStorage.setItem("deeplog_recent_active_account",account);replaceRecentTimers([sample]);
 const pair=await beginPairing(account);let offered:SealedMessage|undefined;
 fetcher.mockImplementation(async(_url:string,init:RequestInit)=>{offered=JSON.parse(String(init.body)).message;return Response.json({message:null,outgoing:offered?{id:offered.id,acknowledged:false}:null});});
 stop=startPrivateSync(account,pair);await vi.waitFor(()=>expect(offered).toBeTruthy());stop();stop=undefined;
 const wireKey=`deeplog_private_recent_v1:${account}:wire`,old=JSON.parse(localStorage.getItem(wireKey)!);
 localStorage.setItem(wireKey,JSON.stringify({...old,createdAt:Date.now()-86400001}));offered=undefined;
 stop=startPrivateSync(account,pair);await vi.waitFor(()=>expect(offered).toBeTruthy());expect(offered!.id).not.toBe(old.message.id);
});
