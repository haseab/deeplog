#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {reporter} from "./runtime.mjs";
import {createHash} from "node:crypto";

const dir=path.resolve(process.argv[2]||"");
const manifest=JSON.parse(fs.readFileSync(path.join(dir,"manifest.json"),"utf8"));
if(manifest.version!==1||!Array.isArray(manifest.chunks))throw new Error("Invalid export manifest");
const progress=reporter("limitless-receive","Verify transferred archive",["Verify","Decode"]);
progress.value.metrics=[{label:"Batches",done:0,total:manifest.chunks.length,unit:"batches",detail:"Source checksum verified"}];
try {
for(const chunk of manifest.chunks) {
 if(!/^\d{6}\.jsonl\.gz$/.test(chunk.file)||!/^[a-f0-9]{64}$/.test(chunk.sha256))throw new Error("Invalid batch identity");
 const target=path.join(dir,chunk.file),encoded=target+".b64";
 const data=fs.existsSync(target)?fs.readFileSync(target):Buffer.from(fs.readFileSync(encoded,"utf8"),"base64");
 if(createHash("sha256").update(data).digest("hex")!==chunk.sha256)throw new Error("Received batch checksum differs");
 if(!fs.existsSync(target)){fs.writeFileSync(target+".part",data,{mode:0o600});fs.renameSync(target+".part",target);}
 if(fs.existsSync(encoded))fs.unlinkSync(encoded);
 progress.value.metrics[0].done++;progress.publish();
}
progress.finish("complete","Every received batch checksum matched");
} catch(error) {progress.finish("error","Received data did not verify");throw error;}
console.log(JSON.stringify({verifiedBatches:manifest.chunks.length,counts:manifest.counts}));
