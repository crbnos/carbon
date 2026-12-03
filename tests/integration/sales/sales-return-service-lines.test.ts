// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Return for Service or Return for Warranty
// unit stays the customer's: it is never credited, and the whole-RMA
// replacement leaves it out (it is replaced from its own line).

import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createReturnsCompany } from "@tests/helpers/service-return";
import { expect, test } from "@tests/helpers/test";
import {
  createReplacementSalesOrder,
  createSalesReturnOrderCredit,
  getCreditableQuantities
} from "~/modules/sales/sales.service";

test("an RMA's Service and Warranty lines are not creditable, and the whole-RMA replacement leaves them out", async ({
  client,
  db
}) => {
  const company = await createReturnsCompany(db);
  await db
    .insertInto("sequence")
    .values({
      table: "creditMemo",
      name: "Credit Memo",
      prefix: "CM",
      companyId: company.companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.stockItemId, returnType: "Return to Stock" },
    { itemId: company.unitItemId, returnType: "Return for Service" },
    { itemId: company.unitItemId, returnType: "Return for Warranty" }
  ]);
  const [stockLineId, serviceLineId, warrantyLineId] = lineIds as [
    string,
    string,
    string
  ];
  expect((await company.receive(rmaId)).posted.error).toBeNull();

  const creditable = await getCreditableQuantities(
    client,
    rmaId,
    company.companyId
  );
  expect(creditable.error).toBeNull();
  expect(creditable.data?.map((line) => line.salesReturnOrderLineId)).toEqual([
    stockLineId
  ]);

  for (const lineId of [serviceLineId, warrantyLineId]) {
    await expect(
      createSalesReturnOrderCredit(client, db, {
        salesReturnOrderId: rmaId,
        companyId: company.companyId,
        companyGroupId: company.groupId,
        userId: PROJECT_TEST_USER,
        memoDate: "2026-10-01",
        lines: [{ salesReturnOrderLineId: lineId, quantity: 1 }]
      })
    ).rejects.toThrow(/is not credited/);
  }

  // An RMA of only serviced units has nothing for the whole-RMA path.
  const { rmaId: servicedRmaId } = await company.addRma([
    { itemId: company.unitItemId, returnType: "Return for Service" },
    { itemId: company.unitItemId, returnType: "Return for Warranty" }
  ]);
  expect((await company.receive(servicedRmaId)).posted.error).toBeNull();
  const replacement = await createReplacementSalesOrder(client, {
    salesReturnOrderId: servicedRmaId,
    companyId: company.companyId,
    companyGroupId: company.groupId,
    userId: PROJECT_TEST_USER
  });
  expect(replacement.error?.message).toBe(
    "Return order has no Return to Stock lines to replace"
  );
  const replaced = await db
    .selectFrom("salesOrderLine")
    .select("id")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(replaced).toEqual([]);
});
