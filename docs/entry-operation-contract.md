# Entry operation ordering

Optimistic actions reserve their row identities before the Undo delay. A later action on those identities submits and awaits its predecessors. Editors with pending work register preparation callbacks so structural actions cannot overtake an open edit. All API entry writes also pass through a per-account write queue. Web Locks extend this queue across tabs in the same browser profile, including protection exchanges on a separate lock.

Successful writes publish acknowledged versions for the same logical device. Other tabs consume these acknowledgements before preparing their next write. Logical devices remain browser-storage identities: separate browsers do not share localStorage or Web Locks. The server accepts stale timing baselines from the same logical device only when saved timing still matches recorded write provenance. Genuine foreign changes retain protection.

Native split and combine use one transactional database function with a stable request receipt. A split either updates the source and creates its child together or changes neither. Retrying the same request returns its original receipt. Multiple-entry combine is one transaction too. Protection checks apply to the actual inputs rather than unrelated running-timer drafts.

A rejected action rolls back only fields and row presence still owned by its optimistic projection. Later edits and unrelated rows survive. Dependent actions requiring an identity that was never created are not sent. An independent new timer may rebase after a definitive rejection. Uncertain network outcomes retain recovery data and block unsafe dependent writes until the committed result is known. Authored child drafts are retained when a rejected split removes their projected row.

## Activation

Apply `202612080001_tracking_entry_operations.sql` before activating the corresponding API and frontend. The migration is additive and service-role-only. Deploy matching canonical API and shared frontend artifacts together. Local modified-source packages are development artifacts, not released provenance.

The contract is covered by operation-chain, optimistic projection, cross-tab acknowledgement, route, and disposable PostgreSQL tests. It prevents self-generated conflicts covered by those scenarios; it does not suppress real foreign edits, invalid operations, or connectivity failures.

## Durable submissions and recovery

Apply `202612260001_tracking_write_steps.sql` before deploying the API, then release the matching browser clients. A keyed Toggl write fails closed if the service cannot claim its request. Keep the additive schema during rollback. Older clients without request IDs cannot use the duplicate guard.

The browser allocates a request ID before waiting for the account lock. Once admitted, it journals the submission in IndexedDB before waiting for connectivity. The record contains operation metadata and an allowlisted copy of the protected draft in its existing wire format. Credentials, callbacks and rendered rows stay out of the journal. The existing draft journals still protect edits during Undo and before admission. The timeline cache is a read model. Losing a tab during Undo never authorizes a new submission.

A send records its phase before dispatch. A lost reply triggers verification by request ID. A receipt proves a historical save and cannot overwrite a newer timeline. Release requires a matching account, writer, operation, entry and unchanged intent. Temporary identities with pending dependents stay available for review. Native recovery can resume a submitted conditional edit or unpaired split after checking the backup and source. Failed publication of a fresh native draft can be tolerated only for guarded actions whose primary transaction still checks the ledger.

Toggl operations have separate steps. The server claims the request before changing an entry, then records progress and the confirmed result ID. Starts, splits and combines share a per-user lock within one server process. A second process cannot claim the same request ID. Different IDs and external Toggl clients can still race. If the provider commits and the server crashes before recording confirmation, leave the draft available for review. Never replay the provider write automatically. A partial combine or split can require manual repair. Together keeps its separate counterpart acknowledgement.

Verify with `npm run test:device-sync`, `npm run test:optimistic`, `npm run test:tracking` and `python3 scripts/test-device-sync-db.py --frontend`. Monitor unresolved claims by phase and age without collecting entry contents.
