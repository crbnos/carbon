// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The weekly tie-out of posted journals against the accounting provider, from
// the rows it writes to the rows the report shows.
import type { KyselyDatabase } from "@carbon/database/client";
import { ProviderID } from "@carbon/ee/accounting";
import { computeTieOutForCompany } from "@packages/jobs/src/inngest/functions/integrations/accounting-reconciliation";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";
import { getAccountingSyncTieOut } from "~/modules/accounting/accounting.service";

const put = <T extends keyof KyselyDatabase & string>(
  company: Company,
  table: T,
  rows: Partial<Insertable<KyselyDatabase[T]>>[]
) =>
  seedBatch(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(
        rows.map((row) => ({
          companyId: company.companyId,
          createdBy: USER,
          ...row
        })) as never
      )
      .execute();
  });

const [SHARED, BANK] = ["84", "35"];

test("accounts that share a provider account are compared as one group", async ({
  client,
  company: f
}) => {
  const [wip, cogs, bank] = [
    f.account("wip"),
    f.account("cogs"),
    f.account("bank")
  ];
  await put(f, "accountingPeriod", [
    { id: `${f.prefix}-period`, startDate: "2026-01-01", endDate: "2026-01-31" }
  ]);
  await put(
    f,
    "externalIntegrationMapping",
    [
      { entityId: wip, externalId: SHARED },
      { entityId: cogs, externalId: SHARED },
      // Its number reads like the shared account's id, and matches nothing.
      {
        entityId: bank,
        externalId: BANK,
        metadata: { externalCode: SHARED }
      }
    ].map((mapping) => ({
      entityType: "account",
      integration: ProviderID.QUICKBOOKS,
      allowDuplicateExternalId: true,
      ...mapping
    }))
  );

  const operations = new Map();
  for (const [name, accountId, amount] of [
    ["stock", wip, 300],
    ["cost", cogs, 100]
  ] as const) {
    const journalId = `${f.prefix}-${name}`;
    await put(f, "journal", [
      {
        id: journalId,
        journalEntryId: journalId,
        postingDate: "2026-01-15",
        status: "Posted"
      }
    ]);
    await put(f, "journalLine", [
      { journalId, accountId, amount, journalLineReference: `${journalId}-1` },
      {
        journalId,
        accountId: bank,
        amount: -amount,
        journalLineReference: `${journalId}-2`
      }
    ]);
    const operation = {
      integration: ProviderID.QUICKBOOKS,
      entityType: "journalEntry",
      entityId: journalId,
      direction: "push-to-accounting",
      trigger: "event",
      status: "Completed",
      idempotencyKey: journalId,
      externalId: `qbo-${name}`
    } as const;
    await put(f, "accountingSyncOperation", [operation]);
    operations.set(operation.externalId, [operation]);
  }

  const tieOut = async (costInProvider: number) => {
    const found = (amounts: [string, number][]) => ({
      found: true,
      debitTotalsByAccountRef: new Map(amounts)
    });
    await computeTieOutForCompany({
      client: client as never,
      database: f.db,
      companyId: f.companyId,
      providerId: ProviderID.QUICKBOOKS,
      syncFromDate: "2026-01-01",
      createdBy: USER,
      operationsByExternalId: operations,
      carbonJournals: new Map(),
      fetchedByExternalId: new Map([
        [
          "qbo-stock",
          found([
            [SHARED, 300],
            [BANK, -300]
          ])
        ],
        [
          "qbo-cost",
          found([
            [SHARED, costInProvider],
            [BANK, -100]
          ])
        ]
      ])
    });
    const { data } = await getAccountingSyncTieOut(client, f.companyId);
    const row = (accountId: string) => {
      const cell = data?.find((item) => item.accountId === accountId);
      return {
        synced: cell?.syncedAmount,
        provider: cell?.providerAmount,
        delta: cell?.externalDelta,
        sharedWith: cell?.sharedWith.map((account) => account.name)
      };
    };
    return { wip: row(wip), cogs: row(cogs), bank: row(bank) };
  };

  const names = await f.db
    .selectFrom("account")
    .select(["id", "name"])
    .where("id", "in", [wip, cogs])
    .execute();
  const name = (id: string) => names.find((account) => account.id === id)!.name;

  expect(await tieOut(100)).toEqual({
    wip: { synced: 300, provider: 400, delta: 0, sharedWith: [name(cogs)] },
    cogs: { synced: 100, provider: 400, delta: 0, sharedWith: [name(wip)] },
    bank: { synced: -400, provider: -400, delta: 0, sharedWith: [] }
  });
  // A journal changed in the provider still shows, on every account it may
  // belong to.
  expect(await tieOut(90)).toMatchObject({
    wip: { provider: 390, delta: 10 },
    cogs: { provider: 390, delta: 10 },
    bank: { delta: 0 }
  });
});
