// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { TrackedEntityAttributes } from "@carbon/utils/types";
import { createPackedShipment } from "@e2e/database/fixtures/packout-shipment";
import {
  createLinkedSerialReturn,
  shipNormalAndWarranty,
  stockSerials
} from "@e2e/database/fixtures/serialized-sale";
import { seed, stampCutover, USER, unwrap } from "@e2e/helpers/company";
import { handlesOf } from "@e2e/helpers/handles";
import { operationContext } from "@e2e/helpers/supabase";
import { expect, test } from "@e2e/helpers/test";
import { loadPackingSlipDocument } from "@packages/lib/src/packing-slip-document.server";
import {
  assignReceiptReturnEntity,
  assignShipmentLineEntity,
  getShipmentTracking,
  splitShipmentLine
} from "~/modules/inventory/inventory.server";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import { setSalesReturnOrderLineDisposition } from "~/modules/sales/sales.server";
import { invokePosting } from "~/modules/shared/shared.service";

test("a posted shipment keeps its line serials while a fresh draft picks a returned unit", async ({
  company: f,
  client
}) => {
  await stampCutover(f);
  const [rich, cheap] = await stockSerials(f);
  const sale = await shipNormalAndWarranty(
    f,
    f.assemblyId,
    cheap!.id,
    rich!.id
  );
  const rma = await createLinkedSerialReturn(
    f,
    f.assemblyId,
    sale.shipmentLineId
  );
  const ctx = operationContext(f, client, USER);
  expect(
    (
      await assignReceiptReturnEntity(ctx, {
        receiptId: rma.receiptId,
        receiptLineId: rma.receiptLineId,
        trackedEntityId: cheap!.id,
        index: 0
      })
    ).error
  ).toBeNull();
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: rma.receiptId },
      postReceipt
    )
  );
  expect(
    (
      await setSalesReturnOrderLineDisposition(ctx, {
        lineId: rma.returnLineId,
        disposition: "Use As Is"
      })
    ).error
  ).toBeNull();
  const draft = await createPackedShipment(f, f.assemblyId, "resale");
  const read = async (shipmentId: string) => {
    const tracking = await getShipmentTracking(ctx, { shipmentId });
    expect(tracking.error).toBeNull();
    const slip = await loadPackingSlipDocument({
      client,
      serviceRole: client,
      companyId: f.companyId,
      shipmentId,
      locale: "en"
    });
    const saved = (tracking.data ?? []).map((unit) => {
      const tags = unit.attributes as TrackedEntityAttributes;
      return {
        lineId: tags["Shipment Line"],
        index: tags["Shipment Line Index"],
        id: unit.id,
        serialBatch: unit.readableId
      };
    });
    expect(slip.pdfProps.trackedEntitiesByLine).toEqual(
      Object.fromEntries(
        saved.map(({ lineId, id, serialBatch }) => [
          lineId,
          [{ id, serialBatch }]
        ])
      )
    );
    return Object.fromEntries(
      saved.map(({ lineId, id, serialBatch, index }) => [
        lineId,
        [id, serialBatch, index]
      ])
    );
  };
  const original = {
    [sale.shipmentLineId]: [cheap!.id, "SN-22", 0],
    [sale.warrantyLineId]: [rich!.id, "SN-40", 0]
  };
  expect(await read(sale.shipmentId)).toEqual(original);
  expect(
    (
      await assignShipmentLineEntity(ctx, {
        shipmentId: draft.shipmentId,
        shipmentLineId: draft.shipmentLineId,
        trackingType: "serial",
        trackedEntityId: cheap!.id,
        index: 0
      })
    ).error
  ).toBeNull();
  expect(await read(draft.shipmentId)).toEqual({
    [draft.shipmentLineId]: [cheap!.id, "SN-22", 0]
  });
  expect(await read(sale.shipmentId)).toEqual(original);
  const debits = await f.db
    .selectFrom("itemLedger")
    .select(["documentLineId", "trackedEntityId"])
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", sale.shipmentId)
    .where("documentType", "=", "Sales Shipment")
    .where("quantity", "=", -1)
    .execute();
  expect(debits).toHaveLength(2);
  expect(debits).toEqual(
    expect.arrayContaining([
      { documentLineId: sale.shipmentLineId, trackedEntityId: cheap!.id },
      { documentLineId: sale.warrantyLineId, trackedEntityId: rich!.id }
    ])
  );

  // Historical postings omitted the line. The unchanged warranty pick
  // identifies one line, leaving just one possible slot for the $22 unit.
  await f.db
    .updateTable("itemLedger")
    .set({ documentLineId: null })
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", sale.shipmentId)
    .where("documentType", "=", "Sales Shipment")
    .execute();
  expect(await read(sale.shipmentId)).toEqual(original);
  // Lose both legacy tags: neither same-SKU line can claim either debit.
  await f.db
    .updateTable("trackedEntity")
    .set({ attributes: {} })
    .where("companyId", "=", f.companyId)
    .where("id", "=", rich!.id)
    .execute();
  expect(await read(sale.shipmentId)).toEqual({});
});

test("a multi-unit line preserves the clerk's scan slots in posted debit order", async ({
  company: f,
  client
}) => {
  await stampCutover(f);
  const units = await stockSerials(f);
  const sale = await createPackedShipment(f, f.assemblyId, "two", "", 2);
  const ctx = operationContext(f, client, USER);
  // Pick the newer $22 unit in slot zero, the older $40 unit in slot one.
  for (const [index, unit] of [
    [1, units[0]!],
    [0, units[1]!]
  ] as const) {
    expect(
      (
        await assignShipmentLineEntity(ctx, {
          shipmentId: sale.shipmentId,
          shipmentLineId: sale.shipmentLineId,
          trackingType: "serial",
          trackedEntityId: unit.id,
          index
        })
      ).error
    ).toBeNull();
  }
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: sale.shipmentId },
      postShipment
    )
  );
  const debits = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "documentLineId"])
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", sale.shipmentId)
    .where("documentType", "=", "Sales Shipment")
    .where("quantity", "=", -1)
    .orderBy("entryNumber")
    .execute();
  expect(debits).toEqual(
    [units[1]!, units[0]!].map((unit) => ({
      trackedEntityId: unit.id,
      documentLineId: sale.shipmentLineId
    }))
  );
  await f.db
    .updateTable("trackedEntity")
    .set({ attributes: {} })
    .where("companyId", "=", f.companyId)
    .where(
      "id",
      "in",
      units.map((u) => u.id)
    )
    .execute();
  const tracking = await getShipmentTracking(ctx, {
    shipmentId: sale.shipmentId
  });
  expect(tracking.error).toBeNull();
  expect(
    tracking.data?.map((u) => [
      u.id,
      u.readableId,
      (u.attributes as TrackedEntityAttributes)["Shipment Line Index"]
    ])
  ).toEqual([
    [units[1]!.id, "SN-22", 0],
    [units[0]!.id, "SN-40", 1]
  ]);
});

test("posted return slots distinguish two lines of the same item after their serials move", async ({
  company: f,
  client
}) => {
  const [rich, cheap] = await stockSerials(f);
  const doc = await createPackedShipment(
    f,
    f.assemblyId,
    "historical-ship-back"
  );
  const secondLine = f.prefix + "-second-ship-back-line";
  const activityId = f.prefix + "-posted-ship-back";
  // Restore an archived posting. Both units have since been picked on
  // other documents, so only physical activity inputs belong to this one.
  await seed(f, async (trx) => {
    await trx
      .updateTable("shipment")
      .set({ status: "Posted", sourceDocument: "Sales Return Order" })
      .where("companyId", "=", f.companyId)
      .where("id", "=", doc.shipmentId)
      .execute();
    const line = await trx
      .updateTable("shipmentLine")
      .set({ shippedQuantity: 1 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", doc.shipmentLineId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("shipmentLine")
      .values({ ...line, id: secondLine })
      .execute();
    await trx
      .insertInto("trackedActivity")
      .values({
        id: activityId,
        type: "Return Shipment",
        sourceDocument: "Shipment",
        sourceDocumentId: doc.shipmentId,
        attributes: {
          "Shipment Slots": [
            { id: rich!.id, lineId: secondLine, index: 0 },
            { id: cheap!.id, lineId: doc.shipmentLineId, index: 0 }
          ]
        },
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("trackedActivityInput")
      .values(
        [rich!, cheap!].map((unit) => ({
          trackedActivityId: activityId,
          trackedEntityId: unit.id,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  const ctx = operationContext(f, client, USER);
  const read = async () =>
    unwrap(await getShipmentTracking(ctx, { shipmentId: doc.shipmentId })).map(
      (unit) => ({
        id: unit.id,
        lineId: (unit.attributes as TrackedEntityAttributes)["Shipment Line"]
      })
    );
  const expected = [
    { id: rich!.id, lineId: secondLine },
    { id: cheap!.id, lineId: doc.shipmentLineId }
  ];
  expect(await read()).toEqual(expect.arrayContaining(expected));
  // A pre-upgrade activity records just the two inputs. A surviving tag
  // identifies one line and leaves the other as the only possible slot.
  await f.db
    .updateTable("trackedActivity")
    .set({ attributes: {} })
    .where("companyId", "=", f.companyId)
    .where("id", "=", activityId)
    .execute();
  expect(await read()).toEqual([]);
  await f.db
    .updateTable("trackedEntity")
    .set({
      attributes: {
        Shipment: doc.shipmentId,
        "Shipment Line": secondLine,
        "Shipment Line Index": 0
      }
    })
    .where("companyId", "=", f.companyId)
    .where("id", "=", rich!.id)
    .execute();
  const recovered = await read();
  expect(recovered).toHaveLength(2);
  expect(recovered).toEqual(expect.arrayContaining(expected));
});

test("splitting a picked line keeps both serials in visible slots through posting", async ({
  company: f,
  client
}) => {
  await stampCutover(f);
  const units = await stockSerials(f);
  const ctx = operationContext(f, client, USER);
  const { shipmentId, shipmentLineId } = await createPackedShipment(
    f,
    f.assemblyId,
    "split",
    "",
    2
  );
  for (const [index, unit] of units.entries()) {
    unwrap(
      await assignShipmentLineEntity(ctx, {
        shipmentId,
        shipmentLineId,
        trackingType: "serial",
        trackedEntityId: unit.id,
        index
      })
    );
  }
  const split = (quantity: number) =>
    splitShipmentLine(ctx, {
      shipmentId,
      shipmentLineId,
      locationId: f.locationId,
      quantity
    });
  expect((await split(0.5)).error?.message).toMatch(/quantity to split/i);
  unwrap(await split(1));
  const newLine = await f.db
    .selectFrom("shipmentLine")
    .select(["id", "shippedQuantity"])
    .where("companyId", "=", f.companyId)
    .where("shipmentId", "=", shipmentId)
    .where("id", "!=", shipmentLineId)
    .executeTakeFirstOrThrow();
  expect(newLine.shippedQuantity).toBe(1);
  const tracking = unwrap(await getShipmentTracking(ctx, { shipmentId }));
  expect(tracking).toHaveLength(2);
  for (const [index, lineId] of [shipmentLineId, newLine.id].entries()) {
    expect(
      tracking.find((row) => row.id === units[index]!.id)?.attributes
    ).toMatchObject({
      "Shipment Line": lineId,
      "Shipment Line Index": 0
    });
  }
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId },
      postShipment
    )
  );
  expect(
    await f.db
      .selectFrom("itemLedger")
      .select(["trackedEntityId", "documentLineId", "quantity"])
      .where("companyId", "=", f.companyId)
      .where("documentId", "=", shipmentId)
      .orderBy("trackedEntityId", "desc")
      .execute()
  ).toEqual([
    {
      trackedEntityId: units[0]!.id,
      documentLineId: shipmentLineId,
      quantity: -1
    },
    {
      trackedEntityId: units[1]!.id,
      documentLineId: newLine.id,
      quantity: -1
    }
  ]);
});
