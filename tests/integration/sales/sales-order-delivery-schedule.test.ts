// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sales order delivery schedules: one order line split into dated delivery
// lines. Each delivery stays an ordinary sales order line, so shipments and
// MRP read it unchanged; a shipment from the order holds only the deliveries
// due by its due-by date.

import { parseDate } from "@internationalized/date";
import { type Company, seedBatch, USER, unwrap } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as inventory from "~/modules/inventory/inventory.server";
import { postShipment } from "~/modules/inventory/inventory.service";
import * as sales from "~/modules/sales/sales.server";
import type { SalesRuleCheck } from "~/modules/sales/sales.service";
import {
  defaultDeliveryDueBy,
  invokePosting
} from "~/modules/shared/shared.service";

type Ctx = Parameters<typeof sales.scheduleSalesOrderLineDeliveries>[0];
type Row = { date: string; quantity: number };

const LOCKED = "Cannot change a locked sales order. Reopen it first.";
const NAMED =
  "A line with a job, or on a shipment, an invoice, a contract, a return or a non-conformance, cannot be scheduled.";

let orders = 0;

/**
 * A Draft sales order with one line per entry of `lines`: a Part line of
 * 1,000 of the company's part at 2.50 with 100 shipping and no add-on cost,
 * pulled from inventory, promised on 2027-01-04, unless the entry says
 * otherwise.
 */
async function order(
  company: Company,
  lines: {
    salesOrderLineType?: "Part" | "Service" | "Comment";
    saleQuantity?: number;
    shippingCost?: number;
    addOnCost?: number;
    promisedDate?: string;
  }[] = [{}]
) {
  const key = `${++orders}`;
  const id = `${company.prefix}-so-${key}`;
  const lineIds = lines.map((_, i) => `${id}-line-${i}`);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id,
        salesOrderId: `SO-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values(
        lines.map((line, i) => ({
          id: lineIds[i]!,
          salesOrderId: id,
          salesOrderLineType: line.salesOrderLineType ?? "Part",
          ...(line.salesOrderLineType === "Comment"
            ? { itemId: null, description: "A note" }
            : { itemId: company.partId }),
          saleQuantity: line.saleQuantity ?? 1000,
          unitPrice: 2.5,
          shippingCost: line.shippingCost ?? 100,
          addOnCost: line.addOnCost ?? 0,
          methodType: "Pull from Inventory" as const,
          unitOfMeasureCode: "EA",
          promisedDate: line.promisedDate ?? "2027-01-04",
          locationId: company.locationId,
          sortOrder: i + 1,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { id, lineId: lineIds[0]!, lineIds };
}

const setStatus = (
  company: Company,
  salesOrderId: string,
  status: "Draft" | "To Ship and Invoice"
) =>
  seedBatch(company, (trx) =>
    trx
      .updateTable("salesOrder")
      .set({ status })
      .where("id", "=", salesOrderId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

/** One row for each of `quantities`, `days` apart from `start`. */
const rowsFrom = (start: string, quantities: number[], days = 7): Row[] =>
  quantities.map((quantity, i) => ({
    date: parseDate(start)
      .add({ days: i * days })
      .toString(),
    quantity
  }));

const schedule = (ctx: Ctx, salesOrderLineId: string, rows: Row[]) =>
  sales.scheduleSalesOrderLineDeliveries(ctx, {
    salesOrderLineId,
    frequency: "Week",
    startDate: rows[0]!.date,
    rows
  });

const reschedule = (ctx: Ctx, deliveryScheduleId: string, rows: Row[]) =>
  sales.rescheduleSalesOrderDeliveries(ctx, {
    deliveryScheduleId,
    frequency: "Week",
    startDate: rows[0]!.date,
    rows
  });

/** A schedule or reschedule that wrote its deliveries; a sales-rule refusal
 *  fails the test. */
function written<R extends { unwrap(): unknown }>(
  result: R
): Exclude<ReturnType<R["unwrap"]>, SalesRuleCheck> {
  const data = unwrap(result);
  if (data && typeof data === "object" && "violations" in data) {
    throw new Error(`The sales rules refused: ${JSON.stringify(data)}`);
  }
  return data as Exclude<ReturnType<R["unwrap"]>, SalesRuleCheck>;
}

const linesOf = (company: Company, salesOrderId: string) =>
  company.db
    .selectFrom("salesOrderLine")
    .select([
      "promisedDate",
      "saleQuantity",
      "unitPrice",
      "shippingCost",
      "quantitySent",
      "deliveryScheduleId"
    ])
    .where("salesOrderId", "=", salesOrderId)
    .where("companyId", "=", company.companyId)
    .orderBy("promisedDate")
    .orderBy("sortOrder")
    .execute()
    .then((rows) =>
      rows.map((row) => ({
        promisedDate: row.promisedDate,
        saleQuantity: Number(row.saleQuantity),
        unitPrice: Number(row.unitPrice),
        shippingCost: Number(row.shippingCost),
        quantitySent: Number(row.quantitySent),
        deliveryScheduleId: row.deliveryScheduleId
      }))
    );

const orderTotal = (company: Company, salesOrderId: string) =>
  company.db
    .selectFrom("salesOrders")
    .select("orderTotal")
    .where("id", "=", salesOrderId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow()
    .then((row) => Number(row.orderTotal));

const schedulesOf = (company: Company, salesOrderId: string) =>
  company.db
    .selectFrom("salesOrderDeliverySchedule")
    .select("id")
    .where("salesOrderId", "=", salesOrderId)
    .where("companyId", "=", company.companyId)
    .execute();

/** A shipment from the order, and the promised date and quantity of each
 *  sales order line it holds, by date. */
async function ship(
  ctx: Ctx,
  company: Company,
  salesOrderId: string,
  dueBy?: string
) {
  const shipment = unwrap(
    await inventory.createShipment(ctx, {
      sourceDocument: "Sales Order",
      sourceDocumentId: salesOrderId,
      dueBy
    })
  ) as { id: string };
  const lines = await company.db
    .selectFrom("shipmentLine")
    .innerJoin("salesOrderLine", (join) =>
      join
        .onRef("salesOrderLine.id", "=", "shipmentLine.lineId")
        .onRef("salesOrderLine.companyId", "=", "shipmentLine.companyId")
    )
    .select(["salesOrderLine.promisedDate", "shipmentLine.shippedQuantity"])
    .where("shipmentLine.shipmentId", "=", shipment.id)
    .where("shipmentLine.companyId", "=", company.companyId)
    .orderBy("salesOrderLine.promisedDate")
    .execute();
  return {
    shipmentId: shipment.id,
    lines: lines.map((line) => ({
      promisedDate: line.promisedDate,
      quantity: Number(line.shippedQuantity)
    }))
  };
}

/** A Draft sales invoice with one line of 10 that names `salesOrderLineId`;
 *  returns the invoice line's id. */
async function invoiceDelivery(
  company: Company,
  salesOrderId: string,
  salesOrderLineId: string
) {
  const invoiceId = `${salesOrderLineId}-invoice`;
  const invoiceLineId = `${invoiceId}-line`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: `INV-${invoiceId}`,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        id: invoiceLineId,
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.partId,
        quantity: 10,
        unitPrice: 2.5,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        salesOrderId,
        salesOrderLineId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceLineId;
}

/** A Planned job of 10 of the part that builds `salesOrderLineId`; returns
 *  the job's id. */
async function jobFor(
  company: Company,
  salesOrderId: string,
  salesOrderLineId: string
) {
  const id = `${salesOrderLineId}-job`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("job")
      .values({
        id,
        jobId: `J-${id}`,
        itemId: company.partId,
        quantity: 10,
        status: "Planned",
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        salesOrderId,
        salesOrderLineId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/** The order's lines by line order, amounts as numbers. */
const lineRowsOf = (company: Company, salesOrderId: string) =>
  company.db
    .selectFrom("salesOrderLine")
    .select([
      "id",
      "sortOrder",
      "promisedDate",
      "saleQuantity",
      "shippingCost",
      "addOnCost",
      "deliveryScheduleId"
    ])
    .where("salesOrderId", "=", salesOrderId)
    .where("companyId", "=", company.companyId)
    .orderBy("sortOrder")
    .execute()
    .then((rows) =>
      rows.map((row) => ({
        ...row,
        saleQuantity: Number(row.saleQuantity),
        shippingCost: Number(row.shippingCost),
        addOnCost: Number(row.addOnCost)
      }))
    );

/** The sum of one amount over lines, in cents, so float noise cannot hide a
 *  lost or doubled cent. */
const cents = (
  lines: { shippingCost: number; addOnCost: number }[],
  amount: "shippingCost" | "addOnCost"
) => lines.reduce((sum, line) => sum + Math.round(line[amount] * 100), 0);

const post = async (company: Company, shipmentId: string) =>
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "post", shipmentId },
      postShipment
    )
  );

describe("scheduling a line's deliveries", () => {
  test("a line of 1,000 becomes 13 weekly delivery lines with the line's unit price and the same order total", async ({
    as,
    company
  }) => {
    const { id, lineId } = await order(company);
    // 1,000 × 2.50 + 100 shipping = 2,600.
    expect(await orderTotal(company, id)).toBe(2600);
    const quantities = [...Array(12).fill(77), 76];

    const result = written(
      await schedule(as.system(), lineId, rowsFrom("2027-01-04", quantities))
    );

    const lines = await linesOf(company, id);
    expect(lines.map((l) => [l.promisedDate, l.saleQuantity])).toEqual([
      ["2027-01-04", 77],
      ["2027-01-11", 77],
      ["2027-01-18", 77],
      ["2027-01-25", 77],
      ["2027-02-01", 77],
      ["2027-02-08", 77],
      ["2027-02-15", 77],
      ["2027-02-22", 77],
      ["2027-03-01", 77],
      ["2027-03-08", 77],
      ["2027-03-15", 77],
      ["2027-03-22", 77],
      ["2027-03-29", 76]
    ]);
    expect(new Set(lines.map((l) => l.unitPrice))).toEqual(new Set([2.5]));
    expect(new Set(lines.map((l) => l.deliveryScheduleId))).toEqual(
      new Set([result.deliveryScheduleId])
    );
    expect(result.salesOrderLineIds[0]).toBe(lineId);
    expect(result.salesOrderLineIds).toHaveLength(13);
    expect(await orderTotal(company, id)).toBe(2600);
  });

  test("the shipping cost splits over the deliveries with the rounding difference on the last", async ({
    as,
    company
  }) => {
    const { id, lineId } = await order(company, [{ saleQuantity: 999 }]);

    // 100 × 333 / 999 = 33.333… → 33.33 twice; the last takes 100 − 66.66.
    written(
      await schedule(
        as.system(),
        lineId,
        rowsFrom("2027-01-04", [333, 333, 333])
      )
    );

    expect((await linesOf(company, id)).map((l) => l.shippingCost)).toEqual([
      33.33, 33.33, 33.34
    ]);
  });

  test("a locked order refuses a schedule, a reschedule and an unschedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const scheduled = await order(company);
    const { deliveryScheduleId } = written(
      await schedule(ctx, scheduled.lineId, rowsFrom("2027-01-04", [500, 500]))
    );
    const unscheduled = await order(company);
    await setStatus(company, scheduled.id, "To Ship and Invoice");
    await setStatus(company, unscheduled.id, "To Ship and Invoice");
    const before = await linesOf(company, scheduled.id);

    const results = [
      await schedule(
        ctx,
        unscheduled.lineId,
        rowsFrom("2027-01-04", [500, 500])
      ),
      await reschedule(
        ctx,
        deliveryScheduleId,
        rowsFrom("2027-02-01", [400, 600])
      ),
      await sales.deleteSalesOrderDeliverySchedule(ctx, { deliveryScheduleId })
    ];

    for (const result of results) {
      expect(result).toBeRefused({ category: "rule", message: LOCKED });
    }
    expect(await linesOf(company, scheduled.id)).toEqual(before);
    expect(await linesOf(company, unscheduled.id)).toHaveLength(1);
    expect(await schedulesOf(company, unscheduled.id)).toEqual([]);
  });

  test("a line that has shipped refuses a schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company, [{ saleQuantity: 10 }]);
    await stockPart(company, 10);
    await post(company, (await ship(ctx, company, id)).shipmentId);
    // Posting moves the order on; reopening it lets it be changed again.
    await setStatus(company, id, "Draft");

    const result = await schedule(ctx, lineId, rowsFrom("2027-01-04", [5, 5]));

    expect(result).toBeRefused({
      category: "rule",
      message: "A line that has shipped cannot be scheduled."
    });
    expect(await linesOf(company, id)).toHaveLength(1);
    expect(await schedulesOf(company, id)).toEqual([]);
  });

  test("a reschedule keeps a delivery that has shipped and replaces the rest", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company, [{ saleQuantity: 30 }]);
    const { deliveryScheduleId } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [10, 10, 10]))
    );
    await stockPart(company, 10);
    const first = await ship(ctx, company, id, "2027-01-04");
    expect(first.lines).toEqual([{ promisedDate: "2027-01-04", quantity: 10 }]);
    await post(company, first.shipmentId);
    await setStatus(company, id, "Draft");

    written(
      await reschedule(ctx, deliveryScheduleId, [
        { date: "2027-02-01", quantity: 8 },
        { date: "2027-02-15", quantity: 12 }
      ])
    );

    expect(
      (await linesOf(company, id)).map((l) => ({
        promisedDate: l.promisedDate,
        saleQuantity: l.saleQuantity,
        quantitySent: l.quantitySent,
        deliveryScheduleId: l.deliveryScheduleId
      }))
    ).toEqual([
      {
        promisedDate: "2027-01-04",
        saleQuantity: 10,
        quantitySent: 10,
        deliveryScheduleId
      },
      {
        promisedDate: "2027-02-01",
        saleQuantity: 8,
        quantitySent: 0,
        deliveryScheduleId
      },
      {
        promisedDate: "2027-02-15",
        saleQuantity: 12,
        quantitySent: 0,
        deliveryScheduleId
      }
    ]);
  });

  // Replacing an invoiced delivery would cascade to its invoice line.
  test("a reschedule keeps a delivery that has been invoiced and its invoice line", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company, [{ saleQuantity: 30 }]);
    const { deliveryScheduleId, salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [10, 10, 10]))
    );
    const invoiced = salesOrderLineIds[1]!;
    const invoiceLineId = await invoiceDelivery(company, id, invoiced);

    written(
      await reschedule(ctx, deliveryScheduleId, [
        { date: "2027-02-01", quantity: 8 },
        { date: "2027-02-15", quantity: 12 }
      ])
    );

    expect(
      await company.db
        .selectFrom("salesOrderLine")
        .select(["id", "promisedDate", "saleQuantity"])
        .where("salesOrderId", "=", id)
        .where("companyId", "=", company.companyId)
        .orderBy("promisedDate")
        .execute()
        .then((rows) =>
          rows.map((row) => ({
            kept: row.id === invoiced,
            promisedDate: row.promisedDate,
            saleQuantity: Number(row.saleQuantity)
          }))
        )
    ).toEqual([
      { kept: true, promisedDate: "2027-01-11", saleQuantity: 10 },
      { kept: false, promisedDate: "2027-02-01", saleQuantity: 8 },
      { kept: false, promisedDate: "2027-02-15", saleQuantity: 12 }
    ]);
    expect(
      await company.db
        .selectFrom("salesInvoiceLine")
        .select(["id", "salesOrderLineId", "quantity"])
        .where("id", "=", invoiceLineId)
        .where("companyId", "=", company.companyId)
        .execute()
        .then((rows) =>
          rows.map((row) => ({ ...row, quantity: Number(row.quantity) }))
        )
    ).toEqual([
      { id: invoiceLineId, salesOrderLineId: invoiced, quantity: 10 }
    ]);
  });

  // The line stays as the first delivery, so the shipment line would name a
  // smaller quantity on another date.
  test("a line on a draft shipment refuses a schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    await ship(ctx, company, id);

    const result = await schedule(
      ctx,
      lineId,
      rowsFrom("2027-01-04", [500, 500])
    );

    expect(result).toBeRefused({
      category: "rule",
      message: NAMED
    });
    expect(await linesOf(company, id)).toHaveLength(1);
    expect(await schedulesOf(company, id)).toEqual([]);
  });

  // The job builds the line's whole quantity by its date.
  test("a line with a job refuses a schedule", async ({ as, company }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    await jobFor(company, id, lineId);

    const result = await schedule(
      ctx,
      lineId,
      rowsFrom("2027-01-04", [500, 500])
    );

    expect(result).toBeRefused({ category: "rule", message: NAMED });
    expect(await linesOf(company, id)).toHaveLength(1);
    expect(await schedulesOf(company, id)).toEqual([]);
  });

  test("a line already in a schedule refuses another schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    const { salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [500, 500]))
    );
    const before = await linesOf(company, id);

    for (const deliveryId of salesOrderLineIds) {
      expect(
        await schedule(ctx, deliveryId, rowsFrom("2027-02-01", [250, 250]))
      ).toBeRefused({
        category: "rule",
        message: "This line is in a delivery schedule already."
      });
    }
    expect(await linesOf(company, id)).toEqual(before);
    expect(await schedulesOf(company, id)).toHaveLength(1);
  });

  // A service is not shipped and a comment has no quantity to split.
  test("a service or comment line refuses a schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineIds } = await order(company, [
      { salesOrderLineType: "Service" },
      { salesOrderLineType: "Comment" }
    ]);

    for (const lineId of lineIds) {
      expect(
        await schedule(ctx, lineId, rowsFrom("2027-01-04", [500, 500]))
      ).toBeRefused({
        category: "rule",
        message:
          "Only a part, material, tool, fixture or consumable line can be scheduled."
      });
    }
    expect(await linesOf(company, id)).toHaveLength(2);
    expect(await schedulesOf(company, id)).toEqual([]);
  });

  // Replacing a delivery a job builds would orphan the job.
  test("a reschedule keeps a delivery a job builds and replaces the rest", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company, [{ saleQuantity: 30 }]);
    const { deliveryScheduleId, salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [10, 10, 10]))
    );
    const built = salesOrderLineIds[1]!;
    const jobId = await jobFor(company, id, built);

    written(
      await reschedule(ctx, deliveryScheduleId, [
        { date: "2027-02-01", quantity: 8 },
        { date: "2027-02-15", quantity: 12 }
      ])
    );

    expect(
      (await lineRowsOf(company, id))
        .toSorted((a, b) =>
          (a.promisedDate ?? "").localeCompare(b.promisedDate ?? "")
        )
        .map((row) => ({
          kept: row.id === built,
          promisedDate: row.promisedDate,
          saleQuantity: row.saleQuantity
        }))
    ).toEqual([
      { kept: true, promisedDate: "2027-01-11", saleQuantity: 10 },
      { kept: false, promisedDate: "2027-02-01", saleQuantity: 8 },
      { kept: false, promisedDate: "2027-02-15", saleQuantity: 12 }
    ]);
    expect(
      await company.db
        .selectFrom("job")
        .select("salesOrderLineId")
        .where("id", "=", jobId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ salesOrderLineId: built });
  });

  // The replaced deliveries' amounts split again over the new rows; the kept
  // delivery keeps its own.
  test("a reschedule keeps the order's shipping and add-on totals and puts the new deliveries after the kept one", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineIds } = await order(company, [
      { shippingCost: 100, addOnCost: 33.33 },
      { saleQuantity: 5, shippingCost: 0 }
    ]);
    const [lineId, otherId] = lineIds as [string, string];
    const { deliveryScheduleId, salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [250, 250, 250, 250]))
    );
    await invoiceDelivery(company, id, salesOrderLineIds[0]!);
    const before = await lineRowsOf(company, id);
    const scheduled = async () =>
      (await lineRowsOf(company, id)).filter(
        (row) => row.deliveryScheduleId === deliveryScheduleId
      );

    // More rows: three replaced deliveries become five.
    written(
      await reschedule(
        ctx,
        deliveryScheduleId,
        rowsFrom("2027-02-01", [150, 150, 150, 150, 150])
      )
    );
    const more = await lineRowsOf(company, id);
    expect(cents(more, "shippingCost")).toBe(cents(before, "shippingCost"));
    expect(cents(more, "addOnCost")).toBe(cents(before, "addOnCost"));
    // The kept delivery is the line itself, first; the new deliveries follow
    // it, and the order's next line moves after them.
    expect((await scheduled()).map((row) => row.sortOrder)).toEqual([
      1, 2, 3, 4, 5, 6
    ]);
    expect(more[0]!.id).toBe(salesOrderLineIds[0]);
    expect(more.at(-1)).toMatchObject({ id: otherId, sortOrder: 7 });

    // Fewer rows: five replaced deliveries become two.
    written(
      await reschedule(
        ctx,
        deliveryScheduleId,
        rowsFrom("2027-03-01", [400, 350])
      )
    );
    const fewer = await lineRowsOf(company, id);
    expect(cents(fewer, "shippingCost")).toBe(cents(before, "shippingCost"));
    expect(cents(fewer, "addOnCost")).toBe(cents(before, "addOnCost"));
    expect((await scheduled()).map((row) => row.sortOrder)).toEqual([1, 2, 3]);
    expect(fewer.at(-1)!.id).toBe(otherId);
  });

  test("the schedules of an order list the deliveries a reschedule keeps", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company, [{ saleQuantity: 30 }]);
    const { deliveryScheduleId, salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [10, 10, 10]))
    );
    await invoiceDelivery(company, id, salesOrderLineIds[2]!);

    expect(
      unwrap(
        await sales.getSalesOrderDeliverySchedules(ctx, { salesOrderId: id })
      )
    ).toEqual([
      {
        id: deliveryScheduleId,
        frequency: "Week",
        startDate: "2027-01-04",
        endDate: null,
        keptLineIds: [salesOrderLineIds[2]]
      }
    ]);
  });

  test("an unschedule keeps the lines and deletes the schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    const { deliveryScheduleId } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [400, 600]))
    );

    unwrap(
      await sales.deleteSalesOrderDeliverySchedule(ctx, { deliveryScheduleId })
    );

    expect(
      (await linesOf(company, id)).map((l) => [
        l.promisedDate,
        l.saleQuantity,
        l.deliveryScheduleId
      ])
    ).toEqual([
      ["2027-01-04", 400, null],
      ["2027-01-11", 600, null]
    ]);
    expect(await schedulesOf(company, id)).toEqual([]);
  });

  test("deleting a schedule's last delivery deletes the schedule", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    const { deliveryScheduleId, salesOrderLineIds } = written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [400, 600]))
    );
    const [first, last] = salesOrderLineIds as [string, string];

    unwrap(await sales.deleteSalesOrderLine(ctx, { salesOrderLineId: first }));
    expect(await schedulesOf(company, id)).toEqual([
      { id: deliveryScheduleId }
    ]);

    unwrap(await sales.deleteSalesOrderLine(ctx, { salesOrderLineId: last }));
    expect(await linesOf(company, id)).toEqual([]);
    expect(await schedulesOf(company, id)).toEqual([]);
  });
});

describe("shipping a scheduled order", () => {
  test("a shipment from the order holds only the deliveries due by its due-by date", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    written(
      await schedule(ctx, lineId, rowsFrom("2027-01-04", [250, 250, 250, 250]))
    );

    const { lines } = await ship(ctx, company, id, "2027-01-17");

    expect(lines).toEqual([
      { promisedDate: "2027-01-04", quantity: 250 },
      { promisedDate: "2027-01-11", quantity: 250 }
    ]);
  });

  test("a delivery promised on the due-by date ships and one promised the day after waits", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    written(await schedule(ctx, lineId, rowsFrom("2027-01-04", [500, 500], 1)));

    const { lines } = await ship(ctx, company, id, "2027-01-04");

    expect(lines).toEqual([{ promisedDate: "2027-01-04", quantity: 500 }]);
  });

  test("a shipment with no due-by date holds the deliveries due by the end of the current planning week", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const dueBy = await defaultDeliveryDueBy(
      company.db,
      company.companyId,
      company.locationId
    );
    const { id, lineId } = await order(company);
    // One delivery a week back, one on the last day of the week, one the day
    // after it.
    const start = parseDate(dueBy).subtract({ days: 7 }).toString();
    written(
      await schedule(ctx, lineId, [
        { date: start, quantity: 300 },
        { date: dueBy, quantity: 300 },
        {
          date: parseDate(dueBy).add({ days: 1 }).toString(),
          quantity: 400
        }
      ])
    );

    const { lines } = await ship(ctx, company, id);

    expect(lines).toEqual([
      { promisedDate: start, quantity: 300 },
      { promisedDate: dueBy, quantity: 300 }
    ]);
  });

  // An empty shipment would only be deleted again: the user needs the date
  // the next delivery can ship.
  test("a shipment with no delivery due is refused and names the next delivery date", async ({
    as,
    company
  }) => {
    const ctx = as.system();
    const { id, lineId } = await order(company);
    written(await schedule(ctx, lineId, rowsFrom("2027-01-11", [500, 500])));

    const result = await inventory.createShipment(ctx, {
      sourceDocument: "Sales Order",
      sourceDocumentId: id,
      dueBy: "2027-01-10"
    });

    expect(result).toBeRefused({
      category: "rule",
      message:
        "No delivery is due by 2027-01-10. The next is due on 2027-01-11."
    });
    expect(
      await company.db
        .selectFrom("shipment")
        .select("id")
        .where("sourceDocumentId", "=", id)
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
  });

  test("an order without a schedule ships every open line", async ({
    as,
    company
  }) => {
    const { id } = await order(company, [
      { saleQuantity: 10, promisedDate: "2027-01-04" },
      { saleQuantity: 20, promisedDate: "2099-12-31" }
    ]);

    const { lines } = await ship(as.system(), company, id, "2027-01-04");

    expect(lines).toEqual([
      { promisedDate: "2027-01-04", quantity: 10 },
      { promisedDate: "2099-12-31", quantity: 20 }
    ]);
  });
});

// MRP reads open demand from openSalesOrderLines: each delivery is its own
// demand on its own date.
test("every delivery is its own row in openSalesOrderLines", async ({
  as,
  company
}) => {
  const { id, lineId } = await order(company);
  written(
    await schedule(as.system(), lineId, rowsFrom("2027-01-04", [300, 300, 400]))
  );
  await setStatus(company, id, "To Ship and Invoice");

  const rows = await company.db
    .selectFrom("openSalesOrderLines")
    .select(["promisedDate", "quantityToSend"])
    .where("salesOrderId", "=", id)
    .where("companyId", "=", company.companyId)
    .orderBy("promisedDate")
    .execute();

  expect(
    rows.map((row) => [row.promisedDate, Number(row.quantityToSend)])
  ).toEqual([
    ["2027-01-04", 300],
    ["2027-01-11", 300],
    ["2027-01-18", 400]
  ]);
});
