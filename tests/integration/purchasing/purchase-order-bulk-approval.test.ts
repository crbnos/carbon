// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Approving several purchase orders at once decides each as a single approval
// does, and skips what the caller may not, or no longer needs to, approve.

import { seed } from "@tests/helpers/company";
import { testId } from "@tests/helpers/database";
import { createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";

const { approvePurchaseOrders } =
  await import("~/modules/purchasing/purchasing.server");

test("approves a pending order, and a retry skips it", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const approve = () =>
    approvePurchaseOrders(f.contextAs("system"), {
      purchaseOrderIds: [f.ids.order]
    });

  expect((await approve()).data).toEqual({
    approved: [f.ids.order],
    skipped: [],
    failed: []
  });
  expect((await f.order())?.status).toBe("To Receive and Invoice");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Approved"]);

  expect((await approve()).data).toEqual({
    approved: [],
    skipped: [{ purchaseOrderId: f.ids.order, readableId: "PO-T" }],
    failed: []
  });
});

test("skips an order above the caller's tier", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const result = await approvePurchaseOrders(f.contextAs("someone-else"), {
    purchaseOrderIds: [f.ids.order]
  });

  expect(result.data).toEqual({
    approved: [],
    skipped: [{ purchaseOrderId: f.ids.order, readableId: "PO-T" }],
    failed: []
  });
  expect((await f.order())?.status).toBe("Needs Approval");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("ignores another company's order", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const result = await approvePurchaseOrders(
    f.contextAs("system", f.otherCompanyId),
    { purchaseOrderIds: [f.ids.order] }
  );

  expect(result.data).toEqual({ approved: [], skipped: [], failed: [] });
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("skips an order resubmitted since the caller saw it", async ({ db }) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  const result = await approvePurchaseOrders(f.contextAs("system"), {
    purchaseOrderIds: [f.ids.order],
    approvalRequestIds: ["an-earlier-request"]
  });

  expect(result.data).toEqual({
    approved: [],
    skipped: [{ purchaseOrderId: f.ids.order, readableId: "PO-T" }],
    failed: []
  });
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("fails an order the approval refuses, with the reason", async ({ db }) => {
  // An approver with no signature, where the company requires one.
  const approver = testId();
  await db
    .insertInto("user")
    .values({ id: approver, email: `${approver}@example.com` })
    .execute();
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver,
    pendingRequest: true
  });
  await seed(f, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ requirePurchaseOrderApprovalSignature: true })
      .where("id", "=", f.companyId)
      .execute()
  );

  const result = await approvePurchaseOrders(f.contextAs(approver), {
    purchaseOrderIds: [f.ids.order]
  });

  expect(result.data).toEqual({
    approved: [],
    skipped: [],
    failed: [
      {
        purchaseOrderId: f.ids.order,
        readableId: "PO-T",
        message:
          "Add your signature in Account → Profile before you approve purchase orders"
      }
    ]
  });
  expect((await f.order())?.status).toBe("Needs Approval");
});
