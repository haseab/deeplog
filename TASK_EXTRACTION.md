# Recording task extraction

The persistent extraction worker inventories saved transcripts in the DeepLog archive and creates tasks
in the Todoist project named `task-extraction`. `GET /api/cron/extract-tasks` reports
coverage, live worker progress and unresolved work. HTTP operations require `Authorization: Bearer <CRON_SECRET>`.

## Railway deployment

1. Use the existing persistent volume attached to the **Railway service executing
   this route**. Production project `deeplog` has `deeplog-volume` mounted at
   `/app/data` on service `deeplog` (verified with `rw personal volume`). Use one
   service instance and one shared ledger directory.
2. Extraction automatically uses `<RAILWAY_VOLUME_MOUNT_PATH>/task-extraction`.
   Railway supplies this variable for attached volumes; no additional path variable
   is required. The existing production volume therefore stores the ledger in
   `/app/data/task-extraction`. An optional absolute `TASK_EXTRACTION_DATA_DIR` overrides
   the default but must remain inside the attached volume. Production refuses
   to fall back to the app's ordinary filesystem when no volume/path is configured.
3. Apply `202612020001_limitless_task_extraction.sql` through the database migration
   runner before deploying the route. Set `CRON_SECRET`, `SUPABASE_URL`,
   `SUPABASE_SECRET_KEY`, `APP_OWNER_ID`, `OPENAI_API_KEY`, and `TODOIST_API_KEY` in
   the service's environment. Automatic extraction does not use `LIMITLESS_API_KEY`. Create exactly one Todoist project named
   `task-extraction`. Keep credentials out of source control.
4. The scheduler defaults to `https://deeplog.app/api/cron/extract-tasks`, which
   is served by Railway. Set `DEEPLOG_CRON_SECRET` to the same secret. If extraction
   moves to another Railway service, override `DEEPLOG_EXTRACTION_URL` with its
   full HTTPS endpoint URL. For long reviews, set this to the direct Railway
   service domain, bypassing a public CDN proxy. Keep the deployment-specific
   hostname in runtime configuration. The worker has a dedicated extraction trigger every five minutes. Other
   integrations retain their hourly trigger. Deploy `wrangler.cron.toml` with the
   route release to activate this cadence.
5. Enable volume backups and verify GET reports state after a redeployment.
   A volume is persistent storage, not a backup. Never remove the ledger as a
   way of retrying work.

The frontend can remain on Vercel. Real extraction refuses to run there: Vercel
functions cannot host this persistent local ledger. Synthetic AI dry runs do not
need ledger storage. The app's ordinary deployment directory is not used for
production state. See [Railway volumes](https://docs.railway.com/volumes).

Locally, the default is `data/task-extraction/`, ignored by Git. Tests use isolated
temporary directories and mocked providers; they create no real Todoist tasks.
The local development server remains `http://localhost:3020` (`npm run dev`).

## Continuous catch-up

Set `TASK_EXTRACTION_WORKER_ENABLED=true` in the production service. The service
supervises one extraction worker alongside the web application. It uses the existing
volume ledger and source receipts. Keep one service instance: filesystem locking is
not distributed coordination across replicas.

The worker discovers saved transcripts periodically and processes eligible recordings
continuously. Each recording completes extraction, quality review and delivery before
the next begins. Provider calls retain their individual timeouts, including the
four-minute review allowance. There is no thirty-second batch admission cutoff.
Completed recordings and cached extraction/review results are reused. Uncertain
Todoist deliveries remain held for explicit reconciliation.

Failures have a durable per-recording retry delay, starting at thirty seconds and
doubling to one hour. Other eligible recordings continue while failures wait. New
transcript versions and explicit reprocessing clear the prior version's retry state.
`TASK_EXTRACTION_DELIVERY_PAUSED=true` analyzes once, retains drafts, and waits for
delivery to resume. `PENDANT_WORKER_ENABLED=false` independently disables audio
transcription; extraction only needs already-saved transcripts.

With continuous extraction enabled, an empty scheduled POST returns HTTP 202 with
`workerManaged: true`; it does not compete for the ledger or start a second extractor.
GET remains readable while the worker holds the write lock. Explicit operator
operations still use that lock. Without the worker flag, the bounded HTTP fallback
remains available. The five-minute schedule is a compatibility/status check, not the
catch-up pacing mechanism.

`worker-progress.json` on the volume contains operational timestamps, the active
recording's time range, stage and last fully completed recording. It never includes
transcript or task text. Progress refreshes during provider calls, and graceful
shutdown aborts the active request, preserves durable state and marks the worker
stopped. Never remove a run lock without first verifying that its owner has stopped.

Build the server worker with `node scripts/limitless/build-task-extraction-worker.mjs`
(included in `npm run build`). Run the mocked queue/worker tests with:

```sh
node scripts/limitless/build-task-extraction-worker.mjs
npx tsx --test src/lib/task-extraction/*.test.ts src/app/api/cron/extract-tasks/route.test.ts
```

## Migration and first run

`data/processed-tasks.json` is now legacy reference only. It is neither read nor
updated. Its timestamp is not evidence that individual recordings succeeded.
A fresh installation begins with a seven-day lower bound. It does not automatically
process the entire historical archive.

When switching from the legacy source, keep the entire existing filesystem ledger.
The first archive run saves a permanent lower bound in `archive-discovery.json`:
the latest completed legacy rolling scan's end, or seven days before the first
archive run when there is no legacy coverage. It does not import the entire
historical archive. Existing completed, skipped, pending and uncertain recordings
keep their original transcript versions and delivery history.

Archive discovery uses a server-only receipt table in Supabase,
`limitless_private.task_extraction_receipts`. It finds unacknowledged recordings
at or after that lower bound, reads every transcript segment in order, saves each
new recording durably in the filesystem ledger, then acknowledges the batch.
An interrupted acknowledgement is safe to retry against the saved ledger.
An empty scan does not advance a recording-time watermark, so delayed uploads
and transcriptions remain eligible. Empty speech, provisional transcripts and
transcripts flagged for review wait in the archive without being acknowledged.

GET reports `source: "archive"` and `archiveDiscovery` with the fixed lower bound,
last check time, remaining source count and waiting source count. These are source
discovery counts, separate from extraction/delivery counts in the ledger.

For an initial rollout, set `TASK_EXTRACTION_DELIVERY_PAUSED=true` on the server
before deploying the route. This forces scheduled and operator runs into draft
mode while discovery and AI analysis continue; GET/POST report `deliveryPaused`.
A request body cannot override the server pause. Unset it after reviewing drafts
and reconciling uncertain deliveries. Review the drafts and reconcile existing Todoist tasks
before normal delivery. The request modes below apply only to one request; they do not pause another
scheduler invocation. Use the server setting for a pause across requests.

Existing Todoist tasks from the old extractor have no reliable source mapping.
They cannot be safely deduplicated automatically. Before enabling the regular
scheduler, run discovery and draft extraction, inspect the results against
existing Todoist tasks, and link already-created tasks as described below.
Do not enable automatic delivery until this initial overlap has been reconciled.

Request bodies:

```json
{"discoveryOnly":true}
```

Fetches and saves recordings without calling the AI or creating tasks.

```json
{"draftOnly":true}
```

Fetches recordings and saves extracted candidates without sending them to
Todoist. GET lists pending candidates and IDs. Link known legacy Todoist tasks
using `resolveDelivery` with `todoistId` below; pending drafts can be linked too.
Normal `{}` runs deliver pending candidates, so keep the scheduler disabled
during review. Discovery/draft modes apply to one invocation; they do not
permanently disable delivery by other callers.

## Testing arbitrary historical ranges without task creation

In `/pendant`, click **Test extraction**. The dialog starts with the history
view's range. Choose any local start/end time, or use the 3/7/30-day presets.
Supply your OpenAI key (prefilled from Settings if saved); the connected Limitless
key is reused. Click **Run test**. The UI fetches all pages and extracts in batches,
showing discovered/extracted counts, candidates by recording, and failures.
It labels incomplete results explicitly. Stop after a batch and resume as needed.
Large ranges can take many requests and consume OpenAI credits.

This uses a separate `POST /api/limitless/extraction-preview` route. New tests take
`{ "startDate": "...", "endDate": "..." }`; subsequent batches take
`{ "runId": "..." }`. Interactive calls require `x-limitless-api-key` and
`x-openai-api-key`. Operators may instead use `Authorization: Bearer <CRON_SECRET>`
to test with the server's configured source/AI keys.

Unlike `draftOnly`, previews **never enter the production delivery ledger**.
They reuse production discovery/chunking/extraction against an isolated directory
under the server's temporary folder, with Todoist capabilities disabled. Candidates
cannot be picked up by normal cron runs. No Todoist credentials are used.
Preview IDs are scoped to the source account. Tests expire after 24 hours (expired
temporary folders are removed when a new test starts) and may disappear on a server
replacement. They are test results, not durable processing history.

Previews fetch the selected range without preceding-day overlap.
An exhausted discovery scan is distinct from successful extraction; recordings
without available speech are counted separately, and failures remain visible.

## Normal catch-up

Send `{}` to POST. Each request acknowledges at most eight archive batches of
20 recordings and processes at most ten saved recordings. Discovery starts no
new batch after 15 seconds; analysis starts no new work after 30 seconds. A review that has started receives
its full four-minute timeout; earlier discovery or AI work does not shorten it.
There is no shared 90-second cancellation timer. The scheduler allows 290 seconds
for the response and uses its configured direct Railway URL. Per-provider timeouts
remain in place, and the extraction lock still prevents overlapping writes. Acknowledgements resume
across requests. Extraction retries use the saved transcripts without downloading
them again. Large backlogs need repeated invocations; HTTP success does not mean
the entire backlog is done. The dedicated five-minute trigger drains bounded
batches while leaving other scheduled integrations at their existing cadence.

The legacy Limitless reader remains available for legacy host previews. Automatic
extraction exclusively reads the archive and never falls back to that upstream.

Set server-only `TASK_EXTRACTION_EXCLUDED_PROJECT_IDS` to a comma-separated list
of tracking project IDs to exclude time spent on selected projects. Leave it unset
to disable activity exclusions. Keep deployment-specific IDs in private runtime
configuration. The continuous worker, cron and archive previews use saved,
non-deleted time entries for the same owner, including running entries up to the current time. Speech segments
that overlap an excluded interval are removed before both AI passes. Adjacent
segments remain eligible. Untimed segments inherit recording bounds and are
excluded conservatively on overlap. Fully excluded recordings finish without AI
or Todoist calls. Lookup failures stop analysis and delivery for that recording.
Original transcripts and delivered/uncertain task history are retained; unfinished
drafts are analyzed again when their filtered input changes. Completed recordings
are not reopened automatically. Legacy upstream previews do not have activity
exclusions. Each deployment running extraction needs the same private setting.

All eligible spoken transcript content is analyzed, without a keyword gate. Production
and previews use the same two-pass pipeline:

1. `gpt-6-luna` with `medium` reasoning enumerates potential todos broadly in
   12,000-character chunks with 1,000 characters of overlap.
2. `gpt-6.1-sol` with `xhigh` reasoning reviews every distinct candidate against
   the full original transcript, including later completion or cancellation.
   It keeps only concrete, relevant, outstanding obligations attributable to the
   recording owner. Vague directions (such as "go to the room"), conversational
   filler, other people's plans, speculation, immediate actions and tasks already
   completed in the conversation are excluded. Repeated obligations keep the most
   specific supported candidate. Short useful tasks do not require a deadline.

The reviewer selects existing candidate IDs and cannot introduce or rewrite tasks.
Every candidate needs a saved keep/reject decision and reason; every kept candidate
needs a verbatim source quote. Missing decisions, invented quotes, incomplete
responses and timeouts fail closed: nothing from that transcript is delivered
until review succeeds. A transcript with no candidates needs no reviewer API call.
Raw enumeration, model IDs, review attempts, decisions and errors remain in the
per-version ledger. Finished chunks and successful reviews are reused on retry.
Previews show only reviewed tasks and cannot complete while review is unfinished.

Existing completed imports are preserved. Previously enumerated but unsent drafts
must pass the new review before delivery; excluded drafts remain as `filtered`
audit records. Delivered tasks and uncertain deliveries are never deleted or
silently retried. Use targeted reprocessing to evaluate an already-completed
transcript with the new pipeline. Empty/missing speech waits for source updates;
an explicit, valid AI `tasks: []` result completes a nonempty chunk.

Tasks are saved before delivery. Each task's `sending` state is saved before
its Todoist request, and the confirmed Todoist ID is saved immediately after.
Explicit rejections (including rate limiting) stay retryable. A timeout, 5xx,
malformed success, or interrupted `sending` task becomes `needs_review`.
These are never blindly sent again. Successful tasks are not recreated on retry.
Task descriptions include the recording ID, timestamp and `[DeepLog:<task-id>]`
marker so uncertain deliveries can be found in Todoist, including completed tasks.

## Intentionally skipping an existing backlog

Send an authenticated operator POST containing only `skipRecordingIds` (1–100
explicit source IDs) and a nonempty `reason`. This operation does not discover
sources, call AI, or create Todoist tasks. It only accepts pending/failed records
without uncertain deliveries. Repeating the same selection is safe.

The operation holds the extraction lock and writes a full `backlog-skip-<uuid>.json`
backup on the persistent volume before changing any selected record. Originals,
chunk results and task delivery IDs remain intact. Selected records receive a
`skipped` status, timestamp, reason and audit event. Status reports count them
separately and exclude them from active issues. Normal processing and rescans,
including changed source content, never requeue a skipped ID. To deliberately
reopen one, use the existing `reprocessRecordingId` operation.

## Historical backfills

```json
{
  "startDate":"2026-10-01T00:00:00.000Z",
  "endDate":"2026-11-01T00:00:00.000Z",
  "draftOnly":true
}
```

The range selects unacknowledged archive sources by recording start time. Repeat
the request until its ready sources have been saved. Delayed or provisional
sources remain discoverable on a later invocation of the range. Omitting
`endDate` leaves the upper bound open. Explicit historical runs do not replace
the normal discovery lower bound or diagnostics. Backfills are additive and
preserve delivery history; pending work from other ranges can also be processed.

Responses include `X-Extraction-Discovery: archive-receipts-v1` for deployment
verification.

## Ledger and status

- `record-<hashed-source-id>.json`: recording ID, current version, all retained
  transcript versions, chunk results/attempts, task candidates/delivery IDs,
  status, and timestamped events. Source IDs are hashed for filenames.
- `scan-<uuid>.json`: retained legacy scans for coverage and auditing.
- `archive-discovery.json`: fixed archive lower bound, account scope and discovery counts.
- `run.lock/owner.json`: exclusive run lock with PID and start time.

Recordings are `pending`, `completed`, `failed`, `needs_review`, or
`awaiting_transcript`. A recording completes only when every current chunk has
an explicit result, the quality review is complete, and all approved current
candidates are confirmed delivered (or none survive review). Legacy completed
records without a review remain readable and are not automatically replayed.
Unresolved uncertain deliveries also prevent completion.

Unchanged completed recordings are skipped. Changed spoken content creates a
new retained version. Exact normalized task text reuses existing delivery IDs;
unmatched tasks after an earlier delivered version are held for review to avoid
blindly creating duplicates with changed wording. No semantic deduplication
across different recordings is claimed. Previous tasks are never deleted.

To correct a suspected extraction mistake, POST
`{"reprocessRecordingId":"source-id"}`. This queues a fresh extraction attempt
from the stored transcript and retains the previous results. A subsequent normal
or draft run processes it. Previously confirmed deliveries are retained; new
wording after an earlier delivery is held for review. For source corrections,
rescan the relevant date range to fetch the updated transcript first.

GET returns counts, scans and unresolved task candidates. Use
`?recordingId=<URL-encoded-source-id>` to inspect a recording's full history,
including transcript text. These endpoints are authenticated and uncached.
POST returns 503 with `success:false` for discovery errors, failed recordings,
or review-required deliveries; normal unfinished batches return 200 with
pending counts. Lock contention returns 409. Corrupt/unreadable state fails
closed instead of replacing it with a fresh checkpoint.

## Resolving deliveries

Inspect the recording and check Todoist for the exact DeepLog marker, including
completed tasks. Once found, record its ID (also supports linking a pending draft
to a known legacy task):

```json
{"resolveDelivery":{"recordingId":"source-id","taskId":"candidate-uuid","todoistId":"confirmed-todoist-id"}}
```

If you have verified that no task was created (or approved a genuinely new task
from a changed transcript), explicitly authorize a retry:

```json
{"resolveDelivery":{"recordingId":"source-id","taskId":"candidate-uuid","confirmNotCreated":true}}
```

Resolution is an audited operator assertion; it does not independently verify
Todoist. Retry confirmation applies only to review-required tasks. A subsequent
normal run resumes processing. Do not retry just because a task is absent from
the active task list: it may already be completed or deleted.

## Crash and storage recovery

Writes use same-directory temporary files, fsync, rename, and directory fsync.
A single atomic directory lock prevents concurrent processing; locks do not
expire while a slow process could still be delivering tasks.

After a hard crash, the lock deliberately remains. Stop/disable extraction and
confirm **no old extractor is running**, inspect `run.lock/owner.json`, then
remove only the `run.lock` directory inside the configured ledger directory.
Restart extraction. Interrupted deliveries will require review. Never remove a
lock solely because its timestamp is old, and never delete recording files.
On disk-full/permissions errors, repair storage first, then resume.

Back up the whole ledger together, and preserve the database discovery receipts.
Receipts acknowledge local custody, not successful extraction or delivery. If a
filesystem backup is restored to an earlier point, database receipts may reference
recordings absent from that backup. Pause extraction, compare the receipts with
the restored ledger, and reconcile Todoist delivery markers before selectively
reopening discovery. Never bulk-delete receipts or delivery history as a retry.

Restoring an old backup can lose delivery
acknowledgements; reconcile Todoist before delivering again. Transcript text is
stored on the volume (files mode 0600); restrict volume/backup access accordingly.

## Synthetic test

```json
{"testTranscript":"Remind me to send Alex the contract tomorrow."}
```

Calls extraction without fetching recordings, writing the ledger, or creating
Todoist tasks. `createTestTasks:true` is no longer supported.

## Verification

```sh
npx tsx --test src/lib/task-extraction/*.test.ts src/app/api/cron/extract-tasks/route.test.ts
npx tsx --test src/app/api/limitless/extraction-preview/route.test.ts
node tests/extraction-preview.mjs # local server at localhost:3020; mocked APIs
npm run db:limitless:check -- --benchmark-rows=10000
npx tsc --noEmit --incremental false
```

## Transcript identifiers

Use `?transcriptId=...` to inspect a transcript, `reprocessTranscriptId` to
request another pass, and `resolveDelivery.transcriptId` to resolve an uncertain
delivery. Existing recording IDs and field names continue to work against the
same ledger. Status includes `totalTranscripts` and `issues[].transcriptId`.
Preview responses expose the same results under `transcripts` and `recordings`
with matching totals. Preview requests never deliver tasks.
