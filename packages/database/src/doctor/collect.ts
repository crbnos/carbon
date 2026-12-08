// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ClientBase } from "pg";
import {
  ALLOWED_EXTENSIONS,
  extensionTag,
  type Finding,
  scanText,
  SUPABASE_ROLES,
  SUPABASE_SCHEMAS,
  type Tag
} from "./scan.ts";

/** The local stack's own tooling (packages/dev/docker), absent from any deployed database. */
const TOOLING_SCHEMAS = ["crbn"];

/** `$1` is the Supabase and tooling schema list in every query. */
const OURS = (ns: string) =>
  `(NOT ${ns}.nspname = ANY($1) AND ${ns}.nspname NOT LIKE 'pg\\_%' AND ${ns}.nspname <> 'information_schema')`;

/** Excludes objects an extension created. */
const NOT_EXTENSION = (catalog: string, oid: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`;

const SCHEMA_TAGS: Partial<Record<string, Tag>> = {
  auth: "auth",
  storage: "storage",
  realtime: "realtime",
  vault: "vault",
  pgsodium: "vault",
  net: "pg_net",
  cron: "pg_cron",
  pgmq: "pgmq",
  supabase_functions: "supabase_functions"
};

const schemaTag = (schema: string): Tag[] => {
  const tag = SCHEMA_TAGS[schema];
  return tag ? [tag] : [];
};

const uniq = (tags: Tag[]) => [...new Set(tags)];

type Row = Record<string, string | string[] | null>;

/** Every object in the database that depends on Supabase, with what it depends on. */
export async function collectFindings(db: ClientBase): Promise<Finding[]> {
  const params = [[...SUPABASE_SCHEMAS, ...TOOLING_SCHEMAS]];
  const q = async (sql: string) =>
    (await db.query<Row>(sql, sql.includes("$1") ? params : [])).rows;
  const exists = async (relation: string) =>
    (
      await db.query<{ r: string | null }>("SELECT to_regclass($1) AS r", [
        relation
      ])
    ).rows[0]?.r != null;

  const findings: Finding[] = [];
  const add = (check: string, id: string, tags: Tag[]) => {
    if (tags.length > 0) findings.push({ check, id, tags: uniq(tags) });
  };

  for (const r of (
    await db.query<{ extname: string }>("SELECT extname FROM pg_extension")
  ).rows) {
    if (!ALLOWED_EXTENSIONS.has(r.extname))
      add("extension", r.extname, [extensionTag(r.extname)]);
  }

  for (const r of await q(`
    SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS id,
           p.prosrc AS body
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE ${OURS("n")} AND p.prokind IN ('f', 'p') AND ${NOT_EXTENSION("pg_proc", "p.oid")}`)) {
    add("function", r.id as string, scanText(r.body as string));
  }

  // Policies anywhere, ours on Supabase's tables included (storage.objects).
  for (const r of await q(`
    SELECT n.nspname AS schema, n.nspname || '.' || c.relname || ':' || pol.polname AS id,
           coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || ' ' ||
           coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') AS body,
           ARRAY(SELECT rolname FROM pg_roles WHERE oid = ANY(pol.polroles))::text[] AS roles
      FROM pg_policy pol
      JOIN pg_class c ON c.oid = pol.polrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace`)) {
    const roles = (r.roles as string[]).filter((role) =>
      (SUPABASE_ROLES as readonly string[]).includes(role)
    );
    add("policy", r.id as string, [
      ...scanText(r.body as string),
      ...schemaTag(r.schema as string),
      ...(roles.length > 0 ? (["supabase_roles"] as Tag[]) : [])
    ]);
  }

  // Ours on Supabase's tables, or ours calling into Supabase (database webhooks).
  for (const r of await q(`
    SELECT tn.nspname AS table_schema, fn.nspname AS function_schema,
           tn.nspname || '.' || c.relname || ':' || t.tgname AS id
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace tn ON tn.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      JOIN pg_namespace fn ON fn.oid = p.pronamespace
     WHERE NOT t.tgisinternal AND ${OURS("tn")} <> ${OURS("fn")}`)) {
    add("trigger", r.id as string, [
      ...schemaTag(r.table_schema as string),
      ...schemaTag(r.function_schema as string)
    ]);
  }

  for (const r of await q(`
    SELECT n.nspname || '.' || c.relname AS id, pg_get_viewdef(c.oid) AS body
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v', 'm') AND ${OURS("n")} AND ${NOT_EXTENSION("pg_class", "c.oid")}`)) {
    add("view", r.id as string, scanText(r.body as string));
  }

  for (const r of await q(`
    SELECT n.nspname || '.' || c.relname || ':' || con.conname AS id, tn.nspname AS target_schema
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_class tc ON tc.oid = con.confrelid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     WHERE con.contype = 'f' AND ${OURS("n")} AND NOT ${OURS("tn")}`)) {
    add("foreign_key", r.id as string, schemaTag(r.target_schema as string));
  }

  for (const r of await q(`
    SELECT n.nspname || '.' || c.relname || '.' || a.attname AS id,
           pg_get_expr(ad.adbin, ad.adrelid) AS body
      FROM pg_attrdef ad
      JOIN pg_class c ON c.oid = ad.adrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
     WHERE ${OURS("n")}`)) {
    add("column_default", r.id as string, scanText(r.body as string));
  }

  // One finding per object, not per role and privilege: dropping the roles
  // revokes them together, and the ratchet only needs to see new objects.
  for (const r of await q(`
    SELECT DISTINCT kind || ' ' || name AS id FROM (
      SELECT 'relation' AS kind, n.nspname || '.' || c.relname AS name, c.relacl AS acl
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') AND ${OURS("n")}
      UNION ALL
      SELECT 'routine', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', p.proacl
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE ${OURS("n")} AND ${NOT_EXTENSION("pg_proc", "p.oid")}
      UNION ALL
      SELECT 'schema', n.nspname, n.nspacl FROM pg_namespace n WHERE ${OURS("n")}
      UNION ALL
      SELECT 'default_acl', coalesce(n.nspname, '*') || ':' || d.defaclobjtype::text, d.defaclacl
        FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
       WHERE n.nspname IS NULL OR ${OURS("n")}
    ) o, aclexplode(o.acl) a
    WHERE a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role'))`)) {
    add("grant", r.id as string, ["supabase_roles"]);
  }

  // Data the Supabase services hold for us: a migration has to move each of these.
  const named: [string, string, Tag][] = [
    ["cron.job", "SELECT jobname AS id FROM cron.job", "pg_cron"],
    ["pgmq.meta", "SELECT queue_name AS id FROM pgmq.meta", "pgmq"],
    [
      "vault.secrets",
      "SELECT coalesce(name, id::text) AS id FROM vault.secrets",
      "vault"
    ],
    ["storage.buckets", "SELECT id FROM storage.buckets", "storage"]
  ];
  for (const [relation, sql, tag] of named) {
    if (!(await exists(relation))) continue;
    for (const r of (await db.query<{ id: string }>(sql)).rows)
      add(relation, r.id, [tag]);
  }

  for (const r of (
    await db.query<{ id: string }>(
      `SELECT schemaname || '.' || tablename AS id FROM pg_publication_tables WHERE pubname = 'supabase_realtime'`
    )
  ).rows) {
    add("realtime_publication", r.id, ["realtime"]);
  }

  return findings;
}
