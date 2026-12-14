import {createHash} from 'node:crypto';
import {flashPage,frameTicks} from '../collection/flash.mjs';
import {waveFromOpus,pcmWave} from '../../../scripts/limitless/audio.mjs';

// Each request resolves and downloads only the upload containing the requested position.
export async function recordingAudio(client,owner,id,bucket,{binary='ffmpeg',decode=waveFromOpus,offsetMs=0}={}) {
 if(!/^(?:window:|preview:short-lines:)[a-f0-9]{64}$/.test(id)||!Number.isFinite(offsetMs)||offsetMs<0||offsetMs>=91000)throw new Error('audio_not_available');
 const offsetSamples=Math.round(offsetMs*16);
 const {data,error}=await client.rpc('recording_audio_source',{p_owner:owner,p_recording:id,p_offset_samples:offsetSamples});
 if(error)throw new Error('audio_unavailable');
 if(!data)throw new Error('audio_not_available');
 const {chunk:c,fromSample,toSample,nextOffsetSamples,clockAnchors}=data;
 if(!c||!Number.isSafeInteger(fromSample)||!Number.isSafeInteger(toSample)||fromSample<0||toSample<=fromSample||toSample-fromSample>91*16000||!Number.isSafeInteger(nextOffsetSamples)||nextOffsetSamples<=offsetSamples||nextOffsetSamples>91*16000||!Array.isArray(clockAnchors)||c.byte_size>4*1024*1024)throw new Error('audio_integrity_failed');
 const stored=await client.storage.from(bucket).download(c.object_key);
 if(stored.error||!stored.data)throw new Error('audio_unavailable');
 const bytes=Buffer.from(await stored.data.arrayBuffer());
 if(bytes.length!==Number(c.byte_size)||createHash('sha256').update(bytes).digest('hex')!==c.sha256)throw new Error('audio_integrity_failed');
 const source=JSON.parse(bytes.toString('utf8'));
 if(source.pendantId!==c.pendant_id||source.streamId!==c.stream_id||!Array.isArray(source.pages))throw new Error('audio_integrity_failed');
 const clocks=clockAnchors.map(a=>({run:Number(a.run),bootEpochMs:Number(a.bootEpochMs)}));
 const frames=source.pages.flatMap(p=>flashPage(Buffer.from(p,'base64'),false,clocks).frames);
 const expected=frames.reduce((n,f)=>n+frameTicks(f)/3,0);
 const wave=await decode(frames,{binary}),pcm=wave.subarray(44,-8000);
 if(pcm.length!==expected*2||toSample*2>pcm.length)throw new Error('audio_integrity_failed');
 // Playback must not add the provider-only quarter-second padding between files.
 const audio=pcmWave(pcm.subarray(fromSample*2,toSample*2)).subarray(0,44+(toSample-fromSample)*2);
 audio.writeUInt32LE(audio.length-8,4);audio.writeUInt32LE(audio.length-44,40);
 return {audio,nextOffsetMs:nextOffsetSamples/16};
}
