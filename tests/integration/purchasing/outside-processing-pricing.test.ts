// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// How outside processing lines are priced: at job release, one line at a
// time in the supplier's currency; by Reprice, one minimum for each process
// on an order; and what Move lines carries from one order to another.

import { Permissions } from "@carbon/database/access";
import { type callersOf, keyCaller } from "@tests/helpers/callers";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";
import { getJobSupplierCurrencies } from "~/modules/production/production.service";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import { getPurchaseOrderLines } from "~/modules/purchasing/purchasing.service";

const RELEASE = {
  "production.jobs": "all",
  "purchasing.purchaseOrders": "all"
} as const;

type Callers = ReturnType<typeof callersOf>;
type Editor = ReturnType<Callers["employee"]>;

const ORDERS = { "purchasing.purchaseOrders": "all" } as const;
const VIEW_ORDERS = { "purchasing.purchaseOrders": ["view"] } as const;

/**
 * An editor of purchase orders on a connection of its own: a locked edit holds
 * one connection for its lock and needs another.
 */
const lockedEditor = async (
  as: Callers,
  connect: (options?: { maxConnections?: number }) => Promise<Db>
) => as.employee(ORDERS, { pg: await connect({ maxConnections: 4 }) });

/**
 * A planner's grants: jobs, processes and, through Receipts, purchase orders,
 * but no Purchasing, so no supplier is visible to it.
 */
const PLANNER = Permissions.all(
  Permissions.Production.Jobs.View,
  Permissions.Resources.Processes.View,
  Permissions.Inventory.Receipts.View
);

type Cost = { quantity: number; unitCost: number; minimumCost: number };

/** A process the supplier does as outside work, with a purchase order sequence. */
async function outsideProcess(
  company: Company,
  supplierId = company.supplierId
) {
  const processId = `${company.prefix}-anodize-${supplierId}`;
  const supplierProcessId = await seed(company, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: `Anodize ${supplierId}`,
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "purchaseOrder",
        name: "Purchase Order",
        prefix: "PO-",
        companyId: company.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    const row = await trx
      .insertInto("supplierProcess")
      .values({
        supplierId,
        processId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  });
  return { processId, supplierProcessId };
}

/** A Planned job whose one operation is outside work of `process` at `cost`. */
async function outsideJob(
  company: Company,
  key: string,
  process: { processId: string; supplierProcessId: string },
  cost: Cost
) {
  const made = await createJob(company, key, cost.quantity);
  await seed(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Planned" })
      .where("id", "=", made.jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        processId: process.processId,
        operationType: "Outside Processing",
        operationSupplierProcessId: process.supplierProcessId,
        operationQuantity: cost.quantity,
        operationUnitCost: cost.unitCost,
        operationMinimumCost: cost.minimumCost
      })
      .where("id", "=", made.operationId)
      .execute();
  });
  return made;
}

/** A supplier that bills in EUR, at `rate` euros for one company dollar. */
async function euroSupplier(company: Company, rate: number) {
  const supplierId = `${company.prefix}-euro`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("exchangeRateOverride")
      .values({
        companyId: company.companyId,
        currencyCode: "EUR",
        rate,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplier")
      .values({
        id: supplierId,
        readableId: "EURO",
        name: supplierId,
        currencyCode: "EUR",
        companyId: company.companyId
      })
      .execute();
  });
  return supplierId;
}

const setEuroRate = (company: Company, rate: number) =>
  seed(company, (trx) =>
    trx
      .updateTable("exchangeRateOverride")
      .set({ rate })
      .where("companyId", "=", company.companyId)
      .where("currencyCode", "=", "EUR")
      .execute()
  );

/** A Draft order of the supplier that release did not make. */
async function draftOrder(
  company: Company,
  row: {
    supplierId?: string;
    purchaseOrderType: "Purchase" | "Outside Processing";
    currencyCode: string;
    exchangeRate?: number;
  }
) {
  const supplierId = row.supplierId ?? company.supplierId;
  return seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ companyId: company.companyId, supplierId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const order = await trx
      .insertInto("purchaseOrder")
      .values({
        purchaseOrderId: `PO-${row.purchaseOrderType}-${row.currencyCode}`,
        status: "Draft",
        supplierId,
        purchaseOrderType: row.purchaseOrderType,
        supplierInteractionId: interaction.id,
        currencyCode: row.currencyCode,
        exchangeRate: row.exchangeRate ?? 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return order.id;
  });
}

// Orders made before release set a currency have none: they are in the
// company's currency.
const noCurrency = (company: Company, ids: string[]) =>
  seed(company, (trx) =>
    trx
      .updateTable("purchaseOrder")
      .set({ currencyCode: null })
      .where("id", "in", ids)
      .execute()
  );

const linesOf = (company: Company) =>
  company.db
    .selectFrom("purchaseOrderLine")
    .select([
      "purchaseOrderId",
      "jobOperationId",
      "purchaseQuantity",
      "supplierUnitPrice",
      "unitPrice",
      "exchangeRate"
    ])
    .where("companyId", "=", company.companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .execute();

const jobStatusOf = async (company: Company, jobId: string) =>
  (
    await company.db
      .selectFrom("job")
      .select("status")
      .where("id", "=", jobId)
      .executeTakeFirstOrThrow()
  ).status;

describe("job release", () => {
  test("prices a line in the company currency as before: the operation's minimum when the job is below it", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 150
    });

    const data = (
      await production.releaseJobs(as.employee(RELEASE), {
        jobIds: [job.jobId]
      })
    ).unwrap();

    expect(data.released).toHaveLength(1);
    expect(await linesOf(company)).toEqual([
      expect.objectContaining({
        jobOperationId: job.operationId,
        purchaseQuantity: 10,
        supplierUnitPrice: 15,
        unitPrice: 15,
        exchangeRate: 1
      })
    ]);
  });

  test("converts the operation's cost to the supplier's currency", async ({
    as,
    company
  }) => {
    // 5.00 USD a part is 4.50 EUR at 0.9 euros for each dollar.
    const supplierId = await euroSupplier(company, 0.9);
    const process = await outsideProcess(company, supplierId);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });

    await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [job.jobId]
    });

    expect(await linesOf(company)).toEqual([
      expect.objectContaining({
        supplierUnitPrice: 4.5,
        unitPrice: 5,
        exchangeRate: 0.9
      })
    ]);
  });

  test("prices lines added to an existing order at that order's rate, not today's", async ({
    as,
    company
  }) => {
    const supplierId = await euroSupplier(company, 0.9);
    const process = await outsideProcess(company, supplierId);
    const cost = { quantity: 10, unitCost: 5, minimumCost: 0 };
    const first = await outsideJob(company, "1", process, cost);
    const second = await outsideJob(company, "2", process, cost);
    const released = await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [first.jobId]
    });
    const orderId = released.unwrap().purchaseOrdersBySupplierId[supplierId]!;
    await setEuroRate(company, 0.95);

    await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [second.jobId],
      purchaseOrdersBySupplierId: { [supplierId]: orderId }
    });

    expect(await linesOf(company)).toEqual([
      expect.objectContaining({
        jobOperationId: first.operationId,
        supplierUnitPrice: 4.5,
        exchangeRate: 0.9
      }),
      expect.objectContaining({
        jobOperationId: second.operationId,
        purchaseOrderId: orderId,
        supplierUnitPrice: 4.5,
        exchangeRate: 0.9
      })
    ]);
  });

  test("puts the lines on a new order when the chosen order is not for outside processing", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const orderId = await draftOrder(company, {
      purchaseOrderType: "Purchase",
      currencyCode: "USD"
    });

    const data = (
      await production.releaseJobs(as.employee(RELEASE), {
        jobIds: [job.jobId],
        purchaseOrdersBySupplierId: { [company.supplierId]: orderId }
      })
    ).unwrap();

    const [line] = await linesOf(company);
    expect(data.released).toEqual([{ jobId: job.jobId, readableId: "J-1" }]);
    expect(line?.purchaseOrderId).not.toBe(orderId);
    expect(data.purchaseOrdersBySupplierId).toEqual({
      [company.supplierId]: line?.purchaseOrderId
    });
  });

  test.for([
    {
      name: "not for outside processing",
      supplier: "company" as const,
      order: { purchaseOrderType: "Purchase" as const, currencyCode: "USD" },
      message: "PO-Purchase-USD is not an outside processing purchase order"
    },
    {
      name: "in another currency than the supplier's",
      supplier: "euro" as const,
      order: {
        purchaseOrderType: "Outside Processing" as const,
        currencyCode: "USD"
      },
      message: "PO-Outside Processing-USD is in USD, not EUR"
    }
  ])(
    "refuses an order $name before it releases the first job",
    async ({ supplier, order, message }, { as, company }) => {
      const supplierId =
        supplier === "euro"
          ? await euroSupplier(company, 0.9)
          : company.supplierId;
      const process = await outsideProcess(company, supplierId);
      const job = await outsideJob(company, "1", process, {
        quantity: 10,
        unitCost: 5,
        minimumCost: 0
      });
      const orderId = await draftOrder(company, { supplierId, ...order });

      const result = await production.releaseCheckedJobs(as.employee(RELEASE), {
        jobIds: [job.jobId],
        purchaseOrdersBySupplierId: { [supplierId]: orderId }
      });

      expect(result).toBeRefused({ category: "rule", message });
      expect(await jobStatusOf(company, job.jobId)).toBe("Planned");
      expect(await linesOf(company)).toEqual([]);
    }
  );

  test("offers an Outside Processing order with no currency to a supplier in the company's currency", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const orderId = await draftOrder(company, {
      purchaseOrderType: "Outside Processing",
      currencyCode: "USD"
    });
    await noCurrency(company, [orderId]);

    const readiness = await production.getJobReleaseReadiness(
      as.employee(RELEASE),
      { jobIds: [job.jobId] }
    );

    expect(readiness.unwrap()?.suppliers).toEqual([
      {
        supplierId: company.supplierId,
        draftPurchaseOrders: [
          { id: orderId, purchaseOrderId: "PO-Outside Processing-USD" }
        ]
      }
    ]);
  });

  test("offers a supplier's orders to a planner who cannot view suppliers", async ({
    as,
    company,
    client
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const orderId = await draftOrder(company, {
      purchaseOrderType: "Outside Processing",
      currencyCode: "USD"
    });
    const planner = await keyCaller(company, PLANNER);

    const readiness = await production.getJobReleaseReadiness(
      as.employee({ "production.jobs": ["view"] }, { caller: planner }),
      { jobIds: [job.jobId] }
    );
    // What the job Release dialog filters the supplier's orders by.
    const currencies = await getJobSupplierCurrencies(
      planner,
      client,
      job.jobId,
      company.companyId
    );

    expect(readiness.unwrap()?.suppliers).toEqual([
      {
        supplierId: company.supplierId,
        draftPurchaseOrders: [
          { id: orderId, purchaseOrderId: "PO-Outside Processing-USD" }
        ]
      }
    ]);
    expect(currencies.data).toEqual([
      { id: company.supplierId, currencyCode: null }
    ]);
  });

  test("names no supplier of another company's job", async ({
    company,
    otherCompany,
    client
  }) => {
    const process = await outsideProcess(otherCompany);
    const job = await outsideJob(otherCompany, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const planner = await keyCaller(company, PLANNER);

    const currencies = await getJobSupplierCurrencies(
      planner,
      client,
      job.jobId,
      company.companyId
    );

    expect(currencies).toMatchObject({ data: [], error: null });
  });

  test("adds lines to a chosen order with no currency, as one in the company's currency", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const orderId = await draftOrder(company, {
      purchaseOrderType: "Outside Processing",
      currencyCode: "USD"
    });
    await noCurrency(company, [orderId]);

    (
      await production.releaseCheckedJobs(as.employee(RELEASE), {
        jobIds: [job.jobId],
        purchaseOrdersBySupplierId: { [company.supplierId]: orderId }
      })
    ).unwrap();

    expect(await linesOf(company)).toEqual([
      expect.objectContaining({
        purchaseOrderId: orderId,
        jobOperationId: job.operationId,
        supplierUnitPrice: 5
      })
    ]);
  });

  test("asks for no choice when the supplier's only Draft order is not for outside processing", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    await draftOrder(company, {
      purchaseOrderType: "Purchase",
      currencyCode: "USD"
    });

    const data = (
      await production.releaseJobs(as.employee(RELEASE), {
        jobIds: [job.jobId]
      })
    ).unwrap();

    expect(data.released).toEqual([{ jobId: job.jobId, readableId: "J-1" }]);
  });
});

/** Releases the jobs onto one new order of the supplier; returns its id. */
async function releasedOrder(
  as: Callers,
  jobIds: string[],
  supplierId: string
) {
  const data = (
    await production.releaseJobs(as.employee(RELEASE), {
      jobIds
    })
  ).unwrap();
  return data.purchaseOrdersBySupplierId[supplierId]!;
}

const orderLinesOf = (company: Company, purchaseOrderId: string) =>
  company.db
    .selectFrom("purchaseOrderLine")
    .select([
      "id",
      "jobId",
      "jobOperationId",
      "purchaseQuantity",
      "supplierUnitPrice",
      "supplierTaxAmount",
      "sortOrder"
    ])
    .where("companyId", "=", company.companyId)
    .where("purchaseOrderId", "=", purchaseOrderId)
    .orderBy("sortOrder")
    .orderBy("jobId")
    .orderBy("id")
    .execute();

/** Runs the preview, then Reprice with the prices it showed. */
async function reprice(editor: Editor, purchaseOrderId: string) {
  const preview = await purchasing.getOutsideProcessingRepricing(editor, {
    purchaseOrderId
  });
  return purchasing.repriceOutsideProcessingLines(editor, {
    purchaseOrderId,
    lines: preview.unwrap().groups.flatMap((group) =>
      group.lines.map((line) => ({
        id: line.id,
        supplierUnitPrice: line.newUnitPrice
      }))
    )
  });
}

const setOrder = (
  company: Company,
  purchaseOrderId: string,
  row: { status?: "To Receive"; createdFromPlanning?: boolean }
) =>
  seed(company, (trx) =>
    trx
      .updateTable("purchaseOrder")
      .set(row)
      .where("id", "=", purchaseOrderId)
      .execute()
  );

// The supplier charges its minimum once for a batch of one process. Worked
// example: 5.00 a part with a 150.00 minimum. Jobs of 10, 5 and 5 parts each
// pay the minimum alone (15.00, 30.00 and 30.00 a part, 450.00); together
// they make a 100.00 batch, so the order pays 150.00: 7.50 a part.
describe("Reprice", () => {
  const anodizing = (quantity: number) => ({
    quantity,
    unitCost: 5,
    minimumCost: 150
  });

  test("charges one minimum for the lines of one process", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, anodizing(10)),
      await outsideJob(company, "2", process, anodizing(5)),
      await outsideJob(company, "3", process, anodizing(5))
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );
    expect(
      (await orderLinesOf(company, orderId)).map((l) => l.supplierUnitPrice)
    ).toEqual([15, 30, 30]);

    const preview = await purchasing.getOutsideProcessingRepricing(
      as.employee(VIEW_ORDERS),
      { purchaseOrderId: orderId }
    );
    expect(preview.unwrap().groups).toEqual([
      expect.objectContaining({
        processId: process.processId,
        baseTotal: 100,
        minimum: 150,
        total: 150
      })
    ]);

    const result = await reprice(editor, orderId);

    expect(result).toBeOk({ updated: 3 });
    const lines = await orderLinesOf(company, orderId);
    expect(lines.map((l) => [l.jobId, l.supplierUnitPrice])).toEqual(
      jobs.map((job) => [job.jobId, 7.5])
    );
    const { orderTotal } = await company.db
      .selectFrom("purchaseOrders")
      .select("orderTotal")
      .where("id", "=", orderId)
      .executeTakeFirstOrThrow();
    expect(orderTotal).toBe(150);
  });

  test("ends the planning origin of an order planning made", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, anodizing(10));
    const orderId = await releasedOrder(as, [job.jobId], company.supplierId);
    await setOrder(company, orderId, { createdFromPlanning: true });

    expect(await reprice(editor, orderId)).toBeOk({ updated: 1 });

    const { createdFromPlanning } = await company.db
      .selectFrom("purchaseOrder")
      .select("createdFromPlanning")
      .where("id", "=", orderId)
      .executeTakeFirstOrThrow();
    expect(createdFromPlanning).toBe(false);
  });

  test("charges each process its own minimum", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const anodize = await outsideProcess(company);
    const plate = await seed(company, async (trx) => {
      const processId = `${company.prefix}-plate`;
      await trx
        .insertInto("process")
        .values({
          id: processId,
          name: "Plate",
          defaultStandardFactor: "Hours/Piece",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      const row = await trx
        .insertInto("supplierProcess")
        .values({
          supplierId: company.supplierId,
          processId,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { processId, supplierProcessId: row.id };
    });
    const jobs = [
      await outsideJob(company, "1", anodize, anodizing(10)),
      await outsideJob(company, "2", plate, {
        quantity: 10,
        unitCost: 2,
        minimumCost: 40
      })
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );

    expect(await reprice(editor, orderId)).toBeOk({ updated: 2 });

    // Each line is alone in its process, so each keeps its own minimum.
    expect(
      (await orderLinesOf(company, orderId)).map((l) => l.supplierUnitPrice)
    ).toEqual([15, 4]);
  });

  test("keeps the price of a line that is not outside processing", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, anodizing(10));
    const orderId = await releasedOrder(as, [job.jobId], company.supplierId);
    await seed(company, (trx) =>
      trx
        .insertInto("purchaseOrderLine")
        .values({
          purchaseOrderId: orderId,
          purchaseOrderLineType: "Part",
          itemId: company.partId,
          purchaseQuantity: 2,
          supplierUnitPrice: 12.34,
          exchangeRate: 1,
          conversionFactor: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    expect(await reprice(editor, orderId)).toBeOk({ updated: 1 });

    expect(
      (await orderLinesOf(company, orderId)).map((l) => [
        l.jobOperationId,
        l.supplierUnitPrice
      ])
    ).toEqual(
      expect.arrayContaining([
        [job.operationId, 15],
        [null, 12.34]
      ])
    );
  });

  test("restates the tax amount of a coded line and keeps an uncoded line's", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, anodizing(10)),
      await outsideJob(company, "2", process, anodizing(10))
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );
    const [coded, uncoded] = await orderLinesOf(company, orderId);
    await seed(company, async (trx) => {
      await trx
        .insertInto("taxCode")
        .values({
          id: `${company.prefix}-vat`,
          name: "VAT",
          calculationType: "Normal",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("purchaseOrderLine")
        .set({
          taxCodeId: `${company.prefix}-vat`,
          taxPercent: 0.1,
          supplierTaxAmount: 15
        })
        .where("id", "=", coded!.id)
        .execute();
      await trx
        .updateTable("purchaseOrderLine")
        .set({ taxCodeId: null, taxPercent: 0, supplierTaxAmount: 3 })
        .where("id", "=", uncoded!.id)
        .execute();
    });

    // 20 parts make 100.00, below the 150.00 minimum: 7.50 a part, 75.00 a line.
    await reprice(editor, orderId);

    expect(
      (await orderLinesOf(company, orderId)).map((l) => [
        l.id,
        l.supplierUnitPrice,
        l.supplierTaxAmount
      ])
    ).toEqual([
      [coded!.id, 7.5, 7.5],
      [uncoded!.id, 7.5, 3]
    ]);
  });

  test("restates an uncoded line's tax amount from its tax percent, as the line form does", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, anodizing(10)),
      await outsideJob(company, "2", process, anodizing(10))
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );
    const [line] = await orderLinesOf(company, orderId);
    // 10% of the released 15.00 a part: 15.00 on 10 parts.
    await seed(company, (trx) =>
      trx
        .updateTable("purchaseOrderLine")
        .set({ taxCodeId: null, taxPercent: 0.1, supplierTaxAmount: 15 })
        .where("id", "=", line!.id)
        .execute()
    );

    // 7.50 a part: 10% of 75.00 is 7.50.
    await reprice(editor, orderId);

    const repriced = (await orderLinesOf(company, orderId)).find(
      (l) => l.id === line!.id
    );
    expect([repriced?.supplierUnitPrice, repriced?.supplierTaxAmount]).toEqual([
      7.5, 7.5
    ]);
  });

  test("restates a coded line's tax on an order with no currency, in the company's currency", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, anodizing(10)),
      await outsideJob(company, "2", process, anodizing(10))
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );
    const [line] = await orderLinesOf(company, orderId);
    await seed(company, async (trx) => {
      await trx
        .insertInto("taxCode")
        .values({
          id: `${company.prefix}-vat`,
          name: "VAT",
          calculationType: "Normal",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("purchaseOrderLine")
        .set({
          taxCodeId: `${company.prefix}-vat`,
          taxPercent: 0.1,
          supplierTaxAmount: 15
        })
        .where("id", "=", line!.id)
        .execute();
    });
    await noCurrency(company, [orderId]);

    await reprice(editor, orderId);

    const repriced = (await orderLinesOf(company, orderId)).find(
      (l) => l.id === line!.id
    );
    expect([repriced?.supplierUnitPrice, repriced?.supplierTaxAmount]).toEqual([
      7.5, 7.5
    ]);
  });

  test("puts each line at the order's exchange rate, so its company-currency price is the operation's cost", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    // 5.00 USD a part is 4.50 EUR at the order's 0.9.
    const supplierId = await euroSupplier(company, 0.9);
    const process = await outsideProcess(company, supplierId);
    const job = await outsideJob(company, "1", process, {
      quantity: 10,
      unitCost: 5,
      minimumCost: 0
    });
    const orderId = await releasedOrder(as, [job.jobId], supplierId);
    // A line added on another day's rate keeps it: only a change of the
    // order's own rate moves its lines.
    await seed(company, (trx) =>
      trx
        .updateTable("purchaseOrderLine")
        .set({ exchangeRate: 0.95 })
        .where("purchaseOrderId", "=", orderId)
        .execute()
    );

    await reprice(editor, orderId);

    expect(await linesOf(company)).toEqual([
      expect.objectContaining({
        supplierUnitPrice: 4.5,
        exchangeRate: 0.9,
        unitPrice: 5
      })
    ]);
  });

  test("refuses an order the supplier has, and writes nothing", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, anodizing(10));
    const orderId = await releasedOrder(as, [job.jobId], company.supplierId);
    const [line] = await orderLinesOf(company, orderId);
    await setOrder(company, orderId, { status: "To Receive" });

    // Not the released 15.00, so a write would show.
    const result = await purchasing.repriceOutsideProcessingLines(editor, {
      purchaseOrderId: orderId,
      lines: [{ id: line!.id, supplierUnitPrice: 20 }]
    });

    expect(result).toBeRefused({
      category: "rule",
      message: expect.stringMatching(/is To Receive/)
    });
    expect(
      (await orderLinesOf(company, orderId)).map((l) => l.supplierUnitPrice)
    ).toEqual([15]);
  });

  test("refuses prices a cost change since the preview made stale, and writes nothing", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, anodizing(10)),
      await outsideJob(company, "2", process, anodizing(10))
    ];
    const orderId = await releasedOrder(
      as,
      jobs.map((job) => job.jobId),
      company.supplierId
    );
    const preview = await purchasing.getOutsideProcessingRepricing(editor, {
      purchaseOrderId: orderId
    });
    await seed(company, (trx) =>
      trx
        .updateTable("jobOperation")
        .set({ operationUnitCost: 6 })
        .where("id", "=", jobs[0]!.operationId)
        .execute()
    );

    const result = await purchasing.repriceOutsideProcessingLines(editor, {
      purchaseOrderId: orderId,
      lines: preview.unwrap().groups[0]!.lines.map((line) => ({
        id: line.id,
        supplierUnitPrice: line.newUnitPrice
      }))
    });

    expect(result).toBeRefused({
      category: "conflict",
      message: "Prices changed since the preview. Open Reprice again."
    });
    expect(
      (await orderLinesOf(company, orderId)).map((l) => l.supplierUnitPrice)
    ).toEqual([15, 15]);
  });

  test("refuses a caller who may only view purchase orders", async ({
    as,
    company
  }) => {
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, anodizing(10));
    const orderId = await releasedOrder(as, [job.jobId], company.supplierId);
    const [line] = await orderLinesOf(company, orderId);

    const result = await purchasing.repriceOutsideProcessingLines(
      as.employee(VIEW_ORDERS),
      {
        purchaseOrderId: orderId,
        lines: [{ id: line!.id, supplierUnitPrice: 15 }]
      }
    );

    expect(result).toBeRefused({ category: "forbidden" });
  });
});

describe("Move lines", () => {
  const cost = { quantity: 10, unitCost: 5, minimumCost: 150 };

  /** Two orders of the supplier: three lines on the first, one on the second. */
  async function twoOrders(as: Callers, company: Company) {
    const process = await outsideProcess(company);
    const jobs = [
      await outsideJob(company, "1", process, cost),
      await outsideJob(company, "2", process, cost),
      await outsideJob(company, "3", process, cost),
      await outsideJob(company, "4", process, cost)
    ];
    const source = await releasedOrder(
      as,
      jobs.slice(0, 3).map((job) => job.jobId),
      company.supplierId
    );
    const data = (
      await production.releaseJobs(as.employee(RELEASE), {
        jobIds: [jobs[3]!.jobId],
        purchaseOrdersBySupplierId: { [company.supplierId]: "new" }
      })
    ).unwrap();
    const target = data.purchaseOrdersBySupplierId[company.supplierId]!;
    return { jobs, source, target };
  }

  test("names the job of each line it can move, so one part's lines can be told apart", async ({
    as,
    company
  }) => {
    const { source } = await twoOrders(as, company);
    const lines = await orderLinesOf(company, source);

    const targets = await purchasing.getOutsideProcessingMoveTargets(
      as.employee(VIEW_ORDERS),
      { purchaseOrderId: source }
    );

    const { lines: named } = targets.unwrap();
    expect(named.map((line) => line.id).toSorted()).toEqual(
      lines.map((line) => line.id).toSorted()
    );
    expect(named.map((line) => line.jobReadableId).toSorted()).toEqual([
      "J-1",
      "J-2",
      "J-3"
    ]);
  });

  test("moves lines after the target's own, with their jobs and prices", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source, target } = await twoOrders(as, company);
    const [first, second, third] = await orderLinesOf(company, source);
    const [own] = await orderLinesOf(company, target);
    // Release leaves every line at the default sort order: number them, so
    // the order the move keeps is the source's, not the ids'.
    for (const [index, line] of [first, second, third].entries()) {
      await company.db
        .updateTable("purchaseOrderLine")
        .set({ sortOrder: index + 1 })
        .where("companyId", "=", company.companyId)
        .where("id", "=", line!.id)
        .execute();
    }
    await setOrder(company, source, { createdFromPlanning: true });
    await setOrder(company, target, { createdFromPlanning: true });

    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [second!.id, first!.id],
      targetPurchaseOrderId: target
    });

    expect(result.unwrap()).toMatchObject({
      purchaseOrderId: target,
      moved: 2
    });
    expect(
      (await orderLinesOf(company, target)).map((l) => [
        l.id,
        l.jobId,
        l.supplierUnitPrice
      ])
    ).toEqual([
      [own!.id, own!.jobId, 15],
      [first!.id, first!.jobId, 15],
      [second!.id, second!.jobId, 15]
    ]);
    expect((await orderLinesOf(company, source)).map((l) => l.id)).toEqual([
      third!.id
    ]);
    const planning = await company.db
      .selectFrom("purchaseOrder")
      .select("createdFromPlanning")
      .where("id", "in", [source, target])
      .execute();
    expect(planning).toEqual([
      { createdFromPlanning: false },
      { createdFromPlanning: false }
    ]);
  });

  // The order's own job is the job it was made for; the lines moved onto it
  // came from other jobs, and the order page shows each line's own.
  test("names the job of each line on the order the lines moved to", async ({
    as,
    client,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source, target } = await twoOrders(as, company);
    const lines = await orderLinesOf(company, source);
    (
      await purchasing.movePurchaseOrderLines(editor, {
        purchaseOrderId: source,
        lineIds: lines.map((line) => line.id),
        targetPurchaseOrderId: target
      })
    ).unwrap();

    const { data, error } = await getPurchaseOrderLines(client, target);

    expect(error).toBeNull();
    expect((data ?? []).map((line) => line.jobReadableId).toSorted()).toEqual([
      "J-1",
      "J-2",
      "J-3",
      "J-4"
    ]);
  });

  test("moves lines to a new Draft order made from the first", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source, jobs } = await twoOrders(as, company);
    const [, second] = await orderLinesOf(company, source);

    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [second!.id]
    });

    const created = await company.db
      .selectFrom("purchaseOrder")
      .select([
        "status",
        "purchaseOrderType",
        "supplierId",
        "currencyCode",
        "exchangeRate",
        "jobId"
      ])
      .where("id", "=", result.unwrap().purchaseOrderId)
      .executeTakeFirstOrThrow();
    expect(created).toEqual({
      status: "Draft",
      purchaseOrderType: "Outside Processing",
      supplierId: company.supplierId,
      currencyCode: "USD",
      exchangeRate: 1,
      jobId: jobs[1]!.jobId
    });
    expect(
      (await orderLinesOf(company, result.unwrap().purchaseOrderId)).map(
        (l) => l.id
      )
    ).toEqual([second!.id]);
  });

  test("keeps the emptied order as a Draft", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const process = await outsideProcess(company);
    const job = await outsideJob(company, "1", process, cost);
    const source = await releasedOrder(as, [job.jobId], company.supplierId);
    const [line] = await orderLinesOf(company, source);

    await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [line!.id]
    });

    const { status } = await company.db
      .selectFrom("purchaseOrder")
      .select("status")
      .where("id", "=", source)
      .executeTakeFirstOrThrow();
    expect(status).toBe("Draft");
    expect(await orderLinesOf(company, source)).toEqual([]);
  });

  test("moves lines from an order with no currency to a new order in the company's currency", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source } = await twoOrders(as, company);
    const [line] = await orderLinesOf(company, source);
    await noCurrency(company, [source]);

    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [line!.id]
    });

    const created = await company.db
      .selectFrom("purchaseOrder")
      .select("currencyCode")
      .where("id", "=", result.unwrap().purchaseOrderId)
      .executeTakeFirstOrThrow();
    expect(created.currencyCode).toBe("USD");
  });

  test("offers and takes an order with no currency for the lines of another with none", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source, target } = await twoOrders(as, company);
    const [line] = await orderLinesOf(company, source);
    await noCurrency(company, [source, target]);

    const targets = await purchasing.getOutsideProcessingMoveTargets(editor, {
      purchaseOrderId: source
    });
    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [line!.id],
      targetPurchaseOrderId: target
    });

    expect(targets.unwrap().orders.map((order) => order.id)).toEqual([target]);
    expect(result.unwrap()).toMatchObject({
      purchaseOrderId: target,
      moved: 1
    });
  });

  test("gives a new order the date the moved-from order's exchange rate was read", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source } = await twoOrders(as, company);
    const [line] = await orderLinesOf(company, source);
    await seed(company, (trx) =>
      trx
        .updateTable("purchaseOrder")
        .set({ exchangeRateUpdatedAt: "2026-10-01T00:00:00Z" })
        .where("id", "=", source)
        .execute()
    );

    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [line!.id]
    });

    const dates = await company.db
      .selectFrom("purchaseOrder")
      .select("exchangeRateUpdatedAt")
      .where("id", "in", [source, result.unwrap().purchaseOrderId])
      .execute();
    // Kysely reads a timestamp as a Date although the type says string.
    expect(
      dates.map((row) => new Date(row.exchangeRateUpdatedAt!).toISOString())
    ).toEqual(["2026-10-01T00:00:00.000Z", "2026-10-01T00:00:00.000Z"]);
  });

  test.for([
    {
      name: "a target the supplier has",
      arrange: (company: Company, orders: { target: string }) =>
        setOrder(company, orders.target, { status: "To Receive" }),
      message: /is To Receive\. Outside processing lines go only on/
    },
    {
      name: "a target of another supplier",
      arrange: async (company: Company, orders: { target: string }) => {
        await seed(company, async (trx) => {
          await trx
            .insertInto("supplier")
            .values({
              id: `${company.prefix}-other`,
              readableId: "OTHER",
              name: "Other",
              companyId: company.companyId
            })
            .execute();
          await trx
            .updateTable("purchaseOrder")
            .set({ supplierId: `${company.prefix}-other` })
            .where("id", "=", orders.target)
            .execute();
        });
      },
      message: /is for another supplier/
    },
    {
      name: "a line with a received quantity",
      arrange: (company: Company, orders: { source: string }) =>
        seed(company, (trx) =>
          trx
            .updateTable("purchaseOrderLine")
            .set({ quantityReceived: 1 })
            .where("purchaseOrderId", "=", orders.source)
            .execute()
        ),
      message: /has a quantity shipped, received or invoiced/
    }
  ])(
    "refuses $name and moves nothing",
    async ({ arrange, message }, { as, company, connect }) => {
      const editor = await lockedEditor(as, connect);
      const orders = await twoOrders(as, company);
      const [line] = await orderLinesOf(company, orders.source);
      await arrange(company, orders);

      const result = await purchasing.movePurchaseOrderLines(editor, {
        purchaseOrderId: orders.source,
        lineIds: [line!.id],
        targetPurchaseOrderId: orders.target
      });

      expect(result).toBeRefused({
        category: "rule",
        message: expect.stringMatching(message)
      });
      expect(
        (await orderLinesOf(company, orders.source)).map((l) => l.id)
      ).toContain(line!.id);
    }
  );

  // An edit of a released order keeps the order's earlier version with its
  // approval request, and the version stays after the approval is decided.
  const keptVersion = (
    company: Company,
    purchaseOrderId: string,
    status: "Approved" | "Rejected" | "Cancelled"
  ) =>
    seed(company, async (trx) => {
      const request = await trx
        .insertInto("approvalRequest")
        .values({
          documentType: "purchaseOrder",
          documentId: purchaseOrderId,
          status,
          requestedBy: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrderVersion")
        .values({
          approvalRequestId: request.id,
          purchaseOrderId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

  test.for([
    { status: "Approved" as const },
    { status: "Rejected" as const },
    { status: "Cancelled" as const }
  ])(
    "moves lines off an order whose edit's approval is $status: nothing can restore its earlier version",
    async ({ status }, { as, company, connect }) => {
      const editor = await lockedEditor(as, connect);
      const { source, target } = await twoOrders(as, company);
      const [line] = await orderLinesOf(company, source);
      await keptVersion(company, source, status);

      const result = await purchasing.movePurchaseOrderLines(editor, {
        purchaseOrderId: source,
        lineIds: [line!.id],
        targetPurchaseOrderId: target
      });

      expect(result.unwrap()).toMatchObject({
        purchaseOrderId: target,
        moved: 1
      });
    }
  );

  test("refuses a line of another order", async ({ as, company, connect }) => {
    const editor = await lockedEditor(as, connect);
    const { source, target } = await twoOrders(as, company);
    const [own] = await orderLinesOf(company, target);

    const result = await purchasing.movePurchaseOrderLines(editor, {
      purchaseOrderId: source,
      lineIds: [own!.id],
      targetPurchaseOrderId: target
    });

    expect(result).toBeRefused({ category: "notFound" });
  });

  test("moves a line once when two moves of it run at the same time", async ({
    as,
    company,
    connect
  }) => {
    const editor = await lockedEditor(as, connect);
    const { source, target } = await twoOrders(as, company);
    const [line] = await orderLinesOf(company, source);
    const move = (targetPurchaseOrderId?: string) =>
      purchasing.movePurchaseOrderLines(editor, {
        purchaseOrderId: source,
        lineIds: [line!.id],
        targetPurchaseOrderId
      });

    const results = await Promise.all([move(target), move()]);

    expect(results.filter((result) => result.isOk()).length).toBe(1);
    expect(results.filter((result) => result.isErr()).length).toBe(1);
    const owners = await company.db
      .selectFrom("purchaseOrderLine")
      .select("purchaseOrderId")
      .where("id", "=", line!.id)
      .execute();
    expect(owners).toHaveLength(1);
  });
});
