// Recognize ahead, but publish coverage in source order. Every started task is
// observed before the caller releases its lease, including on commit failure.
export function concurrencyLimit(value=2) {
 const n=Number(value);
 if(!Number.isInteger(n)||n<1||n>4)throw new Error("invalid_transcription_concurrency");
 return n;
}

export async function orderedPipeline(items,{concurrency=2,prepare=async x=>x,run,commit,signal}) {
 concurrency=concurrencyLimit(concurrency);
 const pending=new Map(),controller=new AbortController();
 const workSignal=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
 let next=0,failed=false,firstFailure=null;
 async function start(){
  while(!failed&&!workSignal.aborted&&next<items.length&&pending.size<concurrency){
   const index=next++;
   // Preparation is serialized; it can overlap earlier recognition requests.
   let item;
   try{item=await prepare(items[index],workSignal);}catch(error){failed=true;firstFailure??=error;throw firstFailure;}
   if(failed||workSignal.aborted)throw firstFailure||new Error("transcription_interrupted");
   const promise=(async()=>{
    try{return {value:await run(item,index,workSignal)};}
    catch(error){failed=true;firstFailure??=error;return {error};}
   })();
   pending.set(index,promise);
  }
 }
 try {
  await start();
  for(let index=0;index<items.length;index++){
   if(workSignal.aborted)throw new Error("transcription_interrupted");
   const outcome=await pending.get(index);
   if(!outcome)throw new Error("transcription_interrupted");
   if(outcome.error)throw outcome.error;
   await commit(outcome.value,index);
   pending.delete(index);
   await start();
  }
 }finally{
  controller.abort();
  await Promise.all(pending.values());
 }
}

// Immutable object identity includes owner, object hash and decoding binary.
// Do not cache failures, mutable queue state, or resolved clock-anchor failures.
export function decodedSourceCache(decode,{maxBytes=64*1024*1024,maxEntries=8}={}) {
 const entries=new Map();let bytes=0;
 const wrapped=async(client,owner,chunk,options)=>{
  const key=JSON.stringify([owner,options.bucket,options.binary,chunk.id,chunk.sha256,chunk.object_key,
   chunk.pendant_id,chunk.stream_id,chunk.first_page,chunk.last_page]);
  if(entries.has(key)){
   const entry=entries.get(key);entries.delete(key);entries.set(key,entry);
   options.onTiming?.("decodeCacheHit",1);return entry.value;
  }
  const value=await decode(client,owner,chunk,options);
  const size=[...new Set(value.blocks.map(b=>b.pcm.buffer))].reduce((n,b)=>n+b.byteLength,0);
  // Keep PCM plus only the calendar field used for diagnostic-only objects.
  const retained={blocks:value.blocks,bundle:{start:value.bundle?.start}};
  if(size<=maxBytes){
   while(entries.size&&(entries.size>=maxEntries||bytes+size>maxBytes)){
    const oldest=entries.keys().next().value;bytes-=entries.get(oldest).size;entries.delete(oldest);
   }
   if(maxEntries>0){entries.set(key,{value:retained,size});bytes+=size;}
  }
  return value;
 };
 wrapped.clear=()=>{entries.clear();bytes=0;};
 return wrapped;
}
