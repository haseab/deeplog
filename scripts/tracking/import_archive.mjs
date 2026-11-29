#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {pgEnvironment,literal,sql} from '../limitless/runtime.mjs';
import {reporter} from './progress.mjs';
export const columns={
 tracking_accounts:['toggl_user_id','timezone','profile','source_watermark'],
 tracking_workspaces:['source_id','name','organization_id','payload'],
 tracking_projects:['source_id','workspace_source_id','name','active','color','payload','partial_metadata'],
 tracking_tags:['source_id','workspace_source_id','name','payload'],
 tracking_tasks:['source_id','project_source_id','name','payload','partial_metadata'],
 time_entries:['legacy_id','toggl_id','workspace_source_id','user_source_id','project_source_id','task_source_id','description','description_sha256','start_time','stop_time','duration_ms','source_duration_seconds','billable','deleted_at','source_updated_at','source_observed_at','source_local_date'],
 time_entry_tags:['entry_legacy_id','tag_source_id','ordinal'],
 source_records:['kind','source_id','sha256','payload_text','payload','observed_at'],
};
const pks={tracking_accounts:[],tracking_workspaces:['source_id'],tracking_projects:['source_id'],tracking_tags:['source_id'],tracking_tasks:['source_id'],time_entries:['legacy_id'],time_entry_tags:['entry_legacy_id','tag_source_id'],source_records:['kind','source_id','sha256']};
const relation=name=>(name==='source_records'?'tracking_private.':'public.')+name;
export function batchSQL(rows,owner,archive,index,digest){
 if(!/^[0-9a-f-]{36}$/i.test(owner)||!/^[0-9a-f]{64}$/.test(archive)||!/^[0-9a-f]{64}$/.test(digest)||!Number.isSafeInteger(index)||index<0)throw Error('Invalid batch identity');
 const grouped=new Map();
 for(const item of rows){
  if(!Object.hasOwn(columns,item.table)||!item.row||typeof item.row!=='object'||Array.isArray(item.row)||Object.keys(item.row).some(k=>!columns[item.table].includes(k)))throw Error('Invalid import columns');
  grouped.set(item.table,(grouped.get(item.table)??0)+1);
 }
 let command='BEGIN; SELECT pg_advisory_xact_lock(hashtextextended('+literal(owner)+',104));\nCREATE TEMP TABLE incoming(kind text,body jsonb) ON COMMIT DROP;\nCOPY incoming FROM STDIN WITH(FORMAT csv);\n';
 for(const item of rows)command+=item.table+',"'+JSON.stringify(item.row).replaceAll('"','""')+'"\n';
 command+='\\.\n';
 for(const [name,allowed]of Object.entries(columns)){
  if(!grouped.has(name))continue;
  const fields=allowed.filter(k=>rows.some(x=>x.table===name&&Object.hasOwn(x.row,k))||name==='source_records'&&k==='payload');
  const table=relation(name),pk=['owner_id',...pks[name]],all=['owner_id',...fields];
  const body="s.body||jsonb_build_object('owner_id',"+literal(owner)+')'+(name==='source_records'?"||jsonb_build_object('payload',(s.body->>'payload_text')::jsonb)":'');
  const source='SELECT p.* FROM incoming s CROSS JOIN LATERAL jsonb_populate_record(NULL::'+table+','+body+') p WHERE s.kind='+literal(name);
  if(name==='time_entries')command+='DELETE FROM public.time_entry_tags t USING ('+source+') i,public.time_entries e WHERE t.owner_id=i.owner_id AND t.entry_legacy_id=i.legacy_id AND e.owner_id=i.owner_id AND e.legacy_id=i.legacy_id AND e.revision=0;\n';
  const update=fields.filter(k=>!pk.includes(k)).map(k=>k+'=excluded.'+k).join(',');
  command+='INSERT INTO '+table+'('+all.join(',')+') SELECT '+all.map(k=>'i.'+k).join(',')+' FROM ('+source+') i ON CONFLICT('+pk.join(',')+') DO UPDATE SET '+update+(name==='time_entries'?' WHERE public.time_entries.revision=0':'')+';\n';
  const join=pk.map(k=>'t.'+k+'=i.'+k).join(' AND '),same=all.map(k=>'t.'+k+' IS NOT DISTINCT FROM i.'+k).join(' AND ');
  command+='DO $verify$ BEGIN IF EXISTS(SELECT 1 FROM ('+source+') i LEFT JOIN '+table+' t ON '+join+' WHERE NOT('+same+')) THEN RAISE EXCEPTION \'Imported values differ\'; END IF; END $verify$;\n';
 }
 command+='INSERT INTO tracking_private.import_batches(owner_id,archive_id,batch_no,sha256,counts) VALUES('+[literal(owner),literal(archive),index,literal(digest),literal(JSON.stringify(Object.fromEntries(grouped)))+'::jsonb'].join(',')+');\nCOMMIT;';
 return command;
}
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
export async function verifyArchive(manifest,env,owner,progress=()=>{}){
  progress("Checking all description hashes");
  const hash=await sql("SELECT encode(sha256(convert_to(string_agg(legacy_id::text||':'||description_sha256||E'\\n','' ORDER BY legacy_id),'UTF8')),'hex') FROM public.time_entries WHERE owner_id="+literal(owner),env);
  if(hash!==manifest.descriptions_sha256)throw Error('Database description hashes differ from source');
  progress("Checking monthly timing and description totals");
  const months=JSON.parse(await sql(`
    WITH measured AS MATERIALIZED (
      SELECT source_local_date,deleted_at,duration_ms,length(description) AS description_length
      FROM public.time_entries WHERE owner_id=${literal(owner)}
    )
    SELECT coalesce(json_object_agg(period_key,stats),'{}') FROM (
      SELECT to_char(source_local_date,'YYYY-MM') AS period_key,json_build_object(
        'entries',count(*),'duration_ms',coalesce(sum(duration_ms) FILTER(WHERE deleted_at IS NULL),0),
        'zero',count(*) FILTER(WHERE deleted_at IS NULL AND duration_ms=0),
        'long',count(*) FILTER(WHERE deleted_at IS NULL AND duration_ms>86400000),
        'running',count(*) FILTER(WHERE duration_ms IS NULL),'deleted',count(*) FILTER(WHERE deleted_at IS NOT NULL),
        'over20',count(*) FILTER(WHERE description_length>20),'over2000',count(*) FILTER(WHERE description_length>2000),
        'over2500',count(*) FILTER(WHERE description_length>2500),'over2950',count(*) FILTER(WHERE description_length>2950)
      ) AS stats FROM measured GROUP BY 1
    ) s`,env));
  if(JSON.stringify(canonical(months))!==JSON.stringify(canonical(manifest.months)))throw Error('Monthly counts or durations differ');
  for(const [name,count]of Object.entries(manifest.counts)){progress('Checking saved '+name.replaceAll('_',' ')+' count');const n=await sql('SELECT count(*) FROM '+relation(name)+' WHERE owner_id='+literal(owner),env);if(Number(n)!==count)throw Error('Final table count differs: '+name);}
}
export async function importArchive(directory){
 const {env,owner}=pgEnvironment();const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));const {id,...body}=manifest;
 if(manifest.version!==1||createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex')!==id)throw Error('Import manifest checksum mismatch');
 const ownerValid=await sql('SELECT EXISTS(SELECT 1 FROM auth.users WHERE id='+literal(owner)+' AND lower(email)='+literal(env.APP_OWNER_EMAIL.toLowerCase())+');',env);
 if(ownerValid!=='t')throw Error('Configured Auth owner does not exist or email differs');
 if(await sql('SELECT EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id='+literal(owner)+' AND storage_enabled);',env)==='t')throw Error('Historical import is disabled after storage cutover; use incremental synchronization');
 const binding=await sql('SELECT toggl_user_id FROM public.tracking_accounts WHERE owner_id='+literal(owner),env);if(binding&&binding!==String(manifest.user_id))throw Error('Source account differs from existing database binding');
 const existing=JSON.parse(await sql("SELECT coalesce(json_agg(json_build_object('batch',batch_no,'sha',sha256)),'[]') FROM tracking_private.import_batches WHERE owner_id="+literal(owner)+' AND archive_id='+literal(id),env));const done=new Map(existing.map(r=>[r.batch,r.sha]));
 const report=reporter('tracking-import','Time-tracking database import',['Source','Import','Verify']);const committed=JSON.parse(await sql("SELECT coalesce(json_object_agg(key,total),'{}') FROM(SELECT key,sum(value::bigint) total FROM tracking_private.import_batches CROSS JOIN LATERAL jsonb_each_text(counts) WHERE owner_id="+literal(owner)+' AND archive_id='+literal(id)+' GROUP BY key) s',env));
 const progress=(raw=false)=>{const values=[{label:'Time entries saved',done:Number(committed.time_entries??0),total:manifest.counts.time_entries,unit:'entries',detail:''},{label:'Source revisions saved',done:Number(committed.source_records??0),total:manifest.counts.source_records,unit:'revisions',detail:''}];report.value.metrics=raw?values.reverse():values;report.publish();};progress();
 try{
  for(const [index,chunk]of manifest.chunks.entries()){
   if(!/^\d{6}\.jsonl\.gz$/.test(chunk.file))throw Error('Invalid batch filename');
   const bytes=fs.readFileSync(path.join(directory,chunk.file));if(createHash('sha256').update(bytes).digest('hex')!==chunk.sha256)throw Error('Source batch checksum mismatch');
   if(done.has(index)){if(done.get(index)!==chunk.sha256)throw Error('Committed checksum mismatch');continue;}
   const rows=gunzipSync(bytes,{maxOutputLength:16000000}).toString('utf8').trimEnd().split('\n').filter(Boolean).map(JSON.parse);if(rows.length!==chunk.rows)throw Error('Batch row count mismatch');
   report.value.phase='Saving verified source batches';report.value.stages[0].state='complete';report.value.stages[1].state='current';report.publish();
   await sql(batchSQL(rows,owner,id,index,chunk.sha256),env);done.set(index,chunk.sha256);for(const row of rows)committed[row.table]=Number(committed[row.table]??0)+1;progress(rows.some(x=>x.table==='source_records'));
  }
  report.value.phase='Verifying database descriptions and timing totals';report.value.stages[0].state='complete';report.value.stages[1].state='complete';report.value.stages[2].state='current';report.publish();
  const actual=JSON.parse(await sql("SELECT coalesce(json_object_agg(key,total),'{}') FROM(SELECT key,sum(value::bigint) total FROM tracking_private.import_batches CROSS JOIN LATERAL jsonb_each_text(counts) WHERE owner_id="+literal(owner)+' AND archive_id='+literal(id)+' GROUP BY key) s',env));
  for(const [name,count]of Object.entries(manifest.counts))if(Number(actual[name])!==count)throw Error('Committed import totals differ');
  await verifyArchive(manifest,env,owner,phase=>{report.value.phase=phase;report.publish();});
  await sql('UPDATE public.tracking_accounts SET imported_at=now() WHERE owner_id='+literal(owner),env);
  report.finish('complete','Descriptions, source payloads, references and monthly totals verified');return {archive:id,counts:manifest.counts,descriptionHashes:'matched',monthlyTotals:'matched'};
 }catch(error){report.finish('needs-attention','Import stopped; committed batches can be resumed');throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{console.log(JSON.stringify(await importArchive(process.argv[2])));}catch(error){console.error(error.message);process.exitCode=1;}}
