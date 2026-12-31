# Pendant for DeepLog

A native iPhone timeline, transcript reader and background Pendant collector. Requires iOS 17 or newer. AccessorySetupKit recovery requires iOS 18 or newer.

Normal collection uses stored flash pages with real-time mode disabled. Separate
real-time replies are captured only by the bounded diagnostic probe and are not
part of the archive ingestion path. Each recording must be durably saved before
upload and confirmed transcript coverage is required before storage release.
Backfill freezes its device page range and tracks unique observations within it;
new pages outside that range never complete or refresh its watchdog. New stored
pages get a separate packaging opportunity while retained pages are replayed.
`transfer-cursors.json` provides content-free arrival and backfill diagnostics.
Restarting records an interruption without adding a new retry penalty; actual
transport and storage faults retain their backoff.

An opt-in `--pendant-dual-mode-probe` launch argument runs one transport test:
30 seconds of batch-only transfer, 60 seconds with batch and live flags enabled,
then a 30-second batch restoration sample before returning to normal stored-page collection. Metadata is saved locally in
`transfer-mode-probe.json`. Normal launches select batch-only delivery. During the probe,
interleaved live page IDs do not drive the sequential batch-read watchdog; GATT,
status and connection checks remain active. Missed restoration or a connection
interruption produces an incomplete result, not a successful comparison.
Separate live packets, if supplied, are durably retained in a private bounded
capture before live-flow ACKs; they do not authorize flash deletion and are not
counted as archived/transcribed audio. Probe receipts, mode-write timestamps and
recording timestamps establish observations only, not universal firmware support
or a throughput benchmark. Test audio is excluded from metadata reports.
A private `transfer-probe-request.json` containing `kind: "batch-live"` and an
`expiresAtMs` within five minutes can request the same test once on launch. The
request must be consumed successfully before activation. Incoming status alone
does not mark a restored connection ready before its write characteristic is
available; the probe establishes an acknowledged batch baseline with bounded
startup attempts.

Gap recovery records bounded, content-free replay evidence in `gap-recovery.json`:
the missing range, first/highest verified receipts, duplicates, and firmware,
parser and save errors. Diagnostics export includes the latest eight attempts
and at most 32 recent page errors. Error replies are never counted as saved audio.
For holes followed by saved pages, each batch replay has a frozen end page and a
35-second forward-progress watchdog checked while the app has runtime. A retained prefix may still require one long traversal after reconnect; no
selective page-read command is assumed. Repeated identical
page IDs do not extend the watchdog. Two interrupted attempts trigger 1, 2, 4, then 5-minute retry pauses.
A pass stops once all currently missing ranges within its frozen goal have been
attempted, even when firmware errors leave them unreadable. It does not replay
the saved tail merely to finish diagnostic coverage. Unchanged attempted gaps
back off for 5, 15, then 60 minutes. While a durable batch transfer is running,
a checked unchanged gap does not restart it; new holes can retry after the
current traversal finishes, and natural reconnects retain normal recovery. Retry state survives relaunch
and reconnect; a shrinking gap resets backoff. New microphone audio remains on the durable flash-page path.
During pauses the pendant retains new recordings, while phone uploads and cloud
transcription continue. Neither exhaustion nor a firmware error authorizes
storage release, skips missing pages, or proves permanent loss. A batch receipt
range that excludes a hole is evidence of non-observation, not proof of a
firmware skip. No selective page-read command is assumed.

Generate and build with XcodeGen and an Apple signing profile:

    swift test
    xcodegen generate

Private Debug settings belong in ignored Local.xcconfig. Release builds exclude those overrides. Configure the archive's HTTPS host and use the approved owner's magic link. Tokens stay in Keychain.

In the Pendant tab, choose Enable background recovery and authorize the existing accessory. Migration preserves its Bluetooth bond and recordings. Start syncing and leave Bluetooth enabled. The app uses Bluetooth restoration, event-driven durable writes and file-backed background uploads. Mobile data is enabled by default and can be disabled in the app.

The timeline uses the same archive records and transcript APIs as the web reader. Adjacent capture records are grouped for reading. Recent days and opened transcripts are cached locally with file protection. Sync status uses measured audio duration and observed transfer rate; unreceived audio is not assigned an invented duration.

Configure the private bucket, migrations and deployed transcription worker before cutover. See docs/pendant-collection.md for custody, runtime settings and real-device validation. A build is not proof of locked-screen, cellular or long-disconnection behavior.

Connection recovery serializes Bluetooth requests, retries stalled setup and known recording gaps, and retains iOS's pending reconnect while out of range. Cloud reauthentication does not disable a previously paired local collector. Storage acknowledgments require fresh device state and retain a durable report outbox. Counter restarts preserve earlier streams and require repeated evidence before creating a new recording epoch.

Run swift test --jobs 2 for the queue, custody and transport-state regression suite. Complete the physical-device scenarios in docs/pendant-collection.md before claiming background reliability; neither a build nor a unit test proves an uninterrupted 36-hour catch-up.

Page ingestion reuses validated stream metadata in the store actor and creates complete upload batches during active transfers. Cached mutations become visible only after their synchronized manifest write succeeds. Raw pages remain durable before handoff, and release still requires the verified transcript checkpoint. Diagnostics distinguish store service time from time waiting outside the store, count duplicate pages and report upload handoffs. Timing includes bundle creation when the page completes a batch; it is not a disk-only measurement.

The transfer watchdog recognizes increasing page indices only after their saved bytes have been verified, including identical retained duplicates. Replaying a long retained prefix therefore does not restart every stall interval. Repeated identical indices still time out. The replay goal remains bounded until contiguous custody catches up, so continuing live pages beyond an unresolved hole cannot keep postponing recovery.

The Pendant tab includes a rolling hour of phone-transfer receipts, with separate new-page and replay counts. Only successful page-store completions are counted; replay is not additional audio coverage. Minute bars support touch and VoiceOver inspection. History starts when tracking begins, persists locally in a bounded metadata file, and appears in diagnostic exports. Transfer/save feedback is published at most once per second while foregrounded;
background drain callbacks and verified duplicates do not publish per-record UI
updates. Diagnostic counters and raw recording persistence continue. History writes are limited to every five seconds plus background flushes. An abrupt termination can lose the most recent unflushed diagnostic counts without affecting stored audio.

Phone inventory counts the actual missing raw-page ranges, including holes, rather than treating every page after the contiguous checkpoint as absent. A cached interval inventory is updated only after successful raw writes. The active stream can package later contiguous saved ranges while retaining its original origin and missing prefix; late prefix pages can be packaged afterward. Contiguous upload/transcription acknowledgement gates still prevent release across gaps. Archived recovery copies retain prefix-only packaging. The main Pendant screen shows inventory, transfer bars, upload and processing status; explanations and recovery actions live under Details.

Replayed storage responses may change transfer sequence or ingest metadata.
Duplicate matching compares page index, device run, session and the complete
flash body, preserving the original saved bytes. Changed recording bodies or
identities remain conflicts. A verified replay clears transient saving errors.
The connection indicator waits for actual saved audio before showing the green
recording state; a device-reported recording flag alone is insufficient.

### Capture failure protection

The collector recognizes microphone buffer-allocation and audio-processing errors
in saved firmware logs. The warning survives app relaunch and clears only after
audio bytes recorded more than five seconds after the fault are durably saved,
so residual buffered frames do not prematurely declare recovery. Recording timestamps order this evidence;
receiving an old recording again cannot confirm current capture. A recent audio
receipt is not a guarantee of continuous recording, and silence alone is not a
firmware failure.

Settings offers five independent local alerts. The app asks for notification
permission only when requested. A fresh microphone fault or two minutes of
confirmed stopped status after active recording or listening triggers a capture
warning. Import warnings require a backlog and 30 minutes without newly saved
audio while recording. Upload warnings require an hour without successful
uploads, a pending phone queue and confirmed missing Pendant pages. Storage
alerts escalate at 90%, 98% and full. Low battery alerts escalate at 20% and 5%
when the battery is off charge. Pausing collection clears the alerts.
iOS suspension or disconnection can delay detection.

Release signing requires Time Sensitive Notifications. To use that capability
in Debug, set PENDANT_NOTIFICATION_ENTITLEMENTS to PendantCollector.entitlements
in the private signing configuration with a matching profile. Upload alerts
always use standard priority. Other alerts fall back to standard priority when
Time Sensitive Notifications are unavailable.

Normal collection also suppresses redundant transfer-mode writes after a successful
GATT write. Explicit bounded gap replay can still restart a transfer, and reconnects
reset this suppression. These measures reduce avoidable transfer resets; they do
not establish or fix the firmware cause of microphone buffer exhaustion.
