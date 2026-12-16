// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The company's promised
// date rule on finalize and approval, and the Shipping card's dates on a
// released order.

import {
  getPostgresClient,
  type KyselyDatabase
} from "@carbon/database/client";
import { createBuyer, type Buyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { Pool } from "pg";

// community edition the other tests run (vitest.config.ts).

const purchasing = await import("~/modules/purchasing/purchasing.server");

async function requirePromisedDate(f: Buyer) {
  await sql`
    UPDATE "companySettings"
    SET "requirePromisedDateToFinalizePurchaseOrder" = true
    WHERE id = ${f.companyId}
  `.execute(f.db);
}

test("the promised date rule refuses an order with no date", async ({ db }) => {
  const f = await createBuyer(db, { approver: null });
  await requirePromisedDate(f);

  const result = await purchasing.finalizePurchaseOrderAndNotify(
    f.contextAs("system"),
    { purchaseOrderId: f.ids.order }
  );

  expect(result).toBeRefused({
    message: expect.stringMatching(
      /^Add a promised date to .+ before you finalize/
    )
  });
  expect((await f.order())?.status).toBe("Draft");
});

test("one promised date on the order passes the rule", async ({ db }) => {
  const f = await createBuyer(db, { approver: null });
  await requirePromisedDate(f);
  await sql`
      UPDATE "purchaseOrderDelivery" SET "receiptPromisedDate" = '2026-12-01'
      WHERE id = ${f.ids.order}
    `.execute(f.db);

  const result = await purchasing.finalizePurchaseOrderAndNotify(
    f.contextAs("system"),
    { purchaseOrderId: f.ids.order }
  );

  expect(result).toBeOk();
  expect((await f.order())?.status).toBe("Needs Approval");
});

test("the rule refuses an approval when the date was cleared", async ({
  db
}) => {
  const f = await createBuyer(db, {
    status: "Needs Approval",
    approver: "system",
    pendingRequest: true
  });
  await requirePromisedDate(f);

  const result = await purchasing.decidePurchaseOrderApproval(
    f.contextAs("system"),
    {
      purchaseOrderId: f.ids.order,
      approvalRequestId: f.ids.request,
      decision: "Approved"
    }
  );

  expect(result).toBeRefused({
    message: expect.stringMatching(
      /^Add a promised date to .+ before you approve this purchase order\.$/
    )
  });
  expect((await f.order())?.status).toBe("Needs Approval");
  expect((await f.requests()).map((r) => r.status)).toEqual(["Pending"]);
});

test("a released order saves shipping details until it locks", async ({
  db
}) => {
  const f = await createBuyer(db, { status: "To Receive" });
  // The edit lock holds one connection while the edit runs on another.
  const pg = getPostgresClient<KyselyDatabase>(
    new Pool({ connectionString: process.env.SUPABASE_DB_URL, max: 3 })
  );
  const shipping = {
    id: "",
    trackingNumber: "T-1",
    shippedDate: "2026-11-02",
    expectedReceiptDate: "2026-11-20",
    dropShipment: false
  };
  try {
    const saved = await purchasing.updatePurchaseOrderDelivery(
      f.contextAs("system", f.companyId, pg),
      { ...shipping, id: f.ids.order }
    );
    expect(saved).toBeOk();

    const delivery = await f.db
      .selectFrom("purchaseOrderDelivery")
      .select(["trackingNumber", "shippedDate", "expectedReceiptDate"])
      .where("id", "=", f.ids.order)
      .executeTakeFirst();
    expect(delivery).toEqual({
      trackingNumber: "T-1",
      shippedDate: "2026-11-02",
      expectedReceiptDate: "2026-11-20"
    });

    for (const status of ["Needs Approval", "Completed", "Closed"] as const) {
      await sql`
        UPDATE "purchaseOrder" SET status = ${status} WHERE id = ${f.ids.order}
      `.execute(f.db);
      const refused = await purchasing.updatePurchaseOrderDelivery(
        f.contextAs("system", f.companyId, pg),
        { ...shipping, id: f.ids.order, trackingNumber: "T-2" }
      );
      expect(refused, status).toBeRefused({
        category: "rule",
        message:
          status === "Needs Approval"
            ? "This purchase order is waiting for approval. Reopen it to make changes."
            : "Cannot modify a completed or closed purchase order. Reopen it to make changes."
      });
    }
  } finally {
    await pg.destroy();
  }
});
