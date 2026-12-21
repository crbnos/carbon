// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inventory postings against the live database, before and after the
// company's accounting cutover. Before it, each journal is Provisional with no
// accounting period and no period is created; after it, the same posting is
// Posted in the period of the posting date.

import {
  expectPostedJournals,
  expectProvisionalJournals,
  type Company,
  newJournals,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";

/** Ships two parts back to the supplier on a purchase return order. */
async function shipPurchaseReturn(company: Company, key: string) {
  const purchaseReturnOrderId = `${company.prefix}-pro-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        id: purchaseReturnOrderId,
        purchaseReturnOrderId: `PRO-${key}`,
        supplierId: company.supplierId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Ship",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseReturnOrderLine")
      .values({
        purchaseReturnOrderId,
        itemId: company.partId,
        quantity: 2,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromPurchaseReturnOrder",
      purchaseReturnOrderId,
      locationId: company.locationId
    })
  );
  return newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-shipment",
        { type: "post", shipmentId: shipment.id },
        postShipment
      )
    )
  );
}

/** Receives two parts back from the customer on a sales return order with
 *  no linked shipment, so at the part's current cost. */
async function receiveSalesReturn(
  company: Company,
  key: string,
  beforePost?: () => Promise<void>
) {
  const salesReturnOrderId = `${company.prefix}-rma-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesReturnOrder")
      .values({
        id: salesReturnOrderId,
        salesReturnOrderId: `RMA-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesReturnOrderLine")
      .values({
        salesReturnOrderId,
        itemId: company.partId,
        quantity: 2,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromSalesReturnOrder",
      salesReturnOrderId,
      locationId: company.locationId
    })
  );
  await beforePost?.();
  return newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-receipt",
        { type: "post", receiptId: receipt.id },
        postReceipt
      )
    )
  );
}

/** Receives two parts at the fixture's location on a warehouse transfer
 *  from the other location whose line has shipped. */
async function receiveTransfer(company: Company, key: string) {
  const warehouseTransferId = `${company.prefix}-transfer-${key}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("warehouseTransfer")
      .values({
        id: warehouseTransferId,
        transferId: `WT-${key}`,
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("warehouseTransferLine")
      .values({
        transferId: warehouseTransferId,
        itemId: company.partId,
        quantity: 2,
        shippedQuantity: 2,
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromInboundTransfer",
      warehouseTransferId
    })
  );
  return newJournals(company, async () =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-receipt",
        { type: "post", receiptId: receipt.id },
        postReceipt
      )
    )
  );
}

test("a purchase return shipment writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  await stockPart(company, 10);

  const provisional = await shipPurchaseReturn(company, "1");
  await expectProvisionalJournals(
    company,
    provisional,
    "Purchase Return Shipment"
  );

  const periodId = await stampCutover(company);
  const posted = await shipPurchaseReturn(company, "2");
  await expectPostedJournals(
    company,
    posted,
    "Purchase Return Shipment",
    periodId
  );
});

test("a sales return receipt writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  const provisional = await receiveSalesReturn(company, "1");
  await expectProvisionalJournals(company, provisional, "Sales Return Receipt");

  const periodId = await stampCutover(company);
  const posted = await receiveSalesReturn(company, "2");
  await expectPostedJournals(company, posted, "Sales Return Receipt", periodId);
});

test("a sales return receipt refuses when it cannot read the account defaults, rather than post with no journal", async ({
  company,
  db
}) => {
  await expect(
    receiveSalesReturn(company, "1", async () => {
      await db
        .deleteFrom("accountDefault")
        .where("companyId", "=", company.companyId)
        .execute();
    })
  ).rejects.toThrow("Error getting account defaults");
  const receipts = await db
    .selectFrom("receipt")
    .select("status")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(receipts.map((receipt) => receipt.status)).not.toContain("Posted");
});

test("a transfer receipt writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  await stockPart(company, 10, company.otherLocationId);

  const provisional = await receiveTransfer(company, "1");
  await expectProvisionalJournals(company, provisional, "Transfer Receipt");

  const periodId = await stampCutover(company);
  const posted = await receiveTransfer(company, "2");
  await expectPostedJournals(company, posted, "Transfer Receipt", periodId);
});
