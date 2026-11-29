-- An audit write must not run DDL: CREATE TRIGGER makes PostgREST reload its
-- schema cache, and every request that joins related tables waits for that.
-- A table that lost its trigger or write restrictions must still heal, and the
-- company-scoped read policy older tables carry must stay.
-- Run from the repository root against an existing local database:
-- pnpm exec tsx scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f packages/database/supabase/tests/audit-log-no-ddl-on-write.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '30s';

DO $proof$
DECLARE
  company text := 'audit_ddl_probe';
  tbl text := 'auditLog_audit_ddl_probe';
  entry jsonb := '{"tableName":"job","entityType":"job","entityId":"j1","recordId":"j1","operation":"UPDATE","actorId":null,"diff":{},"metadata":null}';
  trigger_before oid; policy_before oid; trigger_after oid; policy_after oid;
  matching int;
BEGIN
  PERFORM create_audit_log_table(company);

  SELECT oid INTO trigger_before FROM pg_trigger
    WHERE tgrelid = format('public.%I', tbl)::regclass AND tgname = 'append_only';
  ASSERT trigger_before IS NOT NULL, 'a new audit table gets its trigger';
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_policy WHERE polrelid = format('public.%I', tbl)::regclass
  ), 'a new audit table has no policy: CREATE POLICY locks core tables';

  -- An older table carries the company-scoped read policy.
  EXECUTE format(
    'CREATE POLICY "SELECT" ON %I FOR SELECT USING (
       %L = ANY ((SELECT get_companies_with_employee_permission(''settings.auditLogs_view''))::text[]))',
    tbl, company);
  SELECT oid INTO policy_before FROM pg_policy
    WHERE polrelid = format('public.%I', tbl)::regclass AND polname = 'SELECT';

  PERFORM insert_audit_log_batch(company, ARRAY[entry]);
  PERFORM insert_audit_log_batch(company, ARRAY[entry]);

  SELECT oid INTO trigger_after FROM pg_trigger
    WHERE tgrelid = format('public.%I', tbl)::regclass AND tgname = 'append_only';
  SELECT oid INTO policy_after FROM pg_policy
    WHERE polrelid = format('public.%I', tbl)::regclass AND polname = 'SELECT';
  ASSERT trigger_after = trigger_before,
    'an audit write must not recreate the append-only trigger';
  ASSERT policy_after = policy_before,
    'an audit write must not touch an older table''s read policy';

  -- A batch is one INSERT: every entry lands, a JSON null is stored as NULL,
  -- and an entry's own createdAt wins over the clock.
  ASSERT insert_audit_log_batch(company, ARRAY[
    entry,
    entry || '{"diff":null,"createdAt":"2020-01-02T03:04:05Z"}'
  ]) = 2, 'a batch reports how many entries it wrote';
  EXECUTE format(
    'SELECT count(*) FROM %I WHERE "diff" IS NULL AND "metadata" IS NULL
       AND "createdAt" = ''2020-01-02T03:04:05Z''', tbl) INTO matching;
  ASSERT matching = 1, 'JSON null is stored as NULL and createdAt is the entry''s';
  EXECUTE format('SELECT count(*) FROM %I WHERE "diff" = ''{}''', tbl) INTO matching;
  ASSERT matching = 3, 'an entry without createdAt is still written';
  ASSERT insert_audit_log_batch(company, ARRAY[]::jsonb[]) = 0, 'an empty batch writes nothing';

  EXECUTE format('DROP TRIGGER "append_only" ON %I', tbl);
  EXECUTE format('CREATE POLICY "audit_log_access" ON %I FOR ALL USING (true)', tbl);
  EXECUTE format('GRANT INSERT ON %I TO authenticated', tbl);
  EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', tbl);

  PERFORM insert_audit_log_batch(company, ARRAY[entry]);

  ASSERT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', tbl)::regclass),
    'row level security is enabled again on the next write';

  ASSERT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = format('public.%I', tbl)::regclass AND tgname = 'append_only'
  ), 'a missing append-only trigger is restored on the next write';
  ASSERT (
    SELECT array_agg(polname::text) FROM pg_policy
    WHERE polrelid = format('public.%I', tbl)::regclass
  ) = ARRAY['SELECT'], 'a policy that is not the company-scoped read is dropped on the next write';
  ASSERT NOT has_table_privilege('authenticated', format('public.%I', tbl), 'INSERT'),
    'API write access is revoked again on the next write';
END;
$proof$;

ROLLBACK;
