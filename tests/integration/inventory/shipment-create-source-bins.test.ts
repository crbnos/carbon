// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// A new shipment line for an untracked item names a bin that holds the stock,
// so the post takes it from there. Before, a warehouse transfer line with no
// From bin and every return order line posted at "no storage unit", which went
// negative while the real bin kept its stock. A return draws held units
// (quarantine, rejected) first: returned and rejected stock is set aside there.

import {
  createCompany,
  type Company,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { postShipment } from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

describe("shipment create source bins", () => {
  let f: Company;
  let binA: string;
  let binB: string;
  let quarantine: string;
  let otherBin: string;
  // An empty bin at the From location, for a line that names its bin.
  let otherEmptyBin: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    binA = `${f.prefix}-a`;
    binB = `${f.prefix}-b`;
    quarantine = `${f.prefix}-q`;
    otherBin = `${f.prefix}-other`;
    otherEmptyBin = `${f.prefix}-other-empty`;
    await seedBatch(f, (trx) =>
      trx
        .insertInto("storageUnit")
        .values([
          ...[binA, binB].map((id) => ({
            id,
            name: id,
            locationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          })),
          {
            id: quarantine,
            name: quarantine,
            locationId: f.locationId,
            nettable: false,
            effectiveNettable: false,
            companyId: f.companyId,
            createdBy: USER
          },
          ...[otherBin, otherEmptyBin].map((id) => ({
            id,
            name: id,
            locationId: f.otherLocationId,
            companyId: f.companyId,
            createdBy: USER
          }))
        ])
        .execute()
    );
  });

  const newItem = async (key: string) => {
    const id = `${f.prefix}-item-${key}`;
    await seedBatch(f, (trx) =>
      trx
        .insertInto("item")
        .values({
          id,
          readableId: id,
          name: id,
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  };

  const stock = (
    itemId: string,
    rows: {
      storageUnitId: string | null;
      quantity: number;
      locationId?: string;
      projectId?: string;
    }[]
  ) =>
    seedBatch(f, (trx) =>
      trx
        .insertInto("itemLedger")
        .values(
          rows.map((row) => ({
            entryType: "Positive Adjmt." as const,
            documentType: "Direct Transfer" as const,
            itemId,
            locationId: row.locationId ?? f.locationId,
            storageUnitId: row.storageUnitId,
            projectId: row.projectId ?? null,
            quantity: row.quantity,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute()
    );

  const shipmentLineBins = async (shipmentId: string) =>
    (
      await f.db
        .selectFrom("shipmentLine")
        .select(["itemId", "storageUnitId", "shippedQuantity"])
        .where("shipmentId", "=", shipmentId)
        .where("companyId", "=", f.companyId)
        // Lines inserted together share a createdAt: order by quantity.
        .orderBy("shippedQuantity", "desc")
        .execute()
    ).map((line) => line.storageUnitId);

  const shipWarehouseTransfer = async (
    key: string,
    lines: { itemId: string; quantity: number; fromStorageUnitId?: string }[]
  ) => {
    const warehouseTransferId = `${f.prefix}-wt-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("warehouseTransfer")
        .values({
          id: warehouseTransferId,
          transferId: `WT-${key}`,
          fromLocationId: f.otherLocationId,
          toLocationId: f.locationId,
          status: "To Ship and Receive",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("warehouseTransferLine")
        .values(
          lines.map((line) => ({
            transferId: warehouseTransferId,
            itemId: line.itemId,
            quantity: line.quantity,
            fromLocationId: f.otherLocationId,
            fromStorageUnitId: line.fromStorageUnitId ?? null,
            toLocationId: f.locationId,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    const shipment = unwrap(
      await invokeCreate(handlesOf(f.ctx), {
        type: "shipmentFromWarehouseTransfer",
        warehouseTransferId
      })
    ) as { id: string };
    return shipmentLineBins(shipment.id);
  };

  const shipPurchaseReturn = async (
    key: string,
    lines: { itemId: string; quantity: number; purchaseOrderLineId?: string }[],
    beforeCreate?: (returnLineIds: string[]) => Promise<void>
  ) => {
    const returnId = `${f.prefix}-pro-${key}`;
    const returnLineIds = lines.map((_, i) => `${returnId}-line-${i}`);
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("purchaseReturnOrder")
        .values({
          id: returnId,
          purchaseReturnOrderId: `PRO-${key}`,
          supplierId: f.supplierId,
          currencyCode: "USD",
          orderDate: f.today,
          locationId: f.locationId,
          status: "To Ship",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseReturnOrderLine")
        .values(
          lines.map((line, i) => ({
            id: returnLineIds[i],
            purchaseReturnOrderId: returnId,
            itemId: line.itemId,
            quantity: line.quantity,
            purchaseOrderLineId: line.purchaseOrderLineId ?? null,
            lineNumber: i + 1,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    await beforeCreate?.(returnLineIds);
    const shipment = unwrap(
      await invokeCreate(handlesOf(f.ctx), {
        type: "shipmentFromPurchaseReturnOrder",
        purchaseReturnOrderId: returnId,
        locationId: f.locationId
      })
    ) as { id: string };
    lastShipmentId = shipment.id;
    return shipmentLineBins(shipment.id);
  };
  let lastShipmentId = "";

  /**
   * A Failed receipt lot of `quantity` written off in quarantine, its NCR
   * linked to the return line, as an inspection reject leaves it.
   */
  const writeOffLot = (
    key: string,
    item: string,
    returnLineId: string,
    quantity: number
  ) => {
    const inspectionId = `${f.prefix}-lot-${key}`;
    const ncrId = `${f.prefix}-ncr-${key}`;
    return seedBatch(f, async (trx) => {
      const type = await trx
        .insertInto("nonConformanceType")
        .values({
          name: `${f.prefix} ${key}`,
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("nonConformance")
        .values({
          id: ncrId,
          nonConformanceId: `NCR-${f.prefix}-${key}`,
          name: "Rejected at receipt",
          source: "Internal",
          locationId: f.locationId,
          nonConformanceTypeId: type.id,
          openDate: f.today,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("inspection")
        .values({
          id: inspectionId,
          inspectionId: `${f.prefix}-INS-${key}`,
          itemId: item,
          lotSize: quantity,
          samplingStandard: "ANSI_Z1_4",
          samplingPlanType: "All",
          sampleSize: quantity,
          acceptanceNumber: 0,
          rejectionNumber: 1,
          sourceDocument: "Receipt",
          sourceDocumentId: `${f.prefix}-receipt-${key}`,
          sourceDocumentLineId: `${f.prefix}-receipt-line-${key}`,
          storageUnitId: quarantine,
          status: "Failed",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformanceInspection")
        .values({
          nonConformanceId: ncrId,
          inspectionId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("nonConformancePurchaseReturnOrderLine")
        .values({
          nonConformanceId: ncrId,
          purchaseReturnOrderId: `${f.prefix}-pro-${key}`,
          purchaseReturnOrderLineId: returnLineId,
          purchaseReturnOrderReadableId: `PRO-${key}`,
          quantity,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      // The reject received the lot into quarantine and wrote it off there.
      await trx
        .insertInto("itemLedger")
        .values(
          [quantity, -quantity].map((rowQuantity) => ({
            entryType:
              rowQuantity > 0
                ? ("Positive Adjmt." as const)
                : ("Negative Adjmt." as const),
            documentType: "Inbound Inspection" as const,
            documentId: inspectionId,
            itemId: item,
            locationId: f.locationId,
            storageUnitId: quarantine,
            quantity: rowQuantity,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
  };

  const shipSalesReturn = async (
    key: string,
    lines: { itemId: string; quantityReceived: number }[]
  ) => {
    const returnId = `${f.prefix}-rma-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("salesReturnOrder")
        .values({
          id: returnId,
          salesReturnOrderId: `RMA-${key}`,
          customerId: f.customerId,
          currencyCode: "USD",
          orderDate: f.today,
          locationId: f.locationId,
          status: "Completed",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesReturnOrderLine")
        .values(
          lines.map((line) => ({
            salesReturnOrderId: returnId,
            itemId: line.itemId,
            quantity: line.quantityReceived,
            quantityReceived: line.quantityReceived,
            returnType: "Return to Stock" as const,
            disposition: "Return to Customer" as const,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    const shipment = unwrap(
      await invokeCreate(handlesOf(f.ctx), {
        type: "shipmentFromSalesReturnOrder",
        salesReturnOrderId: returnId,
        locationId: f.locationId
      })
    ) as { id: string };
    return shipmentLineBins(shipment.id);
  };

  /** Ships a sales order whole (`by: "order"`) or by its only line. */
  const shipSalesOrder = async (
    key: string,
    lines: { itemId: string; quantity: number; storageUnitId?: string }[],
    by: "order" | "line" = "order"
  ) => {
    const salesOrderId = `${f.prefix}-so-${key}`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("salesOrder")
        .values({
          id: salesOrderId,
          salesOrderId: `SO-${key}`,
          customerId: f.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesOrderShipment")
        .values({ id: salesOrderId, companyId: f.companyId })
        .execute();
      await trx
        .insertInto("salesOrderLine")
        .values(
          lines.map((line, i) => ({
            id: `${salesOrderId}-line-${i}`,
            salesOrderId,
            salesOrderLineType: "Part" as const,
            itemId: line.itemId,
            saleQuantity: line.quantity,
            unitPrice: 25,
            methodType: "Pull from Inventory" as const,
            unitOfMeasureCode: "EA",
            locationId: f.locationId,
            storageUnitId: line.storageUnitId ?? null,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    const shipment = unwrap(
      await invokeCreate(
        handlesOf(f.ctx),
        by === "order"
          ? {
              type: "shipmentFromSalesOrder",
              salesOrderId,
              locationId: f.locationId
            }
          : {
              type: "shipmentFromSalesOrderLine",
              salesOrderLineId: `${salesOrderId}-line-0`,
              locationId: f.locationId
            }
      )
    );
    return shipmentLineBins(shipment.id);
  };

  test("a warehouse transfer line with no From bin ships from the bin that holds the stock", async () => {
    const item = await newItem("wt-no-bin");
    await stock(item, [
      { storageUnitId: otherBin, quantity: 5, locationId: f.otherLocationId },
      // Stock at the To location is not the From location's.
      { storageUnitId: binA, quantity: 50 }
    ]);
    expect(
      await shipWarehouseTransfer("no-bin", [{ itemId: item, quantity: 3 }])
    ).toEqual([otherBin]);
  });

  test("a warehouse transfer line keeps the From bin it names", async () => {
    const item = await newItem("wt-named");
    await stock(item, [
      { storageUnitId: otherBin, quantity: 5, locationId: f.otherLocationId }
    ]);
    expect(
      await shipWarehouseTransfer("named", [
        { itemId: item, quantity: 3, fromStorageUnitId: otherEmptyBin }
      ])
    ).toEqual([otherEmptyBin]);
  });

  test("two warehouse transfer lines of one item do not count the same stock", async () => {
    const item = await newItem("wt-two");
    await stock(item, [
      { storageUnitId: otherBin, quantity: 3, locationId: f.otherLocationId },
      { storageUnitId: null, quantity: 2, locationId: f.otherLocationId }
    ]);
    expect(
      await shipWarehouseTransfer("two", [
        { itemId: item, quantity: 3 },
        { itemId: item, quantity: 2 }
      ])
    ).toEqual([otherBin, null]);
  });

  test("a purchase return line ships from the quarantine unit before a fuller nettable bin", async () => {
    const item = await newItem("pro-held");
    await stock(item, [
      { storageUnitId: quarantine, quantity: 2 },
      { storageUnitId: binA, quantity: 20 }
    ]);
    expect(
      await shipPurchaseReturn("held", [{ itemId: item, quantity: 2 }])
    ).toEqual([quarantine]);
  });

  test("a purchase return line skips held stock another receipt's open lot holds", async () => {
    const item = await newItem("pro-lot-held");
    await stock(item, [
      { storageUnitId: quarantine, quantity: 10 },
      { storageUnitId: binA, quantity: 3 }
    ]);
    // An open lot of another receipt holds all 10 in quarantine.
    await seedBatch(f, (trx) =>
      trx
        .insertInto("inspection")
        .values({
          inspectionId: `${f.prefix}-INS-PRO-HELD`,
          itemId: item,
          lotSize: 10,
          samplingStandard: "ANSI_Z1_4",
          samplingPlanType: "All",
          sampleSize: 10,
          acceptanceNumber: 0,
          rejectionNumber: 1,
          sourceDocument: "Receipt",
          sourceDocumentId: `${f.prefix}-receipt-pro-held`,
          sourceDocumentLineId: `${f.prefix}-line-pro-held`,
          storageUnitId: quarantine,
          status: "Pending",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    expect(
      await shipPurchaseReturn("lot-held", [{ itemId: item, quantity: 3 }])
    ).toEqual([binA]);
  });

  test("a purchase return line short in every held unit takes a bin that covers it", async () => {
    const item = await newItem("pro-short");
    await stock(item, [
      { storageUnitId: quarantine, quantity: 1 },
      { storageUnitId: binA, quantity: 2 },
      { storageUnitId: binB, quantity: 6 }
    ]);
    expect(
      await shipPurchaseReturn("short", [{ itemId: item, quantity: 4 }])
    ).toEqual([binB]);
  });

  test("a purchase return line with nothing in stock names no bin", async () => {
    const item = await newItem("pro-empty");
    expect(
      await shipPurchaseReturn("empty", [{ itemId: item, quantity: 2 }])
    ).toEqual([null]);
  });

  test("a purchase return line takes the stock of the project its purchase order line received into", async () => {
    const item = await newItem("pro-project");
    const projectId = `${f.prefix}-project`;
    const purchaseOrderId = `${f.prefix}-po-project`;
    const purchaseOrderLineId = `${f.prefix}-pol-project`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("project")
        .values({
          id: projectId,
          name: "Stocked project",
          identifier: "SP",
          status: "Released",
          costTreatment: "Expense",
          projectStock: true,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ supplierId: f.supplierId, companyId: f.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("purchaseOrder")
        .values({
          id: purchaseOrderId,
          purchaseOrderId: "PO-project",
          supplierId: f.supplierId,
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "To Receive and Invoice",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderLine")
        .values({
          id: purchaseOrderLineId,
          purchaseOrderId,
          purchaseOrderLineType: "Part",
          itemId: item,
          purchaseQuantity: 10,
          supplierUnitPrice: 10,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: f.locationId,
          projectId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
    // Common stock in quarantine; the project's own stock in bin B.
    await stock(item, [
      { storageUnitId: quarantine, quantity: 10 },
      { storageUnitId: binB, quantity: 3, projectId }
    ]);
    expect(
      await shipPurchaseReturn("project", [
        { itemId: item, quantity: 2, purchaseOrderLineId }
      ])
    ).toEqual([binB]);
  });

  test("a purchase return line whose stock an inspection reject wrote off takes a bin like any other line", async () => {
    const item = await newItem("pro-write-off");
    await stock(item, [{ storageUnitId: binA, quantity: 20 }]);
    const bins = await shipPurchaseReturn(
      "write-off",
      [{ itemId: item, quantity: 2 }],
      (returnLineIds) => writeOffLot("write-off", item, returnLineIds[0]!, 2)
    );
    // The post puts the write-off back in the line's bin and ships from
    // it, so the two net in that bin.
    expect(bins).toEqual([binA]);
  });

  test("a partly written-off purchase return line posts the write-off back in its bin and ships from it", async () => {
    const item = await newItem("pro-partial-wo");
    await stock(item, [{ storageUnitId: binA, quantity: 6 }]);
    const bins = await shipPurchaseReturn(
      "partial-wo",
      [{ itemId: item, quantity: 10 }],
      (returnLineIds) => writeOffLot("partial-wo", item, returnLineIds[0]!, 4)
    );
    expect(bins).toEqual([binA]);

    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-shipment",
        { type: "post", shipmentId: lastShipmentId },
        postShipment
      )
    );
    // 4 put back and 10 shipped in A: A, quarantine and no bin all end at 0.
    const rows = await f.db
      .selectFrom("itemLedger")
      .select([
        "storageUnitId",
        (eb) => eb.fn.sum<number>("quantity").as("quantity")
      ])
      .where("itemId", "=", item)
      .where("companyId", "=", f.companyId)
      .groupBy("storageUnitId")
      .execute();
    expect(rows.filter((row) => Math.abs(Number(row.quantity)) > 1e-9)).toEqual(
      []
    );
  });

  test("a sales return line ships from the unit the returned stock is held in", async () => {
    const item = await newItem("rma-held");
    await stock(item, [
      { storageUnitId: quarantine, quantity: 2 },
      { storageUnitId: binA, quantity: 20 }
    ]);
    expect(
      await shipSalesReturn("held", [{ itemId: item, quantityReceived: 2 }])
    ).toEqual([quarantine]);
  });

  test("a sales return line with nothing in stock names no bin", async () => {
    const item = await newItem("rma-empty");
    expect(
      await shipSalesReturn("empty", [{ itemId: item, quantityReceived: 2 }])
    ).toEqual([null]);
  });

  // The whole order and one line of it are shipped by two branches.
  for (const by of ["order", "line"] as const) {
    const shipped = by === "order" ? "sales order" : "sales order line";
    test(`a ${shipped} with no bin ships from the bin that covers it, not a fuller quarantine unit`, async () => {
      const item = await newItem(`so-no-bin-${by}`);
      await stock(item, [
        { storageUnitId: quarantine, quantity: 20 },
        { storageUnitId: binA, quantity: 2 },
        { storageUnitId: binB, quantity: 5 },
        {
          storageUnitId: otherBin,
          quantity: 50,
          locationId: f.otherLocationId
        }
      ]);
      expect(
        await shipSalesOrder(
          `no-bin-${by}`,
          [{ itemId: item, quantity: 4 }],
          by
        )
      ).toEqual([binB]);
    });

    test(`a ${shipped} keeps the bin it names, even one that is short`, async () => {
      const item = await newItem(`so-named-${by}`);
      await stock(item, [
        { storageUnitId: binA, quantity: 1 },
        { storageUnitId: binB, quantity: 5 }
      ]);
      expect(
        await shipSalesOrder(
          `named-${by}`,
          [{ itemId: item, quantity: 4, storageUnitId: binA }],
          by
        )
      ).toEqual([binA]);
    });

    test(`a ${shipped} whose only stock is quarantined names no bin`, async () => {
      const item = await newItem(`so-quarantined-${by}`);
      await stock(item, [{ storageUnitId: quarantine, quantity: 20 }]);
      expect(
        await shipSalesOrder(
          `quarantined-${by}`,
          [{ itemId: item, quantity: 4 }],
          by
        )
      ).toEqual([null]);
    });
  }

  test("two sales order lines of one item do not count the same stock", async () => {
    const item = await newItem("so-two");
    await stock(item, [
      { storageUnitId: binA, quantity: 3 },
      { storageUnitId: binB, quantity: 3 }
    ]);
    const bins = await shipSalesOrder("two", [
      { itemId: item, quantity: 3 },
      { itemId: item, quantity: 3 }
    ]);
    // Either line may come first.
    expect(bins.sort()).toEqual([binA, binB]);
  });

  test("a posted shipment is not filled again from its order", async () => {
    const item = await newItem("so-posted");
    await stock(item, [{ storageUnitId: binA, quantity: 5 }]);
    await shipSalesOrder("posted", [{ itemId: item, quantity: 2 }]);
    const salesOrderId = `${f.prefix}-so-posted`;
    const shipment = await f.db
      .updateTable("shipment")
      .set({ status: "Posted" })
      .where("sourceDocumentId", "=", salesOrderId)
      .returning("id")
      .executeTakeFirstOrThrow();
    const lines = () =>
      f.db
        .selectFrom("shipmentLine")
        .select(["id", "shippedQuantity"])
        .where("shipmentId", "=", shipment.id)
        .execute();
    const before = await lines();

    const again = await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId,
      shipmentId: shipment.id
    });

    expect(again.error?.message).toBe("Cannot re-source a Posted shipment");
    expect(await lines()).toEqual(before);
  });
});
