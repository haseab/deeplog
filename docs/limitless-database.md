# Limitless database

The migrations port the exported Limitless model to Supabase Postgres and add
collection bookkeeping. They install query functions; the iPhone collector,
transcription worker and historical importer are separate work. Owner-only web
authentication is described in owner-auth.md.

## Apply and inspect

Run from this checkout with a Postgres client installed:

    node scripts/limitless-db.mjs status
    node scripts/limitless-db.mjs apply
    node scripts/limitless-db.mjs verify

The command loads ignored local environment configuration with the existing Next.js
environment loader. Remote DATABASE_URL values require sslmode=verify-full and
sslrootcert pointing to a trusted local CA file. Credentials are passed to psql
through its environment, never as command-line arguments.

The verify command runs generated functional fixtures inside a transaction and rolls
them back. It exercises the target database roles and query functions.

To select a different ignored dotenv profile, set LIMITLESS_ENV_FILE. A selected
profile is read independently; missing values never fall back to another profile.
This option requires Node.js 20.12 or newer.

    LIMITLESS_ENV_FILE=.env.supabase-next node scripts/limitless-db.mjs status

Each migration runs in a transaction under an advisory lock. Applied file hashes
are recorded in limitless_private.schema_migrations; an edited applied migration
is rejected. Add a later migration for changes after application.

## Records and source preservation

- lifelogs retain opaque text IDs, title, Markdown, timestamps, and starred state.
- transcript_segments retain node paths, parent relationships, document order,
  content types, speaker labels/identifiers, timestamps, and numeric offsets.
- chats and chat_messages preserve conversation metadata and ordered messages.
- meetings, reminders, pendants, and user_preferences cover the native export.
- limitless_private.source_payloads retain parsed source JSON, including fields
  outside the normalized model, with source/kind/ID/revision provenance.

Original export files remain the byte-exact archive. JSONB preserves parsed JSON
values rather than original whitespace, key order, or duplicate object keys.
Do not discard the source archive during import.

Use the original external IDs for historical lifelogs. The ID column is text,
because existing IDs are not necessarily UUIDs. Import requires the intended
Supabase Auth owner; never invent an owner to make the import proceed.

API timestamps and native-export timestamps have different representations.
Convert ISO timestamps or epoch milliseconds explicitly. Retain the original
payload. Unmatched native records can stay in source_payloads until reconciled.

A segment's ordinal is its global preorder position within a lifelog. Parent
paths must be strict prefixes of child paths. Store unknown node fields in
extra_json. The retrieval function reconstructs nested children and merges
unknown fields with current canonical values.

## Fast query paths

The intended paths are:

- Recording by ID: composite primary key (owner_id, id).
- Recent recordings and time windows: (owner_id, start_time DESC, id DESC).
- Transcript page: unique (owner_id, lifelog_id, ordinal).
- Transcript time range: (owner_id, start_time, lifelog_id, ordinal).
- Literal transcript search: a text GIN (content gin_trgm_ops), with an owner predicate.
- Title and whole-Markdown search: separate text GIN indexes.
- Message and meeting transcript searches: equivalent text GIN indexes.

Owner/timeline B-tree indexes and text GIN indexes remain separate, allowing the
planner to choose or combine them. Keeping the owner UUID out of the text GIN
avoids intersecting a large, single-owner posting list on every rare search.

Search returns matching snippets and location metadata. Lists return recording
metadata. Full source JSON, complete Markdown, and all content nodes are fetched
only when explicitly opening a record.

Public RPCs:

    select * from public.list_lifelogs(p_limit => 50);

    select * from public.search_transcript_segments(
      p_query => 'canvas forest',
      p_limit => 50
    );

    select * from public.search_lifelogs(
      p_query => 'Example document',
      p_limit => 50
    );

    select public.get_lifelog(
      p_id => 'example-recording',
      p_include_contents => false,
      p_include_markdown => false
    );

    select * from public.get_transcript_segments(
      p_lifelog_id => 'example-recording',
      p_after_ordinal => -1,
      p_limit => 200
    );

These functions use the caller's authenticated identity. A database administrator
can test with the appropriate trusted JWT claim context in a transaction.
An anonymous call is denied; a call without an authenticated owner returns no
records. Server workers can write using the service role. Public readers do not
accept an owner override.

Use the last returned recording's start_time and id as the next list cursor.
For transcript search use lifelog_start_time, lifelog_id, and ordinal. Page sizes
are bounded, and no OFFSET or automatic exact-count query is used. Cursor order
is deterministic for unchanged records. A consistent export should use a stable
snapshot when records can be edited concurrently.

### Literal matching

Matching is case-sensitive and preserves accents, punctuation, spaces, and
newlines. Percent, underscore, and the escape character are escaped before
LIKE; they are not user-controlled wildcard operators. Backslashes are literal.
There is no stemming, stop-word removal, or similarity threshold.

Postgres pg_trgm does not extract useful trigrams from every possible pattern.
A query without three consecutive alphanumeric characters requires either a
specific lifelog or a date range of at most 24 hours. This includes very short,
whitespace-only, and punctuation-only queries. A global one-character search
cannot promise the same indexed latency as a selective phrase.

The search date range follows lifelog start time, matching the recording-based
API model. Segment start_time remains available for exact utterance-time queries.

### Search and row security

Direct table reads have owner-based RLS. Ordinary RLS barriers can prevent the
planner from using non-leakproof LIKE predicates efficiently. The two private
search helpers are SECURITY DEFINER with an empty search_path and an explicit
owner_id = (SELECT auth.uid()) predicate. They accept no owner parameter.
All user inputs are bound parameters.

The exposed search functions are SECURITY INVOKER wrappers. Helper execution is
granted only to authenticated and service_role. Anonymous and PUBLIC execution
are revoked. The remaining readers use the table policies. Do not add an owner
override, interpolate query text into SQL, or mark built-in operators leakproof
as a performance workaround.

Dynamic search statements receive a fresh plan for the actual pattern and date
filters. This permits GIN for selective phrases and timeline indexes for common
terms without relying on a single generic prepared plan.

## Collection bookkeeping

audio_chunks deduplicate device/stream/page ranges and retain object keys,
checksums, sizes, and durable upload/transcription timestamps.
transcription_jobs provide retry, scheduling, lease, and completion state with
partial queue indexes. device_checkpoints describe contiguous durable,
transcribed, and acknowledged ranges.

The collector must verify every page and durable object before advancing a
checkpoint. A maximum observed page is not evidence of continuity. Database
bounds are an additional guard, not proof that audio bytes reached storage.
These migrations do not issue acknowledgement commands or delete stored audio.

## Validation

An installed Postgres server and client can run an isolated test database:

    node scripts/limitless-db.mjs check
    node scripts/limitless-db.mjs check --benchmark-rows=3000000

Set PSQL_BIN, PG_CTL_BIN, and INITDB_BIN when the tools are not on PATH.
The test server uses a private Unix socket with TCP disabled. Generated
identities and text are used for correctness and benchmark fixtures.
Functional fixtures roll back.

Validation covers literal punctuation, case, Unicode, whitespace, cursor ties,
nested content, unknown fields, numeric offsets, owner isolation, anonymous
denial, and checkpoint bounds. Benchmark load counts are checked, tables are
analyzed, and EXPLAIN ANALYZE captures actual index usage and server execution
times. Actual authenticated RPC calls are timed separately.

The ignored .limitless-db-check directory contains private logs and benchmark
plans. The task-owned database is stopped and removed after a successful run.
A failed run retains its runtime for diagnosis. No existing server is reused
or stopped by the check. Progress is reported to BB Processes while it runs.

Generated-data results measure a specific machine, server version, workload,
and cache state. Hosted end-to-end latency also includes database resources,
network round trips, authentication, and payload transfer. Benchmark the actual
imported corpus on its deployment before making a production latency claim.

References:

- https://www.postgresql.org/docs/17/pgtrgm.html
- https://www.postgresql.org/docs/17/ddl-rowsecurity.html
- https://supabase.com/docs/guides/database/postgres/row-level-security

## Account authentication

Supabase Auth manages the owner account and email magic links. No app password
is stored in an environment file. APP_OWNER_EMAIL and APP_OWNER_ID identify the
permitted account in ignored runtime configuration. The historical importer
must use that existing Auth user ID; it must never fabricate an owner.
See [owner authentication](owner-auth.md) for callback and session configuration.
