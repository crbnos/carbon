// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * What ties a database to Supabase, and the ratchet that keeps that from growing.
 * Pure: the catalog queries live in `collect.ts`.
 */

/** One Supabase capability a run of the removal pipeline retires. */
export type Tag =
  | "auth"
  | "storage"
  | "vault"
  | "pg_net"
  | "pg_cron"
  | "pgmq"
  | "realtime"
  | "supabase_functions"
  | "supabase_roles"
  | "extension";

export type Finding = {
  /** The kind of object: `function`, `policy`, `grant`, ... */
  check: string;
  /** Stable across databases built from the same migrations. */
  id: string;
  tags: Tag[];
};

/** Schemas Supabase owns. Objects inside them are Supabase's, not ours; what we
 *  attach to them (policies, triggers) is reported separately. */
export const SUPABASE_SCHEMAS = [
  "auth",
  "storage",
  "realtime",
  "_realtime",
  "vault",
  "pgsodium",
  "pgsodium_masks",
  "net",
  "cron",
  "pgmq",
  "supabase_functions",
  "supabase_migrations",
  "graphql",
  "graphql_public",
  "pgbouncer",
  "_analytics",
  "extensions"
] as const;

export const SUPABASE_ROLES = [
  "anon",
  "authenticated",
  "service_role"
] as const;

/** Extensions a stock Postgres host is expected to offer. Anything else
 *  installed is reported. */
export const ALLOWED_EXTENSIONS = new Set([
  "plpgsql",
  "pgcrypto",
  "pg_trgm",
  "hstore",
  "uuid-ossp",
  "vector",
  "pg_stat_statements",
  "btree_gin",
  "btree_gist",
  "citext",
  "dblink",
  "unaccent"
]);

const EXTENSION_TAGS: Record<string, Tag> = {
  pg_net: "pg_net",
  pg_cron: "pg_cron",
  pgmq: "pgmq",
  supabase_vault: "vault",
  pgsodium: "vault"
};

/**
 * Named members rather than any `schema.` prefix: `net` and `storage` are also
 * ordinary aliases and column names (`net.amount`), and a false positive here
 * is a finding nobody can retire.
 */
const REFERENCES: [Tag, RegExp][] = [
  [
    "auth",
    /\bauth\.(uid|jwt|role|email|users|identities|sessions|mfa_factors|refresh_tokens)\b/i
  ],
  [
    "storage",
    /\bstorage\.(objects|buckets|foldername|filename|extension|search|get_size_by_bucket)\b/i
  ],
  [
    "vault",
    /\b(vault\.(secrets|decrypted_secrets|create_secret|update_secret)|pgsodium\.)/i
  ],
  [
    "pg_net",
    /\bnet\.(http_get|http_post|http_delete|_http_response|http_request_queue)\b/i
  ],
  [
    "pg_cron",
    /\bcron\.(schedule|schedule_in_database|unschedule|alter_job|job|job_run_details)\b/i
  ],
  ["pgmq", /\bpgmq\.\w+/i],
  [
    "realtime",
    /\b(realtime\.(send|broadcast_changes|messages|topic|subscription)|supabase_realtime)\b/i
  ],
  ["supabase_functions", /\bsupabase_functions\.\w+/i],
  // A role as a value or a grantee; the bare word is common in comments and messages.
  [
    "supabase_roles",
    /'(anon|authenticated|service_role)'|\b(to|role)\s+(anon|authenticated|service_role)\b/i
  ]
];

const unquote = (text: string) => text.replace(/"(\w+)"/g, "$1");

/** Tags whose objects `text` (a function body, policy expression, view, ...) uses. */
export function scanText(text: string): Tag[] {
  const plain = unquote(text);
  return REFERENCES.filter(([, pattern]) => pattern.test(plain)).map(
    ([tag]) => tag
  );
}

export function extensionTag(name: string): Tag {
  return EXTENSION_TAGS[name] ?? "extension";
}

/** One sorted id list per check: sorted so the file merges line by line. */
export type Baseline = Record<string, string[]>;

export function toBaseline(findings: Finding[]): Baseline {
  const baseline: Baseline = {};
  for (const f of findings) (baseline[f.check] ??= []).push(f.id);
  const sorted: Baseline = {};
  for (const check of Object.keys(baseline).sort()) {
    sorted[check] = [...new Set(baseline[check])].sort();
  }
  return sorted;
}

export type Ratchet = {
  /** In the database, not in the baseline: these fail the check. */
  added: Finding[];
  /** In the baseline, gone from the database: progress to record with --update. */
  removed: { check: string; id: string }[];
};

export function compareBaseline(
  findings: Finding[],
  baseline: Baseline
): Ratchet {
  const known = new Map<string, Set<string>>();
  for (const [check, ids] of Object.entries(baseline))
    known.set(check, new Set(ids));

  const present = new Map<string, Set<string>>();
  const added: Finding[] = [];
  for (const f of findings) {
    let ids = present.get(f.check);
    if (!ids) present.set(f.check, (ids = new Set()));
    ids.add(f.id);
    if (!known.get(f.check)?.has(f.id)) added.push(f);
  }

  const removed: Ratchet["removed"] = [];
  for (const [check, ids] of known) {
    const now = present.get(check);
    for (const id of ids) if (!now?.has(id)) removed.push({ check, id });
  }
  return { added, removed };
}

/** Rows of `check × tag` counts, for the summary a person reads. */
export function summarize(findings: Finding[]) {
  const byCheck = new Map<string, Map<Tag, number>>();
  const byTag = new Map<Tag, number>();
  for (const f of findings) {
    let tags = byCheck.get(f.check);
    if (!tags) byCheck.set(f.check, (tags = new Map()));
    for (const tag of f.tags) {
      tags.set(tag, (tags.get(tag) ?? 0) + 1);
      byTag.set(tag, (byTag.get(tag) ?? 0) + 1);
    }
  }
  return { byCheck, byTag };
}
