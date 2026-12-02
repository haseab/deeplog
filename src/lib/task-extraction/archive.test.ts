import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { archiveDiscoveryStatus, discoverArchive } from "./archive";
import { atomicJson, Ledger, type Transcript } from "./ledger";
import { ingest } from "./pipeline";

const owner = "example-owner";
const now = Date.parse("2026-02-10T12:00:00Z");
const transcript = (id: string, startTime = "2026-02-09T12:00:00Z"): Transcript => ({
  id, startTime, contents: [{ type: "blockquote", content: "I will send the proposal tomorrow." }],
});
async function fixture(action: (ledger: Ledger) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "extraction-archive-"));
  try { const ledger = new Ledger(directory); await ledger.withLock(() => action(ledger)); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
function source() {
  const available: Transcript[] = [], acknowledged = new Set<string>();
  let failAcknowledgement = false;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    assert.equal(args.p_owner, owner);
    if (name === "list_task_extraction_sources") {
      const pending = available.filter(record => !acknowledged.has(record.id) && Date.parse(record.startTime) >= Date.parse(String(args.p_from)) &&
        (!args.p_to || Date.parse(record.startTime) < Date.parse(String(args.p_to))));
      return { error: null, data: { recordings: pending.slice(0, 20), remainingRecordings: pending.length, waitingRecordings: 0 } };
    }
    assert.equal(name, "acknowledge_task_extraction_sources");
    if (failAcknowledgement) return { error: { message: "unavailable" }, data: null };
    for (const id of args.p_ids as string[]) acknowledged.add(id);
    return { error: null, data: null };
  };
  return { available, acknowledged, client: { rpc } as unknown as Parameters<typeof discoverArchive>[1], failAck(value: boolean) { failAcknowledgement = value; } };
}

test("archive discovery resumes legacy coverage and discovers delayed transcripts after an empty run", () => fixture(async ledger => {
  await atomicJson(ledger.path("scan-legacy.json"), { schema: 1, kind: "rolling", status: "completed", start: "2026-02-04T12:00:00Z", end: "2026-02-05T12:00:00Z" });
  const archive = source();
  await discoverArchive(ledger, archive.client, owner, { now });
  archive.available.push(transcript("late", "2026-02-06T12:00:00Z"), transcript("old", "2026-02-01T12:00:00Z"));
  await discoverArchive(ledger, archive.client, owner, { now: now + 86_400_000 });
  assert.equal((await ledger.record("late"))?.status, "pending");
  assert.equal(await ledger.record("old"), null);
  assert.equal((await archiveDiscoveryStatus(ledger))?.from, "2026-02-05T12:00:00.000Z");
}));

test("failed acknowledgement retries saved transcripts without replacing delivery history", () => fixture(async ledger => {
  const archive = source(); archive.available.push(transcript("existing"));
  await ingest(ledger, archive.available[0]);
  const record = (await ledger.record("existing"))!;
  record.status = "needs_review";
  record.tasks.push({ id: "uncertain", content: "Send proposal", version: record.currentVersion, status: "needs_review" });
  await ledger.saveRecord(record);
  archive.available[0].contents![0].content = "Changed archive text must not replace the saved version.";
  archive.failAck(true);
  await assert.rejects(discoverArchive(ledger, archive.client, owner, { now }), /acknowledgement failed/);
  assert.deepEqual(await ledger.record("existing"), record);
  assert.equal(archive.acknowledged.size, 0);
  archive.failAck(false);
  await discoverArchive(ledger, archive.client, owner, { now });
  assert.deepEqual(await ledger.record("existing"), record);
  assert.equal(archive.acknowledged.size, 1);
}));

test("storage and malformed source failures never acknowledge unseen transcripts", () => fixture(async ledger => {
  const archive = source(); archive.available.push(transcript("new"));
  const save = ledger.saveRecord;
  ledger.saveRecord = async () => { throw Error("disk full"); };
  await assert.rejects(discoverArchive(ledger, archive.client, owner, { now }), /disk full/);
  assert.equal(archive.acknowledged.size, 0);
  ledger.saveRecord = save;
  archive.available[0].contents = [];
  await assert.rejects(discoverArchive(ledger, archive.client, owner, { now }), /Invalid archive transcript/);
  assert.equal(archive.acknowledged.size, 0);
}));

test("bounded batches resume and explicit backfills preserve the automatic lower bound", () => fixture(async ledger => {
  const archive = source(); archive.available.push(...Array.from({ length: 23 }, (_, i) => transcript("record-" + i)));
  await discoverArchive(ledger, archive.client, owner, { now, maxPages: 1 });
  assert.equal(archive.acknowledged.size, 20);
  assert.equal((await archiveDiscoveryStatus(ledger))?.remainingRecordings, 3);
  await discoverArchive(ledger, archive.client, owner, { now });
  assert.equal(archive.acknowledged.size, 23);
  archive.available.push(transcript("historical", "2025-01-01T00:00:00Z"));
  await discoverArchive(ledger, archive.client, owner, { now, startDate: "2025-01-01T00:00:00Z", endDate: "2025-01-02T00:00:00Z" });
  assert.equal((await ledger.record("historical"))?.status, "pending");
  assert.equal((await archiveDiscoveryStatus(ledger))?.from, "2026-02-03T12:00:00.000Z");
  await assert.rejects(discoverArchive(ledger, archive.client, "different-owner", { now }), /Invalid archive discovery state/);
}));
