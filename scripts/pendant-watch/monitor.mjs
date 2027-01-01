import {pathToFileURL} from "node:url";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {card,messages} from "./card.mjs";

// Run from the configured service checkout. Never forward its environment to BB.
const {reporter,pgEnvironment,sql} = await import(pathToFileURL(process.cwd()+"/scripts/limitless/runtime.mjs"));
const report = reporter("pendant-watchdog","Pendant health",["Checking independently"]);
let stopped = false, timer;
function stop() {
  stopped = true; clearTimeout(timer);
  report.finish("not-running","Status reader stopped");
}
for (const signal of ["SIGTERM","SIGINT"]) process.once(signal,stop);
const run = promisify(execFile);
const bbEnv = Object.fromEntries(["HOME","PATH","USER","TMPDIR"].map(k=>[k,process.env[k]]));
async function check() {
  try {
    const {owner,env} = pgEnvironment();
    env.PGOPTIONS="-c statement_timeout=10000 -c lock_timeout=2000";
    const row = JSON.parse(await sql(`select json_build_object(
      'checked_at',checked_at,'health',health,'dispatch_at',dispatch_at,'direct',push_token is not null and dispatch_ready and dispatch_at>now()-interval '12 minutes',
      'result',result,'notified',notified,'attempts',attempts,
      'history',(select coalesce(json_agg(json_build_array(floor(extract(epoch from s.checked_at)*1000),s.health->'pending')
       order by s.checked_at),'[]') from pendant_watch.samples s where s.owner_id=d.owner_id and s.checked_at>now()-interval '24 hours'))
       from pendant_watch.devices d where owner_id='${owner}';`,env));
    if(stopped)return;
    Object.assign(report.value,card(row));report.publish();
    if(process.argv.includes("--deliver") && !row.direct) {
      const claim = JSON.parse(await sql(`select coalesce(pendant_watch.take('${owner}','bb'),'null');`,env));
      if(claim && !stopped && claim.visible && /^[a-f0-9-]{36}$/.test(claim.ticket) && messages[claim.reason]) {
        let result="failed";
        try {
          const {stdout}=await run("bb",["push-notifications","send","--title","Pendant","--body",messages[claim.reason],"--json"],
            {env:bbEnv,timeout:15000});
          if(JSON.stringify(JSON.parse(stdout)).includes('"mobile"')) result="accepted";
        } catch {}
        await sql(`select pendant_watch.finish('${owner}','${claim.ticket}','${result}');`,env);
      }
    }
  } catch {
    Object.assign(report.value,{phase:"Database check unavailable",status:"needs-attention",
      detail:"Retrying in one minute",stages:[],metrics:[],chart:undefined});
    report.publish();
  } finally { if(!stopped) timer=setTimeout(check,60000); }
}
await check();
