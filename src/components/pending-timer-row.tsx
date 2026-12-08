"use client";
import * as React from "react";
import type { Project,Tag } from "@/types";
import type { EntryVersion } from "@/lib/device-sync/model";
import { formatTimeInTimeZone } from "@/lib/timezone";
import { isEncryptedDescription } from "@/lib/ai-summary";

export function PendingTimerRow({value,projects,tags=[],timeZone,label,onReview,showSeconds=false}:{value:EntryVersion|null;projects:Project[];tags?:Tag[];timeZone:string;label:string;onReview?:()=>void;showSeconds?:boolean}) {
  const [now,setNow]=React.useState(Date.now);
  React.useEffect(()=>{if(!value||value.stop)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[value]);
  if(!value)return <div className="px-4 py-4 text-sm text-muted-foreground">Pending deletion · {label}</div>;
  const project=projects.find(project=>project.id===value.project_id),color=project?.color??"#6b7280";
  const seconds=Math.max(0,Math.floor(((value.stop?Date.parse(value.stop):now)-Date.parse(value.start))/1000));
  const duration=`${Math.floor(seconds/3600)}:${String(Math.floor(seconds/60)%60).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;
  const description=isEncryptedDescription(value.description)?"Encrypted description":value.description||"No description";
  const contents=<>
    <span aria-hidden className="size-2.5 shrink-0 rounded-full sm:size-3" style={{backgroundColor:color}}/>
    <span className="min-w-0 flex-1 text-left"><span className="block truncate text-base font-semibold sm:text-sm" style={{color}}>{project?.name??(value.project_id===null?"No Project":"Project unavailable")}</span><span className="mt-1 line-clamp-2 block break-words text-base leading-6 sm:text-lg sm:leading-7">{description}</span>{value.tag_ids.length>0&&<span className="mt-1 flex flex-wrap gap-1">{value.tag_ids.map(id=><span key={id} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{tags.find(tag=>tag.id===id)?.name??"Unknown tag"}</span>)}</span>}{label&&<span className="mt-2 inline-flex rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">{label}</span>}</span>
    <span className="shrink-0 text-right sm:min-w-[156px]"><span className="block font-mono text-base tabular-nums sm:text-xl">{duration}</span><span className="mt-1 block whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatTimeInTimeZone(value.start,timeZone,{seconds:showSeconds})} – {value.stop?formatTimeInTimeZone(value.stop,timeZone,{seconds:showSeconds}):"Running"}</span><span className="mt-1 block text-xs text-muted-foreground">{new Intl.DateTimeFormat("en",{timeZone,month:"short",day:"numeric"}).format(new Date(value.start))}</span></span>
  </>;
  const classes="transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring flex min-h-[104px] w-full items-center gap-3 px-4 py-4 sm:min-h-[132px] sm:gap-5 sm:px-5 sm:py-5";
  return onReview?<button type="button" className={classes} aria-label={`Review local timer: ${description}`} onClick={onReview}>{contents}</button>:<div className={classes}>{contents}</div>;
}
