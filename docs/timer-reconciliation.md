# Timer reconciliation

## Rollout

Apply `202612120001_tracking_reconciliation.sql` followed by `202612120002_tracking_intent.sql` after the atomic pending migrations and before deploying either API. The embedded and hosted APIs must use the same migration. Older clients can keep using the previous RPCs during rollout. New targeted stops deliberately fail closed if the new RPC is unavailable. Reverting a client does not require removing receipts or restoring old pending snapshots.

## Invariants

- One destructive decision covers one saved identity or one creation request. Negative IDs, matches on the clock, and shared predecessors are insufficient evidence to discard another operation.
- Submitted native timer actions retain a local request key, writer, sequence and allowlisted body. Recovery reuses that identity under the account write lock after publishing its protection. It skips superseded actions, changed accounts and external-provider writes. An Undo preview alone is never replayed.
- A creation receipt is the original result. Use it to prove creation even after later switches. Never install that result as today's live state. Changed drafts remain reviewable.
- A targeted stop must still match the eligible timer under the account lock. The explicit stop-current endpoint is a different action.
- The database checks modified fields after receipt lookup while holding the entry lock. Disjoint conditional metadata updates can proceed. Missing foreign content, conflicting fields and destructive edits remain protected.
- Local reads have ordered tickets. Database entry revisions take precedence over stale copies. Cross-tab acknowledgement changes apply only to changed entries. A description review is a read.
- Corrupt journal keys remain in place. Other versions can still sync, but that browser must not acknowledge full reconciliation until damaged data is recovered.
- A group handoff or discard validates all shared versions in a single transaction. Saving a recovery edit and releasing browser copies remain distinct steps. Reconciliation must be safe to repeat.

## Recovery and ordering

- Browser drafts retain edited fields. When an acknowledgement advances their base, untouched fields advance with it. The private snapshot carries the resulting base and desired values. Time boundaries form one edit.
- Native recovery reuses the original creation key until storage confirms an identity. The database checks the request across creation routes under the account lock. An automatic end on a delayed start is accepted only from its immutable receipt.
- An explicit deletion notice is distinct from cache eviction. Each browser retains the last 256 deletion notices. A full server read remains necessary after long disconnections.
- A failed publication leaves the ledger unacknowledged. Independent batches still run and only actions matching a confirmed active version may resume.
- Distinct native starts at the exact same instant require review. Native tap times over 60 seconds ahead of the database clock are rejected. Historical tap times remain valid for offline delivery. A slow clock is indistinguishable from a delayed action without other evidence.

## Checks

Run `npm run test:device-sync`, `npm run test:optimistic`, `npm run test:tracking` and `npm run test:timer-diagnostics`. Run `python3 scripts/test-device-sync-db.py --frontend` on the local test database server. It creates a disposable database, applies the migrations, exercises protected edits and removes the test database.

## Limits

Clock order alone cannot prove intent. Conflicting edits, absent creation receipts and uncertain external writes may require review. Clearing browser storage can remove unpublished work. A disconnected device cannot acknowledge a release until it returns. Reconciliation never expires an edit to force a clean status.
