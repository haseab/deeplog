"use client";
import { useEffect,useReducer } from "react";
import { getRecentTimers,replaceRecentTimers } from "@/lib/recent-timers-cache";
import { acceptPendingPairing,PAIR_EVENT,readPairing,startPrivateSync,STATUS_EVENT } from "@/lib/private-sync/client";
/** Recents remain local unless two devices are explicitly paired. Never upload plaintext. */
export function useRecentTimerSync(account:string){
 const [revision,refresh]=useReducer(n=>n+1,0);
 useEffect(()=>{const changed=(event:Event)=>{if(event instanceof StorageEvent&&event.key&&!event.key.endsWith(":pair"))return;refresh();};window.addEventListener(PAIR_EVENT,changed);window.addEventListener("storage",changed);return()=>{window.removeEventListener(PAIR_EVENT,changed);window.removeEventListener("storage",changed);};},[]);
 useEffect(()=>{
  if(!account)return;
  const legacy=!localStorage.getItem("deeplog_recent_active_account")?getRecentTimers():[];
  localStorage.setItem("deeplog_recent_active_account",account);if(legacy.length)replaceRecentTimers(legacy);
  window.dispatchEvent(new Event(STATUS_EVENT));
  const stop=startPrivateSync(account,readPairing(account));
  void acceptPendingPairing(account).catch(()=>{/* Settings retains a manual pairing-code option. */});
  return stop;
 },[account,revision]);
}
