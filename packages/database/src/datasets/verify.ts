// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Drift check for the demo datasets.
 *
 * The tiers build their SQL from `information_schema` at runtime (`sql.ts`), so
 * nothing in the type system knows a dataset references a column — a migration
 * that drops one only breaks when somebody actually seeds. This runs the real
 * insert path to find that out.
 *
 * THIS FILE NEVER COMMITS. Each dataset gets a scratch company created inside a
 * transaction that is always rolled back, so the check is safe to point at a
 * developer's own database: on success, on failure, and on a killed process
 * (Postgres rolls back a dropped connection itself).
 */

import type { PoolClient } from "pg";
import { classify } from "../database-error.ts";
import { seedCompanyReferenceData } from "./bootstrap.ts";
import { COVERAGE_SCOPES, coverageFloorsFor } from "./coverage.ts";
import { applyDatasetTiers } from "./index.ts";
import { quote } from "./sql.ts";
import { type Dataset, resolveCompanyTimeZone } from "./types.ts";

const SCRATCH_COMPANY_NAME = "Dataset Drift Check";

export type VerifyResult = {
  key: string;
  ok: boolean;
  error?: string;
  durationMs: number;
};

/**
 * The scratch company needs a real user id for its foreign keys. Prefer the
 * built-in `system` user so the check never attributes anything to a real
 * developer.
 *
 * Returns null when the check cannot run at all: no users yet, or no `user`
 * table because the database has not been migrated. Both are the developer's
 * environment, not dataset drift, so neither may fail a commit.
 */
export async function resolveCheckUserId(
  client: PoolClient
): Promise<string | null> {
  try {
    const system = await client.query<{ id: string }>(
      `SELECT id FROM "user" WHERE id = 'system'`
    );
    if (system.rows[0]) return system.rows[0].id;

    const any = await client.query<{ id: string }>(
      `SELECT id FROM "user" ORDER BY id LIMIT 1`
    );
    return any.rows[0]?.id ?? null;
  } catch (err) {
    // The database is behind on migrations.
    if (classify(err)?.kind === "schemaMismatch") return null;
    throw err;
  }
}

/**
 * A tier that inserts nothing raises no error on its own. The floors come from
 * `coverageFloorsFor`, so a walkthrough dataset has none.
 */
export async function findCoverageShortfalls(
  client: PoolClient,
  companyId: string,
  dataset: Dataset
): Promise<string[]> {
  const floors = coverageFloorsFor(dataset);
  const tables = Object.keys(floors);
  if (tables.length === 0) return [];
  const union = tables
    .map(
      (t) =>
        `SELECT '${t}' AS table_name, count(*)::int AS count FROM ${quote(t)} WHERE ${
          COVERAGE_SCOPES[t] ?? `"companyId" = $1`
        }`
    )
    .join(" UNION ALL ");
  const res = await client.query<{ table_name: string; count: number }>(union, [
    companyId
  ]);
  const counts = new Map(res.rows.map((r) => [r.table_name, r.count]));
  const shortfalls: string[] = [];
  for (const table of tables) {
    const floor = floors[table]!;
    const count = counts.get(table) ?? 0;
    if (count < floor) {
      shortfalls.push(`${table}: expected ≥ ${floor}, got ${count}`);
    }
  }
  return shortfalls;
}

/**
 * Documents whose app inserts always write a rate (1 in the base currency).
 * The column is nullable, so a seeded row without one inserts fine, and then
 * every new line on it is refused ("… has no exchange rate").
 */
const RATED_DOCUMENT_TABLES = [
  "quote",
  "quoteLinePrice",
  "salesOrder",
  "salesOrderLine",
  "purchaseOrder",
  "supplierQuote",
  "supplierQuoteLinePrice"
] as const;

export async function findMissingExchangeRates(
  client: PoolClient,
  companyId: string
): Promise<string[]> {
  const union = RATED_DOCUMENT_TABLES.map(
    (t) =>
      `SELECT '${t}' AS table_name, count(*)::int AS count FROM ${quote(t)} WHERE "companyId" = $1 AND "exchangeRate" IS NULL`
  ).join(" UNION ALL ");
  const res = await client.query<{ table_name: string; count: number }>(union, [
    companyId
  ]);
  return res.rows
    .filter((r) => r.count > 0)
    .map((r) => `${r.table_name}: ${r.count} row(s) with no exchangeRate`);
}

/** Compare stored costs and posted amounts exactly. A current total can hide
 * a receipt reversed on the wrong day or a posting to the wrong stock account. */
async function checkStockPostings(client: PoolClient, companyId: string) {
  const { rows } = await client.query<{
    day: string;
    account: string;
    difference: string;
  }>(
    `WITH changes AS (
       SELECT c."postingDate", CASE WHEN i."replenishmentSystem" IN ('Make', 'Buy and Make')
                THEN d."finishedGoodsAccount" ELSE d."rawMaterialsAccount" END AS account, c.cost AS amount
       FROM "costLedger" c
       JOIN item i ON i.id = c."itemId" AND i."companyId" = c."companyId"
       JOIN "accountDefault" d ON d."companyId" = c."companyId"
       WHERE c."companyId" = $1
       UNION ALL
       SELECT j."postingDate", l."accountId", -l.amount
       FROM journal j
       JOIN "journalLine" l ON l."journalId" = j.id AND l."companyId" = j."companyId"
       JOIN "accountDefault" d ON d."companyId" = j."companyId"
       WHERE j."companyId" = $1 AND j.status IN ('Posted', 'Reversed')
         AND l."accountId" IN (d."rawMaterialsAccount", d."finishedGoodsAccount")
     )
     SELECT "postingDate"::text AS day, account, sum(amount)::text AS difference
     FROM changes
     GROUP BY "postingDate", account
     HAVING sum(amount) <> 0
     ORDER BY "postingDate" LIMIT 1`,
    [companyId]
  );
  const mismatch = rows[0];
  if (mismatch) {
    throw new Error(
      `Stock cost differs from account ${mismatch.account} by ${mismatch.difference} on ${mismatch.day}`
    );
  }
}

/**
 * Apply one dataset to a throwaway company and roll the whole thing back.
 * Returns the failure rather than throwing it, so one broken dataset does not
 * hide the state of the other three.
 */
export async function verifyDataset(
  client: PoolClient,
  args: {
    dataset: Dataset;
    key: string;
    userId: string;
    log?: (message: string) => void;
  }
): Promise<VerifyResult> {
  const { dataset, key, userId, log } = args;
  const startedAt = performance.now();

  try {
    await client.query("BEGIN");
    // Set before the reference data too, so bootstrap's own triggers can't
    // dispatch events (pg_net calls would not roll back).
    await client.query(`SET LOCAL "app.sync_in_progress" = 'true'`);

    const { companyId, locationId: bootstrapLocationId } =
      await seedCompanyReferenceData(client, {
        userId,
        companyName: SCRATCH_COMPANY_NAME
      });
    const timeZone = await resolveCompanyTimeZone(client, companyId);

    await applyDatasetTiers(client, {
      companyId,
      userId,
      dataset,
      timeZone,
      log
    });

    await checkStockPostings(client, companyId);
    const shortfalls = await findCoverageShortfalls(client, companyId, dataset);
    if (shortfalls.length > 0) {
      return {
        key,
        ok: false,
        error: `${shortfalls.length} table(s) below their row-count floor (datasets/coverage.ts):\n      ${shortfalls.join("\n      ")}`,
        durationMs: performance.now() - startedAt
      };
    }

    const missingRates = await findMissingExchangeRates(client, companyId);
    if (missingRates.length > 0) {
      return {
        key,
        ok: false,
        error: `seeded documents the app cannot add lines to:\n      ${missingRates.join("\n      ")}`,
        durationMs: performance.now() - startedAt
      };
    }

    // Apply it again over itself, as Settings → Demo Data does on a company
    // that already has data: the wipe nulls every nullable FK into a table it
    // clears, which trips any CHECK that needs one of them. Only a seeded
    // company has those rows, so a first apply never reaches that code.
    //
    // The wipe keeps the bootstrap location, which `buildCtx` finds as the
    // oldest. In this one transaction NOW() gave every location the same
    // `createdAt`; in real use the dataset runs after onboarding committed,
    // so date the seeded ones after the bootstrap one as they would be.
    await client.query(
      `UPDATE location SET "createdAt" = "createdAt" + interval '1 second'
       WHERE "companyId" = $1 AND id <> $2`,
      [companyId, bootstrapLocationId]
    );
    try {
      await applyDatasetTiers(client, {
        companyId,
        userId,
        dataset,
        timeZone,
        log,
        wipeFirst: true
      });
      await checkStockPostings(client, companyId);
    } catch (err) {
      return {
        key,
        ok: false,
        error: `re-applying over the seeded company failed (datasets/wipe.ts): ${
          err instanceof Error ? err.message : String(err)
        }`,
        durationMs: performance.now() - startedAt
      };
    }

    return { key, ok: true, durationMs: performance.now() - startedAt };
  } catch (err) {
    return {
      key,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      durationMs: performance.now() - startedAt
    };
  } finally {
    // The whole point of the exercise — on every path, including the throw.
    try {
      await client.query("ROLLBACK");
    } catch {
      // A dropped connection already rolled the transaction back.
    }
  }
}
