// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Receiving an outside processing order is how its job operation records the
// units the supplier finished: nobody records production for it.
// Runs against the local database (SUPABASE_DB_URL); skipped without one.
import {
  allTenAtFifty,
  finishedGoods,
  jobReceived,
  operation,
  outsideProcessingOrder,
  postReceiptOf,
  receive,
  wipAccount
} from "../fixtures/outside-processing";
import { expect, test } from "../test";

test("an outside processing order received in parts completes the operation by what was received and costs the job from every receipt", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company);

  await receive(company, order.purchaseOrderId, 4);
  expect(await operation(company, order.operationId)).toEqual({
    status: "In Progress",
    quantityComplete: 4
  });

  await receive(company, order.purchaseOrderId, 6);
  expect(await operation(company, order.operationId)).toEqual({
    status: "Done",
    quantityComplete: 10
  });
  // The operation was the job's last, so its Done completed the job with
  // what the operation finished, not what it had before this receipt.
  expect(await jobReceived(company, order.jobId)).toEqual({
    status: "Completed",
    received: 10
  });
  // Both receipts' cost (20, then 30) is in the finished goods.
  expect(await finishedGoods(company, order.jobId)).toEqual(
    allTenAtFifty(company)
  );
  expect(await wipAccount(company)).toBe(0);
});

test("an operation sent out on two purchase order lines completes by what both received", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company, { lines: [6, 4] });
  const [first, second] = order.lineIds as [string, string];

  // The first line is received complete; the operation still waits for
  // the other 4.
  await receive(company, order.purchaseOrderId, { [first]: 6, [second]: 0 });
  expect(await operation(company, order.operationId)).toEqual({
    status: "In Progress",
    quantityComplete: 6
  });
  expect(await jobReceived(company, order.jobId)).toEqual({
    status: "In Progress",
    received: 0
  });

  await receive(company, order.purchaseOrderId, { [second]: 4 });
  expect(await operation(company, order.operationId)).toEqual({
    status: "Done",
    quantityComplete: 10
  });
  expect(await jobReceived(company, order.jobId)).toEqual({
    status: "Completed",
    received: 10
  });
  expect(await finishedGoods(company, order.jobId)).toEqual(
    allTenAtFifty(company)
  );
});

test("voiding an outside processing receipt takes its units back off the operation", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const receiptId = await receive(company, order.purchaseOrderId, 10);
  expect(await operation(company, order.operationId)).toEqual({
    status: "Done",
    quantityComplete: 10
  });

  await postReceiptOf(company, receiptId, "void");

  expect(await operation(company, order.operationId)).toEqual({
    status: "In Progress",
    quantityComplete: 0
  });
  expect(await wipAccount(company)).toBe(0);
});
