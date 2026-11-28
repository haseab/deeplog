import {describe,it,expect} from "vitest";
import {execFileSync} from "node:child_process";
import {waveFromOpus} from "./audio.mjs";

function packets(file){
 const out=[];let offset=0,parts=[];
 while(offset<file.length){
  if(file.subarray(offset,offset+4).toString()!=="OggS")throw Error("Invalid generated fixture");
  const count=file[offset+26],laces=file.subarray(offset+27,offset+27+count);
  let body=offset+27+count;
  for(const n of laces){parts.push(file.subarray(body,body+n));body+=n;if(n<255){out.push(Buffer.concat(parts));parts=[];}}
  offset=body;
 }
 return out.slice(2);
}
const binary=process.env.FFMPEG_BIN||"ffmpeg";
describe("provider audio normalization",()=>{
 it("decodes real synthetic Opus packets into a correctly sized PCM WAV",async()=>{
  const source=execFileSync(binary,["-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=16000:duration=0.12","-ac","1","-c:a","libopus","-frame_duration","20","-f","ogg","pipe:1"]);
  const frames=packets(source),wave=await waveFromOpus(frames,{binary});
  expect(wave.subarray(0,4).toString()).toBe("RIFF");
  expect(wave.subarray(8,12).toString()).toBe("WAVE");
  expect(wave.readUInt32LE(40)).toBe(wave.length-44);
  expect(wave.readUInt32LE(24)).toBe(16000);
  expect(wave.length).toBeGreaterThan(8000+44);
  expect(wave.subarray(44,-8000).some(x=>x!==0)).toBe(true);
 });
 it("rejects corrupt Opus rather than passing a partial decode to transcription",async()=>{
  await expect(waveFromOpus([Buffer.alloc(100,255)],{binary})).rejects.toThrow("audio_conversion_failed");
 });
});
