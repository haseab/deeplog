# Reconstructing timer conflicts

Timer diagnostics observe UI creation/stop requests, durable protection changes,
accepted and rejected baselines, write attempts and connectivity waits, protection
ledger revisions, reconciliation decisions, rendered conflict candidates and user
choices. Existing save-stage traces and backend operation decisions share request
IDs. Protection IDs connect recovered versions across requests and pages.

Browser records include a random persistent device ID, per-document page ID,
sequence, timestamp and cumulative dropped-event count. Protection records include
the originating device/writer, version, running/deletion state and uncertainty.
No descriptions, credentials or request/response bodies enter the timer audit.
Only changed protection records are logged. Clock ticks do not produce row-change
events. Conflict details stop at 50 candidates and include the actual total.

Browser IndexedDB retains up to 20,000 records for seven days. BB forwards timer
reports to its persistent plugin logger in bounded batches. The website forwards
them to `/api/diagnostics/timers` for its deployment's server logs. Telemetry is
best effort, never retries, and cannot reject a timer write. Failed/offline reports
remain available in the originating browser's local diagnostic export. Retention,
closed browsers, cleared storage and dropped reports can leave evidence gaps.
There is no guarantee of a complete history or remote delivery while offline.

Combine exported JSON or JSONL logs with:

```sh
node scripts/diagnostics/timer-sequence.mjs --entry 42 --limit 500 browser.json plugin.jsonl integration.jsonl
```

In BB, first capture `bb deeplog trace --limit 5000` privately. The dedicated
SQLite journal retains causal timer records independently of periodic performance
and save-stage logs, survives plugin reloads and reports storage failures and
truncation. Then capture bounded `bb plugin logs deeplog -n 5000` and
`bb plugin logs toggl-integration -n 5000` output privately and pass both files to
the reader. It links entry, request and protection records, including server
identity hashes. It reports truncation and filters output to structural metadata.

Client sequence establishes order within a page. Device clocks can differ; use
request boundaries, protection versions, server sequence and ledger revisions to
establish causality across devices. Server sequence resets with serverInstance.
A successful HTTP response is distinct from local acknowledgement and from a
later device reading the settled state. Existing conflicts predate this logging
and cannot be fully reconstructed retroactively.
