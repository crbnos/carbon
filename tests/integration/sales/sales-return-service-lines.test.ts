// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A Return for Service or Return for Warranty
// unit stays the customer's: it is never credited, and the whole-RMA
// replacement leaves it out (it is replaced from its own line).

import { callersOf } from "@tests/helpers/callers";
import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createReturnsCompany } from "@tests/helpers/service-return";
import { expect, test } from "@tests/helpers/test";
import * as sales from "~/modules/sales/sales.server";
import {
  createReplacementSalesOrder,
  createSalesReturnOrderCredit,
  getCreditableQuantities
} from "~/modules/sales/sales.service";

test("a customer return needs the group's currency precision before it can issue a credit", async ({
  client,
  db
}) => {
  const company = await createReturnsCompany(db);
  const { companyId, groupId } = company;
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.stockItemId, returnType: "Return to Stock" }
  ]);
  await db
    .insertInto("sequence")
    .values({
      table: "creditMemo",
      name: "Credit Memo",
      prefix: "CM",
      companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  await db
    .updateTable("salesReturnOrder")
    .set({ currencyCode: "KWD" })
    .where("companyId", "=", companyId)
    .where("id", "=", rmaId)
    .execute();
  await db
    .updateTable("salesReturnOrderLine")
    .set({ quantityReceived: 1, unitPrice: 1.23456 })
    .where("companyId", "=", companyId)
    .where("id", "=", lineIds[0]!)
    .execute();
  const caller = callersOf({ db, companyId, groupId }, client).system();
  const issue = () =>
    sales.createSalesReturnOrderCredit(caller, {
      salesReturnOrderId: rmaId,
      memoDate: "2026-10-01",
      lines: [{ salesReturnOrderLineId: lineIds[0]!, quantity: 1 }]
    });
  expect(await issue()).toBeRefused("Validation");
  await db
    .insertInto("currency")
    .values({
      code: "KWD",
      decimalPlaces: 3,
      companyGroupId: groupId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  const id = (await issue()).unwrap();
  const memo = await db
    .selectFrom("memo")
    .select(["amount", "currencyCode"])
    .where("companyId", "=", companyId)
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  expect(memo).toEqual({ amount: 1.235, currencyCode: "KWD" });
});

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
