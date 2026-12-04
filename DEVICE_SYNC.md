# Private timer ledger reconciliation

Pending timer contents stay on their originating device. They are stored locally
before a request is sent and survive a page reload. The shared protection API
accepts only six per-record fields: random protection ID, opaque device ID,
existing entry ID (or null for a new timer), version, scope and active/resolved
state. It rejects descriptions, times, tags and snapshots. Session credentials
only authenticate requests; they are absent from shared records.

The server derives the account namespace from the verified user and workspace,
including the verified owner for native tracking. Separate session keys for the
same account therefore reach the same ledger. The service role is required;
browsers cannot invoke the database RPC directly.

## Reconciliation and deletion

There is no time expiry. Each account has one current random ledger revision.
Publishing or resolving changed pending metadata changes that revision. Each
registered device retains its acknowledgment of the revision it reconciled.

1. Each device connects at least once to register with its verified account.
2. Pending changes are captured locally, then their metadata is published before
   the actual timer write. Other devices block conflicting edits while a record
   is active. A phone without internet cannot communicate new changes yet.
3. After saving or explicitly discarding a change, the device deletes its local
   content copy immediately. A content-free release message remains locally
   until the server accepts it. The shared record becomes resolved.
4. A device with no local pending work reads the saved versions of affected
   entries and the current timer, then acknowledges the exact ledger revision.
   A failed read, account change, new local edit or changed server revision
   prevents acknowledgment. This confirms the settled writes tracked by this
   protocol; it does not download every historical timer onto every device.
5. Only when every registered device acknowledges that same revision, with no
   active records remaining, does the server delete the resolved sync records.
   An offline device keeps the records pending for as long as necessary.

A bounded coordination record remains for each registered device: its opaque
identifier, current acknowledgment and highest accepted message sequence, plus
one current revision per account. These are current sync state, not a per-timer
history. A delayed request with an older sequence cannot recreate a deleted
record, so permanent per-timer tombstones are unnecessary. The browser persists
its sequence before sending. Cross-tab sequence collisions fail safely and are
retried by the next metadata exchange; timer writes are never blindly replayed.

A device that never returns prevents consensus cleanup. There is no automatic
retirement or hidden timeout. An explicit device removal/re-pairing workflow is
not implemented in this change. Devices the server has never seen cannot be
included until they first connect. Clearing browser storage can leave an old
device registered. Do not claim cleanup completed in those cases.

Visible pages exchange metadata every ten seconds, on focus/reconnect, and before
a timer mutation. Foreign devices display only pending protection metadata, never
another device's unsaved timer contents. Recovered local work requires explicit
review against the saved version before applying it under a new protection ID.
Ordinary server refreshes cannot advance an existing pending baseline.

## Scope and limits

This policy covers the new sync records. Saved timers, existing native revision
and outbox storage, read caches and description-only drafts have separate policies.
It does not delete the user's actual timer history. Live-table deletion does not
prove deletion from backups, WAL, provider logs or infrastructure snapshots.
Those retention policies require separate review before release. This change
adds no timer-content logging or content-bearing sync history.

Native timing comparisons and protection checks run atomically under database
locks. Direct Toggl writes use read-before-write checking; an external Toggl client
can still race that check. Ledger acknowledgments cover this protocol's settled
writes, not untracked external changes or a byte-identical full offline database.
An uncertain creation is not blindly replayed. A recovered unsent running timer
can be saved as a completed entry after explicit local review.

## Deployment and verification

Apply `202612040002_tracking_protections.sql` with the canonical
server and frontend together. No scheduler or elapsed-time cleanup is used.
All participating hosts must share the protection database. Update BB's shared
frontend package and generated routes through the existing release procedure.
Clients must reload; changing source does not migrate production or reload BB.

- `npm run test:device-sync` checks local content retention, metadata allowlisting,
  acknowledgments after saved-state reads, stale acknowledgments, local cleanup,
  replay refusal, explicit review and ordinary timer writes.
- `npm run test:device-sync:db` applies real migrations in a disposable database
  and checks conflict rejection, retention while another device is away, deletion
  only on ledger consensus and rejection of delayed messages after deletion.
