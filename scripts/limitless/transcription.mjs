import {pcmWave} from "./audio.mjs";

export function normalisePCM(pcm) {
  if(!pcm.length || pcm.length%2)throw new Error("audio_conversion_failed");
  let peak=0;
  for(let i=0;i<pcm.length;i+=2)peak=Math.max(peak,Math.abs(pcm.readInt16LE(i)));
  const gain=peak ? Math.max(1,Math.min(12,24000/peak)) : 1;
  const result=Buffer.alloc(pcm.length);
  for(let i=0;i<pcm.length;i+=2)result.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(pcm.readInt16LE(i)*gain))),i);
  return {pcm:result,gain};
}

export function audioWindows(pcm,{seconds=90,overlap=10}={}) {
  if(!pcm.length || pcm.length%2 || seconds<=overlap || overlap<0)throw new Error("audio_conversion_failed");
  const size=Math.round(seconds*32000),stride=Math.round((seconds-overlap)*32000),windows=[];
  for(let from=0;from<pcm.length;from+=stride){
    const to=Math.min(from+size,pcm.length);
    windows.push({from:from/32000,to:to/32000,pcm:pcm.subarray(from,to)});
    if(to===pcm.length)break;
  }
  return windows;
}

export function joinTranscripts(previous,next) {
  const left=previous.trim(),right=next.trim();
  if(!left)return right;if(!right)return left;
  const a=left.split(/\s+/u),b=right.split(/\s+/u);
  const normal=word=>word.toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]/gu,"");
  for(let size=Math.min(60,a.length,b.length);size>=3;size--){
    if(a.slice(-size).every((word,i)=>normal(word) && normal(word)===normal(b[i])))
      return left+(b.length>size?" "+b.slice(size).join(" "):"");
  }
  return left+"\n"+right;
}

export async function transcribeAudio(wave,{request,onWindow=()=>{},cache=null,prompt="",retryIdenticalEmpty=true}) {
  if(wave.subarray(0,4).toString()!=="RIFF" || wave.subarray(36,40).toString()!=="data" || wave.length<8046)
    throw new Error("audio_conversion_failed");
  // waveFromOpus adds a quarter-second provider tail; it is not captured audio.
  const pcm=wave.subarray(44,wave.length-8000);
  const windows=[];
  async function pass(seconds,overlap,method) {
    let text="";
    for(const item of audioWindows(pcm,{seconds,overlap})){
      const normalised=normalisePCM(item.pcm);
      // Pad genuinely short inputs without inventing speech.
      const minimum=32000;
      const audio=pcmWave(normalised.pcm.length<minimum
        ?Buffer.concat([normalised.pcm,Buffer.alloc(minimum-normalised.pcm.length)]):normalised.pcm);
      onWindow({method,index:windows.length});
      const cacheKey=method+":"+item.from+":"+item.to;
      let result=cache?await cache.get(cacheKey):null;
      if(!result){
        result=await request(audio,{prompt});
        if(typeof result?.text!=="string")throw new Error("provider_response_invalid");
        if(cache)await cache.put(cacheKey,result);
      }
      if(typeof result?.text!=="string")throw new Error("provider_response_invalid");
      windows.push({method,startSecond:item.from,endSecond:item.to,gain:normalised.gain,result});
      text=joinTranscripts(text,result.text);
    }
    return text;
  }
  let text=await pass(90,10,"normalised-overlap");
  // A <=10s recovery window has exactly the same samples, normalization and
  // padding as the first request. Avoid paying to repeat an identical input.
  const identicalRecovery=pcm.length<=10*32000;
  const emptyRecoverySkipped=!text.trim()&&!retryIdenticalEmpty&&identicalRecovery;
  if(!text.trim()&&!emptyRecoverySkipped)text=await pass(10,2,"empty-result-recovery");
  return {text,windows,emptyRecoverySkipped,diagnosticOnly:false,needsReview:!text.trim(),
    transcriptionMethod:"normalised-overlap-v2",audioSeconds:pcm.length/32000};
}
