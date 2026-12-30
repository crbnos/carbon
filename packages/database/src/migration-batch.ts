// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { parseDate } from "@internationalized/date";
import { canonicalJson, compareText } from "./production-record/shared";

export const MIGRATION_BATCH_MIN_ROWS = 1;
export const MIGRATION_BATCH_MAX_ROWS = 500;
/** Measured default HTTP/JSON payload cap (1 MiB) for batch staging calls. */
export const MIGRATION_BATCH_MAX_BYTES = 1_048_576;

export const MIGRATION_INTEGRATION_PREFIX = "migration:";
export const MIGRATION_CHECKPOINT_ENTITY_TYPE = "migrationCheckpoint";
export const CUTOVER_ACTIVATION_INTEGRATION = "migration:accounting-cutover";
export const CUTOVER_ACTIVATION_ENTITY_TYPE = "accountingCutoverActivation";

export const MIGRATION_MASTER_DATA_ENTITY_TYPES = [
  "dimension",
  "dimensionValue",
  "taxCode",
  "paymentTerm",
  "unitOfMeasure",
  "itemPostingGroup",
  "location",
  "storageUnit",
  "customer",
  "supplier",
  "item"
] as const;

export type MigrationMasterDataEntityType =
  (typeof MIGRATION_MASTER_DATA_ENTITY_TYPES)[number];

/** Entity types stored at `companyGroupId` rather than `companyId`. */
export const MIGRATION_GROUP_SCOPED_ENTITY_TYPES = new Set<string>([
  "dimension",
  "dimensionValue"
]);

export const MIGRATION_REFUSAL_CODES = [
  "MigrationPayloadConflict",
  "MigrationCrosswalkConflict",
  "StaleConfirmation",
  "MigrationBatchInvalid",
  "MigrationDependencyMissing",
  "AccountImportBlocked",
  "HistoricalTrialBalanceMismatch",
  "MigrationClearingUnbalanced",
  "BankOpeningReconciliationMismatch",
  "CutoverDateInvalid",
  "AlreadyActivated",
  "PeriodClosed"
] as const;

export type MigrationRefusalCode = (typeof MIGRATION_REFUSAL_CODES)[number];

const SOURCE_SYSTEM_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Canonical `externalIntegrationMapping.integration` value isolating every
 * `(sourceSystem, sourceCompanyId)` pair inside the `"migration:"` namespace.
 * `sourceSystem` forbids `:` so splitting on the first two colons is injective
 * for any text `sourceCompanyId` (including leading-zero numeric codes).
 */
export function migrationIntegrationKey(
  sourceSystem: string,
  sourceCompanyId: string
): string {
  const normalizedSystem = sourceSystem.trim().toLowerCase();
  const normalizedSourceCompany = sourceCompanyId.trim();
  if (!normalizedSystem || !SOURCE_SYSTEM_PATTERN.test(normalizedSystem)) {
    throw new Error(
      `Invalid migration sourceSystem "${sourceSystem}": expected letters, digits, ".", "_", or "-"`
    );
  }
  if (!normalizedSourceCompany) {
    throw new Error("Migration sourceCompanyId must not be empty");
  }
  return `${MIGRATION_INTEGRATION_PREFIX}${normalizedSystem}:${normalizedSourceCompany}`;
}

export function parseMigrationIntegrationKey(
  integration: string
): { sourceSystem: string; sourceCompanyId: string } | null {
  if (!integration.startsWith(MIGRATION_INTEGRATION_PREFIX)) return null;
  const rest = integration.slice(MIGRATION_INTEGRATION_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0 || sep === rest.length - 1) return null;
  const sourceSystem = rest.slice(0, sep);
  const sourceCompanyId = rest.slice(sep + 1);
  if (!SOURCE_SYSTEM_PATTERN.test(sourceSystem) || !sourceCompanyId.trim()) {
    return null;
  }
  return { sourceSystem, sourceCompanyId };
}

/**
 * Transaction-scoped advisory lock key serializing concurrent migration batch
 * commits for the same destination tenant (or company group) and entity type.
 */
export function migrationBatchLockKey(scope: {
  companyId: string;
  companyGroupId?: string;
  entityType: string;
}): string {
  if (MIGRATION_GROUP_SCOPED_ENTITY_TYPES.has(scope.entityType)) {
    if (!scope.companyGroupId) {
      throw new Error(
        `Group-scoped entityType "${scope.entityType}" requires companyGroupId for lock key`
      );
    }
    return `migration-batch:group:${scope.companyGroupId}:${scope.entityType}`;
  }
  return `migration-batch:company:${scope.companyId}:${scope.entityType}`;
}

export function migrationCheckpointExternalId(
  entityType: string,
  batchId: string
): string {
  return `${entityType}:${batchId}`;
}

export function migrationCheckpointEntityId(
  entityType: string,
  batchId: string
): string {
  return `chk:${entityType}:${batchId}`;
}

/** Validate an ISO calendar date (`YYYY-MM-DD`) without JavaScript `Date`. */
export function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

export type MigrationDimensionTag = { dimensionKey: string; valueKey: string };
export type MigrationSupportingRef = {
  refType: string;
  refId: string;
  label?: string;
};

/** Canonical SHA-256 hex digest using code-unit-sorted JSON keys. */
export function computeMigrationPayloadDigest(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(payload), "utf8")
    .digest("hex");
}

export type MigrationRowDigestInput = {
  entityType: string;
  parentExternalId?: string | null;
  crosswalkKey?: string | null;
  originalDate?: string | null;
  postingDate?: string | null;
  period?: string | null;
  currencyCode?: string | null;
  exchangeRate?: number | null;
  quantity?: number | null;
  unitOfMeasureCode?: string | null;
  amount?: number | null;
  dimensions?: readonly MigrationDimensionTag[] | null;
  supportingReferences?: readonly MigrationSupportingRef[] | null;
  data: unknown;
};

/**
 * Deterministic canonical digest for one migration row's business content.
 * Excludes transport metadata (`batchId`, `extractedAt`) so replays of the
 * same economic record always yield identical digests, while any business or
 * economic field change changes the digest.
 */
export function computeMigrationRowDigest(
  input: MigrationRowDigestInput
): string {
  const normalizedDimensions = input.dimensions
    ? [...input.dimensions].sort(
        (a, b) =>
          compareText(a.dimensionKey, b.dimensionKey) ||
          compareText(a.valueKey, b.valueKey)
      )
    : undefined;
  const normalizedRefs = input.supportingReferences
    ? [...input.supportingReferences].sort(
        (a, b) =>
          compareText(a.refType, b.refType) ||
          compareText(a.refId, b.refId) ||
          compareText(a.label ?? null, b.label ?? null)
      )
    : undefined;

  return computeMigrationPayloadDigest({
    entityType: input.entityType,
    parentExternalId: input.parentExternalId ?? null,
    crosswalkKey: input.crosswalkKey ?? null,
    originalDate: input.originalDate ?? null,
    postingDate: input.postingDate ?? null,
    period: input.period ?? null,
    currencyCode: input.currencyCode ?? null,
    exchangeRate: input.exchangeRate ?? null,
    quantity: input.quantity ?? null,
    unitOfMeasureCode: input.unitOfMeasureCode ?? null,
    amount: input.amount ?? null,
    dimensions: normalizedDimensions,
    supportingReferences: normalizedRefs,
    data: input.data
  });
}

export function computeDefaultMigrationBatchId(args: {
  snapshotId: string;
  entityType: string;
  rows: readonly {
    externalId: string;
    crosswalkKey?: string | null;
    payloadDigest: string;
  }[];
}): string {
  const digest = computeMigrationPayloadDigest({
    snapshotId: args.snapshotId,
    entityType: args.entityType,
    rows: args.rows.map((r) => ({
      externalId: r.externalId,
      crosswalkKey: r.crosswalkKey ?? null,
      payloadDigest: r.payloadDigest
    }))
  });
  return `batch_${digest.slice(0, 24)}`;
}

export function measureMigrationBatchBytes(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

export type MigrationBatchLimitOptions = {
  minRows?: number;
  maxRows?: number;
  maxBytes?: number;
};

export type MigrationBatchLimitResult =
  | { ok: true }
  | {
      ok: false;
      code: "MigrationBatchInvalid";
      message: string;
      details: {
        rowCount: number;
        payloadBytes: number;
        minRows: number;
        maxRows: number;
        maxBytes: number;
      };
    };

export function validateMigrationBatchLimits(
  rowCount: number,
  payloadBytes: number,
  options: MigrationBatchLimitOptions = {}
): MigrationBatchLimitResult {
  const minRows = Math.max(1, options.minRows ?? MIGRATION_BATCH_MIN_ROWS);
  const maxRows = Math.max(
    minRows,
    options.maxRows ?? MIGRATION_BATCH_MAX_ROWS
  );
  const maxBytes = Math.max(1, options.maxBytes ?? MIGRATION_BATCH_MAX_BYTES);
  const details = { rowCount, payloadBytes, minRows, maxRows, maxBytes };

  if (!Number.isInteger(rowCount) || rowCount < minRows) {
    return {
      ok: false,
      code: "MigrationBatchInvalid",
      message: `Migration batch must contain at least ${minRows} row(s); received ${rowCount}.`,
      details
    };
  }
  if (rowCount > maxRows) {
    return {
      ok: false,
      code: "MigrationBatchInvalid",
      message: `Migration batch exceeds maximum of ${maxRows} rows; received ${rowCount}.`,
      details
    };
  }
  if (!Number.isFinite(payloadBytes) || payloadBytes > maxBytes) {
    return {
      ok: false,
      code: "MigrationBatchInvalid",
      message: `Migration batch payload (${payloadBytes} bytes) exceeds maximum of ${maxBytes} bytes.`,
      details
    };
  }
  return { ok: true };
}

export type MigrationConfirmationScope = {
  operation: string;
  companyId: string;
  companyGroupId: string;
  actorType: string;
  auditUserId: string;
  integration: string;
  entityType: string;
  snapshotId: string;
};

export type MigrationConfirmationDigests = {
  /** Digest of existing DB state relevant to this batch before commit. */
  before: string;
  /** Digest of the canonical target mapping set after commit. */
  result: string;
  /** Digest of planned row dispositions and payloads. */
  plan: string;
};

type SignedConfirmationPayload = {
  v: 1;
  before: string;
  result: string;
  plan: string;
};

function confirmationSigningKey(secret: string): Buffer {
  if (!secret) {
    throw new Error("Migration confirmation tokens require SESSION_SECRET");
  }
  return Buffer.from(
    hkdfSync("sha256", secret, "carbon", "migration-batch/1", 32)
  );
}

/**
 * Sign a preview confirmation token binding the caller, tenant, integration,
 * pre-commit state digest (`before`), planned dispositions (`plan`), and
 * expected post-commit mapping digest (`result`).
 */
export function signMigrationConfirmationToken(
  secret: string,
  scope: MigrationConfirmationScope,
  digests: MigrationConfirmationDigests
): string {
  const payload: SignedConfirmationPayload = {
    v: 1,
    before: digests.before,
    result: digests.result,
    plan: digests.plan
  };
  const body = Buffer.from(canonicalJson(payload), "utf8").toString(
    "base64url"
  );
  const mac = createHmac("sha256", confirmationSigningKey(secret))
    .update(canonicalJson({ scope, body }))
    .digest("base64url");
  return `${body}.${mac}`;
}

export type VerifyConfirmationResult =
  | { ok: true; match: "exact" | "alreadyApplied" }
  | { ok: false; reason: string };

/**
 * Verify a supplied confirmation token against the live locked state.
 * - Matches `"exact"` when `before`, `plan`, and `result` match the preview.
 * - Matches `"alreadyApplied"` when every row in the batch is already mapped
 *   with the exact promised `result` digest (safe network-timeout retry).
 * - Rejects tampered, cross-tenant, cross-user, or stale-state tokens.
 */
export function verifyMigrationConfirmationToken(
  secret: string,
  token: string,
  scope: MigrationConfirmationScope,
  current: MigrationConfirmationDigests & { allRowsAlreadyApplied: boolean }
): VerifyConfirmationResult {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "Malformed confirmation token." };
  }
  const [body, mac] = parts;
  const expectedMac = createHmac("sha256", confirmationSigningKey(secret))
    .update(canonicalJson({ scope, body }))
    .digest();
  const suppliedMac = Buffer.from(mac, "base64url");
  if (
    suppliedMac.length !== expectedMac.length ||
    !timingSafeEqual(suppliedMac, expectedMac)
  ) {
    return {
      ok: false,
      reason:
        "Confirmation token is invalid or bound to a different company, caller, or batch."
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "Unreadable confirmation token payload." };
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as SignedConfirmationPayload).v !== 1 ||
    typeof (parsed as SignedConfirmationPayload).before !== "string" ||
    typeof (parsed as SignedConfirmationPayload).result !== "string" ||
    typeof (parsed as SignedConfirmationPayload).plan !== "string"
  ) {
    return { ok: false, reason: "Unsupported confirmation token format." };
  }

  const signed = parsed as SignedConfirmationPayload;
  if (
    signed.before === current.before &&
    signed.plan === current.plan &&
    signed.result === current.result
  ) {
    return { ok: true, match: "exact" };
  }
  if (current.allRowsAlreadyApplied && signed.result === current.result) {
    return { ok: true, match: "alreadyApplied" };
  }
  return {
    ok: false,
    reason:
      "Underlying state or batch payload changed since preview. Run a fresh preview before committing."
  };
}

export type MigrationMappingProvenance = {
  version: 1;
  supersededRevisions?: string[];
  sourceSystem: string;
  sourceCompanyId: string;
  snapshotId: string;
  batchId: string;
  sourceObjectType: string;
  sourceRevision: string;
  parentExternalId: string | null;
  crosswalkKey: string | null;
  payloadDigest: string;
  importedAt: string;
  importedBy: string;
  envelope?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
};

export function parseMigrationMappingMetadata(
  metadata: unknown
): MigrationMappingProvenance | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const record = metadata as Record<string, unknown>;
  if (
    typeof record.payloadDigest !== "string" ||
    typeof record.sourceRevision !== "string"
  ) {
    return null;
  }
  return {
    version: 1,
    sourceSystem:
      typeof record.sourceSystem === "string" ? record.sourceSystem : "",
    sourceCompanyId:
      typeof record.sourceCompanyId === "string" ? record.sourceCompanyId : "",
    snapshotId: typeof record.snapshotId === "string" ? record.snapshotId : "",
    batchId: typeof record.batchId === "string" ? record.batchId : "",
    sourceObjectType:
      typeof record.sourceObjectType === "string"
        ? record.sourceObjectType
        : "",
    sourceRevision: record.sourceRevision,
    supersededRevisions: Array.isArray(record.supersededRevisions)
      ? record.supersededRevisions.filter(
          (id): id is string => typeof id === "string"
        )
      : undefined,
    parentExternalId:
      typeof record.parentExternalId === "string"
        ? record.parentExternalId
        : null,
    crosswalkKey:
      typeof record.crosswalkKey === "string" ? record.crosswalkKey : null,
    payloadDigest: record.payloadDigest,
    importedAt: typeof record.importedAt === "string" ? record.importedAt : "",
    importedBy: typeof record.importedBy === "string" ? record.importedBy : "",
    envelope:
      typeof record.envelope === "object" && record.envelope !== null
        ? (record.envelope as Record<string, unknown>)
        : undefined,
    provenance:
      typeof record.provenance === "object" && record.provenance !== null
        ? (record.provenance as Record<string, unknown>)
        : undefined
  };
}

export function buildMigrationMappingMetadata(
  input: Omit<MigrationMappingProvenance, "version">
): MigrationMappingProvenance {
  return {
    version: 1,
    ...input
  };
}

export type MigrationRowDisposition =
  | "create"
  | "skip"
  | "update"
  | "conflict"
  | "error";

export type ExistingMigrationMapping = {
  id: string;
  entityId: string;
  externalId: string;
  allowDuplicateExternalId: boolean;
  sourceRevision: string | null;
  payloadDigest: string | null;
  crosswalkKey: string | null;
  entityExists: boolean;
  supersededRevisions?: string[];
};

export type MigrationPlannerRowInput = {
  index: number;
  externalId: string;
  sourceRevision: string;
  payloadDigest: string;
  suppliedPayloadDigest?: string | null;
  allowDuplicateExternalId: boolean;
  crosswalkKey?: string | null;
  /** Entity-specific validation or dependency refusal, if any. */
  domainIssue?: {
    code: MigrationRefusalCode;
    reason: string;
  } | null;
  /** Natural-key conflict with an existing unmapped Carbon record, if any. */
  naturalKeyConflict?: {
    existingEntityId: string;
    reason: string;
  } | null;
};

export type MigrationRowPlan = {
  index: number;
  externalId: string;
  crosswalkKey: string | null;
  sourceRevision: string;
  payloadDigest: string;
  allowDuplicateExternalId: boolean;
  disposition: MigrationRowDisposition;
  entityId: string | null;
  code: MigrationRefusalCode | null;
  reason: string | null;
};

export type MigrationBatchSummary = {
  totalRows: number;
  createCount: number;
  skipCount: number;
  updateCount: number;
  conflictCount: number;
  errorCount: number;
  payloadBytes: number;
};

export type MigrationBatchPlan = {
  rows: MigrationRowPlan[];
  summary: MigrationBatchSummary;
  canCommit: boolean;
  hasWrites: boolean;
  allSkipped: boolean;
  skippedExternalIds: string[];
  errors: MigrationRowPlan[];
  conflicts: MigrationRowPlan[];
  blockingCode: MigrationRefusalCode | null;
};

export function planMigrationBatchRows(args: {
  rows: readonly MigrationPlannerRowInput[];
  existingByExternalId: ReadonlyMap<
    string,
    readonly ExistingMigrationMapping[]
  >;
  payloadBytes: number;
  updateOnNewRevision?: boolean;
}): MigrationBatchPlan {
  const {
    rows,
    existingByExternalId,
    payloadBytes,
    updateOnNewRevision = false
  } = args;

  const seenStrictExternalIds = new Set<string>();
  const seenCrosswalkKeys = new Set<string>();
  const seenExternalMode = new Map<string, boolean>();
  const planned: MigrationRowPlan[] = [];

  for (const row of rows) {
    const crosswalkKey = row.crosswalkKey ?? null;
    const base = {
      index: row.index,
      externalId: row.externalId,
      crosswalkKey,
      sourceRevision: row.sourceRevision,
      payloadDigest: row.payloadDigest,
      allowDuplicateExternalId: row.allowDuplicateExternalId
    };

    if (
      row.suppliedPayloadDigest &&
      row.suppliedPayloadDigest !== row.payloadDigest
    ) {
      planned.push({
        ...base,
        disposition: "error",
        entityId: null,
        code: "MigrationBatchInvalid",
        reason: `Supplied payloadDigest does not match computed canonical digest for externalId "${row.externalId}".`
      });
      continue;
    }

    if (row.domainIssue) {
      planned.push({
        ...base,
        disposition: "error",
        entityId: null,
        code: row.domainIssue.code,
        reason: row.domainIssue.reason
      });
      continue;
    }

    const previousMode = seenExternalMode.get(row.externalId);
    if (
      previousMode !== undefined &&
      previousMode !== row.allowDuplicateExternalId
    ) {
      planned.push({
        ...base,
        disposition: "conflict",
        entityId: null,
        code: "MigrationCrosswalkConflict",
        reason: `Row mixes allowDuplicateExternalId=${row.allowDuplicateExternalId} with allowDuplicateExternalId=${previousMode} for externalId "${row.externalId}".`
      });
      continue;
    }
    seenExternalMode.set(row.externalId, row.allowDuplicateExternalId);

    if (!row.allowDuplicateExternalId) {
      if (seenStrictExternalIds.has(row.externalId)) {
        planned.push({
          ...base,
          disposition: "conflict",
          entityId: null,
          code: "MigrationCrosswalkConflict",
          reason: `Duplicate externalId "${row.externalId}" in batch while allowDuplicateExternalId is false.`
        });
        continue;
      }
      seenStrictExternalIds.add(row.externalId);
    } else {
      if (!crosswalkKey) {
        planned.push({
          ...base,
          disposition: "error",
          entityId: null,
          code: "MigrationBatchInvalid",
          reason: `Row for externalId "${row.externalId}" sets allowDuplicateExternalId=true and requires a non-empty crosswalkKey.`
        });
        continue;
      }
      const compositeKey = `${row.externalId}\0${crosswalkKey}`;
      if (seenCrosswalkKeys.has(compositeKey)) {
        planned.push({
          ...base,
          disposition: "conflict",
          entityId: null,
          code: "MigrationCrosswalkConflict",
          reason: `Duplicate crosswalkKey "${crosswalkKey}" for externalId "${row.externalId}" within batch.`
        });
        continue;
      }
      seenCrosswalkKeys.add(compositeKey);
    }

    const liveMappings = (
      existingByExternalId.get(row.externalId) ?? []
    ).filter((m) => m.entityExists);

    if (
      liveMappings.some(
        (m) => m.allowDuplicateExternalId !== row.allowDuplicateExternalId
      )
    ) {
      planned.push({
        ...base,
        disposition: "conflict",
        entityId: null,
        code: "MigrationCrosswalkConflict",
        reason: `ExternalId "${row.externalId}" is already mapped with a different crosswalk mode.`
      });
      continue;
    }
    const existing = row.allowDuplicateExternalId
      ? liveMappings.find((m) => m.crosswalkKey === crosswalkKey)
      : liveMappings[0];
    // A revision can claim another row's number just as a new record can.
    // An exact replay makes no change to the existing record.
    if (
      row.naturalKeyConflict &&
      existing?.payloadDigest !== row.payloadDigest
    ) {
      planned.push({
        ...base,
        disposition: "conflict",
        entityId: row.naturalKeyConflict.existingEntityId,
        code: "MigrationPayloadConflict",
        reason: row.naturalKeyConflict.reason
      });
      continue;
    }
    if (existing) {
      const mapped = { ...base, entityId: existing.entityId };
      // Source revisions can be opaque. A retired revision must never overwrite its successor.
      const retired = existing.supersededRevisions?.includes(
        row.sourceRevision
      );
      if (existing.payloadDigest === row.payloadDigest) {
        planned.push({
          ...mapped,
          disposition: "skip",
          code: null,
          reason: null
        });
      } else if (
        updateOnNewRevision &&
        !retired &&
        (existing.sourceRevision ?? "1") !== row.sourceRevision
      ) {
        planned.push({
          ...mapped,
          disposition: "update",
          code: null,
          reason: null
        });
      } else {
        planned.push({
          ...mapped,
          disposition: "conflict",
          code: "MigrationPayloadConflict",
          reason: retired
            ? `Source revision "${row.sourceRevision}" for "${row.externalId}" has already been superseded.`
            : `Conflicting payload digest for externalId "${row.externalId}" at sourceRevision "${row.sourceRevision}".`
        });
      }
      continue;
    }

    planned.push({
      ...base,
      disposition: "create",
      entityId: null,
      code: null,
      reason: null
    });
  }

  let createCount = 0;
  let skipCount = 0;
  let updateCount = 0;
  let conflictCount = 0;
  let errorCount = 0;
  const skippedExternalIds: string[] = [];
  const errors: MigrationRowPlan[] = [];
  const conflicts: MigrationRowPlan[] = [];

  for (const row of planned) {
    switch (row.disposition) {
      case "create":
        createCount += 1;
        break;
      case "skip":
        skipCount += 1;
        skippedExternalIds.push(row.externalId);
        break;
      case "update":
        updateCount += 1;
        break;
      case "conflict":
        conflictCount += 1;
        conflicts.push(row);
        break;
      case "error":
        errorCount += 1;
        errors.push(row);
        break;
    }
  }

  const summary: MigrationBatchSummary = {
    totalRows: planned.length,
    createCount,
    skipCount,
    updateCount,
    conflictCount,
    errorCount,
    payloadBytes
  };

  let blockingCode: MigrationRefusalCode | null = null;
  if (conflicts.some((c) => c.code === "MigrationCrosswalkConflict")) {
    blockingCode = "MigrationCrosswalkConflict";
  } else if (conflicts.length > 0) {
    blockingCode = "MigrationPayloadConflict";
  } else if (errors.some((e) => e.code === "MigrationDependencyMissing")) {
    blockingCode = "MigrationDependencyMissing";
  } else if (errors.length > 0) {
    blockingCode = "MigrationBatchInvalid";
  }

  const canCommit = conflictCount === 0 && errorCount === 0;
  const hasWrites = canCommit && (createCount > 0 || updateCount > 0);
  const allSkipped =
    canCommit && planned.length > 0 && skipCount === planned.length;

  return {
    rows: planned,
    summary,
    canCommit,
    hasWrites,
    allSkipped,
    skippedExternalIds,
    errors,
    conflicts,
    blockingCode
  };
}

/** Deterministic digest of the pre-commit state relevant to a migration batch. */
export function computeMigrationBeforeDigest(state: {
  existingMappings: readonly {
    externalId: string;
    entityId: string;
    allowDuplicateExternalId: boolean;
    sourceRevision: string | null;
    payloadDigest: string | null;
    crosswalkKey: string | null;
    entityExists: boolean;
  }[];
  dependencies: unknown;
  naturalKeys: unknown;
}): string {
  const sortedMappings = [...state.existingMappings].sort(
    (a, b) =>
      compareText(a.externalId, b.externalId) ||
      compareText(a.crosswalkKey, b.crosswalkKey) ||
      compareText(a.entityId, b.entityId)
  );
  return computeMigrationPayloadDigest({
    existingMappings: sortedMappings,
    dependencies: state.dependencies,
    naturalKeys: state.naturalKeys
  });
}

/** Deterministic digest of the post-commit target records promised by a batch. */
export function computeMigrationResultDigest(
  rows: readonly Pick<
    MigrationRowPlan,
    | "externalId"
    | "crosswalkKey"
    | "sourceRevision"
    | "payloadDigest"
    | "allowDuplicateExternalId"
  >[]
): string {
  const projected = rows
    .map((r) => ({
      externalId: r.externalId,
      crosswalkKey: r.crosswalkKey,
      sourceRevision: r.sourceRevision,
      payloadDigest: r.payloadDigest,
      allowDuplicateExternalId: r.allowDuplicateExternalId
    }))
    .sort(
      (a, b) =>
        compareText(a.externalId, b.externalId) ||
        compareText(a.crosswalkKey, b.crosswalkKey) ||
        compareText(a.payloadDigest, b.payloadDigest)
    );
  return computeMigrationPayloadDigest(projected);
}

/** Deterministic digest of the exact dispositions computed during preview. */
export function computeMigrationPlanDigest(
  rows: readonly Pick<
    MigrationRowPlan,
    | "index"
    | "externalId"
    | "crosswalkKey"
    | "sourceRevision"
    | "payloadDigest"
    | "allowDuplicateExternalId"
    | "disposition"
    | "entityId"
    | "code"
  >[]
): string {
  return computeMigrationPayloadDigest(
    rows.map((r) => ({
      index: r.index,
      externalId: r.externalId,
      crosswalkKey: r.crosswalkKey,
      sourceRevision: r.sourceRevision,
      payloadDigest: r.payloadDigest,
      allowDuplicateExternalId: r.allowDuplicateExternalId,
      disposition: r.disposition,
      entityId: r.entityId,
      code: r.code
    }))
  );
}
