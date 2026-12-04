import {it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {flashPageFingerprint} from "../../src/lib/collection/flash.mjs";
import {verifiedSource,tryReuseSource} from "./duplicates.mjs";
const integer=n=>{const out=[];do{out.push(n%128|(n>127?128:0));n=Math.floor(n/128);}while(n);return Buffer.from(out);};
const field=(id,n)=>Buffer.concat([integer(id*8),integer(n)]);
const bytes=(id,b)=>Buffer.concat([integer(id*8+2),integer(b.length),b]);
const page=(run=1,time=1767225600000)=>bytes(2,Buffer.concat([field(2,1),field(3,run),field(5,0),bytes(6,field(1,time))]));
it("ignores transport envelopes while retaining device run and recording identity",()=>{
 const original=page();
 expect(flashPageFingerprint(Buffer.concat([field(1,9),original]))).toEqual(flashPageFingerprint(original));
 expect(flashPageFingerprint(page(2))).not.toEqual(flashPageFingerprint(original));
 expect(flashPageFingerprint(page(1,1767225600001))).not.toEqual(flashPageFingerprint(original));
});
it("verifies object checksum, stream identity and exact page bounds before indexing",async()=>{
 const source={pendantId:"example-pendant",streamId:"11111111-1111-4111-8111-111111111111",firstPage:0,pages:[page().toString("base64")]};
 const raw=Buffer.from(JSON.stringify(source)),chunk={id:"example-chunk",pendant_id:source.pendantId,stream_id:source.streamId,first_page:0,last_page:0,sha256:createHash("sha256").update(raw).digest("hex")};
 const query={select:()=>query,eq:()=>query,then:r=>r({data:[],error:null})};
 const client={storage:{from:()=>({download:async()=>({data:new Blob([raw])})})},from:()=>query};
 expect((await verifiedSource(client,"example-owner",chunk,"example-bucket")).pages).toEqual([flashPageFingerprint(page())]);
 await expect(verifiedSource(client,"example-owner",{...chunk,sha256:"f".repeat(64)},"example-bucket")).rejects.toThrow("stored_checksum_mismatch");
 await expect(verifiedSource(client,"example-owner",{...chunk,stream_id:"changed"},"example-bucket")).rejects.toThrow("source_identity_mismatch");
 await expect(verifiedSource(client,"example-owner",{...chunk,last_page:1},"example-bucket")).rejects.toThrow("source_identity_mismatch");
});
it("does no storage or recognition work for genuinely unmatched page ranges",async()=>{
 const q={select:()=>q,eq:()=>q,neq:()=>q,lte:()=>q,gte:()=>q,not:()=>q,order:()=>q,limit:async()=>({data:[]})};
 const rpc=vi.fn(),storage={from:vi.fn()};
 expect(await tryReuseSource({client:{from:()=>q,rpc,storage},owner:"example-owner",chunk:{},bucket:"example-bucket",lease:"example-lease"})).toBe(false);
 expect(rpc).not.toHaveBeenCalled();expect(storage.from).not.toHaveBeenCalled();
});
