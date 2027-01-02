#!/usr/bin/env python3
"""Run tracking regressions in a disposable DB on an existing local test server.

Requires existing anon/authenticated/service_role roles. Never changes shared
roles, existing databases, server settings, or system shared-memory resources.
"""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import subprocess
import uuid
import sys

root = Path(__file__).resolve().parents[1]
database = "deeplog_device_sync_test_" + uuid.uuid4().hex
# Explicitly use a local Unix socket. Do not inherit production PGHOST/service.
env = {k: v for k, v in os.environ.items() if not k.startswith("PG") and k != "DATABASE_URL"}
env.update(PGHOST="/tmp", PGCONNECT_TIMEOUT="5", PGOPTIONS="-c statement_timeout=60000 -c lock_timeout=5000")


def sql(text, db=database):
    result = subprocess.run(["psql", "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-d", db],
                            input=text, text=True, capture_output=True, env=env)
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return result.stdout.strip()


roles = sql("SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated') OR (rolname='service_role' AND rolbypassrls)", "postgres")
if roles != "3":
    raise SystemExit("The local test server needs existing anon/authenticated/service_role roles; no shared roles were changed.")
sql('CREATE DATABASE "' + database + '"', "postgres")
try:
    sql("""CREATE SCHEMA extensions;
    CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth,public TO authenticated,service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,service_role;""")
    # Only the storage/mutation prerequisites belong to this contract. Later
    # suggestion/retired-relay migrations have unrelated scheduler dependencies.
    migrations=[p for p in (root / "supabase/migrations").glob("*_tracking_*.sql")
                if p.name[:12] <= "202611300001" or p.name.endswith(("_tracking_protections.sql", "_tracking_reconcile_timer.sql", "_tracking_creation_receipt.sql", "_tracking_pending_versions.sql", "_tracking_timer_actions.sql"))]
    for migration in sorted(migrations):
        sql("BEGIN;\n" + migration.read_text() + "\nCOMMIT;")
        print(migration.name + ": applied", flush=True)
    for name in ["tracking.sql", "tracking-protections.sql", "tracking-reconcile-timer.sql", "tracking-creation-receipt.sql", "tracking-pending-versions.sql", "tracking-timer-actions.sql"]:
        sql((root / "supabase/tests" / name).read_text())
        print(name + ": passed", flush=True)
    sql((root / "supabase/migrations/202612050005_tracking_retire_toggl_mirror.sql").read_text())
    sql((root / "supabase/tests/tracking-retire-toggl-mirror.sql").read_text())
    print("tracking-retire-toggl-mirror.sql: passed", flush=True)
    original_mutation = sql("SELECT md5(pg_get_functiondef('public.tracking_mutate(uuid,text,text,bigint,bigint,jsonb,text)'::regprocedure))")
    for name in ["202612060001_tracking_changes.sql", "202612060002_tracking_revision.sql"]:
        sql("BEGIN;\n" + (root / "supabase/migrations" / name).read_text() + "\nCOMMIT;")
        print(name + ": applied", flush=True)
    if original_mutation != sql("SELECT md5(pg_get_functiondef('public.tracking_mutate(uuid,text,text,bigint,bigint,jsonb,text)'::regprocedure))"):
        raise RuntimeError("Push migrations changed the existing mutation contract")
    sql((root / "supabase/tests/tracking-push.sql").read_text())
    print("tracking-push.sql: passed; mutation contract preserved", flush=True)
    sql((root / "supabase/migrations/202612060003_tracking_time_alignment.sql").read_text())
    sql((root / "supabase/tests/tracking-time-alignment.sql").read_text())
    print("tracking-time-alignment.sql: passed after push migrations", flush=True)
    sql((root / "supabase/migrations/202612080001_tracking_entry_operations.sql").read_text())
    sql((root / "supabase/tests/tracking-entry-operations.sql").read_text())
    print("tracking-entry-operations.sql: passed", flush=True)
    sql((root / "supabase/tests/tracking-timer-actions.sql").read_text().replace("true,true);", "true,false);"))
    print("tracking-timer-actions.sql: passed after operation migration", flush=True)
    sql((root / "supabase/migrations/202612090001_tracking_atomic_pending.sql").read_text())
    sql((root / "supabase/tests/tracking-atomic-rollout.sql").read_text())
    print("tracking-atomic-rollout.sql: passed", flush=True)
    sql((root / "supabase/migrations/202612090002_tracking_require_pending_contents.sql").read_text())
    sql((root / "supabase/tests/tracking-atomic-pending.sql").read_text())
    print("tracking-atomic-pending.sql: passed", flush=True)
    sql("BEGIN;\n" + (root / "supabase/migrations/202612120001_tracking_reconciliation.sql").read_text() + "\nCOMMIT;")
    sql((root / "supabase/tests/tracking-reconciliation.sql").read_text())
    print("tracking-reconciliation.sql: passed", flush=True)
    sql("BEGIN;\n" + (root / "supabase/migrations/202612120002_tracking_intent.sql").read_text() + "\nCOMMIT;")
    sql((root / "supabase/tests/tracking-intent.sql").read_text())
    print("tracking-intent.sql: passed", flush=True)
    sql((root / "supabase/migrations/202612190001_tracking_shares.sql").read_text())
    sql((root / "supabase/tests/tracking-shares.sql").read_text())
    print("tracking-shares.sql: passed", flush=True)
    sql((root / "supabase/migrations/202612190002_tracking_viewers.sql").read_text())
    sql((root / "supabase/tests/tracking-viewers.sql").read_text())
    # Disposable database adapters exercise lifecycle and deletion, not encryption.
    sql("""CREATE SCHEMA vault;
      CREATE TABLE vault.secrets(id uuid default gen_random_uuid() primary key, decrypted_secret text);
      CREATE VIEW vault.decrypted_secrets AS SELECT * FROM vault.secrets;
      CREATE FUNCTION vault.create_secret(text) RETURNS uuid LANGUAGE sql AS
        $$ INSERT INTO vault.secrets(decrypted_secret) VALUES ($1) RETURNING id $$;
      CREATE SCHEMA cron;
      CREATE TABLE cron.job(command text);
      CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS
        $$ INSERT INTO cron.job VALUES($3) RETURNING 1::bigint $$;""")
    sql((root / "supabase/migrations/202612230001_tracking_together.sql").read_text())
    sql((root / "supabase/migrations/202612240001_tracking_shared_switch.sql").read_text())
    sql((root / "supabase/migrations/202612240002_tracking_together_projects.sql").read_text())
    sql((root / "supabase/migrations/202612240003_tracking_pair_transforms.sql").read_text())
    sql((root / "supabase/migrations/202612240004_tracking_pair_link.sql").read_text())
    sql((root / "supabase/migrations/202612240005_tracking_pair_safety.sql").read_text())
    sql((root / "supabase/migrations/202612240006_tracking_pair_continuity.sql").read_text())
    sql((root / "supabase/migrations/202701020001_tracking_pair_compare.sql").read_text())
    sql((root / "supabase/tests/tracking-together.sql").read_text())
    print("tracking-together.sql: passed", flush=True)
    # Race independent transactions for the last slot.
    viewer_owner = uuid.uuid4()
    sql(f"""INSERT INTO auth.users(id) VALUES ('{viewer_owner}');
        INSERT INTO public.tracking_accounts(owner_id,toggl_user_id,timezone,profile,storage_enabled)
        VALUES ('{viewer_owner}',741,'UTC','{{}}',true);
        INSERT INTO public.tracking_shares(owner_id,label,expires_at,invite_hash,viewer_hashes)
        VALUES ('{viewer_owner}','Race',now()+interval '1 hour','race',ARRAY['one','two']);""")
    def activate(index):
        return sql(f"SELECT public.activate_tracking_viewer('{viewer_owner}','race','browser{index}',NULL) IS NOT NULL")
    with ThreadPoolExecutor(max_workers=4) as pool:
        if list(pool.map(activate, range(4))).count('t') != 1:
            raise RuntimeError("Expected exactly one final browser activation")
    print("tracking-viewers.sql and concurrent activation: passed", flush=True)
    sql((root / "supabase/migrations/202612260001_tracking_write_steps.sql").read_text())
    def claim(_):
        return sql("SELECT public.tracking_provider_step(11,22,'10000000-0000-4000-8000-000000000001','split','claimed',41)->>'phase'")
    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(claim, range(8)))
    if results.count("claimed") != 1:
        raise RuntimeError("Duplicate provider write admitted")
    sql((root / "supabase/tests/tracking-write-steps.sql").read_text())
    print("tracking-write-steps.sql: passed", flush=True)
    if "--frontend" in sys.argv:
        frontend_env = {**env, "DEEPLOG_TEST_DATABASE": database}
        subprocess.run([str(root / "node_modules/.bin/vitest"), "run", "--config", "vitest.device-sync.config.mts",
                        "src/lib/device-sync/ledger-integration.test.ts"],
                       cwd=root, env=frontend_env, check=True)
finally:
    # Only the random database created by this invocation is removed.
    sql('DROP DATABASE "' + database + '"', "postgres")
    print("Task-owned test database removed", flush=True)
