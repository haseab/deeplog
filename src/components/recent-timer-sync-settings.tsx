"use client";
import {useEffect,useReducer,useState} from "react";
import {QRCodeSVG} from "qrcode.react";
import {ShieldCheck,Copy,RefreshCw,Link2,Unlink} from "lucide-react";
import {Button} from "./ui/button";
import {Switch} from "./ui/switch";
import {apiFetch} from "@/lib/api-fetch";
import {getRecentTimers} from "@/lib/recent-timers-cache";
import {beginPairing,disconnectPairing,joinPairing,PAIR_EVENT,readPairing,readStatus,sharingLink,STATUS_EVENT} from "@/lib/private-sync/client";
import {pairingCode} from "@/lib/private-sync/crypto";
export function RecentTimerSyncSettings(){
 const [account,setAccount]=useState(""),[,refresh]=useReducer(n=>n+1,0);
 const [showPair,setShowPair]=useState(false),[code,setCode]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[copied,setCopied]=useState(false),[confirmRemoval,setConfirmRemoval]=useState(false),[removed,setRemoved]=useState(false);
 useEffect(()=>{const update=()=>{setAccount(localStorage.getItem("deeplog_recent_active_account")||"");refresh();};update();window.addEventListener(PAIR_EVENT,update);window.addEventListener(STATUS_EVENT,update);window.addEventListener("storage",update);return()=>{window.removeEventListener(PAIR_EVENT,update);window.removeEventListener(STATUS_EVENT,update);window.removeEventListener("storage",update);};},[]);
 const pair=account?readPairing(account):null,status=account?readStatus(account):{state:"off" as const};
 useEffect(()=>{if(status.deliveredAt||status.receivedAt)setShowPair(false);},[status.deliveredAt,status.receivedAt]);
 const run=async(work:()=>Promise<void>)=>{setBusy(true);setError("");try{await work();}catch(e){setError(e instanceof Error?e.message:"Could not update private sync.");}finally{setBusy(false);}};
 const copy=async(value:string)=>{await navigator.clipboard.writeText(value);setCopied(true);};
 const enabled=!!pair;
 return <section className="space-y-6" aria-label="Private device sync">
  <header><h3 className="text-lg font-semibold tracking-tight">Private device sync</h3><p className="mt-1 text-sm leading-6 text-muted-foreground">Share recent timers directly between your devices through an encrypted, temporary mailbox.</p></header>
  <div className="flex items-start gap-3 rounded-2xl border bg-muted/20 p-4">
   <ShieldCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary"/>
   <div className="min-w-0 flex-1"><label htmlFor="private-recent-sync" className="text-sm font-medium">Private device sync</label><p className="mt-1 text-xs leading-5 text-muted-foreground">{enabled?"Paired with one other device. Your devices hold the readable history.":"Off. Recent timers stay on this device."}</p></div>
   <Switch id="private-recent-sync" aria-label="Private device sync" checked={enabled} disabled={busy||!account} onCheckedChange={value=>void run(async()=>{if(value){await beginPairing(account);setShowPair(true);}else{await disconnectPairing(account);setShowPair(false);}})}/>
  </div>
  {!account&&<p className="text-sm text-muted-foreground">Connect your tracking account before pairing a device.</p>}
  {(error||(!enabled&&status.state==="error"))&&<p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error||status.message}</p>}
  {enabled&&<div className="space-y-4">
   <div role="status"><p className="text-sm font-medium">{status.state==="synced"?"History exchanged privately":status.state==="error"?"Sync needs attention":"Waiting for your other device"}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{status.message||`${getRecentTimers().length.toLocaleString()} recent timers available on this device.`}</p>{status.receivedAt&&<p className="mt-1 text-xs text-muted-foreground">Last received {new Date(status.receivedAt).toLocaleString()}</p>}</div>
   <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>window.dispatchEvent(new Event("deeplog-private-sync-now"))}><RefreshCw aria-hidden="true" className="size-3.5"/>Sync now</Button>{!status.receivedAt&&!status.deliveredAt&&<Button variant="outline" size="sm" onClick={()=>setShowPair(value=>!value)}><Link2 aria-hidden="true" className="size-3.5"/>{showPair?"Hide pairing":"Show pairing"}</Button>}<Button variant="ghost" size="sm" disabled={busy} onClick={()=>void run(async()=>{await disconnectPairing(account);setShowPair(false);})}><Unlink aria-hidden="true" className="size-3.5"/>Disconnect</Button></div>
   {showPair&&pair&&<div className="space-y-4 rounded-2xl border p-4">
    <div><h4 className="text-sm font-medium">Connect your other device</h4><p className="mt-1 text-xs leading-5 text-muted-foreground">Scan this QR with your phone, then open DeepLog with the same Toggl account and workspace. Or paste the pairing code in Device sync on the other device. Pair one computer and one phone.</p></div>
    <div className="mx-auto w-fit rounded-xl bg-white p-4"><QRCodeSVG value={sharingLink(pair)} size={192} level="M" title="Private device pairing QR code"/></div>
    <p className="text-xs leading-5 text-muted-foreground">The pairing secret stays in the link’s fragment and on your devices. Treat this code like a password; anyone with it can join the pair.</p>
    <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={()=>void run(()=>copy(pairingCode(pair)))}><Copy aria-hidden="true" className="size-3.5"/>Copy code</Button><Button variant="ghost" size="sm" onClick={()=>void run(()=>copy(sharingLink(pair)))}>Copy pairing link</Button>{copied&&<span role="status" className="self-center text-xs text-muted-foreground">Copied</span>}</div>
   </div>}
  </div>}
  {!enabled&&account&&<form className="space-y-3" onSubmit={event=>{event.preventDefault();void run(async()=>{await joinPairing(account,code);setCode("");});}}>
   <label className="block text-sm font-medium" htmlFor="private-pairing-code">Join an existing pair</label>
   <input id="private-pairing-code" aria-label="Pairing code" type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={event=>setCode(event.target.value)} placeholder="Paste a pairing code or link" className="h-11 w-full rounded-xl border bg-background px-3 text-sm"/>
   <Button type="submit" variant="outline" disabled={busy||!code.trim()}>Pair this device</Button>
  </form>}
  <div className="space-y-2 text-xs leading-5 text-muted-foreground"><p>Only encrypted messages enter the relay. They expire after 24 hours and their contents are removed as soon as the other device acknowledges them. Expired rows are purged every 15 minutes.</p><p>Your devices keep full local copies for offline suggestions. If the other device stays offline past expiry, open the sending device again to exchange history. Disconnecting keeps local timers.</p></div>
  <details className="border-t pt-4"><summary className="cursor-pointer text-sm text-muted-foreground">Earlier cloud-sync copies</summary><div className="space-y-3 pt-3"><p className="text-xs leading-5 text-muted-foreground">Private sync replaces future plain account-sync uploads in this version. It does not erase earlier cloud copies. Update every device before removing those copies. This removal requires your DeepLog sign-in and leaves local timers intact.</p>{removed?<p role="status" className="text-xs text-muted-foreground">Earlier cloud copy removed.</p>:<Button variant="outline" size="sm" disabled={busy} onClick={()=>{if(!confirmRemoval){setConfirmRemoval(true);return;}void run(async()=>{const response=await apiFetch("/api/tracking/recent-timers",{method:"DELETE",headers:{"x-deeplog-backend":"deeplog"}});if(!response.ok)throw Error("Sign in to DeepLog to remove the earlier cloud copy.");setRemoved(true);});}}>{confirmRemoval?"Confirm removal of cloud copy":"Remove earlier cloud copy"}</Button>}</div></details>
 </section>;
}
