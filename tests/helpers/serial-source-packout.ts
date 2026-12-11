// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A pack-out job whose finished unit takes the serial number of one marked
// component, built through the real job, method and issue operations.

import type { PostingHandles } from "@carbon/api/postings.server";
import { sql } from "kysely";
import { expect } from "vitest";
import {
  assignShipmentSerial,
  getSerialNumbersForItem,
  issueMaterial,
  postInventoryAdjustment,
  postShipment
} from "~/modules/inventory/inventory.service";
import { releaseJobs } from "~/modules/production/production.server";
import {
  getJobReceiptPreview,
  insertJob
} from "~/modules/production/production.service";
import {
  getReceiptConfirmation,
  getTrackedReceiptQuantity
} from "~/modules/production/ui/Jobs/job-complete-logic";
import { invokePosting } from "~/modules/shared/shared.service";
import { type Company, seed, stampCutover, USER, unwrap } from "./company";
import { handlesOf } from "./handles";
import { getTestServiceRoleClient, operationContext } from "./supabase";

export type PackoutFixture = {
  company: Company;
  compItemId: string;
  salesItemId: string;
  cartonItemId: string;
  makeMethodId: string;
  methodOpId: string;
  methodMaterialId: string;
  workCenterId: string;
  processId: string;
  scrapReasonId: string;
  stockBinId: string;
  stagedBinId: string;
  fgBinId: string;
  fgAltBinId: string;
  jobId: string;
  jobReadableId: string;
  jobMakeMethodId: string;
  operationId: string;
  jobMaterialId: string;
  cartonMaterialId?: string;
  units: Array<{ id: string; readableId: string }>;
  sources: Array<{ id: string; readableId: string; unitCost: number }>;
};

export async function createPackoutFixture(
  company: Company,
  opts: {
    key?: string;
    quantity?: number;
    serialSource?: boolean;
    deferredSeed?: boolean;
    withCarton?: boolean;
    withDuplicateSkuLine?: boolean;
    withSequence?: boolean;
    costingMethod?: "FIFO" | "Average" | "Standard";
    sourceSpecs?: Array<{
      serial: string;
      cost: number;
      bin?: "stock" | "staged";
    }>;
    stagePicks?: boolean;
    cutover?: boolean;
  } = {}
): Promise<PackoutFixture> {
  const {
    key = "pk",
    quantity = 2,
    serialSource = true,
    deferredSeed = false,
    withCarton = false,
    withDuplicateSkuLine = false,
    withSequence = false,
    costingMethod = "FIFO",
    sourceSpecs = [
      { serial: "SN-102", cost: 40, bin: "staged" },
      { serial: "SN-101", cost: 22, bin: "staged" }
    ],
    stagePicks = true,
    cutover = true
  } = opts;

  if (cutover) {
    await stampCutover(company);
  }

  const p = `${company.prefix}-${key}`;
  const compItemId = `${p}-comp`;
  const salesItemId = `${p}-sales`;
  const cartonItemId = `${p}-carton`;
  let makeMethodId = `${p}-mm`;
  const methodOpId = `${p}-mop`;
  const methodMaterialId = `${p}-mmat`;
  const workCenterId = `${p}-wc`;
  const processId = `${p}-proc`;
  const scrapReasonId = `${p}-scrap`;
  const stockBinId = `${p}-bin-stock`;
  const stagedBinId = `${p}-bin-stage`;
  const fgBinId = `${p}-bin-fg`;
  const fgAltBinId = `${p}-bin-fg-alt`;

  await seed(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "job",
        name: "job",
        prefix: "JOB-",
        companyId: company.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();

    await trx
      .insertInto("scrapReason")
      .values({
        id: scrapReasonId,
        name: `Damaged ${key}`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    await trx
      .insertInto("storageUnit")
      .values([
        {
          id: stockBinId,
          name: `${key}-STOCK`,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: stagedBinId,
          name: `${key}-STAGE`,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: fgBinId,
          name: `${key}-FG`,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: fgAltBinId,
          name: `${key}-FG-ALT`,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();

    await trx
      .insertInto("item")
      .values([
        {
          id: compItemId,
          readableId: `${p}-COMP`,
          name: "Subassembly Component",
          type: "Part",
          itemTrackingType: "Serial",
          replenishmentSystem: "Buy",
          sourcingType: "Specified",
          defaultMethodType: "Pull from Inventory",
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: salesItemId,
          readableId: `${p}-PACK`,
          name: "Boxed Sales Part",
          type: "Part",
          itemTrackingType: "Serial",
          replenishmentSystem: "Make",
          sourcingType: "Specified",
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: cartonItemId,
          readableId: `${p}-BOX`,
          name: "Packout Carton",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          sourcingType: "Specified",
          defaultMethodType: "Pull from Inventory",
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();

    await trx
      .updateTable("itemCost")
      .set({ costingMethod, unitCost: sourceSpecs[0]?.cost ?? 10 })
      .where("itemId", "=", compItemId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod, unitCost: 0 })
      .where("itemId", "=", salesItemId)
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod, unitCost: 0 })
      .where("itemId", "=", cartonItemId)
      .where("companyId", "=", company.companyId)
      .execute();

    if (withSequence) {
      await trx
        .insertInto("itemSerialSequence")
        .values({
          itemId: salesItemId,
          companyId: company.companyId,
          prefix: "PKG-",
          suffix: "",
          next: 0,
          step: 1,
          size: 4,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("companySettings")
        .set({
          serialNumberTiming: deferredSeed ? "production" : "jobCreation"
        })
        .where("id", "=", company.companyId)
        .execute();
    }

    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: `Packout Process ${key}`,
        processType: "Assembly",
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("workCenter")
      .values({
        id: workCenterId,
        name: `Packout Bench ${key}`,
        locationId: company.locationId,
        laborRate: 0,
        overheadRate: 0,
        machineRate: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const existingMethod = await trx
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", salesItemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirst();
    if (existingMethod) {
      makeMethodId = existingMethod.id;
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("id", "=", makeMethodId)
        .execute();
    } else {
      await trx
        .insertInto("makeMethod")
        .values({
          id: makeMethodId,
          itemId: salesItemId,
          version: 1,
          status: "Active",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("methodOperation")
      .values({
        id: methodOpId,
        makeMethodId,
        order: 1,
        operationOrder: "After Previous",
        operationType: "Assembly",
        processId,
        workCenterId,
        description: "Pack-out Station",
        setupTime: 0,
        laborTime: 0,
        machineTime: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        id: methodMaterialId,
        makeMethodId,
        methodOperationId: methodOpId,
        itemId: compItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        sourcingType: "Specified",
        quantity: 1,
        unitOfMeasureCode: "EA",
        order: 1,
        isSerialSource: serialSource,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    if (withDuplicateSkuLine) {
      await trx
        .insertInto("methodMaterial")
        .values({
          id: `${p}-mmat-dup`,
          makeMethodId,
          methodOperationId: methodOpId,
          itemId: compItemId,
          itemType: "Part",
          methodType: "Pull from Inventory",
          sourcingType: "Specified",
          quantity: 1,
          unitOfMeasureCode: "EA",
          order: 2,
          isSerialSource: false,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    if (withCarton) {
      await trx
        .insertInto("methodMaterial")
        .values({
          id: `${p}-mmat-carton`,
          makeMethodId,
          methodOperationId: methodOpId,
          itemId: cartonItemId,
          itemType: "Part",
          methodType: "Pull from Inventory",
          sourcingType: "Specified",
          quantity: 1,
          unitOfMeasureCode: "EA",
          order: 3,
          isSerialSource: false,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });

  // Create job via insertJob so method copy + numbering rules run for real.
  const client = getTestServiceRoleClient();
  const created = await insertJob(client, company.db, {
    itemId: salesItemId,
    quantity,
    locationId: company.locationId,
    storageUnitId: fgBinId,
    companyId: company.companyId,
    createdBy: USER,
    status: "Draft"
  });
  expect(created.error).toBeNull();
  const jobId = created.data!.id;
  const jobReadableId = created.data!.jobId;

  // Release the job cleanly through releaseJobs (checks routing & numbering).
  const released = await releaseJobs(operationContext(company, client, USER), {
    jobIds: [jobId]
  });
  expect(released.error).toBeNull();

  const rootMethod = await company.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("companyId", "=", company.companyId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();

  const op = await company.db
    .selectFrom("jobOperation")
    .select("id")
    .where("jobId", "=", jobId)
    .where("jobMakeMethodId", "=", rootMethod.id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  const mats = await company.db
    .selectFrom("jobMaterial")
    .select(["id", "itemId", "isSerialSource"])
    .where("jobId", "=", jobId)
    .where("jobMakeMethodId", "=", rootMethod.id)
    .where("companyId", "=", company.companyId)
    .orderBy("order", "asc")
    .execute();

  const primaryMat =
    mats.find((m) => m.isSerialSource) ??
    mats.find((m) => m.itemId === compItemId)!;
  const cartonMat = mats.find((m) => m.itemId === cartonItemId);

  // Set job status to In Progress and arrange pre-created vs deferred output units.
  const units: Array<{ id: string; readableId: string }> = [];
  await seed(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "In Progress", storageUnitId: fgBinId })
      .where("id", "=", jobId)
      .execute();

    if (deferredSeed) {
      await trx
        .deleteFrom("trackedEntity")
        .where("companyId", "=", company.companyId)
        .where(sql<boolean>`attributes->>'Job Make Method' = ${rootMethod.id}`)
        .execute();
      const seedId = `${p}-seed`;
      await trx
        .insertInto("trackedEntity")
        .values({
          id: seedId,
          readableId: "",
          quantity,
          status: "Available",
          sourceDocument: "Job",
          sourceDocumentId: jobId,
          sourceDocumentReadableId: jobReadableId,
          itemId: salesItemId,
          attributes: {
            Job: jobId,
            "Job Make Method": rootMethod.id,
            "Job Operation": op.id
          },
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      units.push({ id: seedId, readableId: "" });
    } else {
      const existing = await trx
        .selectFrom("trackedEntity")
        .select(["id", "readableId", "quantity"])
        .where("companyId", "=", company.companyId)
        .where(sql<boolean>`attributes->>'Job Make Method' = ${rootMethod.id}`)
        .execute();
      if (
        existing.length === quantity &&
        existing.every((u) => u.quantity === 1)
      ) {
        for (const u of existing) {
          units.push({ id: u.id, readableId: u.readableId ?? "" });
        }
      } else {
        await trx
          .deleteFrom("trackedEntity")
          .where("companyId", "=", company.companyId)
          .where(
            sql<boolean>`attributes->>'Job Make Method' = ${rootMethod.id}`
          )
          .execute();
        for (let i = 0; i < quantity; i++) {
          const uid = `${p}-out-${i + 1}`;
          const label = serialSource ? "" : `ORD-00${i + 1}`;
          await trx
            .insertInto("trackedEntity")
            .values({
              id: uid,
              readableId: label,
              quantity: 1,
              status: "Available",
              sourceDocument: "Job",
              sourceDocumentId: jobId,
              sourceDocumentReadableId: jobReadableId,
              itemId: salesItemId,
              attributes: {
                Job: jobId,
                "Job Make Method": rootMethod.id,
                "Job Operation": op.id
              },
              companyId: company.companyId,
              createdBy: USER
            })
            .execute();
          units.push({ id: uid, readableId: label });
        }
      }
    }

    if (withCarton && cartonMat) {
      await trx
        .updateTable("jobMaterial")
        .set({ storageUnitId: stagedBinId })
        .where("id", "=", cartonMat.id)
        .execute();
    }
    await trx
      .updateTable("jobMaterial")
      .set({ storageUnitId: stagePicks ? stagedBinId : stockBinId })
      .where("id", "=", primaryMat.id)
      .execute();
  });

  // Stock each serialized component at its exact cost via Positive Adjustment.
  const sources: Array<{ id: string; readableId: string; unitCost: number }> =
    [];
  for (const spec of sourceSpecs) {
    await company.db
      .updateTable("itemCost")
      .set({ unitCost: spec.cost })
      .where("itemId", "=", compItemId)
      .where("companyId", "=", company.companyId)
      .execute();

    const bin = spec.bin === "stock" ? stockBinId : stagedBinId;
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Positive Adjmt.",
          itemId: compItemId,
          locationId: company.locationId,
          storageUnitId: bin,
          quantity: 1,
          readableId: spec.serial
        },
        postInventoryAdjustment
      )
    );
    const te = await company.db
      .selectFrom("trackedEntity")
      .select(["id", "readableId"])
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", compItemId)
      .where("readableId", "=", spec.serial)
      .where("status", "=", "Available")
      .orderBy("createdAt", "desc")
      .executeTakeFirstOrThrow();
    // A positive adjustment at a zero item cost still values the unit from
    // the item's earlier cost, so set the unit's own layer to its stated cost:
    // the valuation proofs need a booked $0 issue against a positive cost.
    await seed(company, async (trx) => {
      await trx
        .updateTable("costLedger")
        .set({ cost: spec.cost, nominalCost: spec.cost })
        .where("companyId", "=", company.companyId)
        .where("trackedEntityId", "=", te.id)
        .where("itemLedgerType", "=", "Positive Adjmt.")
        .execute();
    });
    sources.push({
      id: te.id,
      readableId: te.readableId!,
      unitCost: spec.cost
    });
  }

  if (withCarton) {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-inventory-adjustment",
        {
          adjustmentType: "Positive Adjmt.",
          itemId: cartonItemId,
          locationId: company.locationId,
          storageUnitId: stagedBinId,
          quantity: quantity + 2
        },
        postInventoryAdjustment
      )
    );
  }

  // Stage a Picking List for the job so partial receipt must preserve sibling's
  // staged pick/bin/qty and final completion sweeps remainders once.
  if (stagePicks && sources.length > 0) {
    const pickingListId = `${p}-pick`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("pickingList")
        .values({
          id: pickingListId,
          pickingListId: `PK-${key}`,
          locationId: company.locationId,
          status: "Completed",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("pickingListLine")
        .values({
          id: `${p}-pick-line`,
          pickingListId,
          jobId,
          itemId: compItemId,
          jobMaterialId: primaryMat.id,
          jobOperationId: op.id,
          storageUnitId: stockBinId,
          toStorageUnitId: stagedBinId,
          quantityToPick: sources.length,
          quantityPicked: sources.length,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
  }

  return {
    company,
    compItemId,
    salesItemId,
    cartonItemId,
    makeMethodId,
    methodOpId,
    methodMaterialId,
    workCenterId,
    processId,
    scrapReasonId,
    stockBinId,
    stagedBinId,
    fgBinId,
    fgAltBinId,
    jobId,
    jobReadableId,
    jobMakeMethodId: rootMethod.id,
    operationId: op.id,
    jobMaterialId: primaryMat.id,
    cartonMaterialId: cartonMat?.id,
    units,
    sources
  };
}

/** Issues one serial source into either a specific output unit or a new/deferred unit. */
export async function issueSource(
  f: PackoutFixture,
  args: {
    sourceId: string;
    outputId?: string;
    materialId?: string;
    attemptId?: string;
    /** Another connection, for a test that interleaves transactions. */
    db?: PostingHandles["db"];
  }
) {
  const handles = { ...handlesOf(f.company.ctx), db: args.db ?? f.company.db };
  if (args.outputId) {
    return invokePosting(
      handles,
      "issue",
      {
        type: "trackedEntitiesToOperation",
        jobOperationId: f.operationId,
        materialId: args.materialId ?? f.jobMaterialId,
        parentTrackedEntityId: args.outputId,
        children: [{ trackedEntityId: args.sourceId, quantity: 1 }],
        attemptId: args.attemptId
      },
      issueMaterial
    );
  }
  return invokePosting(
    handles,
    "issue",
    {
      type: "trackedEntityToNewUnit",
      jobOperationId: f.operationId,
      materialId: args.materialId ?? f.jobMaterialId,
      trackedEntityId: args.sourceId,
      attemptId: args.attemptId
    },
    issueMaterial
  );
}

/** Logs one fitted output complete at the terminal operation under its active
 *  pairing, as the packer does in MES. Only a finished piece can be received. */
export async function logUnitComplete(f: PackoutFixture, outputId: string) {
  const pairing = await f.company.db
    .selectFrom("jobUnitPairing")
    .select("id")
    .where("companyId", "=", f.company.companyId)
    .where("jobId", "=", f.jobId)
    .where("outputId", "=", outputId)
    .where("releasedAt", "is", null)
    .executeTakeFirstOrThrow();
  const logged = await invokePosting(
    handlesOf(f.company.ctx),
    "issue",
    {
      type: "jobOperationSerialComplete",
      jobOperationId: f.operationId,
      trackedEntityId: outputId,
      pairingId: pairing.id,
      quantity: 1
    },
    issueMaterial
  );
  expect(logged.error).toBeNull();
}

/** Builds a paired ERP receipt confirmation from the live preview for `selectUnitIds`. */
export async function buildReceiptConfirmation(
  company: Company,
  jobId: string,
  selectUnitIds?: string[],
  overrideStorageUnitId?: string
) {
  const preview = await getJobReceiptPreview(
    company.db,
    jobId,
    company.companyId
  );
  if (!preview) throw new Error("Missing receipt preview");
  const tracked = getTrackedReceiptQuantity(preview);
  if (!tracked) throw new Error("Expected tracked receipt");
  const eligible =
    tracked.choice.mode === "serials" ? tracked.choice.serials : [];
  const chosen = selectUnitIds
    ? eligible.filter((s) => selectUnitIds.includes(s.id))
    : eligible;
  if (selectUnitIds && chosen.length !== selectUnitIds.length) {
    throw new Error(
      `Receipt preview does not offer ${selectUnitIds.join(", ")}; it offers ${eligible.map((s) => s.id).join(", ") || "nothing"}`
    );
  }
  const confirmation = getReceiptConfirmation(preview, chosen);
  if (!confirmation) throw new Error("Missing receipt confirmation");
  return {
    preview,
    chosen,
    payload: {
      jobId,
      quantityComplete: preview.quantityReceivedToInventory + chosen.length,
      storageUnitId:
        overrideStorageUnitId ?? confirmation.expectedStorageUnitId,
      locationId: confirmation.expectedLocationId,
      ...confirmation
    }
  };
}

/** Creates a Draft Sales Order + Draft Shipment for `salesItemId` and assigns `unitId` to it. */
export async function draftStockShipment(
  f: PackoutFixture,
  unitId: string,
  key: string
) {
  const { company } = f;
  const client = getTestServiceRoleClient();
  const soId = `${company.prefix}-so-${key}`;
  const soLineId = `${company.prefix}-sol-${key}`;
  const shipmentId = `${company.prefix}-shp-${key}`;
  const shipmentLineId = `${company.prefix}-shpl-${key}`;

  await seed(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: soId,
        salesOrderId: `SO-${key}`,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Ship and Invoice",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: soId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        id: soLineId,
        salesOrderId: soId,
        salesOrderLineType: "Part",
        itemId: f.salesItemId,
        saleQuantity: 1,
        unitPrice: 100,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("shipment")
      .values({
        id: shipmentId,
        shipmentId: `SHP-${key}`,
        sourceDocument: "Sales Order",
        sourceDocumentId: soId,
        sourceDocumentReadableId: `SO-${key}`,
        customerId: company.customerId,
        locationId: company.locationId,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("shipmentLine")
      .values({
        id: shipmentLineId,
        shipmentId,
        lineId: soLineId,
        itemId: f.salesItemId,
        shippedQuantity: 1,
        orderQuantity: 1,
        unitOfMeasure: "EA",
        unitPrice: 100,
        requiresSerialTracking: true,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  // Verify the received Job-origin output appears in Show available tracking numbers.
  const available = await getSerialNumbersForItem(
    client,
    {
      itemId: f.salesItemId,
      companyId: company.companyId,
      stockShipment: true
    },
    company.db
  );
  expect(available.error).toBeNull();
  expect((available.data ?? []).some((row) => row.id === unitId)).toBe(true);

  const assigned = await assignShipmentSerial(company.db, {
    companyId: company.companyId,
    shipmentId,
    shipmentLineId,
    trackedEntityId: unitId,
    index: 0
  });
  expect(assigned.trackedEntityId).toBe(unitId);

  return { soId, shipmentId, shipmentLineId };
}

/** Posts a stock shipment `draftStockShipment` made. */
export function postStockShipment(
  f: PackoutFixture,
  shipmentId: string,
  db: PostingHandles["db"] = f.company.db
) {
  return invokePosting(
    { ...handlesOf(f.company.ctx), db },
    "post-shipment",
    { type: "post", shipmentId },
    postShipment
  );
}

/** Creates a Draft Sales Order + Draft Shipment for `salesItemId`, assigns `unitId`, and posts it. */
export async function createAndPostStockShipment(
  f: PackoutFixture,
  unitId: string,
  key: string
) {
  const shipment = await draftStockShipment(f, unitId, key);
  const posted = await postStockShipment(f, shipment.shipmentId);
  expect(posted.error).toBeNull();
  return shipment;
}
