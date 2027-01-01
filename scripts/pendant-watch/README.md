# Pendant health checks

Apply the pendant_watchdog migration with pg_cron and pgcrypto available.
Enroll one existing archive owner by inserting its UUID into pendant_watch.devices
(owner_id) through a private administrative connection. Each owner has one collector.
The database checks every five minutes and keeps 14 days of numeric readings and
timestamps. No audio or transcript content goes into these readings.

Build the iPhone app with PENDANT_WATCH_HOST (Supabase hostname only) and
PENDANT_WATCH_PUBLIC (publishable key) in private build settings. Never put
administrative credentials in the app. Verify received_at advances during sync.
A phone check-in can request recovery after 30 minutes without newer audio while
recording, or an hour without uploads with queued files. Both require pages
missing on the phone. Recovery is limited to three attempts per unchanged
incident per app session, spaced at least five minutes apart.

From the configured archive service checkout, run
`node scripts/pendant-watch/monitor.mjs --deliver` as a user launch agent
with RunAtLoad and KeepAlive, an absolute Node executable, checkout working
directory and PATH containing bb and psql. Omit --deliver for observation only.
The reader publishes pendant-watchdog to BB Processes every minute. Check with
`bb dev-servers processes --json`. Verify BB mobile delivery is configured.
BB fallback can alert on import, upload and critical storage (98%) when direct
push is unavailable. It cannot wake the collector. Heartbeat and transcription
warnings remain diagnostic only. The SQL evaluator clears only expired leases.

For the optional scheduled Worker, generate an independent high entropy secret
and store its SHA-256 digest in dispatcher_hash for the enrolled owner. Configure
HEALTH_URL (HTTPS Supabase origin), PUBLISHABLE_KEY and DISPATCH_SECRET as
Worker secrets. Deploy from this directory with Wrangler in the intended account.
Check dispatch_at advances. A stale database schedule triggers evaluation on
the next Worker check. For direct delivery, configure APNS_TOPIC, APNS_PRIVATE_KEY,
APNS_TEAM_ID and APNS_KEY_ID as Worker secrets and sign with a push-enabled
profile matching PENDANT_APNS_ENV and the app topic. Debug requires opting into
push entitlements. Verify registration by checking push_token IS NOT NULL.
Apple acceptance does not guarantee delivery or a background wake.

Run `node --test scripts/pendant-watch/watch.test.mjs` from the repository root.
Run the SQL assertions in a rolled-back transaction with an enrolled test user
as the JWT subject. Do not commit environment files, device tokens or signing keys.
