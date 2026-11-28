import {describe,expect,it} from "vitest";
import {batchSQL} from "./import_archive.mjs";
const owner="11111111-1111-4111-8111-111111111111",hash="a".repeat(64);
describe("resumable import boundaries",()=>{
 it("quotes JSON as COPY data and verifies values before committing its ledger",()=>{
  const sql=batchSQL([{table:"source_payloads",row:{id:owner,source:"example",kind:"example",source_id:"record",revision:"1",payload:{text:"Quote \" and line\nnext"}}}],owner,hash,0,hash);
  expect(sql).toContain("COPY incoming FROM STDIN");expect(sql).toContain("IS NOT DISTINCT FROM");
  expect(sql.indexOf("Imported values did not verify")).toBeLessThan(sql.indexOf("INSERT INTO limitless_private.import_batches"));
  expect(sql).toMatch(/COMMIT;\n$/);
 });
 it("rejects unexpected table names, owner overrides and unsafe identities",()=>{
  expect(()=>batchSQL([{table:"auth.users",row:{}}],owner,hash,0,hash)).toThrow();
  expect(()=>batchSQL([{table:"lifelogs",row:{owner_id:owner}}],owner,hash,0,hash)).toThrow();
  expect(()=>batchSQL([],owner+"'",hash,0,hash)).toThrow();
 });
});
