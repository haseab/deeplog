import {describe,it,expect} from "vitest";
import {pcmWave} from "./audio.mjs";
import {audioWindows,normalisePCM,joinTranscripts,transcribeAudio} from "./transcription.mjs";

describe("durable speech recognition",()=>{
  it("covers long recordings with overlapping windows and no tail gap",()=>{
    const pcm=Buffer.alloc(200*32000),windows=audioWindows(pcm);
    expect(windows.map(w=>w.from)).toEqual([0,80,160]);
    expect(windows.at(-1).to).toBe(200);
    for(let i=1;i<windows.length;i++)expect(windows[i].from).toBeLessThan(windows[i-1].to);
  });
  it("normalizes quiet input without mutating source or clipping samples",()=>{
    const pcm=Buffer.alloc(8);pcm.writeInt16LE(-100,0);pcm.writeInt16LE(100,2);
    const before=Buffer.from(pcm),out=normalisePCM(pcm);
    expect(out.gain).toBe(12);expect(out.pcm.readInt16LE(0)).toBe(-1200);expect(pcm).toEqual(before);
    const silence=normalisePCM(Buffer.alloc(100));expect(silence.gain).toBe(1);
  });
  it("joins real overlap without removing unrelated repeated words",()=>{
    expect(joinTranscripts("We visited the little garden.","the little garden was open.")).toBe("We visited the little garden. was open.");
    expect(joinTranscripts("Yes.","Yes, we can.")).toBe("Yes.\nYes, we can.");
  });
  it("retries an empty recognition and retains independent provider results",async()=>{
    let calls=0;
    const result=await transcribeAudio(pcmWave(Buffer.alloc(2*32000)),{request:async bytes=>{
      expect(bytes.length).toBeGreaterThan(32000);
      return {text:++calls===1?"":"The amber boat is ready."};
    }});
    expect(calls).toBe(2);expect(result.text).toBe("The amber boat is ready.");
    expect(result.windows).toHaveLength(2);expect(result.needsReview).toBe(false);
  });
  it("flags repeated empty audio results instead of claiming verified speech",async()=>{
    const result=await transcribeAudio(pcmWave(Buffer.alloc(32000)),{request:async()=>({text:""})});
    expect(result.needsReview).toBe(true);expect(result.diagnosticOnly).toBe(false);
  });
  it("does not commit a partial transcription after a failed window",async()=>{
    let calls=0;
    await expect(transcribeAudio(pcmWave(Buffer.alloc(120*32000)),{request:async()=>{
      if(++calls===2)throw Error("provider_request_failed");return {text:"First result."};
    }})).rejects.toThrow("provider_request_failed");
  });
});

it("reuses durably saved successful windows after a later request fails",async()=>{
 const entries=new Map(),cache={get:async key=>entries.get(key),put:async(key,value)=>entries.set(key,value)};
 let calls=0;
 const wave=pcmWave(Buffer.alloc(120*32000));
 await expect(transcribeAudio(wave,{cache,request:async()=>{
  if(++calls===2)throw Error("provider_request_failed");return {text:"An invented example sentence."};
 }})).rejects.toThrow("provider_request_failed");
 expect(entries.size).toBe(1);
 const result=await transcribeAudio(wave,{cache,request:async()=>{calls++;return {text:"The final invented example sentence."};}});
 expect(calls).toBe(3);expect(result.windows).toHaveLength(2);
});

it("avoids an identical short empty recovery request while retaining review evidence",async()=>{
 let calls=0;
 const result=await transcribeAudio(pcmWave(Buffer.alloc(2*32000)),{
  retryIdenticalEmpty:false,request:async()=>{calls++;return {text:""};}});
 expect(calls).toBe(1);expect(result.needsReview).toBe(true);expect(result.emptyRecoverySkipped).toBe(true);
 expect(result.windows).toHaveLength(1);expect(result.diagnosticOnly).toBe(false);
});

it("still tries genuinely different recovery windows for a longer empty result",async()=>{
 const durations=[];
 const result=await transcribeAudio(pcmWave(Buffer.alloc(12*32000)),{
  retryIdenticalEmpty:false,request:async bytes=>{durations.push((bytes.length-8044)/32000);return {text:""};}});
 expect(durations).toEqual([12,10,4]);expect(result.emptyRecoverySkipped).toBe(false);
 expect(result.needsReview).toBe(true);
});
