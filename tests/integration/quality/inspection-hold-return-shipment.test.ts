// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postShipment } from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

test("a purchase return of 2 from a bin holding 1, with no inspection lot, posts", async ({
  company,
  db
}) => {
  const binId = `${company.prefix}-bin`;
  const returnId = `${company.prefix}-pro`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("storageUnit")
      .values({
        id: binId,
        name: "Bin A",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        documentType: "Direct Transfer",
        itemId: company.partId,
        locationId: company.locationId,
        storageUnitId: binId,
        quantity: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        id: returnId,
        purchaseReturnOrderId: `${company.prefix}-PRO`,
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
        purchaseReturnOrderId: returnId,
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
      purchaseReturnOrderId: returnId,
      locationId: company.locationId
    })
  ) as { id: string };
  await seedBatch(company, (trx) =>
    trx
      .updateTable("shipmentLine")
      .set({ storageUnitId: binId })
      .where("shipmentId", "=", shipment.id)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const posted = await invokePosting(
    handlesOf(company.ctx),
    "post-shipment",
    { type: "post", shipmentId: shipment.id },
    postShipment
  );

  expect(posted.error).toBeNull();
  const onHand = await db
    .selectFrom("itemLedger")
    .select(sql<number>`COALESCE(SUM("quantity"), 0)`.as("quantity"))
    .where("storageUnitId", "=", binId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(onHand.quantity)).toBe(-1);
});
