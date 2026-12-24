// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A receipt line must name a storage unit when its item has an active default storage
// unit at the line's location. The operation refuses first; the posting body
// refuses every other caller.

import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import {
  createProjectCompany,
  PROJECT_TEST_USER as USER
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.server";
import { postReceipt as postReceiptBody } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Fixture = Awaited<ReturnType<typeof createProjectCompany>>;

/** A location with a bin, an Inventory item and a Non-Inventory item, and a
 *  To Receive purchase order of 5 of each. */
async function scenario(db: Db, binActive = true) {
  const f = await createProjectCompany(db);
  const { locationId } = await f.addStockedItem("filler", {
    quantity: 1,
    unitCost: 1
  });
  const stocked = await f.addItem("rm", { itemTrackingType: "Inventory" });
  const service = await f.addItem("svc", {
    itemTrackingType: "Non-Inventory"
  });
  const bin = `${f.prefix}-bin`;
  await f.db
    .insertInto("storageUnit")
    .values({
      id: bin,
      active: binActive,
      name: "Receiving shelf",
      locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  const po = await f.addPurchaseOrder("po", {
    locationId,
    lines: [
      { itemId: stocked.itemId, quantity: 5, unitPrice: 10 },
      { itemId: service.itemId, quantity: 5, unitPrice: 10 }
    ]
  });

  /** Both items' default storage unit at the location is the bin. */
  const setDefaultBins = () =>
    f.db
      .insertInto("pickMethod")
      .values(
        [stocked.itemId, service.itemId].map((itemId) => ({
          itemId,
          locationId,
          defaultStorageUnitId: bin,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .onConflict((oc) =>
        oc
          .columns(["itemId", "locationId"])
          .doUpdateSet({ defaultStorageUnitId: bin })
      )
      .execute();

  /** A Draft receipt with no bin on any line; `quantities` per order line. */
  const receipt = (key: string, quantities: [number, number]) =>
    f.addReceipt(key, {
      locationId,
      purchaseOrderId: po.purchaseOrderId,
      supplierId: po.supplierId,
      lines: [
        {
          lineId: po.lineIds[0]!,
          itemId: stocked.itemId,
          quantity: quantities[0],
          unitPrice: 10
        },
        {
          lineId: po.lineIds[1]!,
          itemId: service.itemId,
          quantity: quantities[1],
          unitPrice: 10
        }
      ]
    });

  return { f, setDefaultBins, receipt };
}

const postBody = (f: Fixture, input: Parameters<typeof postReceiptBody>[1]) =>
  invokePosting(handlesOf(f.ctx), "post-receipt", input, postReceiptBody);

async function statusOf(f: Fixture, receiptId: string) {
  const { status } = await f.db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receiptId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return status;
}

test("a line with no bin refuses in the operation and in the body", async ({
  db,
  client
}) => {
  const { f, setDefaultBins, receipt } = await scenario(db);
  await setDefaultBins();
  const { receiptId } = await receipt("missing", [5, 0]);
  const message = `${f.prefix}-rm has a default storage unit at this location. Choose a storage unit.`;

  const refused = await postReceipt(operationContext(f, client, USER), {
    receiptId
  });
  expect(refused).toBeRefused({ category: "rule", message });

  const body = await postBody(f, { type: "post", receiptId });
  expect(body.error).toEqual(expect.objectContaining({ message }));
  expect(await statusOf(f, receiptId)).toBe("Draft");
});

test("an inactive default bin does not block a receipt with no bin", async ({
  db,
  client
}) => {
  const { f, setDefaultBins, receipt } = await scenario(db, false);
  await setDefaultBins();
  const { receiptId } = await receipt("inactive", [5, 0]);
  const posted = await postReceipt(operationContext(f, client, USER), {
    receiptId
  });
  expect(posted).toBeOk();
  expect(await statusOf(f, receiptId)).toBe("Posted");
});

test("a Non-Inventory line, a line with quantity 0, and a void post", async ({
  db,
  client
}) => {
  const { f, setDefaultBins, receipt } = await scenario(db);

  // Posted before the items had a default bin, voided after.
  const earlier = await receipt("earlier", [5, 0]);
  expect(
    (await postBody(f, { type: "post", receiptId: earlier.receiptId })).error
  ).toBeNull();
  await setDefaultBins();

  const { receiptId } = await receipt("passes", [0, 5]);
  const posted = await postReceipt(operationContext(f, client, USER), {
    receiptId
  });
  expect(posted).toBeOk();
  expect(await statusOf(f, receiptId)).toBe("Posted");

  const voided = await postBody(f, {
    type: "void",
    receiptId: earlier.receiptId
  });
  expect(voided.error).toBeNull();
  expect(await statusOf(f, earlier.receiptId)).toBe("Voided");
});
