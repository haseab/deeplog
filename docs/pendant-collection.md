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

The worker publishes a credential-free Processes report, including actual committed chunks, waiting state and errors. Expired leases can be reclaimed. Failed work remains queued with retry backoff. Do not start competing copies merely because an external request is slow.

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

After preserving outstanding recordings and resetting the device, use Pair
Pendant in the collector. This clears the client's stale connection attempt,
discovers the device, and starts a separate collection stream at the device's
reported origin. Old stream files and pending uploads are retained and continue
to upload, even if the new device session reuses the same page numbers. A reset
does not certify the missing or unprocessed pages of an earlier session.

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
