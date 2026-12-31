// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  computeDefaultMigrationBatchId,
  computeMigrationBeforeDigest,
  computeMigrationPayloadDigest,
  computeMigrationPlanDigest,
  computeMigrationResultDigest,
  computeMigrationRowDigest,
  type ExistingMigrationMapping,
  isValidIsoCalendarDate,
  measureMigrationBatchBytes,
  MIGRATION_BATCH_MAX_BYTES,
  MIGRATION_BATCH_MAX_ROWS,
  migrationBatchLockKey,
  migrationIntegrationKey,
  parseMigrationIntegrationKey,
  parseMigrationMappingMetadata,
  planMigrationBatchRows,
  signMigrationConfirmationToken,
  validateMigrationBatchLimits,
  verifyMigrationConfirmationToken
} from "./migration-batch";

const TEST_SECRET = "test-session-secret-for-migration-batch-unit-tests";

const SCOPE = {
  operation: "shared_importMasterDataBatch",
  companyId: "comp_1",
  companyGroupId: "grp_1",
  actorType: "user",
  auditUserId: "user_1",
  integration: "migration:sage50-us-2026:00142",
  entityType: "customer",
  snapshotId: "snap_20260930"
} as const;

describe("migrationIntegrationKey", () => {
  it("isolates source systems and preserves leading-zero source company ids", () => {
    const sageA = migrationIntegrationKey("Sage50-US-2026", "00142");
    const sageB = migrationIntegrationKey("sage50-us-2026", "00999");
    const ns = migrationIntegrationKey("netsuite-qbd-2026", "SUB-VAQ-001");

    expect(sageA).toBe("migration:sage50-us-2026:00142");
    expect(sageB).toBe("migration:sage50-us-2026:00999");
    expect(ns).toBe("migration:netsuite-qbd-2026:SUB-VAQ-001");
    expect(sageA).not.toBe(sageB);

    expect(parseMigrationIntegrationKey(sageA)).toEqual({
      sourceSystem: "sage50-us-2026",
      sourceCompanyId: "00142"
    });
    expect(
      parseMigrationIntegrationKey("migration:sage50:co:with:colon")
    ).toEqual({
      sourceSystem: "sage50",
      sourceCompanyId: "co:with:colon"
    });
  });

  it("rejects colons or empty values in sourceSystem and sourceCompanyId", () => {
    expect(() => migrationIntegrationKey("sage:50", "00142")).toThrow();
    expect(() => migrationIntegrationKey("  ", "00142")).toThrow();
    expect(() => migrationIntegrationKey("sage50", "  ")).toThrow();
    expect(parseMigrationIntegrationKey("xero")).toBeNull();
  });
});

describe("migrationBatchLockKey", () => {
  it("scopes group entities by companyGroupId and company entities by companyId", () => {
    expect(
      migrationBatchLockKey({
        companyId: "c1",
        companyGroupId: "g1",
        entityType: "dimension"
      })
    ).toBe("migration-batch:group:g1:dimension");
    expect(
      migrationBatchLockKey({
        companyId: "c1",
        companyGroupId: "g1",
        entityType: "customer"
      })
    ).toBe("migration-batch:company:c1:customer");
    expect(() =>
      migrationBatchLockKey({ companyId: "c1", entityType: "dimensionValue" })
    ).toThrow();
  });
});

describe("digests and calendar date validation", () => {
  it("produces identical digests regardless of object key order or undefined properties", () => {
    const a = computeMigrationPayloadDigest({
      name: "Apex",
      nested: { b: 2, a: 1 },
      ignored: undefined
    });
    const b = computeMigrationPayloadDigest({
      nested: { a: 1, b: 2 },
      name: "Apex"
    });
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });

  it("normalizes row digest across dimension and supporting reference order", () => {
    const first = computeMigrationRowDigest({
      entityType: "customer",
      dimensions: [
        { dimensionKey: "plant", valueKey: "p2" },
        { dimensionKey: "dept", valueKey: "d1" }
      ],
      supportingReferences: [
        { refType: "invoice", refId: "INV-2" },
        { refType: "contract", refId: "CON-1" }
      ],
      data: { name: "Apex", currencyCode: "USD" }
    });
    const second = computeMigrationRowDigest({
      entityType: "customer",
      dimensions: [
        { dimensionKey: "dept", valueKey: "d1" },
        { dimensionKey: "plant", valueKey: "p2" }
      ],
      supportingReferences: [
        { refType: "contract", refId: "CON-1" },
        { refType: "invoice", refId: "INV-2" }
      ],
      data: { currencyCode: "USD", name: "Apex" }
    });
    const altered = computeMigrationRowDigest({
      entityType: "customer",
      dimensions: [
        { dimensionKey: "dept", valueKey: "d1" },
        { dimensionKey: "plant", valueKey: "p2" }
      ],
      supportingReferences: [
        { refType: "contract", refId: "CON-1" },
        { refType: "invoice", refId: "INV-2" }
      ],
      data: { currencyCode: "CAD", name: "Apex" }
    });

    expect(first).toBe(second);
    expect(first).not.toBe(altered);
  });

  it("derives deterministic default batch ids and validates ISO calendar dates", () => {
    const id1 = computeDefaultMigrationBatchId({
      snapshotId: "snap_1",
      entityType: "customer",
      rows: [{ externalId: "00101", payloadDigest: "a".repeat(64) }]
    });
    const id2 = computeDefaultMigrationBatchId({
      snapshotId: "snap_1",
      entityType: "customer",
      rows: [{ externalId: "00101", payloadDigest: "a".repeat(64) }]
    });
    expect(id1).toBe(id2);
    expect(id1.startsWith("batch_")).toBe(true);

    expect(isValidIsoCalendarDate("2026-09-30")).toBe(true);
    expect(isValidIsoCalendarDate("2024-02-29")).toBe(true);
    expect(isValidIsoCalendarDate("2026-02-29")).toBe(false);
    expect(isValidIsoCalendarDate("09/30/2026")).toBe(false);
  });
});

describe("validateMigrationBatchLimits", () => {
  it("accepts 1..500 rows within byte limit and rejects 0, 501, and oversized payloads", () => {
    expect(validateMigrationBatchLimits(1, 128)).toEqual({ ok: true });
    expect(
      validateMigrationBatchLimits(
        MIGRATION_BATCH_MAX_ROWS,
        MIGRATION_BATCH_MAX_BYTES
      )
    ).toEqual({ ok: true });

    const empty = validateMigrationBatchLimits(0, 2);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("MigrationBatchInvalid");

    const tooMany = validateMigrationBatchLimits(
      MIGRATION_BATCH_MAX_ROWS + 1,
      1024
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.code).toBe("MigrationBatchInvalid");

    const tooLarge = validateMigrationBatchLimits(
      10,
      MIGRATION_BATCH_MAX_BYTES + 1
    );
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.code).toBe("MigrationBatchInvalid");

    expect(measureMigrationBatchBytes({ hello: "world" })).toBe(17);
  });
});

describe("HMAC confirmation tokens", () => {
  it("verifies exact match and safe alreadyApplied retry, and rejects stale, tampered, or cross-tenant tokens", () => {
    const before0 = computeMigrationBeforeDigest({
      existingMappings: [],
      dependencies: [],
      naturalKeys: []
    });
    const rows = [
      {
        index: 0,
        externalId: "00101",
        crosswalkKey: null,
        sourceRevision: "1",
        payloadDigest: computeMigrationPayloadDigest({ name: "Apex" }),
        allowDuplicateExternalId: false,
        disposition: "create" as const,
        entityId: null,
        code: null
      }
    ];
    const result0 = computeMigrationResultDigest(rows);
    const plan0 = computeMigrationPlanDigest(rows);

    const token = signMigrationConfirmationToken(TEST_SECRET, SCOPE, {
      before: before0,
      result: result0,
      plan: plan0
    });

    // Exact match passes
    expect(
      verifyMigrationConfirmationToken(TEST_SECRET, token, SCOPE, {
        before: before0,
        result: result0,
        plan: plan0,
        allRowsAlreadyApplied: false
      })
    ).toEqual({ ok: true, match: "exact" });

    // Already applied network-timeout retry passes with the same result digest,
    // even though runtime row objects now carry disposition="skip" and entityId.
    const replayRows = rows.map((r) => ({
      ...r,
      disposition: "skip" as const,
      entityId: "cust_applied_1"
    }));
    const replayResultDigest = computeMigrationResultDigest(replayRows);
    expect(replayResultDigest).toBe(result0);
    expect(
      verifyMigrationConfirmationToken(TEST_SECRET, token, SCOPE, {
        before: "changed-because-applied",
        result: replayResultDigest,
        plan: computeMigrationPlanDigest(replayRows),
        allRowsAlreadyApplied: true
      })
    ).toEqual({ ok: true, match: "alreadyApplied" });

    // Underlying state changed while batch still has creates -> rejected as stale
    const stale = verifyMigrationConfirmationToken(TEST_SECRET, token, SCOPE, {
      before: "mutated-state-digest",
      result: result0,
      plan: plan0,
      allRowsAlreadyApplied: false
    });
    expect(stale.ok).toBe(false);

    // Cross-company replay rejected
    const wrongCompany = verifyMigrationConfirmationToken(
      TEST_SECRET,
      token,
      { ...SCOPE, companyId: "comp_2" },
      {
        before: before0,
        result: result0,
        plan: plan0,
        allRowsAlreadyApplied: false
      }
    );
    expect(wrongCompany.ok).toBe(false);

    // Tampered token rejected
    const tampered = verifyMigrationConfirmationToken(
      TEST_SECRET,
      `${token.slice(0, -2)}AA`,
      SCOPE,
      {
        before: before0,
        result: result0,
        plan: plan0,
        allRowsAlreadyApplied: false
      }
    );
    expect(tampered.ok).toBe(false);
  });
});

describe("planMigrationBatchRows", () => {
  const digestA = computeMigrationPayloadDigest({ name: "Apex" });
  const digestB = computeMigrationPayloadDigest({ name: "Apex Renamed" });

  it("classifies creates, idempotent skips, same-revision conflicts, revision advances, and errors", () => {
    const existing = new Map<string, ExistingMigrationMapping[]>([
      [
        "00101",
        [
          {
            id: "map_1",
            entityId: "cust_1",
            externalId: "00101",
            allowDuplicateExternalId: false,
            sourceRevision: "1",
            payloadDigest: digestA,
            crosswalkKey: null,
            entityExists: true
          }
        ]
      ],
      [
        "00205",
        [
          {
            id: "map_2",
            entityId: "cust_2",
            externalId: "00205",
            allowDuplicateExternalId: false,
            sourceRevision: "1",
            payloadDigest: digestA,
            crosswalkKey: null,
            entityExists: true
          }
        ]
      ]
    ]);

    const plan = planMigrationBatchRows({
      rows: [
        // Exact replay -> skip
        {
          index: 0,
          externalId: "00101",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: false
        },
        // Same revision + different digest -> MigrationPayloadConflict
        {
          index: 1,
          externalId: "00205",
          sourceRevision: "1",
          payloadDigest: digestB,
          allowDuplicateExternalId: false
        },
        // Brand new row -> create
        {
          index: 2,
          externalId: "00309",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: false
        },
        // Missing dependency -> MigrationDependencyMissing
        {
          index: 3,
          externalId: "00400",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: false,
          domainIssue: {
            code: "MigrationDependencyMissing",
            reason: "Missing paymentTerm"
          }
        }
      ],
      existingByExternalId: existing,
      payloadBytes: 512
    });

    expect(plan.canCommit).toBe(false);
    expect(plan.blockingCode).toBe("MigrationPayloadConflict");
    expect(plan.summary).toEqual({
      totalRows: 4,
      createCount: 1,
      skipCount: 1,
      updateCount: 0,
      conflictCount: 1,
      errorCount: 1,
      payloadBytes: 512
    });
    expect(plan.rows.map((r) => r.disposition)).toEqual([
      "skip",
      "conflict",
      "create",
      "error"
    ]);
    expect(plan.rows[0]?.entityId).toBe("cust_1");
    expect(plan.rows[1]?.code).toBe("MigrationPayloadConflict");
    expect(plan.rows[3]?.code).toBe("MigrationDependencyMissing");
  });

  it("refuses duplicate externalId when allowDuplicateExternalId is false and supports keyed many-to-one crosswalks when true", () => {
    const dupStrict = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "BIN-01",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: false
        },
        {
          index: 1,
          externalId: "BIN-01",
          sourceRevision: "1",
          payloadDigest: digestB,
          allowDuplicateExternalId: false
        }
      ],
      existingByExternalId: new Map(),
      payloadBytes: 256
    });
    expect(dupStrict.canCommit).toBe(false);
    expect(dupStrict.blockingCode).toBe("MigrationCrosswalkConflict");

    const crosswalk = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "LEGACY-SPLIT",
          crosswalkKey: "A",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: true
        },
        {
          index: 1,
          externalId: "LEGACY-SPLIT",
          crosswalkKey: "B",
          sourceRevision: "1",
          payloadDigest: digestB,
          allowDuplicateExternalId: true
        }
      ],
      existingByExternalId: new Map(),
      payloadBytes: 256
    });
    expect(crosswalk.canCommit).toBe(true);
    expect(crosswalk.summary.createCount).toBe(2);

    // Mixing crosswalk mode with an existing strict mapping fails cleanly
    const mixed = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "STRICT-1",
          crosswalkKey: "A",
          sourceRevision: "1",
          payloadDigest: digestA,
          allowDuplicateExternalId: true
        }
      ],
      existingByExternalId: new Map([
        [
          "STRICT-1",
          [
            {
              id: "m1",
              entityId: "su_1",
              externalId: "STRICT-1",
              allowDuplicateExternalId: false,
              sourceRevision: "1",
              payloadDigest: digestA,
              crosswalkKey: null,
              entityExists: true
            }
          ]
        ]
      ]),
      payloadBytes: 128
    });
    expect(mixed.canCommit).toBe(false);
    expect(mixed.blockingCode).toBe("MigrationCrosswalkConflict");
  });

  it.each([null, "north"])(
    "rejects superseded opaque revisions for crosswalk %s",
    (crosswalkKey) => {
      const entry = {
        externalId: "00101",
        crosswalkKey,
        allowDuplicateExternalId: crosswalkKey !== null
      };
      const current = {
        ...entry,
        id: "map_1",
        entityId: "cust_1",
        entityExists: true,
        sourceRevision: "alpha",
        supersededRevisions: ["beta"],
        payloadDigest: digestB
      };
      const plan = planMigrationBatchRows({
        rows: [
          { ...entry, index: 0, sourceRevision: "beta", payloadDigest: digestA }
        ],
        existingByExternalId: new Map([[entry.externalId, [current]]]),
        payloadBytes: 100,
        updateOnNewRevision: true
      });
      expect(plan.rows[0]).toMatchObject({
        disposition: "conflict",
        code: "MigrationPayloadConflict"
      });
    }
  );

  it("refuses silent overwrite across revisions unless updateOnNewRevision is true, and verifies supplied digests", () => {
    const existing = new Map<string, ExistingMigrationMapping[]>([
      [
        "00101",
        [
          {
            id: "m1",
            entityId: "cust_1",
            externalId: "00101",
            allowDuplicateExternalId: false,
            sourceRevision: "1",
            payloadDigest: digestA,
            crosswalkKey: null,
            entityExists: true
          }
        ]
      ]
    ]);

    const blocked = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "00101",
          sourceRevision: "2",
          payloadDigest: digestB,
          allowDuplicateExternalId: false
        }
      ],
      existingByExternalId: existing,
      payloadBytes: 100
    });
    expect(blocked.canCommit).toBe(false);
    expect(blocked.rows[0]?.code).toBe("MigrationPayloadConflict");

    const allowed = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "00101",
          sourceRevision: "2",
          payloadDigest: digestB,
          allowDuplicateExternalId: false
        }
      ],
      existingByExternalId: existing,
      payloadBytes: 100,
      updateOnNewRevision: true
    });
    expect(allowed.canCommit).toBe(true);
    expect(allowed.rows[0]?.disposition).toBe("update");
    expect(allowed.rows[0]?.entityId).toBe("cust_1");

    const collision = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "00101",
          sourceRevision: "2",
          payloadDigest: digestB,
          allowDuplicateExternalId: false,
          naturalKeyConflict: {
            existingEntityId: "cust_2",
            reason: "Number already in use"
          }
        }
      ],
      existingByExternalId: existing,
      payloadBytes: 100,
      updateOnNewRevision: true
    });
    expect(collision.canCommit).toBe(false);
    expect(collision.rows[0]).toMatchObject({
      disposition: "conflict",
      code: "MigrationPayloadConflict",
      reason: "Number already in use"
    });

    const digestMismatch = planMigrationBatchRows({
      rows: [
        {
          index: 0,
          externalId: "00999",
          sourceRevision: "1",
          payloadDigest: digestA,
          suppliedPayloadDigest: digestB,
          allowDuplicateExternalId: false
        }
      ],
      existingByExternalId: new Map(),
      payloadBytes: 100
    });
    expect(digestMismatch.canCommit).toBe(false);
    expect(digestMismatch.rows[0]?.code).toBe("MigrationBatchInvalid");
  });

  it("parses provenance metadata safely and returns null for non-migration metadata", () => {
    expect(parseMigrationMappingMetadata(null)).toBeNull();
    expect(parseMigrationMappingMetadata({ unrelated: true })).toBeNull();
    expect(
      parseMigrationMappingMetadata({
        sourceSystem: "sage50",
        sourceCompanyId: "00142",
        snapshotId: "snap_1",
        batchId: "batch_1",
        sourceObjectType: "customer",
        sourceRevision: "1",
        payloadDigest: digestA,
        crosswalkKey: "A"
      })
    ).toMatchObject({
      version: 1,
      sourceSystem: "sage50",
      sourceCompanyId: "00142",
      sourceRevision: "1",
      payloadDigest: digestA,
      crosswalkKey: "A"
    });
  });
});
