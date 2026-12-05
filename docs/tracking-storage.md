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

## Native writes

DeepLog is the authoritative store. Native edits commit the entry, revision and
idempotency receipt together. Repeated identical requests return the same result;
creation receipts and reconciliation keep working without an external provider.

Toggl mirroring is retired. The retirement migration disables account sync flags,
prevents reactivation, and fences both job claiming and dispatch in old workers.
New mutation receipts are immediately complete and never become mirror work.
Historical queue records remain private audit records, not unsaved timers.
The service no longer launches the mirror worker and the native UI no longer
polls or displays its queue. Direct Toggl mode for public users remains separate.
