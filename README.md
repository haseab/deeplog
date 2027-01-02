# deeplog
for hardcore time trackers

open source software

uses toggl in the backend

## Railway process lifecycle

`railway.json` starts Next.js directly with `exec node`, so Railway's SIGTERM
reaches the server without an npm wrapper reporting the planned shutdown as a
failed command. Next.js handles SIGTERM and exits successfully after closing
connections. Railway allows 30 seconds for this cleanup before sending SIGKILL.
Keep `NEXT_MANUAL_SIG_HANDLE` unset so Next.js retains its built-in signal handlers.

This configuration takes effect on the next deployment. When checking the fix,
replace that deployment once more and confirm its outgoing process shuts down
without `npm error signal SIGTERM` or a crash notification. The first deployment
of this fix still stops the previous version using its old npm command.

## Recording task extraction

Task extraction runs on Railway with a persistent volume, using a per-recording
filesystem ledger instead of the legacy processed timestamp. GPT-6 Luna enumerates
potential todos; GPT-6.1 Sol reviews them against the full transcript and keeps
only relevant, concrete, still-actionable obligations before Todoist delivery. It rescans seven
days, resumes older incomplete work, and records individual Todoist deliveries.
See [TASK_EXTRACTION.md](TASK_EXTRACTION.md) for volume configuration, migration,
backfills, status, and recovery. The extraction route cannot run on Vercel.

In History (`/pendant`), **Test extraction** previews candidates over an arbitrary
date range without creating Todoist tasks or adding candidates to the production
delivery ledger. It reports progress across all pages and supports stop/resume.

## Time-entry links

The table accepts `from` and `to` as dates or ISO datetimes:

- Whole days: `/?from=2026-11-01&to=2026-11-05`
- Local times: `/?from=2026-11-01T14:30&to=2026-11-02T10:00`
- Exact UTC instants: `/?from=2026-11-01T22:30:00Z&to=2026-11-02T18:00:00Z`

Dates include the entire end day. Datetimes use an inclusive start and exclusive
end; entries that overlap the window appear with their full original durations.
Seconds and milliseconds are supported, and dates and datetimes can be mixed.
Values without an offset use the table's selected timezone. `Z` or an explicit
offset fixes an exact instant; encode a positive offset's `+` as `%2B` in a URL
(for example, `2026-11-02T10:00%2B05:30`). Nonexistent or repeated local times
at daylight-saving transitions require a valid explicit offset instead.

Datetime boundaries survive reloads, pagination, and resyncs. Choosing a new
range in the calendar switches back to whole days. The main
`GET /api/time-entries` endpoint accepts the same formats in `from_date` and
`to_date`, with `timezone` selecting the timezone for offset-free values.

### Search time entries

Use the **Search time entries** button beside Analytics and Fullscreen to reveal
a search bar and project/tag filters in the existing toolbar row. The sync badge
fades out to make room; the table stays in place. Advanced rules open in a popover.
The date picker stays separate. Enter submits the search; Option+D/P/T opens the date/project/tag
filters. Close search to return to the normal timeline without leaving the page.
Submitted search criteria are remembered in this tab for five minutes, scoped to
the authenticated account. Returning within that window restores the criteria without running the search;
returning after expiry opens fresh search controls. Open results are not cleared
when the window expires.
Search descriptions using contains, does not contain, starts with, ends with,
exact, not exact, empty, or not empty. Add description rules and choose **Match all
criteria (AND)** or **Match any criterion (OR)** to combine them with project and
tag selections. Project selections match any selected project; a tag selection
requires every selected tag. The inclusive date range always applies. Advanced
rules and the combination mode are included in the five-minute search recall.
The results reuse the timeline's editable table. Select loaded results for project,
tag, description, find-and-replace, or delete actions. Find-and-replace is literal
and case-sensitive and previews affected entries before applying. Combining is
unavailable in search results. Encrypted descriptions cannot be searched upstream.

Selecting multiple entries reveals a floating **Bulk edit** button. Changes are
previewed immediately and sent when their 30-second Undo toast closes or the app
is backgrounded. Press Cmd/Ctrl+Enter on the timeline to submit the latest preview
immediately. Focused editors keep their own shortcut. Reviewing bulk history
pauses the window and disables early submission. Undo individual entries, a batch, or
all uncommitted batches there. Saved field edits can be restored through a new
preview; committed deletions cannot be restored. Pending deletions remain visible
until saved. Conflicts and failures retain results and recovery snapshots;
uncertain writes require a read-only status check before undo or retry. History
is kept in the current view only. Leaving with pending changes prompts a warning.

Results stay visible while editing. After changing entries, finish syncing and
search again before loading additional matches, so report pagination cannot skip
entries when a description changes or an entry is deleted.

Each result's **Open in timeline** action opens `/?context=<entry-id>` in a new tab,
showing the entry and up to five neighbors on each side. Scroll toward either edge
to load more, or use the newer/older buttons. The context is independent of search
filters and preserves the visible position when newer entries are prepended.

`GET /api/time-entries/search?q=planning&from_date=2026-10-01&to_date=2026-10-31`

Send the Toggl session key in the `x-toggl-session-token` header, as with the
other time-entry endpoints. No API key is required. The route uses the Analytics
query endpoint observed in Toggl Track's Detailed report in Chrome, with its
description, project, and tag filters, scoped to the authenticated user and workspace.

`from_date` and `to_date` are required; omit `q` for date-only searches. Dates are inclusive `YYYY-MM-DD`
calendar dates in the Toggl profile timezone. Optional `page` is zero-based
(default `0`); `limit` is `1`–`100` (default `100`). Results are newest first.
Optional `match` accepts `phrase` (default), `not-contains`, `starts-with`,
`ends-with`, `exact`, `not-exact`, `empty`, or `not-empty`. Empty operators need no
`q`; other nondefault operators require it. `conditions` is a JSON array of up to
eight additional `{ "match": "phrase", "text": "planning" }` description rules.
Use `combine=or` to match any criterion; the default is `and`. Account scope and
date range always apply outside this group. `projects` is a comma-separated
list of project IDs (or `none`); `tags` lists tag IDs, all of which must match.
All criteria are sent to Toggl before pagination. Project lists match any selected
project. No project uses `empty`, combined with an OR group when other projects
are also selected. Each selected tag adds its own array
condition so every tag must match, grouped together when using OR. Description
rules use Toggl's corresponding operators upstream, before pagination and counts.

The response contains `timeEntries` (the app's usual entry shape, with UTC
timestamps and duration in seconds), `profileTimeZone`, and
`pagination: { page, limit, hasMore, total? }`. A full first page uses Toggl's
count aggregation with the same filters to establish the total. Short pages
already establish the end and need no count request. The results view retains
the count across loaded pages. If the optional count is unavailable, pagination
falls back to page size and may need one final empty request. This is a historical report search;
running timers and recent changes may not yet appear in Toggl Analytics.

Invalid input or a missing session returns `400`; an expired session returns
`401` with `isSessionExpired: true`; Toggl rate limits return `429`, and upstream
failures return `502`. Responses are not cached.

## Successive entry actions

Splits update immediately and show an Undo (⌘Z) toast before saving. Undo removes
the new segment and restores the original; Cmd+Enter saves immediately. The undo
window uses the same configured duration as combine (four seconds by default).
Pending toast actions submit immediately when the page becomes hidden, exits, or
the embedded tracker is hidden by its host. Bulk history review remains paused.
Submission uses the existing ordered write path; offline or interrupted requests
still follow its recovery rules, so backgrounding does not prove a save succeeded.

Combine, split, description uploads, and delayed field edits share an entry-level
mutation queue in the current browser tab. A follow-up action commits an earlier
combine, split, or field edit's undo window, then waits for its server acknowledgement.
Renaming the new segment, including by choosing a recent timer, keeps Split Undo
available until submission. Undo removes that segment and its queued rename together.
The UI still updates immediately. Split children retain their queued actions when
the server replaces their temporary IDs, and late acknowledgements do not replace
newer optimistic times. If a prerequisite fails, dependent writes stop and the app
shows an error; description drafts remain recoverable locally.

With the development server running, the mocked regressions are:

```sh
node tests/combine-shortcuts.mjs
node tests/split-undo.mjs
node tests/successive-entry-actions.mjs
TEST_BASE_URL=http://127.0.0.1:3020 node tests/offline-descriptions.mjs
npx tsx --test src/lib/entry-mutations.test.ts
```

## Toggl request pacing

Server-side Toggl requests share a per-credential queue across timeline routes,
session validation, tracking integrations, and summarization jobs. Each credential
has at most one upstream request in flight. Session-authenticated (Bearer) requests
share a token bucket with capacity **8** and refill **3 requests/second**. Available
tokens allow immediate starts; only an exhausted budget waits for refill. A normal
six-request sync has no fixed gap between calls.
Public API token (Basic) requests retain at least 1.1 seconds between starts.
Different credentials have independent queues.

A Toggl `429` starts a shared cooldown using its valid `Retry-After` header.
Without that header, session cooldowns start at one second and double on repeated
throttling up to 30 seconds; escalation resets after a minute without throttling.
The burst budget is drained on 429 and refills during recovery. Public API token
requests retain a two-minute fallback. Queued and new calls return a local `429` during that
cooldown without contacting Toggl. The queue never automatically replays writes;
existing draft recovery and operation error handling remain responsible for retrying.
Rate limits propagate as HTTP `429` with `code: "TOGGL_RATE_LIMITED"`,
`retryAfter` seconds, `isSessionExpired: false`, and a `Retry-After` header,
including failures during session validation. The frontend shows a shared rate-limit
toast and pauses background description checks for that session until the cooldown
ends. Description drafts remain saved locally; failed interactive writes keep their
existing rollback/retry behavior.
Requests canceled while queued do not reach Toggl, and network errors release the semaphore.

To keep foreground loads responsive, successful profile, workspace, project and tag
GETs are cached per credential and full URL for five minutes. Concurrent metadata
reads share one request; canceling a caller does not cancel other callers' reads.
The server metadata cache excludes entry descriptions, running timers and Analytics queries.
Project/tag writes and upstream 401 responses invalidate the credential's metadata.
Background description uploads wait for the first successful timeline load.
Unresolved conflicts (including missing entries) are retained for explicit review
instead of being polled on tab focus or a timer. Focus refreshes never supersede
an active timeline load; manual reloads and date changes still can.

Actual quota headers also matter: zero `X-Toggl-Quota-Remaining` pauses further
network calls in the observed user/workspace/organization scope until
`X-Toggl-Quota-Resets-In` expires. A successful last allowed request still succeeds.
Explicit quota exhaustion without a reset uses a one-hour fallback. Quota failures
return `402`, `code: "TOGGL_QUOTA_EXHAUSTED"` and `Retry-After`, retain drafts and
pause their background checks. Generic payment/feature 402s are left alone.
Workspace-to-organization aliases are not inferred, so sibling scopes can each
observe their own exhaustion before being paused. Cached metadata remains usable.

This session policy is based on read-only measurements recorded in [AGENTS.md](AGENTS.md):
3.25 requests/second passed for two minutes; 3.5/second eventually throttled;
saturated backend instances each accepted 11 immediate requests. Routing and other
traffic affect results, so these are empirical observations rather than a service
guarantee. Public API quotas were not consumed by the tested session traffic;
the application still honors real quota signals.

Coordination is in memory within one Node process. Multiple production replicas,
other applications, and different credentials for the same Toggl account are not
coordinated. Restarting the process clears the queue and cooldown state.

```sh
npx tsx --test src/lib/toggl-fetch.test.ts src/lib/toggl-request-budget.test.ts src/lib/toggl-rate-limit.test.ts
```

## Local development ports

- The development server for **deeplog** uses **http://localhost:3020**.
- Run `npm run dev` in the normal checkout; its development script sets port **3020** explicitly. Do not use localhost:3000 or silently increment ports.
- Reuse an existing server for this checkout. If the assigned port is occupied by an unrelated process, inspect ownership rather than stopping another project's server.
- Port changes must update the development script, README, environment examples, and local integration/callback URLs together. Keep real credentials in ignored local environment files; never commit them or change production URLs for local development.


## Tracking connections

The public home page accepts a Toggl session key. Those requests read and write
Toggl directly through the shared server transport; they do not access or import
into the deployment owner's database. Deploying private storage does not require
public Toggl users to sign in.

The owner can visit `/login` explicitly. A verified owner session selects native
DeepLog storage on the home page; no owner sign-in link appears on that page.
Browser login returns to the tracker, while Pendant login retains its existing
destination. Switching to native storage preserves a previously saved Toggl key
separately so provider-specific drafts and cached identities are not mixed.

Backend selection is request scoped in `tracking/runtime.ts`, behind the existing
route and transport interfaces. The frontend supplies `x-deeplog-backend` with
`toggl`, `deeplog`, or `auto` for discovery. The header is a routing preference,
not authentication: native access still requires an owner session or the trusted
BB host configuration. A private storage failure never falls back to Toggl.

## Toggl request efficiency and diagnostics

Stable profile/workspace/project/tag reads are credential-scoped, coalesced and
cached for five minutes per server process. Entry edits keep that metadata warm.
Project/tag mutations invalidate only the matching metadata family; upstream 401s
invalidate all metadata for that credential. External metadata changes appear on
expiry (or after a server restart). Cold processes must still load metadata.

The UI sends project IDs for known selections; name-only requests remain supported
for old clients and pins whose projects are absent from the active list. Ordinary
field edits use one workspace PUT without first reading the entry. Description
edits retain a fresh account-scoped three-way conflict check. Recovery sends bounded
uncertain-upload evidence with that same check, so an acknowledged or uncertain
upload does not require a separate review read. Evidence is cleared on acknowledgement.

Timeline loads return a `snapshot` token. Load More sends that token to reuse the
same sorted range rather than download the full Analytics range again. Snapshots
are scoped to credential, range and timezone, expire after five minutes, and are
bounded to 32 per process. Successful entry/project/tag writes and upstream 401s
invalidate that credential's snapshots; a write during loading prevents publishing
that load as a reusable snapshot. Explicit refresh always queries fresh entry data.
Expired, evicted, invalidated or cross-process snapshots fall back to a fresh load.
Changes made in other Toggl clients become visible on refresh or snapshot expiry.

Server logs contain two structured event families:

- `[toggl-request]`: one per wrapper call, with cache `hit`, `shared`, `miss` or
  `bypass`, status, outcome, total duration and queue/network timings.
- `[toggl-upstream]`: one per actual outbound fetch, including failed fetches and
  reads which finish after the initiating browser request cancels. Count these
  events for actual egress; a shared cache caller does not produce another fetch.

Endpoint IDs are normalized to `:id`; headers, credentials, query strings,
descriptions, bodies and exception messages are excluded. `networkMs` measures
fetch through response headers, and `queueWaitMs` includes both predecessor wait
and, for public API token requests, rate pacing. Session requests have no fixed
spacing; session requests use the shared burst budget, and both authentication
types retain serialization, quota tracking and shared 429 cooldowns.

Summarize captured logs by endpoint, cache reuse, egress, errors and p95 timings:

```sh
node scripts/summarize-toggl-requests.mjs /path/to/server.log
# Or pipe captured hosting logs into the command without a filename.
```

Warm-cache request counts verified at the mocked upstream boundary: field edits
1, description save/recovery 2, timeline refresh 2, timer switch using an ID 3,
and snapshot pagination 0. Cold metadata and additional tag pages add requests.
These counts are regression-test results, not a production traffic measurement.

## List refresh timings

List loads emit one `[deeplog-refresh-client]` record in the browser console and
best-effort server logs, and one `[deeplog-refresh-backend]` record in server logs.
Match their `requestId` to distinguish browser delays from backend work. Existing
`[toggl-request]` and `[toggl-upstream]` diagnostics remain available.

Client fields are milliseconds: `requestMs` measures dispatch through response
headers, `decodeMs` covers body transfer and JSON parsing, and `commitMs` covers
reconciliation through React's layout effect. `totalMs` ends after two animation
frames (`paint-opportunity`), an approximation rather than GPU paint completion.
Hidden pages and stalled frames use `hidden` or `paint-timeout`; failed, aborted
and superseded requests have distinct outcomes. Measurement starts at load
execution, not the physical input event.

Backend records include total handler time and fixed phases with request/cache
counts, queue wait, network time and total request time. `Server-Timing` exposes
`dl_api`, `dl_queue`, `dl_network` and per-phase totals on the list response.
Phase durations include cache waits and can overlap; they need not sum to handler
time. Comparing browser `requestMs` with `dl_api` exposes transport/dispatch overhead.

Client reports contain only a random correlation ID, timing numbers, status,
outcome and visibility. No descriptions, entries, selected dates, account IDs,
URLs or credentials are logged. The same-origin JSON endpoint is strict,
size-bounded and rate-limited; client reports are untrusted diagnostics, not audit
evidence. Reports are never retried and cannot block refreshes. Caching,
mutations, timers and saved drafts are unchanged.

## Optimistic entry actions

Editor and Undo-toast lifecycle diagnostics are batched to production logs as
`[deeplog-toast-client]` via `/api/diagnostics/toast`. Match `pageId`, event
`sequence`, and page-local `entry`/`toast` aliases to trace typing, editor
transitions, mutation queueing, toast creation, pause/re-arm attempts, Undo and save
completion. Client `at` is event time; hosting timestamps may reflect buffering.
Aliases reset on reload and cannot be joined to real entry IDs. Payloads exclude
descriptions, toast text, account IDs, URLs, credentials and exception messages.
Batches contain at most 64 events every two seconds, report dropped events, and
are never retried. Unchanged editor reports are ignored before buffering so they
cannot crowd out toast lifecycle events. The server strictly validates payloads, bounds streamed bodies,
rejects cross-origin reports and rate-limits intake. These best-effort, untrusted
client diagnostics do not establish that a toast painted or a user saw it.

Entry actions read the current local snapshot, including unsynced description
drafts and empty descriptions. Split and combine save earlier description edits
before their dependent server writes. Split confirmation accepts one submission
per opening, including when Enter is repeated during the closing animation.
Matching description conflicts are rechecked read-only at a bounded interval.

Run the component regressions with `npm run test:optimistic`.

## AI activity by time entry

Select an entry and press Ctrl+Shift+Option+P (Command+Option+Shift+P also works)
to open BB AI activity for the entry's exact interval. Running entries use the
time the shortcut was pressed as the end. The BB page groups your sent messages
by project and thread, links to each message, and estimates foreground time from
Retrace. URL matches take precedence over unique exact thread titles; conflicts,
missing recordings and other apps stay unattributed. This is an attention estimate,
not a measurement of all work related to a thread. Reports include archived visible
BB threads and exclude agent/system prompts. Intervals use [start, end).

Standalone DeepLog uses the BB web address saved in Settings → General → BB analytics,
or the runtime server environment variable `BB_PUBLIC_URL` when no browser override is saved
(for example `https://bb.example.com`); embedded DeepLog
navigates directly within BB. No message contents are sent to DeepLog's server.
Set the recording machine and optional database path in BB's DeepLog plugin settings.
The database is queried read-only on that machine; it defaults to Retrace's configured
storage location. Browser URL matching uses the configured BB public URL.

## Shared frontend for embedded hosts

`npm run frontend:pack` packages the canonical browser components as
`@deeplog/frontend`, with compiled modules/types, CSS, icon and source provenance.
The package is built from the application module graph, not a second source copy.
See `packages/frontend/README.md` for host callbacks and release requirements.

### Local recent timers

Recent timer suggestions and usage rankings stay in each browser, scoped to the
connected tracking account and workspace. Device pairing and cross-device recent
timer sync have been removed. Existing local suggestions remain available offline.

Each browser gradually accumulates suggestions from the connected account's last
three calendar months of entries, 100 entries per page with a 15-second pause.
An account/backend-scoped local coverage flag records the fixed date window,
next page, oldest accumulated date, and completed coverage. Reopening resumes an
unfinished page; later days top up the newer history. Requests pause in hidden
tabs or offline, and follow upstream rate/quota cooldowns. Encrypted descriptions
are accumulated only while unlocked and after successful decryption.

Backfill stops at 2,000 distinct recent timers. Existing local usage rankings and
newer representatives are preserved; older imports never increment usage counts.
Full descriptions pass through the same activity/item/context autocomplete parser
before recent-timer truncation (each recent section must be under 50 characters).
Autocomplete retains its 10-word candidate limit, case-insensitive deduplication,
2,000-item section dictionaries, and protected explicit selections. All suggestion
caches, exclusions and coverage flags are scoped to the connected account.

Apply `202612040001_tracking_remove_private_device_sync.sql` with the normal database
migrations when deploying this removal. It retires the encrypted relay, its
mailboxes and expiry job. Historical migration files remain unchanged. Earlier
account-sync cloud copies remain removable through the authenticated
`DELETE /api/tracking/recent-timers` endpoint.



## Native cross-device updates

Push delivery is enabled by `TRACKING_PUSH_ENABLED`, independently of ordered timer writes.

Visible native clients subscribe to revision notifications. The website uses
`/api/tracking/events`, an authenticated SSE response backed by one shared
Supabase Realtime subscription per owner and server process. Heartbeats every
20 seconds touch no database. Streams close within five minutes to require fresh
session authorization and have bounded queues for slow clients.

BB relays the same revision-only signals over its existing client connection.
Successful visible revision checks renew a 90-second upstream subscription lease;
settings changes, disposal and lease expiry release the old subscription. Hidden
views disconnect and catch up on return. Keyboard focus in another visible pane
does not pause tracking updates.

`/api/tracking/revision` authenticates the caller and makes one small database RPC
returning only the revision string, without loading the account profile or current
timer. Healthy clients run this recovery check once per minute. A notification
with a newer revision triggers `/api/tracking/changes` directly; bursts coalesce
for 100 milliseconds. Missed notifications recover on focus, visibility return,
reconnection or the periodic revision check. Upstream outages use revision checks
every 5 seconds, then 10 seconds after a minute and 30 seconds after five minutes;
failed reads back off to 60 seconds. Direct Toggl clients keep their existing path.

The owner revision clock is serialized transactionally. Initial list responses
include a revision captured before the list query, so writes during loading are
not skipped. Delta responses contain bounded changed-entry batches and removal
markers for deletions or moves out of range. Protected rows reconcile locally
when editing ends, without requiring another network read. Search membership
stays stable and is marked for explicit refresh. Native current timers use the
same feed instead of a separate periodic current-timer request. Notifications
contain no entry text or database credentials.

Apply the versioned tracking migrations and update both API and browser packages
before rollout. The BB tracking API updater copies the canonical tracking modules from the same
released commit as the frontend package, preserving host transport and authentication adapters. A deployment without the revision migration
continues normal list reads and does not advertise push capability. No production
migration, package install or plugin reload is performed by the tests.

Validation: `npm run test:tracking`, `npm run test:optimistic`, and
`npm run test:device-sync:db`. The database check creates and removes
a disposable database on the standard local PostgreSQL socket, requiring existing
`anon`, `authenticated` and `service_role` roles. It verifies the push revision and incremental read protocols.
It does not read deployment environment files or change other databases.
### Compact keyboard navigation

The phone layout works with touch and a hardware keyboard. Tab and Shift+Tab
traverse toolbar controls, entry cards, pickers, and the current timer dock.
Up/Down (or K/J), Home, and End move between entry cards; Enter opens the
focused entry. Command/Ctrl+Period returns focus to the first entry.
N opens a new timer draft and E opens a past-time draft. Neither starts a timer
until submitted. Option/Alt+S stops the running timer.
On a focused card, S copies and starts, D opens delete confirmation, X splits,
C combines into the older row, Option/Alt+C combines into the newer row, P
pins or unpins, and Space selects the entry. Option/Alt+1 through 5 open
description, project, tags, times, and duration respectively.
Command/Ctrl+Enter submits the open editor; Escape cancels it and restores
focus. Text inputs, native controls, dialogs, and hidden trackers retain their
own keyboard behavior. Desktop grid navigation remains available at wider widths.

Description editors keep per-session text history, including Clear and suggestion
replacements. Use the native editing menu or keyboard shortcuts.
Command/Ctrl+Z undoes text and
Command/Ctrl+Shift+Z (or Ctrl+Y) redoes it. Restoring text also restores the caret
or selection and stays local until Save. Opening another editor starts its own
history. Application Undo preferences do not disable a focused input's text undo.


### Ordered saves and recovery

The website and embedded hosts use the same canonical browser controls for compact
keyboard navigation, text undo/redo, trackpad entry actions, and pending timer
recovery. Overlapping saves and recovery actions wait for their predecessors;
acknowledgments advance queued edit baselines without replacing newer local work.
Native time alignment saves affected rows atomically, with field-scoped undo.
Native temporary HTTP failures honor Retry-After and use bounded retries with the
original idempotency key. Direct Toggl writes keep their existing replay policy.

Apply `202612060003_tracking_time_alignment.sql` after the revision migrations.
The database suite checks the deployed migration order and validates alignment,
writer ordering, conflict attribution, and the push revision protocol.

Browser modules are published through `@deeplog/frontend`. BB supplies its API,
credentials, theme, retained-view lifecycle, notification transport and diagnostic
sinks through host adapters; it does not maintain a separate application control
tree. Package both hosts from the same clean released source commit.

## Atomic pending timer publication

Pending timer contents and their blocking protection are published together through
`publish-pending` on `/api/tracking/protections`. The server derives the protection
metadata from the allowlisted draft and commits both through
`tracking_publish_pending`. A failed snapshot write rolls back the protection,
ledger revision and device sequence. A lost response leaves a complete,
recoverable draft. Drafts remain local before the request succeeds.

The database contract is in
`supabase/migrations/202612090001_tracking_atomic_pending.sql`. Apply that
compatibility stage first, deploy the API and browser update (including embedded
hosts' API adapters and shared frontend), then apply
`supabase/migrations/202612090002_tracking_require_pending_contents.sql` to disable
legacy metadata-only publication. New clients use an operation that older
servers reject before publishing anything. Metadata-only publications from old
clients require an update/reload; their local drafts are retained. List, resolve,
acknowledge and existing recovery-copy reads retain their previous contracts.
The migration does not expire protections or delete pre-existing legacy records.

Run `npm run test:device-sync` and `npm run test:device-sync:db -- --frontend`
for interrupted publication, rollback, replay, immutable versions and browser
race coverage. The database runner uses a disposable local database.


Pendant uses DeepLog sign-in and the private archive. The retired vendor API and
key settings are disabled. Entry shortcuts retain exact start/end bounds through
the email sign-in flow. Historical database and import paths remain compatible
with existing recordings. Interactive summaries read the authenticated archive;
the retired vendor summary cron returns HTTP 410. Task extraction continues using
the archive receipt worker.

## Offline timeline history

The tracker stores server snapshots in the browser's IndexedDB, including
additional timeline pages, project and tag options, and the current timer.
The first read migrates the previous localStorage snapshots for that session.
Reopening a saved date range restores the loaded pages before contacting the
server. The tracker refreshes that whole range of pages and applies confirmed
changes by entry ID. Edits and drafts retain their own recovery mechanisms.

History belongs to the current browser profile and origin. Clearing site data
or browser storage eviction can remove it. The tracker must already be open
or able to load the application code to display saved history offline.

## Temporary shared tracking

On the website, a signed-in DeepLog owner can invite one Toggl session from
Settings → Sharing. Choose an end time and send the single-use link privately.
The link expires after 15 minutes or at the chosen cutoff, whichever comes first.
The recipient verifies the displayed Toggl account and consents to temporary
server storage. This connection is independent of read-only history links.

Choose **Save for both** from the entry menu, or **Save & snap for both** in the
mobile editor. Snap adjusts the initiating timeline. The partner receives the
selected entry's description and times. Sharing, explicit resync and project changes
match a single active project by name in the recipient's workspace, ignoring case
and surrounding spaces. A missing or ambiguous match preserves the recipient's
project, or leaves a new entry unassigned. Sharing, explicit
resync and tag edits add matching tags by name, ignoring case and surrounding
spaces. Duplicate or missing names are skipped. No tags are created or removed.
Adjacent entries stay private. Encrypted descriptions are unsupported. Sharing a running
entry for the first time stops the partner's current timer at the shared start
time. A newer timer or one in another workspace blocks the switch. Sharing a
completed entry or editing a linked entry never switches another timer.

When either person switches from a shared timer to a private timer in DeepLog,
the other person gets a blank, unlinked timer at the shared stop time. Their
own new timer takes precedence if they already switched. Stopping without
starting another entry leaves both timers stopped. **Save for both** starts
the new shared entry directly. An unconfirmed switch needs review before
any further action.

Press **U** on one selected entry to share it or unlink it. The row menu
and mobile editor show **Share it** or **Unlink entry**. Unlink before
editing a description privately. Both accounts keep their copies and future edits are
independent. Reconnect with **U** during the same connection. Both copies keep
their current details and only fields edited afterward are mirrored. A stale
edit to the same field needs review. Other entries remain linked.

Splitting a linked entry also splits its partner copy. The new segments are
linked and retain each account's own details. When combining two entries,
the survivor determines what stays shared. A shared survivor changes time
on both timelines. A personal survivor stays private. Absorbing a shared
entry deletes its counterpart in either case. This applies to two-entry
combines only. If the partner update is unconfirmed, check both timelines
before continuing.

DeepLog mirrors confirmed edits while the connection is active. Changes made
directly in Toggl and offline reconciliation after expiry are outside
this flow. Deleting a linked entry requires confirmation and removes both copies.
Bulk editing linked entries is unavailable. While the tracker is visible, DeepLog checks
unconfirmed linked saves and shares against both descriptions and time ranges.
For edits it compares only the affected description or time fields. Matching
reminders clear automatically. **Review sharing** shows both copies when they
differ. Send just the listed differences or keep both copies unchanged.
Checks never replay timeline writes. **Settings → Sharing → Unconfirmed changes**
also lists changes that cannot be safely compared, including unlinked or
reconnected copies, project and tag edits, and timer switches.
Use **Reauthenticate** to renew an expired guest key for the same account
and workspace. The guest browser stores a random handle alongside a sealed
HttpOnly cookie. A failed partner write leaves the initiating save intact. Check both
timelines after an uncertain creation. DeepLog keeps an unconfirmed reservation
to prevent duplicate creates. Disconnecting ends synchronization and leaves
both accounts' entries in place, including any running timers.

Apply the versioned tracking migrations with Supabase Vault and pg_cron enabled.
The server checks the grant before dispatch. Disconnect deletes the Vault secret
and links transactionally. Expired grants are ineligible immediately and the
minute job `deeplog-expire-pairs` removes them, even without an open browser.
Verify the job is active and check its run history after deployment. This deletes
the temporary server copy, leaving the user's existing browser sign-in intact.
