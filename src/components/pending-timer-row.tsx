"use client";
import * as React from "react";
import type { Project } from "@/types";
import type { EntryVersion } from "@/lib/device-sync/model";
import { formatTimeInTimeZone } from "@/lib/timezone";
import { isEncryptedDescription } from "@/lib/ai-summary";

export function PendingTimerRow({value,projects,timeZone,label,onReview}:{value:EntryVersion|null;projects:Project[];timeZone:string;label:string;onReview?:()=>void}) {
  const [now,setNow]=React.useState(Date.now);
  React.useEffect(()=>{if(!value||value.stop)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[value]);
  if(!value)return <div className="px-4 py-4 text-sm text-muted-foreground">Pending deletion · {label}</div>;
  const project=projects.find(project=>project.id===value.project_id),color=project?.color??"#6b7280";
  const seconds=Math.max(0,Math.floor(((value.stop?Date.parse(value.stop):now)-Date.parse(value.start))/1000));
  const duration=`${Math.floor(seconds/3600)}:${String(Math.floor(seconds/60)%60).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
  const description=isEncryptedDescription(value.description)?"Encrypted description":value.description||"No description";
  const contents=<>
    <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:color}}/>
    <span className="min-w-0 flex-1 text-left"><span className="block truncate text-base font-semibold" style={{color}}>{project?.name??(value.project_id===null?"No Project":"Project unavailable")}</span><span className="mt-1 line-clamp-2 block break-words text-base leading-6">{description}</span><span className="mt-1 block text-xs text-amber-600 dark:text-amber-400">{label}</span></span>
    <span className="shrink-0 text-right"><span className="block font-mono text-base tabular-nums">{duration}</span><span className="mt-1 block whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatTimeInTimeZone(value.start,timeZone)} – {value.stop?formatTimeInTimeZone(value.stop,timeZone):"Running"}</span><span className="mt-1 block text-xs text-muted-foreground">{new Intl.DateTimeFormat("en",{timeZone,month:"short",day:"numeric"}).format(new Date(value.start))}</span></span>
  </>;
  const classes="flex min-h-[104px] w-full items-center gap-3 px-4 py-4";
  return onReview?<button type="button" className={classes} aria-label={`Review local timer: ${description}`} onClick={onReview}>{contents}</button>:<div className={classes}>{contents}</div>;
}
