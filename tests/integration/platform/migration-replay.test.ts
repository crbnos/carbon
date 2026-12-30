// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Integration proofs for source-independent master data migration staging,
// side-effect-free preview, atomic commit, idempotent replay, digest conflict
// rejection, crosswalk uniqueness, batch/byte limits, concurrent commit races,
// stale confirmation tokens, tenant/permission isolation, dependency ordering,
// dual-source fixture equivalence, and outbound webhook/sync suppression.

import { classify } from "@carbon/database/database-error";
import {
  MIGRATION_BATCH_MAX_BYTES,
  MIGRATION_BATCH_MAX_ROWS,
  MIGRATION_CHECKPOINT_ENTITY_TYPE,
  migrationIntegrationKey
} from "@carbon/database/migration-batch";
import { type Company, seed, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import type {
  ImportMasterDataBatchInput,
  MigrationMasterDataRowInput
} from "~/modules/shared/shared.models";
import { importMasterDataBatch } from "~/modules/shared/shared.server";
import {
  buildNetSuiteQbdSourceSnapshot,
  buildSage50SourceSnapshot,
  type CanonicalMigrationBundle,
  normalizeNetSuiteQbdSnapshot,
  normalizeSage50Snapshot
} from "../accounting/fixtures/migration-sources";

function baseBatch(
  overrides: Partial<ImportMasterDataBatchInput> & {
    entityType: ImportMasterDataBatchInput["entityType"];
    rows: MigrationMasterDataRowInput[];
  }
): ImportMasterDataBatchInput {
  return {
    sourceSystem: "sage50-us-2026",
    sourceCompanyId: "00142",
    snapshotId: "snap-2026-09-30",
    sourceRevision: "1",
    dryRun: true,
    ...overrides
  };
}

async function countMappings(
  company: Company,
  integration: string,
  entityType?: string
): Promise<number> {
  let query = company.db
    .selectFrom("externalIntegrationMapping")
    .select(sql<number>`count(*)::int`.as("count"))
    .where("companyId", "=", company.companyId)
    .where("integration", "=", integration);
  if (entityType) {
    query = query.where("entityType", "=", entityType);
  }
  const row = await query.executeTakeFirstOrThrow();
  return Number(row.count);
}

/** Import the complete master data graph of a canonical migration bundle. */
async function importCanonicalMasterData(
  company: Company,
  bundle: CanonicalMigrationBundle,
  dryRun: boolean
) {
  const env = {
    sourceSystem: bundle.manifest.sourceSystem,
    sourceCompanyId: bundle.manifest.sourceCompanyId,
    snapshotId: bundle.manifest.snapshotId,
    extractedAt: bundle.manifest.extractedAt,
    sourceRevision: bundle.manifest.lastChangeMarker,
    dryRun
  };

  // 1. Dimensions
  const dimensions = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "dimension",
    rows: bundle.dimensions.map((d) => ({
      externalId: d.sourceDimensionCode,
      sourceObjectType: "dimension",
      data: { name: d.name, entityType: "Custom", active: true }
    }))
  });
  expect(dimensions).toBeOk();

  // 2. Dimension values (referencing parent dimension via parentExternalId)
  const dimensionValues = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "dimensionValue",
    rows: bundle.dimensions.flatMap((d) =>
      d.values.map((v) => ({
        externalId: `${d.sourceDimensionCode}:${v.sourceValueCode}`,
        parentExternalId: d.sourceDimensionCode,
        sourceObjectType: "dimensionValue",
        data: { name: v.name }
      }))
    )
  });
  expect(dimensionValues).toBeOk();

  // 3. Tax codes with rate components linked to company GL account
  const taxCodes = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "taxCode",
    rows: bundle.masterData.taxCodes.map((tc) => ({
      externalId: tc.sourceTaxCodeId,
      sourceObjectType: "tax_code",
      data: {
        name: tc.name,
        calculationType: "Normal",
        reportingCategory: tc.rate === 0 ? "Exempt" : "Standard",
        components: [
          {
            name: `${tc.name} Component`,
            taxPercent: tc.rate,
            taxReceivedAccountId: company.account("payables")
          }
        ]
      }
    }))
  });
  expect(taxCodes).toBeOk();

  // 4. Payment terms
  const paymentTerms = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "paymentTerm",
    rows: bundle.masterData.paymentTerms.map((pt) => ({
      externalId: pt.sourcePaymentTermId,
      sourceObjectType: "payment_term",
      data: {
        name: pt.name,
        daysDue: pt.daysDue,
        daysDiscount: pt.discountDays,
        discountPercentage: pt.discountPercent * 100,
        calculationMethod: "Net",
        active: true
      }
    }))
  });
  expect(paymentTerms).toBeOk();

  // 5. Units of measure (add any unit beyond the seeded EA)
  const extraUnits = [
    ...new Set(bundle.masterData.items.map((i) => i.unitOfMeasure))
  ].filter((code) => code !== "EA");
  if (extraUnits.length > 0) {
    const units = await importMasterDataBatch(company.service, {
      ...env,
      entityType: "unitOfMeasure",
      rows: extraUnits.map((code) => ({
        externalId: `uom:${code}`,
        sourceObjectType: "unitOfMeasure",
        data: { code, name: code }
      }))
    });
    expect(units).toBeOk();
  }

  // 6. Locations
  const locations = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "location",
    rows: bundle.masterData.locations.map((loc) => ({
      externalId: loc.sourceLocationId,
      sourceObjectType: "location",
      data: {
        name: loc.name,
        code: loc.sourceLocationId,
        addressLine1: "100 Manufacturing Way",
        city: "Austin",
        postalCode: "78701",
        timezone: loc.timeZone
      }
    }))
  });
  expect(locations).toBeOk();

  // 7. Storage units referencing locations via parentExternalId
  const locationSourceByKey = new Map(
    bundle.masterData.locations.map((l) => [l.locationKey, l.sourceLocationId])
  );
  const storageUnits = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "storageUnit",
    rows: bundle.masterData.storageUnits.map((su) => ({
      externalId: su.sourceStorageUnitId,
      parentExternalId: locationSourceByKey.get(su.locationKey)!,
      sourceObjectType: "storage_unit",
      data: { name: su.name, nettable: true, active: true }
    }))
  });
  expect(storageUnits).toBeOk();

  // 8. Customers referencing payment terms & tax codes by externalId
  const paymentTermSourceByKey = new Map(
    bundle.masterData.paymentTerms.map((pt) => [
      pt.paymentTermKey,
      pt.sourcePaymentTermId
    ])
  );
  const taxCodeSourceByKey = new Map(
    bundle.masterData.taxCodes.map((tc) => [tc.taxCodeKey, tc.sourceTaxCodeId])
  );
  const customers = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "customer",
    rows: bundle.masterData.customers.map((cust) => ({
      externalId: cust.sourceCustomerId,
      sourceObjectType: "customer",
      currencyCode: cust.currencyCode,
      data: {
        name: cust.name,
        currencyCode: cust.currencyCode,
        paymentTermExternalId: paymentTermSourceByKey.get(cust.paymentTermKey),
        taxCodeExternalId: taxCodeSourceByKey.get(cust.taxCodeKey)
      }
    }))
  });
  expect(customers).toBeOk();

  // 9. Suppliers referencing payment terms by externalId
  const suppliers = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "supplier",
    rows: bundle.masterData.suppliers.map((sup) => ({
      externalId: sup.sourceSupplierId,
      sourceObjectType: "supplier",
      currencyCode: sup.currencyCode,
      data: {
        name: sup.name,
        currencyCode: sup.currencyCode,
        paymentTermExternalId: paymentTermSourceByKey.get(sup.paymentTermKey)
      }
    }))
  });
  expect(suppliers).toBeOk();

  // 10. Items with costing methods, tracking types, and validated GL account
  const items = await importMasterDataBatch(company.service, {
    ...env,
    entityType: "item",
    rows: bundle.masterData.items.map((item) => ({
      externalId: item.sourceItemId,
      sourceObjectType: "item",
      unitOfMeasureCode: item.unitOfMeasure,
      data: {
        readableId: item.sku,
        name: item.name,
        type: "Part",
        itemTrackingType:
          item.trackingType === "Serial" ? "Serial" : "Inventory",
        unitOfMeasureCode: item.unitOfMeasure,
        costingMethod: item.costingMethod,
        standardCost: item.standardCost ?? 0,
        inventoryAccountId:
          item.inventoryAccountKey === "inventory_finished_goods"
            ? company.account("finished-goods")
            : company.account("inventory"),
        active: item.active
      }
    }))
  });
  expect(items).toBeOk();

  return {
    dimensions: dimensions.unwrap(),
    dimensionValues: dimensionValues.unwrap(),
    taxCodes: taxCodes.unwrap(),
    paymentTerms: paymentTerms.unwrap(),
    locations: locations.unwrap(),
    storageUnits: storageUnits.unwrap(),
    customers: customers.unwrap(),
    suppliers: suppliers.unwrap(),
    items: items.unwrap()
  };
}

describe("source-independent migration batch staging and safe replay", () => {
  test("dryRun preview is 100% side-effect free and commit writes records, provenance, and checkpoint atomically", async ({
    company
  }) => {
    const integration = migrationIntegrationKey("sage50-us-2026", "00142");
    const customersBefore = await company.db
      .selectFrom("customer")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();

    const batch = baseBatch({
      entityType: "customer",
      dryRun: true,
      rows: [
        {
          externalId: "00101",
          sourceObjectType: "customer",
          originalDate: "2024-01-15",
          currencyCode: "USD",
          supportingReferences: [{ refType: "legacy", refId: "ARC-00101" }],
          data: { name: "Apex Aerospace Corp", currencyCode: "USD" }
        },
        {
          externalId: "00205",
          sourceObjectType: "customer",
          currencyCode: "USD",
          data: { name: "Beacon Robotics LLC", currencyCode: "USD" }
        }
      ]
    });

    const previewResult = await importMasterDataBatch(company.service, batch);
    expect(previewResult).toBeOk();
    const preview = previewResult.unwrap();
    expect(preview.status).toBe("preview");
    if (preview.status !== "preview") return;

    expect(preview.canCommit).toBe(true);
    expect(preview.confirmationToken).toMatch(
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
    );
    expect(preview.projectedTotals).toEqual({
      totalRows: 2,
      toCreate: 2,
      toUpdate: 0,
      toSkip: 0,
      conflicts: 0,
      errors: 0
    });
    expect(preview.rows.map((r) => r.disposition)).toEqual([
      "create",
      "create"
    ]);

    // Zero writes on preview — neither customer nor externalIntegrationMapping
    const customersAfterPreview = await company.db
      .selectFrom("customer")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(customersAfterPreview.count).toBe(customersBefore.count);
    expect(await countMappings(company, integration)).toBe(0);

    // Atomic commit with confirmationToken
    const commitResult = await importMasterDataBatch(company.service, {
      ...batch,
      dryRun: false,
      confirmationToken: preview.confirmationToken!
    });
    expect(commitResult).toBeOk();
    const committed = commitResult.unwrap();
    expect(committed.status).toBe("applied");
    if (committed.status === "preview") return;

    expect(committed.createdIds).toHaveLength(2);
    expect(committed.skippedExternalIds).toEqual([]);
    expect(Object.keys(committed.entityIdByExternalId).sort()).toEqual([
      "00101",
      "00205"
    ]);

    // Leading-zero externalId preserved verbatim in readableId and mapping
    const createdCustomers = await company.db
      .selectFrom("customer")
      .select(["id", "name", "readableId"])
      .where("companyId", "=", company.companyId)
      .where("id", "in", committed.createdIds)
      .orderBy("readableId")
      .execute();
    expect(createdCustomers.map((c) => c.readableId)).toEqual([
      "00101",
      "00205"
    ]);

    // Provenance rows + durable checkpoint row recorded in externalIntegrationMapping
    const mappings = await company.db
      .selectFrom("externalIntegrationMapping")
      .select([
        "entityType",
        "entityId",
        "externalId",
        "allowDuplicateExternalId",
        "metadata"
      ])
      .where("companyId", "=", company.companyId)
      .where("integration", "=", integration)
      .orderBy("entityType")
      .orderBy("externalId")
      .execute();

    const customerMappings = mappings.filter(
      (m) => m.entityType === "customer"
    );
    const checkpoints = mappings.filter(
      (m) => m.entityType === MIGRATION_CHECKPOINT_ENTITY_TYPE
    );
    expect(customerMappings).toHaveLength(2);
    expect(
      customerMappings.every((m) => m.allowDuplicateExternalId === false)
    ).toBe(true);
    expect(customerMappings[0]?.metadata).toMatchObject({
      version: 1,
      sourceSystem: "sage50-us-2026",
      sourceCompanyId: "00142",
      snapshotId: "snap-2026-09-30",
      sourceRevision: "1",
      payloadDigest: preview.rows[0]?.payloadDigest,
      envelope: {
        originalDate: "2024-01-15",
        currencyCode: "USD",
        supportingReferences: [{ refType: "legacy", refId: "ARC-00101" }]
      }
    });
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.metadata).toMatchObject({
      targetEntityType: "customer",
      status: "applied",
      summary: expect.objectContaining({ totalRows: 2, createCount: 2 })
    });
  });

  test("identical retry returns unchanged with zero duplicates, both with and without confirmationToken", async ({
    company
  }) => {
    const integration = migrationIntegrationKey("sage50-us-2026", "00142");
    const batch = baseBatch({
      entityType: "paymentTerm",
      rows: [
        {
          externalId: "PT-N30",
          data: { name: "Net 30 Migration", daysDue: 30 }
        },
        {
          externalId: "PT-210N30",
          data: {
            name: "2/10 Net 30 Migration",
            daysDue: 30,
            daysDiscount: 10,
            discountPercentage: 2
          }
        }
      ]
    });

    const preview = (
      await importMasterDataBatch(company.service, { ...batch, dryRun: true })
    ).unwrap();
    expect(preview.status).toBe("preview");
    const token =
      preview.status === "preview" ? preview.confirmationToken! : "";

    const first = (
      await importMasterDataBatch(company.service, {
        ...batch,
        dryRun: false,
        confirmationToken: token
      })
    ).unwrap();
    expect(first.status).toBe("applied");

    // Simulated network-timeout retry WITHOUT token
    const retryNoToken = (
      await importMasterDataBatch(company.service, { ...batch, dryRun: false })
    ).unwrap();
    expect(retryNoToken.status).toBe("unchanged");
    if (retryNoToken.status !== "preview") {
      expect(retryNoToken.createdIds).toEqual([]);
      expect(retryNoToken.skippedExternalIds).toEqual(["PT-N30", "PT-210N30"]);
    }

    // Simulated network-timeout retry WITH original confirmationToken
    const retryWithToken = (
      await importMasterDataBatch(company.service, {
        ...batch,
        dryRun: false,
        confirmationToken: token
      })
    ).unwrap();
    expect(retryWithToken.status).toBe("unchanged");

    // Partial overlap batch: 1 skipped + 1 newly created
    const partial = (
      await importMasterDataBatch(company.service, {
        ...batch,
        dryRun: false,
        rows: [
          batch.rows[0]!,
          {
            externalId: "PT-N45",
            data: { name: "Net 45 Migration", daysDue: 45 }
          }
        ]
      })
    ).unwrap();
    expect(partial.status).toBe("applied");
    if (partial.status !== "preview") {
      expect(partial.createdIds).toHaveLength(1);
      expect(partial.skippedExternalIds).toEqual(["PT-N30"]);
    }

    expect(await countMappings(company, integration, "paymentTerm")).toBe(3);
  });

  test("conflicting payload under same (source, entityType, externalId, sourceRevision) is deterministically rejected with zero overwrite", async ({
    company
  }) => {
    const initial = baseBatch({
      entityType: "supplier",
      dryRun: false,
      sourceRevision: "rev-1",
      rows: [
        {
          externalId: "00501",
          data: { name: "Alloy Metals Supply", currencyCode: "USD" }
        }
      ]
    });
    const applied = (
      await importMasterDataBatch(company.service, initial)
    ).unwrap();
    expect(applied.status).toBe("applied");
    const supplierId =
      applied.status !== "preview" ? applied.createdIds[0]! : "";

    // Preview detects conflict and emits null confirmationToken
    const conflictBatch: ImportMasterDataBatchInput = {
      ...initial,
      dryRun: true,
      rows: [
        {
          externalId: "00501",
          data: { name: "Alloy Metals TAMPERED", currencyCode: "USD" }
        },
        {
          externalId: "00508",
          data: { name: "Fastener Wholesale Inc", currencyCode: "USD" }
        }
      ]
    };
    const conflictPreview = (
      await importMasterDataBatch(company.service, conflictBatch)
    ).unwrap();
    expect(conflictPreview.status).toBe("preview");
    if (conflictPreview.status === "preview") {
      expect(conflictPreview.canCommit).toBe(false);
      expect(conflictPreview.confirmationToken).toBeNull();
      expect(conflictPreview.rows[0]?.disposition).toBe("conflict");
      expect(conflictPreview.rows[0]?.code).toBe("MigrationPayloadConflict");
      expect(conflictPreview.rows[1]?.disposition).toBe("create");
    }

    // Commit refuses atomically — neither 00501 overwritten nor 00508 created!
    const refused = await importMasterDataBatch(company.service, {
      ...conflictBatch,
      dryRun: false
    });
    expect(refused).toBeRefused({
      _tag: "MigrationPayloadConflict",
      category: "conflict"
    });

    const dbSupplier = await company.db
      .selectFrom("supplier")
      .select("name")
      .where("id", "=", supplierId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(dbSupplier.name).toBe("Alloy Metals Supply");

    const secondSupplier = await company.db
      .selectFrom("supplier")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("readableId", "=", "00508")
      .executeTakeFirst();
    expect(secondSupplier).toBeUndefined();

    // Advancing sourceRevision without updateOnNewRevision still refuses silent overwrite
    const refusedNewRev = await importMasterDataBatch(company.service, {
      ...initial,
      dryRun: false,
      sourceRevision: "rev-2",
      rows: [
        {
          externalId: "00501",
          data: { name: "Alloy Metals Updated Rev2", currencyCode: "USD" }
        }
      ]
    });
    expect(refusedNewRev).toBeRefused({
      _tag: "MigrationPayloadConflict",
      category: "conflict"
    });

    // Explicit updateOnNewRevision: true advances revision cleanly
    const advanced = (
      await importMasterDataBatch(company.service, {
        ...initial,
        dryRun: false,
        sourceRevision: "rev-2",
        updateOnNewRevision: true,
        rows: [
          {
            externalId: "00501",
            data: { name: "Alloy Metals Updated Rev2", currencyCode: "USD" }
          }
        ]
      })
    ).unwrap();
    expect(advanced.status).toBe("applied");
    if (advanced.status !== "preview") {
      expect(advanced.updatedIds).toEqual([supplierId]);
    }
    const updatedSupplier = await company.db
      .selectFrom("supplier")
      .select("name")
      .where("id", "=", supplierId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(updatedSupplier.name).toBe("Alloy Metals Updated Rev2");

    // Verify provenance metadata updated to rev-2 as a real JSON object
    const updatedMapping = await company.db
      .selectFrom("externalIntegrationMapping")
      .select("metadata")
      .where("companyId", "=", company.companyId)
      .where("entityType", "=", "supplier")
      .where("entityId", "=", supplierId)
      .executeTakeFirstOrThrow();
    expect(updatedMapping.metadata).toMatchObject({
      version: 1,
      sourceRevision: "rev-2"
    });

    const delayed = await importMasterDataBatch(company.service, {
      ...initial,
      updateOnNewRevision: true
    });
    expect(delayed).toBeRefused("MigrationPayloadConflict");
    expect(
      await company.db
        .selectFrom("supplier")
        .select("name")
        .where("companyId", "=", company.companyId)
        .where("id", "=", supplierId)
        .executeTakeFirstOrThrow()
    ).toEqual(updatedSupplier);

    const sameRevConflict = await importMasterDataBatch(company.service, {
      ...initial,
      dryRun: false,
      sourceRevision: "rev-2",
      updateOnNewRevision: true,
      rows: [
        {
          externalId: "00501",
          data: { name: "Alloy Metals Silent Mutate", currencyCode: "USD" }
        }
      ]
    });
    expect(sameRevConflict).toBeRefused({
      _tag: "MigrationPayloadConflict",
      category: "conflict"
    });
  });

  test("a revision with the same payload cannot overwrite a later supplier change on replay", async ({
    company
  }) => {
    const save = (sourceRevision: string, name: string) =>
      importMasterDataBatch(
        company.service,
        baseBatch({
          entityType: "supplier",
          dryRun: false,
          updateOnNewRevision: true,
          sourceRevision,
          snapshotId: `snap-${sourceRevision}`,
          rows: [{ externalId: "00501", data: { name } }]
        })
      );
    expect(await save("first", "Alloy")).toBeOk();
    expect(await save("same", "Alloy")).toBeOk();
    expect(await save("changed", "Alloy West")).toBeOk();
    expect(await save("same", "Alloy")).toBeRefused("MigrationPayloadConflict");
    const supplier = await company.db
      .selectFrom("supplier")
      .select("name")
      .where("companyId", "=", company.companyId)
      .where("readableId", "=", "00501")
      .executeTakeFirstOrThrow();
    expect(supplier.name).toBe("Alloy West");
  });

  test("a reused batch ID cannot replace a checkpoint or create a second supplier", async ({
    company
  }) => {
    const first = baseBatch({
      entityType: "supplier",
      dryRun: false,
      batchId: "legacy-1",
      rows: [
        {
          externalId: "00501",
          data: { name: "Alloy Metals Supply", currencyCode: "USD" }
        }
      ]
    });
    const run = (input: ImportMasterDataBatchInput) =>
      importMasterDataBatch(company.service, input);
    const applied = (await run(first)).unwrap();
    expect(applied.status).toBe("applied");
    const checkpoint = () =>
      company.db
        .selectFrom("externalIntegrationMapping")
        .select(["id", "metadata"])
        .where("companyId", "=", company.companyId)
        .where("entityType", "=", MIGRATION_CHECKPOINT_ENTITY_TYPE)
        .executeTakeFirstOrThrow();
    const original = await checkpoint();
    expect((await run(first)).unwrap().status).toBe("unchanged");
    const second = {
      ...first,
      snapshotId: "next-snapshot",
      rows: [
        {
          externalId: "00601",
          data: { name: "Another Supplier", currencyCode: "USD" }
        }
      ]
    };
    expect(await run(second)).toBeRefused("MigrationPayloadConflict");
    expect(await run({ ...second, snapshotId: first.snapshotId })).toBeRefused(
      "MigrationPayloadConflict"
    );
    expect(await run({ ...first, snapshotId: "next-snapshot" })).toBeRefused(
      "MigrationPayloadConflict"
    );
    expect(await checkpoint()).toEqual(original);
    expect(
      await company.db
        .selectFrom("supplier")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("name", "=", "Another Supplier")
        .execute()
    ).toEqual([]);
  });

  test("enforces allowDuplicateExternalId = false uniqueness in DB and supports explicit many-to-one crosswalks", async ({
    company
  }) => {
    const integration = migrationIntegrationKey("sage50-us-2026", "00142");

    // 1. Intra-batch duplicate externalId with allowDuplicateExternalId = false -> rejected
    const intraDup = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "storageUnit",
        dryRun: false,
        rows: [
          {
            externalId: "BIN-STRICT-01",
            data: { name: "Bin Strict A", locationId: company.locationId }
          },
          {
            externalId: "BIN-STRICT-01",
            data: { name: "Bin Strict B", locationId: company.locationId }
          }
        ]
      })
    );
    expect(intraDup).toBeRefused({
      _tag: "MigrationCrosswalkConflict",
      category: "conflict"
    });

    // 2. Commit a single strict mapping, then prove DB partial unique index rejects a second entity
    const strictCommit = (
      await importMasterDataBatch(
        company.service,
        baseBatch({
          entityType: "storageUnit",
          dryRun: false,
          rows: [
            {
              externalId: "BIN-STRICT-01",
              data: { name: "Bin Strict A", locationId: company.locationId }
            }
          ]
        })
      )
    ).unwrap();
    expect(strictCommit.status).toBe("applied");

    // Direct DB constraint check on externalIntegrationMapping_unique_externalId_idx
    let dbError: unknown;
    try {
      await company.db
        .insertInto("externalIntegrationMapping")
        .values({
          companyId: company.companyId,
          integration,
          entityType: "storageUnit",
          entityId: `${company.prefix}-fake-second-bin`,
          externalId: "BIN-STRICT-01",
          allowDuplicateExternalId: false,
          createdBy: USER
        })
        .execute();
    } catch (err) {
      dbError = err;
    }
    expect(classify(dbError)).toMatchObject({
      kind: "duplicate",
      constraint: "externalIntegrationMapping_unique_externalId_idx"
    });

    // Cannot attach many-to-one crosswalk onto an existing strict 1:1 externalId
    const mixedMode = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "storageUnit",
        dryRun: false,
        rows: [
          {
            externalId: "BIN-STRICT-01",
            allowDuplicateExternalId: true,
            crosswalkKey: "split-2",
            data: { name: "Bin Strict Split", locationId: company.locationId }
          }
        ]
      })
    );
    expect(mixedMode).toBeRefused({
      _tag: "MigrationCrosswalkConflict",
      category: "conflict"
    });

    // 3. Explicit many-to-one crosswalk (allowDuplicateExternalId: true + distinct crosswalkKey)
    const crosswalkBatch = baseBatch({
      entityType: "storageUnit",
      dryRun: false,
      rows: [
        {
          externalId: "LEGACY-YARD-01",
          allowDuplicateExternalId: true,
          crosswalkKey: "NORTH",
          data: { name: "Yard North Rack", locationId: company.locationId }
        },
        {
          externalId: "LEGACY-YARD-01",
          allowDuplicateExternalId: true,
          crosswalkKey: "SOUTH",
          data: { name: "Yard South Rack", locationId: company.locationId }
        }
      ]
    });
    const crosswalkApplied = (
      await importMasterDataBatch(company.service, crosswalkBatch)
    ).unwrap();
    expect(crosswalkApplied.status).toBe("applied");
    if (crosswalkApplied.status !== "preview") {
      expect(crosswalkApplied.createdIds).toHaveLength(2);
    }

    // Verify both rows share externalId with allowDuplicateExternalId = true
    const crosswalkRows = await company.db
      .selectFrom("externalIntegrationMapping")
      .select(["entityId", "externalId", "allowDuplicateExternalId"])
      .where("companyId", "=", company.companyId)
      .where("integration", "=", integration)
      .where("entityType", "=", "storageUnit")
      .where("externalId", "=", "LEGACY-YARD-01")
      .execute();
    expect(crosswalkRows).toHaveLength(2);
    expect(new Set(crosswalkRows.map((r) => r.entityId)).size).toBe(2);
    expect(
      crosswalkRows.every((r) => r.allowDuplicateExternalId === true)
    ).toBe(true);

    // Replaying the many-to-one crosswalk is 100% idempotent
    const crosswalkReplay = (
      await importMasterDataBatch(company.service, crosswalkBatch)
    ).unwrap();
    expect(crosswalkReplay.status).toBe("unchanged");
  });

  test("enforces 1..500 batch row bounds and 1 MiB payload byte cap", async ({
    company
  }) => {
    const empty = await importMasterDataBatch(
      company.service,
      baseBatch({ entityType: "paymentTerm", rows: [] })
    );
    expect(empty).toBeRefused({
      _tag: "MigrationBatchInvalid",
      category: "validation"
    });

    const tooManyRows = Array.from(
      { length: MIGRATION_BATCH_MAX_ROWS + 1 },
      (_, i) => ({
        externalId: `PT-${i}`,
        data: { name: `Term ${i}`, daysDue: 30 }
      })
    );
    const overMaxRows = await importMasterDataBatch(
      company.service,
      baseBatch({ entityType: "paymentTerm", rows: tooManyRows })
    );
    expect(overMaxRows).toBeRefused({
      _tag: "MigrationBatchInvalid",
      category: "validation"
    });

    // Oversized single batch (> 1 MiB)
    const hugeNote = "x".repeat(Math.ceil(MIGRATION_BATCH_MAX_BYTES / 2));
    const overMaxBytes = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "taxCode",
        rows: [
          {
            externalId: "TC-1",
            data: { name: "Huge 1", description: hugeNote }
          },
          {
            externalId: "TC-2",
            data: { name: "Huge 2", description: hugeNote }
          },
          {
            externalId: "TC-3",
            data: { name: "Huge 3", description: hugeNote }
          }
        ]
      })
    );
    expect(overMaxBytes).toBeRefused({
      _tag: "MigrationBatchInvalid",
      category: "validation"
    });
  });

  test("two simultaneous commits serialize cleanly with exactly one applied, one unchanged, and zero duplicates", async ({
    company,
    connect
  }) => {
    const secondDb = await connect();
    const secondService = systemServiceOf(
      {
        db: secondDb,
        companyId: company.companyId,
        userId: USER
      },
      company.groupId
    );

    const batch = baseBatch({
      entityType: "customer",
      dryRun: false,
      rows: [
        {
          externalId: "RACE-001",
          data: { name: "Concurrent Customer One", currencyCode: "USD" }
        },
        {
          externalId: "RACE-002",
          data: { name: "Concurrent Customer Two", currencyCode: "USD" }
        }
      ]
    });

    const [resA, resB] = await Promise.all([
      importMasterDataBatch(company.service, batch),
      importMasterDataBatch(secondService, batch)
    ]);

    expect(resA).toBeOk();
    expect(resB).toBeOk();
    const statuses = [resA.unwrap().status, resB.unwrap().status].sort();
    expect(statuses).toEqual(["applied", "unchanged"]);

    const rows = await company.db
      .selectFrom("customer")
      .select(["id", "readableId"])
      .where("companyId", "=", company.companyId)
      .where("readableId", "in", ["RACE-001", "RACE-002"])
      .execute();
    expect(rows).toHaveLength(2);

    const integration = migrationIntegrationKey("sage50-us-2026", "00142");
    expect(await countMappings(company, integration, "customer")).toBe(2);
  });

  test("rejects stale confirmationToken when underlying state, payload, caller, or tenant changed", async ({
    company,
    otherCompany
  }) => {
    const batch = baseBatch({
      entityType: "customer",
      dryRun: true,
      rows: [
        {
          externalId: "STALE-01",
          data: { name: "Stale Guard Customer", currencyCode: "USD" }
        }
      ]
    });

    const preview = (
      await importMasterDataBatch(company.service, batch)
    ).unwrap();
    expect(preview.status).toBe("preview");
    const token =
      preview.status === "preview" ? preview.confirmationToken! : "";
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    // 1. Cross-company replay of Company A's token against Company B -> StaleConfirmation
    const wrongCompany = await importMasterDataBatch(otherCompany.service, {
      ...batch,
      dryRun: false,
      confirmationToken: token
    });
    expect(wrongCompany).toBeRefused({
      _tag: "StaleConfirmation",
      category: "conflict"
    });

    // 2. Different actor/user replaying the token -> StaleConfirmation
    const wrongUser = await importMasterDataBatch(
      company.service.recordedAs("other-user"),
      {
        ...batch,
        dryRun: false,
        confirmationToken: token
      }
    );
    expect(wrongUser).toBeRefused({
      _tag: "StaleConfirmation",
      category: "conflict"
    });

    // 3. Altered payload with original token -> StaleConfirmation
    const mutatedPayload = await importMasterDataBatch(company.service, {
      ...batch,
      dryRun: false,
      confirmationToken: token,
      rows: [
        {
          externalId: "STALE-01",
          data: { name: "Stale Guard Customer Modified", currencyCode: "USD" }
        }
      ]
    });
    expect(mutatedPayload).toBeRefused({
      _tag: "StaleConfirmation",
      category: "conflict"
    });

    // 4. Out-of-band DB state change after preview -> StaleConfirmation
    await seed(company, async (trx) => {
      await trx
        .insertInto("customer")
        .values({
          companyId: company.companyId,
          name: "Stale Guard Customer",
          readableId: "OUT-OF-BAND",
          createdBy: USER
        })
        .execute();
    });

    const afterStateDrift = await importMasterDataBatch(company.service, {
      ...batch,
      dryRun: false,
      confirmationToken: token
    });
    expect(afterStateDrift).toBeRefused({
      _tag: "StaleConfirmation",
      category: "conflict"
    });
  });

  test("enforces tenant isolation, source-company namespace separation, and per-entity page permissions", async ({
    company,
    otherCompany,
    as
  }) => {
    // 1. Cross-tenant dependency spoof: referencing otherCompany's locationId is refused
    const foreignLocation = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "storageUnit",
        dryRun: false,
        rows: [
          {
            externalId: "SPOOF-BIN",
            data: {
              name: "Cross Tenant Bin",
              locationId: otherCompany.locationId
            }
          }
        ]
      })
    );
    expect(foreignLocation).toBeRefused({
      _tag: "MigrationDependencyMissing",
      category: "validation"
    });

    // 2. Separate source companies importing identical externalIds stay isolated in integration namespace
    const srcA = (
      await importMasterDataBatch(
        company.service,
        baseBatch({
          sourceSystem: "sage50-us-2026",
          sourceCompanyId: "00142",
          entityType: "paymentTerm",
          dryRun: false,
          rows: [
            {
              externalId: "SHARED-ID-01",
              data: { name: "Source A Net 30", daysDue: 30 }
            }
          ]
        })
      )
    ).unwrap();
    const srcB = (
      await importMasterDataBatch(
        company.service,
        baseBatch({
          sourceSystem: "sage50-us-2026",
          sourceCompanyId: "00999",
          entityType: "paymentTerm",
          dryRun: false,
          rows: [
            {
              externalId: "SHARED-ID-01",
              data: { name: "Source B Net 60", daysDue: 60 }
            }
          ]
        })
      )
    ).unwrap();
    expect(srcA.status).toBe("applied");
    expect(srcB.status).toBe("applied");
    if (srcA.status !== "preview" && srcB.status !== "preview") {
      expect(srcA.createdIds[0]).not.toBe(srcB.createdIds[0]);
      expect(srcA.integration).toBe("migration:sage50-us-2026:00142");
      expect(srcB.integration).toBe("migration:sage50-us-2026:00999");
    }

    // 3. Page permission gates for users AND API keys (including item-type pages)
    const customerBatch = baseBatch({
      entityType: "customer",
      dryRun: true,
      rows: [{ externalId: "PERM-1", data: { name: "Permission Test" } }]
    });
    const viewOnlyEmployee = as.employee({ "sales.customers": ["view"] });
    const editCustomersEmployee = as.employee({
      "sales.customers": ["view", "create", "update"]
    });
    const readOnlyApiKey = as.apiKey({ "sales.customers": ["view"] });
    const writeCustomersApiKey = as.apiKey({
      "sales.customers": ["view", "create", "update"]
    });

    expect(
      await importMasterDataBatch(viewOnlyEmployee, customerBatch)
    ).toBeRefused({ category: "forbidden" });
    expect(
      await importMasterDataBatch(readOnlyApiKey, customerBatch)
    ).toBeRefused({ category: "forbidden" });
    expect(
      await importMasterDataBatch(editCustomersEmployee, customerBatch)
    ).toBeOk();
    expect(
      await importMasterDataBatch(writeCustomersApiKey, customerBatch)
    ).toBeOk();

    // Item batch with Material requires parts.materials: Edit, not only parts.parts: Edit
    const materialBatch = baseBatch({
      entityType: "item",
      dryRun: true,
      rows: [
        {
          externalId: "MAT-1",
          data: {
            readableId: "AL-6061-BAR",
            name: "6061 Bar Stock",
            type: "Material",
            unitOfMeasureCode: "EA"
          }
        }
      ]
    });
    const partsOnlyUser = as.employee({
      "parts.parts": ["view", "create", "update"]
    });
    const materialsUser = as.employee({
      "parts.materials": ["view", "create", "update"]
    });

    expect(
      await importMasterDataBatch(partsOnlyUser, materialBatch)
    ).toBeRefused({ category: "forbidden" });
    expect(await importMasterDataBatch(materialsUser, materialBatch)).toBeOk();
  });

  test("a supplier revision cannot take another supplier's number", async ({
    company
  }) => {
    const rows = ["A", "B"].map((externalId) => ({
      externalId,
      data: { name: `Vendor ${externalId}`, readableId: `SUP-${externalId}` }
    }));
    const initial = baseBatch({ entityType: "supplier", dryRun: false, rows });
    expect(await importMasterDataBatch(company.service, initial)).toBeOk();
    const revised = {
      ...initial,
      sourceRevision: "2",
      updateOnNewRevision: true,
      rows: [
        { externalId: "B", data: { name: "Vendor B", readableId: "SUP-A" } }
      ]
    };
    const preview = (
      await importMasterDataBatch(company.service, { ...revised, dryRun: true })
    ).unwrap();
    expect(preview).toMatchObject({
      canCommit: false,
      confirmationToken: null,
      rows: [{ disposition: "conflict", code: "MigrationPayloadConflict" }]
    });
    expect(await importMasterDataBatch(company.service, revised)).toBeRefused(
      "MigrationPayloadConflict"
    );
  });

  test("an item sourcing revision reaches Draft methods once and leaves Active methods unchanged", async ({
    company
  }) => {
    const batch = (
      sourceRevision: string,
      sourcingType: string,
      defaultMethodType?: string
    ) =>
      baseBatch({
        sourceRevision,
        entityType: "item",
        updateOnNewRevision: true,
        dryRun: false,
        rows: [
          {
            externalId: "part",
            data: {
              readableId: "PART-1",
              name: "Part",
              type: "Part",
              sourcingType,
              defaultMethodType
            }
          }
        ]
      });
    const created = (
      await importMasterDataBatch(
        company.service,
        batch("1", "Specified", "Pull from Inventory")
      )
    ).unwrap();
    if (created.status !== "applied")
      throw new Error("Expected an imported part");
    const itemId = created.createdIds[0]!;
    const uses = [{ itemId, quantity: 1 }];
    const active = await setMethod(company, company.assemblyId, {
      uses,
      operation: "assemble",
      status: "Active"
    });
    const draft = await setMethod(company, company.assemblyId, {
      uses,
      operation: "reassemble",
      status: "Draft",
      version: 2
    });
    const revision = batch("2", "Drop Ship");
    expect(
      (await importMasterDataBatch(company.service, revision)).unwrap()
    ).toMatchObject({ status: "applied", summary: { updateCount: 1 } });
    expect(
      (await importMasterDataBatch(company.service, revision)).unwrap().status
    ).toBe("unchanged");
    const item = await company.db
      .selectFrom("item")
      .select(["sourcingType", "defaultMethodType"])
      .where("id", "=", itemId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(item).toEqual({
      sourcingType: "Drop Ship",
      defaultMethodType: "Purchase to Order"
    });
    const lines = await company.db
      .selectFrom("methodMaterial")
      .select(["makeMethodId", "sourcingType", "methodType"])
      .where("itemId", "=", itemId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(lines).toHaveLength(2);
    expect(lines).toContainEqual({
      makeMethodId: draft,
      sourcingType: "Drop Ship",
      methodType: "Purchase to Order"
    });
    expect(lines).toContainEqual({
      makeMethodId: active,
      sourcingType: "Specified",
      methodType: "Pull from Inventory"
    });
    const invalid = await importMasterDataBatch(
      company.service,
      batch("3", "Ship from Inventory", "Purchase to Order")
    );
    expect(invalid).toBeRefused("MigrationBatchInvalid");
  });

  test("item revisions preserve omitted posting groups and honor an explicit clear", async ({
    company
  }) => {
    const { companyId, db } = company;
    const group = await db
      .insertInto("itemPostingGroup")
      .values({ companyId, name: "Raw stock", createdBy: USER })
      .returning("id")
      .executeTakeFirstOrThrow();
    const batch = (
      sourceRevision: string,
      itemPostingGroupId?: string | null
    ) =>
      baseBatch({
        entityType: "item",
        sourceRevision,
        updateOnNewRevision: true,
        dryRun: false,
        rows: [
          {
            externalId: "bar",
            data: {
              type: "Material",
              readableId: "BAR",
              name: `Bar ${sourceRevision}`,
              ...(itemPostingGroupId !== undefined
                ? { itemPostingGroupId }
                : {})
            }
          }
        ]
      });
    const created = (
      await importMasterDataBatch(company.service, batch("1", group.id))
    ).unwrap();
    if (created.status !== "applied")
      throw new Error("Expected an imported material");
    const postingGroup = () =>
      db
        .selectFrom("itemCost")
        .select("itemPostingGroupId")
        .where("companyId", "=", companyId)
        .where("itemId", "=", created.createdIds[0]!)
        .executeTakeFirstOrThrow();
    expect(await postingGroup()).toEqual({ itemPostingGroupId: group.id });
    expect(await importMasterDataBatch(company.service, batch("2"))).toBeOk();
    expect(await postingGroup()).toEqual({ itemPostingGroupId: group.id });
    expect(
      await importMasterDataBatch(company.service, batch("3", null))
    ).toBeOk();
    expect(await postingGroup()).toEqual({ itemPostingGroupId: null });
  });

  test("a mapped material needs Materials Edit even if the caller omits or changes its type and number", async ({
    company,
    as
  }) => {
    const batch = (type?: string) =>
      baseBatch({
        entityType: "item",
        dryRun: false,
        sourceRevision: "next",
        updateOnNewRevision: true,
        rows: [
          {
            externalId: "M-1",
            data: { type, readableId: "RENUMBERED", name: "Changed bar stock" }
          }
        ]
      });
    const original = { readableId: "BAR", name: "Bar stock", type: "Material" };
    expect(
      await importMasterDataBatch(company.service, {
        ...batch(),
        sourceRevision: "first",
        rows: [{ externalId: "M-1", data: original }]
      })
    ).toBeOk();
    const parts = as.apiKey({ "parts.parts": ["view", "create", "update"] });
    const employee = as.employee({
      "parts.parts": ["view", "create", "update"]
    });
    for (const actor of [parts, employee]) {
      expect(
        await importMasterDataBatch(actor, { ...batch(), dryRun: true })
      ).toBeRefused({ category: "forbidden" });
      expect(await importMasterDataBatch(actor, batch())).toBeRefused({
        category: "forbidden"
      });
      expect(await importMasterDataBatch(actor, batch("Part"))).toBeRefused({
        category: "forbidden"
      });
    }
    const unchanged = await company.db
      .selectFrom("item")
      .select(["readableId", "name", "type"])
      .where("companyId", "=", company.companyId)
      .where("type", "=", "Material")
      .execute();
    expect(unchanged).toEqual([original]);
    const materials = as.apiKey({
      "parts.materials": ["view", "create", "update"]
    });
    const applied = await importMasterDataBatch(materials, batch());
    expect(applied.unwrap()).toMatchObject({
      status: "applied",
      summary: { updateCount: 1 }
    });
    const visible = await company.db
      .selectFrom("materials")
      .select(["readableId", "name"])
      .where("companyId", "=", company.companyId)
      .execute();
    expect(visible).toEqual([
      { readableId: "RENUMBERED", name: "Changed bar stock" }
    ]);
    expect(
      (await importMasterDataBatch(materials, batch())).unwrap().status
    ).toBe("unchanged");
  });

  test("a material number shared by two revisions cannot move in a single-row revision", async ({
    company
  }) => {
    const initial = baseBatch({
      entityType: "item",
      dryRun: false,
      rows: ["1", "2"].map((revision) => ({
        externalId: `bar-${revision}`,
        data: {
          type: "Material",
          readableId: "BAR",
          name: `Bar ${revision}`,
          revision
        }
      }))
    });
    expect(await importMasterDataBatch(company.service, initial)).toBeOk();
    const preview = (
      await importMasterDataBatch(company.service, {
        ...initial,
        dryRun: true,
        sourceRevision: "2",
        updateOnNewRevision: true,
        rows: [
          {
            externalId: "bar-1",
            data: { readableId: "NEW", name: "Bar 1", revision: "1" }
          }
        ]
      })
    ).unwrap();
    expect(preview).toMatchObject({
      canCommit: false,
      confirmationToken: null,
      rows: [{ disposition: "error", code: "MigrationBatchInvalid" }]
    });
  });

  test("rejects invalid dependency order cleanly with row-level MigrationDependencyMissing errors", async ({
    company
  }) => {
    // storageUnit referencing missing location externalId
    const missingLocPreview = (
      await importMasterDataBatch(
        company.service,
        baseBatch({
          entityType: "storageUnit",
          dryRun: true,
          rows: [
            {
              externalId: "BIN-ORPHAN",
              parentExternalId: "LOC-DOES-NOT-EXIST",
              data: { name: "Orphan Bin" }
            }
          ]
        })
      )
    ).unwrap();
    expect(missingLocPreview.status).toBe("preview");
    if (missingLocPreview.status === "preview") {
      expect(missingLocPreview.canCommit).toBe(false);
      expect(missingLocPreview.confirmationToken).toBeNull();
      expect(missingLocPreview.rows[0]?.disposition).toBe("error");
      expect(missingLocPreview.rows[0]?.code).toBe(
        "MigrationDependencyMissing"
      );
    }

    const missingLocCommit = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "storageUnit",
        dryRun: false,
        rows: [
          {
            externalId: "BIN-ORPHAN",
            parentExternalId: "LOC-DOES-NOT-EXIST",
            data: { name: "Orphan Bin" }
          }
        ]
      })
    );
    expect(missingLocCommit).toBeRefused({
      _tag: "MigrationDependencyMissing",
      category: "validation"
    });

    // dimensionValue referencing missing dimension
    const missingDim = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "dimensionValue",
        dryRun: false,
        rows: [
          {
            externalId: "DV-ORPHAN",
            parentExternalId: "DIM-MISSING",
            data: { name: "Orphan Dept" }
          }
        ]
      })
    );
    expect(missingDim).toBeRefused({
      _tag: "MigrationDependencyMissing",
      category: "validation"
    });

    // item referencing missing UoM and missing GL account
    const missingItemDeps = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "item",
        dryRun: false,
        rows: [
          {
            externalId: "ITEM-BAD-UOM",
            data: {
              readableId: "BAD-UOM-1",
              name: "Missing UoM Item",
              type: "Part",
              unitOfMeasureCode: "NOPE"
            }
          },
          {
            externalId: "ITEM-BAD-ACCT",
            data: {
              readableId: "BAD-ACCT-1",
              name: "Missing GL Item",
              type: "Part",
              unitOfMeasureCode: "EA",
              inventoryAccountId: "acct-does-not-exist"
            }
          }
        ]
      })
    );
    expect(missingItemDeps).toBeRefused({
      _tag: "MigrationDependencyMissing",
      category: "validation"
    });

    // taxCode component referencing missing GL account
    const missingTaxAcct = await importMasterDataBatch(
      company.service,
      baseBatch({
        entityType: "taxCode",
        dryRun: false,
        rows: [
          {
            externalId: "TC-BAD-ACCT",
            data: {
              name: "Bad Tax Code",
              components: [
                {
                  name: "State",
                  taxPercent: 0.08,
                  taxReceivedAccountId: "acct-nonexistent"
                }
              ]
            }
          }
        ]
      })
    );
    expect(missingTaxAcct).toBeRefused({
      _tag: "MigrationDependencyMissing",
      category: "validation"
    });
  });

  test("imports both synthetic sources (Sage 50 & NetSuite/QBD) into separate companies with identical master data and idempotent full replay", async ({
    company,
    otherCompany
  }) => {
    const sageBundle = normalizeSage50Snapshot(buildSage50SourceSnapshot());
    const nsBundle = normalizeNetSuiteQbdSnapshot(
      buildNetSuiteQbdSourceSnapshot()
    );

    // 1. Preview both sources first (zero side effects)
    const sagePreview = await importCanonicalMasterData(
      company,
      sageBundle,
      true
    );
    const nsPreview = await importCanonicalMasterData(
      otherCompany,
      nsBundle,
      true
    );
    expect(sagePreview.customers.status).toBe("preview");
    expect(nsPreview.customers.status).toBe("preview");

    // 2. Commit Sage 50 into company and NetSuite/QBD into otherCompany
    const sageApplied = await importCanonicalMasterData(
      company,
      sageBundle,
      false
    );
    const nsApplied = await importCanonicalMasterData(
      otherCompany,
      nsBundle,
      false
    );

    expect(sageApplied.dimensions.status).toBe("applied");
    expect(nsApplied.dimensions.status).toBe("applied");
    expect(sageApplied.items.status).toBe("applied");
    expect(nsApplied.items.status).toBe("applied");

    // 3. Compare resulting master data populations across the two companies
    const snapshotCompanyMasterData = async (c: Company) => {
      const [dims, dimVals, terms, codes, locs, units, custs, sups, items] =
        await Promise.all([
          c.db
            .selectFrom("dimension")
            .select(["name", "entityType"])
            .where("companyGroupId", "=", c.groupId)
            .orderBy("name")
            .execute(),
          c.db
            .selectFrom("dimensionValue")
            .innerJoin(
              "dimension",
              "dimension.id",
              "dimensionValue.dimensionId"
            )
            .select(["dimension.name as dimensionName", "dimensionValue.name"])
            .where("dimensionValue.companyGroupId", "=", c.groupId)
            .orderBy("dimension.name")
            .orderBy("dimensionValue.name")
            .execute(),
          c.db
            .selectFrom("paymentTerm")
            .select(["name", "daysDue", "daysDiscount", "discountPercentage"])
            .where("companyId", "=", c.companyId)
            .orderBy("name")
            .execute(),
          c.db
            .selectFrom("taxCode")
            .innerJoin("taxCodeComponent", (j) =>
              j
                .onRef("taxCodeComponent.taxCodeId", "=", "taxCode.id")
                .onRef("taxCodeComponent.companyId", "=", "taxCode.companyId")
            )
            .select(["taxCode.name", "taxCodeComponent.taxPercent"])
            .where("taxCode.companyId", "=", c.companyId)
            .orderBy("taxCode.name")
            .execute(),
          c.db
            .selectFrom("location")
            .select(["name", "timezone"])
            .where("companyId", "=", c.companyId)
            .where("id", "not in", [c.locationId, c.otherLocationId])
            .orderBy("name")
            .execute(),
          c.db
            .selectFrom("storageUnit")
            .innerJoin("location", "location.id", "storageUnit.locationId")
            .select(["location.name as locationName", "storageUnit.name"])
            .where("storageUnit.companyId", "=", c.companyId)
            .orderBy("location.name")
            .orderBy("storageUnit.name")
            .execute(),
          c.db
            .selectFrom("customer")
            .innerJoin(
              "customerPayment",
              "customerPayment.customerId",
              "customer.id"
            )
            .leftJoin(
              "paymentTerm",
              "paymentTerm.id",
              "customerPayment.paymentTermId"
            )
            .innerJoin("customerTax", "customerTax.customerId", "customer.id")
            .leftJoin("taxCode", "taxCode.id", "customerTax.taxCodeId")
            .select([
              "customer.name",
              "customer.currencyCode",
              "paymentTerm.name as paymentTermName",
              "taxCode.name as taxCodeName"
            ])
            .where("customer.companyId", "=", c.companyId)
            .where("customer.id", "!=", c.customerId)
            .orderBy("customer.name")
            .execute(),
          c.db
            .selectFrom("supplier")
            .innerJoin(
              "supplierPayment",
              "supplierPayment.supplierId",
              "supplier.id"
            )
            .leftJoin(
              "paymentTerm",
              "paymentTerm.id",
              "supplierPayment.paymentTermId"
            )
            .select([
              "supplier.name",
              "supplier.currencyCode",
              "paymentTerm.name as paymentTermName"
            ])
            .where("supplier.companyId", "=", c.companyId)
            .where("supplier.id", "!=", c.supplierId)
            .orderBy("supplier.name")
            .execute(),
          c.db
            .selectFrom("item")
            .innerJoin("itemCost", (j) =>
              j
                .onRef("itemCost.itemId", "=", "item.id")
                .onRef("itemCost.companyId", "=", "item.companyId")
            )
            .select([
              "item.readableId",
              "item.name",
              "item.itemTrackingType",
              "item.unitOfMeasureCode",
              "itemCost.costingMethod",
              "itemCost.standardCost"
            ])
            .where("item.companyId", "=", c.companyId)
            .where("item.id", "not in", [c.partId, c.assemblyId, c.serviceId])
            .orderBy("item.readableId")
            .execute()
        ]);
      return {
        dims,
        dimVals,
        terms: terms.map((t) => ({
          ...t,
          discountPercentage: Number(t.discountPercentage)
        })),
        codes: codes.map((tc) => ({
          ...tc,
          taxPercent: Number(tc.taxPercent)
        })),
        locs,
        units,
        custs,
        sups,
        items: items.map((i) => ({
          ...i,
          standardCost: Number(i.standardCost)
        }))
      };
    };

    const sageData = await snapshotCompanyMasterData(company);
    const nsData = await snapshotCompanyMasterData(otherCompany);
    expect(nsData).toEqual(sageData);
    expect(sageData.custs.length).toBe(sageBundle.masterData.customers.length);
    expect(sageData.sups.length).toBe(sageBundle.masterData.suppliers.length);
    expect(sageData.items.length).toBe(sageBundle.masterData.items.length);

    // Verify source-specific externalIds stayed verbatim per company
    const sageCustMapping = await company.db
      .selectFrom("externalIntegrationMapping")
      .select(["integration", "externalId"])
      .where("companyId", "=", company.companyId)
      .where("entityType", "=", "customer")
      .orderBy("externalId")
      .execute();
    const nsCustMapping = await otherCompany.db
      .selectFrom("externalIntegrationMapping")
      .select(["integration", "externalId"])
      .where("companyId", "=", otherCompany.companyId)
      .where("entityType", "=", "customer")
      .orderBy("externalId")
      .execute();
    expect(sageCustMapping.map((m) => m.externalId)).toEqual([
      "00101",
      "00205",
      "00309"
    ]);
    expect(nsCustMapping.map((m) => m.externalId)).toEqual([
      "CUS-APEX-01",
      "CUS-BEAC-02",
      "CUS-CASC-03"
    ]);

    // 4. Full replay of both sources is 100% idempotent ("unchanged" everywhere)
    const sageReplay = await importCanonicalMasterData(
      company,
      sageBundle,
      false
    );
    const nsReplay = await importCanonicalMasterData(
      otherCompany,
      nsBundle,
      false
    );
    for (const family of Object.values(sageReplay)) {
      expect(family.status).toBe("unchanged");
    }
    for (const family of Object.values(nsReplay)) {
      expect(family.status).toBe("unchanged");
    }
  });

  test("suppresses outbound WEBHOOK/SYNC/WORKFLOW events during migration commit while retaining AUDIT events", async ({
    company
  }) => {
    // Subscribe active WEBHOOK, SYNC, WORKFLOW, and AUDIT handlers on customer
    await seed(company, async (trx) => {
      await trx
        .insertInto("eventSystemSubscription")
        .values([
          {
            companyId: company.companyId,
            name: `${company.prefix}-webhook-customer`,
            table: "customer",
            operations: ["INSERT"],
            handlerType: "WEBHOOK",
            config: JSON.stringify({ url: "https://example.invalid/hook" }),
            active: true
          },
          {
            companyId: company.companyId,
            name: `${company.prefix}-sync-customer`,
            table: "customer",
            operations: ["INSERT"],
            handlerType: "SYNC",
            config: JSON.stringify({ integration: "xero" }),
            active: true
          },
          {
            companyId: company.companyId,
            name: `${company.prefix}-workflow-customer`,
            table: "customer",
            operations: ["INSERT"],
            handlerType: "WORKFLOW",
            config: JSON.stringify({ workflowId: "wf-1" }),
            active: true
          },
          {
            companyId: company.companyId,
            name: `${company.prefix}-audit-customer`,
            table: "customer",
            operations: ["INSERT"],
            handlerType: "AUDIT",
            config: JSON.stringify({}),
            active: true
          }
        ])
        .execute();
    });

    const committed = (
      await importMasterDataBatch(
        company.service,
        baseBatch({
          entityType: "customer",
          dryRun: false,
          rows: [
            {
              externalId: "EV-CUST-01",
              data: { name: "Event Suppression Customer", currencyCode: "USD" }
            }
          ]
        })
      )
    ).unwrap();
    expect(committed.status).toBe("applied");
    const customerId =
      committed.status !== "preview" ? committed.createdIds[0]! : "";

    const queued = await sql<{
      handlerType: string;
      recordId: string;
    }>`SELECT message->>'handlerType' AS "handlerType",
              message->'event'->>'recordId' AS "recordId"
       FROM pgmq.q_event_system
       WHERE message->>'companyId' = ${company.companyId}
         AND message->'event'->>'table' = 'customer'
         AND message->'event'->>'recordId' = ${customerId}`.execute(company.db);

    const handlers = queued.rows.map((r) => r.handlerType);
    expect(handlers).toContain("AUDIT");
    expect(handlers).not.toContain("WEBHOOK");
    expect(handlers).not.toContain("SYNC");
    expect(handlers).not.toContain("WORKFLOW");
  });
});
