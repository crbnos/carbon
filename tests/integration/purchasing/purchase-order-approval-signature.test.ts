// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// An approval keeps the approver's signature as it was then: the document
// prints that file whatever they change it to later. A company can refuse to
// approve a purchase order without one.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { seed } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { decidePurchaseOrderApproval } from "~/modules/purchasing/purchasing.server";

/** An order that waits for `approver`, whose signature on file is `signature`
 *  (in their own folder unless `folder` says whose). */
async function waitingOrder(
  db: Db,
  {
    required,
    signature,
    folder
  }: { required: boolean; signature: string | null; folder?: string }
) {
  const approver = testId();
  const signaturePath = signature && `${folder ?? approver}/${signature}`;
  await db
    .insertInto("user")
    .values({ id: approver, email: `${approver}@example.com`, signaturePath })
    .execute();
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver,
    pendingRequest: true
  });
  await seed(f, (trx) =>
    trx
      .updateTable("companySettings")
      .set({ requirePurchaseOrderApprovalSignature: required })
      .where("id", "=", f.companyId)
      .execute()
  );
  return {
    approver,
    approve: () =>
      decidePurchaseOrderApproval(f.contextAs(approver), {
        purchaseOrderId: f.ids.order,
        approvalRequestId: f.ids.request,
        decision: "Approved"
      }),
    state: async () => ({
      order: (await f.order())?.status,
      request: await db
        .selectFrom("approvalRequest")
        .select(["status", "decisionBy", "decisionSignaturePath"])
        .where("id", "=", f.ids.request)
        .executeTakeFirst()
    })
  };
}

const WAITING = {
  order: "Needs Approval",
  request: { status: "Pending", decisionBy: null, decisionSignaturePath: null }
};

test("an approver with no signature cannot approve where the company requires one", async ({
  db
}) => {
  const order = await waitingOrder(db, { required: true, signature: null });

  expect(expectRefusal(await order.approve())).toMatchObject({
    category: "validation"
  });
  expect(await order.state()).toEqual(WAITING);
});

test("the approval keeps the signature the approver had on file", async ({
  db
}) => {
  const order = await waitingOrder(db, {
    required: true,
    signature: "first.png"
  });

  expectOk(await order.approve());
  await db
    .updateTable("user")
    .set({ signaturePath: `${order.approver}/second.png` })
    .where("id", "=", order.approver)
    .execute();

  expect(await order.state()).toEqual({
    order: "To Receive and Invoice",
    request: {
      status: "Approved",
      decisionBy: order.approver,
      decisionSignaturePath: `${order.approver}/first.png`
    }
  });
});

test("another person's signature counts as none", async ({ db }) => {
  const theirs = { signature: "theirs.png", folder: testId() };
  const required = await waitingOrder(db, { required: true, ...theirs });
  const optional = await waitingOrder(db, { required: false, ...theirs });

  expect(expectRefusal(await required.approve())).toMatchObject({
    category: "validation"
  });
  expect(await required.state()).toEqual(WAITING);

  // Where none is required the order is approved, without their signature.
  expectOk(await optional.approve());
  expect(await optional.state()).toEqual({
    order: "To Receive and Invoice",
    request: {
      status: "Approved",
      decisionBy: optional.approver,
      decisionSignaturePath: null
    }
  });
});
