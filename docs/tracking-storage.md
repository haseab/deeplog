# Time-tracking storage

DeepLog can store time entries in the same owner-scoped Supabase database as the
recording archive. Storage and transition sync are separate account flags. An
unfinished import never activates either flag.

## Import and verification

The private source archive is a SQLite checkpoint plus checksummed response files.
Refresh it through the connected Toggl owner with `history-export-refresh`. This
uses the session's modified-entry endpoint, including deletions, with an overlap.
A saturated response stops without advancing the watermark. Accessible reference
metadata and Analytics for affected days are also refreshed. Individual original
requests are reserved for bounded integrity samples.

Apply tracking migrations with `node scripts/tracking/db.mjs apply`. Export a
normalized private batch directory using `python3 scripts/tracking/export_archive.py <archive-directory> <batch-directory>` and
import it with `node scripts/tracking/import_archive.mjs <directory>`. These tools
use ignored runtime configuration. Keep all archives and batch output outside Git.

Each batch is atomic and has a checksum checkpoint. Entries, ordered tag links,
reference metadata, raw JSON text and every saved source revision are retained.
Raw JSON is converted to JSONB in PostgreSQL so large integers survive JavaScript
parsing. Descriptions are unbounded, hashed UTF-8 text. Closed durations retain
Analytics milliseconds; running entries have a null elapsed duration. Zero-length,
long and deleted entries are retained.

Verification compares complete description hashes, table counts, and each month's
entry count, duration sum, zero/long/running/deleted counts and description lengths
above 20, 2000, 2500 and 2950 characters. Inaccessible task metadata remains an
explicit limitation in the private manifest. It is never counted as verified.

After the initial import, refresh and normalize again. Use
`node scripts/tracking/import_delta.mjs <previous-manifest> <new-directory>` to
save changed entries and new source revisions, then verify the entire database
against the refreshed manifest. Historical import tools refuse to run after
storage is activated.

## Native writes and Toggl sync

Native writes require the configured owner session on the website or the existing
caller-restricted owner RPC in BB. Public tables permit owner reads; authenticated
clients cannot write tables or invoke service-only mutation/sync functions.
Credentials and raw snapshots are inaccessible to anonymous and authenticated
clients. The existing Toggl session is verified against the imported source
account and stored in Supabase Vault by the owner integration.

A native edit commits the entry, revision and outbox item together. A request key
makes a repeated identical mutation idempotent. Local UUIDs and numeric compatibility
IDs remain stable when a Toggl ID is assigned. Imported rows never enter the outbox.

The supervised worker syncs in order, with one leased item per owner. It checks
provider state before overwriting an existing entry. Changes made directly in Toggl
can block an overwrite for review. During this transition, make edits through
DeepLog; this worker does not continuously import external Toggl changes.

A write is dispatched once. A failed/lost acknowledgement, provider rejection,
source conflict or returned field difference blocks that queue item for review.
An expired dispatched lease is never replayed automatically. Pre-dispatch reads
may retry. The shared Toggl session transport retains its existing burst, rate,
quota and backoff policy. DeepLog keeps the full committed edit when sync fails.

The header shows sync state. BB's Processes card is a read-only monitor of database
counts and the cloud worker heartbeat. Monitoring cannot start or retry cloud work.
The existing production supervisor runs the tracking worker alongside the recording
worker; either worker restarts independently. `TRACKING_WORKER_ENABLED=false`
disables the tracking process without changing the database flags.

Activate storage and sync only after a successful refreshed verification, a bound
Vault session, and a deployed worker. Rollback consists of disabling the account
flags after preserving any native edits and queued changes. Switching reads back
to Toggl does not copy unsynced DeepLog edits there.
