// Stock Pendant flash framing. Unknown or unreadable audio fails closed.
// References are listed in docs/pendant-collection.md.
import { createHash } from "node:crypto";

function fields(data) {
  let offset=0;
  function integer(signed=false){
    let value=0n,shift=0n;
    for(let i=0;i<10;i++){if(offset>=data.length)throw new Error("Truncated protobuf");const b=data[offset++];value|=BigInt(b&127)<<shift;
      if(b<128){if(value>BigInt(Number.MAX_SAFE_INTEGER)){const n=BigInt.asIntN(64,value);if(signed && n<0n && n>=BigInt(Number.MIN_SAFE_INTEGER))return Number(n);throw new Error("Unsafe protobuf integer");}return Number(value);}shift+=7n;}
    throw new Error("Invalid protobuf integer");
  }
  const result=[];
  while(offset<data.length){
    const tag=integer(),id=Math.floor(tag/8),wire=tag&7;
    if(id<1)throw new Error("Invalid protobuf tag");
    if(wire===0)result.push({id,value:integer(true)});
    else if(wire===2){const length=integer();if(length>data.length-offset)throw new Error("Truncated protobuf field");
      result.push({id,bytes:data.subarray(offset,offset+length)});offset+=length;}
    else if(wire===1||wire===5){offset+=wire===1?8:4;if(offset>data.length)throw new Error("Truncated protobuf field");}
    else throw new Error("Unsupported protobuf wire type");
  }
  return result;
}
const number=(id,list)=>list.find(f=>f.id===id&&f.value!==undefined)?.value;
const blob=(id,list)=>list.find(f=>f.id===id&&f.bytes)?.bytes;
// RFC 6716: a code-0 packet has one TOC byte plus at most 1275 frame bytes.
const toc=new Set([0xb8,0x78,0xf8,0xb0,0x70,0xf0]);
function framesIn(data,depth=0){
  if(depth>=8)throw new Error("Audio nesting exceeds supported format");
  const out=[];
  for(const field of fields(data)){
    const b=field.bytes;if(!b)continue;
    if(b.length>=1&&b.length<=1276&&toc.has(b[0]))out.push(b);
    else if(b.length>=10)out.push(...framesIn(b,depth+1));
  }
  return out;
}
const validWallTime=value=>Number.isSafeInteger(value)&&value>=1577836800000&&value<=Date.now()+86400000;
export function bundleClockAnchors(value) {
  if(!Array.isArray(value?.pages)||value.pages.length>96)throw new Error("Invalid flash bundle");
  const anchors=new Map();
  for(const entry of value.pages){
    if(typeof entry!=="string"||entry.length>90000)throw new Error("Invalid flash page bytes");
    const storage=fields(blob(2,fields(Buffer.from(entry,"base64")))||Buffer.alloc(0));
    const raw=blob(6,storage);if(!raw||number(7,storage))continue;
    const body=fields(raw),timestamp=number(1,body),uptime=number(2,body),run=number(3,storage),index=number(5,storage);
    if(body.some(f=>![1,2,3].includes(f.id)))continue;
    if(Number.isSafeInteger(run)&&run>=0&&Number.isSafeInteger(uptime)&&uptime>=0&&
       Number.isSafeInteger(index)&&index>=0&&validWallTime(timestamp)&&validWallTime(timestamp-uptime)&&!anchors.has(run))
      anchors.set(run,{run,bootEpochMs:timestamp-uptime,observedPage:index});
  }
  return [...anchors.values()];
}
export function flashPageFingerprint(payload) {
  const storage=blob(2,fields(payload));
  if(!storage)throw new Error("Flash page envelope missing");
  const page=flashPage(payload,true);
  return {page:page.index,sha256:createHash("sha256").update(storage).digest("hex")};
}
export function flashPage(payload, tolerateUndecoded = false, clockAnchors = []) {
  const envelope=fields(payload),page=blob(2,envelope);
  if(!page)throw new Error("Flash page envelope missing");
  const storage=fields(page),index=number(5,storage),raw=blob(6,storage);
  if(index===undefined||index<0||index>=0xffffffff||!raw)throw new Error("Flash page identity missing");
  try {
  if(number(7,storage))throw new Error("Pendant reported an unreadable page");
  const body=fields(raw),frames=[];let audio=false;
  if(body.some(f=>![1,2,3].includes(f.id)))throw new Error("Unknown flash page format");
  for(const field of body.filter(f=>f.id===3&&f.bytes)){
    const record=fields(field.bytes);
    if(record.some(f=>f.id>13))throw new Error("Unknown flash record format");
    const sound=blob(2,record);
    if(sound){
      const encoded=fields(sound);
      // Never mistake encrypted/PCM bytes for Opus or skip part of an audio record.
      if(encoded.some(f=>f.bytes&&![4,5].includes(f.id)))throw new Error("Unsupported audio encoding");
      for(const f of encoded.filter(f=>f.bytes)){
        audio=true;
        if(f.bytes.length>=1&&f.bytes.length<=1276&&toc.has(f.bytes[0]))frames.push(f.bytes);
        else {const decoded=framesIn(f.bytes);if(!decoded.length)throw new Error("Audio packet is not decodable");frames.push(...decoded);}
      }
      if(number(11,encoded)>0&&!audio)throw new Error("Audio frames are missing");
    }
  }
  if(audio&&!frames.length)throw new Error("Audio page is not decodable");
  const originalTimestamp=number(1,body),uptime=number(2,body),run=number(3,storage);
  let timestamp=validWallTime(originalTimestamp)?originalTimestamp:null,clockCorrected=false;
  if(timestamp===null){
    const anchor=clockAnchors.find(a=>a.run===run&&validWallTime(a.bootEpochMs));
    if(anchor&&Number.isSafeInteger(uptime)&&uptime>=0&&validWallTime(anchor.bootEpochMs+uptime)){
      timestamp=anchor.bootEpochMs+uptime;clockCorrected=true;
    }
  }
  if(frames.length&&timestamp===null)throw new Error("Audio page clock anchor missing");
  return {index,timestamp,frames,audio,session:number(2,storage)??null,run:run??null,clockCorrected};
  } catch(error) {
    if (!tolerateUndecoded) throw error;
    return {index,timestamp:null,frames:[],audio:true,session:number(2,storage)??null,run:number(3,storage)??null,undecoded:true};
  }
}
/** @param {any} value
 * @param {{decodeAudio?: boolean, clockAnchors?: Array<{run: number, bootEpochMs: number}>}} [options] */
export function validateBundle(value, options = { decodeAudio: true }) {
  if(!value||typeof value!=="object"||!/^[a-zA-Z0-9_-]{1,200}$/.test(value.pendantId||"")||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.streamId||"")||
    !Number.isSafeInteger(value.firstPage)||value.firstPage<0||
    !Array.isArray(value.pages)||value.pages.length<1||value.pages.length>96)throw new Error("Invalid flash bundle");
  let precedingGap=null;
  if(value.precedingGap!==undefined) {
    const gap=value.precedingGap;
    if(!gap||typeof gap!=="object"||Array.isArray(gap)||
      Object.keys(gap).some(k=>!["previousStreamId","firstMissingPage","lastMissingPage","observedAt"].includes(k))||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(gap.previousStreamId||"")||
      gap.previousStreamId.toLowerCase()===value.streamId.toLowerCase()||
      !Number.isSafeInteger(gap.firstMissingPage)||gap.firstMissingPage<0||
      !Number.isSafeInteger(gap.lastMissingPage)||gap.lastMissingPage<gap.firstMissingPage||
      gap.lastMissingPage!==value.firstPage-1||typeof gap.observedAt!=="string"||
      !/^\d{4}-\d{2}-\d{2}T/.test(gap.observedAt)||!Number.isFinite(Date.parse(gap.observedAt)))
      throw new Error("Invalid collection gap");
    precedingGap={previousStreamId:gap.previousStreamId.toLowerCase(),firstMissingPage:gap.firstMissingPage,
      lastMissingPage:gap.lastMissingPage,observedAt:new Date(gap.observedAt).toISOString()};
  }
  const observedClockAnchors=bundleClockAnchors(value);
  const clockAnchors=[...(options.clockAnchors||[]),...observedClockAnchors];
  const pages=[];let first=null,last=null;const frames=[];
  for(const entry of value.pages){
    if(typeof entry!=="string"||entry.length>90000||!/^[A-Za-z0-9+/]+={0,2}$/.test(entry))throw new Error("Invalid flash page bytes");
    const bytes=Buffer.from(entry,"base64");
    if(!bytes.length||bytes.length>65536||bytes.toString("base64")!==entry)throw new Error("Invalid flash page encoding");
    const page=flashPage(bytes, options.decodeAudio === false, clockAnchors);
    if(last!==null&&page.index!==last+1)throw new Error("Flash bundle has a page gap");
    if(page.index<value.firstPage)throw new Error("Flash page precedes stream origin");
    // Flash indices remain contiguous across recording sessions. The original
    // per-page session headers are retained in the canonical source bytes.
    if(first===null)first=page.index;last=page.index;
    frames.push(...page.frames);pages.push(page);
  }
  const canonical={pendantId:value.pendantId,streamId:value.streamId,firstPage:value.firstPage,pages:value.pages,
    ...(precedingGap?{precedingGap}:{})};
  const bytes=Buffer.from(JSON.stringify(canonical));
  if(bytes.length>2097152)throw new Error("Flash bundle is too large");
  const dated=pages.filter(p=>p.timestamp!==null);
  const start=dated[0]?.timestamp??Date.now();
  const endPage=dated[dated.length-1];
  const end=(endPage?.timestamp??start)+(endPage?.frames.reduce((n,f)=>n+frameTicks(f)/48,0)??0);
  return {canonical,bytes,sha256:createHash("sha256").update(bytes).digest("hex"),first,last,frames,observedClockAnchors,clockCorrected:pages.some(p=>p.clockCorrected),
    audioSeconds:pages.some(p=>p.undecoded)?null:frames.reduce((n,f)=>n+frameTicks(f)/48000,0),
    start:new Date(start).toISOString(),end:new Date(Math.max(start,end)).toISOString()};
}
export function frameTicks(frame){return [0xb0,0x70,0xf0].includes(frame[0])?480:960;}
export function ogg(frames) {
  if(!frames.length)return Buffer.alloc(0);
  const le=(value,n)=>{const b=Buffer.alloc(n);if(n===8)b.writeBigUInt64LE(BigInt(value));else b.writeUIntLE(value,0,n);return b;};
  const pages=[];let sequence=0;
  function append(packets,granule,flags){
    const segments=[];
    for(const packet of packets){let remaining=packet.length;while(remaining>=255){segments.push(255);remaining-=255;}segments.push(remaining);}
    if(segments.length>255)throw new Error("Ogg page has too many segments");
    const head=Buffer.concat([Buffer.from("OggS"),Buffer.from([0,flags]),le(granule,8),le(0xdee9106,4),le(sequence++,4),Buffer.alloc(4),Buffer.from([segments.length]),Buffer.from(segments)]);
    const page=Buffer.concat([head,...packets]);let crc=0;
    for(const byte of page){crc^=byte<<24;for(let i=0;i<8;i++)crc=((crc<<1)^((crc&0x80000000)?0x04c11db7:0))>>>0;}
    page.writeUInt32LE(crc,22);pages.push(page);
  }
  append([Buffer.concat([Buffer.from("OpusHead"),Buffer.from([1,1,0,0]),le(16000,4),Buffer.from([0,0,0])])],0,2);
  const vendor=Buffer.from("DeepLog");
  append([Buffer.concat([Buffer.from("OpusTags"),le(vendor.length,4),vendor,le(0,4)])],0,0);
  let granule=0;
  for(let i=0;i<frames.length;i+=40){const batch=frames.slice(i,i+40);granule+=batch.reduce((n,f)=>n+frameTicks(f),0);append(batch,granule,i+40>=frames.length?4:0);}
  return Buffer.concat(pages);
}
