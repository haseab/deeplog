# Pendant collection

The archive web reader is at /pendant. The native app collects stored Pendant pages over CoreBluetooth and uploads them through the same owner's HTTPS server. It does not depend on Omi.

## Data custody

1. Reassemble a complete flash page and save the original bytes atomically on the phone. Sync the file and its containing directory before considering it saved.
2. Create a durable, bounded upload file with a stable stream origin. Retries reuse that file.
3. Verify and store the raw bundle in a private Storage bucket. Register its checksum, exact page range and transcription job transactionally.
4. A server worker reads and verifies the stored bytes, decodes supported Opus packets, transcribes them and commits the text, job result and contiguous checkpoint in one transaction.
5. Only then may the phone acknowledge those pages to the Pendant. The phone removes its local copies only after a subsequent storage status confirms the Pendant has advanced.

Uploaded and transcribed are separate states. A later page never advances the checkpoint across a missing earlier page. An unknown, corrupt or encrypted audio format stays retained for retry and investigation. Upload success alone never authorizes releasing recordings.

The server retains original page objects after transcription. There is currently no automatic retention cleanup. Monitor Storage usage. This deliberately provides a recovery copy even though the principal archive is text.

## Runtime settings

Keep these settings in private server configuration, never frontend bundles:

- SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY
- SUPABASE_SECRET_KEY
- APP_OWNER_EMAIL and APP_OWNER_ID
- APP_AUTH_ORIGIN, the exact public HTTPS origin
- SUPABASE_STORAGE_BUCKET, a private JSON bucket with a 2 MB object limit
- OPENAI_API_KEY, required only on the transcription worker
- TRANSCRIPTION_MODEL, optional model override
- FFMPEG_BIN, an optional path to the worker's FFmpeg executable

Apply all versioned migrations before running the app. The archive schema, RPCs, import ledger and collection queue are separate from the older time-tracking integrations.

Install FFmpeg on the worker host. Valid Opus packets are decoded into bounded mono PCM WAV data in memory before transcription; malformed audio remains queued. No intermediate audio files are written.

Run the worker from the checkout with Node.js 22 or newer:

    node scripts/limitless/transcribe.mjs

Use --once to claim at most one job or verify an empty queue. A persistent deployment must supervise the process and restart failed workers. On macOS, node scripts/limitless/install-worker.mjs installs or reuses an owner-scoped LaunchAgent from the checkout. It contains executable paths, not credentials, and restarts failed workers after a delay. Private credentials are loaded from runtime configuration. No provider key belongs in the iPhone app.

The worker publishes a credential-free Processes report, including actual committed recordings, waiting state and errors. Expired leases can be reclaimed. Failed work remains queued with retry backoff. Do not start competing copies merely because an external request is slow.

## Sign-in

The owner uses an existing, confirmed Supabase Auth account. Public signup is disabled. Both the confirmed email and account UUID are checked by the application. Database reads also enforce owner RLS. The service role is used only by trusted server code and workers.

The native app generates its PKCE verifier and stores it in the iOS Keychain. The owner requests their own email link in the app. The HTTPS callback hands the code back to the native app when the browser has no web PKCE verifier. Only the app holding the verifier can exchange it. Session and refresh tokens remain in Keychain.

Keep the exact HTTPS /auth/callback URL in Supabase's redirect allowlist. The server does not send or request a test sign-in link on behalf of the owner.

## Cutover verification

A successful build or a single audible sample does not establish unattended reliability. Before retiring the original collector, verify:

- A distinctive spoken phrase reaches the database through the installed app.
- Collection continues with the screen locked.
- A recording made away from the phone arrives after reconnecting.
- A server or network interruption leaves pages queued and catches up after recovery.
- Restarting the app preserves pending work.
- Page ranges and acknowledged/transcribed checkpoints reconcile without gaps.
- The historical archive receives its final incremental reconciliation through the cutover time.

Keep the original pairing intact during initial checks. This implementation does not factory-reset, unpair or change Pendant encryption keys. Concurrent collectors can interfere with page delivery and acknowledgements, so coexistence is not proof of a complete cutover. Do not promise zero loss before the checks pass. Pendant and phone storage remain finite, and iOS force-quit/background behavior requires real-device testing.

## Protocol references

The wire format is independently implemented from the previously tested probe and public community protocol notes. References include the [Pendant protocol definitions](https://github.com/sdelcore/pendant-cli/blob/main/proto/pendant.proto) and [protocol notes](https://github.com/sdelcore/pendant-cli/blob/main/PROTOCOL.md). These are reverse-engineered descriptions, not a vendor compatibility guarantee. The decoder deliberately rejects unsupported audio rather than claiming it was transcribed.

## Released pages and collection gaps

Use one active collector during normal operation. Another client can release
pages before this client downloads them. When the device's oldest available page
has advanced beyond an unavailable local prefix, the app preserves the previous
stream and its original files, records an explicit missing range, and starts a
new stream with retained or available pages. Pending uploads must finish before
that transition. An interrupted transition reuses its durable identity.

The server stores the observation in collection_gaps with owner-only reads.
Recording a gap never advances the previous stream's durable, transcription or
acknowledgement checkpoint. A new stream may acknowledge only its own verified
pages. A gap observation does not certify that missing audio was transcribed.
Keep the original service archive until the migration has been reconciled.

Upload file references are resolved against the current iOS data container, so
an app update does not strand the durable queue at an old absolute path. The
app also saves content-free device status metadata for recording state, storage
bounds and network configuration. No microphone audio, Wi-Fi credentials or
authentication token is included in that status record.

## Fresh pairing after a hardware reset

A hardware reset requires a new collection stream. The collector preserves old
stream files and pending uploads when starting that stream, even if the device
reuses earlier page numbers. A reset does not certify missing or unprocessed
recordings. Do not reset a working device to enable background recovery; accessory
authorization keeps its existing bond and recordings.

The factory-reset procedure deletes recordings not yet synced to the phone; see
the [vendor reset documentation](https://help.limitless.ai/en/articles/10547401-how-do-i-factory-reset-my-pendant).


A newly reset device can report a zero boundary while its first delivered page
is one. After a completed download, an unused provisional zero origin is
resolved to one only when every page from one through that read boundary is
saved locally and page zero is absent. The provisional metadata is preserved in
initial-origin.json. Existing chunks or acknowledged streams are never rebased,
and a received page zero is included normally. This resolves the initial bound;
it does not certify a missing page zero as transcribed.


A hardware reset can clear the device calendar clock. The collector synchronizes
it before requesting device status or downloading. Valid dated pages retain a
boot epoch derived from their monotonic uptime, scoped to owner, device, stream
and boot run. The worker uses that anchor to recover pre-sync page dates, keeps
source bytes unchanged, and corrects derived recording ranges before committing
text. Pages without a matching anchor remain queued. Encryption and decoding
checks still apply independently.


Foregrounding refreshes the Bluetooth state and reconnects an enabled collector.
If an authorized manager remains powered off or resetting after a prior state
callback, it is recreated with the same restoration identity. Paused collection
stays paused. Reconnect provides the same recovery without changing pairing,
stream identities or saved queues. Callbacks from retired managers are ignored.
Content-free connection-state.json records radio authorization and last contact
for diagnosis; the app shows the age of its last device status.

## Background collection and native timeline

Bluetooth callbacks drive saving and upload handoffs. A foreground timer is only a recovery aid. Quiet audio no longer disables the persistent flash transfer. Complete pages are persisted before bundling; an interrupted handoff is rebuilt from all retained streams after relaunch. Short background execution windows finish local handoffs, and BGProcessing provides an additional system-scheduled retry opportunity.

Bounded immediate file uploads use real Bluetooth wakeups, with two requests in flight and short deadlines. The independently scheduled iOS file-transfer queue remains a durable fallback if execution or connectivity is interrupted. Both paths send the same immutable bundle, and duplicate completion is idempotent. Content-free transfer receipts record the actual transport, cellular metrics, app state and server receipt ID. Larger backlogs use larger bundles to reduce request overhead.

File-backed background URLSession uploads use a stable identifier, launch-event delivery, cellular and metered-network support, and durable exponential retry state. The app waits for delegate result persistence before releasing iOS's background completion handler. Concurrent token refreshes share one request. The user can disable mobile data without discarding the queue.

AccessorySetupKit migrates the existing peripheral before a new CoreBluetooth manager is created. A launch for Bluetooth restoration can service the existing connection immediately; a subsequent foreground launch can complete the one-time migration. No hardware reset, unpair or flash erase is sent.

Apple controls scheduling. Bluetooth switched off in Settings, first unlock after reboot, exhausted storage and an unavailable server can delay collection. AccessorySetupKit adds recovery eligibility in situations such as force quit on supported iOS versions; it is not a promise of continuous execution. See Apple's [Bluetooth relaunch rules](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules) and [background transfer documentation](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background).

The native app has Timeline and Pendant tabs. It intentionally keeps search in the web/API surface. Timeline reads are cursor-paginated and previews bounded. Conversation transcripts are retrieved in bounded batches with owner RLS, displayed progressively and cached with iOS file protection. Mobile sync status uses verified Opus packet duration for pending uploads and confirmed server events for processed totals. It does not convert storage counters or transfer estimates into audio time.

## Deployed transcription

The production start command runs scripts/limitless/service.mjs. It supervises the web process and a leased transcription worker in the same service. The Railpack and Nixpacks configurations install FFmpeg in the runtime image. Supply the existing private worker settings through deployment secrets and set PENDANT_WORKER_ENABLED=true. Set it to false only when a separate supervised worker is intentionally responsible for processing.

The worker publishes content-free health to collection_workers while waiting and during requests. Owner-only status returns pending recording duration, recent completion and worker freshness. The read-only monitor (node scripts/limitless/monitor.mjs) mirrors these records into a connected host's Processes report. Install its macOS supervisor with node scripts/limitless/install-monitor.mjs. It never starts, stops or duplicates cloud processing.

Recognition normalizes bounded PCM windows, overlaps neighboring windows and performs a second, shorter-window pass after an empty result. Requests contain no expected phrase. Original provider window results and source audio remain retained. Empty audio recognitions are flagged for review, distinguished from diagnostic-only device data and can be requeued from the Pendant tab. A recheck keeps prior result revisions and does not replace existing nonempty text with an empty result. Recognition still needs real-speech quality checks; no ASR engine guarantees every word.

## Audio activity and reliable duration

The Pendant screen separates audio arriving on the phone, audio waiting to upload, and audio waiting for transcription. The reception indicator reacts only to newly saved pages with verified audio frames. It is not a voice detector or microphone level meter.

Processed totals and the 60-minute histogram use server-confirmed media duration. Each recording contributes once to upload and processing events, in the same transaction as the corresponding durable state. Retrying uploads or rechecking speech cannot inflate or reduce these totals. The all-time total is cumulative; the past-hour total rolls as older minutes leave the chart. A processed recording can still require speech review.

Durations come from audio packets, excluding gaps in recording timestamps and transcription padding or overlap. Unknown duration stays unknown. Newly saved audio is included in the local pending time before upload packaging; uploaded local recovery copies are excluded. The last confirmed server snapshot remains available offline, with a visible stale timestamp.

For existing saved objects, run `node scripts/limitless/measure-audio.mjs` with private runtime configuration. It verifies each source checksum and measures its packets without replaying transcription or changing checkpoints. Missing or undecodable media remain explicitly unmeasured.

## Native rendering and scrolling

Collector state uses per-property Observation so Bluetooth receipts do not invalidate the entire tab hierarchy. Receipt timestamps are coalesced for presentation only; saving and upload custody remain immediate. The activity graph is a single canvas. Its small receipt/freshness labels own their clocks, and horizontal selection runs alongside vertical scrolling.

Archive timestamps are parsed at decoding. Conversation bounds, titles, bounded previews and stable identities are prepared once, outside rendering. JSON decoding and file cache operations run on the archive cache actor. The timeline uses reusable rows and pauses polling while hidden or reading a transcript. Pagination and live refresh preserve conversation identity when entries overlap.

Keep date parsing, conversation grouping and file I/O outside SwiftUI view bodies. Validate rendering-related changes with synthetic grouping tests and physical-device scrolling; model timings are not frame-rate measurements.

## Collection intent, recovery and honest queue states

Only an explicit user pause persists as a collection stop. Bluetooth interruptions and retryable storage failures retain the intent to collect. Legacy unlabelled pause state migrates to automatic collection; recoverable transfers retry after backoff. Saved uploads and cloud transcription continue independently of a manual collection pause.

Upload activity is driven by body progress and recent task activity, with explicit network and retry state. Server activity requires fresh status. Queued duration is labeled as audio remaining, not an ETA. The foreground reconciliation timer also runs during scroll tracking.

Gap recovery keeps old source files. Pending audio excludes a retained source copy only when its linked recovery stream has a matching durable copy or a verified uploaded range. Missing destination copies continue to count as pending. Missing upload packages are rebuilt from retained bytes without changing their identity; changed flash content remains a conflict, while identical flash bytes with new transport headers are duplicate receipts. Diagnostics contain status, numeric ranges and comparison results, never raw recordings or transcript text.

## Continuous transcription

Audio uploads remain small, immutable custody units. By default the worker
assembles verified consecutive pages into 90-second recognition windows with
10 seconds of shared audio: 0–90, 80–170, 160–250 seconds. Source sample ranges
are saved with every result. Page gaps, recording-session changes, device runs,
and timestamp discontinuities end assembly; the worker never compresses a missing
range into apparently continuous audio.

Short fresh audio waits for more context. After 30 seconds without another
available upload, a shorter final window flushes the tail. An observed missing
page range gets a 30-second arrival allowance. Late earlier sources are handled
separately without moving the live cursor backward. These are initial latency
settings, not claims of optimal speech recognition. There is no VAD gate that
discards quiet audio.

Recognitions are saved independently of the final transcript transaction. A
failed commit or later recovery request reuses successful provider responses.
Longer empty results retain the shorter-window recovery pass; identical short
recovery inputs are skipped in continuous mode and remain marked for review. A database
owner lease, renewed during processing, prevents competing workers; the legacy
claimant also respects that lease during rolling upgrades.

The transcript list shows new windows as flat rows in reverse recording order,
without conversation titles or empty recording cards. The newest window is
provisional until its shared tail is reconciled or the source stops. The current
model supplies plain text, so the displayed time is an audio-window range, not
an invented word or utterance timestamp. Matching substantial suffix/prefix
text is removed only where source audio overlaps. Disagreements and ambiguous
repetition remain retained and marked for review. This can leave visible
repetition in a disputed boundary rather than silently deleting speech.

Apply the continuous-transcription migration before updating the worker. The
historical archive is not automatically retranscribed. Original objects and
provider responses remain available for recovery; chunk acknowledgement still
requires committed coverage of that complete source. `PENDANT_TRANSCRIPTION_MODE=chunks`
selects the legacy per-upload path for a controlled rollback.

## Connection recovery

The collector keeps a known, authorized Pendant collecting locally when cloud sign-in needs repair. The Pendant tab remains available; Timeline offers sign-in. Uploads and storage-release acknowledgments still require the authenticated server.

GATT writes are serialized. Discovery, notification setup, write responses, and status replies have deadlines. A retained backlog that makes no durable contiguous progress causes a bounded reconnect and replay from the Pendant's unacknowledged storage. Quiet audio after catch-up is not a failure, and an out-of-range CoreBluetooth connection stays pending so iOS can restore it.

Storage release is bound to the current connection, recording stream, fresh device storage observation, and the server's transcription checkpoint. Failed or unanswered acknowledgments retry. Device-confirmed acknowledgments have a durable cloud-report outbox, so a failed report does not block Bluetooth recovery.

Repeated storage counter regressions create a new recording stream while preserving earlier streams and queued uploads. A regression of previously confirmed released storage detects resets even after the new newest counter has caught up. Conflicting source bytes remain an explicit recovery error; they are never silently overwritten. A device reset can destroy recordings that had not yet transferred, so history transitions remain visible.

Real-device release checks should include background out-of-range recovery, a dropped connection during upload and acknowledgment, Bluetooth changes in Settings and Control Center, force-quit behavior on supported iOS versions, reboot followed by first unlock, cloud authentication failure, and a long offline backlog. Automated state-machine tests do not certify these operating-system scenarios.

The processing request's 15-minute earliest start is a fallback opportunity, not an execution interval. iOS controls background runtime and Bluetooth relaunch eligibility. There is no unlimited offline retention guarantee: both the Pendant and the phone have finite storage.


## Recording feedback and private diagnostics

The native Pendant tab separates Bluetooth connectivity from device transfer,
phone saving, uploads, and server processing. Queue-empty labels apply to that
stage only. A recently received page does not certify continuous recording or
prove that current microphone audio has reached the server. Latest observed
recording end times are distinct from receipt and completion timestamps; they
are maxima, not a claim that every earlier page is covered.

Apply the diagnostics migration before deploying the updated status route.
The owner-only `collection_diagnostics` RPC exposes source recording end times,
a sanitized processing error code and its scheduled retry. It never returns
recognition payloads, transcript text, credentials, or caller-selected owners.
When diagnostics are unavailable, existing queue status remains readable and
the native app labels the additional evidence as unavailable.

The expandable diagnostics section includes device retained pages, outstanding
page saves, session peak and last save latency including queue wait, current
stream checkpoints, queue observation times, worker freshness and retry state.
Save-queue presentation is coalesced; raw saving and custody operations remain
immediate. Reconnecting invalidates displayed server checkpoints until refreshed.

Export diagnostics writes a JSON document through the system file exporter.
It contains content-free status snapshots, up to 128 connection/queue events and
128 transfer results, build version and explicitly selected server diagnostics.
It excludes original audio files, upload bodies, transcript caches, account and
device identifiers, receipt IDs, and authentication material. Exports remain
private operational artifacts and require review before public sharing. The
bounded history records observed transitions; it is not a complete historical
proof of recording coverage. Export preparation can wait behind durable saves.


The Recording catch-up card shows elapsed wall-clock recording lag with an
explicit recording timestamp, rather than treating summed packet duration as a
backlog window. The checkpoint route resolves the source ending at the current
stream's contiguous transcribed page. A newer completed source cannot move that
boundary across a missing earlier page. An earlier known unfinished server
source takes precedence; when only that source is known, the screen warns that
earlier recordings may still exist on the device or phone. Missing or future
recording timestamps remain unverified. Stale boundary observations stay labeled.
When no backlog is reported, time since the last confirmed recording is labeled
as such rather than claimed to be missing audio. Silence and recording gaps can
be included in elapsed time, and this value is never a completion ETA.

### Bounded concurrent recognition and timing

`PENDANT_TRANSCRIPTION_CONCURRENCY` defaults to 2, accepts integers 1–4, and
limits in-flight recognition requests within the existing account lease. Setting
it to 1 restores serial recognition. A batch plans at most twice that many
windows. Assembly stops at that number of ready windows or 90 seconds per lane,
so short sessions do not require downloading a duration-sized backlog first.
Page, session, run and clock boundaries remain unchanged. This does not merge
unrelated fragments into a fabricated continuous recording.

Recognition requests can complete out of order. Coverage, transcript overlap
reconciliation, and source acknowledgement commit in source order through the
existing database transaction. Failed earlier recognition or commit prevents
later coverage commits. Already saved later recognitions remain reusable after
retry. Started tasks are cancelled and drained before releasing the owner lease.
Parallel windows use an empty text prompt consistently across retries; their
actual shared audio supplies context, and reconciliation uses the committed
predecessor result. Assess transcript quality when comparing concurrency policies.

The worker reuses immutable decoded PCM across cycles in an owner/hash/object
scoped LRU cache (8 sources, 64 MiB retained PCM buffers). Failed decoding and
missing clock anchors are never cached. Original stored objects and durable
recognition caches remain authoritative across restarts. PCM/WAV preparation
for the next planned window overlaps earlier requests. For an empty window of
10 seconds or less, continuous mode skips the shorter-window recovery request
because its normalized, padded input would be identical. It still retains the
empty recognition and marks the source for review; longer empty windows retain
the different, shorter-window recovery pass. The legacy chunk mode is unchanged.

Each completed window records content-free cumulative batch timing for storage
download, validation/clock database work, decoding, provider requests, cache reuse
and elapsed time. Commit timing and current in-flight work are also published in
the worker's Processes report. Summed concurrent provider durations are not wall
time or a measurement of provider-only server compute. Apply the pipeline
diagnostics migration for owner-only numeric timing snapshots and the amount of
newly covered audio in the last 15 wall-clock minutes, excluding shared overlap.
The native diagnostics screen displays those measurements and labels stale
status. Audio processing rate is not an ETA or proof of contiguous coverage.

## Replayed streams and transcription reuse

The continuous worker checks for completed sources from the same owner and
Pendant with overlapping page numbers in a different collection stream. That
range query identifies candidates only. Original stored JSON checksums,
stream identity and supported page framing are verified before indexing the
SHA-256 of each complete flash-storage message, excluding its transport envelope.
The device run, session, page number, recording clock and raw contents all remain
part of that proof. Matching dates, similar transcript text or matching page
numbers alone never authorize reuse.

A source is reused only when every page matches a completed source without an
outstanding speech-review flag. Sources can have different upload boundaries.
The existing transcript stays in the archive; no duplicate transcript or provider
request is created. Per-page provenance, job completion and contiguous checkpoint
advance commit together under the worker lease. Original objects are retained.
An active recognition overlap is finished normally before reuse is attempted.
Partial matches, unavailable old objects and review-required sources fall back to
normal transcription. Reuse does not count as newly processed audio activity.
The legacy per-chunk rollback mode retains its original recognition behavior.

Apply the duplicate-transcription migration before updating the continuous
worker. Old sources are fingerprinted lazily when a replay overlaps their range;
no archive-wide download or retranscription is required. A bounded candidate
search can miss a duplicate, which causes recognition rather than dropping audio.
This release does not retroactively remove transcripts already duplicated.

The owner-only status endpoint includes `processingEnabled`, independently of
worker freshness and saved errors. The native app distinguishes an intentional
server pause from an unavailable processor and stops promising automatic retries
while processing is disabled. Old servers that omit the field remain readable.


## Energy use and thermal recovery

Audio still reaches synchronized local storage before it can be released from the
Pendant. Queue summaries reuse the actor-owned recording index instead of
enumerating saved files on every refresh. Recomputable diagnostic and server
display snapshots use atomic replacement without forcing a storage sync.

Each upload uses one transport. Real accessory execution opportunities start a
bounded immediate transfer, including while the screen is off. Expired or failed
immediate transfers use the system-managed background file-transfer session as a
fallback. A file already owned by either transport is left alone. A one-time
migration hands unstarted queued transfers back only after cancellation completes. Background live audio is normally packaged over
a 30-second interval or a full batch; foreground live packaging uses 10 seconds.
Uploads continue to respect the mobile-data setting.

Cloud status and recording checkpoints are reserved before network requests
start. Foreground polling is limited to every 15 seconds per endpoint. Background
polling uses 60 seconds while work is outstanding and five minutes when idle.
Failures increase the retry interval to a maximum of 15 minutes. Explicit refresh
requests a new observation immediately; these intervals never certify missing
recordings or allow premature storage release.

When iOS reports serious or critical thermal pressure, the app asks the Pendant
to retain new recordings, drains local saves, and stops starting transfers.
Collection resumes on a thermal-state change or the next execution opportunity
after the phone cools. Retention
remains limited by available Pendant storage.

For energy validation, install an optimized Release build and compare screen-off
collection against the same phone with collection stopped. Record duration,
battery level, thermal state, CPU and network activity, and recording/upload
continuity. Keep connectivity, charging and recording workload comparable.
A short transfer smoke test or virtual-time scheduling test does not establish
battery life.


Confirmed-storage cleanup enumerates the small set of remaining local files.
It does not retry deletion for every historical upload entry. Historical manifests
remain intact, unconfirmed files are retained, and confirmed files left after a
failed cleanup are eligible again when a later acknowledgment is processed.
