CREATE OR REPLACE FUNCTION public.create_audit_log_table(p_company_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  tbl_name TEXT := 'auditLog_' || p_company_id;
  tbl REGCLASS;
BEGIN
  PERFORM assert_audit_log_access(p_company_id, 'settings.auditLogs_update');

  tbl := to_regclass(format('public.%I', tbl_name));

  -- The first audit write of a company creates its table, in a user's request.
  -- It must run no CREATE POLICY, DROP POLICY or DROP TRIGGER, not even with IF
  -- EXISTS: Supabase's hook (supautils) then locks auth.users, auth.sessions,
  -- storage.objects, realtime.messages and 19 more tables exclusively until the
  -- transaction ends. Beside other traffic that deadlocks, and kills a user's
  -- transaction or loses the audit entry.
  IF tbl IS NULL THEN
    -- CREATE TABLE IF NOT EXISTS is not safe between two sessions: the second
    -- fails on the catalog's unique index. It waits here, then reads pg_class:
    -- to_regclass would answer again from its cached "not found".
    PERFORM pg_advisory_xact_lock(hashtextextended(tbl_name, 0));
    SELECT c.oid INTO tbl FROM pg_class c
    WHERE c.relname = tbl_name AND c.relnamespace = 'public'::regnamespace;
  END IF;

  IF tbl IS NULL THEN
    EXECUTE format('
      CREATE TABLE public.%I (
        "id" TEXT PRIMARY KEY DEFAULT id(''aud''),
        "tableName" TEXT NOT NULL,
        "entityType" TEXT NOT NULL,
        "entityId" TEXT NOT NULL,
        "recordId" TEXT,
        "operation" TEXT NOT NULL CHECK ("operation" IN (''INSERT'', ''UPDATE'', ''DELETE'')),
        "actorId" TEXT,
        "diff" JSONB,
        "metadata" JSONB,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    ', tbl_name);

    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("entityType", "entityId")',
      'idx_' || tbl_name || '_entity', tbl_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("tableName")',
      'idx_' || tbl_name || '_table', tbl_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("recordId")',
      'idx_' || tbl_name || '_record', tbl_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("actorId")',
      'idx_' || tbl_name || '_actor', tbl_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("createdAt" DESC)',
      'idx_' || tbl_name || '_created', tbl_name);

    -- Row level security with no policy: the API roles read nothing directly.
    -- Every read goes through get_audit_log and its siblings, which check
    -- settings.auditLogs_view.
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl_name);
    PERFORM attach_audit_log_append_only(tbl_name);
    PERFORM secure_audit_log_table(p_company_id);
    RETURN;
  END IF;

  -- The table exists. Nothing below runs DDL unless the table needs repair.

  -- Tables created before the recordId column.
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid = tbl AND a.attname = 'recordId' AND NOT a.attisdropped
  ) THEN
    EXECUTE format('ALTER TABLE %I ADD COLUMN "recordId" TEXT', tbl_name);
    EXECUTE format('UPDATE %I SET "recordId" = "entityId" WHERE "recordId" IS NULL', tbl_name);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I ("recordId")',
      'idx_' || tbl_name || '_record', tbl_name);
  END IF;

  -- Without row level security the API roles keep SELECT.
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = tbl) THEN
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger t
    WHERE t.tgrelid = tbl
      AND t.tgname = 'append_only'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
      AND t.tgfoid = 'public.prevent_audit_log_mutation'::regproc
  ) THEN
    PERFORM attach_audit_log_append_only(tbl_name);
  END IF;

  -- Secured means: no policy but the company-scoped read that older tables
  -- carry, and the API roles cannot write.
  IF EXISTS (
       SELECT 1 FROM pg_policies p
       WHERE p.schemaname = 'public' AND p.tablename = tbl_name
         AND NOT (
           p.policyname = 'SELECT' AND p.cmd = 'SELECT'
           AND p.qual LIKE '%' || quote_literal(p_company_id) || '%'
           AND p.qual LIKE '%settings.auditLogs_view%'
         )
     )
     OR has_table_privilege('anon', tbl, 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('authenticated', tbl, 'INSERT, UPDATE, DELETE, TRUNCATE')
  THEN
    PERFORM secure_audit_log_table(p_company_id);
  END IF;
END;
$function$;
