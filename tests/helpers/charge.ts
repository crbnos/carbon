// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { insertCompany, newCompany, seedBatch } from "./company";
import type { Db } from "./database";

export async function createCharge(
  db: Db,
  options: { chargeId?: string } = {}
) {
  const company = newCompany();
  const { prefix, companyId, groupId, account } = company;
  const chargeId = options.chargeId ?? `${prefix}-charge`;
  const lineId = `${prefix}-line`;
  const costCenterId = `${prefix}-cost-center`;
  const dimensionId = `${prefix}-dimension`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: {
        card: "Liability",
        expense: "Expense",
        bank: "Asset",
        income: "Revenue"
      },
      cutover: "2000-01-01",
      period: { startDate: "2000-01-01", endDate: "2099-12-31" },
      sequences: { journalEntry: "JE-" }
    });
    await trx
      .insertInto("dimension")
      .values({
        id: dimensionId,
        name: "Cost Center",
        entityType: "CostCenter",
        companyGroupId: groupId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("costCenter")
      .values({
        id: costCenterId,
        name: "Card project",
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: `${prefix}-readable`,
        type: "Charge",
        status: "Draft",
        cardAccountId: account("card"),
        transactionDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values({
        id: lineId,
        chargeId,
        accountId: account("expense"),
        costCenterId,
        description: "Card expense",
        amount: 100,
        sequence: 0,
        companyId,
        createdBy: "system"
      })
      .execute();
  });

  const args = {
    type: "post" as const,
    chargeId,
    companyId,
    userId: "system"
  };

  return {
    db,
    args,
    account,
    chargeId,
    companyId,
    costCenterId,
    dimensionId,
    groupId,
    lineId,
    prefix
  };
}

export type Charge = Awaited<ReturnType<typeof createCharge>>;
