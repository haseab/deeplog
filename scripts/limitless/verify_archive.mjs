#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pgEnvironment, literal, reporter, sql } from "./runtime.mjs";
import { columns, committedTotalsSQL } from "./import_archive.mjs";

const directory = path.resolve(process.argv[2] || "");
const manifest = JSON.parse(fs.readFileSync(path.join(directory,"manifest.json"),"utf8"));
const {env,owner} = pgEnvironment();
const report = reporter("limitless-verification","Archive verification",["Row totals","Search and retrieval"]);
try {
  const committed = JSON.parse(await sql(committedTotalsSQL(owner,manifest.id),env));
  const actual = {};
  for (const name of Object.keys(columns)) {
    const relation = (name === "source_payloads" ? "limitless_private." : "public.") + name;
    actual[name] = Number(await sql("SELECT count(*) FROM " + relation + " WHERE owner_id=" + literal(owner),env));
    if (Number(committed[name]) !== manifest.counts[name] || actual[name] !== manifest.counts[name]) {
      throw new Error("Archive row totals differ; reconcile concurrent capture or archive changes");
    }
  }
  const span = JSON.parse(await sql("SELECT json_build_object('from',min(start_time),'through',max(end_time)) FROM public.lifelogs WHERE owner_id="+literal(owner),env));
  const batches = Number(await sql("SELECT count(*) FROM limitless_private.import_batches WHERE owner_id="+literal(owner)+" AND archive_id="+literal(manifest.id),env));
  if (batches !== manifest.chunks.length) throw new Error("Archive batch total differs");
  report.value.stages[0].state="complete"; report.value.stages[1].state="current";
  report.value.phase="Measuring database queries";report.publish();
  const record = JSON.parse(await sql("SELECT json_build_object('id',id) FROM public.lifelogs WHERE owner_id="+literal(owner)+" ORDER BY start_time DESC,id DESC LIMIT 1",env));
  // Keep the sampled private phrase inside this process. Reports contain no text or record IDs.
  const phrase = await sql("SELECT substring(content FROM 1 FOR 36) FROM public.transcript_segments WHERE owner_id="+literal(owner)+" AND char_length(content)>100 AND content ~ '[[:alnum:]]{3}' ORDER BY lifelog_start_time DESC,lifelog_id DESC,ordinal DESC LIMIT 1",env);
  const claims = "BEGIN; SET LOCAL request.jwt.claim.sub="+literal(owner)+"; ";
  const tests = {
    timeline: "SELECT * FROM public.list_lifelogs(50)",
    recordMetadata: "SELECT public.get_lifelog("+literal(record.id)+",false,false)",
    transcriptPage: "SELECT * FROM public.get_transcript_segments("+literal(record.id)+",-1,200)",
    literalSearch: "SELECT * FROM public.search_transcript_segments("+literal(phrase)+",50)"
  };
  const timings = {};
  for (const [name,query] of Object.entries(tests)) {
    const values=[];
    for(let i=0;i<5;i++) {
      const plan=JSON.parse(await sql(claims+"SET LOCAL ROLE authenticated; EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) "+query+"; ROLLBACK;",env));
      values.push(plan[0]["Execution Time"]);
    }
    values.sort((a,b)=>a-b);
    timings[name]={minMs:values[0],medianMs:values[2],maxMs:values[4],samples:5};
  }
  const pattern="%"+phrase.replaceAll("!","!!").replaceAll("%","!%").replaceAll("_","!_")+"%";
  const plan=JSON.parse(await sql("EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) SELECT lifelog_id,node_path,ordinal FROM public.transcript_segments WHERE owner_id="+literal(owner)+" AND content LIKE "+literal(pattern)+" ESCAPE '!' ORDER BY lifelog_start_time DESC,lifelog_id DESC,ordinal DESC LIMIT 50",env));
  const indexNames=[],nodeTypes=[];
  function walk(node){nodeTypes.push(node["Node Type"]);if(node["Index Name"])indexNames.push(node["Index Name"]);for(const child of node.Plans||[])walk(child);}
  walk(plan[0].Plan);
  const result={verifiedAt:new Date().toISOString(),batches,counts:actual,recordingRange:span,databaseTimings:timings,searchPlan:{indexNames,nodeTypes}};
  const target=path.resolve(".limitless-db-check/archive-verification.json");
  fs.writeFileSync(target,JSON.stringify(result,null,2),{mode:0o600});
  report.finish("complete","Manifest, committed batches and database row totals match");
  console.log(JSON.stringify(result));
} catch(error) {
  report.finish("error","Archive verification needs attention");
  console.error(error.message);process.exitCode=1;
}

