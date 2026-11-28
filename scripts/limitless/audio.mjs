import {spawn} from "node:child_process";
import {ogg} from "../../src/lib/collection/flash.mjs";

export function pcmWave(pcm) {
  if (!pcm.length || pcm.length % 2) throw new Error("audio_conversion_failed");
  // A short tail makes very brief, valid speech acceptable to the provider.
  const body=Buffer.concat([pcm,Buffer.alloc(8000)]);
  const header=Buffer.alloc(44);
  header.write("RIFF",0);header.writeUInt32LE(body.length+36,4);header.write("WAVEfmt ",8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);
  header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);
  header.write("data",36);header.writeUInt32LE(body.length,40);
  return Buffer.concat([header,body]);
}
export async function waveFromOpus(frames,{binary="ffmpeg",onProcess=()=>{}}={}) {
  if(!frames.length)throw new Error("audio_conversion_failed");
  const child=spawn(binary,["-nostdin","-hide_banner","-loglevel","error","-xerror","-f","ogg","-i","pipe:0","-ac","1","-ar","16000","-f","s16le","pipe:1"],{stdio:["pipe","pipe","ignore"]});
  onProcess(child.pid);
  const parts=[];let size=0,oversized=false;
  child.stdout.on("data",bytes=>{size+=bytes.length;if(size>24*1024*1024){oversized=true;child.kill("SIGKILL");}else parts.push(bytes);});
  child.stdin.on("error",()=>{});
  const timer=setTimeout(()=>child.kill("SIGKILL"),30000);
  try {
    const completed=new Promise((resolve,reject)=>{child.on("error",()=>reject(new Error("audio_converter_unavailable")));child.on("close",resolve);});
    child.stdin.end(ogg(frames));
    const code=await completed;
    if(code!==0||oversized)throw new Error("audio_conversion_failed");
    return pcmWave(Buffer.concat(parts));
  } finally {clearTimeout(timer);onProcess(null);}
}
