#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {pgEnvironment,sql,literal} from '../limitless/runtime.mjs';
export async function applyTrackingMigrations(env){
 for(const name of fs.readdirSync('supabase/migrations').filter(x=>/^\d+_tracking_.*\.sql$/.test(x)).sort()){
  const body=fs.readFileSync(path.join('supabase/migrations',name),'utf8');const digest=createHash('sha256').update(body).digest('hex');
  const exists=await sql("SELECT to_regclass('tracking_private.schema_migrations') IS NOT NULL",env);
  const prior=exists==='t'?await sql('SELECT sha256 FROM tracking_private.schema_migrations WHERE name='+literal(name),env):'';
  if(prior){if(prior!==digest)throw Error('Applied tracking migration hash changed');console.log(name+': already applied');continue;}
  await sql('BEGIN; SELECT pg_advisory_xact_lock(718421,902);\n'+body+'\nINSERT INTO tracking_private.schema_migrations(name,sha256) VALUES('+literal(name)+','+literal(digest)+'); COMMIT;',env);
  console.log(name+': applied');
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv[2]!=='apply')throw Error('Use apply for the versioned tracking migrations');
 await applyTrackingMigrations(pgEnvironment().env);
}
