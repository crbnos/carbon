// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Lists what in a database still depends on Supabase, read from the catalog of
 * a migrated database rather than from the migration files, so a fork sees its
 * own objects too. The baseline is the ratchet: `--check` fails on a dependency
 * the baseline does not list, and removing one is recorded with `--update`.
 *
 * Usage:
 *   pnpm db:doctor                     # counts by check and by capability
 *   pnpm db:doctor -- --tag pg_net     # every object behind one capability
 *   pnpm db:doctor -- --check          # CI: fail on a new dependency
 *   pnpm db:doctor -- --update         # record the current state as the baseline
 *   pnpm db:doctor -- --json           # every finding, for tools
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { getProcessPool } from "./client.ts";
import { loadEnv } from "./datasets/cli.ts";
import { collectFindings } from "./doctor/collect.ts";
import {
  type Baseline,
  compareBaseline,
  summarize,
  toBaseline
} from "./doctor/scan.ts";

loadEnv();

const BASELINE = path.resolve(
  import.meta.dirname,
  "..",
  "doctor-baseline.json"
);

const { values } = parseArgs({
  // `pnpm db:doctor -- --check` hands the separator through.
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    check: { type: "boolean" },
    update: { type: "boolean" },
    json: { type: "boolean" },
    tag: { type: "string" },
    baseline: { type: "string", default: BASELINE }
  }
});

const pool = getProcessPool();
const client = await pool.connect();
let findings;
try {
  findings = await collectFindings(client);
} finally {
  client.release();
  await pool.end();
}

if (values.json) {
  console.log(JSON.stringify(findings, null, 2));
} else if (values.tag) {
  for (const f of findings.filter((f) =>
    f.tags.includes(values.tag as never)
  )) {
    console.log(`${f.check.padEnd(22)} ${f.id}`);
  }
} else if (!values.check && !values.update) {
  const { byCheck, byTag } = summarize(findings);
  const tags = [...byTag.keys()].sort();
  const rows = [...byCheck].map(([check, counts]) => ({
    check,
    ...Object.fromEntries(tags.map((t) => [t, counts.get(t) ?? 0]))
  }));
  console.table(rows);
  console.log(
    "By capability:",
    Object.fromEntries([...byTag].sort((a, b) => b[1] - a[1]))
  );
  console.log(`${findings.length} objects depend on Supabase.`);
}

if (values.update) {
  writeFileSync(
    values.baseline,
    `${JSON.stringify(toBaseline(findings), null, 2)}\n`
  );
  console.log(
    `Wrote ${findings.length} findings to ${path.relative(process.cwd(), values.baseline)}`
  );
}

if (values.check) {
  if (!existsSync(values.baseline)) {
    console.error(
      `No baseline at ${values.baseline}; run with --update first.`
    );
    process.exit(1);
  }
  const baseline = JSON.parse(
    readFileSync(values.baseline, "utf8")
  ) as Baseline;
  const { added, removed } = compareBaseline(findings, baseline);
  if (removed.length > 0) {
    console.log(
      `${removed.length} dependencies are gone; record that with \`pnpm db:doctor -- --update\`:`
    );
    for (const r of removed.slice(0, 50)) console.log(`  - ${r.check} ${r.id}`);
  }
  if (added.length > 0) {
    console.error(`${added.length} new dependencies on Supabase:`);
    for (const f of added)
      console.error(`  + ${f.check} ${f.id} [${f.tags.join(", ")}]`);
    console.error(
      "Replace them, or if unavoidable for now, record them with --update and say why in the PR."
    );
    process.exit(1);
  }
  console.log("No new dependencies on Supabase.");
}
