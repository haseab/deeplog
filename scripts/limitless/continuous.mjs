import {createHash} from "node:crypto";

export const SAMPLE_RATE=16000, WINDOW_SECONDS=90, OVERLAP_SECONDS=10;
const samples=seconds=>Math.round(seconds*SAMPLE_RATE);
const token=word=>word.toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]/gu,"");

// Delete text only when source audio really overlaps and a substantial exact
// suffix/prefix agrees. Without word timing, disagreement stays visible.
export function reconcileOverlap(previous,next,{overlapSeconds=0}={}) {
  const left=previous.trim(),right=next.trim();
  if(!overlapSeconds||!left||!right)return {text:right,matchedWords:0,needsReview:Boolean(overlapSeconds&&left&&!right)};
  const a=left.split(/\s+/u),b=right.split(/\s+/u);
  const limit=Math.min(a.length,b.length,Math.ceil(overlapSeconds*5));
  const matches=[];
  for(let n=3;n<=limit;n++) {
    const words=a.slice(-n).map(token);
    if(words.every((w,i)=>w&&w===token(b[i])) && new Set(words).size>=3)matches.push(n);
  }
  // Repetitive anchors are ambiguous; preserve both hypotheses for inspection.
  if(matches.length!==1)return {text:right,matchedWords:0,needsReview:true};
  const n=matches[0];
  return {text:b.slice(n).join(" "),matchedWords:n,needsReview:false};
}

export function continuous(a,b) {
  if(!a||!b||a.run!==b.run||a.session!==b.session)return false;
  if(a.chunkId===b.chunkId) {if(a.toSample!==b.fromSample)return false;}
  else if(a.lastPage+1!==b.firstPage||a.toSample!==a.chunkSamples||b.fromSample!==0)return false;
  return Math.abs(b.startMs-(a.startMs+a.pcm.length/2/SAMPLE_RATE*1000))<=1000;
}

function sliceBlocks(blocks,start,end) {
  const spans=[];let offset=0;
  for(const b of blocks) {
    const size=b.pcm.length/2,from=Math.max(0,start-offset),to=Math.min(size,end-offset);
    if(to>from)spans.push({chunkId:b.chunkId,fromSample:b.fromSample+from,toSample:b.fromSample+to,
      startMs:b.startMs+from/SAMPLE_RATE*1000,endMs:b.startMs+to/SAMPLE_RATE*1000});
    offset+=size;if(offset>=end)break;
  }
  return spans;
}

export function planWindow(blocks,{cursor=null,previous=null,now=Date.now(),force=false,gapBefore=false,model="gpt-transcribe"}={}) {
  if(!blocks.length)return null;
  let available=blocks;
  if(cursor) {
    const index=blocks.findIndex(b=>b.chunkId===cursor.chunkId&&b.fromSample<=cursor.sample&&b.toSample>cursor.sample);
    if(index<0)throw new Error("cursor_audio_missing");
    available=blocks.slice(index);
    const first=available[0],cut=cursor.sample-first.fromSample;
    available=[{...first,fromSample:cursor.sample,startMs:first.startMs+cut/SAMPLE_RATE*1000,pcm:first.pcm.subarray(cut*2)},...available.slice(1)];
  }
  const group=[available[0]];
  for(const b of available.slice(1)) {if(!continuous(group.at(-1),b))break;group.push(b);}
  const count=group.reduce((n,b)=>n+b.pcm.length/2,0),full=count>=samples(WINDOW_SECONDS);
  const last=group.at(-1),boundary=group.length<available.length;
  const idle=now-last.uploadedAt>=30000;
  if(!full&&boundary&&!force&&last.lastPage+1<available[group.length].firstPage&&now-available[group.length].uploadedAt<30000)
    return {waiting:true,reason:"missing_pages"};
  if(!full&&!force&&!boundary&&!idle)return {waiting:true,reason:"accumulating_audio"};
  const length=Math.min(count,samples(WINDOW_SECONDS));
  const hasNew=length>(previous?samples(OVERLAP_SECONDS):0);
  const final=!full&&(force||boundary||idle);
  const advance=final?length:length-samples(OVERLAP_SECONDS);
  const sourceSpans=sliceBlocks(group,0,length),consumed=sliceBlocks(group,0,advance);
  const tail=consumed.at(-1);
  const endsChunk=tail.toSample===group.find(b=>b.chunkId===tail.chunkId).chunkSamples;
  let nextCursor=final&&advance===count?null:{chunkId:tail.chunkId,sample:tail.toSample};
  // At an exact source boundary point the cursor at the next available source.
  if(nextCursor&&endsChunk) {
    const next=group.find(b=>b.chunkId!==tail.chunkId&&b.firstPage>group.find(x=>x.chunkId===tail.chunkId).lastPage);
    if(next){nextCursor.chunkId=next.chunkId;nextCursor.sample=next.fromSample;}
  }
  if(final&&boundary){const next=available[group.length];nextCursor={chunkId:next.chunkId,sample:next.fromSample,gapBefore:true};}
  const completeChunkIds=[...new Set(consumed.filter(s=>s.toSample===group.find(b=>b.chunkId===s.chunkId).chunkSamples).map(s=>s.chunkId))];
  const identity={version:1,model,sourceSpans:sourceSpans.map(({chunkId,fromSample,toSample})=>({chunkId,fromSample,toSample}))};
  return {id:createHash("sha256").update(JSON.stringify(identity)).digest("hex"),model,sourceSpans,completeChunkIds,
    pcm:Buffer.concat(group.map(b=>b.pcm)).subarray(0,length*2),cursor:nextCursor,
    startMs:sourceSpans[0].startMs,endMs:sourceSpans.at(-1).endMs,
    final,hasNew,previousId:previous?.id||null,overlapSeconds:previous?Math.min(OVERLAP_SECONDS,length/SAMPLE_RATE):0,
    gapBefore,seconds:length/SAMPLE_RATE};
}

export function serialisePlan(plan) {
  const result={...plan};delete result.pcm;return result;
}

// Speculative plans carry audio overlap and predecessor IDs, never unfinished
// transcript text. Final boundaries reset the predecessor for the next group.
export function planWindows(blocks,options={},limit=4) {
 const plans=[];let cursor=options.cursor,previous=options.previous;
 for(let i=0;i<limit;i++){
  const plan=planWindow(blocks,{...options,cursor,previous,gapBefore:options.gapBefore||Boolean(cursor?.gapBefore)});
  if(!plan||plan.waiting)return {plans,waiting:plan||{waiting:true}};
  plans.push(plan);
  if(!plan.cursor)break;
  cursor=plan.cursor;previous=plan.final?null:{id:plan.id};
 }
 return {plans};
}
