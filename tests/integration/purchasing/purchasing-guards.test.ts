// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The purchase order approval checks of the
// purchasing operations: an API or MCP caller reaches the operation, not the
// route, so the operation is what has to refuse.

import { expectOk, expectRefusal, valueIn } from "@carbon/testing/result";
import { createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

// community edition the other tests run (vitest.config.ts).

const purchasing = await import("~/modules/purchasing/purchasing.server");

test("a delete that fails leaves the approval requests pending", async ({
  db
}) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    pendingRequest: true
  });
  // An invoice line still names the order: the delete is refused.
  await sql`
      INSERT INTO "purchaseInvoice" (id, "invoiceId", "currencyCode", "supplierInteractionId",
        "companyId", "createdBy")
      VALUES (${`${f.ids.order}-invoice`}, 'PI-T', 'USD', ${f.ids.interaction},
        ${f.companyId}, 'system')
    `.execute(f.db);
  await sql`
      INSERT INTO "purchaseInvoiceLine" ("invoiceId", "invoiceLineType", description,
        "purchaseOrderId", "companyId", "createdBy")
      VALUES (${`${f.ids.order}-invoice`}, 'Comment', 'Note', ${f.ids.order}, ${f.companyId},
        'system')
    `.execute(f.db);

  const result = await purchasing.deletePurchaseOrders(f.contextAs("system"), {
    purchaseOrderIds: [f.ids.order]
  });

  expect(expectRefusal(result)).toMatchObject({
    category: "conflict",
    message:
      'Failed to delete purchase orders: It is still used by a "purchaseInvoiceLine" record; remove that first.'
  });
  expect((await f.order())?.status).toBe("Needs Approval");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("closing cancels the pending approval requests", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    pendingRequest: true
  });
  const result = await purchasing.closePurchaseOrderAndApprovals(
    f.contextAs("system"),
    { purchaseOrderId: f.ids.order }
  );

  expectOk(result);
  expect((await f.order())?.status).toBe("Closed");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Cancelled"]);
});

test("only the requester or an approver reopens an order in approval", async ({
  db
}) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: null,
    pendingRequest: true
  });
  const refused = await purchasing.reopenPurchaseOrder(
    f.contextAs("someone-else"),
    { purchaseOrderId: f.ids.order, status: "Draft" }
  );
  expect(expectRefusal(refused)).toMatchObject({ category: "forbidden" });
  expect((await f.order())?.status).toBe("Needs Approval");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);

  const reopened = await purchasing.reopenPurchaseOrder(f.contextAs("system"), {
    purchaseOrderId: f.ids.order,
    status: "Draft"
  });
  expectOk(reopened);
  expect((await f.order())?.status).toBe("Draft");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Cancelled"]);
});

test("an approval request of another company is not found", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const result = await purchasing.decidePurchaseOrderApproval(
    f.contextAs("system", f.otherCompanyId),
    {
      purchaseOrderId: f.ids.order,
      approvalRequestId: f.ids.request,
      decision: "Rejected"
    }
  );

  expect(expectRefusal(result)).toMatchObject({ category: "notFound" });
  expect((await f.order())?.status).toBe("Needs Approval");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("only an approver of the order's tier decides", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const refused = await purchasing.decidePurchaseOrderApproval(
    f.contextAs("someone-else"),
    {
      purchaseOrderId: f.ids.order,
      approvalRequestId: f.ids.request,
      decision: "Rejected"
    }
  );
  expect(expectRefusal(refused)).toMatchObject({ category: "forbidden" });
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);

  const decided = await purchasing.decidePurchaseOrderApproval(
    f.contextAs("system"),
    {
      purchaseOrderId: f.ids.order,
      approvalRequestId: f.ids.request,
      decision: "Rejected"
    }
  );
  expectOk(decided);
  expect((await f.order())?.status).toBe("Rejected");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Rejected"]);
});

test("an order the approval rule covers goes to approval on finalize", async ({
  db
}) => {
  const f = await createBuyer(db, { approver: null });
  const result = await purchasing.finalizePurchaseOrderAndNotify(
    f.contextAs("system"),
    { purchaseOrderId: f.ids.order }
  );

  expectOk(result);
  expect(valueIn(result)?.needsApproval).toBe(true);
  expect((await f.order())?.status).toBe("Needs Approval");
  const requests = await f.requests();
  expect(requests.map((r) => r.status)).toEqual(["Pending"]);
  expect(Number(requests[0]?.amount)).toBe(40);
});

test("an approval request that cannot be opened leaves the order unreleased", async ({
  db
}) => {
  const f = await createBuyer(db, { approver: null });
  // The database refuses the approval request: this connection only, at the
  // query boundary, so nothing else running sees it.
  const refusing = f.db.withPlugin({
    transformQuery({ node }) {
      if (
        node.kind === "InsertQueryNode" &&
        JSON.stringify(node.into).includes('"approvalRequest"')
      ) {
        throw new Error("approval request refused");
      }
      return node;
    },
    async transformResult({ result }) {
      return result;
    }
  });
  const result = await purchasing.finalizePurchaseOrderAndNotify(
    f.contextAs("system", f.companyId, refusing),
    { purchaseOrderId: f.ids.order }
  );

  expect(expectRefusal(result)).toMatchObject({ category: "internal" });
  expect((await f.order())?.status).toBe("Draft");
  expect(await f.requests()).toEqual([]);
});

test("a planning order skips approval only when the company allows it", async ({
  db
}) => {
  const kept = await createBuyer(db, {
    approver: null,
    createdFromPlanning: true,
    skipApprovalForPlanningPurchaseOrders: false
  });
  const result = await purchasing.finalizePurchaseOrderAndNotify(
    kept.contextAs("system"),
    { purchaseOrderId: kept.ids.order }
  );
  expect(valueIn(result)?.needsApproval).toBe(true);
  expect((await kept.order())?.status).toBe("Needs Approval");

  const skipped = await createBuyer(db, {
    approver: null,
    createdFromPlanning: true,
    skipApprovalForPlanningPurchaseOrders: true
  });
  const skippedResult = await purchasing.finalizePurchaseOrderAndNotify(
    skipped.contextAs("system"),
    { purchaseOrderId: skipped.ids.order }
  );
  // Past the gate it renders and stores the PDF, which this fixture company
  // is not set up for; the gate is what is under test.
  expect(valueIn(skippedResult)?.needsApproval).not.toBe(true);
  expect((await skipped.order())?.status).toBe("To Receive and Invoice");
  expect(await skipped.requests()).toEqual([]);
});

test("a header update writes only header fields, and not on a completed order", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  const header = (f: typeof buyer) =>
    f.db
      .selectFrom("purchaseOrder")
      .select(["status", "createdFromPlanning", "supplierReference"])
      .where("id", "=", f.ids.order)
      .executeTakeFirst();
  const result = await purchasing.updatePurchaseOrder(
    buyer.contextAs("system"),
    {
      id: buyer.ids.order,
      supplierReference: "REF-1",
      // Not header fields: an API body cannot release or re-route an order.
      status: "To Receive",
      createdFromPlanning: true
    } as never
  );
  expectOk(result);
  expect(await header(buyer)).toEqual({
    status: "Draft",
    createdFromPlanning: false,
    supplierReference: "REF-1"
  });

  const completed = await createBuyer(db, { status: "Completed" });
  const completedResult = await purchasing.updatePurchaseOrder(
    completed.contextAs("system"),
    { id: completed.ids.order, supplierReference: "REF-2" }
  );
  expect(expectRefusal(completedResult)).toMatchObject({ category: "rule" });
  expect((await header(completed))?.supplierReference).toBeNull();
});

test("a supplier bank account takes only its own columns from the body", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  const created = await purchasing.createSupplierBankAccount(
    buyer.contextAs("system"),
    {
      supplierId: buyer.ids.supplier,
      name: "Operating",
      bankName: "Bank",
      bankAddress: "1 Bank Way",
      countryCode: "US",
      accountNumber: "123456789",
      isPrimary: true,
      active: false,
      createdAt: "2001-01-01T00:00:00Z"
    }
  );
  expectOk(created);

  const row = await db
    .selectFrom("supplierBankAccount")
    .select(["id", "isPrimary", "active", "createdAt"])
    .where("supplierId", "=", buyer.ids.supplier)
    .executeTakeFirstOrThrow();
  expect(row.isPrimary).toBe(false);
  expect(row.active).toBe(true);
  expect(String(row.createdAt)).not.toContain("2001");

  const updated = await purchasing.updateSupplierBankAccount(
    buyer.contextAs("system"),
    {
      id: row.id,
      supplierId: buyer.ids.supplier,
      name: "Operating",
      bankName: "Bank",
      bankAddress: "1 Bank Way",
      countryCode: "US",
      accountNumber: "123456789",
      isPrimary: true
    }
  );
  expectOk(updated);
  const after = await db
    .selectFrom("supplierBankAccount")
    .select(["isPrimary"])
    .where("id", "=", row.id)
    .executeTakeFirstOrThrow();
  expect(after.isPrimary).toBe(false);
});
