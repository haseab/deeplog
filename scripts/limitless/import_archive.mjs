#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { pgEnvironment, literal, reporter, sql } from "./runtime.mjs";

export const columns = {
  source_payloads:["id","source","kind","source_id","revision","payload"],
  lifelogs:["id","title","markdown","start_time","end_time","updated_at","is_starred","source","payload_id"],
  transcript_segments:["lifelog_id","node_path","parent_path","ordinal","type","content","speaker_name","speaker_identifier","start_time","end_time","start_offset_ms","end_offset_ms","lifelog_start_time","extra_json"],
  chats:["id","summary","created_at","started_at","visibility","payload_id"],
  chat_messages:["chat_id","ordinal","message_id","text","role","user_name","created_at","tool_calls_json","tool_results_json","extra_json"],
  meetings:["id","title","start_time","end_time","description","participants","notes","summaries","transcript","payload_id"],
  reminders:["id","title","message_body","status","created_at","updated_at","due_at","completed_at","source_reference","payload_id"],
  pendants:["id","device_serial","firmware_version","payload_id"],
  user_preferences:["preferences","payload_id"],
};
const primary={source_payloads:["owner_id","id"],lifelogs:["owner_id","id"],transcript_segments:["owner_id","lifelog_id","node_path"],
  chats:["owner_id","id"],chat_messages:["owner_id","chat_id","ordinal"],meetings:["owner_id","id"],reminders:["owner_id","id"],
  pendants:["owner_id","id"],user_preferences:["owner_id"]};
function table(name){return (name==="source_payloads"?"limitless_private.":"public.")+name;}
export function batchSQL(rows, owner, archive, index, digest) {
  if(!/^[0-9a-f-]{36}$/i.test(owner)||!/^[0-9a-f]{64}$/.test(archive)||!/^[0-9a-f]{64}$/.test(digest)||!Number.isSafeInteger(index)||index<0)throw new Error("Invalid batch identity");
  const grouped=new Map();
  for(const item of rows) {
    if(!Object.hasOwn(columns,item.table)||!item.row||typeof item.row!=="object"||Array.isArray(item.row))throw new Error("Invalid export row");
    if(Object.keys(item.row).some(k=>!columns[item.table].includes(k)))throw new Error("Unexpected export column");
    grouped.set(item.table,(grouped.get(item.table)||0)+1);
  }
  let command="BEGIN;\nSELECT pg_advisory_xact_lock(hashtextextended("+literal(owner)+",103));\n";
  command+="CREATE TEMP TABLE incoming(kind text,body jsonb) ON COMMIT DROP;\nCOPY incoming FROM STDIN WITH (FORMAT csv);\n";
  for(const item of rows) {
    const raw=JSON.stringify(item.row);
    command+=item.table+',"'+raw.replaceAll('"','""')+'"\n';
  }
  command+="\\.\n";
  for(const [name,fields] of Object.entries(columns)) {
    if(!grouped.has(name))continue;
    const relation=table(name),all=["owner_id",...fields],pk=primary[name];
    const source="SELECT p.* FROM incoming s CROSS JOIN LATERAL jsonb_populate_record(NULL::"+relation+",s.body||jsonb_build_object('owner_id',"+literal(owner)+")) p WHERE s.kind="+literal(name);
    const selection="SELECT "+all.map(k=>"i."+k).join(",")+" FROM ("+source+") i";
    const update=fields.filter(k=>!pk.includes(k)).map(k=>k+"=excluded."+k).join(",");
    command+="INSERT INTO "+relation+"("+all.join(",")+") "+selection+" ON CONFLICT("+pk.join(",")+") "+(update?"DO UPDATE SET "+update:"DO NOTHING")+";\n";
    const joins=pk.map(k=>"t."+k+" = i."+k).join(" AND ");
    const same=all.map(k=>"t."+k+" IS NOT DISTINCT FROM i."+k).join(" AND ");
    command+="DO $check$ BEGIN IF EXISTS(SELECT 1 FROM ("+source+") i LEFT JOIN "+relation+" t ON "+joins+" WHERE NOT ("+same+")) THEN RAISE EXCEPTION 'Imported values did not verify'; END IF; END $check$;\n";
  }
  command+="INSERT INTO limitless_private.import_batches(owner_id,archive_id,batch_no,sha256,counts) VALUES("+
    literal(owner)+","+literal(archive)+","+index+","+literal(digest)+","+literal(JSON.stringify(Object.fromEntries(grouped)))+"::jsonb);\nCOMMIT;\n";
  return command;
}

export function committedTotalsSQL(owner,id) {
  if(!/^[0-9a-f-]{36}$/i.test(owner)||!/^[0-9a-f]{64}$/.test(id))throw new Error("Invalid archive identity");
  return "SELECT coalesce(json_object_agg(key,total),'{}') FROM (SELECT key,sum(value::bigint) AS total FROM limitless_private.import_batches b CROSS JOIN LATERAL jsonb_each_text(b.counts) WHERE owner_id="+literal(owner)+" AND archive_id="+literal(id)+" GROUP BY key) s;";
}

export async function importArchive(directory) {
  const {env,owner}=pgEnvironment();
  const dir=path.resolve(directory),manifest=JSON.parse(fs.readFileSync(path.join(dir,"manifest.json"),"utf8"));
  const {id,...body}=manifest;
  const canonical=(value)=>Array.isArray(value)?value.map(canonical):value&&typeof value==="object"?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
  if(manifest.version!==1||createHash("sha256").update(JSON.stringify(canonical(body))).digest("hex")!==id)throw new Error("Manifest checksum is invalid");
  // Refuse to conflate a new snapshot with an unfinished or previously imported one.
  const other=await sql("SELECT count(*) FROM limitless_private.import_batches WHERE owner_id="+literal(owner)+" AND archive_id<>"+literal(id)+";",env);
  if(other!=="0")throw new Error("A different archive snapshot is already installed; reconcile it explicitly");
  const existing=JSON.parse(await sql("SELECT coalesce(json_agg(json_build_object('batch',batch_no,'sha',sha256)),'[]') FROM limitless_private.import_batches WHERE owner_id="+literal(owner)+" AND archive_id="+literal(id)+";",env));
  const done=new Map(existing.map(r=>[r.batch,r.sha]));
  const report=reporter("limitless-import","Limitless text import",["Verify source","Import","Verify database"]);
  report.value.metrics=[{label:"Batches",done:done.size,total:manifest.chunks.length,unit:"batches",detail:"Verified and committed"}];
  try {
    for(let index=0;index<manifest.chunks.length;index++) {
      const chunk=manifest.chunks[index];
      if(!/^\d{6}\.jsonl\.gz$/.test(chunk.file))throw new Error("Invalid batch filename");
      let compressed;
      const deadline=Date.now()+180000;
      while(!compressed) {
        const rawFile=path.join(dir,chunk.file),encoded=rawFile+".b64";
        if(fs.existsSync(rawFile)) compressed=fs.readFileSync(rawFile);
        else if(fs.existsSync(encoded)) {
          const candidate=Buffer.from(fs.readFileSync(encoded,"utf8"),"base64");
          if(createHash("sha256").update(candidate).digest("hex")===chunk.sha256) {
            fs.writeFileSync(rawFile+".part",candidate,{mode:0o600});fs.renameSync(rawFile+".part",rawFile);compressed=candidate;
          }
        }
        if(!compressed) {
          if(Date.now()>deadline)throw new Error("Next source batch has not arrived; committed batches remain resumable");
          if(report.value.phase!=="Waiting for the next verified batch"){report.value.phase="Waiting for the next verified batch";report.value.stages[1].state="pending";report.publish();}
          await new Promise(resolve=>setTimeout(resolve,500));
        }
      }
      if(createHash("sha256").update(compressed).digest("hex")!==chunk.sha256)throw new Error("Source batch checksum differs");
      if(done.has(index)){if(done.get(index)!==chunk.sha256)throw new Error("Committed batch checksum differs");continue;}
      report.value.phase="Importing verified batches";report.value.stages[0].state="complete";report.value.stages[1].state="current";
      const text=gunzipSync(compressed,{maxOutputLength:32*1024*1024}).toString("utf8");
      const rows=text.trimEnd().split("\n").filter(Boolean).map(s=>JSON.parse(s));
      if(rows.length!==chunk.rows)throw new Error("Source batch row count differs");
      await sql(batchSQL(rows,owner,id,index,chunk.sha256),env);
      done.set(index,chunk.sha256);report.value.metrics[0].done=done.size;report.publish();
    }
    report.value.stages[1].state="complete";report.value.stages[2].state="current";report.value.phase="Verifying imported totals";report.publish();
    const actual=JSON.parse(await sql(committedTotalsSQL(owner,id),env));
    for(const [name,count] of Object.entries(manifest.counts))if(Number(actual[name])!==count)throw new Error("Committed totals differ from source manifest");
    for(const name of Object.keys(columns))await sql("ANALYZE "+table(name)+";",env);
    report.finish("complete","All source batches verified and committed");
    return {counts:manifest.counts,batches:done.size};
  } catch(error) {report.finish("error","Import stopped; committed batches remain resumable");throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {const result=await importArchive(process.argv[2]||"");console.log(JSON.stringify({status:"complete",...result}));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
