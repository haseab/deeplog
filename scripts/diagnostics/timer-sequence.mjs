import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
const {values,positionals}=parseArgs({allowPositionals:true,options:{entry:{type:'string'},limit:{type:'string',default:'500'}}});
const entry=values.entry===undefined?undefined:Number(values.entry),limit=Number(values.limit);
if ((entry!==undefined&&!Number.isSafeInteger(entry))||!Number.isInteger(limit)||limit<1||limit>2000) throw Error('Use --entry <integer> and --limit 1..2000.');
const rows=[];
const tags=/^\[(deeplog-timer-audit|deeplog-timeline|deeplog-save-client|deeplog-operation|deeplog-api-trace)\]\s*/;
function collect(value,receivedAt,source='export') {
 if(Array.isArray(value)){for(const item of value)collect(item,receivedAt,source);return;}
 if(!value||typeof value!=='object')return;
 if(Array.isArray(value.events)){collect(value.events,receivedAt,source);return;}
 if(typeof value.message==='string') {
  const match=value.message.match(tags);if(!match)return;
  try {collect(JSON.parse(value.message.slice(match[0].length)),value.ts,match[1]);}catch{/* Non-JSON records are not timer evidence. */}
  return;
 }
 if(!value.event&&!value.phase&&!value.stage)return;
 // Whitelist the report fields. Never echo raw log messages, account values or text hashes.
 const fields=value.fields??{};
 const allowed=['protectionId','originDevice','originWriter','protectionVersion','state','queuedWrite','dispatched','uncertain','invalid','sharedAcknowledged','running','deleted','baseEntryId','runningBaseId','readVersion','acknowledgement','source','exchange','ledgerId','ledgerSequence','activeCount','resolvedCount','deviceCount','waitingCount','copyCount','remoteVersion','reason','groupId','candidateCount','currentEntryId','saved','accepted','attempt','retryDelay','native','online','status','operationId','traceId','stage','outcome','elapsedMs','temporaryId','realId','tempId','beforeRunning','afterRunning','changedCount','startChanged','stopChanged','previousRunning'];
 const safe=Object.fromEntries(allowed.filter(key=>Object.hasOwn(fields,key)).map(key=>[key,fields[key]]));
 const record={source,journalId:value.journalId,at:value.at,receivedAt:value.receivedAt??receivedAt,pageId:value.pageId,deviceId:value.deviceId,sequence:value.sequence,droppedBefore:value.droppedBefore,event:value.event,entryId:value.entryId,requestId:value.requestId,fields:safe};
 for(const key of ['serverInstance','serverSequence','operation','phase','device','writer','protection','status','outcome','reason','targetEntryId','blockerCount','blockerIds','blockerDevices','blockerEntries','blockerVersions','blockerScopes','exchange','selectedProtection','selectedVersion','deviceSequence','entryIds','entryCount'])if(Object.hasOwn(value,key))record[key]=value[key];
 rows.push(record);
}
const files=positionals.length?positionals:['/dev/stdin'];
for(const file of files){const text=await readFile(file,'utf8');try{collect(JSON.parse(text));}catch{for(const line of text.split('\n')){try{collect(JSON.parse(line));}catch{/* Ignore non-JSON lines. */}}}}
const identity=id=>typeof id==='string'?createHash('sha256').update('deeplog-operation-v1:'+id.toLowerCase()).digest('hex').slice(0,16):undefined;
const requests=new Set(),protections=new Set(),entries=new Set(entry===undefined?[]:[entry]);
const matches=row=>entry===undefined||entries.has(row.entryId)||entries.has(row.targetEntryId)||entries.has(row.fields.tempId)||entries.has(row.fields.temporaryId)||entries.has(row.fields.realId)||row.blockerEntries?.includes(entry)||row.entryIds?.includes(entry)||requests.has(row.requestId)||protections.has(row.fields.protectionId)||protections.has(row.protection)||protections.has(row.selectedProtection);
let selected=new Set();
for(let pass=0;pass<4;pass++)for(const row of rows)if(matches(row)){
 selected.add(row);for(const id of [row.entryId,row.fields.tempId,row.fields.temporaryId,row.fields.realId])if(Number.isSafeInteger(id))entries.add(id);if(row.requestId)requests.add(row.requestId);
 if(row.fields.protectionId){protections.add(row.fields.protectionId);protections.add(identity(row.fields.protectionId));}
 if(row.protection)protections.add(row.protection);
}
// Merge ordered page/server streams. Clock adjustments must not reverse a
// page's own sequence, and wall-clock order is not cross-device causality.
const streams=new Map();
for(const row of selected){const key=row.pageId??row.serverInstance??'unscoped';if(!streams.has(key))streams.set(key,[]);streams.get(key).push(row);}
for(const stream of streams.values())stream.sort((a,b)=>(a.sequence??a.serverSequence??a.at??a.receivedAt??0)-(b.sequence??b.serverSequence??b.at??b.receivedAt??0));
const result=[];
while(streams.size){
 const [key,stream]=[...streams].sort(([,a],[,b])=>(a[0].at??a[0].receivedAt??0)-(b[0].at??b[0].receivedAt??0))[0];
 result.push(stream.shift());if(!stream.length)streams.delete(key);
}
console.log(JSON.stringify({ordering:'Client sequence establishes order within one page. Wall clocks across devices are approximate; use request/protection links and ledger versions for causality.',matched:result.length,returned:Math.min(result.length,limit),truncated:result.length>limit,events:result.slice(-limit)},null,2));
