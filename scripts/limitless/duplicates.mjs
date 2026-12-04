import {createHash} from "node:crypto";
import {validateBundle,flashPageFingerprint} from "../../src/lib/collection/flash.mjs";

const columns="id,pendant_id,stream_id,first_page,last_page,object_key,sha256";

// Compare verified flash contents, including their device run, session, page and
// recording clock. Transport envelopes and collection stream UUIDs are excluded.
export async function verifiedSource(client,owner,chunk,bucket) {
 const stored=await client.storage.from(bucket).download(chunk.object_key);
 if(stored.error||!stored.data)throw Error("storage_unavailable");
 const bytes=Buffer.from(await stored.data.arrayBuffer());
 if(createHash("sha256").update(bytes).digest("hex")!==chunk.sha256)throw Error("stored_checksum_mismatch");
 const source=JSON.parse(bytes.toString("utf8"));
 if(source.pendantId!==chunk.pendant_id||source.streamId!==chunk.stream_id)throw Error("source_identity_mismatch");
 const anchors=await client.from("device_clock_anchors").select("run_id,boot_epoch_ms")
  .eq("owner_id",owner).eq("pendant_id",chunk.pendant_id).eq("stream_id",chunk.stream_id);
 if(anchors.error)throw Error("database_unavailable");
 const bundle=validateBundle(source,{clockAnchors:(anchors.data||[]).map(a=>({run:Number(a.run_id),bootEpochMs:Number(a.boot_epoch_ms)}))});
 if(bundle.first!==Number(chunk.first_page)||bundle.last!==Number(chunk.last_page))throw Error("source_identity_mismatch");
 return {pages:source.pages.map(raw=>flashPageFingerprint(Buffer.from(raw,"base64"))),bundle};
}

export async function indexFingerprints(client,owner,chunk,bucket) {
 const existing=await client.from("audio_page_fingerprints").select("page",{head:true,count:"exact"})
  .eq("owner_id",owner).eq("chunk_id",chunk.id);
 if(existing.error)throw Error("database_unavailable");
 if(existing.count===Number(chunk.last_page)-Number(chunk.first_page)+1)return;
 const {pages,bundle}=await verifiedSource(client,owner,chunk,bucket);
 const measured=await client.from("audio_chunks").update({audio_seconds:bundle.audioSeconds,
  recorded_start:bundle.start,recorded_end:bundle.end}).eq("owner_id",owner).eq("id",chunk.id).is("transcribed_at",null);
 if(measured.error)throw Error("database_unavailable");
 const result=await client.rpc("register_audio_page_fingerprints",{p_owner:owner,p_chunk:chunk.id,p_sha:chunk.sha256,p_pages:pages});
 if(result.error||!result.data)throw Error("database_unavailable");
}

export async function tryReuseSource({client,owner,chunk,bucket,lease}) {
 // A range overlap is only a cheap candidate search. It never certifies audio.
 const candidates=await client.from("audio_chunks").select(columns).eq("owner_id",owner)
  .eq("pendant_id",chunk.pendant_id).neq("stream_id",chunk.stream_id)
  .lte("first_page",chunk.last_page).gte("last_page",chunk.first_page)
  .not("transcribed_at","is",null).order("uploaded_at",{ascending:true}).limit(32);
 if(candidates.error)throw Error("database_unavailable");
 if(!candidates.data?.length)return false;
 await indexFingerprints(client,owner,chunk,bucket);
 for(const prior of candidates.data){
  // An inaccessible or unsupported older recovery object must not block new
  // audio. Without verified fingerprints it cannot authorize reuse.
  try{await indexFingerprints(client,owner,prior,bucket);}catch{continue;}
 }
 const reused=await client.rpc("reuse_audio_transcription",{p_owner:owner,p_lease:lease,p_chunk:chunk.id});
 if(reused.error)throw Error("database_unavailable");
 return reused.data===true;
}
