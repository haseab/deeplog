import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import nextEnv from "@next/env";

export function configuration() {
  nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
  return process.env;
}
export function pgEnvironment() {
  const env = configuration();
  if (!env.DATABASE_URL || !env.APP_OWNER_ID) throw new Error("Database URL and owner ID are required");
  if (!/^[0-9a-f-]{36}$/i.test(env.APP_OWNER_ID)) throw new Error("Invalid owner ID");
  const u = new URL(env.DATABASE_URL);
  if (decodeURIComponent(u.password) === "[YOUR-DATABASE-PASSWORD]" || !u.password) throw new Error("Database password is not configured");
  const local = ["localhost","127.0.0.1","::1"].includes(u.hostname);
  if (!local && (u.searchParams.get("sslmode") !== "verify-full" || !u.searchParams.get("sslrootcert"))) throw new Error("Verified database TLS must be configured");
  const pg = { ...env, PGHOST:u.hostname, PGPORT:u.port || "5432", PGDATABASE:decodeURIComponent(u.pathname.slice(1)),
    PGUSER:decodeURIComponent(u.username), PGPASSWORD:decodeURIComponent(u.password), PGCONNECT_TIMEOUT:"8",
    PGSSLMODE:local ? "disable" : "verify-full", PGOPTIONS:"-c statement_timeout=120000 -c lock_timeout=10000" };
  const ca=u.searchParams.get("sslrootcert");if(ca)pg.PGSSLROOTCERT=path.resolve(ca);
  delete pg.PGSERVICE; delete pg.PGHOSTADDR;
  return { env:pg, owner:env.APP_OWNER_ID };
}
export async function sql(command, env) {
  const p=spawn("psql",["-X","-q","-t","-A","-v","ON_ERROR_STOP=1","-v","VERBOSITY=sqlstate"],{env,stdio:["pipe","pipe","pipe"]});
  const out=[],errors=[];
  p.stdout.on("data",c=>out.push(c));p.stderr.on("data",c=>errors.push(c));
  p.stdin.on("error",()=>{});p.stdin.end(command);
  const code=await new Promise((resolve,reject)=>{p.on("exit",resolve);p.on("error",reject);});
  if(code!==0) {
    // COPY errors can include source text. Never forward provider/process output.
    const match=Buffer.concat(errors).toString("utf8").match(/ERROR:\s+([0-9A-Z]{5})/);
    throw new Error("Database operation failed"+(match?" ("+match[1]+")":"")+"; no failed batch was marked complete");
  }
  return Buffer.concat(out).toString("utf8").trim();
}
export function reporter(id,name,stages) {
  const dir=path.join(os.homedir(),".bb/processes");fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"00-00-00-"+id+".json");
  const value={id,name,path:process.cwd(),status:"running",phase:stages[0],stages:stages.map((label,i)=>({label,state:i===0?"current":"pending"})),
    metrics:[],pids:[process.pid],updatedAt:Date.now(),stale:false,detail:"",retryAt:null};
  let stopped=false;
  function publish(){if(stopped)return;value.updatedAt=Date.now();fs.writeFileSync(file+".tmp",JSON.stringify(value));fs.renameSync(file+".tmp",file);}
  const interval=setInterval(publish,10000);publish();
  return {value,publish,finish(status,detail=""){clearInterval(interval);value.status=status;value.detail=detail;
    value.completedAt=Date.now();if(status==="complete")value.stages.forEach(s=>s.state="complete");publish();stopped=true;}};
}
export function literal(value){return "'"+String(value).replaceAll("'","''")+"'";}
