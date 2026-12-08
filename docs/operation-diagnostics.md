# Timer operation diagnostics

Server writes emit `[deeplog-operation]` records with a request ID shared with
the existing client save and mutation traces. Phases are `begin`, `input`,
`decision`, and `complete`. Reads do not emit these records.

Operations distinguish split, combine, alignment, bulk changes, recovery, timer
starts/stops, description edits and time edits. Inputs include row references,
changed field names, split offsets and direction. Outcomes include status,
elapsed time and validated error codes. Logging never changes response bodies,
retries an operation or participates in save success.

Protection exchanges log up to ten metadata records. Guard decisions distinguish
an invalid selected protection from a foreign active protection, including the
target row, blocker row references, scopes and versions. Random device, writer,
protection and ledger identities use stable purpose-specific hashes, allowing
publication, rejection and resolution to be correlated without raw identities.
A missing device header is explicit. Database rejections name the storage
operation and validated error code.

No descriptions, ciphertext, credentials, timestamps, full URLs or account,
project or tag identifiers are included. Input parsing is capped at 32 KiB and
runs alongside the handler. Larger inputs retain the operation and result but
omit body-derived metadata. Diagnostics are best effort; missing records do not
establish success or failure. Client optimistic updates and queued operations
are separate from committed writes.

Standalone deployments write to their server logs. Embedded BB uses the same
canonical implementation with a request-scoped host sink, available through
`bb plugin logs toggl-integration`. Embedded records also identify the executing
API source digest and whether its source snapshot is modified.
