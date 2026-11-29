#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {pgEnvironment,sql,literal} from '../limitless/runtime.mjs';
import {batchSQL,verifyArchive} from './import_archive.mjs';
import {reporter} from './progress.mjs';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const [baseFile,directory]=process.argv.slice(2),base=JSON.parse(fs.readFileSync(baseFile,'utf8')),manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
const hash=value=>createHash('sha256').update(value).digest('hex');
for(const value of [base,manifest]){const {id,...body}=value;if(hash(JSON.stringify(canonical(body)))!==id)throw Error('Manifest checksum differs');}
const cutoff=Date.parse(base.watermark);if(!Number.isFinite(cutoff)||Date.parse(manifest.watermark)<cutoff||base.user_id!==manifest.user_id)throw Error('Invalid incremental source boundary');
const {env,owner}=pgEnvironment();
const binding=await sql('SELECT toggl_user_id FROM public.tracking_accounts WHERE owner_id='+literal(owner)+' AND imported_at IS NOT NULL AND NOT storage_enabled',env);
if(binding!==String(manifest.user_id))throw Error('Import binding or cutover state differs');
if(await sql('SELECT EXISTS(SELECT 1 FROM auth.users WHERE id='+literal(owner)+' AND lower(email)='+literal(env.APP_OWNER_EMAIL.toLowerCase())+')',env)!=='t')throw Error('Configured Auth owner differs');
const archive=hash('delta:'+base.id+':'+manifest.id);
const saved=JSON.parse(await sql("SELECT coalesce(json_agg(json_build_object('batch',batch_no,'sha',sha256)),'[]') FROM tracking_private.import_batches WHERE owner_id="+literal(owner)+' AND archive_id='+literal(archive),env));const done=new Map(saved.map(x=>[x.batch,x.sha]));
const report=reporter('tracking-delta','Time-tracking final refresh',['Refresh','Import','Verify']);
const changed=new Set();let entries=0,revisions=0,batch=0;
try{
 for(const chunk of manifest.chunks){
  if(!/^\d{6}\.jsonl\.gz$/.test(chunk.file))throw Error('Invalid chunk name');
  const bytes=fs.readFileSync(path.join(directory,chunk.file));if(hash(bytes)!==chunk.sha256)throw Error('Chunk checksum differs');
  const all=gunzipSync(bytes,{maxOutputLength:16000000}).toString('utf8').trimEnd().split('\n').filter(Boolean).map(JSON.parse);
  if(all.length!==chunk.rows)throw Error('Chunk count differs');
  const rows=all.filter(item=>{
   if(item.table==='time_entries'){const keep=Date.parse(item.row.source_observed_at)>cutoff;if(keep)changed.add(item.row.legacy_id);return keep;}
   if(item.table==='time_entry_tags')return changed.has(item.row.entry_legacy_id);
   if(item.table==='source_records')return Date.parse(item.row.observed_at)>cutoff;
   return true;
  });
  if(!rows.length)continue;
  const digest=hash(JSON.stringify(rows));
  if(done.has(batch)){if(done.get(batch)!==digest)throw Error('Committed delta checksum differs');}
  else await sql(batchSQL(rows,owner,archive,batch,digest),env);
  batch++;entries+=rows.filter(x=>x.table==='time_entries').length;revisions+=rows.filter(x=>x.table==='source_records').length;
  report.value.phase='Saving changes since the initial snapshot';report.value.stages[0].state='complete';report.value.stages[1].state='current';report.value.metrics=[{label:'Updated entries saved',done:entries,unit:'entries'},{label:'Source revisions saved',done:revisions,unit:'revisions'}];report.publish();
 }
 report.value.phase='Checking the complete database against refreshed source';report.value.stages[1].state='complete';report.value.stages[2].state='current';report.publish();
 await verifyArchive(manifest,env,owner,phase=>{report.value.phase=phase;report.publish();});
 await sql('UPDATE public.tracking_accounts SET imported_at=now() WHERE owner_id='+literal(owner),env);
 report.finish('complete','Full description hashes, table counts and monthly totals match the refreshed source');
 console.log(JSON.stringify({entriesUpdated:entries,sourceRevisionsSaved:revisions,counts:manifest.counts,descriptions:'matched',monthlyTotals:'matched'}));
}catch(error){report.finish('needs-attention','Committed refresh batches can be resumed');console.error(error.message);process.exitCode=1;}
