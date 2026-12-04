#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationDir = path.join(root, "supabase/migrations");
const command = process.argv[2] || "status";
const psql = process.env.PSQL_BIN || "psql";
const pgctl = process.env.PG_CTL_BIN || "pg_ctl";
const initdb = process.env.INITDB_BIN || "initdb";
const files = fs.existsSync(migrationDir) ? fs.readdirSync(migrationDir)
  .filter(n => /^\d+_limitless_.*\.sql$/.test(n)).sort() : [];
const sqlQuote = s => "'" + s.replaceAll("'", "''") + "'";
let sensitive = [];
let childPid = null;
let cancelled = false;
for (const signal of ["SIGINT","SIGTERM"]) process.once(signal, () => {
  cancelled = true;
  if(childPid) {try{process.kill(childPid,"SIGTERM");}catch{}}
});
function redact(text) {
  let out = String(text);
  for (const secret of sensitive.filter(Boolean).sort((a,b) => b.length-a.length))
    out = out.replaceAll(secret, "[private]");
  return out.replace(/postgres(?:ql)?:\/\/\S+/gi, "[database URL]");
}
function run(bin, args, env, {input, timeout = 60_000, cwd = root} = {}) {
  if(cancelled && bin!==pgctl) return Promise.reject(new Error("Validation was stopped"));
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {cwd, env, stdio:["pipe","pipe","pipe"]});
    childPid = child.pid;
    let stdout = "", stderr = "", timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeout);
    child.stdout.on("data", b => { stdout += b; });
    child.stderr.on("data", b => { stderr += b; });
    child.on("error", error => { clearTimeout(timer); childPid=null; reject(error); });
    child.on("close", code => {
      clearTimeout(timer);childPid=null;
      if(code===0 && !timedOut) resolve(stdout);
      else reject(new Error(timedOut ? "Database command timed out" :
        redact(stderr.trim().slice(-6000)) || "Database command failed"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
function query(env, sql, timeout) {
  return run(psql, ["-X","-w","-qAt","-v","ON_ERROR_STOP=1"], env, {input:sql,timeout});
}
function productionEnv() {
  let runtime = process.env;
  if(process.env.LIMITLESS_ENV_FILE) {
    const profile = path.resolve(root, process.env.LIMITLESS_ENV_FILE);
    const stat = fs.lstatSync(profile);
    if(!stat.isFile() || stat.isSymbolicLink()) throw new Error("The selected profile must be a regular file");
    const {parseEnv} = require("node:util");
    if(!parseEnv) throw new Error("Explicit dotenv profiles require Node.js 20.12 or newer");
    try { runtime = parseEnv(fs.readFileSync(profile,"utf8")); }
    catch { throw new Error("Could not parse the selected dotenv profile"); }
  } else {
    require("@next/env").loadEnvConfig(root, true, {info(){},error(){}});
  }
  const raw = runtime.DATABASE_URL;
  if(!raw) throw new Error("DATABASE_URL is not configured");
  const u = new URL(raw);
  sensitive = [raw,u.password,decodeURIComponent(u.password),u.hostname,decodeURIComponent(u.username)];
  const local = ["localhost","127.0.0.1","::1"].includes(u.hostname);
  const sslmode = u.searchParams.get("sslmode");
  const ca = u.searchParams.get("sslrootcert");
  if(!local && (sslmode!=="verify-full" || !ca))
    throw new Error("Remote connections require sslmode=verify-full and sslrootcert");
  if(ca && !fs.statSync(path.resolve(root,ca)).isFile())
    throw new Error("The configured CA file is not a regular file");
  const env = {...process.env,PGHOST:u.hostname,PGPORT:u.port||"5432",
    PGDATABASE:decodeURIComponent(u.pathname.slice(1)),PGUSER:decodeURIComponent(u.username),
    PGPASSWORD:decodeURIComponent(u.password),PGCONNECT_TIMEOUT:"8",
    PGSSLMODE:local ? (sslmode||"disable") : "verify-full",
    PGAPPNAME:"limitless-schema",PGOPTIONS:"-c statement_timeout=60000 -c lock_timeout=10000"};
  delete env.PGHOSTADDR;delete env.PGSERVICE;
  if(ca) env.PGSSLROOTCERT=path.resolve(root,ca);else delete env.PGSSLROOTCERT;
  return env;
}
async function apply(env) {
  for(const name of files) {
    const body=fs.readFileSync(path.join(migrationDir,name),"utf8");
    const digest=createHash("sha256").update(body).digest("hex");
    const present=(await query(env,
      "SELECT to_regclass('limitless_private.schema_migrations') IS NOT NULL;")).trim()==="t";
    if(present) {
      const prior=(await query(env,"SELECT sha256 FROM limitless_private.schema_migrations WHERE name="+sqlQuote(name)+";")).trim();
      if(prior===digest) {console.log(name+": already applied");continue;}
      if(prior) throw new Error("An applied migration was edited: "+name);
    }
    const sql="BEGIN;\nSELECT pg_advisory_xact_lock(718421,901);\n"+
      "CREATE SCHEMA IF NOT EXISTS limitless_private;\n"+
      "REVOKE ALL ON SCHEMA limitless_private FROM PUBLIC, anon;\n"+
      "CREATE TABLE IF NOT EXISTS limitless_private.schema_migrations "+
      "(name text PRIMARY KEY,sha256 text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now());\n"+
      "REVOKE ALL ON limitless_private.schema_migrations FROM PUBLIC,anon,authenticated;\n"+
      body+"\nINSERT INTO limitless_private.schema_migrations(name,sha256) VALUES("+
      sqlQuote(name)+","+sqlQuote(digest)+");\nCOMMIT;\n";
    await query(env,sql);
    console.log(name+": applied");
  }
}
async function status(env) {
  const out=await query(env,String.raw`
BEGIN READ ONLY;
SELECT json_build_object(
  'server_version',current_setting('server_version_num'),
  'database_bytes',pg_database_size(current_database()),
  'tables',(SELECT count(*) FROM pg_tables WHERE schemaname='public'),
  'protected_tables',(SELECT count(*) FROM pg_tables WHERE schemaname='public' AND rowsecurity),
  'invalid_indexes',(SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT i.indisvalid),
  'pooler_backend_ssl',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())
);
COMMIT;`);
  console.log(out.trim());
}
function reporter() {
  const target=path.join(os.homedir(),".bb/processes/!000-limitless-postgres-check.json");
  fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  let stopped=false,serverPid=null;
  const stageLabels=["Prepare","Check","Load","Measure"];
  const report={id:"limitless-postgres-check",name:"Limitless database validation",path:root,
    status:"running",phase:"Preparing isolated database",stages:[],metrics:[],pids:[process.pid],
    updatedAt:Date.now(),stale:false,detail:"",retryAt:null};
  function publish(){
    if(stopped)return;
    report.updatedAt=Date.now();
    report.pids=[process.pid,serverPid,childPid].filter(Boolean);
    const temporary=target+"."+process.pid+".tmp";
    fs.writeFileSync(temporary,JSON.stringify(report),{mode:0o600});
    fs.renameSync(temporary,target);
  }
  const timer=setInterval(publish,10_000);
  return {
    stage(index,phase,metrics=[]){report.phase=phase;report.metrics=metrics;report.stages=stageLabels.map((label,i)=>({label,state:i<index?"complete":i===index?"current":"pending"}));publish();},
    server(pid){serverPid=pid;publish();},
    finish(error){clearInterval(timer);report.status=error?"error":"complete";
      report.phase=error?"Validation failed":"Validation completed";
      report.detail=error?"See the private validation log for diagnostics.":"";
      report.completedAt=Date.now();report.stages=report.stages.map(s=>({...s,state:error?s.state:"complete"}));
      publish();stopped=true;},
    start(){publish();}
  };
}
async function check() {
  const runtime=path.join(root,".limitless-db-check");
  fs.mkdirSync(runtime,{recursive:true,mode:0o700});
  const lockPath=path.join(runtime,"check.lock");
  let lock;
  try{lock=fs.openSync(lockPath,"wx",0o600);fs.writeFileSync(lock,String(process.pid));}
  catch{throw new Error("A validation lock exists; inspect its owner before retrying");}
  const work=fs.mkdtempSync(path.join(runtime,"run-"));
  const data=path.join(work,"data");
  // Darwin's Unix socket path limit is short even when the checkout is valid.
  const socket=fs.mkdtempSync(path.join(process.platform==="darwin"?"/tmp":os.tmpdir(),"pendant-pg-"));
  const env={...process.env,PGHOST:socket,PGPORT:"5432",PGDATABASE:"postgres",
    PGUSER:os.userInfo().username,PGSSLMODE:"disable",PGCONNECT_TIMEOUT:"5",
    PGOPTIONS:"-c statement_timeout=180000 -c lock_timeout=10000"};
  delete env.DATABASE_URL;delete env.PGPASSWORD;delete env.PGHOSTADDR;
  delete env.PGSERVICE;delete env.PGSSLROOTCERT;
  const progress=reporter();progress.start();progress.stage(0,"Preparing isolated database");
  let started=false,failure=null;
  try {
    await run(initdb,["-D",data,"--encoding=UTF8","--no-locale","--auth-local=trust","--auth-host=reject"],env);
    const shellQuote=s=>"'"+s.replaceAll("'","'\"'\"'")+"'";
    await run(pgctl,["-D",data,"-l",path.join(work,"postgres.log"),"-o",
      "-F -c listen_addresses='' -c unix_socket_directories="+shellQuote(socket)+" -c shared_buffers=256MB","-w","start"],env);
    started=true;
    progress.server(Number(fs.readFileSync(path.join(data,"postmaster.pid"),"utf8").split("\n")[0]));
    await query(env,String.raw`
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO authenticated,service_role;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,service_role;
GRANT USAGE ON SCHEMA public TO authenticated,service_role;`);
    await apply(env);
    const {applyTrackingMigrations}=await import("./tracking/db.mjs");
    await applyTrackingMigrations(env);
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/tracking.sql"),"utf8"))).trim());
    const {batchSQL:trackingBatchSQL,verifyArchive:verifyTrackingArchive}=await import("./tracking/import_archive.mjs");
    const trackingOwner="00000000-0000-4000-8000-000000000083";
    await query(env,"INSERT INTO auth.users(id) VALUES('"+trackingOwner+"');");
    const exampleText="Example, \"quoted\"\nUnicode 界";
    const rawSource='{"large":9007199254740993123,"unknown":"retained"}';
    await query(env,trackingBatchSQL([
      {table:"tracking_accounts",row:{toggl_user_id:18,timezone:"UTC",profile:{id:18},source_watermark:"2026-01-01T00:00:00Z"}},
      {table:"tracking_workspaces",row:{source_id:32,name:"Example workspace",payload:{}}},
      {table:"time_entries",row:{legacy_id:101,toggl_id:101,workspace_source_id:32,user_source_id:18,description:exampleText,description_sha256:createHash("sha256").update(exampleText).digest("hex"),start_time:"2026-01-01T00:00:00Z",stop_time:"2026-01-01T00:00:00Z",duration_ms:0,source_observed_at:"2026-01-01T00:00:00Z",source_local_date:"2026-01-01"}},
      {table:"source_records",row:{kind:"entries",source_id:"101",sha256:createHash("sha256").update(rawSource).digest("hex"),payload_text:rawSource,payload:JSON.parse(rawSource),observed_at:"2026-01-01T00:00:00Z"}}
    ],trackingOwner,"c".repeat(64),0,"d".repeat(64)));
    if((await query(env,"SELECT payload->>'large' FROM tracking_private.source_records WHERE owner_id='"+trackingOwner+"';")).trim()!=="9007199254740993123")throw Error("Tracking source integer precision changed");
    await verifyTrackingArchive({descriptions_sha256:createHash("sha256").update("101:"+createHash("sha256").update(exampleText).digest("hex")+"\n").digest("hex"),counts:{tracking_accounts:1,tracking_workspaces:1,time_entries:1,source_records:1},months:{"2026-01":{entries:1,duration_ms:0,zero:1,long:0,running:0,deleted:0,over20:1,over2000:0,over2500:0,over2950:0}}},env,trackingOwner);
    console.log("Tracking COPY, raw source bytes, integer precision and transactional verification passed");
    progress.stage(1,"Checking literal search, pagination, and access isolation");
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/task_extraction.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-collection.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-mobile.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-activity.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-continuous.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-duplicates.sql"),"utf8"))).trim());
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-diagnostics.sql"),"utf8"))).trim());
    const {batchSQL,committedTotalsSQL}=await import("./limitless/import_archive.mjs");
    const fixtureOwner="00000000-0000-4000-8000-000000000008";
    const fixturePayload="10000000-0000-4000-8000-000000000008";
    await query(env,"INSERT INTO auth.users(id) VALUES('"+fixtureOwner+"');");
    await query(env,batchSQL([
      {table:"source_payloads",row:{id:fixturePayload,source:"example",kind:"lifelogs",source_id:"import-example",revision:"1",payload:{retained:"Example raw value"}}},
      {table:"lifelogs",row:{id:"import-example",title:"Example imported recording",markdown:"Literal 75%_done!\nNext line.",start_time:"2026-01-01T00:00:00Z",end_time:null,updated_at:null,is_starred:true,source:"example",payload_id:fixturePayload}},
      {table:"transcript_segments",row:{lifelog_id:"import-example",node_path:"0",parent_path:null,ordinal:0,type:"blockquote",content:"Literal 75%_done!\nNext line.",speaker_name:null,speaker_identifier:null,start_time:null,end_time:null,start_offset_ms:0,end_offset_ms:20,lifelog_start_time:"2026-01-01T00:00:00Z",extra_json:{confidence:0.9}}}
    ],fixtureOwner,"a".repeat(64),0,"b".repeat(64)));
    const totals=JSON.parse(await query(env,committedTotalsSQL(fixtureOwner,"a".repeat(64))));
    if(totals.source_payloads!==1||totals.lifelogs!==1||totals.transcript_segments!==1)throw new Error("Final importer totals did not reconcile");
    console.log("Importer COPY, typed values, references and transactional verification passed");
    const arg=process.argv.find(a=>a.startsWith("--benchmark-rows="));
    const rows=arg?Number(arg.split("=")[1]):100_000;
    if(!Number.isInteger(rows)||rows<10_000||rows>3_100_000)
      throw new Error("Benchmark rows must be between 10000 and 3100000");
    progress.stage(2,"Loading generated benchmark records");
    const setup=fs.readFileSync(path.join(root,"supabase/tests/limitless-benchmark.sql"),"utf8")
      .replaceAll("__ROWS__",String(rows));
    await query(env,setup,180_000);
    const batch=fs.readFileSync(path.join(root,"supabase/tests/limitless-benchmark-batch.sql"),"utf8");
    for(let first=1;first<=rows;first+=100_000) {
      const last=Math.min(rows,first+99_999);
      const inserted=Number((await query(env,batch.replaceAll("__FIRST__",String(first)).replaceAll("__LAST__",String(last)),180_000)).trim());
      if(inserted!==last-first+1)throw new Error("A benchmark batch returned an unexpected row count");
      progress.stage(2,"Loading generated benchmark records",
        [{label:"Loaded nodes",done:last,total:rows,unit:"nodes",detail:"Generated benchmark data"}]);
    }
    progress.stage(2,"Building literal-search and retrieval indexes",
      [{label:"Loaded nodes",done:rows,total:rows,unit:"nodes",detail:"Generated benchmark data"}]);
    console.log((await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-benchmark-indexes.sql"),"utf8"),360_000)).trim());
    progress.stage(3,"Measuring indexed search and retrieval",
      [{label:"Indexed rows",done:rows,total:rows,unit:"nodes",detail:"Generated benchmark data"}]);
    const output=await query(env,fs.readFileSync(path.join(root,"supabase/tests/limitless-plans.sql"),"utf8"),180_000);
    fs.writeFileSync(path.join(runtime,"benchmark-plans.jsonl"),output,{mode:0o600});
    console.log("Benchmark plans saved under the ignored validation directory.");
    console.log(output.trim());
  }catch(error){failure=error;throw error;}
  finally {
    let serverStopped=!started && !fs.existsSync(path.join(data,"postmaster.pid"));
    if(started || fs.existsSync(path.join(data,"postmaster.pid"))){
      try{await run(pgctl,["-D",data,"-m","fast","-w","stop"],env);serverStopped=true;}
      catch(error){failure ||= error; console.error("The task-owned database could not be stopped; runtime files retained.");}
    }
    if(serverStopped)fs.rmSync(socket,{recursive:true,force:true});
    progress.finish(failure);
    fs.closeSync(lock);fs.unlinkSync(lockPath);
    if(!failure){
      const free=()=>{const s=fs.statfsSync(runtime);return s.bavail*s.bsize;};
      const before=free();
      fs.rmSync(work,{recursive:true,force:true});
      const after=free();
      console.log(JSON.stringify({runtime_cleanup_free_bytes_before:before,
        runtime_cleanup_free_bytes_after:after,free_bytes_change:after-before}));
    }
    if(failure && !process.exitCode)process.exitCode=1;
  }
}
try {
  if(command==="apply") await apply(productionEnv());
  else if(command==="status") await status(productionEnv());
  else if(command==="verify") console.log((await query(productionEnv(),fs.readFileSync(path.join(root,"supabase/tests/limitless.sql"),"utf8"))).trim());
  else if(command==="check") await check();
  else throw new Error("Usage: node scripts/limitless-db.mjs status|apply|verify|check [--benchmark-rows=100000]");
}catch(error){console.error(redact(error.message));process.exitCode=1;}
