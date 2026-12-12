import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
test('reader joins temporary IDs, requests and server protection hashes while stripping contents',()=>{
 const protection='00000000-0000-4000-8000-000000000001';
 const hash=createHash('sha256').update('deeplog-operation-v1:'+protection).digest('hex').slice(0,16);
 const records=[
  {event:'timer.protection-saved',entryId:-1,pageId:'page-a',sequence:1,at:200,fields:{protectionId:protection,description:'private text'},account:'private account'},
  {event:'timeline.create-request',entryId:-1,pageId:'page-a',sequence:2,at:100,requestId:'request-a',fields:{}},
  {event:'timeline.create-response',entryId:42,pageId:'page-a',sequence:3,at:300,requestId:'request-a',fields:{temporaryId:-1}},
 ];
 const jsonl=[...records.map(record=>JSON.stringify({ts:300,message:`[deeplog-timer-audit] ${JSON.stringify(record)}`})),JSON.stringify({ts:301,message:`[deeplog-operation] ${JSON.stringify({phase:'decision',protection:hash,requestId:'request-b',reason:'foreign-protection'})}`})].join('\n');
 const result=spawnSync(process.execPath,[new URL('./timer-sequence.mjs',import.meta.url).pathname,'--entry','42'],{input:jsonl,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);const report=JSON.parse(result.stdout);
 assert.equal(report.matched,4);assert.deepEqual(report.events.filter(row=>row.pageId).map(row=>row.sequence),[1,2,3]);
 assert.ok(!result.stdout.includes('private'));assert.ok(report.events.some(row=>row.requestId==='request-b'));
});
