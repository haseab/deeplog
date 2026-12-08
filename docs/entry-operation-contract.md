# Entry operation ordering

Optimistic actions reserve their row identities before the Undo delay. A later action on those identities submits and awaits its predecessors. Editors with pending work register preparation callbacks so structural actions cannot overtake an open edit. All API entry writes also pass through a per-account write queue. Web Locks extend this queue across tabs in the same browser profile, including protection exchanges on a separate lock.

Successful writes publish acknowledged versions for the same logical device. Other tabs consume these acknowledgements before preparing their next write. Logical devices remain browser-storage identities: separate browsers do not share localStorage or Web Locks. The server accepts stale timing baselines from the same logical device only when saved timing still matches recorded write provenance. Genuine foreign changes retain protection.

Native split and combine use one transactional database function with a stable request receipt. A split either updates the source and creates its child together or changes neither. Retrying the same request returns its original receipt. Multiple-entry combine is one transaction too. Protection checks apply to the actual inputs rather than unrelated running-timer drafts.

A rejected action rolls back only fields and row presence still owned by its optimistic projection. Later edits and unrelated rows survive. Dependent actions requiring an identity that was never created are not sent. An independent new timer may rebase after a definitive rejection. Uncertain network outcomes retain recovery data and block unsafe dependent writes until the committed result is known. Authored child drafts are retained when a rejected split removes their projected row.

## Activation

Apply `202612080001_tracking_entry_operations.sql` before activating the corresponding API and frontend. The migration is additive and service-role-only. Deploy matching canonical API and shared frontend artifacts together. Local modified-source packages are development artifacts, not released provenance.

The contract is covered by operation-chain, optimistic projection, cross-tab acknowledgement, route, and disposable PostgreSQL tests. It prevents self-generated conflicts covered by those scenarios; it does not suppress real foreign edits, invalid operations, or connectivity failures.
