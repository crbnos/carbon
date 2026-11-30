// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { insertCompany, newCompany, seed } from "./company";
import { type Db, fixtureDatabase } from "./database";

export async function createReimbursement(
  db: Db,
  options: { reimbursementId?: string } = {}
) {
  const company = newCompany();
  const { prefix, companyId, groupId, account } = company;
  const reimbursementId = options.reimbursementId ?? `${prefix}-reimbursement`;
  const lineId = `${prefix}-line-1`;
  const secondLineId = `${prefix}-line-2`;
  const employeeId = `${prefix}-employee`;
  const employeeTypeId = `${prefix}-employee-type`;
  const costCenterId = `${prefix}-cost-center`;
  const otherCostCenterId = `${prefix}-cost-center-2`;
  const projectId = `${prefix}-project`;
  const costCenterDimensionId = `${prefix}-dimension-cc`;
  const projectDimensionId = `${prefix}-dimension-pj`;

  await seed({ db: fixtureDatabase(db) }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: {
        payable: "Liability",
        ap: "Liability",
        expense: "Expense",
        expense2: "Expense",
        misc: "Expense"
      },
      defaults: {
        otherwise: "misc",
        payablesAccount: "ap",
        employeeReimbursementsPayableAccount: "payable"
      },
      cutover: "2000-01-01",
      period: { startDate: "2000-01-01", endDate: "2099-12-31" },
      sequences: { journalEntry: "JE-" }
    });
    await trx
      .insertInto("dimension")
      .values([
        {
          id: costCenterDimensionId,
          name: "Cost Center",
          entityType: "CostCenter",
          companyGroupId: groupId,
          createdBy: "system"
        },
        {
          id: projectDimensionId,
          name: "Project",
          entityType: "Project",
          companyGroupId: groupId,
          createdBy: "system"
        }
      ])
      .execute();
    await trx
      .insertInto("costCenter")
      .values([
        {
          id: costCenterId,
          name: "Field service",
          companyId,
          createdBy: "system"
        },
        {
          id: otherCostCenterId,
          name: "Engineering",
          companyId,
          createdBy: "system"
        }
      ])
      .execute();
    await trx
      .insertInto("project")
      .values({
        id: projectId,
        name: "Apollo",
        companyId,
        createdBy: "system"
      })
      .execute();
    // `reimbursement.employeeId` is only an FK target here — nothing in the
    // posting path reads the employee. Both tables carry sync interceptors that
    // mirror the row into the `group`/`membership` graph, which needs a real
    // user and a provisioned company; that scaffolding is irrelevant to a
    // journal, so the two inserts run with triggers off.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id: employeeTypeId,
        name: "Employee",
        companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: employeeId,
        companyId,
        employeeTypeId,
        active: true
      })
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    await trx
      .insertInto("reimbursement")
      .values({
        id: reimbursementId,
        reimbursementId: `${prefix}-readable`,
        employeeId,
        status: "Draft",
        integration: "ramp",
        reimbursementDate: "2026-09-11",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 620,
        companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("reimbursementLine")
      .values([
        {
          id: lineId,
          reimbursementId,
          accountId: account("expense"),
          costCenterId,
          description: "Airfare",
          amount: 500,
          sequence: 0,
          companyId,
          createdBy: "system"
        },
        {
          id: secondLineId,
          reimbursementId,
          accountId: account("expense2"),
          description: "Meals",
          amount: 120,
          sequence: 1,
          companyId,
          createdBy: "system"
        }
      ])
      .execute();
  });

  const args = {
    type: "post" as const,
    reimbursementId,
    companyId,
    userId: "system"
  };

  return {
    db,
    args,
    account,
    reimbursementId,
    companyId,
    groupId,
    employeeId,
    lineId,
    secondLineId,
    costCenterId,
    otherCostCenterId,
    projectId,
    costCenterDimensionId,
    projectDimensionId
  };
}

export type Reimbursement = Awaited<ReturnType<typeof createReimbursement>>;
