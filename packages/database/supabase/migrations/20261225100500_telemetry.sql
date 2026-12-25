-- Telemetry: the Carbon usage report. Each instance builds one report per
-- company per UTC day from its own database. Callers use three functions:
--   telemetry.report(company, from, to)  the report, at the company's level
--   telemetry.companies()                the companies to report, with level
--   telemetry.catalogue(company)         every table and field a report reads
-- The packet is the format `carbon-usage-report`, version 1. Everything else
-- in this schema is private and can be replaced without changing callers.
--
-- Dormant until switched on. The instance level starts `off`, no job is
-- scheduled, and telemetry_reader cannot log in until an engineer runs
-- telemetry.open_reader() and gives it a password, only on an instance Carbon
-- pulls from (app.carbon.ms, app.eu.carbon.ms).
--
-- Levels, set for the instance and for each company; the lower one applies:
--   off        no report; the instance's default
--   anonymous  people are person hashes (mode `anonymized`); a company's default
--   on         person hashes plus names and emails (mode `named`)
-- A sandbox company ("company"."isSandbox") is always off: its records are a
-- copy or a trial, not work.
-- Whoever runs the instance sets its level with telemetry.set_level, and
-- switches a table or one of its fields off with telemetry.set_collected. A
-- company's admin includes people's names, or leaves them out, in Settings >
-- Security. A day reporting was switched off for any part of is never sent, also
-- once it is back on, and records created on it are left out of the counts. The
-- `off` an instance ships with does not count: its first reports can cover days
-- before the switch-on.
--
-- Read from each collected table: id, createdAt, createdBy, the enum column
-- `type`, updatedAt and updatedBy. User ids leave only as person hashes, and
-- an id that says or opens something (a part number, a public link) only as a
-- record hash. Never sent: record content, free text, prices, part numbers,
-- customer or supplier names, or the names of their people who use a portal.
-- A table added later is read from
-- the release that adds it; the catalogue snapshot test
-- (tests/integration/sql/telemetry.test.sql) makes that PR list it.
--
-- The schema has no USAGE for PUBLIC, so anon, authenticated and service_role
-- cannot reach any function in it, and PostgREST does not expose it. Function
-- EXECUTE is not revoked: on this Postgres image, calling a revoked function as
-- anon or authenticated crashes the backend (20260924192316), while a missing
-- schema USAGE is an ordinary error (the `util` schema, 20260721184852).
--
-- search_path is pg_catalog, pg_temp, not '': when it does not name pg_temp,
-- Postgres looks there first for types, so a caller with its own pg_temp.text
-- would run code as the owner of report().

CREATE SCHEMA IF NOT EXISTS telemetry;
REVOKE ALL ON SCHEMA telemetry FROM PUBLIC;

-- The foreign keys below lock "company" and "user". Give up rather than hold
-- up everyone queued behind a long transaction; every statement can run again.
SET lock_timeout = '5s';

-- 1. The instance: level, environment and the bulk threshold, one row.
CREATE TABLE IF NOT EXISTS telemetry.instance (
  "id" BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK ("id"),
  "level" TEXT NOT NULL DEFAULT 'off'
    CHECK ("level" IN ('off', 'anonymous', 'on')),
  -- Unknown until set. Stamped on every report. A controlled environment gets
  -- no job and no pull login; its customer runs the export by hand.
  "environment" TEXT
    CHECK ("environment" IN ('cloud', 'byoc', 'self-hosted', 'controlled')),
  -- Rows of one table on one day above which that day is sent as counts per
  -- hour, person and type instead of rows. Lower it for a smaller packet.
  "bulkRows" INTEGER NOT NULL DEFAULT 5000 CHECK ("bulkRows" > 0),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedBy" TEXT
);

INSERT INTO telemetry.instance DEFAULT VALUES ON CONFLICT DO NOTHING;
ALTER TABLE telemetry.instance ENABLE ROW LEVEL SECURITY;

-- When reporting was switched off, for the instance ("companyId" NULL) or for
-- one company, and back on ("onAt", NULL while off). Written by set_level and by
-- the trigger in the next migration. The `off` an instance ships with is no
-- period: nobody switched it off.
CREATE TABLE IF NOT EXISTS telemetry.off_period (
  "id" BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "companyId" TEXT REFERENCES public.company ("id") ON DELETE CASCADE,
  "offAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "onAt" TIMESTAMPTZ,
  CHECK ("onAt" >= "offAt")
);

CREATE INDEX IF NOT EXISTS "off_period_companyId_idx"
  ON telemetry.off_period ("companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "off_period_open_key"
  ON telemetry.off_period ("companyId") NULLS NOT DISTINCT
  WHERE "onAt" IS NULL;
ALTER TABLE telemetry.off_period ENABLE ROW LEVEL SECURITY;

-- Every time reporting was off for one company, its own and the instance's.
CREATE OR REPLACE FUNCTION telemetry.off_periods(p_company TEXT)
RETURNS TSTZMULTIRANGE
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(range_agg(tstzrange("offAt", coalesce("onAt", 'infinity'))), '{}')
  FROM telemetry.off_period
  WHERE "companyId" IS NULL OR "companyId" = p_company
$$;

-- Opens or closes the period of one company or, with no company, the instance.
-- now() is when a transaction began, so one that switches on can carry an
-- earlier time than the one that switched off and committed first.
CREATE OR REPLACE FUNCTION telemetry.mark_off(p_company TEXT, p_off BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_off THEN
    INSERT INTO telemetry.off_period ("companyId") VALUES (p_company)
    ON CONFLICT DO NOTHING;
  ELSE
    UPDATE telemetry.off_period SET "onAt" = greatest(now(), "offAt")
    WHERE "companyId" IS NOT DISTINCT FROM p_company AND "onAt" IS NULL;
  END IF;
END;
$$;

-- Owner only: an UPDATE on telemetry.instance under the caller's own rights.
CREATE OR REPLACE FUNCTION telemetry.set_level(p_level TEXT, p_environment TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_was TEXT;
BEGIN
  SELECT "level" INTO v_was FROM telemetry.instance WHERE "id" FOR UPDATE;
  UPDATE telemetry.instance
  SET "level" = p_level,
      "environment" = coalesce(p_environment, "environment"),
      "updatedAt" = now(),
      "updatedBy" = current_user
  WHERE "id";
  IF (p_level = 'off') <> (v_was = 'off') THEN
    PERFORM telemetry.mark_off(NULL, p_level = 'off');
  END IF;
END;
$$;

-- 2. What is switched off: a whole table, or one of the fields a report reads
-- from it, for one company or every company. Only exclusions are stored, so a
-- table added later is read until someone switches it off. userToCompany can
-- only be switched off whole: its members are then no longer listed as people,
-- though the people the rows name still are.
CREATE TABLE IF NOT EXISTS telemetry.exclusion (
  "table" TEXT NOT NULL,
  -- NULL: the whole table.
  "column" TEXT
    CHECK ("column" IN ('id', 'createdBy', 'type', 'updatedAt', 'updatedBy')),
  -- NULL: every company. An exclusion for every company wins over a
  -- company's own.
  "companyId" TEXT REFERENCES public.company ("id") ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "createdBy" TEXT NOT NULL DEFAULT current_user,
  CONSTRAINT "exclusion_key" UNIQUE NULLS NOT DISTINCT ("table", "column", "companyId")
);

CREATE INDEX IF NOT EXISTS "exclusion_companyId_idx"
  ON telemetry.exclusion ("companyId")
  WHERE "companyId" IS NOT NULL;
ALTER TABLE telemetry.exclusion ENABLE ROW LEVEL SECURITY;

-- 3. The company's level. Its admin switches it between 'anonymous' and 'on' in
-- Settings > Security, through the app's server: the trigger in the next
-- migration refuses a write through the API and stamps who and when. The day
-- it became 'on' is a named report's named_since. On "company", like its
-- sandbox flag, because a backup never exports, wipes or loads that row: in
-- "companySettings", restoring an older backup would include people's names
-- again, or switch a company's reports back on.
ALTER TABLE "company"
  ADD COLUMN IF NOT EXISTS "usageReportLevel" TEXT NOT NULL DEFAULT 'anonymous'
    CHECK ("usageReportLevel" IN ('off', 'anonymous', 'on')),
  ADD COLUMN IF NOT EXISTS "usageReportLevelAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "usageReportLevelBy" TEXT
    REFERENCES "user"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "company_usageReportLevelBy_idx"
  ON "company" ("usageReportLevelBy")
  WHERE "usageReportLevelBy" IS NOT NULL;

-- 4. The key for person and record hashes: made here, once per database, kept
-- in Vault and never sent, so Carbon cannot turn a hash back into a user id or
-- a part number. Made by
-- the migration rather than on first use so that report() stays a read and
-- runs on a read replica.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'telemetry:hash-key') THEN
    PERFORM vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'telemetry:hash-key',
      'Keys the person and record hashes in Carbon usage reports. Never leaves this database.'
    );
  END IF;
END;
$$;

-- 5. Private helpers.

-- The key, read where it is used as (SELECT telemetry.hash_key()) and never
-- passed as a parameter: auto_explain writes a statement's parameters to the
-- log. STABLE, so a statement reads it once.
CREATE OR REPLACE FUNCTION telemetry.hash_key()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_key TEXT;
BEGIN
  SELECT decrypted_secret INTO v_key
  FROM vault.decrypted_secrets WHERE name = 'telemetry:hash-key';
  IF coalesce(length(v_key), 0) < 32 THEN
    RAISE EXCEPTION 'telemetry: the hash key is missing or unreadable';
  END IF;
  RETURN v_key;
END;
$$;

-- A person hash: the first 16 hex characters of HMAC-SHA256(company and user
-- id, key). An unkeyed hash would not hold: anyone with a list of user ids could
-- hash them and match. The company is in it because a person can be in two: a
-- company that includes names would otherwise name them in the other's reports.
-- Carbon's system user stays 'system'.
-- The two hash functions have no SET search_path, so the planner inlines them:
-- a call that is not inlined is a statement of its own, with the key and the
-- raw id as its parameters. Every name in them is qualified or built in.
CREATE OR REPLACE FUNCTION telemetry.person_hash(p_user TEXT, p_company TEXT, p_key TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_user = 'system' THEN 'system'
    ELSE left(encode(extensions.hmac('person:' || p_company || ':' || p_user, p_key, 'sha256'), 'hex'), 16)
  END
$$;

-- A record hash, for an id that is no plain key: keyed like a person hash, over a
-- value of its own so the two never coincide.
CREATE OR REPLACE FUNCTION telemetry.record_hash(p_id TEXT, p_company TEXT, p_key TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT left(encode(extensions.hmac('record:' || p_company || ':' || p_id, p_key, 'sha256'), 'hex'), 16)
$$;

-- The tables a report can read, found when called: every public table with
-- companyId and createdAt, partitions through their parent, except
-- tableChange (the change log of list tables, which describes other rows).
-- private_id: the id is no plain key, so it is sent as a record hash. In an
-- item type's table it is the part number (item."readableId"); in externalLink
-- it is all a person needs to open a shared quote, portal or supplier page. The
-- schema does not say so (part, material and service have an id default the app
-- never uses), hence the list; telemetry.test.sql fails when an item type's
-- table, or a table whose id has no default or is a user's, is missing from it.
CREATE OR REPLACE FUNCTION telemetry.discovered_tables()
RETURNS TABLE (tbl TEXT, has_id BOOLEAN, has_by BOOLEAN, has_upd BOOLEAN,
  has_updby BOOLEAN, has_type BOOLEAN, private_id BOOLEAN)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT cl.relname::text,
    bool_or(a.attname = 'id'),
    bool_or(a.attname = 'createdBy'),
    bool_or(a.attname = 'updatedAt'),
    bool_or(a.attname = 'updatedBy'),
    bool_or(a.attname = 'type' AND ty.typtype = 'e'),
    cl.relname IN ('part', 'material', 'tool', 'consumable', 'fixture', 'service', 'externalLink')
  FROM pg_catalog.pg_class cl
  JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace
  JOIN pg_catalog.pg_attribute a
    ON a.attrelid = cl.oid AND a.attnum > 0 AND NOT a.attisdropped
  JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid
  WHERE n.nspname = 'public'
    AND cl.relkind IN ('r', 'p')
    AND NOT cl.relispartition
    AND cl.relname <> 'tableChange'
  GROUP BY cl.relname
  HAVING bool_or(a.attname = 'companyId') AND bool_or(a.attname = 'createdAt')
  ORDER BY cl.relname
$$;

-- The discovered tables less what is switched off for one company, or for
-- every company when p_company is NULL. A switched-off field reads as absent.
CREATE OR REPLACE FUNCTION telemetry.collected_tables(p_company TEXT DEFAULT NULL)
RETURNS TABLE (tbl TEXT, has_id BOOLEAN, has_by BOOLEAN, has_upd BOOLEAN,
  has_updby BOOLEAN, has_type BOOLEAN, private_id BOOLEAN)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT d.tbl,
    d.has_id AND NOT ('id' = ANY(x.cols)),
    d.has_by AND NOT ('createdBy' = ANY(x.cols)),
    d.has_upd AND NOT ('updatedAt' = ANY(x.cols)),
    d.has_updby AND NOT ('updatedBy' = ANY(x.cols)),
    d.has_type AND NOT ('type' = ANY(x.cols)),
    d.private_id
  FROM telemetry.discovered_tables() d
  CROSS JOIN LATERAL (
    SELECT coalesce(array_agg(e."column") FILTER (WHERE e."column" IS NOT NULL), '{}') AS cols,
      coalesce(bool_or(e."column" IS NULL), false) AS whole
    FROM telemetry.exclusion e
    WHERE e."table" = d.tbl
      AND (e."companyId" IS NULL OR e."companyId" = p_company)
  ) x
  WHERE NOT x.whole
  ORDER BY d.tbl
$$;

-- The exclusions that apply to one company, as the report lists them.
CREATE OR REPLACE FUNCTION telemetry.excluded(p_company TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'table', e."table", 'column', e."column"))
      ORDER BY e."table", e."column" NULLS FIRST), '[]')
  FROM (
    SELECT DISTINCT "table", "column"
    FROM telemetry.exclusion
    WHERE "companyId" IS NULL OR "companyId" = p_company
  ) e
$$;

-- Whether a company's employees are listed as people.
CREATE OR REPLACE FUNCTION telemetry.members_collected(p_company TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM telemetry.exclusion e
    WHERE e."table" = 'userToCompany'
      AND (e."companyId" IS NULL OR e."companyId" = p_company))
$$;

-- Owner only, like set_level: switches a table, or one of the fields a report
-- reads from it, off or back on, for one company or, with no company, for
-- every company. Switching back on removes only the matching exclusion.
CREATE OR REPLACE FUNCTION telemetry.set_collected(
  p_enabled BOOLEAN,
  p_table TEXT,
  p_column TEXT DEFAULT NULL,
  p_company TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION 'telemetry: enabled must be true or false';
  END IF;
  IF p_table = 'userToCompany' THEN
    IF p_column IS NOT NULL THEN
      RAISE EXCEPTION 'telemetry: userToCompany is switched off whole';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM telemetry.discovered_tables() d WHERE d.tbl = p_table) THEN
    RAISE EXCEPTION 'telemetry: % is not a table a report reads', p_table;
  END IF;

  IF p_enabled THEN
    DELETE FROM telemetry.exclusion
    WHERE "table" = p_table
      AND "column" IS NOT DISTINCT FROM p_column
      AND "companyId" IS NOT DISTINCT FROM p_company;
  ELSE
    INSERT INTO telemetry.exclusion ("table", "column", "companyId")
    VALUES (p_table, p_column, p_company)
    ON CONFLICT ON CONSTRAINT "exclusion_key" DO NOTHING;
  END IF;
END;
$$;

-- The effective level of one company: the lower of the instance's and the
-- company's, and off for a sandbox.
CREATE OR REPLACE FUNCTION telemetry.level(p_company TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN i."level" = 'off' OR c."usageReportLevel" = 'off' OR c."isSandbox" THEN 'off'
    WHEN i."level" = 'on' AND c."usageReportLevel" = 'on' THEN 'on'
    ELSE 'anonymous'
  END
  FROM telemetry.instance i
  LEFT JOIN public.company c ON c.id = p_company
  WHERE i."id"
$$;

-- The report body. Per collected table:
--   created  rows created in the period: id, createdAt, createdBy, type
--   changed  rows whose updatedAt is in the period, more than 1 s after
--            createdAt: id, updatedAt, updatedBy
--   bulk     a day with more than p_bulk rows of a table, or any day of a
--            table without id, as counts per hour, person and type
--   census   rows that exist, per UTC creation day and type, to the period's
--            end, without those created on a day reporting was off
-- STABLE: every query below reads the snapshot of the statement that called
-- report(), so one report is one consistent view of the database.
CREATE OR REPLACE FUNCTION telemetry.build_report(
  p_company TEXT,
  p_from DATE,
  p_to DATE,
  p_mode TEXT,
  p_named_since DATE,
  p_bulk INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_lo TIMESTAMPTZ := p_from::timestamp AT TIME ZONE 'UTC';
  v_hi TIMESTAMPTZ := (p_to + 1)::timestamp AT TIME ZONE 'UTC';
  v_named BOOLEAN := p_mode = 'named';
  v_off TSTZMULTIRANGE := telemetry.off_periods(p_company);
  r RECORD;
  v_tables TEXT[] := '{}';
  v_parts JSONB[] := '{}';
  v_part JSONB;
  v_created JSONB;
  v_changed JSONB;
  v_bulk JSONB;
  v_census JSONB;
  v_people JSONB;
  v_schema TEXT;
BEGIN
  IF p_mode NOT IN ('anonymized', 'named') THEN
    RAISE EXCEPTION 'telemetry: mode must be anonymized or named';
  END IF;
  IF v_named AND p_named_since IS NULL THEN
    RAISE EXCEPTION 'telemetry: a named report needs the day the company opted in';
  END IF;

  FOR r IN SELECT * FROM telemetry.collected_tables(p_company) LOOP
    v_tables := v_tables || r.tbl;

    -- c and u hold user ids; only hashes leave, through telemetry.person_hash.
    -- A private id is hashed as it is read.
    -- people lists the raw ids for the staff flag and the names, and is never
    -- part of the report itself.
    EXECUTE format($q$
      WITH c AS (
        SELECT %1$s AS id, "createdAt"::timestamptz AS at, %2$s AS by, %3$s AS type,
          ("createdAt" AT TIME ZONE 'UTC')::date AS day
        FROM public.%4$I
        WHERE "companyId" = $1 AND "createdAt" >= $2 AND "createdAt" < $3
      ), u AS (
        SELECT %1$s AS id, %5$s AS at, %6$s AS by, (%5$s AT TIME ZONE 'UTC')::date AS day
        FROM public.%4$I
        WHERE %7$s
      ), busy_c AS (
        SELECT day FROM c GROUP BY day HAVING %8$s OR count(*) > $4
      ), busy_u AS (
        SELECT day FROM u GROUP BY day HAVING %8$s OR count(*) > $4
      )
      SELECT jsonb_build_object(
        'created', coalesce((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'table', %9$L, 'id', id, 'at', at, 'by', telemetry.person_hash(by, $1, (SELECT telemetry.hash_key())),
            'type', type)) ORDER BY at, id)
          FROM c WHERE day NOT IN (SELECT day FROM busy_c)), '[]'),
        'changed', coalesce((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'table', %9$L, 'id', id, 'at', at, 'by', telemetry.person_hash(by, $1, (SELECT telemetry.hash_key()))))
            ORDER BY at, id)
          FROM u WHERE day NOT IN (SELECT day FROM busy_u)), '[]'),
        'bulk', coalesce((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'table', %9$L, 'op', b.op, 'day', b.day, 'hour', b.hour,
            'by', telemetry.person_hash(b.by, $1, (SELECT telemetry.hash_key())), 'type', b.type, 'n', b.n))
            ORDER BY b.op, b.day, b.hour, telemetry.person_hash(b.by, $1, (SELECT telemetry.hash_key())), b.type)
          FROM (
            SELECT 'created' AS op, day, extract(hour FROM at)::int AS hour, by, type,
              count(*) AS n
            FROM c WHERE day IN (SELECT day FROM busy_c) GROUP BY 2, 3, 4, 5
            UNION ALL
            SELECT 'changed', day, extract(hour FROM at)::int, by, NULL, count(*)
            FROM u WHERE day IN (SELECT day FROM busy_u) GROUP BY 2, 3, 4, 5
          ) b), '[]'),
        'census', coalesce((
          SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'table', %9$L, 'type', s.type, 'day', s.day, 'n', s.n)) ORDER BY s.day, s.type)
          FROM (
            SELECT ("createdAt" AT TIME ZONE 'UTC')::date AS day, %3$s AS type, count(*) AS n
            FROM public.%4$I
            WHERE "companyId" = $1 AND "createdAt" < $3
            GROUP BY 1, 2
          ) s
          WHERE NOT $5 && tstzrange(
            s.day::timestamp AT TIME ZONE 'UTC', (s.day + 1)::timestamp AT TIME ZONE 'UTC')), '[]'),
        'people', coalesce((
          SELECT jsonb_agg(DISTINCT x.by) FROM (
            SELECT by FROM c UNION SELECT by FROM u
          ) x WHERE x.by IS NOT NULL), '[]')
      )
    $q$,
      CASE WHEN r.has_id AND r.private_id THEN 'telemetry.record_hash(id::text, $1, (SELECT telemetry.hash_key()))'
        WHEN r.has_id THEN 'id::text' ELSE 'NULL::text' END,
      CASE WHEN r.has_by THEN '"createdBy"::text' ELSE 'NULL::text' END,
      CASE WHEN r.has_type THEN '"type"::text' ELSE 'NULL::text' END,
      r.tbl,
      CASE WHEN r.has_upd THEN '"updatedAt"::timestamptz' ELSE 'NULL::timestamptz' END,
      CASE WHEN r.has_updby THEN '"updatedBy"::text' ELSE 'NULL::text' END,
      CASE WHEN r.has_upd AND r.has_id
        THEN '"companyId" = $1 AND "updatedAt" >= $2 AND "updatedAt" < $3
              AND "updatedAt" > "createdAt" + interval ''1 second'''
        ELSE 'false' END,
      CASE WHEN r.has_id THEN 'false' ELSE 'true' END,
      r.tbl)
    INTO v_part
    USING p_company, v_lo, v_hi, p_bulk, v_off;
    v_parts := v_parts || v_part;
  END LOOP;

  SELECT coalesce(jsonb_agg(e), '[]') INTO v_created
  FROM unnest(v_parts) p, jsonb_array_elements(p -> 'created') e;
  SELECT coalesce(jsonb_agg(e), '[]') INTO v_changed
  FROM unnest(v_parts) p, jsonb_array_elements(p -> 'changed') e;
  SELECT coalesce(jsonb_agg(e), '[]') INTO v_bulk
  FROM unnest(v_parts) p, jsonb_array_elements(p -> 'bulk') e;
  SELECT coalesce(jsonb_agg(e), '[]') INTO v_census
  FROM unnest(v_parts) p, jsonb_array_elements(p -> 'census') e;

  -- People: the company's employees, unless switched off, and everyone the rows
  -- name. Names are for its own employees, past ones too (their "employee" row
  -- stays): a customer's or supplier's person in a portal is only ever a hash.
  -- The staff flag (a carbon.ms address) is worked out before the id is hashed.
  SELECT coalesce(jsonb_agg(x.person ORDER BY x.person ->> 'hash'), '[]')
  INTO v_people
  FROM (
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'hash', telemetry.person_hash(ids.id, p_company, (SELECT telemetry.hash_key())),
      'staff', coalesce(u.email ILIKE '%@carbon.ms', false),
      'name', CASE WHEN v_named AND em.id IS NOT NULL THEN u."fullName" END,
      'email', CASE WHEN v_named AND em.id IS NOT NULL THEN u.email END)) AS person
    FROM (
      SELECT x."userId"::text AS id
      FROM public."userToCompany" x
      WHERE x."companyId" = p_company AND x.role = 'employee'
        AND telemetry.members_collected(p_company)
      UNION
      SELECT e #>> '{}' FROM unnest(v_parts) p, jsonb_array_elements(p -> 'people') e
    ) ids
    LEFT JOIN public."user" u ON u.id::text = ids.id
    LEFT JOIN public.employee em ON em.id = ids.id AND em."companyId" = p_company
    WHERE ids.id <> 'system'
  ) x;

  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT max(version) FROM supabase_migrations.schema_migrations' INTO v_schema;
  END IF;

  RETURN jsonb_build_object(
    'format', 'carbon-usage-report',
    'version', 1,
    'mode', p_mode,
    'named_since', CASE WHEN v_named THEN p_named_since END,
    'schema_version', v_schema,
    -- Which key made the hashes, without giving it away: the same for every
    -- company of the instance.
    'hash_set', telemetry.record_hash('carbon-usage-report', '', (SELECT telemetry.hash_key())),
    'generated_at', now(),
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'company', jsonb_strip_nulls(jsonb_build_object(
      'id', p_company,
      'timezone', (SELECT to_jsonb(c) ->> 'timezone' FROM public.company c WHERE c.id = p_company)))
      || jsonb_build_object('name', (SELECT c.name FROM public.company c WHERE c.id = p_company)),
    'tables', to_jsonb(v_tables),
    'excluded', telemetry.excluded(p_company),
    'people', v_people,
    'created', v_created,
    'changed', v_changed,
    'bulk', v_bulk,
    'census', v_census,
    'counts', jsonb_build_object(
      'tables', cardinality(v_tables),
      'people', jsonb_array_length(v_people),
      'created', jsonb_array_length(v_created),
      'changed', jsonb_array_length(v_changed),
      'bulk', jsonb_array_length(v_bulk),
      'census', jsonb_array_length(v_census))
  );
END;
$$;

-- 6. The interface.

-- One company's report for whole UTC days, at its effective level. NULL when
-- the level is off, or was switched off for any part of the period: ask for a
-- period that holds such a day one day at a time. Security definer: it reads
-- every collected table and the key, which no caller can.
CREATE OR REPLACE FUNCTION telemetry.report(p_company TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET timezone = 'UTC'
AS $$
DECLARE
  v_level TEXT;
  v_named_since DATE;
  v_bulk INTEGER;
  v_environment TEXT;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from >= 400 THEN
    RAISE EXCEPTION 'telemetry: a period is 1 to 400 whole UTC days';
  END IF;
  -- Something gave every role `public` back since open_reader().
  IF session_user = 'telemetry_reader'
     AND has_schema_privilege(session_user, 'public', 'USAGE') THEN
    RAISE EXCEPTION 'telemetry: telemetry_reader can use the public schema; run telemetry.open_reader() again';
  END IF;
  -- A day is reported from 01:00 UTC the next day, so transactions that
  -- commit just after midnight are in it.
  IF (p_to + 1)::timestamp AT TIME ZONE 'UTC' + interval '1 hour' > now() THEN
    RAISE EXCEPTION 'telemetry: % can be reported from 01:00 UTC the next day', p_to;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company WHERE id = p_company) THEN
    RAISE EXCEPTION 'telemetry: no company %', p_company;
  END IF;

  v_level := telemetry.level(p_company);
  IF v_level = 'off' OR telemetry.off_periods(p_company) && tstzrange(
    p_from::timestamp AT TIME ZONE 'UTC', (p_to + 1)::timestamp AT TIME ZONE 'UTC'
  ) THEN
    RETURN NULL;
  END IF;

  SELECT "bulkRows", "environment" INTO v_bulk, v_environment
  FROM telemetry.instance WHERE "id";

  IF v_level = 'on' THEN
    SELECT ("usageReportLevelAt" AT TIME ZONE 'UTC')::date INTO v_named_since
    FROM public.company WHERE id = p_company;
    -- No stamp, no names.
    IF v_named_since IS NULL THEN
      v_level := 'anonymous';
    END IF;
  END IF;

  RETURN telemetry.build_report(
      p_company, p_from, p_to,
      CASE v_level WHEN 'on' THEN 'named' ELSE 'anonymized' END,
      v_named_since, v_bulk)
    || jsonb_strip_nulls(jsonb_build_object('level', v_level, 'environment', v_environment));
END;
$$;

-- The companies to report and their effective level.
CREATE OR REPLACE FUNCTION telemetry.companies()
RETURNS TABLE ("companyId" TEXT, "level" TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id, telemetry.level(c.id)
  FROM public.company c
  WHERE telemetry.level(c.id) <> 'off'
  ORDER BY c.id
$$;

-- What a report reads, table by table: the baseline list, readable on any
-- instance by anyone allowed to call it. For one company, less what is
-- switched off for it; with no company, less what is off for every company.
CREATE OR REPLACE FUNCTION telemetry.catalogue(p_company TEXT DEFAULT NULL)
RETURNS TABLE ("table" TEXT, "fields" TEXT[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT t.tbl, array_remove(ARRAY[
      CASE WHEN t.has_id AND t.private_id THEN 'id (as a record hash)'
        WHEN t.has_id THEN 'id' END,
      'createdAt',
      CASE WHEN t.has_by THEN 'createdBy (as a person hash)' END,
      CASE WHEN t.has_type THEN 'type' END,
      CASE WHEN t.has_upd AND t.has_id THEN 'updatedAt' END,
      CASE WHEN t.has_upd AND t.has_id AND t.has_updby THEN 'updatedBy (as a person hash)' END
    ], NULL)
  FROM telemetry.collected_tables(p_company) t
  UNION ALL
  SELECT 'userToCompany', ARRAY['userId (as a person hash)']
  WHERE telemetry.members_collected(p_company)
  UNION ALL
  SELECT 'user', ARRAY['email (staff flag only; an employee''s is sent at level on)', 'fullName (an employee''s, sent at level on)']
  UNION ALL
  SELECT 'company', ARRAY['id', 'name', 'timezone']
$$;

-- 7. Privileges. The schema has no USAGE for PUBLIC (top of file); its tables
-- hold no grants for the API roles either.
REVOKE ALL ON ALL TABLES IN SCHEMA telemetry FROM PUBLIC, anon, authenticated, service_role;

-- The pull role, for the three interface functions. It cannot log in until
-- telemetry.open_reader() has run. The settings are defaults that keep a pull
-- read-only, repeatable read and time-limited; a session can change them, so
-- what holds the role is what it can reach.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telemetry_reader') THEN
    CREATE ROLE telemetry_reader NOLOGIN;
  END IF;
END;
$$;

ALTER ROLE telemetry_reader SET default_transaction_read_only = on;
ALTER ROLE telemetry_reader SET default_transaction_isolation = 'repeatable read';
ALTER ROLE telemetry_reader SET statement_timeout = '120s';
ALTER ROLE telemetry_reader SET idle_in_transaction_session_timeout = '30s';

GRANT USAGE ON SCHEMA telemetry TO telemetry_reader;
GRANT EXECUTE ON FUNCTION
  telemetry.report(TEXT, DATE, DATE),
  telemetry.companies(),
  telemetry.catalogue(TEXT)
TO telemetry_reader;

-- Owner only, and once, on an instance Carbon pulls from, before
-- telemetry_reader gets a password.
--
-- Postgres lets every role (PUBLIC) use `public`, and with it call the security
-- definer functions there. Their guards refuse anon and authenticated and trust
-- any other role, so the reader could read prices, names and connection secrets
-- through them. A privilege of PUBLIC cannot be taken from one role, and
-- revoking EXECUTE crashes this Postgres image (top of file). So every role
-- that exists gets its own USAGE, and PUBLIC loses it: nothing changes for them,
-- and a role made later needs a GRANT. Run here rather than by the migration, so
-- that an instance Carbon does not pull from keeps its privileges as they are.
--
-- Refuses while the reader can use any other schema, unless p_accept names it:
-- whoever opens the reader has then looked at what that schema holds.
CREATE OR REPLACE FUNCTION telemetry.open_reader(p_accept TEXT[] DEFAULT '{}')
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r RECORD;
  v_environment TEXT := (SELECT "environment" FROM telemetry.instance WHERE "id");
  v_schema TEXT;
  v_left TEXT;
BEGIN
  IF v_environment IS NULL THEN
    RAISE EXCEPTION 'telemetry: set the environment first: telemetry.set_level(level, environment)';
  ELSIF v_environment = 'controlled' THEN
    RAISE EXCEPTION 'telemetry: a controlled environment gets no pull login';
  END IF;

  -- `net` (pg_net) holds the requests the database sends. Where a role of
  -- Supabase's owns it, this cannot close it, and the check below names it.
  FOR v_schema IN
    SELECT nspname FROM pg_catalog.pg_namespace
    WHERE nspname = 'public' OR (nspname = 'net' AND pg_has_role(nspowner, 'USAGE'))
  LOOP
    FOR r IN
      SELECT rolname FROM pg_catalog.pg_roles
      WHERE rolname !~ '^pg_' AND rolname <> 'telemetry_reader'
    LOOP
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', v_schema, r.rolname);
    END LOOP;
    EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM PUBLIC', v_schema);
  END LOOP;

  IF has_schema_privilege('telemetry_reader', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'telemetry: telemetry_reader can still use the public schema; run this as the owner of the database';
  END IF;
  SELECT string_agg(n.nspname, ', ' ORDER BY n.nspname) INTO v_left
  FROM pg_catalog.pg_namespace n
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'telemetry')
    AND n.nspname !~ '^pg_(toast|temp)'
    AND n.nspname <> ALL (coalesce(p_accept, '{}'))
    AND has_schema_privilege('telemetry_reader', n.oid, 'USAGE');
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'telemetry: telemetry_reader can also use the schemas: %', v_left
      USING HINT = 'Take USAGE on them from PUBLIC, or accept them by name: telemetry.open_reader(ARRAY[''schema'']).';
  END IF;
  -- Every role can read what was set with ALTER DATABASE or ALTER ROLE.
  SELECT string_agg(DISTINCT split_part(c, '=', 1), ', ') INTO v_left
  FROM pg_catalog.pg_db_role_setting, unnest(setconfig) c
  WHERE split_part(c, '=', 1) ~* 'secret|password|key|token';
  IF v_left IS NOT NULL THEN
    RAISE WARNING 'telemetry: telemetry_reader can read the settings: %', v_left;
  END IF;

  ALTER ROLE telemetry_reader LOGIN;
END;
$$;

RESET lock_timeout;
