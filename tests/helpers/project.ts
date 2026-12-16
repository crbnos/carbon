// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A scratch company for the project posting regressions: accounts and
// account defaults, an open accounting period, the Project, ProjectElement and
// Employee dimensions, a labor category, and one Released Expense project with
// its states and one chargeable element. Ported from
// `packages/server-functions/src/lib/project-posting-test-fixture.ts`.

import type { Database } from "@carbon/database";
import {
  insertCompany,
  newCompany,
  USER,
  locationOf,
  seedBatch
} from "./company";
import type { Db } from "./database";
import { systemServiceOf } from "./handles";

export { USER as PROJECT_TEST_USER };

const ACCOUNTS = {
  misc: "Expense",
  "project-expense": "Expense",
  "project-wip": "Asset",
  "labor-absorption": "Expense",
  "overhead-absorption": "Expense",
  wip: "Asset",
  inventory: "Asset",
  indirect: "Expense",
  "adjustment-variance": "Expense",
  grni: "Liability",
  payables: "Liability",
  ppv: "Expense",
  cip: "Asset",
  machinery: "Asset"
} as const;

export async function createProjectCompany(
  db: Db,
  options: {
    costTreatment?: Database["public"]["Enums"]["projectCostTreatment"];
  } = {}
) {
  const company = newCompany();
  const { prefix, companyId, groupId, account } = company;
  const projectId = `${prefix}-project`;
  const elementId = `${prefix}-element`;
  const laborCategoryId = `${prefix}-labor`;
  const state = (name: string) => `${prefix}-state-${name}`;
  const dimension = (entityType: string) => `${prefix}-dim-${entityType}`;

  await seedBatch({ db }, async (trx) => {
    await insertCompany(trx, company, {
      accounts: ACCOUNTS,
      defaults: {
        otherwise: "misc",
        workInProgressAccount: "wip",
        rawMaterialsAccount: "inventory",
        finishedGoodsAccount: "inventory",
        indirectCostAccount: "indirect",
        inventoryAdjustmentVarianceAccount: "adjustment-variance",
        laborAbsorptionAccount: "labor-absorption",
        overheadAbsorptionAccount: "overhead-absorption",
        goodsReceivedNotInvoicedAccount: "grni",
        payablesAccount: "payables",
        purchaseVarianceAccount: "ppv",
        projectExpenseAccount: "project-expense",
        projectWorkInProgressAccount: "project-wip"
      },
      // Every journal posts as Posted. A test of a company before its cutover
      // sets the date back to null.
      cutover: "2000-01-01",
      period: { startDate: "2000-01-01", endDate: "2099-12-31" },
      sequences: { journalEntry: "JE-" }
    });
    await trx
      .insertInto("unitOfMeasure")
      .values({ code: "EA", name: "Each", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("dimension")
      .values(
        (["Project", "ProjectElement", "Employee"] as const).map(
          (entityType) => ({
            id: dimension(entityType),
            name: entityType,
            entityType,
            companyGroupId: groupId,
            createdBy: USER
          })
        )
      )
      .execute();
    await trx
      .insertInto("laborCategory")
      .values({
        id: laborCategoryId,
        name: "Engineer",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("laborCategoryRate")
      .values({
        laborCategoryId,
        effectiveFrom: "2026-01-01",
        costRate: 85,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("project")
      .values({
        id: projectId,
        name: "Test project",
        identifier: "TP",
        status: "Released",
        costTreatment: options.costTreatment ?? "Expense",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("projectState")
      .values(
        (
          [
            ["todo", "Todo", "Unstarted"],
            ["doing", "In Progress", "Started"],
            ["done", "Done", "Completed"]
          ] as const
        ).map(([key, name, group], index) => ({
          id: state(key),
          name,
          group,
          color: "#000000",
          sortOrder: index,
          isDefault: true,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("projectElement")
      .values({
        id: elementId,
        projectId,
        readableId: "TP-1",
        sequence: 1,
        type: "Task",
        name: "Design",
        stateId: state("todo"),
        companyId,
        createdBy: USER
      })
      .execute();
  });

  // The handles a posting runs on as the system: pass `handlesOf(f.ctx)` to
  // `invokePosting`. `service` is the same caller as a `ServiceContext`, for
  // a building block or operation called directly.
  const ctx = { db, companyId, userId: USER, companyGroupId: groupId };
  const service = systemServiceOf(ctx, groupId);

  return {
    db,
    ctx,
    service,
    prefix,
    account,
    state,
    dimension,
    companyId,
    groupId,
    projectId,
    elementId,
    laborCategoryId,
    /** A capital asset for a Capitalize project: a CIP class (asset account
     *  `cip`) and an in-service class (`machinery`), and one asset in
     *  `status`. The asset is the project's own asset, or the fixture
     *  element's when `finalAssetElement` is set (the element becomes a final
     *  asset). An Active asset sits in the in-service class. */
    async addCapitalAsset(args: {
      status: "Under Construction" | "Active";
      finalAssetElement?: boolean;
      acquisitionCost?: number;
    }) {
      const cipClassId = `${prefix}-class-cip`;
      const classId = `${prefix}-class-machinery`;
      const fixedAssetId = `${prefix}-asset-${crypto.randomUUID().slice(0, 8)}`;
      await seedBatch({ db }, async (trx) => {
        const accountColumns = {
          accumulatedDepreciationAccountId: account("misc"),
          depreciationExpenseAccountId: account("misc"),
          writeOffAccountId: account("misc"),
          writeDownAccountId: account("misc"),
          lossOnDisposalAccountId: account("misc"),
          gainOnDisposalAccountId: account("misc")
        };
        await trx
          .insertInto("fixedAssetClass")
          .values([
            {
              id: cipClassId,
              name: "Construction in Progress",
              isConstructionInProgress: true,
              assetAccountId: account("cip"),
              ...accountColumns,
              companyId,
              createdBy: USER
            },
            {
              id: classId,
              name: "Machinery",
              assetAccountId: account("machinery"),
              ...accountColumns,
              companyId,
              createdBy: USER
            }
          ])
          .onConflict((oc) => oc.doNothing())
          .execute();
        await trx
          .insertInto("sequence")
          .values(
            (["fixedAsset", "fixedAssetTransfer"] as const).map((table) => ({
              table,
              name: table,
              prefix: table === "fixedAsset" ? "FA" : "FAT",
              companyId
            }))
          )
          .onConflict((oc) => oc.doNothing())
          .execute();
        await trx
          .insertInto("fixedAsset")
          .values({
            id: fixedAssetId,
            fixedAssetId,
            name: "Test asset",
            fixedAssetClassId: args.status === "Active" ? classId : cipClassId,
            status: args.status,
            acquisitionCost: args.acquisitionCost ?? 0,
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .updateTable("project")
          .set({
            costTreatment: "Capitalize",
            fixedAssetClassId: cipClassId,
            ...(args.finalAssetElement ? {} : { fixedAssetId })
          })
          .where("id", "=", projectId)
          .where("companyId", "=", companyId)
          .execute();
        if (args.finalAssetElement) {
          await trx
            .updateTable("projectElement")
            .set({ isFinalAsset: true, fixedAssetId })
            .where("id", "=", elementId)
            .where("companyId", "=", companyId)
            .execute();
        }
      });
      return { fixedAssetId, cipClassId, classId };
    },
    /** A location and a FIFO bought item with `quantity` units on hand in
     *  one cost layer at `unitCost`. */
    async addStockedItem(
      key: string,
      { quantity, unitCost }: { quantity: number; unitCost: number }
    ) {
      const locationId = `${prefix}-location-${key}`;
      const itemId = `${prefix}-item-${key}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("location")
          .values(locationOf({ companyId }, locationId, `Plant ${key}`))
          .execute();
        await trx
          .insertInto("item")
          .values({
            id: itemId,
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
        await trx.deleteFrom("itemCost").where("itemId", "=", itemId).execute();
        await trx
          .insertInto("itemCost")
          .values({
            itemId,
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
            itemId,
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
            itemId,
            quantity,
            cost: quantity * unitCost,
            remainingQuantity: quantity,
            postingDate: "2026-01-01",
            companyId
          })
          .execute();
      });
      return { locationId, itemId };
    },
    /** Turns on project stock for the fixture's project (Projects Phase 2a). */
    async enableProjectStock() {
      await db
        .updateTable("project")
        .set({ projectStock: true })
        .where("id", "=", projectId)
        .where("companyId", "=", companyId)
        .execute();
    },
    /** `quantity` units of an item in one stock stripe: a Positive Adjmt.
     *  item ledger row and a cost layer at `unitCost`, both with `projectId`
     *  (null = common), in `storageUnitId` (null = no bin). Returns both ids. */
    async addStripeStock(args: {
      itemId: string;
      locationId: string;
      projectId: string | null;
      quantity: number;
      unitCost: number;
      storageUnitId?: string | null;
      postingDate?: string;
    }) {
      const postingDate = args.postingDate ?? "2026-01-01";
      return seedBatch({ db }, async (trx) => {
        const ledger = await trx
          .insertInto("itemLedger")
          .values({
            postingDate,
            entryType: "Positive Adjmt.",
            itemId: args.itemId,
            locationId: args.locationId,
            storageUnitId: args.storageUnitId ?? null,
            projectId: args.projectId,
            quantity: args.quantity,
            companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        const layer = await trx
          .insertInto("costLedger")
          .values({
            itemLedgerType: "Positive Adjmt.",
            costLedgerType: "Direct Cost",
            adjustment: false,
            itemId: args.itemId,
            quantity: args.quantity,
            cost: args.quantity * args.unitCost,
            remainingQuantity: args.quantity,
            postingDate,
            projectId: args.projectId,
            companyId
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        return { itemLedgerId: ledger.id, costLedgerId: layer.id };
      });
    },
    /** A consume-to-project job on the fixture's project and element: one
     *  make method, one operation at a work center (labor 50.00 per hour),
     *  and one Pull from Inventory material of `materialItemId` needing
     *  `quantityPerParent` per unit for `jobQuantity` units. */
    async addConsumeToProjectJob(
      key: string,
      args: {
        locationId: string;
        materialItemId: string;
        quantityPerParent: number;
        jobQuantity: number;
        /** false: an ordinary job with no charge number. */
        consumeToProject?: boolean;
      }
    ) {
      const consumeToProject = args.consumeToProject ?? true;
      const jobId = `${prefix}-job-${key}`;
      const makeMethodId = `${prefix}-jmm-${key}`;
      const operationId = `${prefix}-op-${key}`;
      const materialId = `${prefix}-mat-${key}`;
      const workCenterId = `${prefix}-wc-${key}`;
      const finishedItemId = `${prefix}-fg-${key}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("item")
          .values({
            id: finishedItemId,
            readableId: `${prefix}-FG-${key}`,
            name: `Assembly ${key}`,
            type: "Part",
            itemTrackingType: "Inventory",
            replenishmentSystem: "Make",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("process")
          .values({
            id: `${prefix}-process-${key}`,
            name: `Assemble ${key}`,
            defaultStandardFactor: "Hours/Piece",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("workCenter")
          .values({
            id: workCenterId,
            name: `Bench ${key}`,
            laborRate: 50,
            machineRate: 0,
            overheadRate: 0,
            locationId: args.locationId,
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("job")
          .values({
            id: jobId,
            jobId: `${prefix}-J-${key}`,
            itemId: finishedItemId,
            quantity: args.jobQuantity,
            unitOfMeasureCode: "EA",
            locationId: args.locationId,
            projectId: consumeToProject ? projectId : null,
            projectElementId: consumeToProject ? elementId : null,
            consumeToProject,
            companyId,
            createdBy: USER
          })
          .execute();
        // The job insert may already have created its make method.
        await trx
          .deleteFrom("jobMakeMethod")
          .where("jobId", "=", jobId)
          .execute();
        await trx
          .insertInto("jobMakeMethod")
          .values({
            id: makeMethodId,
            jobId,
            itemId: finishedItemId,
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("jobOperation")
          .values({
            id: operationId,
            jobId,
            jobMakeMethodId: makeMethodId,
            processId: `${prefix}-process-${key}`,
            workCenterId,
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("jobMaterial")
          .values({
            id: materialId,
            jobId,
            jobMakeMethodId: makeMethodId,
            jobOperationId: operationId,
            itemId: args.materialItemId,
            itemType: "Part",
            methodType: "Pull from Inventory",
            description: "Material",
            quantity: args.quantityPerParent,
            estimatedQuantity: args.quantityPerParent * args.jobQuantity,
            defaultStorageUnit: false,
            companyId,
            createdBy: USER
          })
          .execute();
      });
      return {
        jobId,
        makeMethodId,
        operationId,
        materialId,
        workCenterId,
        finishedItemId
      };
    },
    /** A planning group at `locationId` (Projects Phase 3) whose members are
     *  new Released Expense projects with project stock, in the given order
     *  and priority. Returns the group id and each member's project id. */
    async addPlanningGroup(args: {
      locationId: string;
      members: { key: string; identifier: string; priority?: number }[];
      excessRule?: Database["public"]["Enums"]["planningGroupExcessRule"];
    }) {
      const planningGroupId = `${prefix}-plg-${crypto.randomUUID().slice(0, 8)}`;
      const projectIds = Object.fromEntries(
        args.members.map((member) => [
          member.key,
          `${prefix}-member-${member.key}`
        ])
      );
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("planningGroup")
          .values({
            id: planningGroupId,
            name: planningGroupId,
            locationId: args.locationId,
            excessRule: args.excessRule ?? "Common Stock",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("project")
          .values(
            args.members.map((member, index) => ({
              id: projectIds[member.key]!,
              name: `Member ${member.key}`,
              identifier: member.identifier,
              status: "Released" as const,
              costTreatment: "Expense" as const,
              projectStock: true,
              planningGroupId,
              planningPriority: member.priority ?? (index + 1) * 10,
              companyId,
              createdBy: USER
            }))
          )
          .execute();
      });
      return { planningGroupId, projectIds };
    },
    /** A current Soft peg of `quantity` units of a supply for a member. */
    async addPeg(args: {
      planningGroupId: string;
      itemId: string;
      locationId: string;
      supplyType: Database["public"]["Enums"]["projectPegSupplyType"];
      supplyId: string;
      projectId: string;
      quantity: number;
      needDate: string;
    }) {
      return db
        .insertInto("projectPeg")
        .values({
          planningGroupId: args.planningGroupId,
          itemId: args.itemId,
          locationId: args.locationId,
          supplyType: args.supplyType,
          supplyId: args.supplyId,
          projectId: args.projectId,
          demandSourceType: "Project Material",
          demandSourceId: `${args.projectId}-demand`,
          quantity: args.quantity,
          needDate: args.needDate,
          state: "Soft",
          companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    },
    /** An item with no stock (`Non-Inventory` for a purchased service). */
    async addItem(
      key: string,
      {
        itemTrackingType
      }: {
        itemTrackingType: Database["public"]["Enums"]["itemTrackingType"];
      }
    ) {
      const itemId = `${prefix}-item-${key}`;
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("item")
          .values({
            id: itemId,
            readableId: `${prefix}-${key}`,
            name: `Item ${key}`,
            type: "Part",
            itemTrackingType,
            replenishmentSystem: "Buy",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx.deleteFrom("itemCost").where("itemId", "=", itemId).execute();
        await trx
          .insertInto("itemCost")
          .values({
            itemId,
            costingMethod: "FIFO",
            unitCost: 0,
            companyId,
            createdBy: USER
          })
          .execute();
      });
      return { itemId };
    },
    /** A supplier and a To Receive purchase order with one line per entry.
     *  `charged` lines carry the fixture's project and element. */
    async addPurchaseOrder(
      key: string,
      args: {
        locationId: string;
        lines: {
          itemId: string;
          quantity: number;
          unitPrice: number;
          charged?: boolean;
          /** a PO line made for a planning group (no project) */
          planningGroupId?: string;
        }[];
      }
    ) {
      const supplierId = `${prefix}-supplier-${key}`;
      const purchaseOrderId = `${prefix}-po-${key}`;
      const lineIds = args.lines.map(
        (_, index) => `${prefix}-pol-${key}-${index}`
      );
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("supplier")
          .values({ id: supplierId, name: `Supplier ${key}`, companyId })
          .execute();
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ supplierId, companyId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseOrder")
          .values({
            id: purchaseOrderId,
            purchaseOrderId: `${prefix}-PO-${key}`,
            status: "To Receive",
            supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: "USD",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("purchaseOrderDelivery")
          .values({ id: purchaseOrderId, companyId })
          .onConflict((oc) => oc.doNothing())
          .execute();
        if (args.lines.length === 0) return;
        await trx
          .insertInto("purchaseOrderLine")
          .values(
            args.lines.map((line, index) => ({
              id: lineIds[index]!,
              purchaseOrderId,
              purchaseOrderLineType: "Part" as const,
              itemId: line.itemId,
              purchaseQuantity: line.quantity,
              supplierUnitPrice: line.unitPrice,
              locationId: args.locationId,
              projectId: line.charged ? projectId : null,
              projectElementId: line.charged ? elementId : null,
              planningGroupId: line.planningGroupId ?? null,
              companyId,
              createdBy: USER
            }))
          )
          .execute();
      });
      return { supplierId, purchaseOrderId, lineIds };
    },
    /** A Draft receipt of `quantities[i]` units of each line of `po`. */
    async addReceipt(
      key: string,
      args: {
        locationId: string;
        purchaseOrderId: string;
        supplierId: string;
        lines: {
          lineId: string;
          itemId: string;
          quantity: number;
          unitPrice: number;
        }[];
      }
    ) {
      const receiptId = `${prefix}-receipt-${key}`;
      const receiptLineIds = args.lines.map(
        (_, index) => `${prefix}-rl-${key}-${index}`
      );
      await seedBatch({ db }, async (trx) => {
        await trx
          .insertInto("receipt")
          .values({
            id: receiptId,
            receiptId: `${prefix}-R-${key}`,
            sourceDocument: "Purchase Order",
            sourceDocumentId: args.purchaseOrderId,
            supplierId: args.supplierId,
            locationId: args.locationId,
            status: "Draft",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("receiptLine")
          .values(
            args.lines.map((line, index) => ({
              id: receiptLineIds[index]!,
              receiptId,
              lineId: line.lineId,
              itemId: line.itemId,
              orderQuantity: line.quantity,
              receivedQuantity: line.quantity,
              unitOfMeasure: "EA",
              unitPrice: line.unitPrice,
              locationId: args.locationId,
              companyId,
              createdBy: USER
            }))
          )
          .execute();
      });
      return { receiptId, receiptLineIds };
    },
    /** A Draft purchase invoice of `supplierId` with one line per entry.
     *  `charged` lines carry the fixture's project and element. */
    async addPurchaseInvoice(
      key: string,
      args: {
        supplierId: string;
        lines: {
          invoiceLineType: Database["public"]["Enums"]["payableLineType"];
          quantity: number;
          unitPrice: number;
          accountId?: string;
          itemId?: string;
          locationId?: string;
          purchaseOrderId?: string;
          purchaseOrderLineId?: string;
          charged?: boolean;
        }[];
      }
    ) {
      const invoiceId = `${prefix}-pi-${key}`;
      const lineIds = args.lines.map(
        (_, index) => `${prefix}-pil-${key}-${index}`
      );
      await seedBatch({ db }, async (trx) => {
        const interaction = await trx
          .insertInto("supplierInteraction")
          .values({ supplierId: args.supplierId, companyId })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("purchaseInvoice")
          .values({
            id: invoiceId,
            invoiceId: `${prefix}-PI-${key}`,
            status: "Draft",
            supplierId: args.supplierId,
            supplierInteractionId: interaction.id,
            currencyCode: "USD",
            dateIssued: "2026-10-01",
            companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("purchaseInvoiceDelivery")
          .values({ id: invoiceId, companyId })
          .onConflict((oc) => oc.doNothing())
          .execute();
        await trx
          .insertInto("purchaseInvoiceLine")
          .values(
            args.lines.map((line, index) => ({
              id: lineIds[index]!,
              invoiceId,
              invoiceLineType: line.invoiceLineType,
              quantity: line.quantity,
              supplierUnitPrice: line.unitPrice,
              accountId: line.accountId ?? null,
              itemId: line.itemId ?? null,
              locationId: line.locationId ?? null,
              purchaseOrderId: line.purchaseOrderId ?? null,
              purchaseOrderLineId: line.purchaseOrderLineId ?? null,
              projectId: line.charged ? projectId : null,
              projectElementId: line.charged ? elementId : null,
              companyId,
              createdBy: USER
            }))
          )
          .execute();
      });
      return { invoiceId, lineIds };
    }
  };
}

export type ProjectCompany = Awaited<ReturnType<typeof createProjectCompany>>;
