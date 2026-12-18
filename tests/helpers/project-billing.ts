// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A scratch company for the project billing regressions: a Contract project
// with a billing element and a child under it, the labor category Engineer II
// (bill rate 150.00), and helpers for a Time & Materials contract and for
// ledger rows written through `insertProjectLedgerRows`. `addAccounting` and
// `addJournalLines` add the accounts and WIP journal lines the revenue
// recognition run reads. Deleted afterwards. Ported from
// `packages/server-functions/src/lib/project-billing-test-fixture.ts`. A
// revenue recognition run builds its synthesizers itself
// (`runRowSynthesizers(type)` in the accounting service, the commercial
// Percent Complete synthesizer included), so the fixture no longer takes
// `revenueRunSynthesizers`.

import type { Database } from "@carbon/database";
import {
  buildProjectLedgerRow,
  insertProjectLedgerRows
} from "~/modules/projects/projects.service";
import {
  insertAccountDefaults,
  insertCompany,
  locationOf,
  newCompany,
  USER,
  seedBatch
} from "./company";
import type { Db } from "./database";
import { systemServiceOf } from "./handles";

type CostType = Database["public"]["Enums"]["projectCostType"];

const ACCOUNTS = {
  wip: "Asset",
  "contract-asset": "Asset",
  cogs: "Expense",
  expense: "Expense",
  sales: "Revenue",
  deferred: "Liability",
  "loss-provision": "Liability"
} as const;

type AccountName = keyof typeof ACCOUNTS;

export async function createBillingCompany(db: Db) {
  const company = newCompany<AccountName>();
  const { prefix, companyId, groupId, account } = company;
  const customerId = `${prefix}-customer`;
  const itemId = `${prefix}-item`;
  const locationId = `${prefix}-location`;
  const laborCategoryId = `${prefix}-engineer-ii`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      // Revenue recognition runs need an accounting cutover.
      cutover: "2000-01-01",
      sequences: {
        salesInvoice: "INV-",
        creditMemo: "CM-",
        revenueRecognitionRun: "RR-",
        journalEntry: "JE-"
      }
    });
    await trx
      .insertInto("customer")
      .values({ id: customerId, name: prefix, companyId })
      .execute();
    await trx
      .insertInto("location")
      .values(locationOf(company, locationId))
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: `${prefix}-ENG`,
        name: "Engineering services",
        type: "Service",
        itemTrackingType: "Non-Inventory",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("laborCategory")
      .values({
        id: laborCategoryId,
        name: "Engineer II",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("laborCategoryRate")
      .values({
        laborCategoryId,
        costRate: 100,
        billRate: 150,
        effectiveFrom: "2026-01-01",
        companyId,
        createdBy: USER
      })
      .execute();
  });

  // The handles a posting runs on as the system: pass `handlesOf(f.ctx)` to
  // `invokePosting`. `service` is the same caller as a `ServiceContext`.
  const ctx = { db, companyId, userId: USER, companyGroupId: groupId };
  const service = systemServiceOf(ctx, groupId);

  /** The account defaults the revenue recognition run needs: Project WIP
   *  (Asset), cost of goods sold, Deferred Revenue, Contract Assets, Sales and
   *  the Contract Loss Provision. */
  const addAccounting = () =>
    insertAccountDefaults(db, companyId, account("cogs"), {
      salesAccount: account("sales"),
      deferredRevenueAccount: account("deferred"),
      contractAssetAccount: account("contract-asset"),
      contractLossProvisionAccount: account("loss-provision"),
      projectWorkInProgressAccount: account("wip")
    });

  let journalCount = 0;
  /** One Draft journal with these lines; returns the line ids in order. */
  const addJournalLines = async (
    lines: { account: AccountName; amount: number }[],
    postingDate = "2026-02-10"
  ) => {
    journalCount += 1;
    const journalId = `${prefix}-je-${journalCount}`;
    const reference = (index: number) => `${journalId}-${index}`;
    return db.transaction().execute(async (trx) => {
      await trx
        .insertInto("journal")
        .values({
          id: journalId,
          journalEntryId: journalId,
          postingDate,
          status: "Draft",
          companyId,
          createdBy: USER
        })
        .execute();
      const inserted = await trx
        .insertInto("journalLine")
        .values(
          lines.map((line, index) => ({
            journalId,
            accountId: account(line.account),
            amount: line.amount,
            journalLineReference: reference(index),
            companyId,
            createdBy: USER
          }))
        )
        .returning(["id", "journalLineReference"])
        .execute();
      const idByReference = new Map(
        inserted.map((row) => [row.journalLineReference, row.id])
      );
      return lines.map((_, index) => idByReference.get(reference(index))!);
    });
  };

  /** A Released project with a billing element (`<identifier>-1`) and a
   *  child under it (`<identifier>-2`). */
  const addProject = async (
    key: string,
    identifier: string,
    costTreatment: "Contract" | "Expense" = "Contract"
  ) => {
    const projectId = `${companyId}-${key}`;
    const stateId = `${projectId}-todo`;
    await db.transaction().execute(async (trx) => {
      await trx
        .insertInto("project")
        .values({
          id: projectId,
          name: key,
          identifier,
          status: "Released",
          costTreatment,
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("projectState")
        .values({
          id: stateId,
          // States are company-wide: one per test project, none the default.
          name: `Todo ${projectId}`,
          group: "Unstarted",
          color: "#000000",
          sortOrder: 0,
          isDefault: false,
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("projectElement")
        .values([
          {
            id: `${projectId}-root`,
            projectId,
            readableId: `${identifier}-1`,
            sequence: 1,
            type: "Task",
            name: "Engineering",
            isBilling: true,
            stateId,
            companyId,
            createdBy: USER
          },
          {
            id: `${projectId}-child`,
            projectId,
            parentId: `${projectId}-root`,
            readableId: `${identifier}-2`,
            sequence: 2,
            type: "Task",
            name: "Analysis",
            isBilling: false,
            stateId,
            companyId,
            createdBy: USER
          }
        ])
        .execute();
    });
    return {
      projectId,
      rootId: `${projectId}-root`,
      childId: `${projectId}-child`
    };
  };

  /** A Monthly / Calendar / Arrears contract with one billing line on the
   *  element, from 2026-01-01. Active unless `status` says otherwise. The
   *  revenue method is Right to Invoice unless `revenueMethod` says otherwise. */
  const addContract = async (input: {
    key: string;
    projectId: string;
    projectElementId: string;
    status?: "Draft" | "Active";
    billingMethod?: "Fixed" | "Time & Materials" | "Cost Plus";
    revenueMethod?: "Right to Invoice" | "Percent Complete";
    materialHandlingPercent?: number | null;
    fundedAmount?: number | null;
    ceilingAmount?: number | null;
  }) => {
    const contractId = `${companyId}-${input.key}`;
    const lineId = `${contractId}-line`;
    const billingMethod = input.billingMethod ?? "Time & Materials";
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("customerContract")
        .values({
          id: contractId,
          customerContractId: `CON-${input.key}`,
          name: input.key,
          customerId,
          status: input.status ?? "Active",
          closeDate: "2026-01-01",
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          billingFrequency: "Month",
          billingAlignment: "Calendar",
          billingTiming: "Arrears",
          currencyCode: "USD",
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("customerContractLine")
        .values({
          id: lineId,
          customerContractId: contractId,
          revenueType: "One-time",
          itemId,
          description: "Engineering T&M",
          quantity: 1,
          rate: 0,
          startDate: "2026-01-01",
          billingMethod,
          revenueMethod: input.revenueMethod ?? "Right to Invoice",
          materialHandlingPercent:
            input.materialHandlingPercent === undefined
              ? 0.1
              : input.materialHandlingPercent,
          feePercent: billingMethod === "Cost Plus" ? 0.08 : null,
          fundedAmount: input.fundedAmount ?? null,
          ceilingAmount: input.ceilingAmount ?? null,
          projectId: input.projectId,
          projectElementId: input.projectElementId,
          companyId,
          createdBy: USER
        })
        .execute();
    });
    return { contractId, lineId };
  };

  /** A FIFO bought item with `quantity` units on hand at the fixture's
   *  location, in one cost layer at `unitCost`, for a test that posts a real
   *  Project Issue. */
  const addStockedItem = async (
    key: string,
    { quantity, unitCost }: { quantity: number; unitCost: number }
  ) => {
    const stockedItemId = `${prefix}-item-${key}`;
    await seedBatch({ db }, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: stockedItemId,
          readableId: `${prefix}-${key}`,
          name: `Part ${key}`,
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        })
        .execute();
      // An item insert may already have created its cost row.
      await trx
        .deleteFrom("itemCost")
        .where("itemId", "=", stockedItemId)
        .execute();
      await trx
        .insertInto("itemCost")
        .values({
          itemId: stockedItemId,
          costingMethod: "FIFO",
          unitCost,
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          postingDate: "2026-01-01",
          entryType: "Positive Adjmt.",
          itemId: stockedItemId,
          locationId,
          quantity,
          companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("costLedger")
        .values({
          itemLedgerType: "Positive Adjmt.",
          costLedgerType: "Direct Cost",
          adjustment: false,
          itemId: stockedItemId,
          quantity,
          cost: quantity * unitCost,
          remainingQuantity: quantity,
          postingDate: "2026-01-01",
          companyId
        })
        .execute();
    });
    return stockedItemId;
  };

  /** Writes ledger rows through `insertProjectLedgerRows`, as posting does. */
  const post = async (
    rows: {
      projectId: string;
      projectElementId: string;
      costType: CostType;
      amount: number;
      quantity?: number | null;
      postingDate?: string;
      laborCategoryId?: string | null;
      reversalOfId?: string | null;
      documentType?: string;
      journalLineId?: string | null;
      unallowable?: boolean;
    }[]
  ) =>
    db.transaction().execute((trx) =>
      insertProjectLedgerRows(trx, {
        companyId,
        userId: USER,
        rows: rows.map((row, index) =>
          buildProjectLedgerRow({
            companyId,
            projectId: row.projectId,
            projectElementId: row.projectElementId,
            postingDate: row.postingDate ?? "2026-02-10",
            costType: row.costType,
            documentType: row.documentType ?? "Test",
            documentId: `${prefix}-doc-${index}`,
            laborCategoryId: row.laborCategoryId ?? null,
            quantity: row.quantity ?? null,
            amount: row.amount,
            reversalOfId: row.reversalOfId ?? null,
            journalLineId: row.journalLineId ?? null,
            unallowable: row.unallowable ?? false,
            createdBy: USER
          })
        )
      })
    );

  const items = (projectId: string) =>
    db
      .selectFrom("projectBillableItem")
      .selectAll()
      .where("projectId", "=", projectId)
      .where("companyId", "=", companyId)
      .orderBy("createdAt")
      .orderBy("amount", "desc")
      .orderBy("id")
      .execute();

  return {
    db,
    ctx,
    service,
    companyId,
    customerId,
    itemId,
    locationId,
    laborCategoryId,
    userId: USER,
    account,
    addAccounting,
    addJournalLines,
    addProject,
    addContract,
    addStockedItem,
    post,
    items
  };
}

export type BillingCompany = Awaited<ReturnType<typeof createBillingCompany>>;
