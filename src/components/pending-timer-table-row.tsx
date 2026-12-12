"use client";
import * as React from "react";
import {Clock,Loader2,Tag as TagIcon} from "lucide-react";
import type {EntryVersion} from "@/lib/device-sync/model";
import type {Project,Tag} from "@/types";
import {formatDateInTimeZone,formatTimeInTimeZone} from "@/lib/timezone";
import {isEncryptedDescription} from "@/lib/ai-summary";
import {TableRow,TableCell} from "./ui/table";
import {ConflictChoice} from "./conflict-choice";

type Props={protectionId?:string;value:EntryVersion|null;projects:Project[];tags:Tag[];timeZone:string;fullscreen:boolean;label:string;busy:boolean;onUse?:()=>void;onDiscard?:()=>void;choiceDisabled?:boolean;conflict?:boolean;showSeconds?:boolean;grouped?:boolean;edge?:"first"|"last"|"only"};
/** Nine real cells match the tracker header, including its two leading controls. */
export function PendingTimerTableRow({protectionId,value,projects,tags,timeZone,fullscreen,label,busy,onUse,onDiscard,choiceDisabled,conflict=true,showSeconds=false,grouped=false,edge}:Props){
 const [now,setNow]=React.useState(Date.now);
 React.useEffect(()=>{if(!value||value.stop)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[value]);
 const project=projects.find(p=>p.id===value?.project_id);
 const description=value&&isEncryptedDescription(value.description)?"Encrypted description":value?.description||"No description";
 const seconds=value?Math.max(0,Math.floor(((value.stop?Date.parse(value.stop):now)-Date.parse(value.start))/1000)):0;
 const duration=[Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,"0")).join(":");
 const descriptionCell=<TableCell className="px-4 py-3 description-cell"><div className="truncate" title={description}>{description}</div>{label&&<p className="mt-1 text-xs text-muted-foreground">{label}</p>}</TableCell>;
 const projectCell=<TableCell className="px-4 py-3"><span className="flex items-center gap-2 whitespace-nowrap" style={{color:project?.color??"#6b7280"}}><span aria-hidden className="size-3 shrink-0 rounded-full bg-current"/>{project?.name??(value?.project_id==null?"No Project":"Project unavailable")}</span></TableCell>;
 const tagCell=<TableCell className="px-4 py-3 text-muted-foreground"><span className="flex items-center gap-2"><TagIcon className="size-4 shrink-0" aria-hidden/><span className="truncate">{value?.tag_ids.length?value.tag_ids.map(id=>tags.find(tag=>tag.id===id)?.name??"Unknown tag").join(", "):"No tags"}</span></span></TableCell>;
 return <TableRow data-local-timer-history={protectionId} data-pending-entry-id={value?.id} data-desktop-pending-timer-row data-conflict-edge={edge} className={`${conflict?"conflict-entry":""} hidden md:table-row hover:bg-muted/30`} aria-busy={busy||undefined}>
  <TableCell className="w-8 px-2">{busy&&<Loader2 aria-label="Saving timer" className="size-4 animate-spin text-primary"/>}</TableCell><TableCell className="w-10 px-2"/>
  <TableCell className="px-4 py-3 whitespace-nowrap text-muted-foreground">{value?formatDateInTimeZone(value.start,timeZone):""}</TableCell>
  {fullscreen?<>{projectCell}{descriptionCell}{tagCell}</>:<>{descriptionCell}{projectCell}{tagCell}</>}
  <TableCell className="px-4 py-3 whitespace-nowrap"><span className="flex items-center gap-2 text-muted-foreground"><Clock className="size-4" aria-hidden/>{value?`${formatTimeInTimeZone(value.start,timeZone,{compact:true,seconds:showSeconds})} - ${value.stop?formatTimeInTimeZone(value.stop,timeZone,{compact:true,seconds:showSeconds}):"Now"}`:""}</span></TableCell>
  <TableCell className="px-4 py-3 whitespace-nowrap tabular-nums">{duration}</TableCell>
  <TableCell className="px-4 py-3" data-desktop-recovery-actions>{onUse&&<ConflictChoice onDiscard={onDiscard} onChoose={onUse} busy={busy} disabled={choiceDisabled||!value} conflict={conflict} grouped={grouped}/>}</TableCell>
 </TableRow>;
}
