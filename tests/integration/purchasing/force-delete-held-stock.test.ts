// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Admin's force delete of a purchase order, or of one of its receipts,
// takes back the stock the receipt brought in. A receipt from before the
// accounting cutover cannot be voided, so its stock is adjusted out instead.
// Stock an open inspection lot holds cannot move: the database refuses the
// adjustment, and the approval leaves the order, the receipt and the request
// as they were.

import type { TwoCompanies } from "@tests/helpers/callers";
import {
  type Company,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { draftReceiptFromPurchaseOrder } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { postReceipt } from "~/modules/inventory/inventory.service";
import {
  decideDocumentForceDelete,
  requestDocumentForceDelete
} from "~/modules/invoicing/invoicing.server";
import {
  decidePurchaseOrderForceDelete,
  requestPurchaseOrderForceDelete
} from "~/modules/purchasing/purchasing.server";
import { invokePosting } from "~/modules/shared/shared.service";

const PURCHASING = { purchasing: "all" } as const;
const RECEIPTS = { inventory: "all" } as const;
const REASON = "Received against the wrong order";

/** Two Admins of the company: one asks, the other approves. */
async function admins(company: Company) {
  const requester = `${company.prefix}-requester`;
  const approver = `${company.prefix}-approver`;
  const adminType = `${company.prefix}-admin`;
  await withoutTriggers(company.db, async (trx) => {
    await trx
      .insertInto("user")
      .values(
        [requester, approver].map((id) => ({
          id,
          email: `${id}@example.com`,
          active: true
        }))
      )
      .execute();
    await trx
      .insertInto("employeeType")
      .values({
        id: adminType,
        name: adminType,
        systemType: "Admin",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [requester, approver].map((id) => ({
          id,
          employeeTypeId: adminType,
          companyId: company.companyId,
          active: true
        }))
      )
      .execute();
  });
  return { requester, approver };
}

/** A purchase order receipt of 10 parts into a bin of its own, posted on the
 *  day before the accounting cutover: its void refuses, so a force delete
 *  adjusts its stock out. */
async function receiptBeforeCutover(company: Company) {
  const bin = `${company.prefix}-bin`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("storageUnit")
      .values({
        id: bin,
        name: "A1",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const receiptId = await draftReceiptFromPurchaseOrder(company, "fd");
  await seedBatch(company, (trx) =>
    trx
      .updateTable("receiptLine")
      .set({ storageUnitId: bin })
      .where("receiptId", "=", receiptId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "post", receiptId },
      postReceipt
    )
  );
  await stampCutover(company);
  await withoutTriggers(company.db, (trx) =>
    trx
      .updateTable("receipt")
      .set({ postingDate: company.beforeCutover })
      .where("id", "=", receiptId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const { receiptId: readableId } = await company.db
    .selectFrom("receipt")
    .select("receiptId")
    .where("id", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return {
    bin,
    receiptId,
    readableId: readableId!,
    purchaseOrderId: `${company.prefix}-po-fd`
  };
}

/** An open inspection lot of another receipt, holding 10 parts in `bin`. */
async function holdForInspection(company: Company, bin: string) {
  await seedBatch(company, async (trx) => {
    const other = await trx
      .insertInto("receipt")
      .values({
        receiptId: `${company.prefix}-RE-HELD`,
        locationId: company.locationId,
        sourceDocument: "Purchase Order",
        status: "Posted",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("inspection")
      .values({
        inspectionId: `${company.prefix}-INS-1`,
        itemId: company.partId,
        lotSize: 10,
        samplingStandard: "ANSI_Z1_4",
        samplingPlanType: "All",
        sampleSize: 10,
        acceptanceNumber: 0,
        rejectionNumber: 1,
        sourceDocument: "Receipt",
        sourceDocumentId: other.id,
        storageUnitId: bin,
        status: "Pending",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

const onHandIn = async (company: Company, bin: string) =>
  Number(
    (
      await company.db
        .selectFrom("itemLedger")
        .select(sql<number>`COALESCE(SUM("quantity"), 0)`.as("quantity"))
        .where("itemId", "=", company.partId)
        .where("storageUnitId", "=", bin)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).quantity
  );

const ordersOf = (company: Company) =>
  company.db
    .selectFrom("purchaseOrder")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();

const receiptStatusOf = async (company: Company, receiptId: string) =>
  (
    await company.db
      .selectFrom("receipt")
      .select("status")
      .where("id", "=", receiptId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).status;

describe("approving a purchase order force delete", () => {
  async function requested(as: TwoCompanies["as"], company: Company) {
    const admin = await admins(company);
    const receipt = await receiptBeforeCutover(company);
    const { requestId } = unwrap(
      await requestPurchaseOrderForceDelete(
        as.employee(PURCHASING, { userId: admin.requester }),
        {
          purchaseOrderId: receipt.purchaseOrderId,
          reason: REASON,
          confirmation: "PO-fd",
          approverId: admin.approver
        }
      )
    );
    const approve = () =>
      decidePurchaseOrderForceDelete(
        as.employee(PURCHASING, { userId: admin.approver }),
        { requestId, decision: "approve" }
      );
    return { receipt, requestId, approve };
  }

  const requestStatusOf = async (company: Company, requestId: string) =>
    (
      await company.db
        .selectFrom("purchaseOrderForceDeleteRequest")
        .select("status")
        .where("id", "=", requestId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).status;

  test("adjusts its receipt's stock out and deletes the order", async ({
    as,
    company
  }) => {
    const { receipt, requestId, approve } = await requested(as, company);

    const result = await approve();

    expect(result).toBeOk({
      requestId,
      status: "Executed",
      purchaseOrderReadableId: "PO-fd"
    });
    expect(await ordersOf(company)).toEqual([]);
    expect(await onHandIn(company, receipt.bin)).toBe(0);
  });

  test("is refused when the stock is held for inspection, and changes nothing", async ({
    as,
    company
  }) => {
    const { receipt, requestId, approve } = await requested(as, company);
    await holdForInspection(company, receipt.bin);

    const result = await approve();

    // The database's own words, under the approval's.
    expect(result).toBeRefused({
      category: "rule",
      message: expect.stringContaining("Cannot force delete")
    });
    expect(result.isErr() && result.error.message).toContain(
      "is held for inspection"
    );
    expect(await ordersOf(company)).toEqual([{ id: receipt.purchaseOrderId }]);
    expect(await receiptStatusOf(company, receipt.receiptId)).toBe("Posted");
    expect(await onHandIn(company, receipt.bin)).toBe(10);
    expect(await requestStatusOf(company, requestId)).toBe("Pending");
  });
});

test("approving a receipt's force delete is refused when its stock is held for inspection, and changes nothing", async ({
  as,
  company
}) => {
  const admin = await admins(company);
  const receipt = await receiptBeforeCutover(company);
  await holdForInspection(company, receipt.bin);
  const { requestId } = unwrap(
    await requestDocumentForceDelete(
      as.employee(RECEIPTS, { userId: admin.requester }),
      {
        documentType: "receipt",
        documentId: receipt.receiptId,
        reason: REASON,
        confirmation: receipt.readableId,
        approverId: admin.approver
      }
    )
  );

  const result = await decideDocumentForceDelete(
    as.employee(RECEIPTS, { userId: admin.approver }),
    { documentType: "receipt", requestId, decision: "approve" }
  );

  expect(result).toBeRefused({
    category: "rule",
    message: expect.stringContaining("Cannot force delete")
  });
  expect(result.isErr() && result.error.message).toContain(
    "is held for inspection"
  );
  expect(await receiptStatusOf(company, receipt.receiptId)).toBe("Posted");
  expect(await onHandIn(company, receipt.bin)).toBe(10);
  const request = await company.db
    .selectFrom("forceDeleteRequest")
    .select("status")
    .where("id", "=", requestId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(request.status).toBe("Pending");
});
