// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import {
  periodCloseTaskDefinitions,
  sequences
} from "@carbon/database/seed-data";
import type { Transaction } from "kysely";

/** A load keeps the target company and its base currency. Hold that currency
 *  still through the load, before wiping or inserting any rows. */
export async function assertBankRegisterCurrency(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  registers: Record<string, unknown>[] | undefined
) {
  if (!registers?.length) return;
  const { baseCurrencyCode } = await trx
    .selectFrom("company")
    .select("baseCurrencyCode")
    .where("id", "=", companyId)
    .forShare()
    .executeTakeFirstOrThrow();
  if (registers.some((row) => row.currencyCode !== baseCurrencyCode)) {
    throw new Error(
      "The backup's bank registers must use the target company's base currency. Choose a company with a matching base currency."
    );
  }
}

/** Old backups predate the banking migrations. Keep any restored counter
 *  and close preferences, including a renamed or disabled bank check. */
export async function ensureBankingDefaults(
  trx: Transaction<KyselyDatabase>,
  companyId: string
) {
  const sequence = sequences.find((s) => s.table === "bankReconciliation")!;
  await trx
    .insertInto("sequence")
    .values({ ...sequence, companyId, updatedBy: "system" })
    .onConflict((oc) => oc.columns(["table", "companyId"]).doNothing())
    .execute();

  const task = periodCloseTaskDefinitions.find(
    (d) => d.autoCheckKey === "bank-reconciliation-complete"
  )!;
  const definitions = await trx
    .selectFrom("periodCloseTaskDefinition")
    .select(["name", "taskType", "autoCheckKey"])
    .where("companyId", "=", companyId)
    .execute();
  if (
    definitions.some(
      (d) =>
        d.taskType === task.taskType && d.autoCheckKey === task.autoCheckKey
    )
  )
    return;
  const names = new Set(definitions.map((d) => d.name));
  let name: string = task.name;
  for (let n = 2; names.has(name); n++) name = `${task.name} (${n})`;
  await trx
    .insertInto("periodCloseTaskDefinition")
    .values({ ...task, name, companyId, createdBy: "system" })
    .execute();
}
