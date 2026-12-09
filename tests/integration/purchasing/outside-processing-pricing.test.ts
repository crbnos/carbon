// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// How outside processing lines are priced: at job release, one line at a
// time in the supplier's currency; by Reprice, one minimum for each process
// on an order; and what Move lines carries from one order to another.

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";

const RELEASE = {
  "production.jobs": "all",
  "purchasing.purchaseOrders": "all"
} as const;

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

    const { data } = await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [job.jobId]
    });

    expect(data?.released).toHaveLength(1);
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
    const orderId = released.data!.purchaseOrdersBySupplierId[supplierId]!;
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

    const { data } = await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [job.jobId],
      purchaseOrdersBySupplierId: { [company.supplierId]: orderId }
    });

    const [line] = await linesOf(company);
    expect(data?.released).toEqual([{ jobId: job.jobId, readableId: "J-1" }]);
    expect(line?.purchaseOrderId).not.toBe(orderId);
    expect(data?.purchaseOrdersBySupplierId).toEqual({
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

      expect(result.error).toMatchObject({ category: "rule", message });
      expect(await jobStatusOf(company, job.jobId)).toBe("Planned");
      expect(await linesOf(company)).toEqual([]);
    }
  );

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

    const { data } = await production.releaseJobs(as.employee(RELEASE), {
      jobIds: [job.jobId]
    });

    expect(data?.released).toEqual([{ jobId: job.jobId, readableId: "J-1" }]);
  });
});
