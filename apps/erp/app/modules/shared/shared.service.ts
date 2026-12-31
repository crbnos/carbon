// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { isDataLayerError } from "@carbon/api/errors";
import {
  type PermissionRule,
  type Permission,
  type Requirement,
  type RowsToRead,
  resolvePermissions
} from "@carbon/api/permissions";
import {
  type CreateInput,
  type CreateResult,
  type CreateResultFor,
  createInput,
  type PostingCaller
} from "@carbon/api/postings";
import type { PostingHandles } from "@carbon/api/postings.server";
import {
  type Actor,
  createServiceContext,
  NO_ORIGIN,
  readRowRequirement,
  type ServiceContext
} from "@carbon/api/service-fn.server";
import { attempt } from "@carbon/api/service-tools.server";
import {
  itemLedgerInStripes,
  loadProjectStock,
  type StockStripe
} from "@carbon/api/stock-stripes";
import { error, getAppUrl, readClaimsFresh } from "@carbon/auth";
import { authenticateApiKey } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { flash } from "@carbon/auth/session.server";
import {
  type AnyPostgresClient,
  Constants,
  type Database,
  getLocationOwnTimeZone,
  getPlanningWeekStartDay,
  isKysely,
  type Json,
  PERIOD_LOCK_KEY,
  type WeekStartDay,
  getCompanyTimeZone as resolveCompanyTimeZone
} from "@carbon/database";
import {
  type AccessActor,
  type AccessRequirement,
  type AnyOfGate,
  admits,
  anyOf,
  ITEM_PAGES,
  ITEM_TYPE_PAGES,
  type PageGate,
  pageById,
  Permissions,
  refusalReason,
  userActor
} from "@carbon/database/access";
import {
  backdatedPostingDateRefusal,
  isBeforeCutover
} from "@carbon/database/accounting-cutover-dates";
import { DOCUMENT_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import { lockInTransaction } from "@carbon/database/advisory-lock";
import {
  type KyselyDatabase as DB,
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import {
  type ContractPosition,
  EMPTY_POSITION
} from "@carbon/database/contract-position";
import {
  isCostLayer,
  orderLayersForConsumption,
  relieveLayers
} from "@carbon/database/cost-relief";
import { reasonText } from "@carbon/database/database-error";
import { TEMPLATE_ASSET_PREFIX } from "@carbon/database/dataset-assets";
import type { AutomaticJournalStatus } from "@carbon/database/journal-posting-status";
import {
  assertPostingStatusUnchanged,
  type OptionalDefaultRole,
  readAccountingCutoverDate,
  readPostingContext,
  resolveDefaultAccount
} from "@carbon/database/journal-posting-status";
import { toJson } from "@carbon/database/json";
import type { AccountType } from "@carbon/database/ledger";
import { accountTypeFromClass, isAccountClass } from "@carbon/database/ledger";
import {
  makeMethodStatus,
  quoteStatus,
  salesRfqStatus,
  supplierSupplierStatus,
  trackedEntityStatus
} from "@carbon/database/lifecycle";
import {
  buildMigrationMappingMetadata,
  computeDefaultMigrationBatchId,
  computeMigrationBeforeDigest,
  computeMigrationPlanDigest,
  computeMigrationResultDigest,
  computeMigrationRowDigest,
  type ExistingMigrationMapping,
  measureMigrationBatchBytes,
  MIGRATION_CHECKPOINT_ENTITY_TYPE,
  type MigrationBatchSummary,
  type MigrationBatchPlan,
  type MigrationConfirmationDigests,
  type MigrationConfirmationScope,
  type MigrationMasterDataEntityType,
  type MigrationPlannerRowInput,
  type MigrationRefusalCode,
  type MigrationRowPlan,
  migrationBatchLockKey,
  migrationCheckpointEntityId,
  migrationCheckpointExternalId,
  migrationIntegrationKey,
  parseMigrationMappingMetadata,
  planMigrationBatchRows,
  signMigrationConfirmationToken,
  validateMigrationBatchLimits,
  verifyMigrationConfirmationToken
} from "@carbon/database/migration-batch";
import {
  type BinStock,
  chooseHeldStockBin,
  chooseSourceBin,
  keepInspectionHeldStock,
  planHeldStockDraw,
  planStripedUntrackedDraw,
  type StripedBinDraw,
  untrackedDrawLockKey
} from "@carbon/database/picked-consumption";
import {
  equals,
  SCALE,
  assertBalanced,
  deriveRate,
  EPSILON,
  round,
  isBalanced
} from "@carbon/database/precision";
import { quoteToOrderPriceTrace } from "@carbon/database/price-trace";
import {
  assignReceiptBatchNumbers,
  receiptBatchNumberBase
} from "@carbon/database/receipt-batch-numbers";
import { releaseReceiptSerialEntities } from "@carbon/database/receipt-serials";
import type * as rows from "@carbon/database/rows";
import type * as rowsModule from "@carbon/database/rows";
import {
  contains,
  inOrder,
  insertRows,
  many,
  maybeSingle,
  neq,
  newIds,
  rpcValue,
  single,
  updateRows,
  updateRowsById
} from "@carbon/database/rows";
import {
  roundSalesPostingAmounts,
  type SalesPostingAmountsInput,
  salesTaxableBase
} from "@carbon/database/sales-posting-amounts";
import type { SalesPostingAccount } from "@carbon/database/sales-posting-amounts";
import { getCompanySandbox } from "@carbon/database/sandbox";
import { getNextSequence } from "@carbon/database/sequence";
import {
  activationRefusalMessage,
  binShortfall,
  getMethodPartsMissingPullFrom,
  getStrictBackflushSettings,
  pullFromStorageUnit,
  strictBackflushLockKey,
  summarizeList
} from "@carbon/database/strict-backflush";
import {
  type CurrencyRate,
  convertUnitPrice,
  supplierPartCurrency
} from "@carbon/database/supplier-part-price";
import {
  chargedTaxPercent,
  effectiveComponents,
  lineRateMismatches,
  purchaseLineTaxParts,
  receiptLineTax,
  receiptUnitCost,
  splitLineTax,
  type TaxCodeInput,
  taxCodesWithoutComponents
} from "@carbon/database/tax-components";
import {
  negateTaxLedgerRows,
  type TaxLedgerLine,
  type TaxLedgerRow
} from "@carbon/database/tax-ledger";
import {
  ImplementationHubEmail,
  SalesOrderEmail
} from "@carbon/documents/email";
import { Email, resolveEmailDelivery } from "@carbon/ee/email/delivery";
import { type SyncedEntityType, syncedEntities } from "@carbon/ee/issue-sync";
import {
  ERP_URL,
  SESSION_SECRET,
  SUPABASE_SERVICE_ROLE_KEY
} from "@carbon/env";
import {
  ConflictError,
  defineServiceError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  RateLimitedError,
  RuleError,
  refusal,
  type ServiceError,
  ValidationError
} from "@carbon/errors";
import {
  getContentType,
  getFileExtension,
  imageTransformErrorMessage,
  storage
} from "@carbon/files";
import { parseCsv } from "@carbon/files/csv";
import {
  type JSONContent,
  linkPartMentions,
  partMentionRefs,
  TiptapText
} from "@carbon/files/markdown";
import { trigger } from "@carbon/jobs";
import { redis } from "@carbon/kv";
import { getPrintedDocument } from "@carbon/lib/document-edit.server";
import { SERVER_MAIL_CONFIGURED } from "@carbon/lib/email.server";
import { isEmailableContact } from "@carbon/lib/party-contact";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import type { Signals } from "@carbon/onboarding";
import { detectImplementationSignals } from "@carbon/onboarding/server";
import { credit, debit, postingYearRefusal } from "@carbon/utils/accounting";
import { indexByMapped, pluckUnique } from "@carbon/utils/arrays";
import { async } from "@carbon/utils/async";
import { EMAIL_ATTACHMENT_URL_SECONDS } from "@carbon/utils/const";
import { datetime, startOfPlanningWeek } from "@carbon/utils/datetime";
import { settleQuantity } from "@carbon/utils/entity-drain";
import { STRIPE_SEND_SANDBOX_BLOCKED } from "@carbon/utils/invoice-send";
import {
  getReadableIdWithRevision,
  resolveItemRefs
} from "@carbon/utils/items";
import {
  generateLeasePayments,
  type LeasePaymentRowInput,
  remainingLeasePayments
} from "@carbon/utils/lease-math";
import { groupBy } from "@carbon/utils/object";
import { redirect } from "@carbon/utils/redirect";
import { requireAffected } from "@carbon/utils/require-affected";
import {
  resolveTrackedEntityBins,
  type TrackedEntityBin
} from "@carbon/utils/resolve-tracked-entity-bin";
import { escapeLike } from "@carbon/utils/supabase";
import { taxableBase } from "@carbon/utils/tax";
import {
  type CalendarDate,
  endOfMonth,
  parseDate,
  startOfMonth
} from "@internationalized/date";
import type {
  PostgrestResponse,
  PostgrestSingleResponse,
  SupabaseClient
} from "@supabase/supabase-js";
import type { Insertable, Selectable } from "kysely";
import { sql, type Transaction } from "kysely";
import { nanoid } from "nanoid";
import { render } from "react-email";
import { createCookieSessionStorage, data } from "react-router";
import { z } from "zod";
import { JOURNAL_BALANCE_TOLERANCE } from "~/modules/accounting/accounting.models";
import {
  getCurrencyByCode,
  getPaymentTermsList,
  postJournalEntry,
  saveJournalEntryWithLines
} from "~/modules/accounting/accounting.service";
import {
  decideLineTax,
  hasNoRateInForce,
  itemTaxDecision,
  type LineTax,
  newPurchaseLineTax,
  noRateInForceMessage,
  hasAccountingCutover,
  periodPostingRefusal,
  parseTrialBalanceAmount
} from "~/modules/accounting/accounting.utils";
import {
  loadReturnLineJobs,
  SHIP_BACK_JOB_STATUSES
} from "~/modules/inventory/inventory.service";
import { shippableEntityStatuses } from "~/modules/inventory/inventory.utils";
import type {
  PurchasePostingAmounts,
  PurchasePostingLine
} from "~/modules/invoicing/invoicing.service";
import {
  canEditChangeNoticeWorkflow,
  changeNoticeLockedMessage,
  deriveItemMethodUpdate
} from "~/modules/items/items.models";
import {
  cascadeSourcingAndMethodTypeToMethodMaterials,
  getChangeNoticeEngineeringLocks,
  getLockVerdict,
  type LockCheck,
  lockMaterialReadableIds,
  type ReleaseControl
} from "~/modules/items/items.service";
import { getMethod } from "~/modules/production/production.service";
import {
  outsideProcessingTargetRefusal,
  purchaseOrderLineRemainingToInvoice,
  readDefaultPurchaseOrderSupplierParties,
  SUPPLIER_CONTACT_EMAIL_REQUIRED
} from "~/modules/purchasing/purchasing.models";
import { priceOutsideProcessingLines } from "~/modules/purchasing/purchasing.utils";
import { getLocationsList } from "~/modules/resources/resources.service";
import { CUSTOMER_CONTACT_EMAIL_REQUIRED } from "~/modules/sales/sales.models";
import {
  getCustomerContact,
  getSalesOrder,
  getSalesOrderCustomerDetails,
  getSalesOrderLines
} from "~/modules/sales/sales.service";
import { getCompany, withLogoUrls } from "~/modules/settings/settings.service";
import type { CustomFieldsTableType } from "~/modules/settings/types";
import { getUser, getUserDefaults } from "~/modules/users/users.service";
import { path } from "~/utils/path";
import {
  type GenericQueryFilters,
  LIST_COUNT,
  listCount,
  type Paging,
  setGenericQueryFilters
} from "~/utils/query";
import {
  type assignableTables,
  getValidMethodTypes,
  type ImportMasterDataBatchInput,
  type MigrationMasterDataRowInput,
  methodItemType,
  migrationMasterDataRowDataValidators,
  type NoteField,
  type NoteTable,
  type noteFields,
  operationTypes,
  type standardFactorType,
  toTiptapDoc,
  journalEntryImportStatuses
} from "./shared.models";
import {
  flatChargeShare,
  quoteToSalesOrderPermission,
  salesRfqToQuotePermission,
  supplierQuoteToPurchaseOrderPermission
} from "./shared.utils";
import type { ItemModelUpload, MethodRowsAdded } from "./types";

const logger = getLogger("erp", "shared");

/**
 * Whether Settings require an email on every supplier or customer contact
 * ("Require an Email on Supplier / Customer Contacts").
 */
export async function isContactEmailRequired(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  party: "supplier" | "customer"
): Promise<boolean> {
  const settings = await db
    .selectFrom("companySettings")
    .select(["requireSupplierContactEmail", "requireCustomerContactEmail"])
    .where("id", "=", companyId)
    .executeTakeFirst();
  return party === "supplier"
    ? settings?.requireSupplierContactEmail === true
    : settings?.requireCustomerContactEmail === true;
}

export async function deleteNote(
  client: SupabaseClient<Database>,
  noteId: string
) {
  return requireAffected(
    client.from("note").update({ active: false }).eq("id", noteId).select("id")
  );
}

export async function deleteSavedView(
  client: SupabaseClient<Database>,
  viewId: string
) {
  return requireAffected(
    client.from("tableView").delete().eq("id", viewId).select("id")
  );
}

export async function generateEmbedding(
  client: SupabaseClient<Database>,
  text: string
): Promise<number[]> {
  const response = await client.functions.invoke("embedding", {
    body: { text }
  });

  if (response.error) {
    throw new Error(
      `Failed to generate embedding: ${
        response.error.message || "Unknown error"
      }`
    );
  }

  if (!response.data?.embedding) {
    throw new Error("No embedding returned from function");
  }

  return response.data.embedding as number[];
}

export async function getBase64ImageFromSupabase(
  client: SupabaseClient<Database>,
  path: string
) {
  // Legacy stored HEIC can't be decoded by consumers (PDF rendering) — serve
  // the imgproxy JPEG rendition instead. Everything else passes through raw.
  const extension = getFileExtension(path);
  const heic = extension === "heic" || extension === "heif";

  // Private object paths are prefixed with the owning company's id. A path
  // with no leading segment has no company to resolve a bucket from, and
  // `.company("")` throws — this function's contract is to return null on a
  // miss, so callers would get a rejected promise instead of the fallback.
  const companyId = path.split("/")[0];
  if (!companyId) {
    return null;
  }

  // Demo-template artwork is bundled with the app, not uploaded — there is no
  // storage object to download. It is also SVG, which react-pdf's <Image>
  // cannot decode (JPG/PNG only), so there is nothing to hand a PDF either.
  if (path.startsWith(TEMPLATE_ASSET_PREFIX)) {
    return null;
  }

  const { data, error } = await storage(client)
    .company(companyId)
    .download(path, heic ? { transform: { quality: 90 } } : undefined);
  if (!data) {
    if (heic) {
      logger.error(
        imageTransformErrorMessage(error, "Failed to transform HEIC file"),
        { path, error }
      );
    }
    return null;
  }

  const base64String = Buffer.from(await data.arrayBuffer()).toString("base64");

  const contentType = heic ? "image/jpeg" : getContentType(extension);
  const mimeType = contentType.startsWith("image/") ? contentType : "image/png";

  return `data:${mimeType};base64,${base64String}`;
}

export async function getCountries(client: SupabaseClient<Database>) {
  return client.from("country").select("*").order("name");
}

/** Every ISO currency, by name. */
export async function getCurrencyCodes(client: SupabaseClient<Database>) {
  return client.from("currencyCode").select("code, name").order("name");
}

/**
 * Timezone names from the database's own tzdata (pg_timezone_names via the
 * get_timezone_names RPC) — the authoritative list for what AT TIME ZONE
 * resolves.
 */
export async function getTimezoneNames(client: SupabaseClient<Database>) {
  return client.rpc("get_timezone_names");
}

/**
 * The item's CAD model in the same shape the line views expose it, so it drops
 * straight into `<CadModel modelUpload={...} />`. Always the full shape — an item
 * with no model is every field null, never a narrower branch.
 */
export async function getModelByItemId(
  client: SupabaseClient<Database>,
  itemId: string
): Promise<ItemModelUpload> {
  const item = await client
    .from("item")
    .select("id, modelUploadId")
    .eq("id", itemId)
    .single();

  const noModel: ItemModelUpload = {
    itemId: item.data?.id ?? null,
    modelId: null,
    modelName: null,
    modelPath: null,
    modelSize: null,
    thumbnailPath: null
  };

  if (!item.data?.modelUploadId) return noModel;

  const model = await client
    .from("modelUpload")
    .select("id, name, modelPath, size, thumbnailPath")
    .eq("id", item.data.modelUploadId)
    .maybeSingle();

  if (!model.data) return noModel;

  return {
    itemId: item.data.id,
    modelId: model.data.id,
    modelName: model.data.name,
    modelPath: model.data.modelPath,
    modelSize: model.data.size,
    thumbnailPath: model.data.thumbnailPath
  };
}

export async function getNotes(
  client: SupabaseClient<Database>,
  documentId: string
) {
  return client
    .from("note")
    .select(
      "id, note, createdAt, user!notes_createdBy_fkey(id, fullName, avatarUrl)"
    )
    .eq("documentId", documentId)
    .eq("active", true)
    .order("createdAt");
}

export async function getPeriods(
  client: SupabaseClient<Database>,
  { startDate, endDate }: { startDate: string; endDate: string }
) {
  const endWithTime = endDate.includes("T") ? endDate : `${endDate}T23:59:59`;
  return client
    .from("period")
    .select("*")
    .gte("startDate", startDate)
    .lte("endDate", endWithTime);
}

export async function getSavedViews(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  return client
    .from("tableView")
    .select("*")
    .eq("createdBy", userId)
    .eq("companyId", companyId)
    .order("name");
}

export async function getTagsList(
  client: SupabaseClient<Database>,
  companyId: string,
  table?: string | null
) {
  let query = client.from("tag").select("name").eq("companyId", companyId);

  if (table) {
    query = query.eq("table", table);
  }

  return query.order("name");
}

/**
 * One table's CSV import. Not published: `importCsvFile` is the operation,
 * and checks the table's permission and mappings first.
 */
export function importCsv(
  ctx: ServiceContext,
  args: {
    table: string;
    filePath: string;
    columnMappings: Record<string, string>;
    enumMappings?: Record<string, Record<string, string>>;
  }
) {
  // `importCsvTable` refuses a table it does not import.
  return invokePosting(
    ctx,
    "import-csv",
    args as z.input<typeof importCsvInput>,
    importCsvTable
  );
}

export async function insertNote(
  client: SupabaseClient<Database>,
  note: {
    note: string;
    documentId: string;
    companyId: string;
    createdBy: string;
  }
) {
  return client.from("note").insert([note]).select("*").single();
}

export async function insertTag(
  client: SupabaseClient<Database>,
  tag: Database["public"]["Tables"]["tag"]["Insert"]
) {
  return client.from("tag").insert(tag).select("*").single();
}

export async function getExternalLink(
  client: SupabaseClient<Database>,
  id: string
) {
  let query = client.from("externalLink").select("*").eq("id", id).single();

  return query;
}

export async function upsertExternalLink(
  client: SupabaseClient<Database>,
  externalLink:
    | Database["public"]["Tables"]["externalLink"]["Insert"]
    | Database["public"]["Tables"]["externalLink"]["Update"]
) {
  if ("id" in externalLink && externalLink.id) {
    return client
      .from("externalLink")
      .update(externalLink)
      .eq("id", externalLink.id)
      .select("id")
      .single();
  }
  return client
    .from("externalLink")
    .insert(
      externalLink as Database["public"]["Tables"]["externalLink"]["Insert"]
    )
    .select("id")
    .single();
}

export const CUSTOMER_PORTALS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getCustomerPortals(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  // Joined for the search, which matches the customer's name. Every portal
  // has its customer (the form requires one), so the inner join drops none.
  let query = client
    .from("externalLink")
    .select("*, customer!inner(id)", { count: listCount(args) })
    .eq("companyId", companyId)
    .eq("documentType", "Customer");

  if (args?.search) {
    query = query.ilike("customer.name", `%${escapeLike(args.search)}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, CUSTOMER_PORTALS_PAGING);
  }

  return query;
}

export async function updateModelThumbnail(
  client: SupabaseClient<Database>,
  modelId: string,
  thumbnailPath: string
) {
  return requireAffected(
    client
      .from("modelUpload")
      .update({ thumbnailPath })
      .eq("id", modelId)
      .select("id")
  );
}

export async function updateNote(
  client: SupabaseClient<Database>,
  id: string,
  note: string
) {
  return requireAffected(
    client.from("note").update({ note }).eq("id", id).select("id")
  );
}

export async function upsertSavedView(
  client: SupabaseClient<Database>,
  view: {
    id?: string;
    name: string;
    description?: string;
    table: string;
    type: "Public" | "Private";
    filters?: string[];
    sorts?: string[];
    columnPinning?: Json;
    columnVisibility?: Record<string, boolean>;
    columnOrder?: string[];
    userId: string;
    companyId: string;
  }
) {
  const { userId, ...data } = view;
  if ("id" in view && view.id) {
    return client
      .from("tableView")
      .update({
        ...data,
        updatedBy: userId
      })
      .eq("id", view.id)
      .eq("companyId", view.companyId)
      .select("id")
      .single();
  }

  const { data: maxSortOrderData, error: maxSortOrderError } = await client
    .from("tableView")
    .select("sortOrder")
    .order("sortOrder", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (maxSortOrderError) {
    return { data: null, error: maxSortOrderError };
  }

  const newSortOrder = maxSortOrderData ? maxSortOrderData.sortOrder + 1 : 1;

  return client
    .from("tableView")
    .insert({
      ...data,
      createdBy: userId,
      sortOrder: newSortOrder
    })
    .select("id")
    .single();
}

/**
 * Reorder the caller's own saved views in one statement, all or nothing: an
 * id that is not one of their views in the company refuses the whole
 * reorder. Not `updateSortOrder`: a view has no `updatedAt`, and it belongs
 * to its creator rather than to a parent document.
 */
export async function reorderSavedViews(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  updates: { id: string; sortOrder: number }[]
) {
  if (updates.length === 0) return;
  const values = sql.join(
    updates.map(
      ({ id, sortOrder }) => sql`(${id}::text, ${sortOrder}::integer)`
    )
  );
  await db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      id: string;
    }>`UPDATE "tableView" AS t SET "sortOrder" = v."sortOrder", "updatedBy" = ${userId} FROM (VALUES ${values}) AS v("id", "sortOrder") WHERE t."id" = v."id" AND t."companyId" = ${companyId} AND t."createdBy" = ${userId} RETURNING t."id"`.execute(
      trx
    );
    if (rows.length !== updates.length) {
      throw new NotFoundError({ message: "Saved view not found" });
    }
  });
}

// -----------------------------------------------------------------------------
// Enforcement Rules (storage + sales families)
// -----------------------------------------------------------------------------
// Both rule families live in ONE `enforcementRule` table discriminated by
// `family`, so the admin CRUD is written once here rather than duplicated in
// `inventory.service.ts` and `sales.service.ts`. Callers pass their family
// explicitly — there is no per-family wrapper to keep in sync, and adding a
// third family costs nothing here.
//
// Cross-app queries (assignment loaders, evaluator fetches) live in
// `@carbon/ee/rules`; this file is the ERP-only admin surface, because it
// depends on ERP request-utils (GenericQueryFilters, sanitize).

export type EnforcementRuleFamily =
  Database["public"]["Enums"]["enforcementRuleFamily"];

export type EnforcementRuleRow =
  Database["public"]["Tables"]["enforcementRule"]["Row"];

// Authoring writes (`upsertEnforcementRule` / `deleteEnforcementRule`) and their
// `EnforcementRuleInsert` / `EnforcementRuleUpdate` input types moved to
// `@carbon/ee/rules.server` (`packages/ee/src/rules/service.server.ts`), where
// they embed the commercial `requireEntitlement` gate. The read helpers below
// stay here (ERP admin surface, client-safe).

export async function getEnforcementRules(
  client: SupabaseClient<Database>,
  family: EnforcementRuleFamily,
  companyId: string,
  args?: GenericQueryFilters & {
    search?: string | null;
    targetType?:
      | Database["public"]["Enums"]["enforcementRuleTargetType"]
      | null;
  }
): Promise<PostgrestResponse<EnforcementRuleRow>> {
  let query = client
    .from("enforcementRule")
    .select("*", { count: LIST_COUNT })
    .eq("companyId", companyId)
    .eq("family", family);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }
  if (args?.targetType) {
    query = query.eq("targetType", args.targetType);
  }

  // The `family` argument is a union rather than a literal, which is enough to
  // drop PostgREST's inferred row type to `any`; state it once here so every
  // caller gets a real row instead of re-annotating at each call site.
  return setGenericQueryFilters(query, args ?? {}, [
    { column: "name", ascending: true }
  ]) as unknown as Promise<PostgrestResponse<EnforcementRuleRow>>;
}

export async function getEnforcementRule(
  client: SupabaseClient<Database>,
  family: EnforcementRuleFamily,
  id: string,
  companyId: string
): Promise<PostgrestSingleResponse<EnforcementRuleRow>> {
  return (
    client
      .from("enforcementRule")
      .select("*")
      .eq("id", id)
      .eq("family", family)
      // RLS scopes the user client already; the explicit predicate is
      // defense-in-depth for service-role callers (these functions are
      // MCP-exposed).
      .eq("companyId", companyId)
      // Same union-family `any` collapse as `getEnforcementRules` above.
      .single() as unknown as Promise<
      PostgrestSingleResponse<EnforcementRuleRow>
    >
  );
}

/**
 * Pin counts per rule id. Rule ids are globally unique, so counting by id needs
 * no family predicate even though the item table is shared between families.
 * Work-center pins only exist for the storage family; passing sales ids simply
 * matches nothing there.
 */
export async function getEnforcementRuleAssignmentCounts(
  client: SupabaseClient<Database>,
  ruleIds: string[]
) {
  if (ruleIds.length === 0) return { data: {}, error: null };

  const tables = [
    "enforcementRuleItemAssignment",
    "enforcementRuleWorkCenterAssignment"
  ] as const;

  const results = await Promise.all(
    tables.map((table) =>
      client.from(table).select("ruleId").in("ruleId", ruleIds)
    )
  );

  const counts: Record<string, number> = {};
  for (const { data, error } of results) {
    if (error) return { data: {}, error };
    for (const row of (data ?? []) as Array<{ ruleId: string }>) {
      counts[row.ruleId] = (counts[row.ruleId] ?? 0) + 1;
    }
  }

  return { data: counts, error: null };
}
/**
 * Resolve the location a location-scoped screen should render.
 *
 * Precedence: the `?location=` search param, then the user's default location,
 * then the company's first location. Each of the six planning/scheduling
 * screens carried its own copy of this, differing only in where they redirect
 * on failure.
 *
 * The steps run sequentially on purpose: each one usually resolves the id, so
 * running them concurrently would add queries to the common path to save a
 * round-trip on the rare one.
 *
 * The returned id always belongs to `companyId` — callers rely on that, because
 * several run with `bypassRls: true` and then filter only on the location.
 */
export async function resolveLocationId(
  client: SupabaseClient<Database>,
  request: Request,
  args: {
    searchParams: URLSearchParams;
    userId: string;
    companyId: string;
    /** Where to send the user if their defaults can't be read. */
    onDefaultsError: string;
    /** Where to send the user if the company has no locations. */
    onNoLocations: string;
  }
): Promise<string> {
  const { searchParams, userId, companyId, onDefaultsError, onNoLocations } =
    args;

  let locationId = searchParams.get("location");

  // `?location=` is attacker-controlled and five of the six callers run with
  // `bypassRls: true`, over queries that filter on the location with no company
  // predicate of their own (`get_jobs_by_date_range`, `get_unscheduled_jobs`,
  // `get_active_job_operations_by_location`, the `workCenters` reads) — so a
  // foreign id here would return another tenant's rows. Falls back to the
  // user's default rather than 404ing, which is what a stale bookmark should do.
  if (locationId) {
    const requested = await client
      .from("location")
      .select("id")
      .eq("id", locationId)
      .eq("companyId", companyId)
      .maybeSingle();

    if (requested.error || !requested.data) {
      locationId = null;
    }
  }

  if (!locationId) {
    const userDefaults = await getUserDefaults(client, userId, companyId);
    if (userDefaults.error) {
      throw redirect(
        onDefaultsError,
        await flash(
          request,
          error(userDefaults.error, "Failed to load default location")
        )
      );
    }

    locationId = userDefaults.data?.locationId ?? null;
  }

  if (!locationId) {
    const locations = await getLocationsList(client, companyId);
    if (locations.error || !locations.data?.length) {
      throw redirect(
        onNoLocations,
        await flash(
          request,
          error(locations.error, "Failed to load any locations")
        )
      );
    }
    locationId = locations.data[0].id as string;
  }

  return locationId;
}
type PublicTables = Database["public"]["Tables"];

type Views = Database["public"]["Views"];

export async function assign(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    companyId: string;
    table: (typeof assignableTables)[number];
    assignee: string;
  }
) {
  const { id, companyId, table, assignee } = args;
  // Every assignable table has `id`, `companyId` and `assignee`; one stands in
  // for the union.
  return client
    .from(table as "job")
    .update({ assignee: assignee || null })
    .eq("id", id)
    .eq("companyId", companyId)
    .select("id");
}

type NotesWrite<T extends NoteTable> = {
  id: string;
  companyId: string;
  values: { [F in (typeof noteFields)[T][number]]?: NonNullable<Json> } & {
    updatedBy: string;
    updatedAt: string;
  };
};

const notesWriters = {
  salesRfq: (client, { id, companyId, values }) =>
    client
      .from("salesRfq")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  salesRfqLine: (client, { id, companyId, values }) =>
    client
      .from("salesRfqLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  quote: (client, { id, companyId, values }) =>
    client
      .from("quote")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  quoteLine: (client, { id, companyId, values }) =>
    client
      .from("quoteLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  salesOrder: (client, { id, companyId, values }) =>
    client
      .from("salesOrder")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  salesOrderLine: (client, { id, companyId, values }) =>
    client
      .from("salesOrderLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  salesInvoice: (client, { id, companyId, values }) =>
    client
      .from("salesInvoice")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  salesInvoiceLine: (client, { id, companyId, values }) =>
    client
      .from("salesInvoiceLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchasingRfq: (client, { id, companyId, values }) =>
    client
      .from("purchasingRfq")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchasingRfqLine: (client, { id, companyId, values }) =>
    client
      .from("purchasingRfqLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  supplierQuote: (client, { id, companyId, values }) =>
    client
      .from("supplierQuote")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  supplierQuoteLine: (client, { id, companyId, values }) =>
    client
      .from("supplierQuoteLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchaseOrder: (client, { id, companyId, values }) =>
    client
      .from("purchaseOrder")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchaseOrderLine: (client, { id, companyId, values }) =>
    client
      .from("purchaseOrderLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchaseInvoice: (client, { id, companyId, values }) =>
    client
      .from("purchaseInvoice")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  purchaseInvoiceLine: (client, { id, companyId, values }) =>
    client
      .from("purchaseInvoiceLine")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  receipt: (client, { id, companyId, values }) =>
    client
      .from("receipt")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  shipment: (client, { id, companyId, values }) =>
    client
      .from("shipment")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  job: (client, { id, companyId, values }) =>
    client
      .from("job")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  item: (client, { id, companyId, values }) =>
    client
      .from("item")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  fixedAsset: (client, { id, companyId, values }) =>
    client
      .from("fixedAsset")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  pickingList: (client, { id, companyId, values }) =>
    client
      .from("pickingList")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id"),
  stockTransfer: (client, { id, companyId, values }) =>
    client
      .from("stockTransfer")
      .update(values)
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
} satisfies {
  [T in NoteTable]: (
    client: SupabaseClient<Database>,
    write: NotesWrite<T>
  ) => PromiseLike<unknown>;
};

/**
 * Replaces one notes field of a record, as the caller: row-level security
 * decides what they may change. Markdown text becomes the editor's document;
 * empty text clears it to `{}`, as the editor does.
 */
export async function setRecordNotes(
  client: SupabaseClient<Database>,
  args: {
    table: NoteTable;
    id: string;
    field: NoteField;
    text: string;
    companyId: string;
    userId: string;
  }
) {
  const { table, id, field, text, companyId, userId } = args;
  const doc: NonNullable<Json> = text.trim()
    ? TiptapText(text).toDocument()
    : {};
  const notes =
    field === "notes"
      ? { notes: doc }
      : field === "internalNotes"
        ? { internalNotes: doc }
        : { externalNotes: doc };
  return notesWriters[table](client, {
    id,
    companyId,
    values: { ...notes, updatedBy: userId, updatedAt: datetime.timestamp() }
  });
}

type StandardFactor = (typeof standardFactorType)[number];

type OperationStandards = {
  processId: string;
  workCenterId?: string;
  operationSupplierProcessId?: string;
  setupUnit?: StandardFactor;
  setupTime?: number;
  laborUnit?: StandardFactor;
  laborTime?: number;
  laborRate?: number;
  machineUnit?: StandardFactor;
  machineTime?: number;
  machineRate?: number;
  overheadRate?: number;
  operationMinimumCost?: number;
  operationUnitCost?: number;
  operationLeadTime?: number;
};

type FilledStandards = Required<
  Omit<
    OperationStandards,
    "processId" | "workCenterId" | "operationSupplierProcessId"
  >
>;

type WorkCenterStandards = {
  laborRate: number | null;
  machineRate: number | null;
  overheadRate: number | null;
  defaultStandardFactor: StandardFactor | null;
};

/**
 * What the bill of process form fills in for the fields a caller left out of
 * a new operation: units and rates from the chosen work center, else the
 * process's default standard factor and the average of its active work
 * centers; an outside operation's minimum cost and lead time from its
 * supplier process; times 0. A field the caller sent is kept as sent.
 */
export function fillOperationStandards<T extends OperationStandards>(
  operation: T,
  facts: {
    processStandardFactor: StandardFactor | null;
    workCenters: WorkCenterStandards[];
    supplierProcess: {
      minimumCost: number | null;
      leadTime: number | null;
    } | null;
  }
): T & FilledStandards {
  const { workCenters, supplierProcess } = facts;
  const average = (rate: "laborRate" | "machineRate" | "overheadRate") =>
    workCenters.length
      ? workCenters.reduce((sum, center) => sum + (center[rate] ?? 0), 0) /
        workCenters.length
      : 0;
  const unit =
    (operation.workCenterId ? workCenters[0]?.defaultStandardFactor : null) ??
    facts.processStandardFactor ??
    "Hours/Piece";

  return {
    ...operation,
    setupUnit: operation.setupUnit ?? "Total Minutes",
    setupTime: operation.setupTime ?? 0,
    laborUnit: operation.laborUnit ?? unit,
    laborTime: operation.laborTime ?? 0,
    laborRate: operation.laborRate ?? average("laborRate"),
    machineUnit: operation.machineUnit ?? unit,
    machineTime: operation.machineTime ?? 0,
    machineRate: operation.machineRate ?? average("machineRate"),
    overheadRate: operation.overheadRate ?? average("overheadRate"),
    operationMinimumCost:
      operation.operationMinimumCost ?? supplierProcess?.minimumCost ?? 0,
    operationUnitCost: operation.operationUnitCost ?? 0,
    operationLeadTime:
      operation.operationLeadTime ?? supplierProcess?.leadTime ?? 0
  };
}

/**
 * `fillOperationStandards` with the facts read: the process, the chosen work
 * center (or the process's active ones) and the supplier process, all of
 * this company.
 */
export async function withOperationStandards<T extends OperationStandards>(
  ctx: ServiceContext,
  operation: T
): Promise<(T & FilledStandards) | ServiceError> {
  const db = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const [process, workCenters, supplierProcess] = await Promise.all([
    db
      .from("process")
      .select("defaultStandardFactor")
      .eq("id", operation.processId)
      .eq("companyId", companyId)
      .maybeSingle(),
    operation.workCenterId
      ? db
          .from("workCenter")
          .select("laborRate, machineRate, overheadRate, defaultStandardFactor")
          .eq("id", operation.workCenterId)
          .eq("companyId", companyId)
      : db
          .from("workCenterProcess")
          .select(
            "workCenter!inner(laborRate, machineRate, overheadRate, defaultStandardFactor)"
          )
          .eq("processId", operation.processId)
          .eq("companyId", companyId)
          .eq("workCenter.active", true),
    operation.operationSupplierProcessId
      ? db
          .from("supplierProcess")
          .select("minimumCost, leadTime")
          .eq("id", operation.operationSupplierProcessId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null
  ]);
  const failed = process.error ?? workCenters.error ?? supplierProcess?.error;
  if (failed) {
    return new InternalError({
      message: "Failed to read the process defaults",
      cause: failed
    });
  }
  if (!process.data) return new NotFoundError({ message: "Process not found" });

  const centers = (workCenters.data ?? []).map((row) =>
    "workCenter" in row
      ? (row.workCenter as WorkCenterStandards)
      : (row as WorkCenterStandards)
  );
  if (operation.workCenterId && centers.length === 0) {
    return new NotFoundError({ message: "Work center not found" });
  }
  return fillOperationStandards(operation, {
    processStandardFactor: process.data.defaultStandardFactor,
    workCenters: centers,
    supplierProcess: supplierProcess?.data ?? null
  });
}

// One lookup per column, each bounded: an instruction names a handful of parts.
const MAX_PART_LINKS = 100;

/**
 * The stored work instruction for Markdown text. Empty text is `{}`, as the
 * editor stores it: the column is NOT NULL, so `null` refused every clear.
 */
export function workInstructionFromText(text: string) {
  return text.trim() ? TiptapText(text).toDocument() : {};
}

/**
 * The document with each `@[part number]` turned into the part link the
 * editor's `@` writes. A number that names no part of the company, or a bare
 * number with several revisions, refuses the whole text.
 */
async function withPartLinks(ctx: ServiceContext, doc: JSONContent) {
  const refs = partMentionRefs(doc);
  if (refs.length === 0) return doc;
  if (refs.length > MAX_PART_LINKS) {
    return new ValidationError({
      message: `A work instruction links at most ${MAX_PART_LINKS} parts`
    });
  }
  const columns = "id, name, readableId, readableIdWithRevision";
  const [byRevision, byNumber] = await Promise.all([
    ctx.asCaller.supabase
      .from("item")
      .select(columns)
      .eq("companyId", ctx.company.id)
      .in("readableIdWithRevision", refs),
    ctx.asCaller.supabase
      .from("item")
      .select(columns)
      .eq("companyId", ctx.company.id)
      .in("readableId", refs)
  ]);
  const failed = byRevision.error ?? byNumber.error;
  if (failed) {
    return new InternalError({
      message: "Failed to look up the linked parts",
      cause: failed
    });
  }
  const items = new Map(
    [...(byRevision.data ?? []), ...(byNumber.data ?? [])].map((item) => [
      item.id,
      { ...item, readableIdWithRevision: item.readableIdWithRevision ?? "" }
    ])
  );
  const { found, unknown, ambiguous } = resolveItemRefs(refs, [
    ...items.values()
  ]);
  if (unknown.length > 0 || ambiguous.length > 0) {
    return new ValidationError({
      message: [
        ...unknown.map((ref) => `No part has the number ${ref}.`),
        ...ambiguous.map(({ ref, options }) =>
          options.length > 1
            ? `${ref} has several revisions; name one of ${options.join(", ")}.`
            : `More than one part has the number ${ref}.`
        )
      ].join(" ")
    });
  }
  return linkPartMentions(doc, found);
}

/**
 * Replaces one operation's work instruction, as the caller. The text is
 * Markdown, its `@[part number]`s linked, stored as the editor's document;
 * empty text clears it. An id the caller cannot see, or of another company, is
 * `notFound`.
 */
export async function setOperationWorkInstruction(
  ctx: ServiceContext,
  table: "jobOperation" | "methodOperation" | "quoteOperation",
  id: string,
  text: string
) {
  const workInstruction = await withPartLinks(
    ctx,
    workInstructionFromText(text)
  );
  if (isServiceError(workInstruction)) return workInstruction;
  const updated = await ctx.asCaller.supabase
    .from(table as "jobOperation")
    .update({
      workInstruction,
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", id)
    .eq("companyId", ctx.company.id)
    .select("id")
    .maybeSingle();
  if (updated.error) {
    return new InternalError({
      message: "Failed to save the work instruction",
      cause: updated.error
    });
  }
  if (!updated.data)
    return new NotFoundError({ message: "Operation not found" });
  return { id: updated.data.id };
}

export async function getCustomFieldsCacheKey(args?: {
  companyId?: string;
  module?: string;
  table?: string;
}) {
  return `customFields:${args?.companyId}:${args?.module ?? ""}:${
    args?.table ?? ""
  }`;
}

export async function getCustomFieldsSchemas(
  client: SupabaseClient<Database>,
  args?: {
    companyId: string;
    module?: string;
    table?: string;
  }
) {
  const key = await getCustomFieldsCacheKey(args);

  // redis.get returns null on a cache miss (or when Redis is unreachable — the
  // @carbon/kv resilience wrapper fails soft). Treat both, and a malformed
  // cached payload, as a miss and fall through to the database.
  const cachedSchema = await redis.get(key);
  if (cachedSchema) {
    try {
      return {
        data: JSON.parse(cachedSchema) as CustomFieldsTableType[],
        error: null
      };
    } catch {
      // Corrupt cache entry — fall through to the source of truth.
    }
  }

  const query = client.from("customFieldTables").select("*");

  if (args?.companyId) {
    query.eq("companyId", args.companyId);
  }

  if (args?.module) {
    query.eq("module", args.module as any);
  }

  if (args?.table) {
    query.eq("table", args.table);
  }

  const result = await query;
  if (result.data) {
    await redis.set(key, JSON.stringify(result.data));
  }

  return result;
}

// tzdata only changes when the Postgres image is upgraded — a day-long TTL
// keeps the pg_timezone_names scan (~1ms but per-request) off the hot path
// while still picking up a DB upgrade within 24h.
const TIMEZONES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

let cachedTimezoneNames: {
  data: { name: string; utcOffset: string }[];
  fetchedAt: number;
} | null = null;

/**
 * In-memory memo of the get_timezone_names RPC (pg_timezone_names). The list
 * is global (not company-scoped), identical for every tenant, and never
 * invalidated by user action — so a per-process memo beats Redis: no network
 * round-trip, nothing to invalidate, and a cold start simply refetches
 * (~1ms scan). A failed fetch is returned as-is and not cached.
 */
export async function getCachedTimezoneNames(client: SupabaseClient<Database>) {
  if (
    cachedTimezoneNames &&
    Date.now() - cachedTimezoneNames.fetchedAt < TIMEZONES_CACHE_TTL_MS
  ) {
    return { data: cachedTimezoneNames.data, error: null };
  }

  const result = await getTimezoneNames(client);
  if (result.data?.length) {
    cachedTimezoneNames = { data: result.data, fetchedAt: Date.now() };
  }

  return result;
}

/**
 * Sends a sales order confirmation email with the PDF attached, to the
 * recipient and the sender (`userId`).
 */
export async function sendSalesOrderEmail(args: {
  salesOrderId: string;
  companyId: string;
  companyGroupId: string;
  userId: string;
  /** A customer contact, or someone who is not one (an online quote acceptor). */
  recipient: { customerContactId: string } | { email: string; name: string };
  cc?: string[];
  bcc?: string[];
  documentFilePath: string;
  fileName: string;
  serviceRole: SupabaseClient<Database>;
}): Promise<{ success: boolean; message?: string }> {
  const {
    salesOrderId,
    companyId,
    companyGroupId,
    userId,
    recipient: recipientArg,
    cc: ccSelections,
    bcc,
    documentFilePath,
    fileName,
    serviceRole
  } = args;

  const [
    company,
    customer,
    salesOrder,
    salesOrderLines,
    salesOrderLocations,
    seller,
    paymentTerms,
    { formats }
  ] = await Promise.all([
    getCompany(serviceRole, companyId),
    // customerContactId comes from the form and the service role bypasses
    // RLS — scope it so another company's contact is never read or emailed.
    "customerContactId" in recipientArg
      ? getCustomerContact(
          serviceRole,
          recipientArg.customerContactId,
          companyId
        )
      : null,
    getSalesOrder(serviceRole, salesOrderId),
    getSalesOrderLines(serviceRole, salesOrderId),
    getSalesOrderCustomerDetails(serviceRole, salesOrderId),
    getUser(serviceRole, userId),
    getPaymentTermsList(serviceRole, companyId),
    getPrintedDocument(serviceRole, {
      companyId,
      documentType: "salesOrder",
      documentId: salesOrderId
    })
  ]);

  let recipient: { email: string; firstName?: string; lastName?: string };
  if ("customerContactId" in recipientArg) {
    const contact = customer?.data?.contact;
    if (!contact) {
      return { success: false, message: "Failed to get customer contact" };
    }
    if (!isEmailableContact(contact)) {
      return {
        success: false,
        message: "The customer contact has no email address"
      };
    }
    recipient = {
      email: contact.email!,
      firstName: contact.firstName ?? undefined,
      lastName: contact.lastName ?? undefined
    };
  } else {
    const [firstName, ...rest] = recipientArg.name.trim().split(/\s+/);
    recipient = {
      email: recipientArg.email,
      firstName: firstName || undefined,
      lastName: rest.join(" ") || undefined
    };
  }
  if (!company.data) {
    return { success: false, message: "Failed to get company" };
  }
  if (!seller.data) {
    return { success: false, message: "Failed to get user" };
  }
  if (!salesOrder.data) {
    return { success: false, message: "Failed to get sales order" };
  }
  if (!salesOrderLocations.data) {
    return { success: false, message: "Failed to get sales order locations" };
  }
  if (!paymentTerms.data) {
    return { success: false, message: "Failed to get payment terms" };
  }

  // Amounts render at the ORDER currency's decimals, same as the PDF of the
  // same order — otherwise the two disagree about the width of a total.
  const currencyRow = salesOrder.data.currencyCode
    ? await getCurrencyByCode(
        serviceRole,
        companyGroupId,
        salesOrder.data.currencyCode
      )
    : null;

  const emailTemplate = SalesOrderEmail({
    currencyDecimals: currencyRow?.data?.decimalPlaces ?? null,
    company: company.data as any,
    formats,
    salesOrder: salesOrder.data,
    salesOrderLines: salesOrderLines.data ?? [],
    salesOrderLocations: salesOrderLocations.data,
    recipient,
    sender: {
      email: seller.data.email,
      firstName: seller.data.firstName,
      lastName: seller.data.lastName
    },
    paymentTerms: paymentTerms.data
  });

  const html = await render(emailTemplate);
  const text = await render(emailTemplate, { plainText: true });
  const signed = await storage(serviceRole)
    .company(companyId)
    .createSignedUrl(documentFilePath, EMAIL_ATTACHMENT_URL_SECONDS);

  await trigger("send-email", {
    document: true,
    to: [seller.data.email, recipient.email],
    cc: ccSelections?.length ? ccSelections : undefined,
    bcc: bcc?.length ? bcc : undefined,
    from: seller.data.email,
    subject: `Order ${salesOrder.data.salesOrderId} from ${company.data.name}`,
    html,
    text,
    attachments: signed.data
      ? [
          {
            path: signed.data.signedUrl,
            filename: fileName
          }
        ]
      : undefined,
    companyId
  });

  return { success: true };
}

/** The weeks the planning screens show, from this week of the location's today. */
export const PLANNING_WEEKS = 12 * 4;

/**
 * The weekly periods the planning screens show for a location: `PLANNING_WEEKS`
 * from the week of the location's today, created when missing, oldest first.
 * The tool `shared_getPlanningPeriods` reads them; the planning loaders call
 * the two steps themselves.
 */
export async function getPlanningWeeks(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  locationId: string,
  companyId: string
) {
  const today = datetime.today(
    await getLocationTimeZone(client, locationId, companyId)
  );
  const periods = await getOrCreatePeriods(
    db,
    companyId,
    today,
    PLANNING_WEEKS
  );
  // Without `periodType`, which is always "Week" here.
  return periods.map(({ id, startDate, endDate }) => ({
    id,
    startDate,
    endDate
  }));
}

/**
 * `weeksToProject` weekly periods from the planning week of `today`, created
 * when missing, oldest first. A week starts on the company's planning week
 * start day (`getPlanningWeekStartDay`); pass `weekStartDay` when the caller
 * read it already, so both steps use one reading.
 */
export async function getOrCreatePeriods(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  today: CalendarDate,
  weeksToProject: number,
  weekStartDay?: WeekStartDay
) {
  const start = startOfPlanningWeek(
    today,
    weekStartDay ?? (await getPlanningWeekStartDay(db, companyId))
  );

  // Generate weekly date ranges
  const ranges: { startDate: string; endDate: string }[] = [];
  let currentStart = start;
  for (let i = 0; i < weeksToProject; i++) {
    const periodEnd = currentStart.add({ days: 6 });
    ranges.push({
      startDate: currentStart.toString(),
      endDate: periodEnd.toString()
    });
    currentStart = periodEnd.add({ days: 1 });
  }

  const startDates = ranges.map((r) => r.startDate);
  const readWeeks = (handle: Kysely<KyselyDatabase>) =>
    handle
      .selectFrom("period")
      .selectAll()
      .where("startDate", "in", startDates)
      .where("periodType", "=", "Week")
      .orderBy("startDate")
      .execute();

  const existingPeriods = await readWeeks(db);
  if (existingPeriods.length === ranges.length) {
    return existingPeriods.map(toPlainPeriod);
  }

  // `period` is shared by every company and has no unique key on a week, so
  // the missing weeks are read again and inserted under one lock: a call that
  // waits for it reads the weeks the first one inserted.
  const periods = await withTransaction(db, async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${PERIOD_LOCK_KEY}::bigint)`.execute(
      trx
    );
    const existing = await readWeeks(trx);
    const existingStartDates = new Set(
      existing.map((p) => dateToString(p.startDate))
    );
    const missing = ranges.filter((r) => !existingStartDates.has(r.startDate));
    if (missing.length === 0) return existing;
    const created = await trx
      .insertInto("period")
      .values(
        missing.map((p) => ({
          startDate: p.startDate,
          endDate: p.endDate,
          periodType: "Week" as const
        }))
      )
      .returningAll()
      .execute();
    return [...existing, ...created];
  });

  // In week order: callers pair the i-th period with the i-th week column.
  return periods
    .map(toPlainPeriod)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** Convert a pg DATE value (Date object or string) to an ISO date string. */
function dateToString(value: Date | string): string {
  if (value instanceof Date) {
    // Use local date parts to avoid timezone shift from toISOString()
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(value);
}

/** Return a plain JSON-safe object with only the fields consumers need. */
function toPlainPeriod(p: {
  id: string;
  startDate: Date | string;
  endDate: Date | string;
  periodType: string;
}) {
  return {
    id: String(p.id),
    startDate: dateToString(p.startDate),
    endDate: dateToString(p.endDate),
    periodType: p.periodType
  };
}

/**
 * Every table with a string `id` and a `companyId` column. A nullable
 * `companyId` (e.g. `item`) is fine: global rows never match `.eq("companyId")`.
 */
type CompanyScopedTable = {
  [K in keyof PublicTables]: PublicTables[K]["Row"] extends {
    id: string;
    companyId: string | null;
  }
    ? K
    : never;
}[keyof PublicTables];

/**
 * Throws a 404 `Response` naming the record unless a row of `table` in `companyId` matches every
 * column in `match` — e.g. `{ id: lineId, quoteId }` proves the line exists,
 * belongs to the company AND hangs off that quote. One query.
 *
 * Record ids in a URL or form body prove nothing about tenancy:
 * `authorize` authorizes the CALLER for `companyId`, not the ids it
 * sends. Most tables have single-column foreign keys, so a service-role or
 * Kysely write happily accepts another company's row as a parent. Call this
 * before any RLS-bypassing read or write keyed on a caller-supplied id.
 */
export async function requireCompanyRecord(
  client: SupabaseClient<Database>,
  table: CompanyScopedTable,
  companyId: string,
  match: { id: string } & Record<string, string>
): Promise<void> {
  // Every table in the union has `id` + `companyId`; the cast only narrows the
  // union so supabase-js can type the builder.
  const { data, error } = await client
    .from(table as "quoteLine")
    .select("id")
    .match(match)
    .eq("companyId", companyId)
    .maybeSingle();

  if (error) {
    logger.error("Failed to verify {table} for company", {
      table,
      companyId,
      match,
      error
    });
    // The check itself failed: nothing is known about the record.
    throw new Response(`Failed to verify the ${recordName(table)}`, {
      status: 500
    });
  }
  if (!data) {
    logger.error("{table} not found for company", { table, companyId, match });
    // One message for a missing row and another company's row: the caller
    // must not learn which.
    throw new Response(
      `The ${recordName(table)} could not be found. It may have been deleted, or it belongs to another company.`,
      { status: 404 }
    );
  }
}

/**
 * The location of a sales order made from a quote. An order always has one; a
 * quote can lack one (Paperless Parts imports never set it), so it falls back
 * to the quote's shipment location, then the company's first location.
 */
export async function quoteOrderLocationId(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  quote: { locationId: string | null; shipmentLocationId: string | null }
): Promise<string | null> {
  if (quote.locationId) return quote.locationId;
  if (quote.shipmentLocationId) return quote.shipmentLocationId;
  const first = await db
    .selectFrom("location")
    .select("id")
    .where("companyId", "=", companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .executeTakeFirst();
  return first?.id ?? null;
}

/** Why a document cannot be emailed when the company has no email delivery. */
export const NO_EMAIL_DELIVERY =
  "Email isn't set up for this company, so this can't be emailed. Send it without email, or set up Email in Settings → Integrations.";

/**
 * Refuses to email a document when the company has no way to send it: no
 * active Email integration, and no server mail on this server. The app offers
 * Email on the same rule (`withEmailDelivery`); this holds it for the API and
 * MCP too, before anything is finalized or posted. Without it the email job
 * would send nothing while the document reads as sent.
 */
export async function refuseWithoutEmailDelivery(
  ctx: ServiceContext
): Promise<ServiceError | null> {
  const integration = await ctx.asSystem.supabase
    .from("companyIntegration")
    .select("active, metadata")
    .eq("id", Email.id)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  if (integration.error) {
    return new InternalError({
      message: "Failed to read the company's Email settings",
      cause: integration.error
    });
  }
  return resolveEmailDelivery(integration.data, SERVER_MAIL_CONFIGURED)
    ? null
    : new RuleError({ message: NO_EMAIL_DELIVERY });
}

/**
 * Refuses a send through Stripe for a sandbox company: Stripe emails the
 * customer itself, so the sandbox cannot filter who gets it. Checked before
 * anything is posted; `sendPostedSalesInvoiceViaStripe` refuses it again.
 */
export async function refuseStripeSendInSandbox(
  ctx: ServiceContext
): Promise<ServiceError | null> {
  const sandbox = await getCompanySandbox(
    ctx.asSystem.supabase,
    ctx.company.id
  );
  if (sandbox.error) {
    return new InternalError({
      message: "Failed to read the company",
      cause: sandbox.error
    });
  }
  return sandbox.data.enabled
    ? new RuleError({ message: STRIPE_SEND_SANDBOX_BLOCKED })
    : null;
}

/**
 * `requireCompanyRecord` for a service function: a refusal instead of a thrown
 * `Response`. Checked with the service role, so it holds for an RLS-bypassing
 * write that follows.
 */
export async function refuseUnlessOwned(
  ctx: ServiceContext,
  table: CompanyScopedTable,
  match: { id: string } & Record<string, string>
): Promise<ServiceError | null> {
  try {
    await requireCompanyRecord(
      ctx.asSystem.supabase,
      table,
      ctx.company.id,
      match
    );
    return null;
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    return refusal(thrown.status === 404 ? "notFound" : "internal", {
      message: await thrown.text()
    });
  }
}

/**
 * For a write whose gate admits a key without what the write needs: one gated
 * on `"employee"` (a person logs their own time, but that gate admits an API
 * key holding any permission, even a read-only one), and one gated narrower
 * than what its writes need (the Accounts Create invites, a custom field
 * write the table's own page decides). A key also needs `required`: every
 * entry of a page gate, or one gate of an `anyOf`. The refusal is
 * `ctx.lacks(required)`, so it names the pages the key lacks.
 */
export function refuseKeyWithout(
  ctx: ServiceContext,
  required: PageGate | AnyOfGate | readonly PageGate[]
): ServiceError | null {
  if (ctx.actor.type !== "apiKey") return null;
  return ctx.lacks(required);
}

/**
 * Whether `userId` is an ACTIVE employee of `companyId` — the check every
 * user-id field that names a person in the company needs before it is saved
 * (a planning action's assignee, a responsible employee). Those columns
 * reference the global `user` table, so the database accepts anyone's id,
 * including a person from another company or one since deactivated. One query;
 * a failed read is logged and answered false (fail closed).
 */
export async function isActiveCompanyEmployee(
  client: SupabaseClient<Database>,
  companyId: string,
  userId: string
): Promise<boolean> {
  const { data, error } = await client
    .from("employee")
    .select("id")
    .eq("id", userId)
    .eq("companyId", companyId)
    .eq("active", true)
    .maybeSingle();

  if (error) {
    logger.error("Failed to verify employee for company", {
      companyId,
      userId,
      error
    });
    return false;
  }
  return data !== null;
}

/** `quoteLine` → `quote line`, for a message a person reads. */
function recordName(table: string): string {
  return table.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

// What `get_app_shell` returns: the rows the shell used to read with nine
// requests. Each key holds what `select("*")` on that table returned.
type AppShellRows = {
  companies: Views["companies"]["Row"][];
  companyIntegrations: PublicTables["companyIntegration"]["Row"][];
  companySettings: PublicTables["companySettings"]["Row"] | null;
  savedViews: PublicTables["tableView"]["Row"][];
  user: PublicTables["user"]["Row"] | null;
  groups: string[];
  defaults: Views["userDefaults"]["Row"] | null;
  modulePreferences: Pick<
    PublicTables["userModulePreference"]["Row"],
    "module" | "position" | "hidden" | "hiddenSubmodules" | "submoduleOrder"
  >[];
  implementationHub: PublicTables["implementationHub"]["Row"] | null;
};

/**
 * Everything the app shell reads about the user and the company, in one round
 * trip. `client` is the user's own client: the function runs as them, so each
 * table's RLS applies as it did when these were separate requests.
 */
export async function getAppShell(
  client: SupabaseClient<Database>,
  // Absent for someone who has signed in and has no company yet.
  companyId: string | null | undefined,
  userId: string
) {
  const result = await client.rpc("get_app_shell", {
    // Sent as null, never left out. An undefined key is dropped from the
    // request, the API then looks for a `get_app_shell(user_id)` that does
    // not exist, and a first sign-in was logged straight back out instead
    // of being sent to onboarding. With null the function runs and returns
    // the user with no company rows.
    company_id: (companyId ?? null) as string,
    user_id: userId
  });
  if (result.error || !result.data) {
    return { data: null, error: result.error ?? new Error("Empty app shell") };
  }
  const rows = result.data as unknown as AppShellRows;
  return {
    data: { ...rows, companies: rows.companies.map(withLogoUrls) },
    error: null
  };
}

const signalsLogger = getLogger("erp", "shared", "implementation-signals");

// A day, not forever: wiping a company's data (a demo template revert, a
// restore) can make a signal false again, and this bounds how long the hub
// would keep showing that step as done.
const IMPLEMENTATION_SIGNALS_TTL_SECONDS = 60 * 60 * 24;

export const implementationSignalsKey = (companyId: string) =>
  `implementation:signals:${companyId}`;

/**
 * The hub's product signals, probing only the ones not already seen true.
 *
 * The app shell loads these on every page for an enrolled company — five
 * existence queries each time. A signal that is true stays true, so it is
 * remembered per company and its probe is skipped; a company that has done
 * all five steps costs one Redis read instead.
 */
export async function getImplementationSignals(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<Signals> {
  let known: Partial<Signals> = {};
  try {
    const cached = await redis.get(implementationSignalsKey(companyId));
    if (cached) known = JSON.parse(cached) as Partial<Signals>;
  } catch (error) {
    // Redis is an optimisation here; without it, probe everything.
    signalsLogger.warning("Could not read cached implementation signals", {
      companyId,
      error
    });
  }

  const signals = await detectImplementationSignals(client, companyId, known);

  const seen = Object.fromEntries(
    Object.entries(signals).filter(([, value]) => value)
  ) as Partial<Signals>;
  if (Object.keys(seen).length > Object.keys(known).length) {
    try {
      await redis.set(
        implementationSignalsKey(companyId),
        JSON.stringify(seen),
        "EX",
        IMPLEMENTATION_SIGNALS_TTL_SECONDS
      );
    } catch (error) {
      signalsLogger.warning("Could not cache implementation signals", {
        companyId,
        error
      });
    }
  }
  return signals;
}

/**
 * A record's Linear and Jira links (the link's `metadata`, or null), for the
 * issue dialogs. One query for both trackers.
 */
export async function getRecordIssueLinks(
  client: SupabaseClient<Database>,
  entityType: SyncedEntityType,
  entityId: string,
  companyId: string
): Promise<{ linearIssue: unknown; jiraIssue: unknown }> {
  const links = await client
    .from("externalIntegrationMapping")
    .select("integration, metadata")
    .eq("companyId", companyId)
    .eq("entityType", entityType)
    .eq("entityId", entityId)
    .in("integration", ["linear", "jira"]);
  const linkOf = (integration: string) =>
    links.data?.find((link) => link.integration === integration)?.metadata ??
    null;
  return { linearIssue: linkOf("linear"), jiraIssue: linkOf("jira") };
}

/**
 * The title and description a new Linear or Jira issue starts from: the
 * record's description as Markdown, and an element's name. The form shows
 * them so the user creates the issue from the record, not from a blank page.
 */
export async function getNewIssueDefaults(
  client: SupabaseClient<Database>,
  entityType: SyncedEntityType,
  id: string,
  companyId: string
): Promise<{ title: string; description: string }> {
  const [task, element] = await Promise.all([
    getActionTaskWithParent(client, entityType, id, companyId),
    entityType === "projectElement"
      ? client
          .from("projectElement")
          .select("name")
          .eq("id", id)
          .eq("companyId", companyId)
          .maybeSingle()
      : Promise.resolve({ data: null })
  ]);

  return {
    title: element.data?.name ?? "",
    description: TiptapText(task.notes).toMarkdown()
  };
}

/**
 * Why a project element cannot link to an issue, or null. A Closed project
 * refuses every change, so it refuses a link too.
 */
export async function projectElementLinkRefusal(
  client: SupabaseClient<Database>,
  elementId: string,
  companyId: string
): Promise<string | null> {
  const element = await client
    .from("projectElement")
    .select("projectId")
    .eq("id", elementId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (!element.data) return "Could not find the element";

  const project = await client
    .from("project")
    .select("status")
    .eq("id", element.data.projectId)
    .eq("companyId", companyId)
    .maybeSingle();
  return project.data?.status === "Closed" ? "The project is closed" : null;
}

export type ActionTaskWithParent = {
  id: string | null;
  notes: unknown;
  parentId: string | null;
  parentReadableId: string | null;
};

/**
 * Entity-aware action-task read: resolves the task plus its parent (NCR or change notice) — reads an action
 * task and its parent's readable id from whichever table the entity type names.
 */
export async function getActionTaskWithParent(
  client: SupabaseClient<Database>,
  entityType: SyncedEntityType,
  taskId: string,
  companyId: string
): Promise<ActionTaskWithParent> {
  // The registry names the parent and its readable id (the Linear attachment /
  // Jira remote-link title) and the rich-text column, read here as `notes`.
  const { table, parentColumn, parentTable, readableColumn, textColumn } =
    syncedEntities[entityType];

  const result = await client
    .from(table)
    .select(
      `id, notes:${textColumn}, ${parentColumn}, ${parentTable}(${readableColumn})`
    )
    .eq("id", taskId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (result.error) {
    throw new Error(`Failed to read the ${table}: ${result.error.message}`);
  }

  // The select string is built from the entity map, which erases Supabase's row typing
  const row = result.data as Record<string, any> | null;

  return {
    id: row?.id ?? null,
    notes: row?.notes ?? null,
    parentId: row?.[parentColumn] ?? null,
    parentReadableId: row?.[parentTable]?.[readableColumn] ?? null
  };
}

const ONBOARDING_DRAFT_KEY = "onboarding-draft";

const onboardingDraftStorage = createCookieSessionStorage({
  cookie: {
    name: ONBOARDING_DRAFT_KEY,
    path: "/",
    secrets: [SESSION_SECRET!],
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    maxAge: 60 * 60 * 24 // 24 hours
  }
});

export type OnboardingDraft = {
  industry?: {
    industryId: string;
    customIndustryDescription?: string;
  };
  company?: {
    name?: string;
    addressLine1?: string;
    addressLine2?: string;
    city?: string;
    stateProvince?: string;
    postalCode?: string;
    countryCode?: string;
    baseCurrencyCode?: string;
    timezone?: string;
    website?: string;
  };
};

export async function getOnboardingDraft(
  request: Request
): Promise<OnboardingDraft | null> {
  const session = await onboardingDraftStorage.getSession(
    request.headers.get("Cookie")
  );
  const draft = session.get(ONBOARDING_DRAFT_KEY) as
    | OnboardingDraft
    | undefined;
  return draft ?? null;
}

export async function setOnboardingDraft(
  request: Request,
  draft: Partial<OnboardingDraft>
): Promise<string> {
  const session = await onboardingDraftStorage.getSession(
    request.headers.get("Cookie")
  );
  const existingDraft =
    (session.get(ONBOARDING_DRAFT_KEY) as OnboardingDraft | undefined) ?? {};
  const updatedDraft = { ...existingDraft, ...draft };
  session.set(ONBOARDING_DRAFT_KEY, updatedDraft);
  return onboardingDraftStorage.commitSession(session);
}

export async function clearOnboardingDraft(request: Request): Promise<string> {
  const session = await onboardingDraftStorage.getSession(
    request.headers.get("Cookie")
  );
  session.set(ONBOARDING_DRAFT_KEY, undefined);
  return onboardingDraftStorage.commitSession(session);
}

/**
 * For a list that is the same for every company and changes only with a deploy
 * or the database's own reference data. `private`: the route still needs a
 * session, so no shared cache may hold it.
 */
export const DAY_CACHE_HEADERS = { "Cache-Control": "private, max-age=86400" };

/**
 * A global `{ data, error }` list the browser keeps for a day, across page
 * loads. An empty or failed read is not kept: it would stick for the day.
 */
export function keptForADay<T extends { data: unknown[] | null }>(result: T) {
  return data(
    result,
    result.data?.length ? { headers: DAY_CACHE_HEADERS } : undefined
  );
}

/** The notification an assignment on `table` sends its assignee, if any. */
export function assignmentEvent(table: string): NotificationEvent | null {
  switch (table) {
    case "purchasingRfq":
      return NotificationEvent.PurchasingRfqAssignment;
    case "salesRfq":
      return NotificationEvent.SalesRfqAssignment;
    case "quote":
      return NotificationEvent.QuoteAssignment;
    case "salesOrder":
      return NotificationEvent.SalesOrderAssignment;
    case "job":
      return NotificationEvent.JobAssignment;
    case "jobCompleted":
      return NotificationEvent.JobCompleted;
    case "jobOperation":
      return NotificationEvent.JobOperationAssignment;
    case "maintenanceDispatch":
      return NotificationEvent.MaintenanceDispatchAssignment;
    case "nonConformanceActionTask":
    case "nonConformanceApprovalTask":
    case "nonConformance":
      return NotificationEvent.NonConformanceAssignment;
    case "procedure":
      return NotificationEvent.ProcedureAssignment;
    case "purchaseOrder":
      return NotificationEvent.PurchaseOrderAssignment;
    case "purchaseInvoice":
      return NotificationEvent.PurchaseInvoiceAssignment;
    case "riskRegister":
      return NotificationEvent.RiskAssignment;
    case "supplierQuote":
      return NotificationEvent.SupplierQuoteAssignment;
    case "stockTransfer":
      return NotificationEvent.StockTransferAssignment;
    case "pickingList":
      return NotificationEvent.PickingListAssignment;
    case "training":
      return NotificationEvent.ResourceTrainingAssignment;
    case "trainingAssignment":
      return NotificationEvent.TrainingAssignment;
    default:
      return null;
  }
}

export const normalizeLookupName = (value: string) =>
  value.toLowerCase().trim();

/** Email the company's active admins that their hub is ready. Never throws. */
export async function notifyImplementationHubAdmins(ctx: ServiceContext) {
  const serviceRole = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  try {
    const adminTypes = await serviceRole
      .from("employeeType")
      .select("id")
      .eq("companyId", companyId)
      .eq("systemType", "Admin");
    if (adminTypes.error) throw adminTypes.error;

    const adminTypeIds = (adminTypes.data ?? []).map((type) => type.id);
    if (adminTypeIds.length === 0) {
      logger.info(
        "No Admin employee type found for company; skipping enrollment notification"
      );
      return;
    }

    const admins = await serviceRole
      .from("employees")
      .select("id, email, name")
      .eq("companyId", companyId)
      .eq("active", true)
      .in("employeeTypeId", adminTypeIds);
    if (admins.error) throw admins.error;

    const hubUrl = `${ERP_URL}${path.to.getStarted}`;
    for (const admin of admins.data ?? []) {
      if (!admin.email) continue;
      try {
        const email = ImplementationHubEmail({
          recipientName: admin.name ?? undefined,
          hubUrl
        });
        await trigger("send-email", {
          to: [admin.email],
          subject: "Your Implementation Hub is ready",
          html: await render(email),
          text: await render(email, { plainText: true }),
          companyId
        });
      } catch (error) {
        logger.error("Failed to send Implementation Hub email to admin", {
          adminId: admin.id ?? "unknown",
          error
        });
      }
    }
  } catch (error) {
    logger.error("Failed to notify admins of Implementation Hub enrollment", {
      companyId,
      error
    });
  }
}

/**
 * The record an issue integration acts on (an action task or a project
 * element), or a refusal: a change notice's task once the notice's workflow
 * can no longer change, an element of a Closed project.
 */
export async function editableActionTask(
  ctx: ServiceContext,
  entityType: SyncedEntityType,
  actionId: string
): Promise<ActionTaskWithParent | ServiceError> {
  const client = ctx.asCaller.supabase;
  const task = await getActionTaskWithParent(
    client,
    entityType,
    actionId,
    ctx.company.id
  );

  if (entityType === "projectElement") {
    const refusal = await projectElementLinkRefusal(
      client,
      actionId,
      ctx.company.id
    );
    return refusal ? new RuleError({ message: refusal }) : task;
  }
  if (entityType !== "changeOrderActionTask") return task;

  const notFound = new NotFoundError({
    message: "Could not find change notice"
  });
  if (!task.parentId) return notFound;
  const notice = await client
    .from("changeOrder")
    .select("status")
    .eq("id", task.parentId)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  if (notice.error || !notice.data) return notFound;
  if (!canEditChangeNoticeWorkflow(notice.data.status)) {
    return new RuleError({
      message: changeNoticeLockedMessage(notice.data.status)
    });
  }
  return task;
}

/** Queue the record's push to its issue, under the per-company sync key. */
export async function pushToIssue(
  companyId: string,
  entityType: SyncedEntityType,
  actionId: string,
  initial: boolean
) {
  await trigger("issue-sync-push", {
    companyId,
    ...(initial ? { initial: true } : {}),
    records: [
      { table: entityType, recordId: actionId, operation: "UPDATE", old: null }
    ]
  });
}

/** Where the record opens in Carbon, for the link back from the issue. */
export function actionTaskUrl(
  entityType: SyncedEntityType,
  parentId: string,
  actionId: string
): string {
  return `${getAppUrl()}${syncedEntities[entityType].detailPath(parentId, actionId)}`;
}
// Timezones change only when someone edits Settings → Company or a location, so
// a long TTL is fine — writes invalidate the key explicitly (below). The
// @carbon/kv resilience wrapper fails soft: a Redis miss/outage/corrupt value
// just falls through to the database read.
const TTL_SECONDS = 60 * 60 * 24 * 7;

// 7 days
const companyKey = (companyId: string) => `timezone:company:${companyId}`;

const locationKey = (companyId: string, locationId: string) =>
  `timezone:location:${companyId}:${locationId}`;

// Cached marker for "this location defines no timezone of its own". The
// location cache must never store an INHERITED company timezone: that copy
// would survive invalidateCompanyTimeZone for up to 7 days. Instead the
// inherit case is cached as this sentinel and the fallback flows through the
// (invalidatable) company cache on every read.
const INHERIT = "__inherit__";

/** Redis-cached {@link resolveCompanyTimeZone}. */
export async function getCompanyTimeZone(
  db: AnyPostgresClient,
  companyId: string
): Promise<string> {
  const key = companyKey(companyId);
  const cached = await redis.get(key);
  if (cached) return cached;

  const tz = await resolveCompanyTimeZone(db, companyId);
  await redis.set(key, tz, "EX", TTL_SECONDS);
  return tz;
}

/**
 * Redis-cached location timezone with company fallback. Only the location's
 * OWN timezone is cached under the location key (company-scoped); a location
 * that inherits resolves through {@link getCompanyTimeZone} on every call, so
 * a company-timezone change takes effect immediately after its invalidation.
 */
export async function getLocationTimeZone(
  db: AnyPostgresClient,
  locationId: string,
  companyId: string
): Promise<string> {
  const key = locationKey(companyId, locationId);
  const cached = await redis.get(key);
  if (cached !== null) {
    return cached === INHERIT ? getCompanyTimeZone(db, companyId) : cached;
  }

  const own = await getLocationOwnTimeZone(db, locationId, companyId);
  await redis.set(key, own ?? INHERIT, "EX", TTL_SECONDS);
  return own ?? getCompanyTimeZone(db, companyId);
}

/** Drop the cached company timezone — call after writing `company.timezone`. */
export async function invalidateCompanyTimeZone(
  companyId: string
): Promise<void> {
  await redis.del(companyKey(companyId));
}

/** Drop the cached location timezone — call after writing `location.timezone`. */
export async function invalidateLocationTimeZone(
  locationId: string,
  companyId: string
): Promise<void> {
  await redis.del(locationKey(companyId, locationId));
}

export type { PostingHandles };

type PostingRule<I> =
  | PermissionRule<I>
  | ((input: I, caller: PostingCaller) => Permission);
type PostingBody<I, R> = (ctx: ServiceContext, input: I) => Promise<R>;
type PostingResult<R> =
  | { data: Exclude<R, ServiceError>; error: null }
  | { data: null; error: ServiceError };
type PostingSchema = { parse(value: unknown): unknown };
type PostingOptions<I> = {
  as?: PostingRule<I>;
  schema?: PostingSchema;
  defaultStatus?: number;
  callerGrants?: true;
};
/** Handles that carry the caller's client must name the permission to check. */
type PostingOptionsFor<H, I> = H extends { client: SupabaseClient<Database> }
  ? [
      options: {
        as: PostingRule<I>;
        schema?: PostingSchema;
        defaultStatus?: number;
        callerGrants?: true;
      }
    ]
  : [options?: PostingOptions<I>];

/**
 * What a posting asks of the runner beyond the defaults, by name, so that no
 * caller can leave it out.
 */
const POSTING_DEFAULTS: Partial<
  Record<string, { defaultStatus?: number; groupless?: true }>
> = {
  // Its engine refuses with plain `Error`s written for the operator (an
  // unavailable or expired lot, a part already scrapped): a refusal, not a
  // failure, as its server function's `defaultStatus: 400` read them.
  issue: { defaultStatus: 400 },
  // Runs on the company `insertCompany` just made, which has no group yet:
  // the posting creates it.
  "seed-company": { groupless: true }
};

/**
 * Run a posting body and read it as `{ data, error }`, with the refusal it
 * threw or stands for (`engineRefusal`).
 *
 * - From an operation, pass its `ctx` and no `as`: its own gate already
 *   checked the caller.
 * - From handles that carry the caller's `client`, `as` is required (the
 *   body's permission rule, or what the input requires): the caller must hold
 *   it first — a user's claims, an API key's
 *   permissions, nothing for the service role. With the body's input `schema`, the
 *   input is parsed first and the rule reads it as the body will. The body
 *   then runs as the system
 *   on the user's behalf, over that same `db` (a transaction stays one).
 *   With `callerGrants`, the body's own `ctx.can` checks (a past posting
 *   date's Edit on Journal Entries) answer for that caller as well: a
 *   permission only the body can decide it needs is still the caller's.
 * - From handles without a client, the body runs as the system.
 */
export function invokePosting<I, R>(
  from: ServiceContext,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  options?: { defaultStatus?: number }
): Promise<PostingResult<R>>;
export function invokePosting<I, R, H extends PostingHandles>(
  from: H,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  ...options: PostingOptionsFor<H, I>
): Promise<PostingResult<R>>;
export function invokePosting<I, R>(
  from: ServiceContext | PostingHandles,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  options: PostingOptions<I> = {}
): Promise<PostingResult<R>> {
  return runPosting(from, name, input, run, options);
}

/** {@link invokePosting}, throwing its refusal, as `invokeOrThrow` did. */
export function invokePostingOrThrow<I, R>(
  from: ServiceContext,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  options?: { defaultStatus?: number }
): Promise<R>;
export function invokePostingOrThrow<I, R, H extends PostingHandles>(
  from: H,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  ...options: PostingOptionsFor<H, I>
): Promise<R>;
export async function invokePostingOrThrow<I, R>(
  from: ServiceContext | PostingHandles,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  options: PostingOptions<I> = {}
): Promise<R> {
  const result = await runPosting(from, name, input, run, options);
  if (result.error) throw result.error;
  return result.data;
}

/** {@link invokePosting} for `create`, with the result its document type returns. */
export function invokeCreate<I extends CreateInput>(
  from: ServiceContext | PostingHandles,
  input: I
): Promise<PostingResult<CreateResultFor<I["type"]>>> {
  return runPosting(from, "create", input, createDocument, {}) as Promise<
    PostingResult<CreateResultFor<I["type"]>>
  >;
}

async function runPosting<I, R>(
  from: ServiceContext | PostingHandles,
  name: string,
  input: I,
  run: PostingBody<I, R>,
  { as, schema, defaultStatus, callerGrants }: PostingOptions<I>
): Promise<PostingResult<R>> {
  const posting = POSTING_DEFAULTS[name];
  const status = defaultStatus ?? posting?.defaultStatus;
  if ("actor" in from) {
    return attempt(from, name, () => run(from, input), status);
  }
  const handles = from;
  if (handles.client && !as) {
    throw new Error(
      `invokePosting("${name}"): handles with a caller's client need \`as\`, the permission to check the caller against`
    );
  }
  const actor: Actor = { type: "system", onBehalfOf: handles.userId };
  return attempt(
    { actor },
    name,
    async (span) => {
      let callerCan: ((required: AccessRequirement) => boolean) | null = null;
      if (handles.client && as) {
        const parsed = (schema ? schema.parse(input) : input) as I;
        const caller = postingCredential(handles.client, handles.userId);
        span.setAttribute("carbon.function.actor", caller.type);
        const admitsCaller = await admitPostingCaller(
          handles,
          caller,
          typeof as === "function"
            ? as(parsed, {
                userId: handles.userId,
                apiKey: caller.type === "apiKey"
              })
            : resolvePermissions(as, parsed)
        );
        if (callerGrants) callerCan = admitsCaller;
      }
      const system = createServiceContext({
        actor,
        company: await postingCompany(handles, posting?.groupless === true),
        origin: NO_ORIGIN,
        caller: handles.client ?? getCarbonServiceRole(),
        system: getCarbonServiceRole,
        pg: () => handles.db,
        kv: () => redis
      });
      return run(
        callerCan ? withCallerGrants(system, callerCan) : system,
        input
      );
    },
    status
  );
}

/**
 * `ctx`, whose `can` admits only what the caller also holds. The body's top
 * level reads it; a context it derives (`inside`, `transaction`) is the
 * system's again.
 */
function withCallerGrants(
  ctx: ServiceContext,
  callerCan: (required: AccessRequirement) => boolean
): ServiceContext {
  return Object.create(ctx, {
    can: {
      value: (required: AccessRequirement) =>
        ctx.can(required) && callerCan(required)
    }
  });
}

async function postingCompany(
  { db, companyId, companyGroupId }: PostingHandles,
  groupless: boolean
): Promise<ServiceContext["company"]> {
  if (companyGroupId) return { id: companyId, groupId: companyGroupId };
  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirst();
  // An unknown company is the caller's mistake; a company with no group is ours.
  if (!company)
    throw new NotFoundError({ message: `Company ${companyId} not found` });
  if (company.companyGroupId) {
    return { id: companyId, groupId: company.companyGroupId };
  }
  const noGroup = new InternalError({
    message: `Company ${companyId} has no company group`
  });
  if (!groupless) throw noGroup;
  // A body that reads the group anyway is refused when it does.
  return {
    id: companyId,
    get groupId(): string {
      throw noGroup;
    }
  };
}

// Rows per INSERT. Every multi-row insert is bound by Postgres' 65535 bind
// parameters: the widest table written (itemLedger, 14 columns) is ~7k
// parameters at this size.
const INSERT_CHUNK_SIZE = 500;

export function chunked<T>(
  rows: readonly T[],
  size = INSERT_CHUNK_SIZE
): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += size) {
    chunks.push(rows.slice(i, i + size));
  }
  return chunks;
}

/**
 * Runs `insert` once per chunk of `rows`, one after another (they share a
 * transaction), and returns every chunk's RETURNING rows in input order.
 */
export async function inChunks<T, R>(
  rows: readonly T[],
  insert: (chunk: T[]) => Promise<R[]>
): Promise<R[]> {
  const results: R[] = [];
  for (const chunk of chunked(rows)) {
    results.push(...(await insert(chunk)));
  }
  return results;
}
// Pure per-row decision for supplier/customer CSV import. No DB, no I/O — so it
// is unit-testable. The driver loop owns the running `seenIds`
// / `seenNames` sets and applies the returned action.
//
// Root-cause fix: a blank CSV id must NEVER participate in in-file dedup. The
// previous loop added "" to a Set and then treated every later blank-id row as a
// duplicate, silently dropping them (1 of 58 imported). Here, dedup keys are the
// non-empty id and the (always-present) name.

export type RowDecision =
  | { action: "insert" }
  | { action: "update"; entityId: string }
  | { action: "skip"; reason: string; category: "error" | "skipped" };

export function classifyImportRow(params: {
  id: string;
  name: string;
  externalIdMap: Map<string, string>;
  nameMap: Map<string, string>;
  seenIds: Set<string>;
  seenNames: Set<string>;
}): RowDecision {
  const { id, name, externalIdMap, nameMap, seenIds, seenNames } = params;

  // `name` can be undefined at runtime when the CSV's Name column is unmapped.
  if (!name || name.trim() === "") {
    return {
      action: "skip",
      reason: "Missing required Name",
      category: "error"
    };
  }
  if (id && seenIds.has(id)) {
    return {
      action: "skip",
      reason: `Duplicate ID "${id}" in file`,
      category: "skipped"
    };
  }
  if (seenNames.has(name)) {
    return {
      action: "skip",
      reason: `Duplicate name "${name}" in file`,
      category: "skipped"
    };
  }

  // The CSV name is matched as-is. Whitespace/case normalization is intentionally
  // out of scope for this data-loss fix and is handled by the later identity redesign.
  const matchedById = id ? externalIdMap.get(id) : undefined;
  const matchedByName =
    matchedById === undefined ? nameMap.get(name) : undefined;
  const existingEntityId = matchedById ?? matchedByName;

  if (existingEntityId !== undefined) {
    return { action: "update", entityId: existingEntityId };
  }
  return { action: "insert" };
}
export type StockImportTable =
  | "inventoryQuantity"
  | "batchQuantity"
  | "serialQuantity";

/** The item tracking type each import accepts. */
export const STOCK_IMPORT_TRACKING_TYPE: Record<StockImportTable, string> = {
  inventoryQuantity: "Inventory",
  batchQuantity: "Batch",
  serialQuantity: "Serial"
};

// The import a user should reach for, per tracking type, for the mismatch
// error message.
const IMPORT_LABEL_BY_TRACKING_TYPE: Record<string, string> = {
  Inventory: "Inventory Quantities",
  Batch: "Batch Quantities",
  Serial: "Serial Quantities"
};

export type StockItemInfo = {
  // More than one item shares this part number + revision AND this import's
  // tracking type, so the row cannot name one item. Reported per row rather
  // than resolved arbitrarily: posting opening stock to the wrong item is
  // silent and expensive to unwind.
  ambiguous?: boolean;
  id: string;
  itemTrackingType: string | null;
  hasItemCost: boolean;
};

export type StockRowResolved = {
  itemId: string;
  locationId: string;
  storageUnitId: string | null;
  quantity: number;
  // Batch / serial number; null for Inventory rows.
  readableId: string | null;
  expirationDate: string | null;
  comment: string | null;
  // In-file / existing dedup key for Batch / Serial rows; null for Inventory.
  trackedKey: string | null;
};

export type StockRowDecision =
  | { action: "post"; row: StockRowResolved }
  | { action: "skip"; reason: string; category: "error" | "skipped" };

const text = (s: string | undefined): string => (s ?? "").trim();

/**
 * Same shape as method-import.ts: readableId + revision, blank revision → "0".
 */
export const itemKey = (readableId: string, revision: string) =>
  `${readableId} ${revision || "0"}`;

/**
 * readableId + revision → item (method-import key). item_unique also includes
 * `type`, so two items (e.g. a Part and a Tool) can share the key. Ties break
 * deterministically: the candidate whose tracking type matches this import
 * wins; otherwise the first candidate in input order (the driver orders the
 * query by type, id).
 */
export function buildStockItemMap(
  table: StockImportTable,
  candidates: Array<{
    id: string;
    readableId: string;
    revision: string | null;
    itemTrackingType: string | null;
    hasItemCost: boolean;
  }>
): Map<string, StockItemInfo> {
  const expected = STOCK_IMPORT_TRACKING_TYPE[table];
  const map = new Map<string, StockItemInfo>();
  for (const c of candidates) {
    const key = itemKey(c.readableId, c.revision ?? "0");
    const current = map.get(key);
    if (!current) {
      map.set(key, {
        id: c.id,
        itemTrackingType: c.itemTrackingType,
        hasItemCost: c.hasItemCost
      });
      continue;
    }
    const currentMatches = current.itemTrackingType === expected;
    const candidateMatches = c.itemTrackingType === expected;
    if (candidateMatches && currentMatches) {
      // Two items of this import's tracking type share the identity: neither
      // can be chosen, so mark the key and let classifyStockRow reject rows.
      map.set(key, { ...current, ambiguous: true });
      continue;
    }
    if (candidateMatches && !currentMatches) {
      map.set(key, {
        id: c.id,
        itemTrackingType: c.itemTrackingType,
        hasItemCost: c.hasItemCost
      });
    }
  }
  return map;
}

/**
 * Storage unit names are unique per location (storageUnit_name_locationId_key)
 * and resolved case-insensitively — the storageUnit import's natural key.
 */
export const storageUnitKey = (locationId: string, name: string) =>
  `${locationId}::${name.trim().toLowerCase()}`;

/**
 * A batch / serial number is unique per item, not per company: the same serial
 * on two different items is allowed.
 */
export const trackedKey = (itemId: string, readableId: string) =>
  `${itemId}::${readableId}`;

/**
 * ISO calendar date (YYYY-MM-DD) that actually exists. Hand-rolled rather than
 * JS Date, which silently rolls 2026-02-30 over to March.
 */
export function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31
  ];
  return day <= daysInMonth[month - 1]!;
}

export function classifyStockRow(params: {
  table: StockImportTable;
  record: Record<string, string>;
  itemMap: Map<string, StockItemInfo>;
  locationIds: Set<string>;
  storageUnitMap: Map<string, string>;
  existingTrackedKeys: Set<string>;
  seenTrackedKeys: Set<string>;
}): StockRowDecision {
  const {
    table,
    record,
    itemMap,
    locationIds,
    storageUnitMap,
    existingTrackedKeys,
    seenTrackedKeys
  } = params;
  const error = (reason: string): StockRowDecision => ({
    action: "skip",
    reason,
    category: "error"
  });

  const readableId = text(record.readableId);
  const revision = text(record.revision) || "0";
  if (!readableId) return error("Missing required Part Number");

  const item = itemMap.get(itemKey(readableId, revision));
  if (!item) return error(`Item ${readableId} rev ${revision} not found`);

  const expectedTrackingType = STOCK_IMPORT_TRACKING_TYPE[table];
  if (item.ambiguous) {
    return error(
      `More than one item is ${expectedTrackingType} tracked with part number ${readableId} rev ${revision}`
    );
  }
  if (item.itemTrackingType !== expectedTrackingType) {
    const other = IMPORT_LABEL_BY_TRACKING_TYPE[item.itemTrackingType ?? ""];
    return error(
      other
        ? `Item ${readableId} rev ${revision} is ${item.itemTrackingType} tracked; use the ${other} import`
        : `Item ${readableId} rev ${revision} is ${
            item.itemTrackingType ?? "not"
          } tracked and holds no stock`
    );
  }

  const locationId = text(record.locationId);
  if (!locationId) return error("Missing required Location");
  if (!locationIds.has(locationId)) return error("Location not found");

  const storageUnitName = text(record.storageUnitName);
  let storageUnitId: string | null = null;
  if (storageUnitName) {
    storageUnitId =
      storageUnitMap.get(storageUnitKey(locationId, storageUnitName)) ?? null;
    if (!storageUnitId) {
      return error(
        `Storage unit "${storageUnitName}" not found in this location`
      );
    }
  }

  // Serial rows carry no Quantity: each row is exactly one unit.
  let quantity = 1;
  if (table !== "serialQuantity") {
    const raw = text(record.quantity);
    const parsed = raw === "" ? Number.NaN : Number(raw);
    // Round to posting precision BEFORE validating, and carry the rounded
    // value: buildItemLedgerRow rounds the same way, so a quantity finer than
    // the scale (0.000001) would otherwise report an inserted movement that
    // adds nothing, and leave trackedEntity.quantity disagreeing with the
    // ledger.
    quantity = round(parsed);
    if (!Number.isFinite(parsed) || quantity <= 0) {
      return error("Quantity must be a positive number");
    }
  }

  let trackedNumber: string | null = null;
  if (table === "batchQuantity") {
    trackedNumber = text(record.batchNumber);
    if (!trackedNumber) return error("Missing required Batch Number");
  } else if (table === "serialQuantity") {
    trackedNumber = text(record.serialNumber);
    if (!trackedNumber) return error("Missing required Serial Number");
  }

  let expirationDate: string | null = null;
  if (table !== "inventoryQuantity") {
    const raw = text(record.expirationDate);
    if (raw) {
      if (!isIsoDate(raw)) {
        return error(
          `Expiration Date "${raw}" is not a valid date (use YYYY-MM-DD)`
        );
      }
      expirationDate = raw;
    }
  }

  if (!item.hasItemCost) {
    return error(`Item ${readableId} rev ${revision} has no item cost record`);
  }

  let key: string | null = null;
  if (trackedNumber) {
    const label = table === "serialQuantity" ? "Serial number" : "Batch number";
    key = trackedKey(item.id, trackedNumber);
    if (existingTrackedKeys.has(key)) {
      return {
        action: "skip",
        reason: `${label} "${trackedNumber}" already exists for this item`,
        category: "skipped"
      };
    }
    if (seenTrackedKeys.has(key)) {
      return {
        action: "skip",
        reason: `Duplicate ${label.toLowerCase()} "${trackedNumber}" for this item in file`,
        category: "skipped"
      };
    }
  }

  return {
    action: "post",
    row: {
      itemId: item.id,
      locationId,
      storageUnitId,
      quantity,
      readableId: trackedNumber,
      expirationDate,
      comment: text(record.comment) || null,
      trackedKey: key
    }
  };
}
const importCsvTableLogger = getLogger("erp", "shared", "import-csv");

type Rec = Record<string, string>;

type Summary = {
  inserted: number;
  updated: number;
  errors: Array<{ row: number; reason: string }>;
  skipped: Array<{ row: number; reason: string }>;
  // Method imports only: the rows written, by kind. Inserted and updated
  // count parts there, so the results name the rows separately.
  added?: MethodRowsAdded;
  // Method imports only: parts written under a release-control warning.
  warnings?: string[];
};

/**
 * Company-scoped configuration lookups: small, flat, name-keyed tables a
 * customer fills in once during onboarding. They share create-only,
 * skip-duplicate semantics with the material-taxonomy imports
 * (`material-property-import.ts`) rather than the id-mapped upsert the
 * workCenter/process/item paths use, because none of them carries a natural
 * external id — a customer's UoM list is a column of codes, not a keyed
 * export. Every one of these tables has a UNIQUE (name, companyId) constraint,
 * so a duplicate row would otherwise abort the whole transaction instead of
 * reporting one skipped row.
 */
export type ConfigLookupTable =
  | "unitOfMeasure"
  | "itemPostingGroup"
  | "storageType"
  | "scrapReason"
  | "department";

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

const requireName = (r: Rec) => (!r.name?.trim() ? "Name is required" : null);

/**
 * A CSV "Non-nettable" cell: true or false when it says so, undefined when it
 * is blank (an update leaves the stored flag alone), "invalid" otherwise.
 */
export function parseCsvNonNettable(
  value: string | undefined
): boolean | undefined | "invalid" {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "") return undefined;
  if (["true", "yes", "1", "y", "on"].includes(v)) return true;
  if (["false", "no", "0", "n", "off"].includes(v)) return false;
  return "invalid";
}

const NON_NETTABLE_CELL_ERROR = "Non-nettable must be true or false";

type TableConfig = {
  // Row-level validation. Returns a reason string, or null when the row is fine.
  validate: (r: Rec) => string | null;
  // The natural keys used for both in-file dedup and match-against-existing.
  // A table with two unique constraints yields two keys, so a row colliding on
  // either is reported rather than dropped by the ON CONFLICT clause.
  keysOf: (r: Rec) => string[];
  // The same keys, read off a row already in the database.
  keysOfExisting: (r: {
    name: string | null;
    code?: string | null;
  }) => string[];
  // The columns to read off the mapped record, beyond the audit fields.
  values: (r: Rec) => {
    name: string;
    code?: string;
    description?: string;
    nettable?: boolean;
  };
  // Set when the table carries a self-referencing parent applied in a second
  // pass (see `applyParents` below).
  parentField?: "parentDepartmentId";
};

/**
 * Exported for `config-lookup-import.test.ts` — the validation rules and
 * dedup keys are the parts that fail silently.
 */
export const CONFIGS: Record<ConfigLookupTable, TableConfig> = {
  unitOfMeasure: {
    validate: (r) => {
      if (!r.code?.trim()) return "Code is required";
      if (r.code.trim().length > 10)
        return "Code must be 10 characters or fewer";
      if (!r.name?.trim()) return "Name is required";
      if (r.name.trim().length > 50)
        return "Name must be 50 characters or fewer";
      return null;
    },
    // `code` and `name` are BOTH unique per company, so both are dedup keys —
    // importing "Each" against an existing EA/Each is a skip with a reason,
    // not a row silently swallowed by ON CONFLICT.
    keysOf: (r) => [`c:${norm(r.code)}`, `n:${norm(r.name)}`],
    keysOfExisting: (r) => [
      `c:${norm(r.code ?? "")}`,
      `n:${norm(r.name ?? "")}`
    ],
    values: (r) => ({ code: r.code!.trim(), name: r.name!.trim() })
  },
  itemPostingGroup: {
    validate: (r) => {
      const reason = requireName(r);
      if (reason) return reason;
      if (r.name!.trim().length > 255)
        return "Name must be 255 characters or fewer";
      return null;
    },
    keysOf: (r) => [norm(r.name)],
    keysOfExisting: (r) => [norm(r.name ?? "")],
    values: (r) => ({
      name: r.name!.trim(),
      ...(r.description?.trim() ? { description: r.description.trim() } : {})
    })
  },
  storageType: {
    validate: (r) =>
      requireName(r) ??
      (parseCsvNonNettable(r.nonNettable) === "invalid"
        ? NON_NETTABLE_CELL_ERROR
        : null),
    keysOf: (r) => [norm(r.name)],
    keysOfExisting: (r) => [norm(r.name ?? "")],
    values: (r) => {
      const nonNettable = parseCsvNonNettable(r.nonNettable);
      return {
        name: r.name!.trim(),
        ...(typeof nonNettable === "boolean" ? { nettable: !nonNettable } : {})
      };
    }
  },
  scrapReason: {
    validate: requireName,
    keysOf: (r) => [norm(r.name)],
    keysOfExisting: (r) => [norm(r.name ?? "")],
    values: (r) => ({ name: r.name!.trim() })
  },
  department: {
    validate: requireName,
    keysOf: (r) => [norm(r.name)],
    keysOfExisting: (r) => [norm(r.name ?? "")],
    values: (r) => ({ name: r.name!.trim() }),
    parentField: "parentDepartmentId"
  }
};

const loadExisting = async (
  trx: Kysely<KyselyDatabase> | Transaction<KyselyDatabase>,
  table: ConfigLookupTable,
  companyId: string
) => {
  const rows = await trx
    .selectFrom(table)
    .select(table === "unitOfMeasure" ? ["id", "name", "code"] : ["id", "name"])
    .where("companyId", "=", companyId)
    .execute();
  return rows as Array<{ id: string; name: string | null; code?: string }>;
};

// Parents are applied AFTER every insert, as individual UPDATEs outside the
// insert transaction, so a parent defined further down the same file still
// resolves and an unresolved or self-referencing parent reports one row error
// instead of rolling the whole import back. Mirrors the storage-unit parent
// pass in `index.ts`.
const applyParents = async (
  db: Kysely<KyselyDatabase>,
  table: ConfigLookupTable,
  parentField: "parentDepartmentId",
  pending: Array<{ row: number; name: string; parentName: string }>,
  companyId: string,
  summary: Summary
) => {
  if (pending.length === 0) return;

  const idsByName = new Map<string, string>();
  for (const row of await loadExisting(db, table, companyId)) {
    idsByName.set(norm(row.name ?? ""), row.id);
  }

  for (const { row, name, parentName } of pending) {
    const id = idsByName.get(norm(name));
    if (!id) continue;

    if (norm(parentName) === norm(name)) {
      summary.errors.push({ row, reason: "A record cannot be its own parent" });
      continue;
    }

    const parentId = idsByName.get(norm(parentName));
    if (!parentId) {
      summary.errors.push({
        row,
        reason: `Parent "${parentName}" was not found`
      });
      continue;
    }

    try {
      await db
        .updateTable(table)
        .set({ [parentField]: parentId })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .execute();
    } catch (err) {
      summary.errors.push({ row, reason: (err as Error).message });
    }
  }
};

export async function importConfigLookups(
  db: Kysely<KyselyDatabase>,
  {
    table,
    mappedRecords,
    companyId,
    userId,
    summary
  }: {
    table: ConfigLookupTable;
    mappedRecords: Rec[];
    companyId: string;
    userId: string;
    summary: Summary;
  }
) {
  const config = CONFIGS[table];
  const pendingParents: Array<{
    row: number;
    name: string;
    parentName: string;
  }> = [];

  await db.transaction().execute(async (trx) => {
    const existingKeys = new Set(
      (await loadExisting(trx, table, companyId)).flatMap(config.keysOfExisting)
    );

    const seenKeys = new Set<string>();
    const accepted: Rec[] = [];

    for (const [rowIndex, record] of mappedRecords.entries()) {
      const reason = config.validate(record);
      if (reason) {
        summary.errors.push({ row: rowIndex, reason });
        continue;
      }

      const keys = config.keysOf(record);
      if (keys.some((k) => existingKeys.has(k))) {
        summary.skipped.push({
          row: rowIndex,
          reason: "Already exists — skipped"
        });
        continue;
      }
      if (keys.some((k) => seenKeys.has(k))) {
        summary.skipped.push({
          row: rowIndex,
          reason: "Duplicate row in file — skipped"
        });
        continue;
      }

      for (const key of keys) seenKeys.add(key);
      accepted.push(record);

      if (config.parentField && record.parentName?.trim()) {
        pendingParents.push({
          row: rowIndex,
          name: record.name!.trim(),
          parentName: record.parentName.trim()
        });
      }
    }

    importCsvTableLogger.info("import-config-lookups", {
      table,
      totalRecords: mappedRecords.length,
      accepted: accepted.length,
      skipped: summary.skipped.length,
      errors: summary.errors.length
    });

    if (accepted.length > 0) {
      const now = datetime.timestamp();
      const inserted = await inChunks(
        accepted.map((r) => ({
          ...config.values(r),
          companyId,
          createdBy: userId,
          createdAt: now
        })),
        (rows) =>
          trx
            .insertInto(table)
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      summary.inserted += inserted.length;
    }
  });

  if (config.parentField) {
    await applyParents(
      db,
      table,
      config.parentField,
      pendingParents,
      companyId,
      summary
    );
  }
}
export type MaterialPropertyTable =
  | "materialSubstance"
  | "materialForm"
  | "materialFinish"
  | "materialGrade"
  | "materialType"
  | "materialDimension";

const isMetricValue = (s: string | undefined) => {
  const v = norm(s);
  return (
    v === "true" || v === "1" || v === "yes" || v === "y" || v === "metric"
  );
};

const SUBSTANCE_UNMATCHED =
  "Substance could not be matched — make sure the substance exists and is mapped in the wizard";

const SHAPE_UNMATCHED =
  "Shape could not be matched — make sure the shape exists and is mapped in the wizard";

type ParentSpec = {
  field: "materialSubstanceId" | "materialFormId";
  table: "materialSubstance" | "materialForm";
  reason: string;
};

type materialPropertyImportTableConfig = {
  validate: (r: Rec) => string | null;
  keysOf: (r: Rec) => string[];
  loadExistingKeys: (
    trx: Transaction<KyselyDatabase>,
    companyId: string
  ) => Promise<Set<string>>;
  insert: (
    trx: Transaction<KyselyDatabase>,
    rows: Rec[],
    companyId: string,
    userId: string
  ) => Promise<number>;
  parents?: ParentSpec[];
};

const loadParentIds = async (
  trx: Transaction<KyselyDatabase>,
  table: "materialSubstance" | "materialForm",
  companyId: string
): Promise<Set<string>> => {
  const rows =
    table === "materialSubstance"
      ? await trx
          .selectFrom("materialSubstance")
          .select(["id"])
          .where((eb) =>
            eb.or([
              eb("companyId", "=", companyId),
              eb("companyId", "is", null)
            ])
          )
          .execute()
      : await trx
          .selectFrom("materialForm")
          .select(["id"])
          .where((eb) =>
            eb.or([
              eb("companyId", "=", companyId),
              eb("companyId", "is", null)
            ])
          )
          .execute();
  return new Set(rows.map((x) => x.id));
};

const materialPropertyImportCONFIGS: Record<
  MaterialPropertyTable,
  materialPropertyImportTableConfig
> = {
  materialSubstance: {
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.code?.trim()
          ? "Code is required"
          : null,
    keysOf: (r) => [`c:${norm(r.code)}`],
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialSubstance")
        .select(["code"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      return new Set(rows.map((x) => `c:${norm(x.code ?? "")}`));
    },
    insert: async (trx, rows, companyId, userId) => {
      const now = datetime.timestamp();
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          code: r.code!.trim(),
          companyId,
          createdBy: userId,
          createdAt: now
        })),
        (rows) =>
          trx
            .insertInto("materialSubstance")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  },
  materialForm: {
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.code?.trim()
          ? "Code is required"
          : null,
    keysOf: (r) => [`c:${norm(r.code)}`],
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialForm")
        .select(["code"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      return new Set(rows.map((x) => `c:${norm(x.code ?? "")}`));
    },
    insert: async (trx, rows, companyId, userId) => {
      const now = datetime.timestamp();
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          code: r.code!.trim(),
          companyId,
          createdBy: userId,
          createdAt: now
        })),
        (rows) =>
          trx
            .insertInto("materialForm")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  },
  materialFinish: {
    parents: [
      {
        field: "materialSubstanceId",
        table: "materialSubstance",
        reason: SUBSTANCE_UNMATCHED
      }
    ],
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.materialSubstanceId?.trim()
          ? SUBSTANCE_UNMATCHED
          : null,
    keysOf: (r) => [`${r.materialSubstanceId!.trim()}:${norm(r.name)}`],
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialFinish")
        .select(["materialSubstanceId", "name"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      return new Set(
        rows.map((x) => `${x.materialSubstanceId}:${norm(x.name)}`)
      );
    },
    insert: async (trx, rows, companyId) => {
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          materialSubstanceId: r.materialSubstanceId!.trim(),
          companyId
        })),
        (rows) =>
          trx
            .insertInto("materialFinish")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  },
  materialGrade: {
    parents: [
      {
        field: "materialSubstanceId",
        table: "materialSubstance",
        reason: SUBSTANCE_UNMATCHED
      }
    ],
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.materialSubstanceId?.trim()
          ? SUBSTANCE_UNMATCHED
          : null,
    keysOf: (r) => [`${r.materialSubstanceId!.trim()}:${norm(r.name)}`],
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialGrade")
        .select(["materialSubstanceId", "name"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      return new Set(
        rows.map((x) => `${x.materialSubstanceId}:${norm(x.name)}`)
      );
    },
    insert: async (trx, rows, companyId) => {
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          materialSubstanceId: r.materialSubstanceId!.trim(),
          companyId
        })),
        (rows) =>
          trx
            .insertInto("materialGrade")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  },
  materialType: {
    parents: [
      {
        field: "materialSubstanceId",
        table: "materialSubstance",
        reason: SUBSTANCE_UNMATCHED
      },
      {
        field: "materialFormId",
        table: "materialForm",
        reason: SHAPE_UNMATCHED
      }
    ],
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.code?.trim()
          ? "Code is required"
          : !r.materialSubstanceId?.trim()
            ? SUBSTANCE_UNMATCHED
            : !r.materialFormId?.trim()
              ? SHAPE_UNMATCHED
              : null,
    keysOf: (r) => {
      const sub = r.materialSubstanceId!.trim();
      const form = r.materialFormId!.trim();
      return [
        `${sub}:${form}:c:${norm(r.code)}`,
        `${sub}:${form}:n:${norm(r.name)}`
      ];
    },
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialType")
        .select(["materialSubstanceId", "materialFormId", "code", "name"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      const set = new Set<string>();
      for (const x of rows) {
        set.add(
          `${x.materialSubstanceId}:${x.materialFormId}:c:${norm(x.code ?? "")}`
        );
        set.add(
          `${x.materialSubstanceId}:${x.materialFormId}:n:${norm(x.name)}`
        );
      }
      return set;
    },
    insert: async (trx, rows, companyId) => {
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          code: r.code!.trim(),
          materialSubstanceId: r.materialSubstanceId!.trim(),
          materialFormId: r.materialFormId!.trim(),
          companyId
        })),
        (rows) =>
          trx
            .insertInto("materialType")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  },
  materialDimension: {
    parents: [
      {
        field: "materialFormId",
        table: "materialForm",
        reason: SHAPE_UNMATCHED
      }
    ],
    validate: (r) =>
      !r.name?.trim()
        ? "Name is required"
        : !r.materialFormId?.trim()
          ? SHAPE_UNMATCHED
          : null,
    keysOf: (r) => [`${r.materialFormId!.trim()}:${norm(r.name)}`],
    loadExistingKeys: async (trx, companyId) => {
      const rows = await trx
        .selectFrom("materialDimension")
        .select(["materialFormId", "name"])
        .where((eb) =>
          eb.or([eb("companyId", "=", companyId), eb("companyId", "is", null)])
        )
        .execute();
      return new Set(rows.map((x) => `${x.materialFormId}:${norm(x.name)}`));
    },
    insert: async (trx, rows, companyId) => {
      const inserted = await inChunks(
        rows.map((r) => ({
          name: r.name!.trim(),
          materialFormId: r.materialFormId!.trim(),
          isMetric: isMetricValue(r.isMetric),
          companyId
        })),
        (rows) =>
          trx
            .insertInto("materialDimension")
            .values(rows)
            .onConflict((oc) => oc.doNothing())
            .returning(["id"])
            .execute()
      );
      return inserted.length;
    }
  }
};

export async function importMaterialProperties(
  db: Kysely<KyselyDatabase>,
  {
    table,
    mappedRecords,
    companyId,
    userId,
    summary
  }: {
    table: MaterialPropertyTable;
    mappedRecords: Rec[];
    companyId: string;
    userId: string;
    summary: Summary;
  }
) {
  const config = materialPropertyImportCONFIGS[table];

  await db.transaction().execute(async (trx) => {
    const existingKeys = await config.loadExistingKeys(trx, companyId);

    const parentSpecs = config.parents ?? [];
    const parentIds = new Map<string, Set<string>>();
    for (const parentTable of new Set(parentSpecs.map((p) => p.table))) {
      parentIds.set(
        parentTable,
        await loadParentIds(trx, parentTable, companyId)
      );
    }

    const seenKeys = new Set<string>();
    const accepted: Rec[] = [];

    for (const [rowIndex, record] of mappedRecords.entries()) {
      const reason = config.validate(record);
      if (reason) {
        summary.errors.push({ row: rowIndex, reason });
        continue;
      }

      const foreignParent = parentSpecs.find(
        (p) => !parentIds.get(p.table)?.has((record[p.field] ?? "").trim())
      );
      if (foreignParent) {
        summary.errors.push({ row: rowIndex, reason: foreignParent.reason });
        continue;
      }

      const keys = config.keysOf(record);
      if (keys.some((k) => existingKeys.has(k))) {
        summary.skipped.push({
          row: rowIndex,
          reason: "Already exists — skipped"
        });
        continue;
      }
      if (keys.some((k) => seenKeys.has(k))) {
        summary.skipped.push({
          row: rowIndex,
          reason: "Duplicate row in file — skipped"
        });
        continue;
      }

      keys.forEach((k) => seenKeys.add(k));
      accepted.push(record);
    }

    importCsvTableLogger.info("import-material-properties", {
      table,
      totalRecords: mappedRecords.length,
      accepted: accepted.length,
      skipped: summary.skipped.length,
      errors: summary.errors.length
    });

    if (accepted.length > 0) {
      summary.inserted += await config.insert(trx, accepted, companyId, userId);
    }
  });
}
const ROW_TYPES = ["PART", "BOM", "BOP", "STEP", "TOOL", "PARAM"] as const;

type RowType = (typeof ROW_TYPES)[number];

const STEP_TYPES = [
  "Task",
  "Value",
  "Measurement",
  "Checkbox",
  "Timestamp",
  "Person",
  "List",
  "File",
  "Inspection"
] as const;

const isStepType = (value: string): value is (typeof STEP_TYPES)[number] =>
  STEP_TYPES.some((type) => type === value);

type Entry = { record: Rec; index: number };

type VersionBucket = {
  bom: Entry[];
  bop: Entry[];
  step: Entry[];
  tool: Entry[];
  param: Entry[];
};

type Group = {
  readableId: string;
  revision: string;
  firstIndex: number;
  partRow?: Entry;
  versions: Map<string, VersionBucket>;
};

type ItemInfo = {
  id: string;
  type: Database["public"]["Enums"]["itemType"];
  defaultMethodType: Database["public"]["Enums"]["methodType"] | null;
  sourcingType: Database["public"]["Enums"]["sourcingType"] | null;
  revisionStatus: string | null;
  unitOfMeasureCode: string | null;
};

type ProcessInfo = { name: string; processType: string | null };

type RowIssue = { row: number; reason: string };

// A part's recipe the import refuses as a whole. Thrown inside the part's
// transaction so nothing it wrote survives, then reported as errors.
class MethodImportRefused extends Error {
  constructor(readonly issues: RowIssue[]) {
    super("Method import refused");
  }
}

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const key = (readableId: string, revision: string) =>
  `${readableId} ${revision || "0"}`;

const num = (s: string | undefined): number | undefined => {
  if (s === undefined || s.trim() === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

const bool = (s: string | undefined): boolean =>
  typeof s === "string" && s.trim().toLowerCase() === "true";

// The value of a database enum a cell names, else undefined.
const oneOf = <T extends string>(values: readonly T[], s: string) =>
  values.find((v) => v === s);

const enums = Constants.public.Enums;

// Legacy CSV templates may still use the old "Inside"/"Outside" operation types.
const normalizeOperationType = (value: string): string =>
  value === "Inside"
    ? "Process"
    : value === "Outside"
      ? "Outside Processing"
      : value;

// The `row` reported on each error: the 0-based index of the data row. This must
// match how the results modal keys errors to rows (by array index into the parsed
// rows) and the standard importer in index.ts — NOT a human CSV line number.
const rowOf = (index: number) => index;

// A step's rich-text description, converted as the step editor converts it.
function stepDescription(value: string): Json {
  return value ? toTiptapDoc(value) : {};
}

// A List step's options: pipe-separated, blanks dropped.
const listValues = (s: string | undefined): string[] =>
  text(s)
    .split("|")
    .map((v) => v.trim())
    .filter(Boolean);

// A filled-in number cell that is not a number of 0 or more. Blank passes.
const notZeroOrMore = (s: string | undefined) => {
  if (text(s) === "") return false;
  const n = num(s);
  return n === undefined || n < 0;
};

/**
 * Why a Make Method Version cell is not a version number, or null. Blank
 * passes. `makeMethod.version` keeps 2 decimals: Postgres would round 1.555
 * to 1.56, and a re-run of the file could not find that version again.
 */
export function methodVersionIssue(version: string): string | null {
  const value = version.trim();
  if (!value) return null;
  const n = num(value);
  if (n === undefined || n <= 0 || !/^\d+(\.\d{1,2}0*)?$/.test(value)) {
    return `Make Method Version "${value}" must be a number above 0 with at most 2 decimals`;
  }
  return null;
}

function normalizeRowType(
  raw: string | undefined,
  table: string
): RowType | null {
  const v = (raw ?? "").trim().toUpperCase();
  // The BOM file is homogeneous — every row is a BOM line — so a blank Row Type
  // defaults to BOM. The operations and combined files are multi-type (BOP/STEP/
  // TOOL/PARAM, +PART), so Row Type is a required discriminator there.
  if (!v) return table === "bom" ? "BOM" : null;
  return (ROW_TYPES as readonly string[]).includes(v) ? (v as RowType) : null;
}

// ---------------------------------------------------------------------------
// entry point
// ---------------------------------------------------------------------------

export async function importMethods(
  db: Kysely<KyselyDatabase>,
  args: {
    table: "bom" | "operations" | "partWithMethod";
    mappedRecords: Rec[];
    companyId: string;
    userId: string;
    summary: Summary;
    /** Whether the caller holds a gate (`ctx.can`): a parent's method needs Edit on its type's page. */
    can: (gate: PageGate) => boolean;
  }
): Promise<void> {
  const { table, mappedRecords, companyId, userId, summary, can } = args;
  const added = noMethodRowsAdded();
  const warnings: string[] = [];
  summary.added = added;
  summary.warnings = warnings;

  // 1. classify + group by parent part ------------------------------------
  const groups = new Map<string, Group>();
  const getGroup = (readableId: string, revision: string, index: number) => {
    const k = key(readableId, revision);
    let g = groups.get(k);
    if (!g) {
      g = {
        readableId,
        revision: revision || "0",
        firstIndex: index,
        versions: new Map()
      };
      groups.set(k, g);
    }
    return g;
  };
  const getBucket = (g: Group, version: string): VersionBucket => {
    let b = g.versions.get(version);
    if (!b) {
      b = { bom: [], bop: [], step: [], tool: [], param: [] };
      g.versions.set(version, b);
    }
    return b;
  };

  mappedRecords.forEach((record, index) => {
    const rowType = normalizeRowType(record.rowType, table);
    if (!rowType) {
      summary.errors.push({
        row: rowOf(index),
        reason: `Unknown or missing Row Type "${text(record.rowType)}"`
      });
      return;
    }

    if (rowType === "PART") {
      const readableId = text(record.readableId);
      if (!readableId) {
        summary.errors.push({
          row: rowOf(index),
          reason: "PART row is missing Part Number"
        });
        return;
      }
      const g = getGroup(readableId, text(record.revision), index);
      g.partRow = { record, index };
      return;
    }

    // BOM / BOP / STEP / TOOL / PARAM — keyed to a parent part.
    const parentId = text(record.parentId);
    if (!parentId) {
      summary.errors.push({
        row: rowOf(index),
        reason: `${rowType} row is missing Parent ID`
      });
      return;
    }
    const g = getGroup(parentId, text(record.parentRevision), index);
    const bucket = getBucket(g, text(record.makeMethodVersion));
    const entry = { record, index };
    if (rowType === "BOM") bucket.bom.push(entry);
    else if (rowType === "BOP") bucket.bop.push(entry);
    else if (rowType === "STEP") bucket.step.push(entry);
    else if (rowType === "TOOL") bucket.tool.push(entry);
    else if (rowType === "PARAM") bucket.param.push(entry);
  });

  if (groups.size === 0) return;

  // 2. collect reference lookups ------------------------------------------
  const readableIds = new Set<string>();
  const processNames = new Set<string>();
  const workCenterNames = new Set<string>();
  const uomCodes = new Set<string>();
  const supplierNames = new Set<string>();

  for (const g of groups.values()) {
    readableIds.add(g.readableId);
    for (const bucket of g.versions.values()) {
      for (const e of bucket.bom) {
        if (text(e.record.componentId))
          readableIds.add(text(e.record.componentId));
        if (text(e.record.unitOfMeasureCode))
          uomCodes.add(text(e.record.unitOfMeasureCode));
      }
      for (const e of bucket.bop) {
        if (text(e.record.process))
          processNames.add(text(e.record.process).toLowerCase());
        if (text(e.record.workCenter))
          workCenterNames.add(text(e.record.workCenter).toLowerCase());
        if (text(e.record.supplier))
          supplierNames.add(text(e.record.supplier).toLowerCase());
      }
      for (const e of bucket.tool) {
        if (text(e.record.toolId)) readableIds.add(text(e.record.toolId));
      }
      for (const e of bucket.step) {
        if (text(e.record.stepUnitOfMeasureCode))
          uomCodes.add(text(e.record.stepUnitOfMeasureCode));
      }
    }
  }

  const itemMap = new Map<string, ItemInfo>();
  if (readableIds.size > 0) {
    const rows = await db
      .selectFrom("item")
      .select([
        "id",
        "readableId",
        "revision",
        "type",
        "defaultMethodType",
        "sourcingType",
        "revisionStatus",
        "unitOfMeasureCode"
      ])
      .where("companyId", "=", companyId)
      .where("readableId", "in", Array.from(readableIds))
      .execute();
    for (const r of rows) {
      const k = key(r.readableId, r.revision ?? "0");
      if (!itemMap.has(k)) {
        itemMap.set(k, {
          id: r.id,
          type: r.type,
          defaultMethodType: r.defaultMethodType ?? null,
          sourcingType: r.sourcingType ?? null,
          revisionStatus: r.revisionStatus ?? null,
          unitOfMeasureCode: r.unitOfMeasureCode ?? null
        });
      }
    }
  }

  // The BOM and BOP editors refuse a released (Production) revision when
  // release control is "enforce"; the import applies the same verdict.
  const settings = await db
    .selectFrom("companySettings")
    .select(["plmReleaseControl"])
    .where("id", "=", companyId)
    .executeTakeFirst();
  const releaseControl = (settings?.plmReleaseControl ??
    "enforce") as ReleaseControl;

  // Change notice locks, read before any part's transaction opens: the
  // pending-approval check behind them is a separate request.
  const changeNoticeLocks = await loadChangeNoticeLocks(
    db,
    companyId,
    [...groups.values()].flatMap((g) => {
      const parent = itemMap.get(key(g.readableId, g.revision));
      return parent ? [parent.id] : [];
    })
  );

  // A process also gives an operation its default type and description, as
  // the Bill of Process editor fills them in when a process is picked.
  const processMap = new Map<string, string>();
  const processAmbiguous = new Set<string>();
  const processById = new Map<string, ProcessInfo>();
  if (processNames.size > 0) {
    const rows = await db
      .selectFrom("process")
      .select(["id", "name", "processType"])
      .where("companyId", "=", companyId)
      .execute();
    for (const r of rows) {
      const lower = r.name.toLowerCase();
      if (processMap.has(lower)) processAmbiguous.add(lower);
      else processMap.set(lower, r.id);
      processById.set(r.id, {
        name: r.name,
        processType: r.processType ?? null
      });
    }
  }
  const { map: workCenterMap, ambiguous: workCenterAmbiguous } = await nameMap(
    db,
    "workCenter",
    companyId,
    workCenterNames
  );

  const uomSet = new Set<string>();
  if (uomCodes.size > 0) {
    const rows = await db
      .selectFrom("unitOfMeasure")
      .select(["code"])
      .where("companyId", "=", companyId)
      .execute();
    for (const r of rows) uomSet.add(r.code);
  }

  const supplierMap = new Map<string, string>();
  if (supplierNames.size > 0) {
    const rows = await db
      .selectFrom("supplier")
      .select(["id", "name", "readableId"])
      .where("companyId", "=", companyId)
      .execute();
    for (const r of rows) {
      supplierMap.set(r.name.toLowerCase(), r.id);
      if (r.readableId) supplierMap.set(r.readableId.toLowerCase(), r.id);
    }
  }

  // Set of parts that this file will create (so a same-file sub-assembly counts
  // as resolvable during validation even though it doesn't exist yet).
  const fileCreatedParts = new Set<string>();
  for (const g of groups.values()) {
    if (g.partRow) fileCreatedParts.add(key(g.readableId, g.revision));
  }

  // 3 + 4. validate and write each part group ------------------------------
  for (const g of groups.values()) {
    const partLabel = `${g.readableId} rev ${g.revision}`;
    const errors = validateGroup(g, {
      itemMap,
      fileCreatedParts,
      processMap,
      processAmbiguous,
      processById,
      workCenterMap,
      workCenterAmbiguous,
      uomSet
    });

    if (errors.length > 0) {
      for (const e of errors) summary.errors.push(e);
      continue;
    }

    // A parent's method needs Edit on its type's page; the gate covers Parts only.
    const parent = itemMap.get(key(g.readableId, g.revision));
    const parentPage = parent ? ITEM_TYPE_PAGES[parent.type] : undefined;
    if (parent && parentPage && !can({ [parentPage]: "Edit" })) {
      summary.errors.push({
        row: rowOf(g.firstIndex),
        reason: `Parent ${partLabel} is a ${parent.type}; changing its method needs Edit on ${pageById(parentPage)?.label ?? parentPage}`
      });
      continue;
    }

    try {
      const result = await writeGroup(db, g, {
        companyId,
        userId,
        itemMap,
        processMap,
        processById,
        workCenterMap,
        supplierMap,
        releaseControl,
        changeNoticeLocks
      });
      // Lines already on the method are skipped, never written twice. Benign:
      // not something the user needs to fix, so a skip, not an error.
      for (const s of result.skipped) summary.skipped.push(s);
      addMethodRows(added, result.added);
      warnings.push(...result.warnings);
      // A part its PART row created counts as inserted; a part that existed
      // counts as updated when the import wrote rows into its method.
      if (result.createdPart) summary.inserted++;
      else if (totalMethodRows(result.added) > 0) summary.updated++;
    } catch (err) {
      if (err instanceof MethodImportRefused) {
        for (const issue of err.issues) summary.errors.push(issue);
        continue;
      }
      summary.errors.push({
        row: rowOf(g.firstIndex),
        reason: `Part ${partLabel} failed to import: ${
          err instanceof Error ? err.message : String(err)
        }`
      });
    }
  }
}

// ---------------------------------------------------------------------------
// reference helpers
// ---------------------------------------------------------------------------

async function nameMap(
  db: Kysely<KyselyDatabase>,
  table: "workCenter",
  companyId: string,
  names: Set<string>
): Promise<{ map: Map<string, string>; ambiguous: Set<string> }> {
  const map = new Map<string, string>();
  const ambiguous = new Set<string>();
  if (names.size === 0) return { map, ambiguous };

  const rows = await db
    .selectFrom(table)
    .select(["id", "name"])
    .where("companyId", "=", companyId)
    .execute();
  for (const r of rows) {
    const lower = r.name.toLowerCase();
    if (map.has(lower)) ambiguous.add(lower);
    else map.set(lower, r.id);
  }
  return { map, ambiguous };
}

// ---------------------------------------------------------------------------
// validation (pure, given the resolved lookups)
// ---------------------------------------------------------------------------

// The operation type a BOP row gets: its own, else its process's type, as the
// Bill of Process editor fills it in when a process is picked.
function operationTypeFor(
  record: Rec,
  processId: string | undefined,
  processById: Map<string, ProcessInfo>
): string {
  return (
    normalizeOperationType(text(record.operationType)) ||
    (processId ? processById.get(processId)?.processType : null) ||
    "Process"
  );
}

type Lookups = {
  itemMap: Map<string, ItemInfo>;
  fileCreatedParts: Set<string>;
  processMap: Map<string, string>;
  processAmbiguous: Set<string>;
  processById: Map<string, ProcessInfo>;
  workCenterMap: Map<string, string>;
  workCenterAmbiguous: Set<string>;
  uomSet: Set<string>;
};

function validateGroup(
  g: Group,
  lk: Lookups
): Array<{ row: number; reason: string }> {
  const errors: Array<{ row: number; reason: string }> = [];
  const parentKey = key(g.readableId, g.revision);
  const partLabel = `${g.readableId} rev ${g.revision}`;

  // Parent must be makeable (Part or Tool). A part created by this file is makeable.
  if (!g.partRow) {
    const parent = lk.itemMap.get(parentKey);
    if (!parent) {
      errors.push({
        row: rowOf(g.firstIndex),
        reason: `Parent part ${partLabel} not found`
      });
    } else if (parent.type !== "Part" && parent.type !== "Tool") {
      errors.push({
        row: rowOf(g.firstIndex),
        reason: `Parent ${partLabel} is a ${parent.type}; only a Part or Tool can own a method`
      });
    }
  } else {
    const r = g.partRow.record;
    for (const [field, label, values] of [
      [
        "replenishmentSystem",
        "Replenishment System",
        enums.itemReplenishmentSystem
      ],
      ["defaultMethodType", "Default Method Type", enums.methodType],
      ["itemTrackingType", "Tracking Type", enums.itemTrackingType]
    ] as const) {
      const value = text(r[field]);
      if (value && !oneOf(values, value)) {
        errors.push({
          row: rowOf(g.partRow.index),
          reason: `Part ${partLabel}: Invalid ${label} "${value}"; use ${values.join(", ")}`
        });
      }
    }
  }

  for (const [version, bucket] of g.versions) {
    const versionIssue = methodVersionIssue(version);
    if (versionIssue) {
      errors.push({ row: rowOf(firstIndexOf(bucket)), reason: versionIssue });
    }

    // An Op No is the operation's order, so it is a number and Op Nos compare
    // by value: "10" and "10.0" name one operation. A re-run can only find an
    // operation it wrote before by that number.
    const opNoIssue = (e: Entry, rowType: string) => {
      const opNo = text(e.record.opNo);
      const order = num(opNo);
      if (!opNo) return `${rowType} row is missing Op No`;
      if (order === undefined || order < 0) {
        return `${rowType} row Op No "${opNo}" must be a number of 0 or more`;
      }
      return null;
    };
    const opNos = new Set<number>();
    for (const e of bucket.bop) {
      const opNo = text(e.record.opNo);
      const issue = opNoIssue(e, "BOP");
      if (issue) {
        errors.push({ row: rowOf(e.index), reason: issue });
        continue;
      }
      const order = num(opNo)!;
      if (opNos.has(order)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Duplicate Op No "${opNo}" for ${partLabel}`
        });
      }
      opNos.add(order);

      // process required + resolvable
      const proc = text(e.record.process).toLowerCase();
      if (!proc) {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: Process is required`
        });
      } else if (lk.processAmbiguous.has(proc)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: Process name is ambiguous`
        });
      } else if (!lk.processMap.has(proc)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: Process "${text(e.record.process)}" not found`
        });
      }

      const wc = text(e.record.workCenter).toLowerCase();
      if (wc) {
        if (lk.workCenterAmbiguous.has(wc)) {
          errors.push({
            row: rowOf(e.index),
            reason: `Op ${opNo}: Work Center name is ambiguous`
          });
        } else if (!lk.workCenterMap.has(wc)) {
          errors.push({
            row: rowOf(e.index),
            reason: `Op ${opNo}: Work Center "${text(e.record.workCenter)}" not found`
          });
        }
      }

      // The Bill of Process editor's rules: in-house operations need setup and
      // labor units, a Process operation also a machine unit, and an
      // Inspection operation an Inspection Plan, which a CSV cannot carry.
      const opType = operationTypeFor(
        e.record,
        lk.processMap.get(proc),
        lk.processById
      );
      if (!oneOf(operationTypes, opType)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: Invalid Operation Type "${opType}"`
        });
      } else if (opType === "Inspection") {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: an Inspection operation needs an Inspection Plan; add it in the app`
        });
      } else if (opType !== "Outside Processing") {
        const missing = [
          !text(e.record.setupUnit) && "Setup",
          !text(e.record.laborUnit) && "Labor",
          opType === "Process" && !text(e.record.machineUnit) && "Machine"
        ].filter(Boolean);
        if (missing.length > 0) {
          errors.push({
            row: rowOf(e.index),
            reason: `Op ${opNo}: ${opType} operations require ${missing.join(", ")} units`
          });
        }
      }
      const operationOrder = text(e.record.operationOrder);
      if (
        operationOrder &&
        !oneOf(enums.methodOperationOrder, operationOrder)
      ) {
        errors.push({
          row: rowOf(e.index),
          reason: `Op ${opNo}: Invalid Operation Order "${operationOrder}"; use ${enums.methodOperationOrder.join(" or ")}`
        });
      }
      for (const [field, label] of [
        ["setupUnit", "Setup Unit"],
        ["laborUnit", "Labor Unit"],
        ["machineUnit", "Machine Unit"]
      ] as const) {
        const unit = text(e.record[field]);
        if (unit && !oneOf(enums.factor, unit)) {
          errors.push({
            row: rowOf(e.index),
            reason: `Op ${opNo}: Invalid ${label} "${unit}"; use ${enums.factor.join(", ")}`
          });
        }
      }
      for (const [field, label] of [
        ["setupTime", "Setup Time"],
        ["laborTime", "Labor Time"],
        ["machineTime", "Machine Time"],
        ["operationMinimumCost", "Minimum Cost"],
        ["operationUnitCost", "Unit Cost"],
        ["operationLeadTime", "Lead Time"]
      ] as const) {
        if (notZeroOrMore(e.record[field])) {
          errors.push({
            row: rowOf(e.index),
            reason: `Op ${opNo}: ${label} must be a number of 0 or more`
          });
        }
      }
    }

    // BOM lines
    for (const e of bucket.bom) {
      const componentId = text(e.record.componentId);
      if (!componentId) {
        errors.push({
          row: rowOf(e.index),
          reason: "BOM row is missing Material ID"
        });
        continue;
      }
      const compKey = key(componentId, text(e.record.componentRevision));
      const compLabel = `${componentId} rev ${text(e.record.componentRevision) || "0"}`;
      // A part this file creates is a Part; anything else must already exist.
      const compType = lk.fileCreatedParts.has(compKey)
        ? "Part"
        : lk.itemMap.get(compKey)?.type;
      if (!compType) {
        errors.push({
          row: rowOf(e.index),
          reason: `Material ${compLabel} not found`
        });
      } else if (compKey === parentKey) {
        errors.push({
          row: rowOf(e.index),
          reason: `Material ${compLabel} is the part itself; an item cannot be added to its own BOM`
        });
      } else if (!(methodItemType as readonly string[]).includes(compType)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Material ${compLabel} is a ${compType}; a BOM line takes a Part, Material or Consumable`
        });
      }
      const quantity = num(e.record.quantity);
      if (quantity === undefined || quantity < 0) {
        errors.push({
          row: rowOf(e.index),
          reason: "BOM row Quantity must be a number of 0 or more"
        });
      }
      const uom = text(e.record.unitOfMeasureCode);
      if (uom && !lk.uomSet.has(uom)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Unit of Measure "${uom}" not found`
        });
      }
    }

    // A STEP / TOOL / PARAM row's Op No may name an operation already on the
    // method, so writeGroup resolves it once the target version is known.
    for (const [rows, rowType] of [
      [bucket.step, "STEP"],
      [bucket.tool, "TOOL"],
      [bucket.param, "PARAM"]
    ] as const) {
      for (const e of rows) {
        const issue = opNoIssue(e, rowType);
        if (issue) errors.push({ row: rowOf(e.index), reason: issue });
      }
    }
    for (const e of bucket.step) {
      if (!text(e.record.stepName)) {
        errors.push({
          row: rowOf(e.index),
          reason: "STEP row is missing Name"
        });
      }
      const stepType = text(e.record.stepType) || "Task";
      if (!(STEP_TYPES as readonly string[]).includes(stepType)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Invalid Step Type "${stepType}"`
        });
      }
      const stepUom = text(e.record.stepUnitOfMeasureCode);
      if (stepType === "Measurement" && !stepUom) {
        errors.push({
          row: rowOf(e.index),
          reason: "Measurement step requires a Step Unit of Measure"
        });
      } else if (stepUom && !lk.uomSet.has(stepUom)) {
        errors.push({
          row: rowOf(e.index),
          reason: `Step Unit of Measure "${stepUom}" not found`
        });
      }
      if (
        stepType === "List" &&
        listValues(e.record.stepListValues).length === 0
      ) {
        errors.push({
          row: rowOf(e.index),
          reason: "List step requires Step List Values"
        });
      }
      const min = num(e.record.stepMinValue);
      const max = num(e.record.stepMaxValue);
      if (
        notZeroOrMore(e.record.stepMinValue) ||
        notZeroOrMore(e.record.stepMaxValue)
      ) {
        errors.push({
          row: rowOf(e.index),
          reason:
            "Step Min Value and Step Max Value must be numbers of 0 or more"
        });
      } else if (min !== undefined && max !== undefined && max < min) {
        errors.push({
          row: rowOf(e.index),
          reason:
            "Step Max Value must be greater than or equal to Step Min Value"
        });
      }
    }
    for (const e of bucket.tool) {
      const toolId = text(e.record.toolId);
      if (!toolId) {
        errors.push({
          row: rowOf(e.index),
          reason: "TOOL row is missing Tool ID"
        });
      } else {
        const toolKey = key(toolId, text(e.record.toolRevision));
        const toolLabel = `${toolId} rev ${text(e.record.toolRevision) || "0"}`;
        const toolType = lk.fileCreatedParts.has(toolKey)
          ? "Part"
          : lk.itemMap.get(toolKey)?.type;
        if (!toolType) {
          errors.push({
            row: rowOf(e.index),
            reason: `Tool ${toolLabel} not found`
          });
        } else if (toolType !== "Tool") {
          errors.push({
            row: rowOf(e.index),
            reason: `Tool ${toolLabel} is a ${toolType}, not a Tool`
          });
        }
      }
      const toolQuantity = num(e.record.toolQuantity);
      if (toolQuantity === undefined || toolQuantity <= 0) {
        errors.push({
          row: rowOf(e.index),
          reason: "TOOL row Quantity must be a number above 0"
        });
      }
    }
    for (const e of bucket.param) {
      if (!text(e.record.paramKey)) {
        errors.push({
          row: rowOf(e.index),
          reason: "PARAM row is missing Key"
        });
      }
      if (!text(e.record.paramValue)) {
        errors.push({
          row: rowOf(e.index),
          reason: "PARAM row is missing Value"
        });
      }
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// append planning (pure)
// ---------------------------------------------------------------------------

type MakeMethodVersion = {
  id: string;
  version: number;
  status: string;
  changeOrderId: string | null;
};

/**
 * The make method version a part's rows go into. Blank: the highest
 * non-archived version, the one being worked on. Explicit: that version. A
 * version that does not exist is created as a Draft.
 */
export function pickMethodImportTarget(
  methods: MakeMethodVersion[],
  version: string
): { method: MakeMethodVersion } | { createVersion: number } {
  if (!version.trim()) {
    const current = methods
      .filter((m) => m.status !== "Archived")
      .sort((a, b) => b.version - a.version)[0];
    if (current) return { method: current };
    const highest = methods.reduce((max, m) => Math.max(max, m.version), 0);
    return { createVersion: highest + 1 };
  }
  const versionNumber = num(version) ?? 1;
  const existing = methods.find((m) => m.version === versionNumber);
  return existing ? { method: existing } : { createVersion: versionNumber };
}

/**
 * Whether the import may write into a make method version, with the same rules
 * and verdict as the BOM and BOP editors: only a Draft is editable, a change
 * notice past engineering locks its Draft, and a released (Production)
 * revision follows release control, which refuses, warns or allows.
 */
export function methodImportLock(args: {
  status: string;
  version: number;
  changeNoticeLock: string | null;
  revisionStatus: string | null;
  releaseControl: ReleaseControl;
}): LockCheck {
  if (args.status !== "Draft") {
    return {
      ok: false,
      warn: false,
      message: `make method version ${args.version} is ${args.status}, and only a Draft version can change. Create a new version, then set Make Method Version to it`
    };
  }
  if (args.changeNoticeLock) {
    return { ok: false, warn: false, message: args.changeNoticeLock };
  }
  return getLockVerdict({
    isLocked: args.revisionStatus === "Production",
    releaseControl: args.releaseControl
  });
}

/**
 * The BOM lines to write onto a version that may already have lines. A line
 * whose material is already on the version is skipped. The rest are ordered
 * after the highest existing line, as the editor's add button does. Lines
 * repeated inside the file are all written.
 */
export function planMaterialAppend(args: {
  lines: Array<{ index: number; itemId: string }>;
  existing: Array<{ itemId: string; order: number }>;
}): { insert: Array<{ index: number; order: number }>; skipped: number[] } {
  const onMethod = new Set(args.existing.map((m) => m.itemId));
  let order = args.existing.reduce(
    (max, m) => Math.max(max, Number(m.order)),
    0
  );
  const insert: Array<{ index: number; order: number }> = [];
  const skipped: number[] = [];
  for (const line of args.lines) {
    if (onMethod.has(line.itemId)) {
      skipped.push(line.index);
      continue;
    }
    order++;
    insert.push({ index: line.index, order });
  }
  return { insert, skipped };
}

/** An Op No as one key per number: "10", "10.0" and "010" are the same. */
export const opKey = (opNo: string): string => {
  const order = num(opNo);
  return order === undefined ? opNo : String(order);
};

/**
 * How a version's BOP rows and the STEP / TOOL / PARAM rows that reference
 * them map onto the operations already on it. An Op No is the operation's
 * order. An Op No equal to an existing operation's order names that
 * operation: its BOP row is skipped and its children attach to it. Any other
 * BOP row is a new operation at that order. An Op No that is not a number is
 * refused: nothing could find the operation again on a re-run.
 * `existingIdByOpNo` is keyed by `opKey`.
 */
export function planOperationAppend(args: {
  bop: Array<{ index: number; opNo: string }>;
  children: Array<{
    index: number;
    opNo: string;
    rowType: "STEP" | "TOOL" | "PARAM";
  }>;
  existing: Array<{ id: string; order: number }>;
  partLabel: string;
}): {
  insert: Array<{ index: number; opNo: string; order: number }>;
  skipped: Array<{ index: number; opNo: string }>;
  existingIdByOpNo: Map<string, string>;
  errors: RowIssue[];
} {
  const idsByOrder = new Map<number, string[]>();
  for (const op of args.existing) {
    const ids = idsByOrder.get(Number(op.order)) ?? [];
    ids.push(op.id);
    idsByOrder.set(Number(op.order), ids);
  }
  const ambiguous = (index: number, opNo: string, count: number) => ({
    row: rowOf(index),
    reason: `Op No "${opNo}" matches ${count} operations on ${args.partLabel}`
  });
  const notANumber = (index: number, opNo: string) => ({
    row: rowOf(index),
    reason: `Op No "${opNo}" must be a number`
  });

  const insert: Array<{ index: number; opNo: string; order: number }> = [];
  const skipped: Array<{ index: number; opNo: string }> = [];
  const existingIdByOpNo = new Map<string, string>();
  const errors: RowIssue[] = [];

  for (const { index, opNo } of args.bop) {
    const order = num(opNo);
    if (order === undefined) {
      errors.push(notANumber(index, opNo));
      continue;
    }
    const ids = idsByOrder.get(order) ?? [];
    if (ids.length > 1) {
      errors.push(ambiguous(index, opNo, ids.length));
    } else if (ids.length === 1) {
      skipped.push({ index, opNo });
      existingIdByOpNo.set(opKey(opNo), ids[0]!);
    } else {
      insert.push({ index, opNo, order });
    }
  }

  const fileOrders = new Set(args.bop.map((b) => num(b.opNo)));
  for (const { index, opNo, rowType } of args.children) {
    const order = num(opNo);
    if (order === undefined) {
      errors.push(notANumber(index, opNo));
      continue;
    }
    if (fileOrders.has(order)) continue;
    const ids = idsByOrder.get(order) ?? [];
    if (ids.length > 1) {
      errors.push(ambiguous(index, opNo, ids.length));
    } else if (ids.length === 1) {
      existingIdByOpNo.set(opKey(opNo), ids[0]!);
    } else {
      errors.push({
        row: rowOf(index),
        reason: `${rowType} references unknown Op No "${opNo}"`
      });
    }
  }

  return { insert, skipped, existingIdByOpNo, errors };
}

// ---------------------------------------------------------------------------
// write (one transaction per part group → atomic per part, ADR-0001)
// ---------------------------------------------------------------------------

async function writeGroup(
  db: Kysely<KyselyDatabase>,
  g: Group,
  ctx: {
    companyId: string;
    userId: string;
    itemMap: Map<string, ItemInfo>;
    processMap: Map<string, string>;
    processById: Map<string, ProcessInfo>;
    workCenterMap: Map<string, string>;
    supplierMap: Map<string, string>;
    releaseControl: ReleaseControl;
    changeNoticeLocks: Map<string, string | null>;
  }
): Promise<{
  added: MethodRowsAdded;
  skipped: RowIssue[];
  warnings: string[];
  createdPart: boolean;
}> {
  const { companyId, userId } = ctx;
  const now = () => datetime.timestamp();
  const partLabel = `${g.readableId} rev ${g.revision}`;

  return await db.transaction().execute(async (trx) => {
    const added = noMethodRowsAdded();
    const skipped: RowIssue[] = [];
    const issues: RowIssue[] = [];
    const warnings = new Set<string>();

    // Resolve (or create) the parent item.
    let parentItemId: string;
    let revisionStatus: string | null;
    let createdPart = false;
    if (g.partRow) {
      const r = g.partRow.record;
      const inserted = await trx
        .insertInto("item")
        .values([
          {
            readableId: g.readableId,
            revision: g.revision || "0",
            name: text(r.name) || g.readableId,
            mpn: text(r.mpn) || undefined,
            type: "Part",
            companyId,
            active: text(r.active).toLowerCase() !== "false",
            replenishmentSystem:
              oneOf(
                enums.itemReplenishmentSystem,
                text(r.replenishmentSystem)
              ) ?? "Buy and Make",
            defaultMethodType: oneOf(
              enums.methodType,
              text(r.defaultMethodType)
            ),
            itemTrackingType:
              oneOf(enums.itemTrackingType, text(r.itemTrackingType)) ??
              "Inventory",
            unitOfMeasureCode: text(r.unitOfMeasureCode) || "EA",
            createdAt: now(),
            createdBy: userId
          }
        ])
        // Re-running the same file upserts the item rather than duplicating it.
        .onConflict((oc) =>
          oc.constraint("item_unique").doUpdateSet({
            updatedAt: now(),
            updatedBy: userId
          })
        )
        // xmax is 0 on a row this statement inserted, not on one it updated.
        .returning([
          "id",
          "revisionStatus",
          sql<boolean>`xmax = 0`.as("created")
        ])
        .execute();
      parentItemId = inserted[0]!.id;
      revisionStatus = inserted[0]!.revisionStatus ?? null;
      createdPart = inserted[0]!.created;
      if (!createdPart) {
        // The upsert keeps the existing part's fields, so the row writes
        // nothing; its BOM and BOP rows still apply.
        skipped.push({
          row: rowOf(g.partRow.index),
          reason: `Part ${partLabel} already exists; its PART row changes nothing`
        });
      }

      // The makeMethod Draft v1 is created by the AFTER INSERT trigger on item.
      // The part row links to the item by readableId (part.id = item.readableId).
      await trx
        .insertInto("part")
        .values([
          {
            id: g.readableId,
            companyId,
            approved: true,
            createdAt: now(),
            createdBy: userId
          }
        ])
        .onConflict((oc) => oc.columns(["id", "companyId"]).doNothing())
        .execute();
    } else {
      const parent = ctx.itemMap.get(key(g.readableId, g.revision))!;
      parentItemId = parent.id;
      revisionStatus = parent.revisionStatus;
    }

    // Imports of one part run one at a time from here, so a second import
    // reads the version the first created instead of creating it again.
    // NO KEY UPDATE leaves rows that reference the item (jobs, quote lines,
    // other BOMs) free to be written meanwhile.
    await trx
      .selectFrom("item")
      .select("id")
      .where("id", "=", parentItemId)
      .where("companyId", "=", companyId)
      .forNoKeyUpdate()
      .execute();

    // Every version is locked now, in the order an activation locks them: a
    // file that writes two versions would otherwise take them one at a time
    // and deadlock with an activation holding the second.
    const methods: MakeMethodVersion[] =
      g.versions.size === 0
        ? []
        : (
            await lockItemMakeMethods(trx, {
              itemIds: [parentItemId],
              companyId
            })
          ).map((m) => ({
            id: m.id,
            version: Number(m.version),
            status: m.status,
            changeOrderId: m.changeOrderId
          }));
    // Versions this file creates. A blank version still resolves against the
    // versions that existed before the import, whatever the row order.
    const createdIds = new Map<number, string>();

    for (const [version, bucket] of g.versions) {
      const target = pickMethodImportTarget(methods, version);
      const methodVersion =
        "method" in target ? target.method.version : target.createVersion;
      let makeMethodId =
        "method" in target ? target.method.id : createdIds.get(methodVersion);
      if (!makeMethodId) {
        makeMethodId = await insertDraftMakeMethod(
          trx,
          parentItemId,
          methodVersion,
          companyId,
          userId
        );
        createdIds.set(methodVersion, makeMethodId);
      }

      // Imports into one version run one at a time: a second import waits
      // here, then reads what the first wrote and skips it. The refusal reads
      // the locked row, so it sees an editor that activated the Draft or
      // linked it to a change notice after the read above. A refused part
      // rolls back, with any version created for it. NO KEY UPDATE leaves
      // BOM lines elsewhere that point at this method free to be written.
      const locked = await trx
        .selectFrom("makeMethod")
        .select(["status", "changeOrderId"])
        .where("id", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .forNoKeyUpdate()
        .executeTakeFirst();
      const lock: LockCheck = locked
        ? methodImportLock({
            status: locked.status,
            version: methodVersion,
            changeNoticeLock: locked.changeOrderId
              ? changeNoticeLockOf(ctx.changeNoticeLocks, locked.changeOrderId)
              : null,
            revisionStatus,
            releaseControl: ctx.releaseControl
          })
        : {
            ok: false,
            warn: false,
            message: `make method version ${methodVersion} was deleted while the import ran. Run the import again`
          };
      if (!lock.ok) {
        issues.push({
          row: rowOf(firstIndexOf(bucket)),
          reason: `Part ${partLabel}: ${lock.message}`
        });
        continue;
      }
      const addedBefore = totalMethodRows(added);

      // The import appends to the routing and the bill of materials. A
      // correction's operations and materials share these tables (with
      // their own Op Nos from 1) and are not part of either.
      const existingMaterials = await trx
        .selectFrom("methodMaterial")
        .select(["itemId", "order"])
        .where("makeMethodId", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .where("methodCorrectionId", "is", null)
        .execute();
      const existingOperations = await trx
        .selectFrom("methodOperation")
        .select(["id", "order"])
        .where("makeMethodId", "=", makeMethodId)
        .where("companyId", "=", companyId)
        .where("methodCorrectionId", "is", null)
        .execute();

      const opPlan = planOperationAppend({
        bop: bucket.bop.map((e) => ({
          index: e.index,
          opNo: text(e.record.opNo)
        })),
        children: [
          ...bucket.step.map((e) => ({
            index: e.index,
            opNo: text(e.record.opNo),
            rowType: "STEP" as const
          })),
          ...bucket.tool.map((e) => ({
            index: e.index,
            opNo: text(e.record.opNo),
            rowType: "TOOL" as const
          })),
          ...bucket.param.map((e) => ({
            index: e.index,
            opNo: text(e.record.opNo),
            rowType: "PARAM" as const
          }))
        ],
        existing: existingOperations.map((op) => ({
          id: op.id,
          order: Number(op.order)
        })),
        partLabel
      });
      if (opPlan.errors.length > 0) {
        issues.push(...opPlan.errors);
        continue;
      }

      // --- materials (BOM), in file row order after the existing lines ---
      const components = new Map<number, ItemInfo>();
      for (const e of bucket.bom) {
        components.set(
          e.index,
          await resolveItem(
            trx,
            companyId,
            text(e.record.componentId),
            text(e.record.componentRevision),
            ctx.itemMap
          )
        );
      }
      const materialPlan = planMaterialAppend({
        lines: bucket.bom.map((e) => ({
          index: e.index,
          itemId: components.get(e.index)!.id
        })),
        existing: existingMaterials.map((m) => ({
          itemId: m.itemId,
          order: Number(m.order)
        }))
      });
      const bomByIndex = new Map(bucket.bom.map((e) => [e.index, e.record]));
      for (const index of materialPlan.skipped) {
        const r = bomByIndex.get(index)!;
        skipped.push({
          row: rowOf(index),
          reason: `Material ${text(r.componentId)} rev ${text(r.componentRevision) || "0"} is already on the BOM of ${partLabel}; skipped`
        });
      }
      const insertedComponents = materialPlan.insert.map(({ index }) =>
        components.get(index)!
      );
      const makeMethodIdByItem = await currentMakeMethodIds(
        trx,
        insertedComponents
          .filter((c) => c.defaultMethodType === "Make to Order")
          .map((c) => c.id),
        companyId
      );
      const storageUnitIdsByItem = await seedStorageUnitIdsByItem(
        trx,
        insertedComponents.map((c) => c.id),
        companyId
      );
      const materialRows = materialPlan.insert.map(({ index, order }) => {
        const r = bomByIndex.get(index)!;
        const component = components.get(index)!;
        const methodType = component.defaultMethodType ?? "Pull from Inventory";
        const sourcingType = component.sourcingType ?? "Specified";
        const materialMakeMethodId =
          methodType === "Make to Order"
            ? (makeMethodIdByItem.get(component.id) ?? null)
            : null;
        const storageUnitIds = storageUnitIdsByItem.get(component.id) ?? {};
        return {
          makeMethodId,
          itemId: component.id,
          itemType: component.type,
          methodType,
          sourcingType,
          materialMakeMethodId,
          quantity: num(r.quantity) ?? 1,
          // The BOM editor starts a line in the material's own unit.
          unitOfMeasureCode:
            text(r.unitOfMeasureCode) || component.unitOfMeasureCode || "EA",
          order,
          kit: bool(r.kit),
          storageUnitIds,
          customFields: {},
          companyId,
          createdBy: userId,
          createdAt: now()
        };
      });
      await inChunks(materialRows, (rows) =>
        trx.insertInto("methodMaterial").values(rows).execute()
      );
      added.materials += materialRows.length;

      // --- operations (BOP), keyed by Op No ---
      const opIdByNo = new Map(opPlan.existingIdByOpNo);
      for (const { opNo, index } of opPlan.skipped) {
        skipped.push({
          row: rowOf(index),
          reason: `Op ${opNo} already exists on ${partLabel}; skipped`
        });
      }
      const bopByIndex = new Map(bucket.bop.map((e) => [e.index, e.record]));
      const operationRows: {
        opNo: string;
        row: Omit<Insertable<KyselyDatabase["methodOperation"]>, "id">;
      }[] = [];
      for (const { index, opNo, order } of opPlan.insert) {
        const r = bopByIndex.get(index)!;
        const processId = ctx.processMap.get(text(r.process).toLowerCase())!;
        const opType = operationTypeFor(r, processId, ctx.processById);
        const workCenterId = text(r.workCenter)
          ? ctx.workCenterMap.get(text(r.workCenter).toLowerCase())
          : undefined;

        let operationSupplierProcessId: string | undefined;
        if (opType === "Outside Processing" && text(r.supplier)) {
          operationSupplierProcessId = await resolveSupplierProcess(
            trx,
            companyId,
            ctx.supplierMap.get(text(r.supplier).toLowerCase()),
            processId
          );
        }

        operationRows.push({
          opNo,
          row: {
            makeMethodId,
            order,
            operationOrder:
              oneOf(enums.methodOperationOrder, text(r.operationOrder)) ??
              "After Previous",
            operationType: oneOf(operationTypes, opType),
            processId,
            workCenterId,
            // The editor names a new operation after its process.
            description:
              text(r.operationDescription) ||
              ctx.processById.get(processId)?.name ||
              "",
            setupUnit: oneOf(enums.factor, text(r.setupUnit)),
            setupTime: num(r.setupTime) ?? 0,
            laborUnit: oneOf(enums.factor, text(r.laborUnit)),
            laborTime: num(r.laborTime) ?? 0,
            machineUnit: oneOf(enums.factor, text(r.machineUnit)),
            machineTime: num(r.machineTime) ?? 0,
            operationSupplierProcessId,
            operationMinimumCost: num(r.operationMinimumCost),
            operationUnitCost: num(r.operationUnitCost),
            operationLeadTime: num(r.operationLeadTime),
            workInstruction: {},
            customFields: {},
            companyId,
            createdBy: userId,
            createdAt: now()
          }
        });
      }
      // The ids are drawn first: RETURNING carries no promise of order, and
      // the steps, tools and parameters below need each operation's id.
      for (const chunk of chunked(operationRows)) {
        const ids = await newIds(trx, "mop", chunk.length);
        await trx
          .insertInto("methodOperation")
          .values(chunk.map((o, i) => ({ ...o.row, id: ids[i]! })))
          .execute();
        for (const [i, o] of chunk.entries()) {
          opIdByNo.set(opKey(o.opNo), ids[i]!);
        }
      }
      added.operations += operationRows.length;

      // --- steps / tools / parameters per operation ---
      // An existing operation keeps what it has: a step with the same name, a
      // tool with the same item and a parameter with the same key are skipped.
      const children = await loadOperationChildren(
        trx,
        companyId,
        [...new Set(opPlan.existingIdByOpNo.values())],
        bucket
      );

      const sortByOp = new Map(children.maxStepSortOrder);
      const stepRows: Insertable<KyselyDatabase["methodOperationStep"]>[] = [];
      for (const e of bucket.step) {
        const r = e.record;
        const opNo = text(r.opNo);
        const operationId = opIdByNo.get(opKey(opNo))!;
        const name = text(r.stepName);
        if (children.stepNames.get(operationId)?.has(name)) {
          skipped.push({
            row: rowOf(e.index),
            reason: `Op ${opNo} on ${partLabel} already has a step named "${name}"; skipped`
          });
          continue;
        }
        const sortOrder = (sortByOp.get(operationId) ?? 0) + 1;
        sortByOp.set(operationId, sortOrder);
        const stepType = text(r.stepType) || "Task";
        if (!isStepType(stepType)) {
          throw new MethodImportRefused([
            { row: rowOf(e.index), reason: `Invalid Step Type "${stepType}"` }
          ]);
        }
        stepRows.push({
          operationId,
          name,
          description: stepDescription(text(r.stepDescription)),
          type: stepType,
          required: bool(r.stepRequired),
          sortOrder,
          unitOfMeasureCode:
            stepType === "Measurement"
              ? text(r.stepUnitOfMeasureCode) || undefined
              : undefined,
          minValue: num(r.stepMinValue),
          maxValue: num(r.stepMaxValue),
          listValues:
            stepType === "List" ? listValues(r.stepListValues) : undefined,
          companyId,
          createdBy: userId,
          createdAt: now()
        });
      }
      await inChunks(stepRows, (rows) =>
        trx.insertInto("methodOperationStep").values(rows).execute()
      );
      added.steps += stepRows.length;

      const toolRows: Insertable<KyselyDatabase["methodOperationTool"]>[] = [];
      for (const e of bucket.tool) {
        const r = e.record;
        const opNo = text(r.opNo);
        const operationId = opIdByNo.get(opKey(opNo))!;
        const tool = await resolveItem(
          trx,
          companyId,
          text(r.toolId),
          text(r.toolRevision),
          ctx.itemMap
        );
        if (children.toolIds.get(operationId)?.has(tool.id)) {
          skipped.push({
            row: rowOf(e.index),
            reason: `Op ${opNo} on ${partLabel} already has tool ${text(r.toolId)} rev ${text(r.toolRevision) || "0"}; skipped`
          });
          continue;
        }
        toolRows.push({
          operationId,
          toolId: tool.id,
          quantity: num(r.toolQuantity) ?? 1,
          companyId,
          createdBy: userId,
          createdAt: now()
        });
      }
      await inChunks(toolRows, (rows) =>
        trx.insertInto("methodOperationTool").values(rows).execute()
      );
      added.tools += toolRows.length;

      const paramRows: Insertable<
        KyselyDatabase["methodOperationParameter"]
      >[] = [];
      for (const e of bucket.param) {
        const r = e.record;
        const opNo = text(r.opNo);
        const operationId = opIdByNo.get(opKey(opNo))!;
        const paramKey = text(r.paramKey);
        if (children.paramKeys.get(operationId)?.has(paramKey)) {
          skipped.push({
            row: rowOf(e.index),
            reason: `Op ${opNo} on ${partLabel} already has parameter "${paramKey}"; skipped`
          });
          continue;
        }
        paramRows.push({
          operationId,
          key: paramKey,
          value: text(r.paramValue),
          companyId,
          createdBy: userId,
          createdAt: now()
        });
      }
      await inChunks(paramRows, (rows) =>
        trx.insertInto("methodOperationParameter").values(rows).execute()
      );
      added.parameters += paramRows.length;

      // The editors write into a released revision under release control
      // "warn" and say so; the import says so for each part it wrote into.
      if (lock.warn && totalMethodRows(added) > addedBefore) {
        warnings.add(`Part ${partLabel}: ${lock.message}`);
      }
    }

    if (issues.length > 0) throw new MethodImportRefused(issues);
    return { added, skipped, warnings: [...warnings], createdPart };
  });
}

// ---------------------------------------------------------------------------
// transaction-scoped resolution helpers
// ---------------------------------------------------------------------------

// The row a version's refusal is reported on: the first of its rows.
function firstIndexOf(bucket: VersionBucket): number {
  return Math.min(
    ...[
      ...bucket.bom,
      ...bucket.bop,
      ...bucket.step,
      ...bucket.tool,
      ...bucket.param
    ].map((e) => e.index)
  );
}

// Resolve an item id by readableId + revision. Falls back to a DB lookup for a
// part created earlier in this same file (not present in the prefetched map).
async function resolveItem(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  readableId: string,
  revision: string,
  itemMap: Map<string, ItemInfo>
): Promise<ItemInfo> {
  const k = key(readableId, revision);
  const cached = itemMap.get(k);
  if (cached) return cached;

  const row = await trx
    .selectFrom("item")
    .select([
      "id",
      "type",
      "defaultMethodType",
      "sourcingType",
      "revisionStatus",
      "unitOfMeasureCode"
    ])
    .where("companyId", "=", companyId)
    .where("readableId", "=", readableId)
    .where("revision", "=", revision || "0")
    .limit(1)
    .executeTakeFirst();
  if (!row) {
    throw new Error(`Item ${readableId} rev ${revision || "0"} not found`);
  }
  const info: ItemInfo = {
    id: row.id,
    type: row.type,
    defaultMethodType: row.defaultMethodType ?? null,
    sourcingType: row.sourcingType ?? null,
    revisionStatus: row.revisionStatus ?? null,
    unitOfMeasureCode: row.unitOfMeasureCode ?? null
  };
  itemMap.set(k, info);
  return info;
}

// The part's current (active, else highest non-archived) make method id —
// mirrors the activeMakeMethods view ranking.
/** Each item's current make method: the Active one, else the newest
 *  version that is not Archived. An item with none is absent. */
async function currentMakeMethodIds(
  trx: Transaction<KyselyDatabase>,
  itemIds: string[],
  companyId: string
): Promise<Map<string, string>> {
  const current = new Map<string, string>();
  if (itemIds.length === 0) return current;
  const rows = await trx
    .selectFrom("makeMethod")
    .select(["id", "itemId", "version", "status"])
    .where(
      "itemId",
      "in",
      pluckUnique(itemIds, (id) => id)
    )
    .where("companyId", "=", companyId)
    .where("status", "!=", "Archived")
    .execute();
  rows.sort((a, b) => {
    const aActive = a.status === "Active" ? 0 : 1;
    const bActive = b.status === "Active" ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return Number(b.version) - Number(a.version);
  });
  for (const row of rows) {
    if (!current.has(row.itemId)) current.set(row.itemId, row.id);
  }
  return current;
}

// Why each change notice that owns a Draft of these items locks it, or null:
// the check checkRevisionLock runs before every BOM and BOP write.
async function loadChangeNoticeLocks(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  itemIds: string[]
): Promise<Map<string, string | null>> {
  if (itemIds.length === 0) return new Map();
  const notices = await db
    .selectFrom("makeMethod")
    .innerJoin("changeOrder", "changeOrder.id", "makeMethod.changeOrderId")
    .select(["changeOrder.id", "changeOrder.status"])
    .distinct()
    .where("makeMethod.itemId", "in", itemIds)
    .where("makeMethod.companyId", "=", companyId)
    .where("changeOrder.companyId", "=", companyId)
    .execute();
  return getChangeNoticeEngineeringLocks(companyId, notices);
}

function noMethodRowsAdded(): MethodRowsAdded {
  return { materials: 0, operations: 0, steps: 0, tools: 0, parameters: 0 };
}

const totalMethodRows = (added: MethodRowsAdded) =>
  Object.values(added).reduce((sum, n) => sum + n, 0);

function addMethodRows(total: MethodRowsAdded, part: MethodRowsAdded) {
  for (const kind of Object.keys(total) as Array<keyof MethodRowsAdded>) {
    total[kind] += part[kind];
  }
}

// A Draft whose change notice was not read before the import (it was linked
// while the import ran) is refused rather than written unchecked.
function changeNoticeLockOf(
  locks: Map<string, string | null>,
  changeOrderId: string
): string | null {
  return locks.has(changeOrderId)
    ? (locks.get(changeOrderId) ?? null)
    : "its change notice changed while the import ran. Run the import again";
}

// A new Draft version of the part's make method; never auto-activated.
async function insertDraftMakeMethod(
  trx: Transaction<KyselyDatabase>,
  itemId: string,
  version: number,
  companyId: string,
  userId: string
): Promise<string> {
  const inserted = await trx
    .insertInto("makeMethod")
    .values([
      {
        itemId,
        companyId,
        version,
        status: "Draft",
        createdBy: userId,
        createdAt: datetime.timestamp()
      }
    ])
    .returning(["id"])
    .execute();
  return inserted[0]!.id;
}

type OperationChildren = {
  stepNames: Map<string, Set<string>>;
  maxStepSortOrder: Map<string, number>;
  toolIds: Map<string, Set<string>>;
  paramKeys: Map<string, Set<string>>;
};

// What the existing operations a file's rows attach to already hold. Only the
// child tables the file has rows for are read.
async function loadOperationChildren(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  operationIds: string[],
  bucket: VersionBucket
): Promise<OperationChildren> {
  const children: OperationChildren = {
    stepNames: new Map(),
    maxStepSortOrder: new Map(),
    toolIds: new Map(),
    paramKeys: new Map()
  };
  if (operationIds.length === 0) return children;

  const add = (map: Map<string, Set<string>>, id: string, value: string) => {
    const values = map.get(id) ?? new Set<string>();
    values.add(value);
    map.set(id, values);
  };

  if (bucket.step.length > 0) {
    const steps = await trx
      .selectFrom("methodOperationStep")
      .select(["operationId", "name", "sortOrder"])
      .where("operationId", "in", operationIds)
      .where("companyId", "=", companyId)
      .execute();
    for (const step of steps) {
      add(children.stepNames, step.operationId, step.name.trim());
      children.maxStepSortOrder.set(
        step.operationId,
        Math.max(
          children.maxStepSortOrder.get(step.operationId) ?? 0,
          Number(step.sortOrder)
        )
      );
    }
  }
  if (bucket.tool.length > 0) {
    const tools = await trx
      .selectFrom("methodOperationTool")
      .select(["operationId", "toolId"])
      .where("operationId", "in", operationIds)
      .where("companyId", "=", companyId)
      .execute();
    for (const tool of tools)
      add(children.toolIds, tool.operationId, tool.toolId);
  }
  if (bucket.param.length > 0) {
    const params = await trx
      .selectFrom("methodOperationParameter")
      .select(["operationId", "key"])
      .where("operationId", "in", operationIds)
      .where("companyId", "=", companyId)
      .execute();
    for (const param of params) {
      add(children.paramKeys, param.operationId, param.key.trim());
    }
  }
  return children;
}

// Seed storageUnitIds from the component's pickMethod default bins (mirrors
// resolveMethodMaterialStorageUnitIds in items.service.ts).
async function seedStorageUnitIdsByItem(
  trx: Transaction<KyselyDatabase>,
  itemIds: string[],
  companyId: string
): Promise<Map<string, Record<string, string>>> {
  const byItem = new Map<string, Record<string, string>>();
  if (itemIds.length === 0) return byItem;
  // A non-nettable (quarantine) default is not seeded: the line would then
  // name it, and jobs would consume quarantined stock as named.
  const rows = await trx
    .selectFrom("pickMethod")
    .innerJoin("storageUnit", (join) =>
      join
        .onRef("storageUnit.id", "=", "pickMethod.defaultStorageUnitId")
        .onRef("storageUnit.companyId", "=", "pickMethod.companyId")
    )
    .select([
      "pickMethod.itemId",
      "pickMethod.locationId",
      "pickMethod.defaultStorageUnitId"
    ])
    .where(
      "pickMethod.itemId",
      "in",
      pluckUnique(itemIds, (id) => id)
    )
    .where("pickMethod.companyId", "=", companyId)
    .where("storageUnit.effectiveNettable", "=", true)
    .execute();
  for (const row of rows) {
    const current = byItem.get(row.itemId) ?? {};
    if (
      row.locationId &&
      row.defaultStorageUnitId &&
      !current[row.locationId]
    ) {
      current[row.locationId] = row.defaultStorageUnitId;
    }
    byItem.set(row.itemId, current);
  }
  return byItem;
}

// Optional supplier-process link for an Outside Processing operation (by supplier + process).
async function resolveSupplierProcess(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  supplierId: string | undefined,
  processId: string
): Promise<string | undefined> {
  if (!supplierId) return undefined;
  const row = await trx
    .selectFrom("supplierProcess")
    .select(["id"])
    .where("companyId", "=", companyId)
    .where("supplierId", "=", supplierId)
    .where("processId", "=", processId)
    .limit(1)
    .executeTakeFirst();
  return row?.id;
}
export async function importStockQuantities(
  db: Kysely<KyselyDatabase>,
  args: {
    table: StockImportTable;
    mappedRecords: Rec[];
    companyId: string;
    userId: string;
    summary: Summary;
  }
): Promise<void> {
  const { table, mappedRecords, companyId, userId, summary } = args;
  const isTracked = table !== "inventoryQuantity";

  // 1. preload lookups ------------------------------------------------------
  const readableIds = [
    ...new Set(mappedRecords.map((r) => text(r.readableId)).filter(Boolean))
  ];
  const items =
    readableIds.length > 0
      ? await db
          .selectFrom("item")
          .select([
            "id",
            "readableId",
            "revision",
            "readableIdWithRevision",
            "itemTrackingType",
            "replenishmentSystem",
            "type"
          ])
          .where("companyId", "=", companyId)
          .where("readableId", "in", readableIds)
          .orderBy("type")
          .orderBy("id")
          .execute()
      : [];

  const itemIds = items.map((i) => i.id);
  const [itemCosts, shelfLives] =
    itemIds.length > 0
      ? await Promise.all([
          db
            .selectFrom("itemCost")
            .select([
              "itemId",
              "costingMethod",
              "unitCost",
              "standardCost",
              "itemPostingGroupId"
            ])
            .where("companyId", "=", companyId)
            .where("itemId", "in", itemIds)
            .execute(),
          isTracked
            ? db
                .selectFrom("itemShelfLife")
                .select(["itemId", "mode", "days"])
                .where("companyId", "=", companyId)
                .where("itemId", "in", itemIds)
                .execute()
            : Promise.resolve([])
        ])
      : [[], []];
  const itemCostByItem = new Map(itemCosts.map((c) => [c.itemId, c]));
  const shelfLifeByItem = new Map(shelfLives.map((s) => [s.itemId, s]));

  // readableId + revision → item; ties broken in `buildStockItemMap`. The
  // query order (type, id) makes the fallback pick deterministic.
  const itemMap = buildStockItemMap(
    table,
    items.map((i) => ({
      id: i.id,
      readableId: i.readableId,
      revision: i.revision,
      itemTrackingType: i.itemTrackingType,
      hasItemCost: itemCostByItem.has(i.id)
    }))
  );
  const itemById = new Map(items.map((i) => [i.id, i]));

  const locations = await db
    .selectFrom("location")
    .select(["id"])
    .where("companyId", "=", companyId)
    .execute();
  const locationIds = new Set(locations.map((l) => l.id));

  const referencedLocationIds = [
    ...new Set(
      mappedRecords
        .map((r) => text(r.locationId))
        .filter((l) => l !== "" && locationIds.has(l))
    )
  ];
  const storageUnits =
    referencedLocationIds.length > 0
      ? await db
          .selectFrom("storageUnit")
          .select(["id", "name", "locationId"])
          .where("companyId", "=", companyId)
          .where("locationId", "in", referencedLocationIds)
          // Only active units, as the single-record adjustment offers
          // (getStorageUnitsListForLocation); an inactive name falls through
          // to the "not found in this location" row error.
          .where("active", "=", true)
          .execute()
      : [];
  const storageUnitMap = new Map<string, string>();
  for (const u of storageUnits) {
    storageUnitMap.set(storageUnitKey(u.locationId, u.name), u.id);
  }

  // Existing batch / serial numbers on the referenced items, any status.
  const existingTrackedKeys = new Set<string>();
  if (isTracked && itemIds.length > 0) {
    const numberField =
      table === "serialQuantity" ? "serialNumber" : "batchNumber";
    const numbers = [
      ...new Set(mappedRecords.map((r) => text(r[numberField])).filter(Boolean))
    ];
    if (numbers.length > 0) {
      const existing = await db
        .selectFrom("trackedEntity")
        .select(["itemId", "readableId"])
        .where("companyId", "=", companyId)
        .where("itemId", "in", itemIds)
        .where("readableId", "in", numbers)
        .execute();
      for (const e of existing) {
        if (e.itemId && e.readableId) {
          existingTrackedKeys.add(trackedKey(e.itemId, e.readableId));
        }
      }
    }
  }

  // 2. classify -------------------------------------------------------------
  const seenTrackedKeys = new Set<string>();
  const planned: StockRowResolved[] = [];
  for (const [rowIndex, record] of mappedRecords.entries()) {
    const decision = classifyStockRow({
      table,
      record,
      itemMap,
      locationIds,
      storageUnitMap,
      existingTrackedKeys,
      seenTrackedKeys
    });
    if (decision.action === "skip") {
      (decision.category === "error" ? summary.errors : summary.skipped).push({
        row: rowIndex,
        reason: decision.reason
      });
      continue;
    }
    // Claim the dedup slot only once the row is valid, so a rejected row never
    // blocks a later legitimate row with the same number.
    if (decision.row.trackedKey) seenTrackedKeys.add(decision.row.trackedKey);
    planned.push(decision.row);
  }

  importCsvTableLogger.info("Planned the stock quantity import", {
    table,
    trackingType: STOCK_IMPORT_TRACKING_TYPE[table],
    totalRecords: mappedRecords.length,
    planned: planned.length,
    skipped: summary.skipped.length,
    errors: summary.errors.length
  });

  if (planned.length === 0) return;

  // 3. accounting context — resolved BEFORE the transaction, as
  // post-inventory-adjustment / post-inventory-count do (REST hops
  // mid-transaction park the size-1 pool in idle-in-transaction).
  // The journal is Provisional before the company's accounting cutover and
  // Posted after it. Read here to decide whether to resolve a period, and
  // again inside the transaction. A Provisional journal has no period.
  // Journal lines get the group's Item / ItemPostingGroup / Location tags.
  const { timeZone, postingStatus, accountDefaults, dimensions } =
    await readPostingContext(db, companyId, [
      "Item",
      "ItemPostingGroup",
      "Location"
    ]);
  const today = datetime.today(timeZone).toString();
  const nowIso = datetime.timestamp();
  const accountingPeriodId =
    postingStatus === "Posted"
      ? await getCurrentAccountingPeriod(companyId, db, today)
      : null;
  const dimensionMap: Record<string, string> = {};
  for (const dim of dimensions) dimensionMap[dim.entityType] = dim.id;

  const accounting = {
    accountingPeriodId,
    accountDefaults: {
      rawMaterialsAccount: accountDefaults.rawMaterialsAccount,
      finishedGoodsAccount: accountDefaults.finishedGoodsAccount,
      inventoryAdjustmentVarianceAccount:
        accountDefaults.inventoryAdjustmentVarianceAccount
    },
    description: "Inventory Adjustment — CSV import",
    userId,
    dimensions: dimensionMap
  };

  // Fixed Duration shelf-life fallback for a new tracked entity with no typed
  // expiry — same rule as post-inventory-adjustment's
  // resolveExpirationForNewEntity. Other modes stay NULL.
  const resolveExpiration = (row: StockRowResolved): string | null => {
    if (row.expirationDate) return row.expirationDate;
    const shelfLife = shelfLifeByItem.get(row.itemId);
    if (shelfLife?.mode === "Fixed Duration" && shelfLife.days) {
      return parseDate(today)
        .add({ days: Number(shelfLife.days) })
        .toString();
    }
    return null;
  };

  // 4. write — whole file in one transaction --------------------------------
  // Everything is planned in memory first, then written table by table in bulk.
  // The rows are byte-for-byte what `bookAdjustment` writes per movement
  // because every one of them — item ledger, cost layer, journal line,
  // journal line dimension — comes out of the builders in
  // `../lib/plan-adjustment.ts` that `bookAdjustment` itself calls, and the
  // cost layers are valued by replaying the per-row read (see
  // `planIncreaseUnitCosts`). Nothing here re-derives a field.
  await db.transaction().execute(async (trx) => {
    await assertPostingStatusUnchanged(trx, companyId, postingStatus);

    // A tracked entity's id is ours to choose, so the ledger rows can name it
    // before anything is inserted.
    const trackedEntityIds = planned.map(() => (isTracked ? nanoid() : null));

    // Value every row up front. `planStockRows` (pure, tested) does the whole
    // per-file plan: which rows carry value at all (bookAdjustment's early
    // return — classifyStockRow already rejects both cases, so it guards a
    // future column rather than a live branch), each row's layer cost from the
    // per-item replay, and which rows post to the GL.
    const planInputs = planned.map((row) => ({
      itemId: row.itemId,
      quantity: row.quantity,
      itemTrackingType: itemById.get(row.itemId)!.itemTrackingType
    }));
    const openLayersByItem = await loadOpenCostLayers(trx, {
      itemIds: [
        ...new Set(
          planInputs
            .filter((row) =>
              carriesAdjustmentValue(row.quantity, row.itemTrackingType)
            )
            .map((row) => row.itemId)
        )
      ],
      companyId
    });
    const rowPlans = planStockRows({
      rows: planInputs,
      itemCosts: itemCostByItem,
      openLayersByItem
    });

    // Tracked entities first: the ledger rows reference them.
    if (isTracked) {
      const trackedEntityRows = planned.map((row, rowIndex) => {
        const item = itemById.get(row.itemId)!;
        const expirationDate = resolveExpiration(row);
        // Stamp the trace blob so the popover Source / Override steps show
        // where the entity originated (post-inventory-adjustment shape).
        const adjustmentStamp = {
          userId,
          at: nowIso,
          reason: "Created via CSV import"
        };
        const attributes: Record<string, unknown> = {
          "Inventory Adjustment": adjustmentStamp,
          ...(expirationDate
            ? {
                expiryOverrides: [
                  {
                    previous: null,
                    next: expirationDate,
                    reason: adjustmentStamp.reason,
                    source: "Inventory Adjustment",
                    userId: adjustmentStamp.userId,
                    at: adjustmentStamp.at
                  }
                ]
              }
            : {})
        };
        return {
          id: trackedEntityIds[rowIndex]!,
          sourceDocument: "Item",
          sourceDocumentId: row.itemId,
          sourceDocumentReadableId: item.readableIdWithRevision ?? undefined,
          itemId: row.itemId,
          readableId: row.readableId,
          quantity: row.quantity,
          status: "Available" as const,
          expirationDate,
          attributes: attributes as unknown as NonNullable<Json>,
          companyId,
          createdBy: userId
        };
      });
      for (const rows of chunked(trackedEntityRows)) {
        await trx.insertInto("trackedEntity").values(rows).execute();
      }
    }

    // Item ledger. The generated id is each movement's documentId on its cost
    // ledger and journal lines, so the ids have to come back mapped to their
    // source row. `entryNumber` is a SERIAL assigned as the VALUES rows are
    // formed, so sorting each chunk by it recovers the source order without
    // depending on RETURNING's output order.
    const itemLedgerIds: string[] = [];
    for (const rows of chunked(
      planned.map((row, rowIndex) =>
        buildItemLedgerRow({
          postingDate: today,
          entryType: "Positive Adjmt.",
          documentType: null,
          documentId: null,
          correctionOfItemLedgerId: null,
          itemId: row.itemId,
          locationId: row.locationId,
          storageUnitId: row.storageUnitId,
          trackedEntityId: trackedEntityIds[rowIndex] ?? null,
          quantity: row.quantity,
          comment: row.comment,
          scrapReasonId: null,
          companyId,
          createdBy: userId
        })
      )
    )) {
      const inserted = await trx
        .insertInto("itemLedger")
        .values(rows)
        .returning(["id", "entryNumber"])
        .execute();
      inserted.sort((a, b) => Number(a.entryNumber) - Number(b.entryNumber));
      for (const row of inserted) itemLedgerIds.push(row.id);
    }
    if (itemLedgerIds.length !== planned.length) {
      throw new Error("Item ledger insert did not return a row per movement");
    }

    // Cost layers.
    const costLedgerRows = planned.flatMap((row, rowIndex) =>
      rowPlans[rowIndex]!.carriesValue
        ? [
            buildCostLedgerRow({
              entryType: "Positive Adjmt.",
              documentType: null,
              documentId: itemLedgerIds[rowIndex]!,
              itemId: row.itemId,
              quantity: row.quantity,
              cost: rowPlans[rowIndex]!.cost,
              postingDate: today,
              companyId
            })
          ]
        : []
    );
    for (const rows of chunked(costLedgerRows)) {
      await trx.insertInto("costLedger").values(rows).execute();
    }

    // Journal. A zero-value movement posts no lines, so an all-zero-cost file
    // creates no journal at all — the lazy `getJournalId` behaviour, decided
    // once here instead of per row.
    const postingRowIndexes = planned
      .map((_, rowIndex) => rowIndex)
      .filter((rowIndex) => rowPlans[rowIndex]!.postsJournal);
    if (postingRowIndexes.length > 0) {
      const journalId = await createAdjustmentJournal(trx, {
        companyId,
        accountingPeriodId: accounting.accountingPeriodId,
        status: postingStatus,
        description: accounting.description,
        postingDate: today,
        userId
      });

      // `journalLineReference` already identifies a movement's line pair (it
      // is what ties the two sides together on the per-row path), so it is
      // also how the inserted ids find their way back to their movement — no
      // positional assumption about RETURNING.
      const referenceByRowIndex = new Map<number, string>(
        postingRowIndexes.map((rowIndex) => [rowIndex, nanoid()])
      );
      const journalLineRows = postingRowIndexes.flatMap((rowIndex) => {
        const row = planned[rowIndex];
        const item = itemById.get(row!.itemId)!;
        return buildAdjustmentJournalLines({
          journalId,
          documentId: itemLedgerIds[rowIndex]!,
          documentType: null,
          journalLineReference: referenceByRowIndex.get(rowIndex)!,
          isGain: true,
          cost: rowPlans[rowIndex]!.cost,
          quantity: row!.quantity,
          replenishmentSystem: item.replenishmentSystem,
          accountDefaults: accounting.accountDefaults,
          companyId
        });
      });
      const journalLineIdsByReference = new Map<string, string[]>();
      for (const rows of chunked(journalLineRows)) {
        const inserted = await trx
          .insertInto("journalLine")
          .values(rows)
          .returning(["id", "journalLineReference"])
          .execute();
        for (const line of inserted) {
          const reference = line.journalLineReference;
          const ids = journalLineIdsByReference.get(reference) ?? [];
          ids.push(line.id);
          journalLineIdsByReference.set(reference, ids);
        }
      }

      const dimensionRows = postingRowIndexes.flatMap((rowIndex) => {
        const row = planned[rowIndex];
        const reference = referenceByRowIndex.get(rowIndex)!;
        const journalLineIds = journalLineIdsByReference.get(reference) ?? [];
        if (journalLineIds.length !== 2) {
          throw new Error(
            "Journal line insert did not return a pair per movement"
          );
        }
        return buildJournalLineDimensions({
          journalLineIds,
          dimensions: accounting.dimensions,
          itemId: row!.itemId,
          itemPostingGroupId: itemCostByItem.get(row!.itemId)!
            .itemPostingGroupId,
          locationId: row!.locationId,
          companyId
        });
      });
      for (const rows of chunked(dimensionRows)) {
        await trx.insertInto("journalLineDimension").values(rows).execute();
      }
    }

    summary.inserted += planned.length;
  });
}
export const importCsvInput = z.object({
  table: z.enum([
    "consumable",
    "customer",
    "customerContact",
    "fixture",
    "material",
    "bom",
    "operations",
    "partWithMethod",
    "part",
    "service",
    "supplier",
    "supplierContact",
    "tool",
    "workCenter",
    "process",
    "storageUnit",
    "unitOfMeasure",
    "itemPostingGroup",
    "storageType",
    "scrapReason",
    "department",
    "materialSubstance",
    "materialForm",
    "materialFinish",
    "materialGrade",
    "materialType",
    "materialDimension",
    "inventoryQuantity",
    "batchQuantity",
    "serialQuantity",
    "payrollPeriodTotal",
    "journalEntry"
  ]),
  filePath: z.string(),
  columnMappings: z.record(z.string(), z.string()),
  enumMappings: z
    .record(z.string(), z.record(z.string(), z.string()))
    .optional()
});

const EXTERNAL_ID_KEY = "csv";

type ImportTable = z.infer<typeof importCsvInput>["table"];

// The columns each importer may write from a CSV row. Kysely here runs as the
// service role, so spreading a row into an INSERT/UPDATE would let a crafted
// mapping write `id`, `createdBy`, `intercompanyCompanyId`, or any other
// column. These mirror `fieldMappings` / `importSchemas` in the ERP's
// `shared.models.ts`; columns the importer derives itself (rates, flags,
// side-table fields) are handled explicitly at the call site.
type CsvTables = Database["public"]["Tables"];

type InsertColumns<T extends keyof CsvTables> =
  readonly (keyof CsvTables[T]["Insert"] & string)[];

const CUSTOMER_COLUMNS = [
  "name",
  "accountManagerId",
  "customerStatusId",
  "customerTypeId",
  "phone",
  "fax",
  "currencyCode",
  "website"
] as const satisfies InsertColumns<"customer">;

const SUPPLIER_COLUMNS = [
  "name",
  "accountManagerId",
  "supplierStatus",
  "supplierTypeId",
  "phone",
  "fax",
  "currencyCode",
  "website"
] as const satisfies InsertColumns<"supplier">;

const CONTACT_COLUMNS = [
  "firstName",
  "lastName",
  "email",
  "title",
  "mobilePhone",
  "workPhone",
  "homePhone",
  "fax",
  "notes"
] as const satisfies InsertColumns<"contact">;

const WORK_CENTER_COLUMNS = [
  "name",
  "description",
  "defaultStandardFactor",
  "locationId"
] as const satisfies InsertColumns<"workCenter">;

const PROCESS_COLUMNS = [
  "name",
  "defaultStandardFactor"
] as const satisfies InsertColumns<"process">;

/**
 * The allow-listed columns of a CSV row, typed as `table`'s own columns. CSV
 * cells are strings; the enum and numeric columns among them are checked by
 * Postgres on write, as they were before the allow-list.
 */
function pickColumns<
  T extends keyof CsvTables,
  K extends keyof CsvTables[T]["Insert"] & string
>(
  _table: T,
  record: Partial<Record<string, string>>,
  columns: readonly K[]
): Partial<Pick<CsvTables[T]["Insert"], K>> {
  const out: Partial<Record<K, string>> = {};
  for (const column of columns) {
    if (column in record) out[column] = record[column];
  }
  return out as unknown as Partial<Pick<CsvTables[T]["Insert"], K>>;
}

// Tables a CSV row may reference by id. The material taxonomy has global
// system rows (companyId IS NULL) that every company may use.
type ReferencedTable =
  | "employee"
  | "customerStatus"
  | "customerType"
  | "supplierType"
  | "paymentTerm"
  | "shippingMethod"
  | "taxCode"
  | "supplier"
  | "location"
  | "materialSubstance"
  | "materialForm"
  | "materialFinish"
  | "materialGrade"
  | "materialDimension";

const GLOBAL_REFERENCED_TABLES = new Set<ReferencedTable>([
  "materialSubstance",
  "materialForm",
  "materialFinish",
  "materialGrade",
  "materialDimension"
]);

type ReferenceSpec = { column: string; table: ReferencedTable; label: string };

const itemReferences: ReferenceSpec[] = [
  { column: "supplierId", table: "supplier", label: "Supplier" }
];

// Id-valued columns per import. The wizard resolves these through
// company-scoped fetchers, but the ids arrive in the request body, so each is
// re-checked against the caller's company before anything is written.
const REFERENCES: Partial<Record<ImportTable, ReferenceSpec[]>> = {
  customer: [
    { column: "accountManagerId", table: "employee", label: "Account Manager" },
    { column: "customerStatusId", table: "customerStatus", label: "Status" },
    { column: "customerTypeId", table: "customerType", label: "Type" },
    { column: "paymentTermId", table: "paymentTerm", label: "Payment Term" },
    { column: "taxCodeId", table: "taxCode", label: "Tax Code" }
  ],
  supplier: [
    { column: "accountManagerId", table: "employee", label: "Account Manager" },
    { column: "supplierTypeId", table: "supplierType", label: "Type" },
    { column: "paymentTermId", table: "paymentTerm", label: "Payment Term" },
    {
      column: "shippingMethodId",
      table: "shippingMethod",
      label: "Shipping Method"
    },
    { column: "taxCodeId", table: "taxCode", label: "Tax Code" }
  ],
  part: itemReferences,
  tool: itemReferences,
  fixture: itemReferences,
  consumable: itemReferences,
  service: itemReferences,
  material: [
    ...itemReferences,
    {
      column: "materialSubstanceId",
      table: "materialSubstance",
      label: "Substance"
    },
    { column: "materialFormId", table: "materialForm", label: "Form" },
    { column: "finishId", table: "materialFinish", label: "Finish" },
    { column: "gradeId", table: "materialGrade", label: "Grade" },
    { column: "dimensionId", table: "materialDimension", label: "Dimensions" }
  ],
  workCenter: [{ column: "locationId", table: "location", label: "Location" }],
  storageUnit: [{ column: "locationId", table: "location", label: "Location" }]
};

type CsvRecord = Record<string, string>;

/**
 * Report every row that references a record outside the caller's company, and
 * return the other rows as `[rowIndex, record]` pairs (the index is the CSV row
 * the summary reports). One query per referenced column, run together.
 */
async function rejectForeignReferences(
  db: Kysely<KyselyDatabase>,
  table: ImportTable,
  records: CsvRecord[],
  cId: string,
  errors: Array<{ row: number; reason: string }>
): Promise<Array<[number, CsvRecord]>> {
  const ownedBySpec = await Promise.all(
    (REFERENCES[table] ?? []).map(async (spec) => {
      const ids = [
        ...new Set(
          records.map((r) => r[spec.column]).filter((v): v is string => !!v)
        )
      ];
      if (ids.length === 0) return { spec, owned: new Set<string>() };
      const scope = GLOBAL_REFERENCED_TABLES.has(spec.table)
        ? sql<boolean>`("companyId" = ${cId} OR "companyId" IS NULL)`
        : sql<boolean>`"companyId" = ${cId}`;
      // Every referenced table has an `id` and a `companyId`; the cast only
      // narrows the union for Kysely's types.
      const rows = await db
        .selectFrom(spec.table as "location")
        .select(["id"])
        .where("id", "in", ids)
        .where(scope)
        .execute();
      return { spec, owned: new Set(rows.map((r) => r.id)) };
    })
  );

  const accepted: Array<[number, CsvRecord]> = [];
  for (const [rowIndex, record] of records.entries()) {
    const foreign = ownedBySpec.find(
      ({ spec, owned }) =>
        !!record[spec.column] && !owned.has(record[spec.column]!)
    );
    if (foreign) {
      errors.push({
        row: rowIndex,
        reason: `${foreign.spec.label} "${record[foreign.spec.column]}" was not found in this company`
      });
    } else {
      accepted.push([rowIndex, record]);
    }
  }
  return accepted;
}

/**
 * Fallback CSV parser used when std/csv rejects a row-length mismatch.
 * Handles RFC-4180 quoting but tolerates uneven row widths (extra cells
 * dropped, missing cells become "").
 */
function parsePermissiveCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      // \r\n: consume the \n that follows
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      // Skip blank rows that arise from trailing newlines
      if (row.length > 1 || (row.length === 1 && row[0] !== "")) {
        rows.push(row);
      }
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row.length === 1 && row[0] !== "")) {
      rows.push(row);
    }
  }

  if (rows.length === 0) return [];
  const headers = rows[0];
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < headers!.length; i++) {
      obj[headers![i]!] = r[i] ?? "";
    }
    return obj;
  });
}

type CsvEntityType =
  | "customer"
  | "supplier"
  | "item"
  | "contact"
  | "workCenter"
  | "process"
  | "storageUnit";

/**
 * Look up the ids that still exist in the entity table. Done as a typed
 * switch so each Kysely query is fully type-checked — avoids `as any` casts
 * that bypass the generated DB types.
 */
async function fetchLiveEntityIds(
  db: Kysely<KyselyDatabase>,
  entityType: CsvEntityType,
  ids: string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  let rows: { id: string }[];
  switch (entityType) {
    case "customer":
      rows = await db
        .selectFrom("customer")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "supplier":
      rows = await db
        .selectFrom("supplier")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "item":
      rows = await db
        .selectFrom("item")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "contact":
      rows = await db
        .selectFrom("contact")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "workCenter":
      rows = await db
        .selectFrom("workCenter")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "process":
      rows = await db
        .selectFrom("process")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
    case "storageUnit":
      rows = await db
        .selectFrom("storageUnit")
        .select(["id"])
        .where("id", "in", ids)
        .execute();
      break;
  }
  return new Set(rows.map((r) => r.id));
}

/**
 * Build a name → id map for an entity table, scoped to a company and to the
 * specific names the caller cares about. Used as a fallback dedup key when
 * the CSV's Unique ID has no externalIntegrationMapping row yet (e.g., the
 * entity was created in-app, then a CSV with the same name is imported).
 * Scoping the query to `namesToCheck` avoids a full-table scan on
 * supplier/customer for companies with large rosters.
 */
async function getNameMap(
  db: Kysely<KyselyDatabase>,
  entityType: "supplier" | "customer",
  cId: string,
  namesToCheck: string[]
): Promise<Map<string, string>> {
  if (namesToCheck.length === 0) return new Map();
  const rows =
    entityType === "supplier"
      ? await db
          .selectFrom("supplier")
          .select(["id", "name"])
          .where("companyId", "=", cId)
          .where("name", "in", namesToCheck)
          .execute()
      : await db
          .selectFrom("customer")
          .select(["id", "name"])
          .where("companyId", "=", cId)
          .where("name", "in", namesToCheck)
          .execute();
  return new Map(rows.map((r) => [r.name, r.id]));
}

/**
 * Build a map of CSV external IDs → entity IDs from externalIntegrationMapping.
 * Filters orphan mappings (rows whose entityId points at a deleted entity)
 * so re-imports cleanly take the INSERT path instead of failing the
 * subsequent supplierTax/customerTax upsert with a 23503 FK error.
 */
async function getCsvExternalIdMap(
  db: Kysely<KyselyDatabase>,
  entityType: CsvEntityType,
  cId: string
): Promise<Map<string, string>> {
  const result = await db
    .selectFrom("externalIntegrationMapping")
    .select(["externalId", "entityId"])
    .where("entityType", "=", entityType)
    .where("integration", "=", EXTERNAL_ID_KEY)
    .where("companyId", "=", cId)
    .execute();

  const candidates = result.filter(
    (r): r is typeof r & { externalId: string; entityId: string } =>
      r.externalId !== null && r.entityId !== null
  );

  if (candidates.length === 0) return new Map();

  const liveIds = await fetchLiveEntityIds(
    db,
    entityType,
    candidates.map((r) => r.entityId)
  );

  return new Map(
    candidates
      .filter((r) => liveIds.has(r.entityId))
      .map((r) => [r.externalId, r.entityId])
  );
}

/**
 * Convert empty-string values to undefined. Kysely drops undefined keys from
 * the INSERT, so the column gets its DB default (NULL). Empty CSV cells would
 * otherwise become literal "" and fail FK or enum constraints.
 */
function nullifyEmptyStrings<T extends Record<string, unknown>>(
  obj: T
): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v === "" ? undefined : v;
  }
  return out as Partial<T>;
}

/**
 * Upsert CSV external ID mappings into the externalIntegrationMapping table.
 * Uses ON CONFLICT to handle re-imports idempotently.
 */
async function upsertCsvMappings(
  trx: Kysely<KyselyDatabase>,
  entityType: CsvEntityType,
  mappings: Array<{ entityId: string; externalId: string }>,
  cId: string,
  userId: string
): Promise<void> {
  // Skip blank external ids: they carry no match value, and multiple "" rows
  // would collide on the ON CONFLICT key and abort the entire batch insert.
  const valid = mappings.filter((m) => m.externalId);
  if (valid.length === 0) return;

  const now = datetime.timestamp();

  await inChunks(
    valid.map((m) => ({
      entityType,
      entityId: m.entityId,
      integration: EXTERNAL_ID_KEY,
      externalId: m.externalId,
      companyId: cId,
      allowDuplicateExternalId: false,
      createdBy: userId,
      createdAt: now,
      updatedAt: now
    })),
    (rows) =>
      trx
        .insertInto("externalIntegrationMapping")
        .values(rows)
        // On conflict (orphan mapping with same csv id but stale entityId),
        // repoint entityId to the freshly-inserted entity. The .where() matches
        // the partial unique index's predicate, required by Postgres for
        // arbitration on partial indexes (42P10 otherwise).
        .onConflict((oc) =>
          oc
            .columns(["integration", "externalId", "entityType", "companyId"])
            .where("allowDuplicateExternalId", "=", false)
            .doUpdateSet((eb) => ({
              entityId: eb.ref("excluded.entityId"),
              updatedAt: eb.ref("excluded.updatedAt")
            }))
        )
        .execute()
  );
}

/**
 * Key for a scoped material-taxonomy lookup: the parent scope id (substance
 * for finish/grade, form for dimensions) plus the case-insensitively
 * normalized name.
 */
function materialTaxonomyKey(scopeId: string, name: string): string {
  return `${scopeId.trim()}:${name.trim().toLowerCase()}`;
}

/**
 * Resolve raw Finish / Grade / Dimensions CSV text to material-taxonomy ids.
 * The taxonomy tables are scoped — materialFinish/materialGrade by substance,
 * materialDimension by form — so names are matched within the row's scope
 * against both global (companyId IS NULL) and company rows; a company row wins
 * a name clash. Unmatched names create a company-scoped row, mirroring the
 * creatable comboboxes on the material form. Returns ids keyed by
 * materialTaxonomyKey.
 */
async function resolveMaterialTaxonomyIds(
  trx: Kysely<KyselyDatabase>,
  taxonomyTable: "materialFinish" | "materialGrade" | "materialDimension",
  scopeColumn: "materialSubstanceId" | "materialFormId",
  pairs: Array<{ scopeId: string; name: string }>,
  cId: string
): Promise<Map<string, string>> {
  const needed = new Map<string, { scopeId: string; name: string }>();
  for (const pair of pairs) {
    const scopeId = pair.scopeId?.trim();
    const name = pair.name?.trim();
    if (!scopeId || !name) continue;
    const key = materialTaxonomyKey(scopeId, name);
    if (!needed.has(key)) {
      needed.set(key, { scopeId, name });
    }
  }

  const idByKey = new Map<string, string>();
  if (needed.size === 0) return idByKey;

  const scopeIds = [...new Set([...needed.values()].map((p) => p.scopeId))];

  const selectMatches = async () => {
    const rows = await trx
      .selectFrom(taxonomyTable)
      .select(["id", "name", "companyId", scopeColumn])
      .where(trx.dynamic.ref<string>(scopeColumn), "in", scopeIds)
      .where(sql<boolean>`("companyId" = ${cId} OR "companyId" IS NULL)`)
      .$castTo<Record<string, string | null>>()
      .execute();
    return rows.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      companyId: row.companyId ?? null,
      scopeId: row[scopeColumn] as string
    }));
  };

  const collect = (rows: Awaited<ReturnType<typeof selectMatches>>) => {
    for (const row of rows) {
      const key = materialTaxonomyKey(row.scopeId, row.name);
      // Company-scoped rows win over global (NULL companyId) rows.
      if (!idByKey.has(key) || row.companyId === cId) {
        idByKey.set(key, row.id);
      }
    }
  };

  collect(await selectMatches());

  const missing = [...needed.values()].filter(
    (pair) => !idByKey.has(materialTaxonomyKey(pair.scopeId, pair.name))
  );

  if (missing.length > 0) {
    await inChunks(
      missing.map((pair) => ({
        name: pair.name,
        companyId: cId,
        [scopeColumn]: pair.scopeId
      })),
      (rows) =>
        trx
          .insertInto(taxonomyTable)
          .values(rows)
          // A concurrent import may have created the same name first; the
          // re-select below picks up whichever row won. The unique constraint is
          // exact-match, so two concurrent imports inserting different CASINGS of
          // the same new name can both land, leaving a case-variant duplicate —
          // the same duplicate the app's creatable comboboxes permit. Closing
          // that window needs a case-insensitive unique index on
          // (scope, lower(name), companyId), which requires a migration plus a
          // dedupe of existing case-variant rows.
          .onConflict((oc) =>
            oc.columns([scopeColumn, "name", "companyId"]).doNothing()
          )
          .execute()
    );

    collect(await selectMatches());
  }

  return idByKey;
}

/**
 * Address/payment/shipping fields that can ride along on a supplier or
 * customer CSV row. Written to side-tables (address + supplierLocation /
 * supplierPayment / supplierShipping, mirror for customer) after the parent
 * upsert lands.
 */
type PartnerExtensionData = {
  locationName?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  countryCode?: string;
  paymentTermId?: string;
  shippingMethodId?: string;
  incoterm?: string;
  incotermLocation?: string;
};

function extractPartnerExtensions(
  record: Record<string, string>
): PartnerExtensionData {
  return {
    locationName: record.locationName,
    addressLine1: record.addressLine1,
    addressLine2: record.addressLine2,
    city: record.city,
    state: record.state,
    postalCode: record.postalCode,
    countryCode: record.countryCode,
    paymentTermId: record.paymentTermId,
    shippingMethodId: record.shippingMethodId,
    incoterm: record.incoterm,
    incotermLocation: record.incotermLocation
  };
}

function hasAnyAddressField(ext: PartnerExtensionData): boolean {
  // Require addressLine1 to recognize a row as having an address. It's the
  // most distinguishing line of a postal address and also doubles as the
  // location-name fallback when `Location Name` is blank — without it,
  // creating a supplierLocation/customerLocation would have no usable label.
  return !!ext.addressLine1;
}

function buildAddressFields(ext: PartnerExtensionData): {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  stateProvince: string | null;
  postalCode: string | null;
  countryCode: string | null;
} {
  return {
    addressLine1: ext.addressLine1 || null,
    addressLine2: ext.addressLine2 || null,
    city: ext.city || null,
    // The CSV field is `state` (user-facing label "State / Region"); the
    // column was renamed to stateProvince in migration 20240928155702.
    stateProvince: ext.state || null,
    postalCode: ext.postalCode || null,
    // address.countryCode is TEXT storing ISO 3166-1 alpha-2 (e.g., "US"),
    // post-20240928155702_country-codes.
    countryCode: ext.countryCode || null
  };
}

/**
 * Bulk-load the addressId of each entity's primary (lowest-id) location.
 * Used by the supplier/customer extension UPDATE paths to avoid an N+1
 * SELECT per entity inside the per-row loop. New inserts pass undefined
 * since by construction they have no location yet.
 */
async function preloadPrimaryLocationAddressIds(
  trx: Kysely<KyselyDatabase>,
  entityType: "supplier" | "customer",
  entityIds: string[]
): Promise<Map<string, string>> {
  if (entityIds.length === 0) return new Map();
  const rows =
    entityType === "supplier"
      ? await trx
          .selectFrom("supplierLocation")
          .select(["supplierId", "id", "addressId"])
          .where("supplierId", "in", entityIds)
          .orderBy("id")
          .execute()
      : await trx
          .selectFrom("customerLocation")
          .select(["customerId", "id", "addressId"])
          .where("customerId", "in", entityIds)
          .orderBy("id")
          .execute();
  const map = new Map<string, string>();
  for (const row of rows) {
    const key =
      entityType === "supplier"
        ? (row as { supplierId: string }).supplierId
        : (row as { customerId: string }).customerId;
    if (!map.has(key)) map.set(key, row.addressId);
  }
  return map;
}

type PartnerExtensionWrite = {
  entityId: string;
  ext: PartnerExtensionData;
  // addressId of the partner's existing primary location, bulk-loaded by
  // preloadPrimaryLocationAddressIds. undefined means "no location → insert".
  existingAddressId?: string;
};

const PARTNER_ADDRESS_KEYS = [
  "locationName",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "postalCode",
  "countryCode"
] as const;

/**
 * The address, location, payment term and (supplier) shipping columns of the
 * partner CSV import, written for every row of the file in a few statements.
 * A partner listed twice gets what writing the rows one by one gave: the
 * address of its last row with an address, as a whole, and each other column
 * from its last row with that cell filled.
 */
async function writePartnerExtensions(
  trx: Kysely<KyselyDatabase>,
  partner: "customer" | "supplier",
  writes: PartnerExtensionWrite[],
  companyId: string,
  userId: string
): Promise<void> {
  const now = datetime.timestamp();
  const latest = Object.values(groupBy(writes, (w) => w.entityId)).map(
    (rows) => {
      const filled: PartnerExtensionData = {};
      for (const row of rows) {
        for (const [key, value] of Object.entries(row.ext)) {
          if (value !== undefined && value !== null && value !== "") {
            filled[key as keyof PartnerExtensionData] = value;
          }
        }
      }
      const address = rows.filter((row) => hasAnyAddressField(row.ext)).at(-1);
      if (address) {
        for (const key of PARTNER_ADDRESS_KEYS) filled[key] = address.ext[key];
      }
      return { ...rows.at(-1)!, ext: filled };
    }
  );

  const withAddress = latest.filter((w) => hasAnyAddressField(w.ext));
  await updateRowsById(
    trx,
    "address",
    companyId,
    withAddress
      .filter((w) => w.existingAddressId)
      .map((w) => ({
        id: w.existingAddressId!,
        data: buildAddressFields(w.ext)
      }))
  );

  const newLocations = withAddress.filter((w) => !w.existingAddressId);
  for (const chunk of chunked(newLocations)) {
    const ids = await newIds(trx, "addr", chunk.length);
    await trx
      .insertInto("address")
      .values(
        chunk.map((w, i) => ({
          id: ids[i]!,
          ...buildAddressFields(w.ext),
          companyId
        }))
      )
      .execute();
    const locations = chunk.map((w, i) => ({
      companyId,
      addressId: ids[i]!,
      // The location name is NOT NULL. Prefer the user's Location Name
      // column; fall back to Address Line 1.
      name: (w.ext.locationName || w.ext.addressLine1)!
    }));
    if (partner === "customer") {
      await trx
        .insertInto("customerLocation")
        .values(
          locations.map((l, i) => ({ ...l, customerId: chunk[i]!.entityId }))
        )
        .execute();
    } else {
      await trx
        .insertInto("supplierLocation")
        .values(
          locations.map((l, i) => ({ ...l, supplierId: chunk[i]!.entityId }))
        )
        .execute();
    }
  }

  const payments = latest.filter((w) => w.ext.paymentTermId);
  for (const chunk of chunked(payments)) {
    const values = chunk.map((w) => ({
      paymentTermId: w.ext.paymentTermId!,
      companyId,
      updatedAt: now,
      updatedBy: userId
    }));
    if (partner === "customer") {
      await trx
        .insertInto("customerPayment")
        .values(
          values.map((v, i) => ({ ...v, customerId: chunk[i]!.entityId }))
        )
        .onConflict((oc) =>
          oc.column("customerId").doUpdateSet((eb) => ({
            paymentTermId: eb.ref("excluded.paymentTermId"),
            updatedAt: now,
            updatedBy: userId
          }))
        )
        .execute();
    } else {
      // The sync_create_supplier_entries interceptor creates the
      // supplierPayment row on supplier INSERT; the upsert covers a row that
      // is somehow missing.
      await trx
        .insertInto("supplierPayment")
        .values(
          values.map((v, i) => ({ ...v, supplierId: chunk[i]!.entityId }))
        )
        .onConflict((oc) =>
          oc.column("supplierId").doUpdateSet((eb) => ({
            paymentTermId: eb.ref("excluded.paymentTermId"),
            updatedAt: now,
            updatedBy: userId
          }))
        )
        .execute();
    }
  }

  if (partner !== "supplier") return;

  // ON CONFLICT touches only the columns the CSV gave, so a blank cell keeps
  // the stored value on re-import. Rows are grouped by the columns they give.
  const shippingRows = latest.flatMap((w) => {
    const partial: Record<string, string> = {};
    if (w.ext.shippingMethodId)
      partial.shippingMethodId = w.ext.shippingMethodId;
    if (w.ext.incoterm) partial.incoterm = w.ext.incoterm;
    if (w.ext.incotermLocation)
      partial.incotermLocation = w.ext.incotermLocation;
    const key = Object.keys(partial).join(",");
    return key ? [{ key, supplierId: w.entityId, partial }] : [];
  });
  for (const [key, group] of Object.entries(
    groupBy(shippingRows, (row) => row.key)
  )) {
    const columns = key.split(",") as (
      | "shippingMethodId"
      | "incoterm"
      | "incotermLocation"
    )[];
    for (const chunk of chunked(group)) {
      // The incoterm cast narrows `string` to the Postgres enum union;
      // Postgres rejects an invalid value at insert time.
      await trx
        .insertInto("supplierShipping")
        .values(
          chunk.map((g) => ({
            supplierId: g.supplierId,
            companyId,
            updatedAt: now,
            updatedBy: userId,
            ...(g.partial as {
              shippingMethodId?: string;
              incoterm?: Database["public"]["Enums"]["incoterm"];
              incotermLocation?: string;
            })
          }))
        )
        .onConflict((oc) =>
          oc.column("supplierId").doUpdateSet((eb) => ({
            updatedAt: now,
            updatedBy: userId,
            ...Object.fromEntries(
              columns.map((column) => [column, eb.ref(`excluded.${column}`)])
            )
          }))
        )
        .execute();
    }
  }
}

/**
 * Idempotent supplierPart writes for the part/material/tool/fixture/consumable
 * import flow. One CSV row optionally creates one supplierPart link; re-imports
 * UPDATE the existing row (matched by (itemId, supplierId) per company).
 */
type SupplierPartImportLink = {
  itemId: string;
  supplierId: string;
  supplierPartId?: string;
  supplierUnitOfMeasureCode?: string;
  minimumOrderQuantity?: string;
  orderMultiple?: string;
  conversionFactor?: string;
  unitPrice?: string;
};

type ItemPurchasingLeadTime = {
  itemId: string;
  leadTime: string;
};

type ItemUnitCost = {
  itemId: string;
  unitCost: string;
};

type ItemPlanningOrderMultiple = {
  itemId: string;
  orderMultiple: string;
};

async function writeSupplierPartLinks(
  trx: Kysely<KyselyDatabase>,
  links: SupplierPartImportLink[],
  companyId: string,
  userId: string
): Promise<void> {
  if (links.length === 0) return;
  const itemIds = [...new Set(links.map((l) => l.itemId))];
  const supplierIds = [...new Set(links.map((l) => l.supplierId))];
  const existing = await trx
    .selectFrom("supplierPart")
    .select(["id", "itemId", "supplierId"])
    .where("itemId", "in", itemIds)
    .where("supplierId", "in", supplierIds)
    .where("companyId", "=", companyId)
    .execute();
  const existingByPair = new Map(
    existing.map((e) => [`${e.itemId}:${e.supplierId}`, e.id])
  );

  const now = datetime.timestamp();
  for (const link of links) {
    const key = `${link.itemId}:${link.supplierId}`;
    const existingId = existingByPair.get(key);
    const numericMOQ = link.minimumOrderQuantity
      ? Number.parseInt(link.minimumOrderQuantity, 10)
      : null;
    const numericOrderMultiple = link.orderMultiple
      ? Number.parseInt(link.orderMultiple, 10)
      : null;
    const numericConversion = link.conversionFactor
      ? Number.parseFloat(link.conversionFactor)
      : 1;
    // The price is in the supplier part's currency: an existing part keeps
    // its own, a new one is created in base (currencyCode NULL), which is
    // what an imported price has always meant.
    const numericPrice = link.unitPrice
      ? Number.parseFloat(link.unitPrice)
      : null;

    if (existingId) {
      await trx
        .updateTable("supplierPart")
        .set({
          supplierPartId: link.supplierPartId || null,
          supplierUnitOfMeasureCode: link.supplierUnitOfMeasureCode || null,
          minimumOrderQuantity: numericMOQ,
          orderMultiple: numericOrderMultiple,
          conversionFactor: numericConversion,
          supplierUnitPrice: numericPrice,
          updatedAt: now,
          updatedBy: userId
        })
        .where("id", "=", existingId)
        .where("companyId", "=", companyId)
        .execute();
    } else {
      await trx
        .insertInto("supplierPart")
        .values({
          itemId: link.itemId,
          supplierId: link.supplierId,
          supplierPartId: link.supplierPartId || null,
          supplierUnitOfMeasureCode: link.supplierUnitOfMeasureCode || null,
          minimumOrderQuantity: numericMOQ,
          orderMultiple: numericOrderMultiple,
          conversionFactor: numericConversion,
          supplierUnitPrice: numericPrice,
          companyId,
          createdBy: userId
        })
        .execute();
    }
  }
}

// Set the item-level purchasing lead time (the "Purchasing" tab field).
// The itemReplenishment row is created by the create_item_related_records
// AFTER INSERT trigger on item (default leadTime 7, per migration
// 20250610000433_demand-planning.sql which renamed purchasingLeadTime →
// leadTime), so within this transaction the row already exists for every
// item we just upserted — we only need to UPDATE it.
async function writeItemPurchasingLeadTimes(
  trx: Kysely<KyselyDatabase>,
  entries: ItemPurchasingLeadTime[],
  companyId: string,
  userId: string
): Promise<void> {
  if (entries.length === 0) return;
  const now = datetime.timestamp();
  for (const entry of entries) {
    const numericLeadTime = Number.parseInt(entry.leadTime, 10);
    if (Number.isNaN(numericLeadTime)) continue;
    await trx
      .updateTable("itemReplenishment")
      .set({
        leadTime: numericLeadTime,
        updatedAt: now,
        updatedBy: userId
      })
      .where("itemId", "=", entry.itemId)
      .where("companyId", "=", companyId)
      .execute();
  }
}

// Set the item-level unit cost (the "Costing" tab field). The itemCost row is
// created by the create_item_related_records AFTER INSERT trigger on item, so
// within this transaction the row already exists for every item we upserted —
// we only need to UPDATE it. Non-numeric/blank values are skipped.
async function writeItemUnitCosts(
  trx: Kysely<KyselyDatabase>,
  entries: ItemUnitCost[],
  companyId: string,
  userId: string
): Promise<void> {
  if (entries.length === 0) return;
  const now = datetime.timestamp();
  for (const entry of entries) {
    const numericUnitCost = Number.parseFloat(entry.unitCost);
    if (Number.isNaN(numericUnitCost)) continue;
    await trx
      .updateTable("itemCost")
      .set({
        unitCost: numericUnitCost,
        updatedAt: now,
        updatedBy: userId
      })
      .where("itemId", "=", entry.itemId)
      .where("companyId", "=", companyId)
      .execute();
  }
}

// Set the item-level planning order multiple. itemPlanning has one row per
// (item, location) pair, all created by create_item_related_records at item
// insert time (SELECT FROM location WHERE companyId = ...). A single UPDATE
// scoped by itemId + companyId therefore covers every location row for that
// item — matching the "order multiple is unique across every location"
// expectation. Mirrors the same CSV value already written to
// supplierPart.orderMultiple in writeSupplierPartLinks; both are intentionally
// kept in sync at import time even though they're structurally distinct
// fields (supplier case-pack vs MRP preferred multiple).
async function writeItemPlanningOrderMultiples(
  trx: Kysely<KyselyDatabase>,
  entries: ItemPlanningOrderMultiple[],
  companyId: string,
  userId: string
): Promise<void> {
  if (entries.length === 0) return;
  const now = datetime.timestamp();
  for (const entry of entries) {
    const numericOrderMultiple = Number.parseInt(entry.orderMultiple, 10);
    if (Number.isNaN(numericOrderMultiple) || numericOrderMultiple < 1)
      continue;
    await trx
      .updateTable("itemPlanning")
      .set({
        orderMultiple: numericOrderMultiple,
        updatedAt: now,
        updatedBy: userId
      })
      .where("itemId", "=", entry.itemId)
      .where("companyId", "=", companyId)
      .execute();
  }
}

async function upsertTaxIdentifiers(
  trx: Kysely<KyselyDatabase>,
  table: "customerTax" | "supplierTax",
  records: Array<{
    entityId: string;
    taxId: string | null | undefined;
    /** A CSV sets a tax code but never clears one. */
    taxCodeId?: string | null;
  }>,
  cId: string,
  userId: string
): Promise<void> {
  if (records.length === 0) return;

  const now = datetime.timestamp();
  if (table === "customerTax") {
    await inChunks(
      records.map((r) => ({
        customerId: r.entityId,
        taxId: r.taxId ?? null,
        taxCodeId: r.taxCodeId || null,
        companyId: cId,
        updatedAt: now,
        updatedBy: userId
      })),
      (rows) =>
        trx
          .insertInto("customerTax")
          .values(rows)
          .onConflict((oc) =>
            oc.column("customerId").doUpdateSet({
              taxId: sql`excluded."taxId"`,
              taxCodeId: sql`COALESCE(excluded."taxCodeId", "customerTax"."taxCodeId")`,
              updatedAt: now,
              updatedBy: userId
            })
          )
          .execute()
    );
    return;
  }
  await inChunks(
    records.map((r) => ({
      supplierId: r.entityId,
      taxId: r.taxId ?? null,
      taxCodeId: r.taxCodeId || null,
      companyId: cId,
      updatedAt: now,
      updatedBy: userId
    })),
    (rows) =>
      trx
        .insertInto("supplierTax")
        .values(rows)
        .onConflict((oc) =>
          oc.column("supplierId").doUpdateSet({
            taxId: sql`excluded."taxId"`,
            taxCodeId: sql`COALESCE(excluded."taxCodeId", "supplierTax"."taxCodeId")`,
            updatedAt: now,
            updatedBy: userId
          })
        )
        .execute()
  );
}

/**
 * Imports an uploaded CSV into `table`, per the caller's column and enum
 * mappings. Run under `importCsvFile`, whose gate holds the table's
 * permission (`importPermissions` in `shared.models.ts`).
 */
export async function importCsvTable(
  ctx: ServiceContext,
  raw: z.input<typeof importCsvInput>
) {
  const {
    table,
    filePath,
    columnMappings,
    enumMappings = {}
  } = importCsvInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  importCsvTableLogger.info("Importing a CSV file", {
    table,
    filePath,
    columnMappings,
    enumMappings,
    companyId,
    userId
  });

  const client = ctx.asSystem.supabase;

  // The client is service-role, so the company bucket wrapper is what keeps
  // the caller-supplied path inside the company's own files.
  const csvFile = await storage(client).company(companyId).download(filePath);
  if (!csvFile.data) {
    throw new Error("Failed to download file");
  }
  const csvText = new TextDecoder().decode(
    new Uint8Array(await csvFile.data.arrayBuffer())
  );
  // A row whose field count disagrees with the header falls back to the
  // permissive parser for real-world CSVs with quoting/comma issues.
  const strict = parseCsv<Record<string, string>>(csvText);
  const parsedCsv: Record<string, string>[] = strict.errors.some(
    (e) => e.type === "FieldMismatch"
  )
    ? parsePermissiveCsv(csvText)
    : strict.rows;

  let mappedRecords = parsedCsv.map((row) => {
    const record: Record<string, string> = {};
    for (const [key, value] of Object.entries(columnMappings)) {
      if (key in enumMappings) {
        const enumMapping = enumMappings[key];
        const csvValue = row[value];
        if (csvValue! in enumMapping!) {
          record[key] = enumMapping![csvValue!]!;
        } else {
          record[key] = enumMapping!["Default"]!;
        }
      } else if (value && value !== "N/A") {
        record[key] = row[value] || "";
      }
    }
    return record;
  });

  const missingEnumKeys = Object.keys(enumMappings).filter(
    (key) => !(key in mappedRecords[0]!)
  );

  if (missingEnumKeys.length > 0) {
    mappedRecords = mappedRecords.map((record) => {
      const processedRecord = { ...record };

      missingEnumKeys.forEach((key) => {
        processedRecord[key] = enumMappings[key]!["Default"]!;
      });

      return processedRecord;
    });
  }

  const summary = {
    inserted: 0,
    updated: 0,
    // Rows the user should fix and re-import (validation / missing required data).
    errors: [] as Array<{ row: number; reason: string }>,
    // Rows intentionally not written (duplicates, already-existing) — informational.
    skipped: [] as Array<{ row: number; reason: string }>,
    added: undefined as MethodRowsAdded | undefined,
    warnings: undefined as string[] | undefined
  };

  const acceptedRows = await rejectForeignReferences(
    db,
    table,
    mappedRecords,
    companyId,
    summary.errors
  );

  switch (table) {
    case "customer": {
      const externalIdMap = await getCsvExternalIdMap(
        db,
        "customer",
        companyId
      );
      const csvNames = Array.from(
        new Set(
          mappedRecords
            .map((r) => r.name)
            .filter((n): n is string => typeof n === "string" && n !== "")
        )
      );
      const nameMap = await getNameMap(db, "customer", companyId, csvNames);
      const customerIds = new Set<string>();
      // Tracks names queued for INSERT in this batch so a second CSV row
      // with the same name doesn't trip the (name, companyId) unique
      // constraint at flush time. The customer table enforces one record
      // per name per company, so duplicates within the CSV collapse.
      const namesQueuedForInsert = new Set<string>();

      await db.transaction().execute(async (trx) => {
        const customerInserts: Database["public"]["Tables"]["customer"]["Insert"][] =
          [];
        const customerTaxForInserts: Array<{
          taxId: string | null | undefined;
          taxCodeId: string | null | undefined;
        }> = [];
        const csvIdsForInserts: string[] = [];
        const customerUpdates: {
          id: string;
          data: Database["public"]["Tables"]["customer"]["Update"];
        }[] = [];
        const customerTaxUpdates: Array<{
          entityId: string;
          taxId: string | null | undefined;
          taxCodeId: string | null | undefined;
        }> = [];
        // Updates matched by name (no pre-existing csv mapping). After the
        // updates run, we add csv mappings for these so the next import takes
        // the externalIdMap path directly.
        const csvIdsForNameMatchedUpdates: Array<{
          entityId: string;
          externalId: string;
        }> = [];
        const extForInserts: PartnerExtensionData[] = [];
        const extForUpdates: Array<{
          entityId: string;
          ext: PartnerExtensionData;
        }> = [];

        for (const [rowIndex, record] of acceptedRows) {
          const ext = extractPartnerExtensions(record);
          const {
            id,
            taxId,
            taxCodeId,
            locationName: _ln,
            addressLine1: _a1,
            addressLine2: _a2,
            city: _city,
            state: _state,
            postalCode: _pc,
            countryCode: _cc,
            paymentTermId: _pt,
            shippingMethodId: _sm,
            incoterm: _ic,
            incotermLocation: _icl,
            ...rest
          } = record;
          const matchedByCsvId = id ? externalIdMap.get(id) : undefined;
          const decision = classifyImportRow({
            id: id!,
            name: rest.name!,
            externalIdMap,
            nameMap,
            seenIds: customerIds,
            seenNames: namesQueuedForInsert
          });

          if (decision.action === "skip") {
            const bucket =
              decision.category === "error" ? summary.errors : summary.skipped;
            bucket.push({ row: rowIndex, reason: decision.reason });
            continue;
          }

          if (id) customerIds.add(id);
          if (decision.action === "insert")
            namesQueuedForInsert.add(rest.name!);

          if (decision.action === "update") {
            customerUpdates.push({
              id: decision.entityId,
              data: {
                ...nullifyEmptyStrings(
                  pickColumns("customer", rest, CUSTOMER_COLUMNS)
                ),
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              }
            });
            customerTaxUpdates.push({
              entityId: decision.entityId,
              taxId,
              taxCodeId
            });
            extForUpdates.push({ entityId: decision.entityId, ext });
            // Only attach a CSV->entity mapping when there is a real external id.
            if (matchedByCsvId === undefined && id) {
              csvIdsForNameMatchedUpdates.push({
                entityId: decision.entityId,
                externalId: id
              });
            }
          } else {
            customerInserts.push({
              ...nullifyEmptyStrings(
                pickColumns("customer", rest, CUSTOMER_COLUMNS)
              ),
              readableId: (id || null) as string | undefined,
              companyId,
              createdAt: datetime.timestamp(),
              createdBy: userId
            } as Database["public"]["Tables"]["customer"]["Insert"]);
            customerTaxForInserts.push({ taxId, taxCodeId });
            csvIdsForInserts.push(id!);
            extForInserts.push(ext);
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            customerInserts: customerInserts.length,
            customerUpdates: customerUpdates.length
          }
        );
        summary.inserted += customerInserts.length;
        summary.updated += customerUpdates.length;

        if (customerInserts.length > 0) {
          const inserted = await inChunks(customerInserts, (rows) =>
            trx.insertInto(table).values(rows).returning(["id"]).execute()
          );
          await upsertCsvMappings(
            trx,
            "customer",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );
          await upsertTaxIdentifiers(
            trx,
            "customerTax",
            inserted.map((row, i) => ({
              entityId: row.id!,
              taxId: customerTaxForInserts[i]?.taxId,
              taxCodeId: customerTaxForInserts[i]?.taxCodeId
            })),
            companyId,
            userId
          );
          await writePartnerExtensions(
            trx,
            "customer",
            inserted.map((row, i) => ({
              entityId: row.id!,
              ext: extForInserts[i] ?? {}
            })),
            companyId,
            userId
          );
        }
        if (customerUpdates.length > 0) {
          await updateRowsById(trx, table, companyId, customerUpdates);
          await upsertTaxIdentifiers(
            trx,
            "customerTax",
            customerTaxUpdates,
            companyId,
            userId
          );
          const customerAddressByEntity =
            await preloadPrimaryLocationAddressIds(
              trx,
              "customer",
              extForUpdates.map((u) => u.entityId)
            );
          await writePartnerExtensions(
            trx,
            "customer",
            extForUpdates.map(({ entityId, ext }) => ({
              entityId,
              ext,
              existingAddressId: customerAddressByEntity.get(entityId)
            })),
            companyId,
            userId
          );
        }
        if (csvIdsForNameMatchedUpdates.length > 0) {
          await upsertCsvMappings(
            trx,
            "customer",
            csvIdsForNameMatchedUpdates,
            companyId,
            userId
          );
        }
      });
      break;
    }
    case "supplier": {
      const externalIdMap = await getCsvExternalIdMap(
        db,
        "supplier",
        companyId
      );
      const csvNames = Array.from(
        new Set(
          mappedRecords
            .map((r) => r.name)
            .filter((n): n is string => typeof n === "string" && n !== "")
        )
      );
      const nameMap = await getNameMap(db, "supplier", companyId, csvNames);
      const supplierIds = new Set<string>();
      const namesQueuedForInsert = new Set<string>();

      await db.transaction().execute(async (trx) => {
        const supplierInserts: Database["public"]["Tables"]["supplier"]["Insert"][] =
          [];
        const supplierTaxForInserts: Array<{
          taxId: string | null | undefined;
          taxCodeId: string | null | undefined;
        }> = [];
        const csvIdsForInserts: string[] = [];
        const supplierUpdates: {
          id: string;
          data: Database["public"]["Tables"]["supplier"]["Update"];
        }[] = [];
        const supplierTaxUpdates: Array<{
          entityId: string;
          taxId: string | null | undefined;
          taxCodeId: string | null | undefined;
        }> = [];
        const csvIdsForNameMatchedUpdates: Array<{
          entityId: string;
          externalId: string;
        }> = [];
        // Parallel to supplierInserts / supplierUpdates — captures the
        // address/payment/incoterm fields so we can write to side-tables
        // after the parent upsert lands.
        const extForInserts: PartnerExtensionData[] = [];
        const extForUpdates: Array<{
          entityId: string;
          ext: PartnerExtensionData;
        }> = [];

        for (const [rowIndex, record] of acceptedRows) {
          const ext = extractPartnerExtensions(record);
          const {
            id,
            taxId,
            taxCodeId,
            locationName: _ln,
            addressLine1: _a1,
            addressLine2: _a2,
            city: _city,
            state: _state,
            postalCode: _pc,
            countryCode: _cc,
            paymentTermId: _pt,
            shippingMethodId: _sm,
            incoterm: _ic,
            incotermLocation: _icl,
            ...rest
          } = record;
          const matchedByCsvId = id ? externalIdMap.get(id) : undefined;
          const decision = classifyImportRow({
            id: id!,
            name: rest.name!,
            externalIdMap,
            nameMap,
            seenIds: supplierIds,
            seenNames: namesQueuedForInsert
          });

          if (decision.action === "skip") {
            const bucket =
              decision.category === "error" ? summary.errors : summary.skipped;
            bucket.push({ row: rowIndex, reason: decision.reason });
            continue;
          }

          if (id) supplierIds.add(id);
          if (decision.action === "insert")
            namesQueuedForInsert.add(rest.name!);

          if (decision.action === "update") {
            supplierUpdates.push({
              id: decision.entityId,
              data: {
                ...nullifyEmptyStrings(
                  pickColumns("supplier", rest, SUPPLIER_COLUMNS)
                ),
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              }
            });
            supplierTaxUpdates.push({
              entityId: decision.entityId,
              taxId,
              taxCodeId
            });
            extForUpdates.push({ entityId: decision.entityId, ext });
            // Only attach a CSV->entity mapping when there is a real external id.
            if (matchedByCsvId === undefined && id) {
              csvIdsForNameMatchedUpdates.push({
                entityId: decision.entityId,
                externalId: id
              });
            }
          } else {
            supplierInserts.push({
              ...nullifyEmptyStrings(
                pickColumns("supplier", rest, SUPPLIER_COLUMNS)
              ),
              readableId: (id || null) as string | undefined,
              companyId,
              createdAt: datetime.timestamp(),
              createdBy: userId
            } as Database["public"]["Tables"]["supplier"]["Insert"]);
            supplierTaxForInserts.push({ taxId, taxCodeId });
            csvIdsForInserts.push(id!);
            extForInserts.push(ext);
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            supplierInserts: supplierInserts.length,
            supplierUpdates: supplierUpdates.length
          }
        );
        summary.inserted += supplierInserts.length;
        summary.updated += supplierUpdates.length;

        if (supplierInserts.length > 0) {
          const inserted = await inChunks(supplierInserts, (rows) =>
            trx.insertInto(table).values(rows).returning(["id"]).execute()
          );
          await upsertCsvMappings(
            trx,
            "supplier",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );
          await upsertTaxIdentifiers(
            trx,
            "supplierTax",
            inserted.map((row, i) => ({
              entityId: row.id!,
              taxId: supplierTaxForInserts[i]?.taxId,
              taxCodeId: supplierTaxForInserts[i]?.taxCodeId
            })),
            companyId,
            userId
          );
          await writePartnerExtensions(
            trx,
            "supplier",
            inserted.map((row, i) => ({
              entityId: row.id!,
              ext: extForInserts[i] ?? {}
            })),
            companyId,
            userId
          );
        }
        if (supplierUpdates.length > 0) {
          await updateRowsById(
            trx,
            table,
            companyId,
            supplierUpdates,
            supplierSupplierStatus
          );
          await upsertTaxIdentifiers(
            trx,
            "supplierTax",
            supplierTaxUpdates,
            companyId,
            userId
          );
          const supplierAddressByEntity =
            await preloadPrimaryLocationAddressIds(
              trx,
              "supplier",
              extForUpdates.map((u) => u.entityId)
            );
          await writePartnerExtensions(
            trx,
            "supplier",
            extForUpdates.map(({ entityId, ext }) => ({
              entityId,
              ext,
              existingAddressId: supplierAddressByEntity.get(entityId)
            })),
            companyId,
            userId
          );
        }
        if (csvIdsForNameMatchedUpdates.length > 0) {
          await upsertCsvMappings(
            trx,
            "supplier",
            csvIdsForNameMatchedUpdates,
            companyId,
            userId
          );
        }
      });
      break;
    }
    case "material":
    case "consumable":
    case "tool":
    case "fixture":
    case "service":
    case "part": {
      const getExternalId = (id: string) => {
        return `${table}:${id}`;
      };

      // A service can never be shipped, received or stocked. The wizard
      // therefore offers neither a Tracking Type nor a Default Method column
      // for one: the validator below requires a tracking type, and the method
      // is fully determined by the replenishment system — "Pull from
      // Inventory" is not valid for a Non-Inventory item, and an independent
      // column could contradict the replenishment system on the same row.
      // `ServiceForm` derives both the same way and hides the method field.
      // A service is identified by its name: the wizard offers no Service ID,
      // Revision or Unit of Measure column — the name is its readable id and
      // its unit is Each, as in `upsertService`.
      if (table === "service") {
        for (const record of mappedRecords) {
          // A missing name stays undefined, so validation reports it.
          const name = record.name?.trim() as string;
          record.name = name;
          record.readableId = name;
          record.revision = "0";
          record.unitOfMeasureCode = "EA";
          record.itemTrackingType = "Non-Inventory";
          record.defaultMethodType =
            record.replenishmentSystem === "Make"
              ? "Make to Order"
              : "Purchase to Order";
        }
      }

      const externalIdMap = await getCsvExternalIdMap(db, "item", companyId);
      const readableIds = new Set();

      await db.transaction().execute(async (trx) => {
        const itemInserts: Database["public"]["Tables"]["item"]["Insert"][] =
          [];
        const csvIdsForInserts: string[] = [];
        const itemUpdates: {
          id: string;
          data: Database["public"]["Tables"]["item"]["Update"];
        }[] = [];
        const materialPartialInserts: Record<
          string,
          Database["public"]["Tables"]["material"]["Insert"]
        > = {};

        const materialUpdates: {
          id: string;
          data: Database["public"]["Tables"]["material"]["Update"];
        }[] = [];

        // Optional supplier-part fields ride along on each row. Parallel to
        // itemInserts; supplierPartLinks accumulates the full resolved
        // links (with the item's actual DB id) as the inserts/updates land.
        const supplierPartForInserts: Array<{
          supplierId?: string;
          supplierPartId?: string;
          supplierUnitOfMeasureCode?: string;
          minimumOrderQuantity?: string;
          orderMultiple?: string;
          conversionFactor?: string;
          unitPrice?: string;
        }> = [];
        const supplierPartLinks: SupplierPartImportLink[] = [];
        // Item-level purchasing lead times. leadTimeForInserts is parallel to
        // itemInserts (filled in the insert branch); purchasingLeadTimes
        // collects the final {itemId, leadTime} entries once item ids are
        // known (immediately for updates, post-insert for new items).
        const leadTimeForInserts: Array<string | undefined> = [];
        const purchasingLeadTimes: ItemPurchasingLeadTime[] = [];
        // Item-level unit cost — same parallel-array pattern as lead time.
        const unitCostForInserts: Array<string | undefined> = [];
        const itemUnitCosts: ItemUnitCost[] = [];
        // Same shape for the item-level planning order multiple. CSV's
        // "Order Multiple" column populates both supplierPart.orderMultiple
        // (per-supplier case-pack) and itemPlanning.orderMultiple
        // (per-(item, location) MRP setting) at import time.
        const orderMultipleForInserts: Array<string | undefined> = [];
        const itemPlanningOrderMultiples: ItemPlanningOrderMultiple[] = [];

        const itemValidator = z.object({
          // Unique ID is the external-integration mapping key and the upsert
          // key (externalIdMap), so a blank one is broken data, not a new row.
          // Part Number / Description are likewise required for a usable item.
          id: z.string().min(1, { message: "Unique ID is required" }),
          readableId: z.string().min(1, {
            // A service's readable id is its name (set above).
            message:
              table === "service"
                ? "Name is required"
                : "Part Number is required"
          }),
          revision: z.string().optional(),
          name: z.string().min(1, { message: "Description is required" }),
          description: z.string().optional(),
          mpn: z.string().optional(),
          active: z.string().optional(),
          unitOfMeasureCode: z.string().optional(),
          replenishmentSystem: z
            .enum(["Buy", "Make", "Buy and Make"])
            .optional(),
          defaultMethodType: z
            .enum(["Purchase to Order", "Make to Order", "Pull from Inventory"])
            .optional(),
          itemTrackingType: z.enum([
            "Inventory",
            "Non-Inventory",
            "Serial",
            "Batch"
          ])
        });

        const materialValidator = itemValidator.extend({
          materialSubstanceId: z.string().optional(),
          materialFormId: z.string().optional(),
          finishId: z.string().optional(),
          dimensionId: z.string().optional(),
          gradeId: z.string().optional(),
          // Raw text from the mapping UI; resolved to the *Id columns below.
          finish: z.string().optional(),
          grade: z.string().optional(),
          dimensions: z.string().optional()
        });

        // The mapping UI sends Finish / Grade / Dimensions as raw CSV text —
        // materialFinish/materialGrade are scoped by substance and
        // materialDimension by form, so a flat enum mapping can't target
        // them. Resolve the text to taxonomy ids up front (creating
        // company-scoped rows for unmatched names). Rows without a resolved
        // substance/form keep the attribute unset, since the taxonomy
        // tables require the scope.
        let finishIdByKey = new Map<string, string>();
        let gradeIdByKey = new Map<string, string>();
        let dimensionIdByKey = new Map<string, string>();

        if (table === "material") {
          const finishPairs: Array<{ scopeId: string; name: string }> = [];
          const gradePairs: Array<{ scopeId: string; name: string }> = [];
          const dimensionPairs: Array<{ scopeId: string; name: string }> = [];

          // Rejected rows are left out: one may name another company's
          // substance or form, and resolving it would create taxonomy rows
          // under that parent.
          for (const [, record] of acceptedRows) {
            const substanceId = record.materialSubstanceId;
            const formId = record.materialFormId;
            // An explicit *Id (possible via direct invocation) wins over the
            // raw text, so don't resolve — and possibly create — a taxonomy
            // row that nothing would reference.
            if (substanceId && record.finish && !record.finishId) {
              finishPairs.push({ scopeId: substanceId, name: record.finish });
            }
            if (substanceId && record.grade && !record.gradeId) {
              gradePairs.push({ scopeId: substanceId, name: record.grade });
            }
            if (formId && record.dimensions && !record.dimensionId) {
              dimensionPairs.push({
                scopeId: formId,
                name: record.dimensions
              });
            }
          }

          finishIdByKey = await resolveMaterialTaxonomyIds(
            trx,
            "materialFinish",
            "materialSubstanceId",
            finishPairs,
            companyId
          );
          gradeIdByKey = await resolveMaterialTaxonomyIds(
            trx,
            "materialGrade",
            "materialSubstanceId",
            gradePairs,
            companyId
          );
          dimensionIdByKey = await resolveMaterialTaxonomyIds(
            trx,
            "materialDimension",
            "materialFormId",
            dimensionPairs,
            companyId
          );
        }

        const resolveFinishId = (data: {
          materialSubstanceId?: string;
          finish?: string;
        }) =>
          data.materialSubstanceId && data.finish
            ? finishIdByKey.get(
                materialTaxonomyKey(data.materialSubstanceId, data.finish)
              )
            : undefined;

        const resolveGradeId = (data: {
          materialSubstanceId?: string;
          grade?: string;
        }) =>
          data.materialSubstanceId && data.grade
            ? gradeIdByKey.get(
                materialTaxonomyKey(data.materialSubstanceId, data.grade)
              )
            : undefined;

        const resolveDimensionId = (data: {
          materialFormId?: string;
          dimensions?: string;
        }) =>
          data.materialFormId && data.dimensions
            ? dimensionIdByKey.get(
                materialTaxonomyKey(data.materialFormId, data.dimensions)
              )
            : undefined;

        // Rows on the INSERT path whose Unique ID already exists in this
        // company's catalog (e.g. a re-import after the item was deleted,
        // which frees the Unique ID to collide on the un-onConflict'd
        // sub-table inserts) would otherwise abort the whole transaction with
        // an opaque 500. Detect them up front so we can report a clear per-row
        // reason and skip just those rows while the rest still import.
        const candidateReadableIds = [
          ...new Set(
            mappedRecords
              .map((r) => r.readableId)
              .filter((id): id is string => !!id && id.trim() !== "")
          )
        ];
        // readable id with revision → item id, so an update can tell its own
        // key from another item's.
        const existingItemKeys = new Map<string, string>();
        if (candidateReadableIds.length > 0) {
          const existingItems = await trx
            .selectFrom("item")
            .select(["id", "readableId", "revision"])
            .where("companyId", "=", companyId)
            .where(
              "type",
              "=",
              capitalize(table) as
                | "Part"
                | "Service"
                | "Material"
                | "Tool"
                | "Fixture"
                | "Consumable"
            )
            .where("readableId", "in", candidateReadableIds)
            .execute();
          for (const existing of existingItems) {
            existingItemKeys.set(
              getReadableIdWithRevision(existing.readableId, existing.revision),
              existing.id
            );
          }
        }

        for (const [rowIndex, record] of acceptedRows) {
          const item = itemValidator.safeParse(record);

          if (!item.success) {
            summary.errors.push({
              row: rowIndex,
              reason: item.error.issues[0]?.message ?? "Invalid row"
            });
            continue;
          }

          const { id, ...rest } = item.data;
          // A blank Revision cell arrives as "" — not undefined — so the
          // `??` this replaced let it through and the item landed with an
          // empty revision instead of the "0" the wizard advertises as the
          // default. (Unreachable until the route stopped stripping the
          // field, which made `rest.revision` genuinely present-but-empty.)
          // Normalize once, before the dedup key is built from it, so the
          // key and the stored value cannot disagree.
          const revision = rest.revision || "0";
          const readableIdWithRevision = getReadableIdWithRevision(
            item.data.readableId,
            revision
          );

          if (
            externalIdMap.has(getExternalId(id)) &&
            !readableIds.has(readableIdWithRevision)
          ) {
            const existingEntityId = externalIdMap.get(getExternalId(id))!;

            readableIds.add(readableIdWithRevision);
            // Renaming onto another item's readable id would violate
            // item_unique and abort the whole import; refuse just this row.
            const owner = existingItemKeys.get(readableIdWithRevision);
            if (owner && owner !== existingEntityId) {
              summary.errors.push({
                row: rowIndex,
                reason:
                  table === "service"
                    ? `A service named "${item.data.readableId}" already exists.`
                    : `An item with Unique ID "${item.data.readableId}" already exists.`
              });
              continue;
            }
            itemUpdates.push({
              id: existingEntityId,
              data: {
                ...rest,
                revision,
                active: rest.active?.toLowerCase() !== "false",
                unitOfMeasureCode: rest.unitOfMeasureCode || undefined,
                description: rest.description || undefined,
                replenishmentSystem: rest.replenishmentSystem || undefined,
                defaultMethodType: rest.defaultMethodType || undefined,
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              }
            });

            // Existing item: we already know its id, so the supplierPart
            // link can be queued directly.
            if (record.supplierId) {
              supplierPartLinks.push({
                itemId: existingEntityId,
                supplierId: record.supplierId,
                supplierPartId: record.supplierPartId,
                supplierUnitOfMeasureCode: record.supplierUnitOfMeasureCode,
                minimumOrderQuantity: record.minimumOrderQuantity,
                orderMultiple: record.orderMultiple,
                conversionFactor: record.conversionFactor,
                unitPrice: record.unitPrice
              });
            }

            if (record.leadTime) {
              purchasingLeadTimes.push({
                itemId: existingEntityId,
                leadTime: record.leadTime
              });
            }

            if (record.unitCost) {
              itemUnitCosts.push({
                itemId: existingEntityId,
                unitCost: record.unitCost
              });
            }

            if (record.orderMultiple) {
              itemPlanningOrderMultiples.push({
                itemId: existingEntityId,
                orderMultiple: record.orderMultiple
              });
            }

            if (table === "material") {
              const material = materialValidator.safeParse(record);
              if (material.success) {
                materialUpdates.push({
                  id: material.data.readableId,
                  data: {
                    materialSubstanceId:
                      material.data.materialSubstanceId || undefined,
                    materialFormId: material.data.materialFormId || undefined,
                    dimensionId:
                      material.data.dimensionId ||
                      resolveDimensionId(material.data) ||
                      undefined,
                    gradeId:
                      material.data.gradeId ||
                      resolveGradeId(material.data) ||
                      undefined,
                    finishId:
                      material.data.finishId ||
                      resolveFinishId(material.data) ||
                      undefined,
                    companyId,
                    updatedAt: datetime.timestamp(),
                    updatedBy: userId
                  }
                });
              }
            }
          } else if (!readableIds.has(readableIdWithRevision)) {
            readableIds.add(readableIdWithRevision);
            if (existingItemKeys.has(readableIdWithRevision)) {
              summary.errors.push({
                row: rowIndex,
                reason:
                  table === "service"
                    ? `A service named "${item.data.readableId}" already exists. Change the Name or delete the existing service, then re-import.`
                    : `An item with Unique ID "${item.data.readableId}" already exists. Change the Unique ID (and Name) or delete the existing item, then re-import.`
              });
              continue;
            }
            const newItem = {
              ...rest,
              replenishmentSystem: rest.replenishmentSystem ?? "Buy",
              active: rest.active?.toLowerCase() !== "false",
              unitOfMeasureCode: rest.unitOfMeasureCode || undefined,
              description: rest.description || undefined,
              defaultMethodType: rest.defaultMethodType || undefined,
              type: capitalize(table) as
                | "Part"
                | "Service"
                | "Material"
                | "Tool"
                | "Fixture"
                | "Consumable",
              companyId,
              revision,
              createdAt: datetime.timestamp(),
              createdBy: userId
            };
            itemInserts.push(newItem);
            csvIdsForInserts.push(getExternalId(id));
            // New item: id will come back from the bulk insert. Capture
            // supplier-part data and lead time in parallel arrays so we can
            // build the link / lead-time entry once the id is known.
            supplierPartForInserts.push({
              supplierId: record.supplierId,
              supplierPartId: record.supplierPartId,
              supplierUnitOfMeasureCode: record.supplierUnitOfMeasureCode,
              minimumOrderQuantity: record.minimumOrderQuantity,
              orderMultiple: record.orderMultiple,
              conversionFactor: record.conversionFactor,
              unitPrice: record.unitPrice
            });
            leadTimeForInserts.push(record.leadTime);
            orderMultipleForInserts.push(record.orderMultiple);
            unitCostForInserts.push(record.unitCost);

            if (table === "material") {
              const material = materialValidator.safeParse(record);
              if (!material.success) {
                summary.errors.push({
                  row: rowIndex,
                  reason:
                    material.error.issues[0]?.message ?? "Invalid material row"
                });
                continue;
              }
              if (material.success) {
                materialPartialInserts[material.data.readableId!] = {
                  ...material.data,
                  id: material.data.readableId,
                  dimensionId:
                    material.data.dimensionId ||
                    resolveDimensionId(material.data),
                  gradeId:
                    material.data.gradeId || resolveGradeId(material.data),
                  finishId:
                    material.data.finishId || resolveFinishId(material.data),
                  companyId,
                  createdAt: datetime.timestamp(),
                  createdBy: userId
                };
              }
            }
          }
        }

        if (itemInserts.length > 0) {
          const insertedItems = await inChunks(itemInserts, (rows) =>
            trx
              .insertInto("item")
              .values(rows)
              .onConflict((oc) =>
                oc.constraint("item_unique").doUpdateSet({
                  updatedAt: datetime.timestamp(),
                  updatedBy: userId,
                  name: sql`EXCLUDED."name"`,
                  description: sql`EXCLUDED."description"`,
                  mpn: sql`EXCLUDED."mpn"`,
                  active: sql`EXCLUDED."active"`,
                  unitOfMeasureCode: sql`EXCLUDED."unitOfMeasureCode"`,
                  replenishmentSystem: sql`EXCLUDED."replenishmentSystem"`,
                  defaultMethodType: sql`EXCLUDED."defaultMethodType"`,
                  itemTrackingType: sql`EXCLUDED."itemTrackingType"`
                })
              )
              .returning(["id", "readableId"])
              .execute()
          );

          await upsertCsvMappings(
            trx,
            "item",
            insertedItems.map((item, i) => ({
              entityId: item.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );

          if (
            table === "part" ||
            table === "fixture" ||
            table === "tool" ||
            table === "consumable" ||
            table === "service"
          ) {
            const specificInserts = insertedItems.map((item) => ({
              id: item.readableId,
              // `service` has its own `approved` default and a legacy
              // NOT NULL `serviceType` the UI no longer surfaces —
              // `upsertService` writes "External" for the same reason.
              ...(table === "service"
                ? { serviceType: "External" }
                : { approved: true }),
              companyId,
              createdAt: datetime.timestamp(),
              createdBy: userId
            }));

            await inChunks(specificInserts, (rows) =>
              trx
                .insertInto(table)
                .values(rows)
                // Hard-deleting an item does NOT remove its type row: the type
                // tables (part/tool/fixture/consumable) key on readableId and have
                // no FK back to item, so the row is orphaned by (id, companyId).
                // Re-importing that Part Number would otherwise collide on the PK
                // and abort the whole import (the "deleted then re-imported and it
                // failed" case). The orphan already represents this Part Number, so
                // keep it.
                .onConflict((oc: any) =>
                  oc.columns(["id", "companyId"]).doNothing()
                )
                .execute()
            );
          }

          if (
            table === "material" &&
            Object.keys(materialPartialInserts).length > 0
          ) {
            const materialInserts = insertedItems.reduce<
              Database["public"]["Tables"]["material"]["Insert"][]
            >((acc, item) => {
              const materialData = materialPartialInserts[item.readableId];
              if (materialData) {
                acc.push({
                  id: item.readableId,
                  materialSubstanceId:
                    materialData.materialSubstanceId || undefined,
                  materialFormId: materialData.materialFormId || undefined,
                  dimensionId: materialData.dimensionId || undefined,
                  gradeId: materialData.gradeId || undefined,
                  finishId: materialData.finishId || undefined,
                  companyId,
                  createdAt: datetime.timestamp(),
                  createdBy: userId
                });
              }
              return acc;
            }, []);

            await inChunks(materialInserts, (rows) =>
              trx
                .insertInto("material")
                .values(rows)
                // Same orphan-after-delete case as the type insert above: the
                // material row survives an item delete, so re-import must not
                // collide on the (id, companyId) PK.
                .onConflict((oc) => oc.columns(["id", "companyId"]).doNothing())
                .execute()
            );
          }

          // Build supplier-part links and lead-time entries for the items we
          // just inserted. supplierPartForInserts / leadTimeForInserts are
          // parallel to itemInserts; only rows with a supplier produce a
          // link, only rows with a lead time produce a lead-time entry.
          for (let i = 0; i < insertedItems.length; i++) {
            const sp = supplierPartForInserts[i];
            if (sp?.supplierId && insertedItems[i]!.id) {
              supplierPartLinks.push({
                itemId: insertedItems[i]!.id!,
                supplierId: sp.supplierId,
                supplierPartId: sp.supplierPartId,
                supplierUnitOfMeasureCode: sp.supplierUnitOfMeasureCode,
                minimumOrderQuantity: sp.minimumOrderQuantity,
                orderMultiple: sp.orderMultiple,
                conversionFactor: sp.conversionFactor,
                unitPrice: sp.unitPrice
              });
            }
            const leadTime = leadTimeForInserts[i];
            if (leadTime && insertedItems[i]!.id) {
              purchasingLeadTimes.push({
                itemId: insertedItems[i]!.id!,
                leadTime
              });
            }
            const orderMultiple = orderMultipleForInserts[i];
            if (orderMultiple && insertedItems[i]!.id) {
              itemPlanningOrderMultiples.push({
                itemId: insertedItems[i]!.id!,
                orderMultiple
              });
            }
            const unitCost = unitCostForInserts[i];
            if (unitCost && insertedItems[i]!.id) {
              itemUnitCosts.push({
                itemId: insertedItems[i]!.id!,
                unitCost
              });
            }
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            itemInserts: itemInserts.length,
            itemUpdates: itemUpdates.length,
            materialInserts: Object.keys(materialPartialInserts).length,
            materialUpdates: materialUpdates.length
          }
        );

        if (itemUpdates.length > 0) {
          const currentItems = await trx
            .selectFrom("item")
            .select(["id", "readableId"])
            .where(
              "id",
              "in",
              itemUpdates.map((u) => u.id)
            )
            .execute();
          const currentReadableIdMap = new Map(
            currentItems.map((i) => [i.id, i.readableId])
          );

          await updateRowsById(trx, "item", companyId, itemUpdates);

          for (const update of itemUpdates) {
            const oldReadableId = currentReadableIdMap.get(update.id);
            const newReadableId = update.data.readableId;
            if (
              newReadableId &&
              oldReadableId &&
              oldReadableId !== newReadableId
            ) {
              await trx
                .updateTable(table)
                .set({ id: newReadableId })
                .where("id", "=", oldReadableId)
                .where("companyId", "=", companyId)
                .execute();
            }
          }

          if (materialUpdates.length > 0) {
            await updateRowsById(trx, "material", companyId, materialUpdates);
          }
        }

        await writeSupplierPartLinks(trx, supplierPartLinks, companyId, userId);

        await writeItemPurchasingLeadTimes(
          trx,
          purchasingLeadTimes,
          companyId,
          userId
        );

        await writeItemPlanningOrderMultiples(
          trx,
          itemPlanningOrderMultiples,
          companyId,
          userId
        );

        await writeItemUnitCosts(trx, itemUnitCosts, companyId, userId);

        // Items were silently uncounted before — only customer/supplier
        // incremented the summary. Count inserts/updates here so the toast
        // reports the real totals instead of "Imported 0, Updated 0".
        summary.inserted += itemInserts.length;
        summary.updated += itemUpdates.length;
      });

      break;
    }
    case "customerContact": {
      const externalContactIdMap = await getCsvExternalIdMap(
        db,
        "contact",
        companyId
      );
      const externalCustomerIdMap = await getCsvExternalIdMap(
        db,
        "customer",
        companyId
      );

      // With "Require email on customer contacts" on, a row with no email is
      // refused unless it updates a contact that already has one.
      const requireEmail = await isContactEmailRequired(
        db,
        companyId,
        "customer"
      );
      const existingContactIds = [
        ...new Set(
          mappedRecords
            .map((record) => externalContactIdMap.get(record.id!))
            .filter((contactId): contactId is string => !!contactId)
        )
      ];
      const contactIdsWithEmail = new Set(
        requireEmail
          ? (
              await inChunks(existingContactIds, (contactIds) =>
                db
                  .selectFrom("contact")
                  .select(["id", "email"])
                  .where("companyId", "=", companyId)
                  .where("id", "in", contactIds)
                  .execute()
              )
            )
              .filter((row) => !!row.email?.trim())
              .map((row) => row.id)
          : []
      );

      await db.transaction().execute(async (trx) => {
        const contactInserts: Database["public"]["Tables"]["contact"]["Insert"][] =
          [];
        const csvIdsForContactInserts: string[] = [];
        const contactUpdates: {
          id: string;
          data: Database["public"]["Tables"]["contact"]["Update"];
        }[] = [];
        const customerContactInserts: Database["public"]["Tables"]["customerContact"]["Insert"][] =
          [];

        // A contact needs a first name, a last name or an email.
        const isContactValid = (record: {
          firstName?: string | null;
          lastName?: string | null;
          email?: string | null;
        }) =>
          Boolean(
            record.firstName?.trim() ||
            record.lastName?.trim() ||
            record.email?.trim()
          );

        for (const [rowIndex, record] of mappedRecords.entries()) {
          // `companyId` here is the parent's External Company ID; only
          // contact columns are written.
          const { id, companyId: customerId } = record;
          const contactData = pickColumns("contact", record, CONTACT_COLUMNS);
          // A blank cell is left out: a new contact gets NULL, and an
          // updated contact keeps the value it has.
          for (const key of ["firstName", "lastName", "email"] as const) {
            if (!contactData[key]?.trim()) delete contactData[key];
          }
          const existingContactId = externalContactIdMap.get(id!);
          if (
            requireEmail &&
            !contactData.email &&
            !(existingContactId && contactIdsWithEmail.has(existingContactId))
          ) {
            summary.errors.push({
              row: rowIndex,
              reason: CUSTOMER_CONTACT_EMAIL_REQUIRED
            });
            continue;
          }

          if (externalContactIdMap.has(id!)) {
            const existingEntityId = externalContactIdMap.get(id!)!;
            if (isContactValid(contactData)) {
              contactUpdates.push({
                id: existingEntityId,
                data: {
                  ...contactData
                }
              });
            }
          } else if (
            isContactValid(contactData) &&
            externalCustomerIdMap.has(customerId!)
          ) {
            const existingCustomerId = externalCustomerIdMap.get(customerId!)!;
            const contactId = nanoid();
            const newContact = {
              id: contactId,
              ...contactData,
              companyId
            };

            contactInserts.push(newContact);
            csvIdsForContactInserts.push(id!);
            customerContactInserts.push({
              contactId,
              customerId: existingCustomerId,
              companyId,
              customFields: {}
            });
          } else {
            summary.errors.push({
              row: rowIndex,
              reason: isContactValid(contactData)
                ? `No customer found for External Company ID "${customerId}"`
                : "Invalid contact (missing required fields)"
            });
          }
        }

        summary.inserted += contactInserts.length;
        summary.updated += contactUpdates.length;

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            contactInserts: contactInserts.length,
            contactUpdates: contactUpdates.length,
            customerContactInserts: customerContactInserts.length
          }
        );

        if (contactInserts.length > 0) {
          const inserted = await inChunks(contactInserts, (rows) =>
            trx.insertInto("contact").values(rows).returning(["id"]).execute()
          );
          await upsertCsvMappings(
            trx,
            "contact",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForContactInserts[i]!
            })),
            companyId,
            userId
          );
        }

        if (contactUpdates.length > 0) {
          await updateRowsById(trx, "contact", companyId, contactUpdates);
        }

        if (customerContactInserts.length > 0) {
          await inChunks(customerContactInserts, (rows) =>
            trx.insertInto("customerContact").values(rows).execute()
          );
        }
      });

      break;
    }
    case "supplierContact": {
      const externalContactIdMap = await getCsvExternalIdMap(
        db,
        "contact",
        companyId
      );
      const externalSupplierIdMap = await getCsvExternalIdMap(
        db,
        "supplier",
        companyId
      );

      // With "Require email on supplier contacts" on, a row with no email is
      // refused unless it updates a contact that already has one.
      const requireEmail = await isContactEmailRequired(
        db,
        companyId,
        "supplier"
      );
      const existingContactIds = [
        ...new Set(
          mappedRecords
            .map((record) => externalContactIdMap.get(record.id!))
            .filter((contactId): contactId is string => !!contactId)
        )
      ];
      const contactIdsWithEmail = new Set(
        requireEmail
          ? (
              await inChunks(existingContactIds, (contactIds) =>
                db
                  .selectFrom("contact")
                  .select(["id", "email"])
                  .where("companyId", "=", companyId)
                  .where("id", "in", contactIds)
                  .execute()
              )
            )
              .filter((row) => !!row.email?.trim())
              .map((row) => row.id)
          : []
      );

      await db.transaction().execute(async (trx) => {
        const contactInserts: Database["public"]["Tables"]["contact"]["Insert"][] =
          [];
        const csvIdsForContactInserts: string[] = [];
        const contactUpdates: {
          id: string;
          data: Database["public"]["Tables"]["contact"]["Update"];
        }[] = [];
        const supplierContactInserts: Database["public"]["Tables"]["supplierContact"]["Insert"][] =
          [];

        // A contact needs a first name, a last name or an email.
        const isContactValid = (record: {
          firstName?: string | null;
          lastName?: string | null;
          email?: string | null;
        }) =>
          Boolean(
            record.firstName?.trim() ||
            record.lastName?.trim() ||
            record.email?.trim()
          );

        for (const [rowIndex, record] of mappedRecords.entries()) {
          // `companyId` here is the parent's External Company ID; only
          // contact columns are written.
          const { id, companyId: supplierId } = record;
          const contactData = pickColumns("contact", record, CONTACT_COLUMNS);
          // A blank cell is left out: a new contact gets NULL, and an
          // updated contact keeps the value it has.
          for (const key of ["firstName", "lastName", "email"] as const) {
            if (!contactData[key]?.trim()) delete contactData[key];
          }
          const existingContactId = externalContactIdMap.get(id!);
          if (
            requireEmail &&
            !contactData.email &&
            !(existingContactId && contactIdsWithEmail.has(existingContactId))
          ) {
            summary.errors.push({
              row: rowIndex,
              reason: SUPPLIER_CONTACT_EMAIL_REQUIRED
            });
            continue;
          }

          if (externalContactIdMap.has(id!)) {
            const existingEntityId = externalContactIdMap.get(id!)!;
            if (isContactValid(contactData)) {
              contactUpdates.push({
                id: existingEntityId,
                data: {
                  ...contactData
                }
              });
            }
          } else if (
            isContactValid(contactData) &&
            externalSupplierIdMap.has(supplierId!)
          ) {
            const existingSupplierId = externalSupplierIdMap.get(supplierId!)!;
            const contactId = nanoid();
            const newContact = {
              id: contactId,
              ...contactData,
              companyId
            };
            contactInserts.push(newContact);
            csvIdsForContactInserts.push(id!);
            supplierContactInserts.push({
              contactId,
              supplierId: existingSupplierId,
              companyId,
              customFields: {}
            });
          } else {
            summary.errors.push({
              row: rowIndex,
              reason: isContactValid(contactData)
                ? `No supplier found for External Company ID "${supplierId}"`
                : "Invalid contact (missing required fields)"
            });
          }
        }

        summary.inserted += contactInserts.length;
        summary.updated += contactUpdates.length;

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            contactInserts: contactInserts.length,
            contactUpdates: contactUpdates.length,
            supplierContactInserts: supplierContactInserts.length
          }
        );

        if (contactInserts.length > 0) {
          const inserted = await inChunks(contactInserts, (rows) =>
            trx.insertInto("contact").values(rows).returning(["id"]).execute()
          );
          await upsertCsvMappings(
            trx,
            "contact",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForContactInserts[i]!
            })),
            companyId,
            userId
          );
        }

        if (contactUpdates.length > 0) {
          await updateRowsById(trx, "contact", companyId, contactUpdates);
        }

        if (supplierContactInserts.length > 0) {
          await inChunks(supplierContactInserts, (rows) =>
            trx.insertInto("supplierContact").values(rows).execute()
          );
        }
      });

      break;
    }
    case "workCenter": {
      const externalIdMap = await getCsvExternalIdMap(
        db,
        "workCenter",
        companyId
      );
      const workCenterIds = new Set();

      await db.transaction().execute(async (trx) => {
        const workCenterInserts: Database["public"]["Tables"]["workCenter"]["Insert"][] =
          [];
        const csvIdsForInserts: string[] = [];
        const workCenterUpdates: {
          id: string;
          data: Database["public"]["Tables"]["workCenter"]["Update"];
        }[] = [];

        const isWorkCenterValid = (
          record: Record<string, string>
        ): record is Record<string, string> & {
          name: string;
          locationId: string;
        } => {
          return (
            typeof record.name === "string" &&
            record.name.trim() !== "" &&
            typeof record.locationId === "string" &&
            record.locationId.trim() !== ""
          );
        };

        for (const [, record] of acceptedRows) {
          const { id, ...rest } = record;
          if (externalIdMap.has(id!)) {
            const existingEntityId = externalIdMap.get(id!)!;
            if (isWorkCenterValid(rest) && !workCenterIds.has(id)) {
              workCenterIds.add(id);
              workCenterUpdates.push({
                id: existingEntityId,
                data: {
                  ...pickColumns("workCenter", rest, WORK_CENTER_COLUMNS),
                  laborRate: rest.laborRate ? parseFloat(rest.laborRate) : 0,
                  machineRate: rest.machineRate
                    ? parseFloat(rest.machineRate)
                    : 0,
                  overheadRate: rest.overheadRate
                    ? parseFloat(rest.overheadRate)
                    : 0,
                  updatedAt: datetime.timestamp(),
                  updatedBy: userId
                }
              });
            }
          } else if (isWorkCenterValid(rest) && !workCenterIds.has(id)) {
            workCenterIds.add(id);
            workCenterInserts.push({
              ...pickColumns("workCenter", rest, WORK_CENTER_COLUMNS),
              name: rest.name,
              laborRate: rest.laborRate ? parseFloat(rest.laborRate) : 0,
              machineRate: rest.machineRate ? parseFloat(rest.machineRate) : 0,
              overheadRate: rest.overheadRate
                ? parseFloat(rest.overheadRate)
                : 0,
              companyId,
              createdAt: datetime.timestamp(),
              createdBy: userId
            });
            csvIdsForInserts.push(id!);
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            workCenterInserts: workCenterInserts.length,
            workCenterUpdates: workCenterUpdates.length
          }
        );

        if (workCenterInserts.length > 0) {
          const inserted = await inChunks(workCenterInserts, (rows) =>
            trx
              .insertInto("workCenter")
              .values(rows)
              .returning(["id"])
              .execute()
          );
          await upsertCsvMappings(
            trx,
            "workCenter",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );
        }
        if (workCenterUpdates.length > 0) {
          await updateRowsById(trx, "workCenter", companyId, workCenterUpdates);
        }
      });
      break;
    }
    case "process": {
      const externalIdMap = await getCsvExternalIdMap(db, "process", companyId);
      const processIds = new Set();

      await db.transaction().execute(async (trx) => {
        const processInserts: Database["public"]["Tables"]["process"]["Insert"][] =
          [];
        const csvIdsForInserts: string[] = [];
        const processUpdates: {
          id: string;
          data: Database["public"]["Tables"]["process"]["Update"];
        }[] = [];

        // Legacy CSV templates may still use the old Inside/Outside process types.
        const normalizeProcessType = (value: string) =>
          (value === "Inside"
            ? "Process"
            : value === "Outside" || value === "Inside and Outside"
              ? "Outside Processing"
              : value) as Database["public"]["Enums"]["operationType"];

        const validProcessTypes = [
          "Process",
          "Assembly",
          "Inspection",
          "Outside Processing"
        ];

        const isProcessValid = (
          record: Record<string, string>
        ): record is Record<string, string> & {
          name: string;
          processType: string;
        } => {
          return (
            typeof record.name === "string" &&
            record.name.trim() !== "" &&
            typeof record.processType === "string" &&
            validProcessTypes.includes(normalizeProcessType(record.processType))
          );
        };

        for (const [rowIndex, record] of acceptedRows) {
          const { id, ...rest } = record;
          const factorCell = text(rest.defaultStandardFactor);
          const defaultStandardFactor = oneOf(enums.factor, factorCell);
          if (factorCell && !defaultStandardFactor) {
            summary.errors.push({
              row: rowIndex,
              reason: `Invalid Default Standard Factor "${factorCell}"; use ${enums.factor.join(", ")}`
            });
            continue;
          }
          if (externalIdMap.has(id!)) {
            const existingEntityId = externalIdMap.get(id!)!;
            if (isProcessValid(rest) && !processIds.has(id)) {
              processIds.add(id);
              processUpdates.push({
                id: existingEntityId,
                data: {
                  ...pickColumns("process", rest, PROCESS_COLUMNS),
                  defaultStandardFactor,
                  processType: normalizeProcessType(rest.processType),
                  completeAllOnScan:
                    rest.completeAllOnScan?.toLowerCase() === "true",
                  updatedAt: datetime.timestamp(),
                  updatedBy: userId
                }
              });
            }
          } else if (isProcessValid(rest) && !processIds.has(id)) {
            if (!defaultStandardFactor) {
              summary.errors.push({
                row: rowIndex,
                reason: "Default Standard Factor is required"
              });
              continue;
            }
            processIds.add(id);
            processInserts.push({
              ...pickColumns("process", rest, PROCESS_COLUMNS),
              name: rest.name,
              defaultStandardFactor,
              processType: normalizeProcessType(rest.processType),
              completeAllOnScan:
                rest.completeAllOnScan?.toLowerCase() === "true",
              companyId,
              createdAt: datetime.timestamp(),
              createdBy: userId
            });
            csvIdsForInserts.push(id!);
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            processInserts: processInserts.length,
            processUpdates: processUpdates.length
          }
        );

        if (processInserts.length > 0) {
          const inserted = await inChunks(processInserts, (rows) =>
            trx.insertInto("process").values(rows).returning(["id"]).execute()
          );
          await upsertCsvMappings(
            trx,
            "process",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );
        }
        if (processUpdates.length > 0) {
          await updateRowsById(trx, "process", companyId, processUpdates);
        }
      });
      break;
    }
    case "storageUnit": {
      const externalIdMap = await getCsvExternalIdMap(
        db,
        "storageUnit",
        companyId
      );
      // Entities that already carry a csv mapping. externalIntegrationMapping
      // is unique on (entityType, entityId, integration, companyId) — ONE
      // external id per entity — so a name-matched update must NOT attach a
      // second external id to an entity that already has one (it would violate
      // that index and roll back the whole import).
      const alreadyMappedEntityIds = new Set(externalIdMap.values());

      // Stored location of each already-mapped entity. A csv-id match that
      // resolves to a unit in a DIFFERENT location than the row states is a
      // conflict, not a move — used below to reject it instead of silently
      // renaming the wrong unit or crashing on storageUnit_name_locationId_key.
      const mappedEntityIds = Array.from(alreadyMappedEntityIds);
      const entityLocation = new Map<string, string>(
        (mappedEntityIds.length > 0
          ? await db
              .selectFrom("storageUnit")
              .select(["id", "locationId"])
              .where("id", "in", mappedEntityIds)
              .execute()
          : []
        ).map((r) => [r.id, r.locationId])
      );

      // Storage unit names are unique per location
      // (storageUnit_name_locationId_key), so the natural key for both in-file
      // dedup and match-existing-to-update is (locationId + lowercased name).
      const naturalKey = (locationId: string, name: string) =>
        `${locationId}::${name.trim().toLowerCase()}`;

      // Preload existing units for the referenced locations so a name that
      // already exists updates instead of tripping the unique constraint, and
      // so parent references can resolve against pre-existing units.
      const referencedLocationIds = Array.from(
        new Set(
          mappedRecords
            .map((r) => r.locationId)
            .filter(
              (l): l is string => typeof l === "string" && l.trim() !== ""
            )
        )
      );
      const existingUnits =
        referencedLocationIds.length > 0
          ? await db
              .selectFrom("storageUnit")
              .select(["id", "name", "locationId"])
              .where("companyId", "=", companyId)
              .where("locationId", "in", referencedLocationIds)
              .execute()
          : [];
      // (locationId + lowercased name) -> storageUnit id. Grows as we insert,
      // so a child whose parent is defined later in the same file resolves.
      const naturalKeyMap = new Map<string, string>();
      for (const u of existingUnits) {
        naturalKeyMap.set(naturalKey(u.locationId, u.name), u.id);
      }

      // Preload existing storage types (lowercased name -> id). Unmatched
      // names create a company-scoped storageType, mirroring the creatable
      // StorageTypes combobox on the storage-unit form.
      const existingTypes = await db
        .selectFrom("storageType")
        .select(["id", "name"])
        .where("companyId", "=", companyId)
        .execute();
      const storageTypeByName = new Map<string, string>();
      for (const st of existingTypes) {
        storageTypeByName.set(st.name.trim().toLowerCase(), st.id);
      }

      const parseActive = (value: string | undefined): boolean => {
        const v = (value ?? "").trim().toLowerCase();
        // Default active; only explicit falsey values deactivate.
        return !["false", "no", "0", "inactive", "n"].includes(v);
      };
      const parseTypeNames = (value: string | undefined): string[] =>
        (value ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s !== "");

      const seenNaturalKeys = new Set<string>();
      const seenCsvIds = new Set<string>();
      // Parent links are applied in a second pass (after all inserts) so a
      // parent defined later in the same file resolves and a bad parent
      // reports a row error instead of rolling back the whole import.
      const parentIntents: Array<{
        locationId: string;
        childKey: string;
        parentName: string;
        rowIndex: number;
      }> = [];

      await db.transaction().execute(async (trx) => {
        const inserts: Database["public"]["Tables"]["storageUnit"]["Insert"][] =
          [];
        const csvIdsForInserts: string[] = [];
        const updates: {
          id: string;
          data: Database["public"]["Tables"]["storageUnit"]["Update"];
        }[] = [];
        const csvIdsForNameMatchedUpdates: Array<{
          entityId: string;
          externalId: string;
        }> = [];

        // Resolve storage type names to ids, creating any that don't exist.
        const resolveTypeIds = async (names: string[]): Promise<string[]> => {
          const ids: string[] = [];
          for (const name of names) {
            const key = name.toLowerCase();
            let id = storageTypeByName.get(key);
            if (!id) {
              const created = await trx
                .insertInto("storageType")
                .values({
                  id: nanoid(),
                  name,
                  companyId,
                  createdBy: userId,
                  createdAt: datetime.timestamp()
                })
                .returning(["id"])
                .execute();
              id = created[0]?.id ?? undefined;
              if (id) storageTypeByName.set(key, id);
            }
            if (id && !ids.includes(id)) ids.push(id);
          }
          return ids;
        };

        for (const [rowIndex, record] of acceptedRows) {
          const id = record.id ?? "";
          const name = (record.name ?? "").trim();
          const locationId = (record.locationId ?? "").trim();
          const parentName = (record.parentName ?? "").trim();

          if (name === "" || locationId === "") {
            summary.errors.push({
              row: rowIndex,
              reason:
                name === ""
                  ? "Missing required Name"
                  : "Missing required Location"
            });
            continue;
          }
          if (id && seenCsvIds.has(id)) {
            summary.skipped.push({
              row: rowIndex,
              reason: `Duplicate ID "${id}" in file`
            });
            continue;
          }
          const key = naturalKey(locationId, name);
          if (seenNaturalKeys.has(key)) {
            summary.skipped.push({
              row: rowIndex,
              reason: `Duplicate storage unit "${name}" for this location in file`
            });
            continue;
          }
          // Resolve the row to an existing unit. A csv-id match is honored only
          // when it is in the SAME location the row states — a storage unit's
          // location is immutable via import. Updates never touch locationId, so
          // a cross-location id match would otherwise silently rename the unit in
          // its old location (ignoring the CSV Location) or crash the whole
          // import on storageUnit_name_locationId_key.
          const matchedByCsvId = id ? externalIdMap.get(id) : undefined;
          const csvIdLocation =
            matchedByCsvId !== undefined
              ? entityLocation.get(matchedByCsvId)
              : undefined;
          if (
            matchedByCsvId !== undefined &&
            csvIdLocation !== undefined &&
            csvIdLocation !== locationId
          ) {
            summary.errors.push({
              row: rowIndex,
              reason: `Unique ID "${id}" already belongs to a storage unit in a different location; import cannot move a storage unit between locations`
            });
            continue;
          }
          const matchedByName =
            matchedByCsvId === undefined ? naturalKeyMap.get(key) : undefined;
          // An id-matched update renames the unit to `name`. If a DIFFERENT unit
          // in this location already owns that name, the rename would violate
          // storageUnit_name_locationId_key — report it instead of crashing.
          if (matchedByCsvId !== undefined) {
            const nameOwner = naturalKeyMap.get(key);
            if (nameOwner !== undefined && nameOwner !== matchedByCsvId) {
              summary.errors.push({
                row: rowIndex,
                reason: `A different storage unit named "${name}" already exists in this location`
              });
              continue;
            }
          }
          const existingEntityId = matchedByCsvId ?? matchedByName;

          // Blank leaves an existing unit's flag alone; a new unit is nettable.
          const nonNettable = parseCsvNonNettable(record.nonNettable);
          if (nonNettable === "invalid") {
            summary.errors.push({
              row: rowIndex,
              reason: NON_NETTABLE_CELL_ERROR
            });
            continue;
          }

          // Row is valid — claim its dedup slots now (after the guards, so a
          // rejected row never blocks a later legitimate row with the same
          // name/id from being processed).
          seenNaturalKeys.add(key);
          if (id) seenCsvIds.add(id);

          const storageTypeIds = await resolveTypeIds(
            parseTypeNames(record.storageTypeNames)
          );
          const active = parseActive(record.active);
          const nettable =
            typeof nonNettable === "boolean" ? { nettable: !nonNettable } : {};

          if (parentName) {
            parentIntents.push({
              locationId,
              childKey: key,
              parentName,
              rowIndex
            });
          }

          if (existingEntityId !== undefined) {
            // Deliberately does not touch locationId (the match/natural key)
            // to avoid the "cannot move a unit with children" interceptor.
            updates.push({
              id: existingEntityId,
              data: {
                name,
                storageTypeIds,
                active,
                ...nettable,
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              }
            });
            if (
              matchedByCsvId === undefined &&
              id &&
              !alreadyMappedEntityIds.has(existingEntityId)
            ) {
              csvIdsForNameMatchedUpdates.push({
                entityId: existingEntityId,
                externalId: id
              });
              // Guard against two name-matched rows in the same file both
              // trying to first-map the same entity (they can't share a
              // natural key, but belt-and-braces for the unique index).
              alreadyMappedEntityIds.add(existingEntityId);
            }
            naturalKeyMap.set(key, existingEntityId);
          } else {
            const newId = nanoid();
            inserts.push({
              id: newId,
              name,
              locationId,
              storageTypeIds,
              active,
              ...nettable,
              companyId,
              createdBy: userId,
              createdAt: datetime.timestamp()
            });
            csvIdsForInserts.push(id);
            naturalKeyMap.set(key, newId);
          }
        }

        importCsvTableLogger.info(
          "Split the CSV rows into inserts and updates",
          {
            table,
            totalRecords: mappedRecords.length,
            storageUnitInserts: inserts.length,
            storageUnitUpdates: updates.length
          }
        );
        summary.inserted += inserts.length;
        summary.updated += updates.length;

        if (inserts.length > 0) {
          const inserted = await inChunks(inserts, (rows) =>
            trx
              .insertInto("storageUnit")
              .values(rows)
              .returning(["id"])
              .execute()
          );
          await upsertCsvMappings(
            trx,
            "storageUnit",
            inserted.map((row, i) => ({
              entityId: row.id!,
              externalId: csvIdsForInserts[i]!
            })),
            companyId,
            userId
          );
        }
        await updateRowsById(trx, "storageUnit", companyId, updates);
        if (csvIdsForNameMatchedUpdates.length > 0) {
          await upsertCsvMappings(
            trx,
            "storageUnit",
            csvIdsForNameMatchedUpdates,
            companyId,
            userId
          );
        }
      });

      // Second pass: link parents by (locationId + name) now that every unit
      // in the file exists. Individual UPDATEs (outside the insert txn) so an
      // unresolved or cyclic parent reports a row error without discarding the
      // successful imports. The DB same-location / no-cycle interceptors are
      // the final guard; their exceptions are caught per-row.
      for (const intent of parentIntents) {
        const childId = naturalKeyMap.get(intent.childKey);
        const parentId = naturalKeyMap.get(
          naturalKey(intent.locationId, intent.parentName)
        );
        if (!childId) continue;
        if (!parentId) {
          summary.errors.push({
            row: intent.rowIndex,
            reason: `Parent storage unit "${intent.parentName}" not found in the same location`
          });
          continue;
        }
        if (parentId === childId) {
          summary.errors.push({
            row: intent.rowIndex,
            reason: `Storage unit cannot be its own parent`
          });
          continue;
        }
        try {
          await db
            .updateTable("storageUnit")
            .set({
              parentId,
              updatedAt: datetime.timestamp(),
              updatedBy: userId
            })
            .where("id", "=", childId)
            .where("companyId", "=", companyId)
            .execute();
        } catch (parentErr) {
          summary.errors.push({
            row: intent.rowIndex,
            reason: `Could not set parent "${intent.parentName}": ${
              (parentErr as Error).message
            }`
          });
        }
      }
      break;
    }
    case "bom":
    case "operations":
    case "partWithMethod": {
      await importMethods(db, {
        table,
        mappedRecords,
        companyId,
        userId,
        summary,
        can: (gate) => ctx.can(gate)
      });
      break;
    }
    case "unitOfMeasure":
    case "itemPostingGroup":
    case "storageType":
    case "scrapReason":
    case "department": {
      await importConfigLookups(db, {
        table,
        mappedRecords,
        companyId,
        userId,
        summary
      });
      break;
    }
    case "materialSubstance":
    case "materialForm":
    case "materialFinish":
    case "materialGrade":
    case "materialType":
    case "materialDimension": {
      await importMaterialProperties(db, {
        table,
        mappedRecords,
        companyId,
        userId,
        summary
      });
      break;
    }
    case "inventoryQuantity":
    case "batchQuantity":
    case "serialQuantity": {
      await importStockQuantities(db, {
        table,
        mappedRecords,
        companyId,
        userId,
        summary
      });
      break;
    }
    case "payrollPeriodTotal": {
      await importPayrollTotals(db, {
        mappedRecords,
        companyId,
        userId,
        summary
      });
      break;
    }
    case "journalEntry": {
      await importJournalEntries(ctx, { mappedRecords, summary });
      break;
    }
    default: {
      throw new Error(`Invalid table: ${table}`);
    }
  }

  // Attach each failed/skipped row's original CSV cells (keyed by the user's
  // headers) so the results UI renders the exact rows the server parsed — no
  // dependence on a second, client-side parse. `row` is the 0-based index into
  // parsedCsv for both the standard and method importers.
  const withValues = (issues: Array<{ row: number; reason: string }>) =>
    issues.map((issue) => ({ ...issue, values: parsedCsv[issue.row] ?? {} }));

  return {
    success: true,
    inserted: summary.inserted,
    updated: summary.updated,
    errors: withValues(summary.errors),
    skipped: withValues(summary.skipped),
    added: summary.added ?? null,
    warnings: summary.warnings ?? []
  };
}

function capitalize(str: string) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
const convertDocumentLogger = getLogger("erp", "shared", "convert");

export const convertInput = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("methodVersionToActive"),
    id: z.string()
  }),
  z.object({
    type: z.literal("purchaseOrderToPurchaseInvoice"),
    id: z.string()
  }),
  z.object({
    type: z.literal("quoteToSalesOrder"),
    id: z.string(),
    purchaseOrderNumber: z.string().optional(),
    // Only `quantity` is trusted (it selects a quantity break). Every financial
    // field is derived server-side from quoteLinePrice in the handler; the money
    // fields below are accepted-but-ignored for backward compatibility with
    // existing clients that still send them.
    selectedLines: z.record(
      z.string(),
      z.object({
        quantity: z.number().min(0),
        netUnitPrice: z.number().optional(),
        convertedNetUnitPrice: z.number().optional(),
        addOn: z.number().optional(),
        convertedAddOn: z.number().optional(),
        taxableAddOn: z.number().optional(),
        convertedTaxableAddOn: z.number().optional(),
        shippingCost: z.number().optional(),
        convertedShippingCost: z.number().optional(),
        leadTime: z.number().optional()
      })
    ),
    digitalQuoteAcceptedBy: z.string().optional(),
    digitalQuoteAcceptedByEmail: z.string().optional()
  }),

  z.object({
    type: z.literal("salesOrderToSalesInvoice"),
    id: z.string()
  }),
  z.object({
    type: z.literal("salesRfqToQuote"),
    id: z.string()
  }),
  z.object({
    type: z.literal("shipmentToSalesInvoice"),
    id: z.string()
  }),
  z.object({
    type: z.literal("supplierQuoteToPurchaseOrder"),
    id: z.string(),
    selectedLines: z.record(
      z.string(),
      z.object({
        leadTime: z.number(),
        quantity: z.number(),
        shippingCost: z.number(),
        supplierShippingCost: z.number(),
        supplierUnitPrice: z.number(),
        supplierTaxAmount: z.number(),
        // Mirrors selectedLineSchema in purchasing.models.ts — a 0..1 fraction.
        // Left optional so existing clients keep working; resolveTaxPercent
        // derives it from the amount rather than storing 0 beside a real one.
        taxPercent: z.number().min(0).max(1).optional().default(0),
        unitPrice: z.number()
      })
    )
  }),
  z.object({
    type: z.literal("warehouseTransferToShipment"),
    id: z.string()
  }),
  z.object({
    type: z.literal("warehouseTransferToReceipt"),
    id: z.string()
  })
]);

/**
 * taxPercent and the tax amount are one value pair — a write that sets one sets
 * both. The payload's rate is optional for client compatibility, so when a
 * client sends a real amount without a rate, derive the rate once from the
 * canonical denominator (unit price x quantity + shipping) instead of storing 0
 * next to it, which the form would then treat as "no tax" and zero out.
 */
function resolveTaxPercent(line: {
  taxPercent?: number;
  supplierTaxAmount: number;
  supplierUnitPrice: number;
  quantity: number;
  supplierShippingCost: number;
}): number {
  if (line.taxPercent) return line.taxPercent;
  if (!line.supplierTaxAmount) return 0;
  return deriveRate(
    line.supplierTaxAmount,
    line.supplierUnitPrice * line.quantity + line.supplierShippingCost
  );
}

/**
 * A converted line's rate: its code's charged rate on the new document's
 * date, so the rate agrees with the document's tax point (sales posting
 * refuses a mismatch). A line with no code keeps its rate, and so does one
 * whose code has no component in force then: posting refuses that line with
 * a message that names the code.
 */
async function convertedTaxPercent(
  trx: KyselyTx,
  companyId: string,
  taxCodeIds: ReadonlyArray<string | null | undefined>,
  date: string
): Promise<
  (line: { taxCodeId: string | null; taxPercent: number | null }) => number
> {
  const codes = await loadTaxCodes(trx, companyId, taxCodeIds, date);
  return (line) => {
    const code = line.taxCodeId ? codes.get(line.taxCodeId) : undefined;
    return code && code.components.length > 0
      ? chargedTaxPercent(code, date)
      : (line.taxPercent ?? 0);
  };
}

/**
 * Where an order's goods go, for the invoice's customer ship-to: a drop
 * shipment's own location, else the order header's ship-to. The same rule as
 * `resolveSalesOrderShipTo` (sales rules) — never the bill-to.
 */
function orderShipToCustomerLocationId(
  order: { customerLocationId: string | null },
  orderShipment: { dropShipment: boolean; customerLocationId: string | null }
): string | null {
  return orderShipment.dropShipment
    ? orderShipment.customerLocationId
    : order.customerLocationId;
}

/** Base-currency settlement decimals; sales line charges are stored in base. */
async function baseCurrencyDecimals(
  trx: Transaction<KyselyDatabase>,
  companyId: string
): Promise<number> {
  const company = await trx
    .selectFrom("company")
    .select("baseCurrencyCode")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  return currencyDecimals(trx, companyId, company.baseCurrencyCode);
}

type BilledLineCharges = Map<string, Record<string, number>>;

function sumBilledLineCharges<Row extends { lineId: string | null }>(
  rows: Row[],
  fields: (keyof Row & string)[]
): BilledLineCharges {
  const byLine: BilledLineCharges = new Map();
  for (const row of rows) {
    if (!row.lineId) continue;
    const billed = byLine.get(row.lineId) ?? {};
    for (const field of fields) {
      billed[field] = (billed[field] ?? 0) + Number(row[field] ?? 0);
    }
    byLine.set(row.lineId, billed);
  }
  return byLine;
}

/**
 * What a sales order's non-voided invoices already bill of its flat charges:
 * the order's shipping, and each line's add-ons and shipping. Locks the order
 * row first, so two conversions of one order run one after the other and the
 * second sees what the first billed.
 */
async function billedSalesOrderCharges(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  salesOrderId: string
) {
  await trx
    .selectFrom("salesOrder")
    .select("id")
    .where("id", "=", salesOrderId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();

  const lines = await trx
    .selectFrom("salesInvoiceLine")
    .innerJoin("salesInvoice", "salesInvoice.id", "salesInvoiceLine.invoiceId")
    .select([
      "salesInvoiceLine.invoiceId",
      "salesInvoiceLine.salesOrderLineId as lineId",
      "salesInvoiceLine.addOnCost",
      "salesInvoiceLine.nonTaxableAddOnCost",
      "salesInvoiceLine.shippingCost"
    ])
    .where("salesInvoiceLine.salesOrderId", "=", salesOrderId)
    .where("salesInvoiceLine.companyId", "=", companyId)
    .where("salesInvoice.status", "!=", "Voided")
    .execute();

  const invoiceIds = [...new Set(lines.map((line) => line.invoiceId))];
  const shipping =
    invoiceIds.length > 0
      ? await trx
          .selectFrom("salesInvoiceShipment")
          .select("shippingCost")
          .where("id", "in", invoiceIds)
          .where("companyId", "=", companyId)
          .execute()
      : [];

  return {
    orderShipping: shipping.reduce(
      (sum, row) => sum + Number(row.shippingCost ?? 0),
      0
    ),
    lines: sumBilledLineCharges(lines, [
      "addOnCost",
      "nonTaxableAddOnCost",
      "shippingCost"
    ])
  };
}

/**
 * What a purchase order's non-voided invoices already bill of its flat
 * charges: the supplier's shipping, and each line's shipping and tax. Locks
 * the order row first, like `billedSalesOrderCharges`.
 */
async function billedPurchaseOrderCharges(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  purchaseOrderId: string
) {
  await trx
    .selectFrom("purchaseOrder")
    .select("id")
    .where("id", "=", purchaseOrderId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();

  const lines = await trx
    .selectFrom("purchaseInvoiceLine")
    .innerJoin(
      "purchaseInvoice",
      "purchaseInvoice.id",
      "purchaseInvoiceLine.invoiceId"
    )
    .select([
      "purchaseInvoiceLine.invoiceId",
      "purchaseInvoiceLine.purchaseOrderLineId as lineId",
      "purchaseInvoiceLine.supplierShippingCost",
      "purchaseInvoiceLine.supplierTaxAmount"
    ])
    .where("purchaseInvoiceLine.purchaseOrderId", "=", purchaseOrderId)
    .where("purchaseInvoiceLine.companyId", "=", companyId)
    .where("purchaseInvoice.status", "!=", "Voided")
    .execute();

  const invoiceIds = [...new Set(lines.map((line) => line.invoiceId))];
  const shipping =
    invoiceIds.length > 0
      ? await trx
          .selectFrom("purchaseInvoiceDelivery")
          .select("supplierShippingCost")
          .where("id", "in", invoiceIds)
          .where("companyId", "=", companyId)
          .execute()
      : [];

  return {
    orderShipping: shipping.reduce(
      (sum, row) => sum + Number(row.supplierShippingCost ?? 0),
      0
    ),
    lines: sumBilledLineCharges(lines, [
      "supplierShippingCost",
      "supplierTaxAmount"
    ])
  };
}

/**
 * Locks every make method version of the items, in id order, and returns
 * them. A writer that changes a version's status, or writes into a version
 * because of its status, reads the status here and not before: one id order
 * for every writer means two of them wait rather than deadlock. NO KEY UPDATE
 * leaves BOM lines elsewhere that point at these versions free to be written.
 */
export async function lockItemMakeMethods(
  db: Kysely<DB>,
  args: { itemIds: string[]; companyId: string }
) {
  const itemIds = [...new Set(args.itemIds)];
  if (itemIds.length === 0) return [];
  return db
    .selectFrom("makeMethod")
    .select(["id", "itemId", "version", "status", "changeOrderId"])
    .where("itemId", "in", itemIds)
    .where("companyId", "=", args.companyId)
    .orderBy("id")
    .forNoKeyUpdate()
    .execute();
}

/** `id` for the three document-to-invoice conversions, `convertedId` for the rest. */
export type ConvertResult = { id?: string; convertedId?: string };

/**
 * Each conversion needs Create (or more) on the page of the document it makes.
 * Checked only when a caller's client reaches the posting; a system caller's
 * service function gates on the same constant (`quoteToSalesOrderPermission`).
 */
export const convertDocumentPermission = {
  by: "type",
  rules: {
    // `activateMethodVersion` passes the item's row rule instead: a keyed
    // rule names one page, and a method's page is its item's type.
    methodVersionToActive: Permissions.Parts.Parts.Edit,
    purchaseOrderToPurchaseInvoice: Permissions.Invoicing.PurchaseInvoices.Edit,
    quoteToSalesOrder: quoteToSalesOrderPermission,
    salesOrderToSalesInvoice: Permissions.Invoicing.SalesInvoices.Edit,
    salesRfqToQuote: salesRfqToQuotePermission,
    shipmentToSalesInvoice: Permissions.Invoicing.SalesInvoices.Edit,
    supplierQuoteToPurchaseOrder: supplierQuoteToPurchaseOrderPermission,
    warehouseTransferToShipment: Permissions.all(
      Permissions.Inventory.WarehouseTransfers.Edit,
      Permissions.Inventory.Shipments.Create
    ),
    warehouseTransferToReceipt: Permissions.all(
      Permissions.Inventory.WarehouseTransfers.Edit,
      Permissions.Inventory.Receipts.Create
    )
  }
} satisfies PermissionRule<z.output<typeof convertInput>>;

/** Converts one document into the next (quote → order, order → invoice, …). */
export async function convertDocument(
  ctx: ServiceContext,
  raw: z.input<typeof convertInput>
) {
  const payload = convertInput.parse(raw);

  const { type, id } = payload;
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  let convertedId = "";

  convertDocumentLogger.info("convert", { type, id, companyId, userId });

  switch (payload.type) {
    case "methodVersionToActive": {
      const makeMethodId = id;
      const makeMethod = await maybeSingle(db, "makeMethod", {
        id: makeMethodId,
        companyId
      });
      if (makeMethod.error) throw new Error(makeMethod.error.message);
      if (!makeMethod.data)
        throw new NotFoundError({ message: "Make method not found" });
      const { itemId } = makeMethod.data;

      if (await isStrictBackflush(db, companyId)) {
        await assertMethodHasPullFrom(db, { makeMethodId, companyId });
      }

      const [draftQuotes, draftJobs] = await inOrder([
        () => many(db, "quote", { companyId, status: "Draft" }),
        () => many(db, "job", { companyId, status: "Draft" })
      ]);

      if (draftQuotes.error) throw new Error(draftQuotes.error.message);
      if (draftJobs.error) throw new Error(draftJobs.error.message);

      await db.transaction().execute(async (trx) => {
        // The statuses are read under the lock: an activation that waited
        // for another archives the version that one made Active.
        const versions = await lockItemMakeMethods(trx, {
          itemIds: [itemId],
          companyId
        });
        const current = versions.find((version) => version.id === makeMethodId);
        if (!current)
          throw new NotFoundError({ message: "Make method not found" });
        if (!makeMethodStatus.can(current.status, "Active")) {
          throw new ValidationError({
            message: makeMethodStatus.refusal(current.status, "Active")
          });
        }
        const others = versions.filter(
          (version) => version.id !== makeMethodId
        );
        const activeMakeMethodIds = others
          .filter((version) => version.status === "Active")
          .map((version) => version.id);
        const relatedMakeMethodIds = others
          .filter(
            (version) =>
              version.status === "Active" || version.status === "Draft"
          )
          .map((version) => version.id);

        if (activeMakeMethodIds.length > 0) {
          await trx
            .updateTable("makeMethod")
            .set({ status: "Archived" })
            .where("id", "in", activeMakeMethodIds)
            .where("companyId", "=", companyId)
            .where(
              "status",
              "in",
              makeMethodStatus.from("Archived", ["Active"])
            )
            .execute();
        }

        await trx
          .updateTable("makeMethod")
          .set({ status: "Active" })
          .where("id", "=", makeMethodId)
          .where("companyId", "=", companyId)
          .execute();

        if (relatedMakeMethodIds.length > 0) {
          await trx
            .updateTable("methodMaterial")
            .set({ materialMakeMethodId: makeMethodId })
            .where("materialMakeMethodId", "in", relatedMakeMethodIds)
            .where("companyId", "=", companyId)
            .execute();
        }
      });

      break;
    }
    case "purchaseOrderToPurchaseInvoice": {
      const purchaseOrderId = id;
      const [
        purchaseOrder,
        purchaseOrderLines,
        purchaseOrderPayment,
        purchaseOrderDelivery
      ] = await inOrder([
        () =>
          maybeSingle(db, "purchaseOrder", {
            id: purchaseOrderId,
            companyId
          }),
        () => many(db, "purchaseOrderLine", { purchaseOrderId, companyId }),
        () =>
          maybeSingle(db, "purchaseOrderPayment", {
            id: purchaseOrderId,
            companyId
          }),
        () =>
          maybeSingle(db, "purchaseOrderDelivery", {
            id: purchaseOrderId,
            companyId
          })
      ]);

      if (!purchaseOrder.data)
        throw new NotFoundError({ message: "Purchase order not found" });
      if (purchaseOrderLines.error)
        throw new Error(purchaseOrderLines.error.message);
      if (!purchaseOrderPayment.data)
        throw new NotFoundError({
          message: "Purchase order payment not found"
        });
      if (!purchaseOrderDelivery.data)
        throw new NotFoundError({
          message: "Purchase order delivery not found"
        });

      // Short-closed lines ("Stop Receiving") and every line of a Closed
      // order only bill what was received, so quantities go through
      // purchaseOrderLineRemainingToInvoice rather than the generated
      // quantityToInvoice column (ordered - invoiced).
      const orderStatus = purchaseOrder.data.status;
      const remainingToInvoice = (
        line: NonNullable<(typeof purchaseOrderLines)["data"]>[number]
      ) => purchaseOrderLineRemainingToInvoice(orderStatus, line);
      const uninvoicedLines = purchaseOrderLines?.data?.reduce<
        (typeof purchaseOrderLines)["data"]
      >((acc, line) => {
        if (line && !line.invoicedComplete && remainingToInvoice(line) > 0) {
          acc.push(line);
        }

        return acc;
      }, []);

      if (!uninvoicedLines || uninvoicedLines.length === 0) {
        throw new ValidationError({
          message:
            "No lines available to invoice. All lines may already be marked as invoiced complete."
        });
      }

      const uninvoicedSubtotal = uninvoicedLines.reduce((acc, line) => {
        if (line?.unitPrice) {
          acc += remainingToInvoice(line) * line.unitPrice;
        }

        return acc;
      }, 0);

      let purchaseInvoiceId = "";

      await db.transaction().execute(async (trx) => {
        purchaseInvoiceId = await getNextSequence(
          trx,
          "purchaseInvoice",
          companyId
        );
        // Flat charges bill once across partial invoices (flatChargeShare).
        // Supplier amounts are in the order's currency.
        const billed = await billedPurchaseOrderCharges(
          trx,
          companyId,
          purchaseOrderId
        );
        const decimals = await currencyDecimals(
          trx,
          companyId,
          purchaseOrder.data!.currencyCode ?? "USD"
        );

        const dateIssued = datetime
          .today(await resolveCompanyTimeZone(trx, companyId))
          .toString();
        // The supplier's tax amount stays; the rate is the code's on the
        // invoice's date, the posting's tax point.
        const taxPercentOf = await convertedTaxPercent(
          trx,
          companyId,
          uninvoicedLines.map((line) => line.taxCodeId),
          dateIssued
        );

        const purchaseInvoice = await trx
          .insertInto("purchaseInvoice")
          .values({
            invoiceId: purchaseInvoiceId!,
            status: "Draft",
            supplierId: purchaseOrder.data!.supplierId,
            supplierReference: purchaseOrder.data!.supplierReference ?? "",
            invoiceSupplierId: purchaseOrderPayment.data!.invoiceSupplierId,
            invoiceSupplierContactId:
              purchaseOrderPayment.data!.invoiceSupplierContactId,
            invoiceSupplierLocationId:
              purchaseOrderPayment.data!.invoiceSupplierLocationId,
            locationId: purchaseOrderDelivery.data!.locationId,
            paymentTermId: purchaseOrderPayment.data!.paymentTermId,
            currencyCode: purchaseOrder.data!.currencyCode ?? "USD",
            dateIssued,
            exchangeRate: purchaseOrder.data!.exchangeRate ?? 1,
            subtotal: uninvoicedSubtotal ?? 0,
            supplierInteractionId: purchaseOrder.data!.supplierInteractionId,
            totalDiscount: 0,
            totalAmount: uninvoicedSubtotal ?? 0,
            totalTax: 0,
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!purchaseInvoice.id)
          throw new Error("Purchase invoice not created");
        purchaseInvoiceId = purchaseInvoice.id;

        await trx
          .insertInto("purchaseInvoiceDelivery")
          .values({
            id: purchaseInvoiceId,
            locationId: purchaseOrderDelivery.data!.locationId,
            supplierShippingCost: flatChargeShare({
              charge: purchaseOrderDelivery.data!.supplierShippingCost ?? 0,
              billed: billed.orderShipping,
              quantity: 1,
              remainingQuantity: 1,
              orderedQuantity: 1,
              decimals
            }),
            shippingMethodId: purchaseOrderDelivery.data!.shippingMethodId,
            shippingTermId: purchaseOrderDelivery.data!.shippingTermId,
            incoterm: purchaseOrderDelivery.data!.incoterm,
            incotermLocation: purchaseOrderDelivery.data!.incotermLocation,
            companyId,
            updatedBy: userId
          })
          .execute();

        const purchaseInvoiceLines: Database["public"]["Tables"]["purchaseInvoiceLine"]["Insert"][] =
          uninvoicedLines.map((line) => {
            const lineBilled = billed.lines.get(line.id) ?? {};
            const quantity = remainingToInvoice(line);
            const share = (charge: number | null, field: string) =>
              flatChargeShare({
                charge: charge ?? 0,
                billed: lineBilled[field] ?? 0,
                quantity,
                remainingQuantity:
                  (line.purchaseQuantity ?? 0) - (line.quantityInvoiced ?? 0),
                orderedQuantity: line.purchaseQuantity,
                decimals
              });
            return {
              invoiceId: purchaseInvoiceId,
              invoiceLineType: line.purchaseOrderLineType,
              purchaseOrderId: line.purchaseOrderId,
              purchaseOrderLineId: line.id,
              itemId: line.itemId,
              locationId: line.locationId,
              storageUnitId: line.storageUnitId,
              accountId: line.accountId,
              costCenterId: line.costCenterId,
              projectId: line.projectId,
              projectElementId: line.projectElementId,
              assetId: line.assetId,
              description: line.description,
              quantity,
              supplierUnitPrice: line.supplierUnitPrice ?? 0,
              supplierShippingCost: share(
                line.supplierShippingCost,
                "supplierShippingCost"
              ),
              supplierTaxAmount: share(
                line.supplierTaxAmount,
                "supplierTaxAmount"
              ),
              // The rate is invariant under proration; only the amount scales
              taxPercent: taxPercentOf(line),
              taxCodeId: line.taxCodeId,
              purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
              inventoryUnitOfMeasureCode: line.inventoryUnitOfMeasureCode,
              conversionFactor: line.conversionFactor,
              exchangeRate: line.exchangeRate ?? 1,
              jobOperationId: line.jobOperationId,
              sortOrder: line.sortOrder ?? 1,
              companyId,
              createdBy: userId
            };
          });

        await trx
          .insertInto("purchaseInvoiceLine")
          .values(purchaseInvoiceLines)
          .execute();
      });

      return { id: purchaseInvoiceId };
    }
    case "quoteToSalesOrder": {
      const {
        selectedLines,
        purchaseOrderNumber,
        digitalQuoteAcceptedBy,
        digitalQuoteAcceptedByEmail
      } = payload;
      const [
        quote,
        quoteLines,
        quoteLinePrices,
        quotePayment,
        quoteShipping,
        company
      ] = await inOrder([
        () => single(db, "quote", { id, companyId }),
        // Read in full: the direct connection has no row cap to page around.
        () => many(db, "quoteLine", { quoteId: id, companyId }),
        () => many(db, "quoteLinePrice", { quoteId: id, companyId }),
        () => single(db, "quotePayment", { id, companyId }),
        () => single(db, "quoteShipment", { id, companyId }),
        () => single(db, "company", { id: companyId })
      ]);

      if (quote.error)
        throw new NotFoundError({ message: `Quote with id ${id} not found` });
      if (quoteLines.error || !quoteLines.data)
        throw new NotFoundError({
          message: `Quote Lines with id ${id} not found`
        });
      if (quoteLinePrices.error || !quoteLinePrices.data)
        throw new NotFoundError({
          message: `Quote line prices with id ${id} not found`
        });
      const quoteLineRows = quoteLines.data;
      if (quotePayment.error)
        throw new NotFoundError({
          message: `Quote payment with id ${id} not found`
        });
      if (quoteShipping.error)
        throw new NotFoundError({
          message: `Quote shipping with id ${id} not found`
        });

      // SECURITY: every financial field on the resulting sales order line is
      // derived here from the canonical quoteLinePrice rows, keyed by
      // (quoteLineId, quantity). The digital-quote accept endpoint is
      // unauthenticated, so the client `selectedLines` payload is trusted only
      // as a selection of quantity break — never as a source of prices. Do not
      // read money fields (netUnitPrice, shippingCost, addOn, …) from it.
      const canonicalPriceByLineQty = new Map<
        string,
        NonNullable<typeof quoteLinePrices.data>[number]
      >();
      for (const price of quoteLinePrices.data ?? []) {
        canonicalPriceByLineQty.set(
          `${price.quoteLineId}:${price.quantity}`,
          price
        );
      }

      const computeAddOns = (
        additionalCharges: unknown,
        quantity: number
      ): { addOn: number; taxableAddOn: number } => {
        const charges =
          (additionalCharges as Record<
            string,
            { amounts?: Record<string, number>; taxable?: boolean }
          > | null) ?? {};
        let addOn = 0;
        let taxableAddOn = 0;
        for (const charge of Object.values(charges)) {
          const amount = Number(charge?.amounts?.[quantity] ?? 0) || 0;
          addOn += amount;
          if (charge?.taxable !== false) taxableAddOn += amount;
        }
        return { addOn, taxableAddOn };
      };

      let insertedSalesOrderId = "";
      await db.transaction().execute(async (trx) => {
        const todayDate = datetime.today(
          await resolveCompanyTimeZone(trx, companyId)
        );
        const today = todayDate.toString();
        const salesOrderId = await getNextSequence(
          trx,
          "salesOrder",
          companyId
        );
        const taxPercentOf = await convertedTaxPercent(
          trx,
          companyId,
          quoteLineRows.map((line) => line.taxCodeId),
          today
        );

        // Check if any selected lines have quantity 0
        const hasZeroQuantityLines = quoteLineRows.some(
          (line) =>
            line.id &&
            selectedLines &&
            line.id in selectedLines &&
            selectedLines[line.id]!.quantity === 0
        );

        // Only the selected lines become sales order lines below. A No Quote
        // line is never offered to the customer, so it never converts —
        // whatever the (unauthenticated) selection payload says.
        const selectedQuoteLines = quoteLineRows.filter(
          (line) =>
            line.id &&
            line.status !== "No Quote" &&
            selectedLines &&
            line.id in selectedLines &&
            selectedLines[line.id]!.quantity > 0
        );

        // Never create an empty order: the share page gates Accept, but this
        // payload comes from an unauthenticated endpoint.
        if (selectedQuoteLines.length === 0) {
          throw new Error("No quote lines selected to convert");
        }

        // Services are never shipped — a service-only order goes straight to
        // "To Invoice" so it isn't stuck waiting on a shipment that can't happen.
        const hasShippableLine = selectedQuoteLines.some(
          (line) => line.itemType !== "Service"
        );
        const salesOrderStatus = hasShippableLine
          ? "To Ship and Invoice"
          : "To Invoice";

        const locationId = await quoteOrderLocationId(trx, companyId, {
          locationId: quote.data.locationId,
          shipmentLocationId: quoteShipping.data.locationId
        });
        if (!locationId) {
          throw new Error("The company has no location for the sales order");
        }

        const salesOrder = await trx
          .insertInto("salesOrder")
          .values([
            {
              salesOrderId,
              revisionId: 0,
              orderDate: today,
              customerId: quote.data.customerId,
              customerContactId: quote.data.customerContactId,
              customerEngineeringContactId:
                quote.data.customerEngineeringContactId,
              customerLocationId: quote.data.customerLocationId,
              customerReference: purchaseOrderNumber ?? "",
              locationId,
              salesPersonId: quote.data.salesPersonId ?? userId,
              status: salesOrderStatus,
              createdBy: userId,
              companyId: companyId,
              currencyCode:
                quote.data.currencyCode ??
                company.data?.baseCurrencyCode ??
                "USD",
              externalNotes: toJson(quote.data.externalNotes),
              internalNotes: toJson(quote.data.internalNotes),
              exchangeRate: quote.data.exchangeRate ?? 1,
              exchangeRateUpdatedAt:
                quote.data.exchangeRateUpdatedAt ?? datetime.timestamp(),
              opportunityId: quote.data.opportunityId
            }
          ])
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!salesOrder.id) {
          throw new Error("sales order is not created");
        }
        insertedSalesOrderId = salesOrder.id;

        // Copy quotePayment data to salesOrderPayment
        await trx
          .insertInto("salesOrderPayment")
          .values({
            ...quotePayment.data,
            id: insertedSalesOrderId
          })
          .execute();

        // One read for every picked line's default bin, keyed by item and location.
        const pickedLines = selectedQuoteLines.flatMap((line) => {
          return line.id && line.itemId && line.methodType !== "Make to Order"
            ? [
                {
                  id: line.id,
                  itemId: line.itemId,
                  locationId: line.locationId ?? locationId
                }
              ]
            : [];
        });
        const pickMethods = pickedLines.length
          ? await trx
              .selectFrom("pickMethod")
              .where(
                "itemId",
                "in",
                pickedLines.map((line) => line.itemId)
              )
              .where(
                "locationId",
                "in",
                pickedLines.map((line) => line.locationId)
              )
              .where("companyId", "=", companyId)
              // A line never ships from a non-nettable (quarantine) default.
              .where("defaultStorageUnitId", "in", (eb) =>
                eb
                  .selectFrom("storageUnit")
                  .select("storageUnit.id")
                  .where("storageUnit.companyId", "=", companyId)
                  .where("storageUnit.effectiveNettable", "=", true)
              )
              .select(["itemId", "locationId", "defaultStorageUnitId"])
              .execute()
          : [];
        const defaultBinByItemLocation = new Map(
          pickMethods.map((pm) => [
            `${pm.itemId}:${pm.locationId}`,
            pm.defaultStorageUnitId
          ])
        );
        const pickMethodDefaultsByLineId = new Map(
          pickedLines.map((line) => [
            line.id,
            defaultBinByItemLocation.get(`${line.itemId}:${line.locationId}`) ??
              null
          ])
        );
        // With no default bin, a line ships from the bin that holds the stock,
        // as the order line form fills it.
        const chooseSourceStorageUnit = await shipmentSourceBinChooser(trx, {
          companyId,
          lines: pickedLines.filter(
            (line) => !pickMethodDefaultsByLineId.get(line.id)
          )
        });
        const sourceStorageUnitId = (
          line: (typeof selectedQuoteLines)[number],
          quantity: number
        ) =>
          pickMethodDefaultsByLineId.get(line.id!) ??
          (pickMethodDefaultsByLineId.has(line.id!)
            ? chooseSourceStorageUnit({
                itemId: line.itemId!,
                locationId: line.locationId ?? locationId,
                storageUnitId: null,
                quantity
              })
            : null);

        const salesOrderLineInserts: Database["public"]["Tables"]["salesOrderLine"]["Insert"][] =
          selectedQuoteLines.map((line) => {
            const selectedQuantity = selectedLines![line.id!]!.quantity;
            const price = canonicalPriceByLineQty.get(
              `${line.id}:${selectedQuantity}`
            );
            if (!price) {
              throw new Error(
                `No quote price found for line ${line.id} at quantity ${selectedQuantity}`
              );
            }
            const { addOn, taxableAddOn } = computeAddOns(
              line.additionalCharges,
              price.quantity
            );
            return {
              id: line.id,
              salesOrderId: insertedSalesOrderId,
              salesOrderLineType: line.itemType as "Part",
              addOnCost: taxableAddOn,
              nonTaxableAddOnCost: addOn - taxableAddOn,
              description: line.description,
              itemId: line.itemId,
              // The quote line's part number choice and the customer's number
              // it quoted, so the order prints like the quote.
              partNumberDisplay: line.partNumberDisplay,
              customerPartId: line.customerPartId?.trim() || null,
              customerPartRevision: line.customerPartId?.trim()
                ? line.customerPartRevision
                : null,
              locationId: line.locationId ?? locationId,
              methodType: line.methodType,
              storageUnitId: sourceStorageUnitId(line, price.quantity),
              internalNotes: toJson(line.internalNotes),
              externalNotes: toJson(line.externalNotes),
              saleQuantity: price.quantity,
              status: "Ordered",
              unitOfMeasureCode: line.unitOfMeasureCode,
              unitPrice: price.netUnitPrice ?? 0,
              // How the quoted price was reached, carried onto the order.
              priceTrace: toJson(
                quoteToOrderPriceTrace(
                  price.priceTrace,
                  price.unitPrice ?? 0,
                  price.netUnitPrice ?? 0,
                  price.discountPercent ?? 0
                )
              ),
              promisedDate: todayDate
                .add({ days: price.leadTime ?? 0 })
                .toString(),
              createdBy: userId,
              companyId,
              exchangeRate: quote.data.exchangeRate ?? 1,
              taxPercent: taxPercentOf(line),
              taxCodeId: line.taxCodeId,
              shippingCost: price.shippingCost ?? 0,
              sortOrder: line.sortOrder ?? 1,
              configuration: toJson(line.configuration)
            };
          });

        // The order is promised when its last line is: the latest line
        // promise (today + that line's quoted lead time). A requested date
        // the quote already carries is the customer's and is kept.
        const receiptPromisedDate =
          salesOrderLineInserts
            .map((insert) => insert.promisedDate)
            .filter((date): date is string => !!date)
            .sort()
            .at(-1) ?? null;

        // Copy quoteShipment data to salesOrderShipment
        await trx
          .insertInto("salesOrderShipment")
          .values({
            ...quoteShipping.data,
            id: insertedSalesOrderId,
            locationId: quoteShipping.data.locationId ?? locationId,
            receiptRequestedDate:
              quoteShipping.data.receiptRequestedDate ?? receiptPromisedDate,
            receiptPromisedDate
          })
          .execute();

        if (salesOrderLineInserts.length > 0) {
          await trx
            .insertInto("salesOrderLine")
            .values(salesOrderLineInserts)
            .execute();

          await trx
            .updateTable("item")
            .set({ active: true })
            .where(
              "id",
              "in",
              salesOrderLineInserts.map((insert) => insert.itemId as string)
            )
            .where("companyId", "=", companyId)
            .execute();
        }

        const newQuoteStatus: "Ordered" | "Partial" = hasZeroQuantityLines
          ? "Partial"
          : "Ordered";
        // Atomic guard: only convert a quote that is still "Sent". Both the
        // internal "convert to order" flow and the unauthenticated digital
        // quote accept run from "Sent" only. If a concurrent or replayed
        // request already converted it, 0 rows update here and the throw rolls
        // the whole transaction back — no duplicate sales order is committed.
        const quoteStatusUpdate = await trx
          .updateTable("quote")
          .set({
            status: newQuoteStatus,
            digitalQuoteAcceptedBy: digitalQuoteAcceptedBy ?? null,
            digitalQuoteAcceptedByEmail: digitalQuoteAcceptedByEmail ?? null
          })
          .where("id", "=", quote.data.id)
          .where("status", "in", quoteStatus.from(newQuoteStatus, ["Sent"]))
          .where("companyId", "=", companyId)
          .executeTakeFirst();

        if (Number(quoteStatusUpdate.numUpdatedRows ?? 0) === 0) {
          throw new Error(
            `Quote ${quote.data.id} is no longer in a convertible state`
          );
        }

        const customerPartSeen = new Set<string>();
        const customerPartToItemInserts = quoteLineRows
          .map((line) => ({
            companyId,
            customerId: quote.data?.customerId!,
            customerPartId: line.customerPartId?.trim() ?? "",
            customerPartRevision: line.customerPartRevision ?? "",
            itemId: line.itemId!
          }))
          .filter((line) => {
            if (!line.itemId || !line.customerPartId) return false;
            const key = `${line.customerId}-${line.itemId}`;
            if (customerPartSeen.has(key)) return false;
            customerPartSeen.add(key);
            return true;
          });
        if (customerPartToItemInserts.length > 0) {
          await trx
            .insertInto("customerPartToItem")
            .values(customerPartToItemInserts)
            .onConflict((oc) =>
              oc.columns(["customerId", "itemId"]).doUpdateSet((eb) => ({
                customerPartId: eb.ref("excluded.customerPartId"),
                customerPartRevision: eb.ref("excluded.customerPartRevision")
              }))
            )
            .execute();
        }

        const updatedItemModels = quoteLineRows
          .filter((line) => !!line.modelUploadId && !!line.itemId)
          .map((line) => ({
            id: line.itemId!,
            modelUploadId: line.modelUploadId!
          }));

        if (updatedItemModels.length > 0) {
          const itemUpdates: {
            id: string;
            data: Database["public"]["Tables"]["item"]["Update"];
          }[] = [];
          for await (const update of updatedItemModels) {
            itemUpdates.push({ id: update.id, data: update });
          }
          await updateRowsById(trx, "item", companyId, itemUpdates);
        }
      });

      if (!insertedSalesOrderId) {
        throw new Error("Failed to insert sales order");
      }

      convertedId = insertedSalesOrderId;
      break;
    }
    case "salesOrderToSalesInvoice": {
      const salesOrderId = id;
      const [
        salesOrder,
        salesOrderLines,
        salesOrderPayment,
        salesOrderShipment
      ] = await inOrder([
        () => maybeSingle(db, "salesOrder", { id: salesOrderId, companyId }),
        () => many(db, "salesOrderLine", { salesOrderId, companyId }),
        () =>
          maybeSingle(db, "salesOrderPayment", {
            id: salesOrderId,
            companyId
          }),
        () =>
          maybeSingle(db, "salesOrderShipment", {
            id: salesOrderId,
            companyId
          })
      ]);

      if (salesOrder.error) throw new Error(salesOrder.error.message);
      if (!salesOrder.data)
        throw new NotFoundError({ message: "Sales order not found" });
      const order = salesOrder.data;
      if (salesOrderLines.error) throw new Error(salesOrderLines.error.message);
      if (salesOrderPayment.error)
        throw new Error(salesOrderPayment.error.message);
      if (!salesOrderPayment.data)
        throw new NotFoundError({
          message: "Sales order payment details not found"
        });
      if (salesOrderShipment.error)
        throw new Error(salesOrderShipment.error.message);
      if (!salesOrderShipment.data)
        throw new NotFoundError({
          message: "Sales order delivery details not found"
        });
      const orderShipment = salesOrderShipment.data;

      // Lines a contract bills are marked invoicedComplete when the
      // contract is created; the lines inserted below skip them, so the
      // subtotal must too.
      const uninvoicedLines = salesOrderLines?.data?.reduce<
        (typeof salesOrderLines)["data"]
      >((acc, line) => {
        if (
          line?.quantityToInvoice &&
          line.quantityToInvoice > 0 &&
          !line.invoicedComplete
        ) {
          acc.push(line);
        }

        return acc;
      }, []);

      const uninvoicedSubtotal = uninvoicedLines?.reduce((acc, line) => {
        if (
          line?.quantityToInvoice &&
          line.unitPrice &&
          line.quantityToInvoice > 0
        ) {
          acc += line.quantityToInvoice * line.unitPrice;
        }

        return acc;
      }, 0);

      if (!uninvoicedLines || uninvoicedLines.length === 0) {
        throw new ValidationError({
          message:
            "No lines available to invoice. All lines may already be marked as invoiced complete."
        });
      }

      let salesInvoiceId = "";

      await db.transaction().execute(async (trx) => {
        salesInvoiceId = await getNextSequence(trx, "salesInvoice", companyId);
        // Flat charges bill once across partial invoices (flatChargeShare).
        const billed = await billedSalesOrderCharges(trx, companyId, order.id);
        const decimals = await baseCurrencyDecimals(trx, companyId);
        const dateIssued = datetime
          .today(await resolveCompanyTimeZone(trx, companyId))
          .toString();
        const taxPercentOf = await convertedTaxPercent(
          trx,
          companyId,
          uninvoicedLines.map((line) => line.taxCodeId),
          dateIssued
        );

        const salesInvoice = await trx
          .insertInto("salesInvoice")
          .values({
            invoiceId: salesInvoiceId!,
            status: "Draft",
            customerId: order.customerId,
            customerReference: order.customerReference ?? "",
            invoiceCustomerId: salesOrderPayment.data!.invoiceCustomerId,
            invoiceCustomerContactId:
              salesOrderPayment.data!.invoiceCustomerContactId,
            invoiceCustomerLocationId:
              salesOrderPayment.data!.invoiceCustomerLocationId,
            locationId: orderShipment.locationId,
            paymentTermId: salesOrderPayment.data!.paymentTermId,
            currencyCode: order.currencyCode ?? "USD",
            dateIssued,
            exchangeRate: order.exchangeRate ?? 1,
            subtotal: uninvoicedSubtotal ?? 0,
            opportunityId: order.opportunityId,
            totalDiscount: 0,
            totalAmount: uninvoicedSubtotal ?? 0,
            totalTax: 0,
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!salesInvoice.id) throw new Error("Sales invoice not created");
        salesInvoiceId = salesInvoice.id;

        await trx
          .insertInto("salesInvoiceShipment")
          .values({
            id: salesInvoiceId,
            locationId: orderShipment.locationId,
            customerLocationId: orderShipToCustomerLocationId(
              order,
              orderShipment
            ),
            shippingCost: flatChargeShare({
              charge: orderShipment.shippingCost ?? 0,
              billed: billed.orderShipping,
              quantity: 1,
              remainingQuantity: 1,
              orderedQuantity: 1,
              decimals
            }),
            shippingMethodId: orderShipment.shippingMethodId,
            shippingTermId: orderShipment.shippingTermId,
            incoterm: orderShipment.incoterm,
            incotermLocation: orderShipment.incotermLocation,
            companyId,
            createdBy: userId
          })
          .execute();

        const salesInvoiceLines = uninvoicedLines?.reduce<
          Database["public"]["Tables"]["salesInvoiceLine"]["Insert"][]
        >((acc, line) => {
          if (
            line?.quantityToInvoice &&
            line.quantityToInvoice > 0 &&
            !line.invoicedComplete
          ) {
            const lineBilled = billed.lines.get(line.id) ?? {};
            const quantity = line.quantityToInvoice;
            const share = (charge: number | null, field: string) =>
              flatChargeShare({
                charge: charge ?? 0,
                billed: lineBilled[field] ?? 0,
                quantity,
                remainingQuantity: quantity,
                orderedQuantity: line.saleQuantity,
                decimals
              });
            acc.push({
              invoiceId: salesInvoiceId,
              invoiceLineType: line.salesOrderLineType,
              salesOrderId: line.salesOrderId,
              salesOrderLineId: line.id,
              partNumberDisplay: line.partNumberDisplay,
              methodType: line.methodType,
              itemId: line.itemId,
              locationId: line.locationId,
              storageUnitId: line.storageUnitId,
              accountId: line.accountId,
              assetId: line.assetId,
              description: line.description,
              quantity: line.quantityToInvoice,
              unitPrice: line.unitPrice ?? 0,
              addOnCost: share(line.addOnCost, "addOnCost"),
              nonTaxableAddOnCost: share(
                line.nonTaxableAddOnCost,
                "nonTaxableAddOnCost"
              ),
              shippingCost: share(line.shippingCost, "shippingCost"),
              taxPercent: taxPercentOf(line),
              taxCodeId: line.taxCodeId,
              unitOfMeasureCode: line.unitOfMeasureCode ?? "EA",
              exchangeRate: line.exchangeRate ?? 1,
              serviceStartDate: line.serviceStartDate ?? null,
              serviceEndDate: line.serviceEndDate ?? null,
              sortOrder: line.sortOrder ?? 1,
              companyId,
              createdBy: userId
            });
          }
          return acc;
        }, []);

        if (salesInvoiceLines.length > 0) {
          await trx
            .insertInto("salesInvoiceLine")
            .values(salesInvoiceLines)
            .execute();
        }
      });

      return { id: salesInvoiceId };
    }
    case "salesRfqToQuote": {
      const [salesRfq, salesRfqLines] = await inOrder([
        () => single(db, "salesRfq", { id, companyId }),
        () => many(db, "salesRfqLines", { salesRfqId: id, companyId })
      ]);

      if (salesRfq.error)
        throw new NotFoundError({
          message: `Sales RFQ with id ${id} not found`
        });
      if (salesRfq.data?.status !== "Ready for Quote")
        throw new Error(
          `Sales RFQ with id ${id} is not in Ready for Quote status`
        );

      if (salesRfqLines.error) {
        throw new NotFoundError({
          message: `Sales RFQ Lines with id ${id} not found`
        });
      }

      // Create Item records for each line that does not yet have one assigned
      const linesToCreateItems = salesRfqLines.data.filter(
        (line) => !line.itemId
      );

      const readableIdToLineIdMapping = new Map<string, string>();
      let itemInserts: Database["public"]["Tables"]["item"]["Insert"][] = [];
      if (linesToCreateItems.length > 0) {
        itemInserts = await Promise.all(
          linesToCreateItems.map(async (line) => {
            let revisionId = line.customerPartRevision ?? "0";
            let readableId = line.customerPartId ?? "";
            let suffix = 1;

            // Check for uniqueness and append a suffix if necessary
            while (true) {
              const { data, error } = await single(
                db,
                "item",
                { readableId, revision: revisionId, companyId },
                { columns: ["id"] }
              );

              if (
                // If multiple line items in the RFQ have the same customer part number and revision,
                // make sure they get assiged different readableIds
                !readableIdToLineIdMapping.has(readableId) &&
                (error || !data)
              ) {
                // readableId is unique, we can use it
                break;
              }

              // If not unique, append or increment suffix
              revisionId = `${revisionId} (${suffix})`;
              suffix++;
            }

            readableIdToLineIdMapping.set(readableId, line.id!);
            return {
              readableId,
              revision: revisionId,
              type: "Part" as const,
              active: false,
              name: line.description ?? line.itemName ?? "",
              description: "",
              itemTrackingType: "Inventory" as const,
              replenishmentSystem: "Make" as const,
              defaultMethodType: "Make to Order" as const,
              unitOfMeasureCode: "EA",
              companyId: companyId,
              createdBy: userId
            };
          })
        );
      }

      if (!salesRfq.data.customerId) {
        throw new Error(`Sales RFQ with id ${id} has no customerId`);
      }

      // Handle customer payment terms, shipping, currency codes, etc.
      const [customerPayment, customerShipping, customer, company] =
        await inOrder([
          () =>
            single(db, "customerPayment", {
              customerId: salesRfq.data.customerId,
              companyId
            }),
          () =>
            single(db, "customerShipping", {
              customerId: salesRfq.data.customerId,
              companyId
            }),
          () =>
            single(db, "customer", {
              id: salesRfq.data.customerId,
              companyId
            }),
          () => single(db, "company", { id: companyId })
        ]);

      if (customerPayment.error) throw customerPayment.error;
      if (customerShipping.error) throw customerShipping.error;
      if (customer.error) throw customer.error;
      if (company.error) throw company.error;

      const currencyCode =
        customer.data?.currencyCode ?? company.data?.baseCurrencyCode ?? "USD";
      // get_exchange_rate returns 1 for the base currency, prefers a
      // company override, falls back to the global store, and raises on a
      // missing rate -- a foreign-currency customer is never quoted at par.
      const exchangeRateResult = await rpcValue(db, "get_exchange_rate", {
        p_company_id: companyId,
        p_currency_code: currencyCode
      });
      if (exchangeRateResult.error) {
        throw new Error(exchangeRateResult.error.message);
      }
      const exchangeRate = Number(exchangeRateResult.data);

      const {
        paymentTermId,
        invoiceCustomerId,
        invoiceCustomerContactId,
        invoiceCustomerLocationId
      } = customerPayment.data;

      const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
        customerShipping.data;

      let insertedQuoteId = "";
      let insertedQuoteLines: {
        id?: string;
        itemId?: string;
        methodType?:
          | "Purchase to Order"
          | "Make to Order"
          | "Pull from Inventory";
      }[] = [];

      await db.transaction().execute(async (trx) => {
        // Create the items for any salesRfqLines that do not yet have an itemId
        if (itemInserts.length > 0) {
          const itemIds = await trx
            .insertInto("item")
            .values(itemInserts)
            .returning(["id", "readableId", "revision"])
            .execute();

          const partInserts: Database["public"]["Tables"]["part"]["Insert"][] =
            itemIds.map((item) => ({
              id: item.readableId!,
              companyId,
              createdBy: userId
            }));
          await trx
            .insertInto("part")
            .values(partInserts)
            .onConflict((oc) =>
              oc.columns(["id", "companyId"]).doUpdateSet({
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              })
            )
            .execute();

          const salesRfqLineUpdates: Database["public"]["Tables"]["salesRfqLine"]["Update"][] =
            itemIds.map((item) => ({
              itemId: item.id!,
              id: readableIdToLineIdMapping.get(item.readableId!)!
            }));
          await updateRowsById(
            trx,
            "salesRfqLine",
            companyId,
            salesRfqLineUpdates.map((update) => ({
              id: update.id!,
              data: { itemId: update.itemId }
            }))
          );
        }

        // Create the quote
        const quoteId = await getNextSequence(trx, "quote", companyId);
        const externalLinkId = await trx
          .insertInto("externalLink")
          .values({
            documentId: quoteId,
            documentType: "Quote",
            companyId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!salesRfq.data.customerId) {
          throw new Error(`Sales RFQ with id ${id} has no customerId`);
        }

        const quote = await trx
          .insertInto("quote")
          .values([
            {
              quoteId,
              customerId: salesRfq.data?.customerId,
              customerContactId: salesRfq.data?.customerContactId,
              customerEngineeringContactId:
                salesRfq.data?.customerEngineeringContactId,
              customerLocationId: salesRfq.data?.customerLocationId,
              customerReference: salesRfq.data?.customerReference,
              locationId: salesRfq.data?.locationId,
              expirationDate: datetime
                .today(await resolveCompanyTimeZone(trx, companyId))
                .add({ days: 30 })
                .toString(),
              salesPersonId: salesRfq.data?.salesPersonId ?? userId,
              status: "Draft",
              externalNotes: toJson(salesRfq.data?.externalNotes),
              internalNotes: toJson(salesRfq.data?.internalNotes),
              companyId,
              createdBy: userId,
              currencyCode,
              exchangeRate,
              exchangeRateUpdatedAt: datetime.timestamp(),
              externalLinkId: externalLinkId.id,
              opportunityId: salesRfq.data.opportunityId
            }
          ])
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!quote.id) {
          throw new Error("Failed to insert quote");
        }

        // Insert quotePayment
        await trx
          .insertInto("quotePayment")
          .values({
            id: quote.id,
            invoiceCustomerId: invoiceCustomerId,
            invoiceCustomerContactId: invoiceCustomerContactId,
            invoiceCustomerLocationId: invoiceCustomerLocationId,
            paymentTermId: paymentTermId,
            companyId
          })
          .execute();

        // Insert quoteShipment
        await trx
          .insertInto("quoteShipment")
          .values({
            id: quote.id,
            locationId: salesRfq.data?.locationId,
            shippingMethodId: shippingMethodId,
            shippingTermId: shippingTermId,
            incoterm: incoterm,
            incotermLocation: incotermLocation,
            companyId
          })
          .execute();

        const salesRfqLinesWithItemIds = await trx
          .selectFrom("salesRfqLines")
          .selectAll()
          .where("salesRfqId", "=", id)
          .execute();

        // Each line takes the quote's tax, as a line added on the quote does.
        const quoteLineTax = await customerLineTaxes(trx, {
          companyId,
          customerId: salesRfq.data.customerId,
          customerLocationId: salesRfq.data.customerLocationId ?? null,
          date: datetime
            .today(await resolveCompanyTimeZone(trx, companyId))
            .toString(),
          itemIds: salesRfqLinesWithItemIds.map((line) => line.itemId)
        });

        const quoteLineInserts: Database["public"]["Tables"]["quoteLine"]["Insert"][] =
          salesRfqLinesWithItemIds.map((line) => ({
            ...quoteLineTax(line.itemId),
            id: line.id ?? undefined,
            quoteId: quote.id!,
            itemId: line.itemId!,
            customerPartId: line.customerPartId,
            customerPartRevision: line.customerPartRevision,
            description: line.description ?? line.itemName ?? "",
            itemType: line.itemType!,
            locationId: salesRfq.data?.locationId,
            methodType: line.methodType!,
            modelUploadId: line.modelUploadId,
            internalNotes: toJson(line.internalNotes),
            externalNotes: toJson(line.externalNotes),
            quantity: line.quantity,
            status: "Not Started",
            unitOfMeasureCode: line.unitOfMeasureCode,
            // Sales RFQ uses "order" column; map it to quoteLine.sortOrder
            sortOrder: line.order ?? 1,
            companyId,
            createdBy: userId
          }));

        if (quoteLineInserts.length > 0) {
          insertedQuoteLines = await trx
            .insertInto("quoteLine")
            .values(quoteLineInserts)
            .returning(["id", "itemId", "methodType"])
            .execute();
        }

        const claimed = await trx
          .updateTable("salesRfq")
          .set({ status: "Ready for Quote" })
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            salesRfqStatus.from("Ready for Quote", ["Ready for Quote"])
          )
          .executeTakeFirst();
        if (Number(claimed.numUpdatedRows ?? 0) === 0) {
          throw new ValidationError({
            message: salesRfqStatus.refusal(null, "Ready for Quote")
          });
        }

        const rfqCustomerPartSeen = new Set<string>();
        const customerPartToItemInserts = salesRfqLinesWithItemIds
          .map((line) => ({
            companyId,
            customerId: salesRfq.data?.customerId!,
            customerPartId: line.customerPartId!,
            customerPartRevision: line.customerPartRevision ?? "",
            itemId: line.itemId!
          }))
          .filter((line) => {
            if (!line.itemId || !line.customerPartId) return false;
            const key = `${line.customerId}-${line.itemId}`;
            if (rfqCustomerPartSeen.has(key)) return false;
            rfqCustomerPartSeen.add(key);
            return true;
          });
        if (customerPartToItemInserts.length > 0) {
          await trx
            .insertInto("customerPartToItem")
            .values(customerPartToItemInserts)
            .onConflict((oc) =>
              oc.columns(["customerId", "itemId"]).doUpdateSet((eb) => ({
                customerPartId: eb.ref("excluded.customerPartId"),
                customerPartRevision: eb.ref("excluded.customerPartRevision")
              }))
            )
            .execute();
        }

        await trx
          .updateTable("salesRfq")
          .set({
            status: "Quoted"
          })
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            salesRfqStatus.from("Quoted", ["Ready for Quote"])
          )
          .execute();

        const updatedItemModels = salesRfqLinesWithItemIds
          .filter((line) => !!line.modelUploadId && !!line.itemId)
          .map((line) => ({
            id: line.itemId!,
            modelUploadId: line.modelUploadId!
          }));

        if (updatedItemModels.length > 0) {
          const itemUpdates: {
            id: string;
            data: Database["public"]["Tables"]["item"]["Update"];
          }[] = [];
          for await (const update of updatedItemModels) {
            itemUpdates.push({ id: update.id, data: update });
          }
          await updateRowsById(trx, "item", companyId, itemUpdates);
        }

        insertedQuoteId = quote.id!;
        convertedId = insertedQuoteId;
      });

      // Copy each make line's method. Each copy holds a pooled connection
      // for its whole tree, so a few at a time rather than all at once.
      const makeLines = insertedQuoteLines.filter(
        (line) => line.methodType === "Make to Order"
      );
      const copies = await async.map(
        makeLines,
        (line) =>
          invokePosting(
            { db, companyId, userId },
            "get-method",
            {
              type: "itemToQuoteLine",
              sourceId: line.itemId!,
              targetId: `${insertedQuoteId}:${line.id}`
            },
            getMethod
          ),
        { concurrency: 2 }
      );
      // The quote stands either way; a line's method can be copied again.
      for (const [index, copy] of copies.entries()) {
        if (copy.error) {
          convertDocumentLogger.error(
            "Failed to copy the method onto a quote line",
            {
              quoteId: insertedQuoteId,
              quoteLineId: makeLines[index]?.id,
              error: copy.error
            }
          );
        }
      }
      break;
    }
    case "shipmentToSalesInvoice": {
      const shipmentId = id;
      const [shipment, shipmentLines, shipmentFixedAssetLines] = await inOrder([
        () => maybeSingle(db, "shipment", { id: shipmentId, companyId }),
        () => many(db, "shipmentLine", { shipmentId, companyId }),
        () =>
          many(db, "shipmentFixedAssetLine", {
            shipmentId,
            companyId,
            shipped: true
          })
      ]);

      if (shipment.error) throw shipment.error;
      if (!shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      if (shipmentLines.error) throw shipmentLines.error;
      if (shipmentFixedAssetLines.error) throw shipmentFixedAssetLines.error;

      // Accumulate quantities for each sales order line
      const quantitiesByLine = shipmentLines.data.reduce<
        Record<string, number>
      >((acc, line) => {
        const lineId = line.lineId!;
        acc[lineId] = (acc[lineId] || 0) + line.shippedQuantity;
        return acc;
      }, {});
      // The invoice prints what the packing slip printed, an Edit document
      // pick included, else the order line's choice.
      const shippedPartNumberDisplay = new Map(
        shipmentLines.data
          .filter((line) => line.lineId && line.partNumberDisplay)
          .map((line) => [line.lineId!, line.partNumberDisplay])
      );

      // Each shipped fixed asset line counts as quantity 1
      for (const line of shipmentFixedAssetLines.data) {
        const lineId = line.salesOrderLineId;
        if (!lineId) continue;
        quantitiesByLine[lineId] = (quantitiesByLine[lineId] || 0) + 1;
      }

      const salesOrderLineIds = Object.keys(quantitiesByLine);

      if (
        !shipment.data?.sourceDocumentId ||
        shipment.data?.sourceDocument !== "Sales Order"
      ) {
        throw new Error(
          "This shipment isn't linked to a sales order, so there's nothing to invoice."
        );
      }

      const [
        salesOrder,
        salesOrderLines,
        salesOrderPayment,
        salesOrderShipment
      ] = await inOrder([
        () =>
          maybeSingle(db, "salesOrder", {
            id: shipment.data?.sourceDocumentId,
            companyId
          }),
        () => many(db, "salesOrderLine", { id: salesOrderLineIds, companyId }),
        () =>
          maybeSingle(db, "salesOrderPayment", {
            id: shipment.data?.sourceDocumentId,
            companyId
          }),
        () =>
          maybeSingle(db, "salesOrderShipment", {
            id: shipment.data?.sourceDocumentId,
            companyId
          })
      ]);

      if (salesOrder.error) throw new Error(salesOrder.error.message);
      if (!salesOrder.data)
        throw new NotFoundError({ message: "Sales order not found" });
      const order = salesOrder.data;
      if (salesOrderLines.error) throw new Error(salesOrderLines.error.message);
      if (salesOrderPayment.error)
        throw new Error(salesOrderPayment.error.message);
      if (!salesOrderPayment.data)
        throw new NotFoundError({
          message: "Sales order payment details not found"
        });
      if (salesOrderShipment.error)
        throw new Error(salesOrderShipment.error.message);
      if (!salesOrderShipment.data)
        throw new NotFoundError({
          message: "Sales order delivery details not found"
        });
      const orderShipment = salesOrderShipment.data;

      // Each line's quantity no invoice bills yet, before it is narrowed to
      // what this shipment shipped.
      const remainingByLine = new Map<string, number>();
      const uninvoicedLines = salesOrderLines?.data?.reduce<
        (typeof salesOrderLines)["data"]
      >((acc, line) => {
        if (line.id in quantitiesByLine) {
          const shippedInThisShipment = quantitiesByLine[line.id]!;
          const remainingToInvoice = line.quantityToInvoice ?? 0;
          remainingByLine.set(line.id, remainingToInvoice);
          const quantityToInvoice = Math.min(
            shippedInThisShipment,
            remainingToInvoice
          );

          // A line a contract bills is invoicedComplete with quantity left:
          // no invoice bills it, so it adds no line and no subtotal.
          if (quantityToInvoice > 0 && !line.invoicedComplete) {
            acc.push({
              ...line,
              quantityToInvoice
            });
          }
        }

        return acc;
      }, []);

      const uninvoicedSubtotal = uninvoicedLines?.reduce((acc, line) => {
        if (
          line?.quantityToInvoice &&
          line.unitPrice &&
          line.quantityToInvoice > 0
        ) {
          acc += line.quantityToInvoice * line.unitPrice;
        }

        return acc;
      }, 0);

      if (!uninvoicedLines || uninvoicedLines.length === 0) {
        throw new ValidationError({
          message:
            "No lines available to invoice. All lines may already be marked as invoiced complete."
        });
      }

      let salesInvoiceId = "";

      await db.transaction().execute(async (trx) => {
        salesInvoiceId = await getNextSequence(trx, "salesInvoice", companyId);
        // Flat charges bill once across partial invoices (flatChargeShare).
        const billed = await billedSalesOrderCharges(trx, companyId, order.id);
        const decimals = await baseCurrencyDecimals(trx, companyId);
        const dateIssued = datetime
          .today(await resolveCompanyTimeZone(trx, companyId))
          .toString();
        const taxPercentOf = await convertedTaxPercent(
          trx,
          companyId,
          uninvoicedLines.map((line) => line.taxCodeId),
          dateIssued
        );

        const salesInvoice = await trx
          .insertInto("salesInvoice")
          .values({
            invoiceId: salesInvoiceId!,
            status: "Draft",
            customerId: order.customerId,
            customerReference: order.customerReference ?? "",
            invoiceCustomerId: salesOrderPayment.data!.invoiceCustomerId,
            invoiceCustomerContactId:
              salesOrderPayment.data!.invoiceCustomerContactId,
            invoiceCustomerLocationId:
              salesOrderPayment.data!.invoiceCustomerLocationId,
            locationId: orderShipment.locationId,
            paymentTermId: salesOrderPayment.data!.paymentTermId,
            currencyCode: order.currencyCode ?? "USD",
            dateIssued,
            exchangeRate: order.exchangeRate ?? 1,
            subtotal: uninvoicedSubtotal ?? 0,
            opportunityId: order.opportunityId,
            shipmentId: shipmentId,
            totalDiscount: 0,
            totalAmount: uninvoicedSubtotal ?? 0,
            totalTax: 0,
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!salesInvoice.id) throw new Error("Sales invoice not created");
        salesInvoiceId = salesInvoice.id;

        await trx
          .insertInto("salesInvoiceShipment")
          .values({
            id: salesInvoiceId,
            locationId: orderShipment.locationId,
            customerLocationId: orderShipToCustomerLocationId(
              order,
              orderShipment
            ),
            shippingCost: flatChargeShare({
              charge: orderShipment.shippingCost ?? 0,
              billed: billed.orderShipping,
              quantity: 1,
              remainingQuantity: 1,
              orderedQuantity: 1,
              decimals
            }),
            shippingMethodId: orderShipment.shippingMethodId,
            shippingTermId: orderShipment.shippingTermId,
            incoterm: orderShipment.incoterm,
            incotermLocation: orderShipment.incotermLocation,
            companyId,
            createdBy: userId
          })
          .execute();

        const salesInvoiceLines = uninvoicedLines?.reduce<
          Database["public"]["Tables"]["salesInvoiceLine"]["Insert"][]
        >((acc, line) => {
          if (
            line?.quantityToInvoice &&
            line.quantityToInvoice > 0 &&
            !line.invoicedComplete
          ) {
            const lineBilled = billed.lines.get(line.id) ?? {};
            const quantity = line.quantityToInvoice;
            const share = (charge: number | null, field: string) =>
              flatChargeShare({
                charge: charge ?? 0,
                billed: lineBilled[field] ?? 0,
                quantity,
                remainingQuantity: remainingByLine.get(line.id) ?? quantity,
                orderedQuantity: line.saleQuantity,
                decimals
              });
            acc.push({
              invoiceId: salesInvoiceId,
              invoiceLineType: line.salesOrderLineType,
              salesOrderId: line.salesOrderId,
              salesOrderLineId: line.id,
              partNumberDisplay:
                shippedPartNumberDisplay.get(line.id) ?? line.partNumberDisplay,
              methodType: line.methodType,
              itemId: line.itemId,
              locationId: line.locationId,
              storageUnitId: line.storageUnitId,
              accountId: line.accountId,
              assetId: line.assetId,
              description: line.description,
              quantity: line.quantityToInvoice,
              unitPrice: line.unitPrice ?? 0,
              addOnCost: share(line.addOnCost, "addOnCost"),
              nonTaxableAddOnCost: share(
                line.nonTaxableAddOnCost,
                "nonTaxableAddOnCost"
              ),
              shippingCost: share(line.shippingCost, "shippingCost"),
              taxPercent: taxPercentOf(line),
              taxCodeId: line.taxCodeId,
              unitOfMeasureCode: line.unitOfMeasureCode ?? "EA",
              exchangeRate: line.exchangeRate ?? 1,
              serviceStartDate: line.serviceStartDate ?? null,
              serviceEndDate: line.serviceEndDate ?? null,
              sortOrder: line.sortOrder ?? 1,
              companyId,
              createdBy: userId
            });
          }
          return acc;
        }, []);

        if (salesInvoiceLines.length > 0) {
          await trx
            .insertInto("salesInvoiceLine")
            .values(salesInvoiceLines)
            .execute();
        }
      });

      return { id: salesInvoiceId };
    }
    case "supplierQuoteToPurchaseOrder": {
      const { selectedLines } = payload;

      const [quote, quoteLines, quoteLinePrices, company, employeeJob] =
        await inOrder([
          () => single(db, "supplierQuote", { id, companyId }),
          () =>
            many<
              "supplierQuoteLine",
              rows.Tables["supplierQuoteLine"]["Row"] & {
                item: Pick<
                  rows.Tables["item"]["Row"],
                  "type" | "taxable"
                > | null;
              }
            >(
              db,
              "supplierQuoteLine",
              { supplierQuoteId: id, companyId },
              {
                embed: {
                  item: {
                    table: "item",
                    via: "itemId",
                    columns: ["type", "taxable"]
                  }
                }
              }
            ),
          // The tax code of the price break each selected quantity bought.
          () =>
            many(db, "supplierQuoteLinePrice", {
              supplierQuoteId: id,
              companyId
            }),
          () => single(db, "company", { id: companyId }),
          () => single(db, "employeeJob", { id: userId, companyId })
        ]);
      if (quoteLinePrices.error) throw quoteLinePrices.error;
      const priceTaxCodeIds = new Map(
        (quoteLinePrices.data ?? []).map((price) => [
          `${price.supplierQuoteLineId}:${price.quantity}`,
          price.taxCodeId
        ])
      );

      if (quote.error)
        throw new NotFoundError({ message: `Quote with id ${id} not found` });
      if (quoteLines.error)
        throw new NotFoundError({
          message: `Quote Lines with id ${id} not found`
        });

      const [supplierPayment, supplierShipping, supplier, pickMethods] =
        await inOrder([
          () =>
            single(db, "supplierPayment", {
              supplierId: quote.data.supplierId,
              companyId
            }),
          () =>
            single(db, "supplierShipping", {
              supplierId: quote.data.supplierId,
              companyId
            }),
          () =>
            single(db, "supplier", { id: quote.data.supplierId, companyId }),

          () =>
            many(db, "pickMethod", {
              itemId: quoteLines.data.map((line) => line.itemId as string),
              locationId: employeeJob.data?.locationId ?? "",
              companyId
            })
        ]);

      if (supplierPayment.error) throw supplierPayment.error;
      if (supplierShipping.error) throw supplierShipping.error;
      if (supplier.error) throw supplier.error;

      let insertedPurchaseOrderId = "";
      await db.transaction().execute(async (trx) => {
        const purchaseOrderId = await getNextSequence(
          trx,
          "purchaseOrder",
          companyId
        );
        // A coded line takes its code's rate on the order's date (today: the
        // order date is stamped on submit); the supplier's amount stays.
        const priceTaxCodeId = (lineId: string) =>
          priceTaxCodeIds.get(
            `${lineId}:${selectedLines![lineId]!.quantity}`
          ) ?? null;
        const taxPercentOf = await convertedTaxPercent(
          trx,
          companyId,
          Object.keys(selectedLines ?? {}).map(priceTaxCodeId),
          datetime
            .today(await resolveCompanyTimeZone(trx, companyId))
            .toString()
        );

        const purchaseOrder = await trx
          .insertInto("purchaseOrder")
          .values([
            {
              purchaseOrderId,
              purchaseOrderType: quote.data.supplierQuoteType,
              supplierId: quote.data.supplierId,
              supplierContactId: quote.data.supplierContactId,
              supplierLocationId: quote.data.supplierLocationId,
              supplierReference: quote.data.supplierReference,
              supplierInteractionId: quote.data.supplierInteractionId,
              createdBy: userId,
              companyId: companyId,
              currencyCode:
                quote.data.currencyCode ??
                supplier.data?.currencyCode ??
                company.data?.baseCurrencyCode ??
                "USD",
              exchangeRate: quote.data.exchangeRate ?? 1,
              exchangeRateUpdatedAt:
                quote.data.exchangeRateUpdatedAt ?? datetime.timestamp()
            }
          ])
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!purchaseOrder.id) {
          throw new Error("purchase order is not created");
        }
        insertedPurchaseOrderId = purchaseOrder.id;

        await Promise.all([
          trx
            .insertInto("purchaseOrderPayment")
            .values({
              id: insertedPurchaseOrderId,
              invoiceSupplierId: supplierPayment.data.invoiceSupplierId,
              invoiceSupplierContactId:
                supplierPayment.data.invoiceSupplierContactId,
              invoiceSupplierLocationId:
                supplierPayment.data.invoiceSupplierLocationId,
              paymentTermId: supplierPayment.data.paymentTermId,
              companyId: companyId
            })
            .execute(),
          trx
            .insertInto("purchaseOrderDelivery")
            .values({
              id: insertedPurchaseOrderId,
              locationId: employeeJob.data?.locationId,
              shippingMethodId: supplierShipping.data.shippingMethodId,
              shippingTermId: supplierShipping.data.shippingTermId,
              incoterm: supplierShipping.data.incoterm,
              incotermLocation: supplierShipping.data.incotermLocation,
              companyId: companyId
            })
            .execute()
        ]);

        const purchaseOrderLineInserts: Database["public"]["Tables"]["purchaseOrderLine"]["Insert"][] =
          quoteLines.data
            .filter(
              (line) =>
                line.id &&
                selectedLines &&
                line.id in selectedLines &&
                selectedLines[line.id]!.quantity > 0
            )
            .map((line) => {
              const isIndirect = line.supplierQuoteLineType === "G/L Account";
              // A non-taxable item carries no tax, as on every line write.
              const nonTaxable = !isIndirect && line.item?.taxable === false;
              return {
                purchaseOrderId: insertedPurchaseOrderId,
                purchaseOrderLineType: isIndirect
                  ? ("G/L Account" as const)
                  : (line.item?.type as "Part"),
                description: line.description,
                itemId: isIndirect ? null : line.itemId,
                // The number the supplier quoted; without one the line copies
                // the supplier part's number.
                supplierPartId: isIndirect
                  ? null
                  : line.supplierPartId?.trim() || null,
                accountId: isIndirect ? line.accountId : null,
                costCenterId: isIndirect ? line.costCenterId : null,
                locationId: isIndirect ? null : employeeJob.data?.locationId,
                storageUnitId:
                  pickMethods.data?.find(
                    (method) => method.itemId === line.itemId
                  )?.defaultStorageUnitId ?? null,
                exchangeRate: quote.data.exchangeRate ?? 1,
                conversionFactor: line.conversionFactor,
                internalNotes: toJson(line.internalNotes),
                externalNotes: toJson(line.externalNotes),
                purchaseQuantity: selectedLines![line.id!]!.quantity,
                inventoryUnitOfMeasureCode: line.inventoryUnitOfMeasureCode,
                purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
                supplierUnitPrice: selectedLines![line.id!]!.supplierUnitPrice,
                supplierShippingCost:
                  selectedLines![line.id!]!.supplierShippingCost,
                supplierTaxAmount: nonTaxable
                  ? 0
                  : selectedLines![line.id!]!.supplierTaxAmount,
                taxPercent: nonTaxable
                  ? 0
                  : taxPercentOf({
                      taxCodeId: priceTaxCodeId(line.id!),
                      taxPercent: resolveTaxPercent(selectedLines![line.id!]!)
                    }),
                taxCodeId: nonTaxable ? null : priceTaxCodeId(line.id!),
                sortOrder: line.sortOrder ?? 1,
                createdBy: userId,
                companyId
              };
            });

        if (purchaseOrderLineInserts.length > 0) {
          await trx
            .insertInto("purchaseOrderLine")
            .values(purchaseOrderLineInserts)
            .execute();

          const itemIdsToActivate = purchaseOrderLineInserts
            .map((insert) => insert.itemId)
            .filter((id): id is string => !!id);
          if (itemIdsToActivate.length > 0) {
            await trx
              .updateTable("item")
              .set({ active: true })
              .where("id", "in", itemIdsToActivate)
              .where("companyId", "=", companyId)
              .execute();
          }
        }

        // Record the ordered prices in the supplier's price list, as quoted:
        // per purchase unit, in the quote's currency. A part created here
        // takes that currency; an existing part keeps its own and gets the
        // price converted into it.
        const pricedLines = quoteLines.data.filter(
          (line) =>
            !!line.itemId &&
            line.id &&
            selectedLines &&
            line.id in selectedLines
        );

        // One supplier part per item; the later line wins.
        const supplierPartInserts = [
          ...new Map(
            pricedLines.map((line) => [
              line.itemId!,
              {
                companyId,
                supplierId: quote.data.supplierId,
                supplierPartId: line.supplierPartId,
                supplierUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
                conversionFactor: line.conversionFactor ?? 1,
                currencyCode: quote.data.currencyCode,
                itemId: line.itemId!,
                createdBy: userId
              }
            ])
          ).values()
        ];

        if (supplierPartInserts.length > 0) {
          await trx
            .insertInto("supplierPart")
            .values(supplierPartInserts)
            .onConflict((oc) =>
              oc
                .columns(["itemId", "supplierId", "companyId"])
                .doUpdateSet((eb) => ({
                  supplierPartId: eb.ref("excluded.supplierPartId")
                }))
            )
            .execute();

          const supplierParts = await trx
            .selectFrom("supplierPart")
            .select(["id", "itemId", "currencyCode"])
            .where("supplierId", "=", quote.data.supplierId)
            .where("companyId", "=", companyId)
            .where(
              "itemId",
              "in",
              supplierPartInserts.map((insert) => insert.itemId)
            )
            .execute();
          const supplierPartByItemId = new Map(
            supplierParts.map((sp) => [sp.itemId, sp])
          );

          const converter = await getSupplierPartPriceConverter(
            trx,
            companyId,
            {
              currencyCode: quote.data.currencyCode,
              exchangeRate: quote.data.exchangeRate ?? 1
            },
            supplierParts.map((sp) => sp.currencyCode)
          );

          // One break per (part, quantity); the later line wins.
          const priceBreaks = new Map<
            string,
            Database["public"]["Tables"]["supplierPartPrice"]["Insert"]
          >();
          for (const line of pricedLines) {
            const supplierPart = supplierPartByItemId.get(line.itemId!);
            if (!supplierPart) continue;
            const selectedLine = selectedLines![line.id!]!;
            priceBreaks.set(`${supplierPart.id}:${selectedLine.quantity}`, {
              supplierPartId: supplierPart.id,
              quantity: selectedLine.quantity,
              supplierUnitPrice: converter.toPartCurrency(
                selectedLine.supplierUnitPrice,
                supplierPart.currencyCode
              ),
              leadTime: selectedLine.leadTime ?? 0,
              sourceType: "Purchase Order",
              sourceDocumentId: insertedPurchaseOrderId,
              companyId,
              createdBy: userId,
              updatedBy: userId,
              updatedAt: datetime.timestamp()
            });
          }

          if (priceBreaks.size > 0) {
            await trx
              .insertInto("supplierPartPrice")
              .values([...priceBreaks.values()])
              .onConflict((oc) =>
                oc
                  .columns(["supplierPartId", "quantity"])
                  .doUpdateSet((eb) => ({
                    supplierUnitPrice: eb.ref("excluded.supplierUnitPrice"),
                    leadTime: eb.ref("excluded.leadTime"),
                    sourceType: eb.ref("excluded.sourceType"),
                    sourceDocumentId: eb.ref("excluded.sourceDocumentId"),
                    updatedBy: eb.ref("excluded.updatedBy"),
                    updatedAt: eb.ref("excluded.updatedAt")
                  }))
              )
              .execute();
          }

          // Each part's own price and minimum order quantity follow its
          // cheapest break.
          const supplierPartIds = supplierParts.map((sp) => sp.id);
          if (supplierPartIds.length > 0) {
            await sql`
                UPDATE "supplierPart" sp
                SET "supplierUnitPrice" = best."supplierUnitPrice",
                    "minimumOrderQuantity" = best."quantity"
                FROM (
                  SELECT DISTINCT ON ("supplierPartId")
                    "supplierPartId", "supplierUnitPrice", "quantity"
                  FROM "supplierPartPrice"
                  WHERE "supplierPartId" = ANY(${supplierPartIds}::text[])
                    AND "companyId" = ${companyId}
                  ORDER BY "supplierPartId", "supplierUnitPrice" ASC
                ) best
                WHERE sp."id" = best."supplierPartId"
                  AND sp."companyId" = ${companyId}
              `.execute(trx);
          }
        }
      });

      if (!insertedPurchaseOrderId) {
        throw new Error("Failed to insert purchase order");
      }

      // Create RFQ→PurchaseOrder links if this quote came from an RFQ
      const { data: linkedRfqs } = await many(
        db,
        "purchasingRfqToSupplierQuote",
        { supplierQuoteId: id, companyId },
        { columns: ["purchasingRfqId"] }
      );

      if (linkedRfqs && linkedRfqs.length > 0) {
        await insertRows(
          db,
          "purchasingRfqToPurchaseOrder",
          linkedRfqs.map((rfq) => ({
            purchasingRfqId: rfq.purchasingRfqId,
            purchaseOrderId: insertedPurchaseOrderId,
            companyId
          }))
        );
      }

      convertedId = insertedPurchaseOrderId;

      break;
    }

    case "warehouseTransferToShipment": {
      const warehouseTransferId = id;
      const [warehouseTransfer, warehouseTransferLines] = await inOrder([
        () =>
          maybeSingle(db, "warehouseTransfer", {
            id: warehouseTransferId,
            companyId
          }),
        () =>
          many(db, "warehouseTransferLine", {
            transferId: warehouseTransferId,
            companyId
          })
      ]);

      if (warehouseTransfer.error)
        throw new Error(warehouseTransfer.error.message);
      if (!warehouseTransfer.data)
        throw new NotFoundError({ message: "Warehouse transfer not found" });
      if (warehouseTransferLines.error)
        throw new Error(warehouseTransferLines.error.message);

      let shipmentId = "";

      await db.transaction().execute(async (trx) => {
        // Create shipment for outbound transfer
        shipmentId = await getNextSequence(trx, "shipment", companyId);

        const shipment = await trx
          .insertInto("shipment")
          .values({
            shipmentId,
            status: "Draft",
            sourceDocument: "Outbound Transfer",
            sourceDocumentId: warehouseTransferId,
            sourceDocumentReadableId: warehouseTransfer.data!.transferId,
            locationId: warehouseTransfer.data!.fromLocationId,
            createdBy: userId,
            companyId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!shipment.id) throw new Error("Failed to create shipment");
        shipmentId = shipment.id;

        // Create shipment lines
        const shipmentLineInserts = warehouseTransferLines.data.map((line) => ({
          shipmentId,
          lineId: line.id,
          itemId: line.itemId,
          locationId: line.fromLocationId,
          storageUnitId: line.fromStorageUnitId,
          orderQuantity: line.quantity,
          shippedQuantity: 0,
          unitOfMeasure: line.unitOfMeasureCode || "EA",
          unitPrice: 0,
          companyId,
          createdBy: userId
        }));

        if (shipmentLineInserts.length > 0) {
          await trx
            .insertInto("shipmentLine")
            .values(shipmentLineInserts)
            .execute();
        }
      });

      convertedId = shipmentId;
      break;
    }

    case "warehouseTransferToReceipt": {
      const warehouseTransferId = id;
      const [warehouseTransfer, warehouseTransferLines] = await inOrder([
        () =>
          maybeSingle(db, "warehouseTransfer", {
            id: warehouseTransferId,
            companyId
          }),
        () =>
          many(db, "warehouseTransferLine", {
            transferId: warehouseTransferId,
            companyId
          })
      ]);

      if (warehouseTransfer.error)
        throw new Error(warehouseTransfer.error.message);
      if (!warehouseTransfer.data)
        throw new NotFoundError({ message: "Warehouse transfer not found" });
      if (warehouseTransferLines.error)
        throw new Error(warehouseTransferLines.error.message);

      let receiptId = "";

      await db.transaction().execute(async (trx) => {
        // Create receipt for inbound transfer
        receiptId = await getNextSequence(trx, "receipt", companyId);

        const receipt = await trx
          .insertInto("receipt")
          .values({
            receiptId,
            status: "Draft",
            sourceDocument: "Inbound Transfer",
            sourceDocumentId: warehouseTransferId,
            sourceDocumentReadableId: warehouseTransfer.data!.transferId,
            locationId: warehouseTransfer.data!.toLocationId,
            createdBy: userId,
            companyId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();

        if (!receipt.id) throw new Error("Failed to create receipt");
        receiptId = receipt.id;

        // Create receipt lines
        const receiptLineInserts = warehouseTransferLines.data.map((line) => ({
          receiptId,
          lineId: line.id,
          itemId: line.itemId,
          locationId: line.toLocationId,
          storageUnitId: line.toStorageUnitId,
          orderQuantity: line.quantity,
          receivedQuantity: 0,
          unitOfMeasure: line.unitOfMeasureCode || "EA",
          unitPrice: 0,
          companyId,
          createdBy: userId
        }));

        if (receiptLineInserts.length > 0) {
          await trx
            .insertInto("receiptLine")
            .values(receiptLineInserts)
            .execute();
        }
      });

      convertedId = receiptId;
      break;
    }

    default:
      throw new Error(`Invalid type  ${type}`);
  }

  return { convertedId };
}

const createDocumentLogger = getLogger("erp", "shared", "create");

// Resolves a fallback location when a caller omits locationId, so creating a
// blank shipment degrades gracefully instead of failing payload validation.
// Prefers the creating user's assigned employeeJob location, then the company's
// earliest-created location. Only safe where locationId does not scope which
// source-document lines are shipped (i.e. shipmentDefault).
async function getFallbackLocationId(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string
): Promise<string | null> {
  const employeeJob = await maybeSingle(
    db,
    "employeeJob",
    { id: userId, companyId },
    { columns: ["locationId"] }
  );
  if (employeeJob.data?.locationId) return employeeJob.data.locationId;

  const location = await maybeSingle(
    db,
    "location",
    { companyId },
    { columns: ["id"], orderBy: ["createdAt"], limit: 1 }
  );
  return location.data?.id ?? null;
}

async function receiptSettings(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ startAtZero: boolean; batchNumbersFromPurchaseOrder: boolean }> {
  const row = await db
    .selectFrom("companySettings")
    .select([
      "receiptQuantitiesStartAtZero",
      "receiptBatchNumbersFromPurchaseOrder"
    ])
    .where("id", "=", companyId)
    .executeTakeFirst();
  return {
    startAtZero: row?.receiptQuantitiesStartAtZero === true,
    batchNumbersFromPurchaseOrder:
      row?.receiptBatchNumbersFromPurchaseOrder === true
  };
}

/**
 * Deletes a Draft receipt's lines so they can be rebuilt from a new source,
 * releasing the batches and serials tagged with them (deleted with no stock
 * history, else unlinked) rather than leaving them on dead line ids. The
 * receipt is locked and re-read here: a post that won the race refuses.
 */
async function deleteDraftReceiptLines(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  receiptId: string
): Promise<void> {
  const draft = await trx
    .selectFrom("receipt")
    .select("id")
    .where("id", "=", receiptId)
    .where("companyId", "=", companyId)
    .where("status", "=", "Draft")
    .forUpdate()
    .executeTakeFirst();
  if (!draft) throw new Error("Only a Draft receipt can be rebuilt");

  const entities = await trx
    .selectFrom("trackedEntity")
    .select("id")
    .where("companyId", "=", companyId)
    .where(
      sql<boolean>`attributes @> ${JSON.stringify({ Receipt: receiptId })}::jsonb`
    )
    .execute();
  await releaseReceiptSerialEntities(
    trx,
    companyId,
    entities.map((entity) => entity.id)
  );
  await trx
    .deleteFrom("receiptLine")
    .where("receiptId", "=", receiptId)
    .where("companyId", "=", companyId)
    .execute();
}

export const createDocumentPermission = {
  by: "type",
  rules: {
    nonConformanceTasks: Permissions.Quality.Issues.Edit,
    purchaseOrderFromJob: Permissions.all(
      Permissions.Purchasing.PurchaseOrders.Create,
      Permissions.Production.Jobs.Create
    ),
    receiptDefault: Permissions.Inventory.Receipts.Create,
    receiptFromPurchaseOrder: Permissions.Inventory.Receipts.Create,
    receiptFromInboundTransfer: Permissions.Inventory.Receipts.Create,
    receiptFromSalesReturnOrder: Permissions.Inventory.Receipts.Create,
    receiptFromWarehouseTransfer: Permissions.Inventory.Receipts.Create,
    receiptLineSplit: Permissions.Inventory.Receipts.Create,
    shipmentDefault: Permissions.Inventory.Shipments.Create,
    shipmentFromPurchaseOrder: Permissions.Inventory.Shipments.Create,
    shipmentFromWarehouseTransfer: Permissions.Inventory.Shipments.Create,
    shipmentFromPurchaseReturnOrder: Permissions.Inventory.Shipments.Create,
    shipmentFromSalesOrder: Permissions.Inventory.Shipments.Create,
    shipmentFromSalesReturnOrder: Permissions.Inventory.Shipments.Create,
    shipmentFromSalesOrderLine: Permissions.Inventory.Shipments.Create,
    shipmentLineSplit: Permissions.Inventory.Shipments.Create,
    shipmentFromRentalAgreement: Permissions.Inventory.Shipments.Create,
    receiptFromRentalAgreement: Permissions.Inventory.Receipts.Create,
    shipmentFromCustomerContract: Permissions.Inventory.Shipments.Create,
    journalEntry: Permissions.Accounting.JournalEntries.Create
  }
} satisfies PermissionRule<z.output<typeof createInput>>;

/**
 * A job's serial units or lots a sales shipment can post, oldest first: a
 * shippable status, and common (no project) stock at the shipment's location.
 * A lot an earlier shipment took is Consumed, so it is never taken again.
 */
async function shippableJobUnits(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    jobMakeMethodId: string;
    locationId: string;
    limit?: number;
  }
) {
  const query = trx
    .selectFrom("trackedEntity as te")
    .select(["te.id"])
    .where("te.companyId", "=", args.companyId)
    .where(sql`te.attributes->>'Job Make Method'`, "=", args.jobMakeMethodId)
    .where("te.status", "in", shippableEntityStatuses("Sales Order"))
    .where(
      sql<boolean>`(SELECT COALESCE(SUM(il.quantity), 0) FROM "itemLedger" il WHERE il."trackedEntityId" = te.id AND il."companyId" = ${args.companyId} AND il."locationId" = ${args.locationId} AND il."projectId" IS NULL) > 0`
    )
    .orderBy("te.createdAt")
    .orderBy("te.readableId")
    .orderBy("te.id");
  return (args.limit === undefined ? query : query.limit(args.limit)).execute();
}

/** The units a shipment line filled from a job carries: a serial line up to its quantity, a batch line one lot, since its post books one. */
async function jobUnitsForShipment(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    jobId: string;
    tracking: "Serial" | "Batch";
    quantity: number;
    locationId: string;
  }
): Promise<string[]> {
  const jobMakeMethod = await trx
    .selectFrom("jobMakeMethod")
    .select(["id"])
    .where("jobId", "=", args.jobId)
    .where("companyId", "=", args.companyId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirst();
  if (!jobMakeMethod?.id) return [];

  if (args.tracking === "Serial" && args.quantity <= 0) return [];
  const units = await shippableJobUnits(trx, {
    companyId: args.companyId,
    jobMakeMethodId: jobMakeMethod.id,
    locationId: args.locationId,
    limit: args.tracking === "Serial" ? args.quantity : 1
  });
  return units.map((unit) => unit.id);
}

/**
 * Adds a sales order line's shipment line filled from one of its jobs, with
 * its fulfillment, and tags the job's units on it. The units are picked first:
 * a serial line ships exactly the units it tagged, and is skipped when it
 * tagged none. Returns true when it skipped a line the job still owes units
 * on, so the caller can say why.
 */
async function addJobShipmentLine(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    locationId: string;
    shipmentId: string;
    job: {
      id: string;
      status: string;
      productionQuantity: number | null;
      quantityComplete: number | null;
      quantityShipped: number | null;
    };
    tracking: "Serial" | "Batch" | null;
    salesOrderLine: {
      id: string;
      itemId: string;
      shippingCost: number;
      unitPrice: number | null;
      taxPercent: number;
      unitOfMeasureCode: string | null;
      partNumberDisplay:
        | Database["public"]["Enums"]["partNumberDisplay"]
        | null;
    };
    orderQuantity: number;
    outstandingQuantity: number;
  }
) {
  const { companyId, userId, salesOrderLine } = args;
  const quantityToShip = Math.max(
    0,
    (args.job.quantityComplete ?? 0) - (args.job.quantityShipped ?? 0)
  );
  const unitIds = args.tracking
    ? await jobUnitsForShipment(trx, {
        companyId,
        jobId: args.job.id,
        tracking: args.tracking,
        quantity: quantityToShip,
        locationId: args.locationId
      })
    : [];
  const shippedQuantity =
    args.tracking === "Serial" ? unitIds.length : quantityToShip;
  if (args.tracking === "Serial" && shippedQuantity === 0) {
    // A closed job owes only what it completed; an open one its whole run.
    const owed = ["Completed", "Closed"].includes(args.job.status)
      ? quantityToShip
      : (args.job.productionQuantity ?? 0) - (args.job.quantityShipped ?? 0);
    return owed > 0;
  }

  const fulfillment = await trx
    .insertInto("fulfillment")
    .values({
      salesOrderLineId: salesOrderLine.id,
      type: "Job",
      jobId: args.job.id,
      quantity: shippedQuantity,
      companyId,
      createdBy: userId
    })
    .returning(["id"])
    .executeTakeFirst();

  const shippingUnitCost =
    shippedQuantity > 0 ? salesOrderLine.shippingCost / shippedQuantity : 0;

  const shipmentLine = await trx
    .insertInto("shipmentLine")
    .values({
      shipmentId: args.shipmentId,
      lineId: salesOrderLine.id,
      partNumberDisplay: salesOrderLine.partNumberDisplay,
      companyId,
      fulfillmentId: fulfillment?.id,
      itemId: salesOrderLine.itemId,
      orderQuantity: args.orderQuantity,
      outstandingQuantity: args.outstandingQuantity,
      shippedQuantity,
      requiresSerialTracking: args.tracking === "Serial",
      requiresBatchTracking: args.tracking === "Batch",
      unitPrice:
        (shippingUnitCost + (salesOrderLine.unitPrice ?? 0)) *
        (1 + salesOrderLine.taxPercent),
      unitOfMeasure: salesOrderLine.unitOfMeasureCode ?? "EA",
      createdBy: userId ?? ""
    })
    .returning(["id"])
    .executeTakeFirst();
  if (!shipmentLine?.id)
    throw new NotFoundError({ message: "Shipment line not found" });
  if (unitIds.length === 0) return false;

  // Merged into the stored attributes, so a concurrent attribute write is kept.
  await trx
    .updateTable("trackedEntity")
    .set({
      attributes: sql`"attributes" || jsonb_build_object('Shipment', ${args.shipmentId}::text, 'Shipment Line', ${shipmentLine.id}::text, 'Shipment Line Index', array_position(${unitIds}::text[], "id") - 1)`
    })
    .where("companyId", "=", companyId)
    .where("id", "in", unitIds)
    .execute();
  return false;
}

/**
 * Why each serial job line was left off a sales order shipment, one message
 * per item; with no line left on the shipment the create is refused with them.
 */
async function skippedJobLineMessages(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    shipmentId: string;
    locationId: string;
    itemIds: Set<string>;
  }
): Promise<string[]> {
  if (args.itemIds.size === 0) return [];
  const [items, location, line, fixedAssetLine] = await Promise.all([
    trx
      .selectFrom("item")
      .select(["id", "readableIdWithRevision", "name"])
      .where("companyId", "=", args.companyId)
      .where("id", "in", [...args.itemIds])
      .execute(),
    trx
      .selectFrom("location")
      .select("name")
      .where("id", "=", args.locationId)
      .where("companyId", "=", args.companyId)
      .executeTakeFirst(),
    trx
      .selectFrom("shipmentLine")
      .select("id")
      .where("shipmentId", "=", args.shipmentId)
      .where("companyId", "=", args.companyId)
      .limit(1)
      .executeTakeFirst(),
    trx
      .selectFrom("shipmentFixedAssetLine")
      .select("id")
      .where("shipmentId", "=", args.shipmentId)
      .where("companyId", "=", args.companyId)
      .limit(1)
      .executeTakeFirst()
  ]);
  const where = location?.name ?? "this location";
  const messages = items.map(
    (item) =>
      `${item.readableIdWithRevision ?? item.name}: no finished units are in stock at ${where} yet. Complete them to inventory on the job first.`
  );
  if (!line && !fixedAssetLine)
    throw new ValidationError({ message: messages.join(" ") });
  return messages;
}

/**
 * Takes a shipment's tags (`Shipment`, `Shipment Line`, `Shipment Line Index`)
 * off its units. A tag must name a live line of its shipment, so whatever
 * deletes lines clears theirs: one line (`shipmentLineId`), every line, or
 * with `orphansOnly` the tags whose line is gone.
 */
export async function clearShipmentTags(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    shipmentId: string;
    shipmentLineId?: string;
    orphansOnly?: boolean;
  }
) {
  let query = db
    .updateTable("trackedEntity")
    .set({
      attributes: sql`"attributes" - 'Shipment' - 'Shipment Line' - 'Shipment Line Index'`
    })
    .where("companyId", "=", args.companyId)
    .where(
      sql<boolean>`"attributes" @> jsonb_build_object('Shipment', ${args.shipmentId}::text)`
    );
  if (args.shipmentLineId) {
    query = query.where(
      sql`"attributes"->>'Shipment Line'`,
      "=",
      args.shipmentLineId
    );
  }
  if (args.orphansOnly) {
    query = query.where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM "shipmentLine" sl WHERE sl.id = "trackedEntity"."attributes"->>'Shipment Line' AND sl."shipmentId" = ${args.shipmentId} AND sl."companyId" = ${args.companyId})`
    );
  }
  await query.execute();
}

/** The header of a new Draft Outside Processing order. */
export type OutsideProcessingPurchaseOrderHeader = {
  companyId: string;
  userId: string;
  supplierId: string;
  supplierContactId: string | null;
  supplierLocationId: string | null;
  /** The job the order's badge shows. */
  jobId: string | null;
  jobReadableId: string | null;
  currencyCode: string;
  exchangeRate: number;
  /** When `exchangeRate` was read. Left out, it is now; an order that copies
   *  another's rate copies its date too. */
  exchangeRateUpdatedAt?: string | null;
  delivery: {
    locationId: string | null;
    shippingMethodId?: string | null;
    shippingTermId?: string | null;
  };
  payment: {
    paymentTermId?: string | null;
    invoiceSupplierId?: string | null;
    invoiceSupplierContactId?: string | null;
    invoiceSupplierLocationId?: string | null;
  };
};

/**
 * Creates a Draft Outside Processing order with its supplier interaction,
 * delivery and payment. Job release creates one for each supplier;
 * `movePurchaseOrderLines` creates one from the order the lines leave.
 *
 * @throws When the sequence or an insert returns no row.
 */
export async function insertOutsideProcessingPurchaseOrder(
  trx: KyselyTx,
  header: OutsideProcessingPurchaseOrderHeader
): Promise<{ id: string; purchaseOrderId: string }> {
  const { companyId, userId } = header;
  const supplierInteraction = await trx
    .insertInto("supplierInteraction")
    .values({ companyId, supplierId: header.supplierId })
    .returning(["id"])
    .executeTakeFirst();
  if (!supplierInteraction?.id) {
    throw new Error("Failed to create supplier interaction");
  }
  const nextSequence = await getNextSequence(trx, "purchaseOrder", companyId);
  if (!nextSequence) throw new Error("Failed to get next sequence");

  const order = await trx
    .insertInto("purchaseOrder")
    .values({
      purchaseOrderId: nextSequence,
      status: "Draft",
      supplierId: header.supplierId,
      supplierContactId: header.supplierContactId,
      supplierLocationId: header.supplierLocationId,
      jobId: header.jobId,
      jobReadableId: header.jobReadableId,
      companyId,
      createdBy: userId,
      purchaseOrderType: "Outside Processing",
      supplierInteractionId: supplierInteraction.id,
      currencyCode: header.currencyCode,
      exchangeRate: header.exchangeRate,
      exchangeRateUpdatedAt:
        header.exchangeRateUpdatedAt === undefined
          ? datetime.timestamp()
          : header.exchangeRateUpdatedAt
    })
    .returning(["id", "purchaseOrderId"])
    .executeTakeFirst();
  if (!order?.id) throw new Error("Failed to create purchase order");

  await Promise.all([
    trx
      .insertInto("purchaseOrderDelivery")
      .values({ id: order.id, ...header.delivery, companyId })
      .execute(),
    trx
      .insertInto("purchaseOrderPayment")
      .values({ id: order.id, ...header.payment, companyId })
      .execute()
  ]);
  return { id: order.id, purchaseOrderId: order.purchaseOrderId };
}

/**
 * Why job release may not put a supplier's outside processing lines on the
 * order the caller chose for it, or null. Release checks every chosen order
 * before it releases the first job, so a refused order releases no job.
 */
export async function outsideProcessingTargetsRefusal(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  purchaseOrdersBySupplierId: Record<string, string>
): Promise<string | null> {
  const chosen = Object.entries(purchaseOrdersBySupplierId).filter(
    ([, orderId]) => orderId && orderId !== "new"
  );
  if (chosen.length === 0) return null;
  const [orders, suppliers, company] = await Promise.all([
    db
      .selectFrom("purchaseOrder")
      .select([
        "id",
        "purchaseOrderId",
        "status",
        "supplierId",
        "currencyCode",
        "purchaseOrderType"
      ])
      .where("companyId", "=", companyId)
      .where(
        "id",
        "in",
        chosen.map(([, orderId]) => orderId)
      )
      .execute(),
    db
      .selectFrom("supplier")
      .select(["id", "currencyCode"])
      .where("companyId", "=", companyId)
      .where(
        "id",
        "in",
        chosen.map(([supplierId]) => supplierId)
      )
      .execute(),
    db
      .selectFrom("company")
      .select("baseCurrencyCode")
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow()
  ]);
  for (const [supplierId, orderId] of chosen) {
    const order = orders.find((row) => row.id === orderId);
    const refusal = outsideProcessingTargetRefusal(
      order && {
        ...order,
        currencyCode: order.currencyCode ?? company.baseCurrencyCode
      },
      {
        supplierId,
        currencyCode:
          suppliers.find((supplier) => supplier.id === supplierId)
            ?.currencyCode ?? company.baseCurrencyCode
      }
    );
    if (refusal) return refusal;
  }
  return null;
}

/** Creates receipts, shipments, NCR tasks, purchase orders and journal entries, per `type`. */
export async function createDocument(
  ctx: ServiceContext,
  raw: CreateInput
): Promise<CreateResult> {
  const input = createInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const payload = { ...input, companyId, userId };
  const { type } = payload;

  // Every receipt/shipment type writes the body's locationId onto the new
  // document (and its lines); the FK alone accepts another company's location.
  await assertCompanyRecords(
    db,
    "location",
    ["locationId" in payload ? payload.locationId : undefined],
    companyId,
    "Location"
  );

  switch (payload.type) {
    case "nonConformanceTasks": {
      const { id } = payload;

      createDocumentLogger.info("Creating a {type} document", { type, id });

      const [nonConformance, actionTasks, approvalTasks, existingReviewers] =
        await inOrder([
          () => maybeSingle(db, "nonConformance", { id, companyId }),
          () =>
            many(db, "nonConformanceActionTask", {
              nonConformanceId: id,
              companyId
            }),
          () =>
            many(db, "nonConformanceApprovalTask", {
              nonConformanceId: id,
              companyId
            }),
          () =>
            many(db, "nonConformanceReviewer", {
              nonConformanceId: id,
              companyId
            })
        ]);

      if (nonConformance.error) throw new Error(nonConformance.error.message);
      if (!nonConformance.data)
        throw new NotFoundError({ message: "Non-conformance not found" });

      const workflow = nonConformance.data?.nonConformanceWorkflowId
        ? await maybeSingle(db, "nonConformanceWorkflow", {
            id: nonConformance.data?.nonConformanceWorkflowId,
            companyId
          })
        : null;

      if (workflow?.error) throw new Error(workflow.error.message);

      const currentActionTasks =
        actionTasks.data?.reduce<Record<string, string>>((acc, d) => {
          if (d.actionTypeId && !acc[d.actionTypeId]) {
            acc[d.actionTypeId] = d.id;
          }
          return acc;
        }, {}) ?? {};

      const currentApprovalTasks =
        approvalTasks.data?.reduce<Record<string, string>>((acc, d) => {
          if (d.approvalType && !acc[d.approvalType]) {
            acc[d.approvalType] = d.id;
          }
          return acc;
        }, {}) ?? {};

      const actionTasksToDelete: string[] = [];
      const approvalTasksToDelete: string[] = [];
      const reviewersToDelete: string[] = [];

      Object.keys(currentActionTasks).forEach((actionTypeId) => {
        if (
          !(nonConformance.data?.requiredActionIds ?? []).some(
            (d) => d === actionTypeId
          )
        ) {
          actionTasksToDelete.push(currentActionTasks[actionTypeId]!);
        }
      });

      Object.keys(currentApprovalTasks).forEach((approvalType) => {
        if (
          !(nonConformance.data?.approvalRequirements ?? []).some(
            (d) => d === approvalType
          )
        ) {
          approvalTasksToDelete.push(currentApprovalTasks[approvalType]!);
        }
      });

      const actionTaskInserts: Database["public"]["Tables"]["nonConformanceActionTask"]["Insert"][] =
        [];
      const approvalTaskInserts: Database["public"]["Tables"]["nonConformanceApprovalTask"]["Insert"][] =
        [];

      const reviewerInserts: Database["public"]["Tables"]["nonConformanceReviewer"]["Insert"][] =
        [];

      nonConformance.data?.requiredActionIds?.forEach((actionTypeId, index) => {
        if (!currentActionTasks[actionTypeId]) {
          actionTaskInserts.push({
            nonConformanceId: id,
            actionTypeId,
            sortOrder: index + 1,
            companyId,
            createdBy: userId
          });
        }
      });

      nonConformance.data?.approvalRequirements?.forEach((approvalType) => {
        if (!currentApprovalTasks[approvalType]) {
          approvalTaskInserts.push({
            nonConformanceId: id,
            approvalType,
            companyId,
            createdBy: userId
          });
        }
      });

      // Check if MRB approval is required
      const hasMRBApproval =
        Array.isArray(nonConformance.data?.approvalRequirements) &&
        nonConformance.data?.approvalRequirements.includes("MRB");

      const hasExistingMRBTask =
        Object.keys(currentApprovalTasks).includes("MRB");
      const hasExistingReviewers = (existingReviewers.data?.length ?? 0) > 0;

      // If MRB is no longer required but we have existing reviewers, delete them
      if (!hasMRBApproval && hasExistingReviewers) {
        existingReviewers.data?.forEach((reviewer) => {
          reviewersToDelete.push(reviewer.id);
        });
      }
      // Only add reviewers if MRB is required and either:
      // 1. MRB task is newly added (not in currentApprovalTasks)
      // 2. There are no existing reviewers
      else if (
        hasMRBApproval &&
        (!hasExistingMRBTask || !hasExistingReviewers)
      ) {
        reviewerInserts.push({
          nonConformanceId: id,
          title: "Engineering",
          companyId,
          createdBy: userId
        });

        reviewerInserts.push({
          nonConformanceId: id,
          title: "Quality",
          companyId,
          createdBy: userId
        });
      }

      await db.transaction().execute(async (trx) => {
        if (
          typeof nonConformance.data?.content === "object" &&
          // @ts-ignore -- content is json
          Object.keys(nonConformance.data?.content ?? {}).length === 0
        ) {
          const contentFromWorkflow =
            (workflow?.data?.content as { content?: unknown[] } | null)
              ?.content ?? [];
          const insertedContent = {
            type: "doc",
            content: contentFromWorkflow
          };

          if (nonConformance.data?.description) {
            insertedContent.content.unshift({
              type: "paragraph",
              content: [
                { type: "text", text: nonConformance.data?.description }
              ]
            });
          }

          createDocumentLogger.debug("Built the issue investigation content", {
            description: nonConformance.data?.description,
            insertedContent
          });

          if (insertedContent.content.length > 0) {
            await trx
              .updateTable("nonConformance")
              .set({
                content: JSON.stringify(insertedContent)
              })
              .where("id", "=", id)
              .where("companyId", "=", companyId)
              .execute();
          }
        }

        if (actionTaskInserts.length > 0) {
          await trx
            .insertInto("nonConformanceActionTask")
            .values(actionTaskInserts)
            .execute();
        }
        if (approvalTaskInserts.length > 0) {
          await trx
            .insertInto("nonConformanceApprovalTask")
            .values(approvalTaskInserts)
            .execute();
        }

        if (actionTasksToDelete.length > 0) {
          await trx
            .deleteFrom("nonConformanceActionTask")
            .where("id", "in", actionTasksToDelete)
            .where("companyId", "=", companyId)
            .execute();
        }
        if (approvalTasksToDelete.length > 0) {
          await trx
            .deleteFrom("nonConformanceApprovalTask")
            .where("id", "in", approvalTasksToDelete)
            .where("companyId", "=", companyId)
            .execute();
        }

        if (reviewerInserts.length > 0) {
          await trx
            .insertInto("nonConformanceReviewer")
            .values(reviewerInserts)
            .execute();
        }

        if (reviewersToDelete.length > 0) {
          await trx
            .deleteFrom("nonConformanceReviewer")
            .where("id", "in", reviewersToDelete)
            .where("companyId", "=", companyId)
            .execute();
        }
      });
      return { success: true };
    }

    case "purchaseOrderFromJob": {
      const { jobId, purchaseOrdersBySupplierId } = payload;
      // The PO each supplier's lines landed on (created or chosen), so a caller
      // releasing several jobs can put them on one PO per supplier.
      const purchaseOrderIdsBySupplierId: Record<string, string> = {};

      createDocumentLogger.info("Creating a {type} document", {
        type,
        jobId,
        companyId,
        userId
      });
      const [job, jobOperations] = await inOrder([
        () => maybeSingle(db, "job", { id: jobId, companyId }),
        () =>
          many<
            "jobOperation",
            rowsModule.Tables["jobOperation"]["Row"] & {
              jobMakeMethod: Pick<
                rowsModule.Tables["jobMakeMethod"]["Row"],
                "itemId"
              > | null;
            }
          >(
            db,
            "jobOperation",
            { jobId, companyId },
            {
              embed: {
                jobMakeMethod: {
                  table: "jobMakeMethod",
                  via: "jobMakeMethodId",
                  columns: ["itemId"]
                }
              }
            }
          )
      ]);

      if (job.error) throw new Error(job.error.message);
      if (!job.data) throw new NotFoundError({ message: "Job not found" });
      if (jobOperations.error) throw new Error(jobOperations.error.message);

      // Caller-chosen existing POs must belong to this company — lines are
      // appended to them by id below.
      await assertCompanyRecords(
        db,
        "purchaseOrder",
        Object.values(
          purchaseOrdersBySupplierId as Record<string, string>
        ).filter((poId) => poId && poId !== "new"),
        companyId,
        "Purchase order"
      );

      const outsideOperations = jobOperations.data?.filter(
        (d) => d.operationType === "Outside Processing"
      );

      if (outsideOperations.length > 0) {
        const supplierProcessIds = new Set(
          outsideOperations
            .map((d) => d.operationSupplierProcessId)
            .filter(Boolean)
        );
        const outsideProcessIds = new Set(
          outsideOperations.map((d) => d.processId).filter(Boolean)
        );
        const [
          supplierProcesses,
          supplierProcessesByProcess,
          existingPurchaseOrderLines
        ] = await inOrder([
          () =>
            supplierProcessIds.size > 0
              ? many(db, "supplierProcess", {
                  id: Array.from(supplierProcessIds) as string[],
                  companyId
                })
              : Promise.resolve({ data: [], error: null }),
          () =>
            outsideProcessIds.size > 0
              ? many(db, "supplierProcess", {
                  processId: Array.from(outsideProcessIds),
                  companyId
                })
              : Promise.resolve({ data: [], error: null }),
          () =>
            many(db, "purchaseOrderLine", {
              jobId,
              companyId,
              jobOperationId: outsideOperations.map((d) => d.id)
            })
        ]);

        if (supplierProcesses.error)
          throw new Error(supplierProcesses.error.message);
        if (supplierProcessesByProcess.error)
          throw new Error(supplierProcessesByProcess.error.message);

        // Resolve an operation's supplier process: its own, or — when it has none
        // — the sole supplier configured for its process (a process with exactly
        // one supplier is unambiguous). Mirrors the release modal's resolution so
        // an operation the modal counted as "has a supplier" actually gets a PO.
        const allSupplierProcesses = [
          ...(supplierProcesses.data ?? []),
          ...(supplierProcessesByProcess.data ?? [])
        ];
        const supplierProcessById = new Map(
          allSupplierProcesses.map((sp) => [sp.id, sp])
        );
        const supplierProcessesByProcessId = new Map<
          string,
          typeof allSupplierProcesses
        >();
        for (const sp of supplierProcessesByProcess.data ?? []) {
          const list = supplierProcessesByProcessId.get(sp.processId) ?? [];
          list.push(sp);
          supplierProcessesByProcessId.set(sp.processId, list);
        }
        const resolveSupplierProcess = (oo: {
          operationSupplierProcessId: string | null;
          processId: string | null;
        }) => {
          if (oo.operationSupplierProcessId) {
            return supplierProcessById.get(oo.operationSupplierProcessId);
          }
          const candidates = oo.processId
            ? (supplierProcessesByProcessId.get(oo.processId) ?? [])
            : [];
          return candidates.length === 1 ? candidates[0] : undefined;
        };

        const outsideOperationsBySupplierId = outsideOperations.reduce<
          Record<
            string,
            (Database["public"]["Tables"]["jobOperation"]["Row"] & {
              jobMakeMethod: { itemId: string } | null;
            })[]
          >
        >((acc, oo) => {
          const supplierProcess = resolveSupplierProcess(oo);
          if (
            existingPurchaseOrderLines.data?.find(
              (d) => d.jobOperationId === oo.id
            )
          ) {
            return acc;
          }
          if (!supplierProcess) return acc;
          if (!acc[supplierProcess.supplierId]) {
            acc[supplierProcess.supplierId] = [];
          }
          acc[supplierProcess.supplierId]!.push(oo);
          return acc;
        }, {});

        const supplierIds = new Set(Object.keys(outsideOperationsBySupplierId));
        const itemIds = new Set(
          outsideOperations.map((d) => d.jobMakeMethod?.itemId).filter(Boolean)
        );

        const [
          suppliers,
          supplierPayments,
          supplierShipping,
          items,
          supplierTaxes
        ] = await inOrder([
          () =>
            many(db, "supplier", {
              id: Array.from(supplierIds),
              companyId
            }),
          () =>
            many(db, "supplierPayment", {
              supplierId: Array.from(supplierIds),
              companyId
            }),
          () =>
            many(db, "supplierShipping", {
              supplierId: Array.from(supplierIds),
              companyId
            }),
          () =>
            many(db, "item", {
              id: Array.from(itemIds) as string[],
              companyId
            }),
          () =>
            many(db, "supplierTax", {
              supplierId: Array.from(supplierIds),
              companyId
            })
        ]);

        if (suppliers.error) throw new Error(suppliers.error.message);
        if (supplierTaxes.error) throw new Error(supplierTaxes.error.message);
        // Each line takes its supplier's tax, as a line added on the order
        // does (`newPurchaseLineTax`).
        const [supplierTaxCodes, today] = await Promise.all([
          loadTaxCodes(
            db,
            companyId,
            (supplierTaxes.data ?? []).map((row) => row.taxCodeId),
            null
          ),
          getCompanyTimeZone(db, companyId).then((tz) =>
            datetime.today(tz).toString()
          )
        ]);
        if (supplierPayments.error)
          throw new Error(supplierPayments.error.message);
        if (supplierShipping.error)
          throw new Error(supplierShipping.error.message);
        const supplierParties = await readDefaultPurchaseOrderSupplierParties(
          {
            suppliers: Promise.resolve(suppliers),
            shippings: Promise.resolve(supplierShipping),
            // `many` throws; the defaults are best-effort, so a throw reads as a failed read.
            locations: many(
              db,
              "supplierLocation",
              { supplierId: Array.from(supplierIds), companyId },
              { columns: ["id", "supplierId"] }
            ).then(
              (result) => result,
              (error: unknown) => ({ data: null, error })
            )
          },
          { companyId, jobId }
        );

        // A supplier with no configured currency means "the company's own
        // base currency" (rate 1 by definition) -- never a hardcoded USD,
        // which is only correct for USD-base companies.
        const companyRecord = await single(
          db,
          "company",
          { id: companyId },
          { columns: ["baseCurrencyCode"] }
        );
        if (companyRecord.error) {
          throw new Error(companyRecord.error.message);
        }
        const baseCurrencyCode = companyRecord.data.baseCurrencyCode;

        const currencyCodes = new Set(
          suppliers.data?.map((d) => d.currencyCode ?? baseCurrencyCode)
        );

        // get_exchange_rate raises on a missing rate -- a resolver error
        // must fail the operation rather than default the rate.
        const exchangeRates = await Promise.all(
          Array.from(currencyCodes).map(async (currencyCode) => {
            const exchangeRate = await rpcValue(db, "get_exchange_rate", {
              p_company_id: companyId,
              p_currency_code: currencyCode
            });
            if (exchangeRate.error) {
              throw new Error(exchangeRate.error.message);
            }
            return {
              currencyCode,
              exchangeRate: Number(exchangeRate.data)
            };
          })
        );

        await db.transaction().execute(async (trx) => {
          for await (const supplier of Object.keys(
            outsideOperationsBySupplierId
          )) {
            const outsideOperations = outsideOperationsBySupplierId[supplier];

            const payment = supplierPayments.data?.find(
              (d) => d.supplierId === supplier
            );
            const shipping = supplierShipping.data?.find(
              (d) => d.supplierId === supplier
            );

            const supplierCurrencyCode =
              suppliers.data?.find((d) => d.id === supplier)?.currencyCode ??
              baseCurrencyCode;
            const exchangeRate = exchangeRates.find(
              (d) => d.currencyCode === supplierCurrencyCode
            )?.exchangeRate;
            if (exchangeRate === undefined) {
              throw new Error(
                `No exchange rate resolved for currency ${supplierCurrencyCode}`
              );
            }

            let purchaseOrderId =
              purchaseOrdersBySupplierId[supplier] === "new"
                ? undefined
                : purchaseOrdersBySupplierId[supplier];

            const chosen = !!purchaseOrderId;
            if (!purchaseOrderId) {
              const party = supplierParties.get(supplier);
              const created = await insertOutsideProcessingPurchaseOrder(trx, {
                companyId,
                userId,
                supplierId: supplier,
                supplierContactId: party?.supplierContactId ?? null,
                supplierLocationId: party?.supplierLocationId ?? null,
                jobId,
                jobReadableId: job.data?.jobId ?? null,
                currencyCode: supplierCurrencyCode,
                exchangeRate,
                delivery: {
                  locationId: job.data?.locationId ?? null,
                  shippingMethodId: shipping?.shippingMethodId,
                  shippingTermId: shipping?.shippingTermId
                },
                payment: {
                  paymentTermId: payment?.paymentTermId,
                  invoiceSupplierId: payment?.invoiceSupplierId,
                  invoiceSupplierContactId: payment?.invoiceSupplierContactId,
                  invoiceSupplierLocationId: payment?.invoiceSupplierLocationId
                }
              });
              purchaseOrderId = created.id;
            }

            purchaseOrderIdsBySupplierId[supplier] = purchaseOrderId;

            const [order, decimals] = await Promise.all([
              trx
                .selectFrom("purchaseOrder")
                .select([
                  "purchaseOrderId",
                  "orderDate",
                  "currencyCode",
                  "exchangeRate",
                  "status",
                  "supplierId",
                  "purchaseOrderType"
                ])
                .where("id", "=", purchaseOrderId)
                .where("companyId", "=", companyId)
                .executeTakeFirst(),
              // A currency not set up leaves the amount to the line form.
              currencyDecimals(trx, companyId, supplierCurrencyCode).catch(
                () => null
              )
            ]);
            // A chosen order takes the lines only if it can (`releaseCheckedJobs`
            // checked first; this guards every other caller). Its lines take its
            // rate: the header trigger keeps every line at the header's rate.
            if (chosen) {
              const refusal = outsideProcessingTargetRefusal(
                order && {
                  ...order,
                  currencyCode: order.currencyCode ?? baseCurrencyCode
                },
                { supplierId: supplier, currencyCode: supplierCurrencyCode }
              );
              if (refusal) throw new RuleError({ message: refusal });
            }
            const orderRate = order?.exchangeRate ?? exchangeRate;
            const taxDate = order?.orderDate ?? today;
            const supplierTaxCodeId =
              supplierTaxes.data?.find((row) => row.supplierId === supplier)
                ?.taxCodeId ?? null;
            const supplierDecision = decideLineTax({
              source: "purchase",
              taxExempt: false,
              taxExemptionReason: null,
              itemTaxable: true,
              locationTaxCode: null,
              partyTaxCode: supplierTaxCodeId
                ? (supplierTaxCodes.get(supplierTaxCodeId) ?? null)
                : null,
              fallbackTaxPercent: 0,
              date: taxDate
            });

            const purchaseOrderLineInserts: Database["public"]["Tables"]["purchaseOrderLine"]["Insert"][] =
              [];

            // Create purchase order lines for each process
            for await (const operation of outsideOperations!) {
              // Get the item associated with the operation
              const item = items.data?.find(
                (d) => d.id === operation.jobMakeMethod?.itemId
              );
              const supplierProcess = resolveSupplierProcess(operation);

              if (item && supplierProcess) {
                // Released alone, the line pays its own minimum. Reprice shares
                // one minimum across the lines of a process on one order.
                const supplierUnitPrice = priceOutsideProcessingLines(
                  [
                    {
                      quantity: operation.operationQuantity ?? 0,
                      unitCost: operation.operationUnitCost ?? 0,
                      minimumCost: operation.operationMinimumCost ?? 0
                    }
                  ],
                  orderRate
                ).lines[0]!.supplierUnitPrice;
                const purchaseQuantity = operation.operationQuantity || 1;

                const tax = newPurchaseLineTax(supplierDecision, {
                  itemTaxable: item.taxable !== false,
                  date: taxDate,
                  base: taxableBase(supplierUnitPrice, purchaseQuantity, 0),
                  currencyDecimals: decimals
                });
                if (tax.error !== null)
                  throw new ValidationError({ message: tax.error });

                // Create purchase order line
                purchaseOrderLineInserts.push({
                  ...tax.data,
                  purchaseOrderId,
                  purchaseOrderLineType: item.type,
                  itemId: item.id,
                  description: item.name || item.description,
                  purchaseQuantity,
                  purchaseUnitOfMeasureCode: item.unitOfMeasureCode,
                  inventoryUnitOfMeasureCode: item.unitOfMeasureCode,
                  conversionFactor: 1,
                  supplierUnitPrice,
                  locationId: job.data?.locationId,
                  jobId: job.data?.id,
                  jobOperationId: operation.id,
                  companyId,
                  createdBy: userId,
                  exchangeRate: orderRate
                });
              }
            }

            // Insert all purchase order lines
            if (purchaseOrderLineInserts.length > 0) {
              await trx
                .insertInto("purchaseOrderLine")
                .values(purchaseOrderLineInserts)
                .execute();
            }
          }
        });
      }

      return { success: true, purchaseOrderIdsBySupplierId };
    }
    case "receiptDefault": {
      const { locationId } = payload;
      let createdDocumentId;
      createDocumentLogger.info("Creating a {type} document", {
        type,
        locationId,
        companyId,
        userId
      });
      const id = await db.transaction().execute(async (trx) => {
        createdDocumentId = await getNextSequence(trx, "receipt", companyId);
        const newReceipt = await trx
          .insertInto("receipt")
          .values({
            receiptId: createdDocumentId,
            companyId: companyId,
            locationId: locationId,
            createdBy: userId
          })
          .returning(["id", "receiptId"])
          .execute();

        createdDocumentId = newReceipt?.[0]?.id;
        if (!createdDocumentId) throw new Error("Failed to create receipt");
        return createdDocumentId;
      });

      return { id };
    }
    case "receiptFromPurchaseOrder": {
      const {
        purchaseOrderId,
        receiptId: existingReceiptId,
        locationId: userLocationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        purchaseOrderId,
        existingReceiptId,
        userLocationId,
        userId
      });

      const [purchaseOrder, purchaseOrderLines, fixedAssetPoLines, receipt] =
        await inOrder([
          () =>
            single(db, "purchaseOrders", { companyId, id: purchaseOrderId }),
          () =>
            many(db, "purchaseOrderLine", {
              companyId,
              purchaseOrderId,
              purchaseOrderLineType: [
                "Part",
                "Material",
                "Tool",
                "Fixture",
                "Consumable"
              ]
            }),
          () =>
            many(
              db,
              "purchaseOrderLine",
              {
                companyId,
                purchaseOrderId,
                purchaseOrderLineType: "Fixed Asset"
              },
              {
                columns: [
                  "id",
                  "purchaseOrderLineType",
                  "assetId",
                  "purchaseQuantity",
                  "quantityReceived",
                  "receivedComplete"
                ]
              }
            ),
          () =>
            maybeSingle(db, "receipt", { companyId, id: existingReceiptId! })
        ]);

      if (!purchaseOrder.data)
        throw new NotFoundError({ message: "Purchase order not found" });
      if (purchaseOrderLines.error)
        throw new Error(purchaseOrderLines.error.message);

      // A Draft whose location the user changed keeps the location they chose.
      const locationChosen =
        !!userLocationId &&
        !!receipt.data &&
        userLocationId !== receipt.data.locationId;
      let locationId = locationChosen
        ? userLocationId
        : purchaseOrder.data.locationId;
      if (
        !locationChosen &&
        purchaseOrderLines.data.some(
          (d) => d.locationId !== locationId && d.locationId === userLocationId
        )
      ) {
        locationId = userLocationId ?? null;
      }

      // Every line becomes a receipt line, whatever location it names, so
      // every line's item is read: posting writes a batch or serial line's
      // stock only when its tracking flag is set.
      const receiptItemIds = [
        ...new Set(
          purchaseOrderLines.data
            .map((d) => d.itemId)
            .filter((id): id is string => !!id)
        )
      ];
      const items = await many(
        db,
        "item",
        { companyId, id: receiptItemIds },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // Map (itemId, locationId) -> defaultStorageUnitId. Receipt lines
      // fall back to the pickMethod-configured storage unit for their
      // destination location when the purchase order line doesn't pin
      // one explicitly. Scoped by locationId because a single item can
      // be stocked across multiple locations with different defaults
      // per location (that's why pickMethod exists).
      const pickMethods = await many(
        db,
        "pickMethod",
        { companyId, itemId: receiptItemIds },
        { columns: ["itemId", "locationId", "defaultStorageUnitId"] }
      );
      const pickMethodKey = (itemId: string, loc: string | null) =>
        `${itemId}::${loc ?? ""}`;
      const defaultStorageUnitByItemLocation = new Map<string, string>();
      for (const row of pickMethods.data ?? []) {
        if (row.defaultStorageUnitId) {
          defaultStorageUnitByItemLocation.set(
            pickMethodKey(row.itemId, row.locationId),
            row.defaultStorageUnitId
          );
        }
      }

      // A supplied id that is not this company's receipt is a 404, not a
      // silent create-new.
      if (existingReceiptId && !receipt.data)
        throw new NotFoundError({ message: "Receipt not found" });
      const hasReceipt = !!receipt.data?.id;
      const isOutsideOperation =
        purchaseOrder.data.purchaseOrderType === "Outside Processing";

      // A part with a Receipt inspection plan is received into the location's
      // inspection storage unit, and the line keeps a snapshot of that.
      const lineLocationIds = [
        ...new Set(
          [
            locationId,
            ...purchaseOrderLines.data.map((d) => d.locationId)
          ].filter((id): id is string => !!id)
        )
      ];
      const pinnedStorageUnitIds = [
        ...new Set(
          purchaseOrderLines.data
            .map((d) => d.storageUnitId)
            .filter((id): id is string => !!id)
        )
      ];
      const [inspectionAssignments, receiptLocations, pinnedStorageUnits] =
        await Promise.all([
          many(
            db,
            "itemInspectionDocumentAssignment",
            { companyId, usage: "Receipt", itemId: receiptItemIds },
            { columns: ["itemId"] }
          ),
          many(
            db,
            "location",
            { companyId, id: lineLocationIds },
            { columns: ["id", "inspectionStorageUnitId"] }
          ),
          many(
            db,
            "storageUnit",
            { companyId, id: pinnedStorageUnitIds },
            { columns: ["id", "locationId"] }
          )
        ]);
      if (inspectionAssignments.error)
        throw new Error(inspectionAssignments.error.message);
      if (receiptLocations.error)
        throw new Error(receiptLocations.error.message);
      if (pinnedStorageUnits.error)
        throw new Error(pinnedStorageUnits.error.message);
      const storageUnitLocation = new Map(
        (pinnedStorageUnits.data ?? []).map((row) => [row.id, row.locationId])
      );
      const inspectedItemIds = new Set(
        isOutsideOperation
          ? []
          : (inspectionAssignments.data ?? []).map((row) => row.itemId)
      );
      const inspectionUnitByLocation = new Map(
        (receiptLocations.data ?? []).map((row) => [
          row.id,
          row.inspectionStorageUnitId
        ])
      );

      const previouslyReceivedQuantitiesByLine = (
        purchaseOrderLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.quantityReceived ?? 0;
        return acc;
      }, {});

      // The tax the company cannot reclaim is cost; the recoverable share
      // goes to Tax Paid when the invoice posts, so it never enters the
      // received cost. A Reverse Charge code's non-recoverable share is
      // self-assessed cost the supplier did not charge. With no code this
      // is the receipt's historical cost. The tax point is the PO's order
      // date, the date its lines' rates were taken on. A draft never refuses:
      // a code with no rate in force then splits nothing (all of the
      // supplier's tax is cost), and posting the receipt refuses it.
      const receiptTaxCodes = await loadTaxCodes(
        db,
        companyId,
        purchaseOrderLines.data.map((line) => line.taxCodeId),
        purchaseOrder.data.orderDate ??
          datetime.today(await resolveCompanyTimeZone(db, companyId)).toString()
      );
      const receiptTax = (line: (typeof purchaseOrderLines.data)[number]) =>
        receiptLineTax({
          base:
            (line.purchaseQuantity ?? 0) * (line.unitPrice ?? 0) +
            (line.shippingCost ?? 0),
          taxAmount: line.taxAmount ?? 0,
          code: line.taxCodeId ? receiptTaxCodes.get(line.taxCodeId) : undefined
        });
      const { startAtZero, batchNumbersFromPurchaseOrder } =
        await receiptSettings(db, companyId);
      const batchNumberBase =
        batchNumbersFromPurchaseOrder && purchaseOrder.data.purchaseOrderId
          ? receiptBatchNumberBase(
              purchaseOrder.data.purchaseOrderId,
              datetime
                .today(
                  locationId
                    ? await getLocationTimeZone(db, locationId, companyId)
                    : await getCompanyTimeZone(db, companyId)
                )
                .toString()
            )
          : null;

      const receiptLineItems = purchaseOrderLines.data.reduce<
        ReceiptLineItem[]
      >((acc, d) => {
        if (
          !d.itemId ||
          !d.purchaseQuantity ||
          d.receivedComplete ||
          d.purchaseOrderLineType === "Service" ||
          d.purchaseOrderLineType === "G/L Account"
        ) {
          return acc;
        }

        const unitPrice = d.unitPrice ?? 0;
        const outstandingQuantity =
          d.purchaseQuantity - (previouslyReceivedQuantitiesByLine[d.id!] ?? 0);
        // Every line is received at the receipt's location (the insert below
        // sets it), so its bin must be one of that location's.
        const lineLocationId = locationId ?? d.locationId ?? null;
        const pinnedStorageUnitId =
          d.storageUnitId &&
          storageUnitLocation.get(d.storageUnitId) === lineLocationId
            ? d.storageUnitId
            : null;

        acc.push({
          lineId: d.id,
          companyId: companyId,
          itemId: d.itemId,
          orderQuantity: d.purchaseQuantity * (d.conversionFactor ?? 1),
          outstandingQuantity: outstandingQuantity * (d.conversionFactor ?? 1),
          receivedQuantity: startAtZero
            ? 0
            : outstandingQuantity * (d.conversionFactor ?? 1),
          conversionFactor: d.conversionFactor ?? 1,
          requiresSerialTracking:
            serializedItems.has(d.itemId) && !isOutsideOperation,
          requiresBatchTracking:
            batchItems.has(d.itemId) && !isOutsideOperation,
          unitPrice: receiptUnitCost({
            unitPrice,
            conversionFactor: d.conversionFactor ?? 1,
            purchaseQuantity: d.purchaseQuantity,
            ...receiptTax(d),
            shippingCost: d.shippingCost ?? 0
          }),
          unitOfMeasure: d.inventoryUnitOfMeasureCode ?? "EA",
          locationId: lineLocationId,
          requiresInspection: inspectedItemIds.has(d.itemId),
          storageUnitId:
            (inspectedItemIds.has(d.itemId)
              ? inspectionUnitByLocation.get(lineLocationId ?? "")
              : null) ??
            pinnedStorageUnitId ??
            defaultStorageUnitByItemLocation.get(
              pickMethodKey(d.itemId!, lineLocationId)
            ) ??
            null,
          createdBy: userId ?? ""
        });

        return acc;
      }, []);

      const hasUnreceivedFaLines = (fixedAssetPoLines.data ?? []).some(
        (d) => d.assetId && d.purchaseQuantity && !d.receivedComplete
      );
      if (receiptLineItems.length === 0 && !hasUnreceivedFaLines) {
        throw new Error("No valid receipt line items found");
      }

      let receiptId = hasReceipt ? receipt.data?.id! : "";
      let receiptIdReadable = hasReceipt ? receipt.data?.receiptId! : "";

      await db.transaction().execute(async (trx) => {
        if (hasReceipt) {
          // update existing receipt
          await trx
            .updateTable("receipt")
            .set({
              sourceDocument: "Purchase Order",
              sourceDocumentId: purchaseOrder.data.id,
              sourceDocumentReadableId: purchaseOrder.data.purchaseOrderId,
              // The draft may be switching to a PO from a different supplier.
              // Generated batches take their Supplier attribute from the
              // receipt, so it has to follow the new PO.
              supplierId: purchaseOrder.data.supplierId,
              supplierInteractionId: purchaseOrder.data.supplierInteractionId,
              locationId: locationId,
              updatedBy: userId
            })
            .where("id", "=", receiptId)
            .returning(["id", "receiptId"])
            .where("companyId", "=", companyId)
            .execute();
          await deleteDraftReceiptLines(trx, companyId, receiptId);
        } else {
          receiptIdReadable = await getNextSequence(trx, "receipt", companyId);
          const newReceipt = await trx
            .insertInto("receipt")
            .values({
              receiptId: receiptIdReadable,
              sourceDocument: "Purchase Order",
              sourceDocumentId: purchaseOrder.data.id,
              sourceDocumentReadableId: purchaseOrder.data.purchaseOrderId,
              supplierId: purchaseOrder.data.supplierId,
              supplierInteractionId: purchaseOrder.data.supplierInteractionId,
              companyId: companyId,
              locationId: locationId,
              createdBy: userId
            })
            .returning(["id", "receiptId"])
            .execute();

          receiptId = newReceipt?.[0]?.id!;
          receiptIdReadable = newReceipt?.[0]?.receiptId!;
        }

        if (receiptLineItems.length > 0) {
          const lines = await trx
            .insertInto("receiptLine")
            .values(
              receiptLineItems.map((line) => ({
                ...line,
                receiptId: receiptId,
                locationId
              }))
            )
            .returning([
              "id",
              "itemId",
              "receivedQuantity",
              "requiresBatchTracking"
            ])
            .execute();

          if (batchNumberBase) {
            await assignReceiptBatchNumbers(trx, {
              companyId,
              receiptId,
              purchaseOrderId: purchaseOrder.data.id!,
              base: batchNumberBase,
              lines: lines.flatMap((line) =>
                line.requiresBatchTracking && line.itemId
                  ? [
                      {
                        id: line.id,
                        itemId: line.itemId,
                        receivedQuantity: Number(line.receivedQuantity ?? 0)
                      }
                    ]
                  : []
              )
            });
          }
        }

        const unreceivedFaLines = (fixedAssetPoLines.data ?? []).filter(
          (d) => d.assetId && d.purchaseQuantity && !d.receivedComplete
        );
        if (unreceivedFaLines.length > 0) {
          await trx
            .deleteFrom("receiptFixedAssetLine")
            .where("receiptId", "=", receiptId)
            .where("companyId", "=", companyId)
            .execute();
          await trx
            .insertInto("receiptFixedAssetLine")
            .values(
              unreceivedFaLines.map((line) => ({
                receiptId: receiptId,
                purchaseOrderLineId: line.id,
                received: !startAtZero,
                companyId,
                createdBy: userId
              }))
            )
            .execute();
        }
      });

      return { id: receiptId };
    }
    case "receiptFromInboundTransfer": {
      const { warehouseTransferId, receiptId: existingReceiptId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        warehouseTransferId,
        existingReceiptId,
        userId
      });

      const [warehouseTransfer, warehouseTransferLines, receipt] =
        await inOrder([
          () =>
            single(db, "warehouseTransfer", {
              companyId,
              id: warehouseTransferId
            }),
          () =>
            many(db, "warehouseTransferLine", {
              companyId,
              transferId: warehouseTransferId
            }),
          () =>
            maybeSingle(db, "receipt", { companyId, id: existingReceiptId! })
        ]);

      if (!warehouseTransfer.data)
        throw new NotFoundError({ message: "Warehouse transfer not found" });
      if (warehouseTransferLines.error)
        throw new Error(warehouseTransferLines.error.message);

      const locationId = warehouseTransfer.data.toLocationId;

      const items = await many(
        db,
        "item",
        {
          companyId,
          id: warehouseTransferLines.data
            .map((d) => d.itemId)
            .filter(Boolean) as string[]
        },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's receipt is a 404, not a
      // silent create-new.
      if (existingReceiptId && !receipt.data)
        throw new NotFoundError({ message: "Receipt not found" });
      const hasReceipt = !!receipt.data?.id;

      const previouslyReceivedQuantitiesByLine = (
        warehouseTransferLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.receivedQuantity ?? 0;
        return acc;
      }, {});

      const { startAtZero } = await receiptSettings(db, companyId);

      const receiptLineItems = warehouseTransferLines.data.reduce<
        ReceiptLineItem[]
      >((acc, d) => {
        if (!d.itemId || !d.quantity) return acc;

        const serialTracking = serializedItems.has(d.itemId);
        const batchTracking = batchItems.has(d.itemId);
        // For unshipped lines, we want all lines where shippedQuantity < quantity
        const quantityToReceive = Math.max(
          0,
          (d.shippedQuantity ?? 0) -
            (previouslyReceivedQuantitiesByLine[d.id] ?? 0)
        );

        if (quantityToReceive === 0) return acc;

        acc.push({
          lineId: d.id,
          itemId: d.itemId,
          locationId: d.toLocationId ?? locationId,
          storageUnitId: d.toStorageUnitId,
          requiresSerialTracking: serialTracking,
          requiresBatchTracking: batchTracking,
          receivedQuantity: startAtZero ? 0 : quantityToReceive,
          outstandingQuantity: quantityToReceive,
          unitPrice: 0, // Transfers don't have a unit price
          conversionFactor: 1,
          unitOfMeasure: d.unitOfMeasureCode ?? "EA",
          companyId,
          createdBy: userId,
          orderQuantity: d.quantity ?? 0
        });

        return acc;
      }, []);

      if (receiptLineItems.length === 0) {
        throw new Error("No lines to receive");
      }

      const result = await db.transaction().execute(async (trx) => {
        const receiptId = await getNextSequence(trx, "receipt", companyId);

        let id: string;
        if (hasReceipt) {
          id = receipt.data!.id;
          await trx
            .updateTable("receipt")
            .set({
              sourceDocument: "Inbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertReceipt = await trx
            .insertInto("receipt")
            .values({
              receiptId,
              sourceDocument: "Inbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertReceipt[0]?.id ?? "";
        }

        if (hasReceipt) await deleteDraftReceiptLines(trx, companyId, id);

        await trx
          .insertInto("receiptLine")
          .values(
            receiptLineItems.map((lineItem) => ({
              ...lineItem,
              receiptId: id
            }))
          )
          .execute();

        return { id };
      });

      return result;
    }
    case "receiptFromSalesReturnOrder": {
      const {
        salesReturnOrderId,
        receiptId: existingReceiptId,
        locationId: userLocationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        salesReturnOrderId,
        existingReceiptId,
        userId
      });

      const [salesReturnOrder, salesReturnOrderLines, receipt] = await inOrder([
        () =>
          single(db, "salesReturnOrder", {
            id: salesReturnOrderId,
            companyId
          }),
        () =>
          many(db, "salesReturnOrderLine", {
            salesReturnOrderId,
            companyId
          }),
        () => maybeSingle(db, "receipt", { companyId, id: existingReceiptId! })
      ]);

      if (!salesReturnOrder.data)
        throw new NotFoundError({ message: "Sales return order not found" });
      if (salesReturnOrder.data.status !== "To Receive")
        throw new Error(
          `Cannot receive against a return order in ${salesReturnOrder.data.status} status`
        );
      if (salesReturnOrderLines.error)
        throw new Error(salesReturnOrderLines.error.message);

      const locationId =
        userLocationId ?? salesReturnOrder.data.locationId ?? null;
      if (!locationId)
        throw new Error(
          "The return order has no receiving location — set one before creating a receipt"
        );

      const returnItemIds = salesReturnOrderLines.data
        .map((d) => d.itemId)
        .filter(Boolean) as string[];
      const items = await many(
        db,
        "item",
        { companyId, id: returnItemIds },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      const pickMethods = await many(
        db,
        "pickMethod",
        { companyId, itemId: returnItemIds },
        { columns: ["itemId", "locationId", "defaultStorageUnitId"] }
      );
      const defaultStorageUnitByItem = new Map<string, string>();
      for (const row of pickMethods.data ?? []) {
        if (row.defaultStorageUnitId && row.locationId === locationId) {
          defaultStorageUnitByItem.set(row.itemId, row.defaultStorageUnitId);
        }
      }

      // Returned goods land in the location's inspection storage unit when it
      // has one; the RMA line disposition releases them.
      const returnLocation = locationId
        ? await maybeSingle(
            db,
            "location",
            { id: locationId, companyId },
            { columns: ["inspectionStorageUnitId"] }
          )
        : { data: null, error: null };
      if (returnLocation.error) throw new Error(returnLocation.error.message);
      const returnInspectionStorageUnitId =
        returnLocation.data?.inspectionStorageUnitId ?? null;

      // A supplied id that is not this company's receipt is a 404, not a
      // silent create-new.
      if (existingReceiptId && !receipt.data)
        throw new NotFoundError({ message: "Receipt not found" });
      const hasReceipt = !!receipt.data?.id;
      // Re-targeting deletes and rebuilds the lines — only a Draft may be
      // rebuilt; a Posted document's lines are referenced by ledger rows.
      if (hasReceipt && receipt.data!.status !== "Draft")
        throw new Error(`Cannot re-source a ${receipt.data!.status} receipt`);

      const { startAtZero } = await receiptSettings(db, companyId);

      const receiptLineItems = salesReturnOrderLines.data.reduce<
        ReceiptLineItem[]
      >((acc, d) => {
        if (!d.itemId || !d.quantity || d.closedComplete) return acc;

        const outstanding = Math.max(
          0,
          (d.quantity ?? 0) - (d.quantityReceived ?? 0)
        );
        if (outstanding === 0) return acc;

        acc.push({
          lineId: d.id,
          itemId: d.itemId,
          locationId,
          storageUnitId:
            returnInspectionStorageUnitId ??
            defaultStorageUnitByItem.get(d.itemId) ??
            null,
          requiresSerialTracking: serializedItems.has(d.itemId),
          requiresBatchTracking: batchItems.has(d.itemId),
          receivedQuantity: startAtZero ? 0 : outstanding,
          outstandingQuantity: outstanding,
          // Cost is resolved at posting (original outbound cost / current /
          // zero-value reason) — never the line's credit-basis unitPrice.
          unitPrice: 0,
          conversionFactor: 1,
          unitOfMeasure: d.unitOfMeasureCode ?? "EA",
          companyId,
          createdBy: userId,
          orderQuantity: d.quantity ?? 0
        });

        return acc;
      }, []);

      if (receiptLineItems.length === 0) {
        throw new Error("No lines to receive");
      }

      const result = await db.transaction().execute(async (trx) => {
        const receiptId = await getNextSequence(trx, "receipt", companyId);

        let id: string;
        if (hasReceipt) {
          id = receipt.data!.id;
          await trx
            .updateTable("receipt")
            .set({
              sourceDocument: "Sales Return Order",
              sourceDocumentId: salesReturnOrderId,
              sourceDocumentReadableId:
                salesReturnOrder.data.salesReturnOrderId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertReceipt = await trx
            .insertInto("receipt")
            .values({
              receiptId,
              sourceDocument: "Sales Return Order",
              sourceDocumentId: salesReturnOrderId,
              sourceDocumentReadableId:
                salesReturnOrder.data.salesReturnOrderId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertReceipt[0]?.id ?? "";
        }

        if (hasReceipt) await deleteDraftReceiptLines(trx, companyId, id);

        await trx
          .insertInto("receiptLine")
          .values(
            receiptLineItems.map((lineItem) => ({
              ...lineItem,
              receiptId: id
            }))
          )
          .execute();

        return { id };
      });

      return result;
    }
    case "receiptFromWarehouseTransfer": {
      const { warehouseTransferId, receiptId: existingReceiptId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        warehouseTransferId,
        existingReceiptId,
        userId
      });

      const [warehouseTransfer, warehouseTransferLines, receipt] =
        await inOrder([
          () =>
            single(db, "warehouseTransfer", {
              companyId,
              id: warehouseTransferId
            }),
          () =>
            many(db, "warehouseTransferLine", {
              companyId,
              transferId: warehouseTransferId
            }),
          () =>
            maybeSingle(db, "receipt", { companyId, id: existingReceiptId! })
        ]);

      if (!warehouseTransfer.data)
        throw new NotFoundError({ message: "Warehouse transfer not found" });
      if (warehouseTransferLines.error)
        throw new Error(warehouseTransferLines.error.message);

      const locationId = warehouseTransfer.data.toLocationId;

      const items = await many(
        db,
        "item",
        {
          companyId,
          id: warehouseTransferLines.data
            .map((d) => d.itemId)
            .filter(Boolean) as string[]
        },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's receipt is a 404, not a
      // silent create-new.
      if (existingReceiptId && !receipt.data)
        throw new NotFoundError({ message: "Receipt not found" });
      const hasReceipt = !!receipt.data?.id;

      const previouslyReceivedQuantitiesByLine = (
        warehouseTransferLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.receivedQuantity ?? 0;
        return acc;
      }, {});

      const { startAtZero } = await receiptSettings(db, companyId);

      const receiptLineItems = warehouseTransferLines.data.reduce<
        ReceiptLineItem[]
      >((acc, d) => {
        if (!d.itemId || !d.quantity) return acc;

        const serialTracking = serializedItems.has(d.itemId);
        const batchTracking = batchItems.has(d.itemId);
        const quantityToReceive = Math.max(
          0,
          (d.shippedQuantity ?? 0) -
            (previouslyReceivedQuantitiesByLine[d.id] ?? 0)
        );

        if (quantityToReceive === 0) return acc;

        acc.push({
          lineId: d.id,
          itemId: d.itemId,
          locationId: d.toLocationId ?? locationId,
          storageUnitId: d.toStorageUnitId,
          requiresSerialTracking: serialTracking,
          requiresBatchTracking: batchTracking,
          receivedQuantity: startAtZero ? 0 : quantityToReceive,
          outstandingQuantity: quantityToReceive,
          unitPrice: 0, // Transfers don't have a unit price
          conversionFactor: 1,
          unitOfMeasure: d.unitOfMeasureCode ?? "EA",
          companyId,
          createdBy: userId,
          orderQuantity: d.quantity ?? 0
        });

        return acc;
      }, []);

      if (receiptLineItems.length === 0) {
        throw new Error("No lines to receive");
      }

      const result = await db.transaction().execute(async (trx) => {
        const receiptId = await getNextSequence(trx, "receipt", companyId);

        let id: string;
        if (hasReceipt) {
          id = receipt.data!.id;
          await trx
            .updateTable("receipt")
            .set({
              sourceDocument: "Inbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertReceipt = await trx
            .insertInto("receipt")
            .values({
              receiptId,
              sourceDocument: "Inbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertReceipt[0]?.id ?? "";
        }

        await trx
          .insertInto("receiptLine")
          .values(
            receiptLineItems.map((d) => ({
              receiptId: id,
              lineId: d.lineId,
              itemId: d.itemId,
              locationId: d.locationId,
              storageUnitId: d.storageUnitId,
              requiresSerialTracking: d.requiresSerialTracking,
              requiresBatchTracking: d.requiresBatchTracking,
              receivedQuantity: d.receivedQuantity,
              outstandingQuantity: d.outstandingQuantity,
              unitPrice: d.unitPrice,
              conversionFactor: d.conversionFactor,
              unitOfMeasure: d.unitOfMeasure,
              orderQuantity: d.orderQuantity,
              companyId,
              createdBy: userId
            }))
          )
          .execute();

        return { id };
      });

      return result;
    }
    case "receiptLineSplit": {
      const { receiptId, receiptLineId, quantity, locationId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        locationId,
        receiptId,
        receiptLineId,
        quantity,
        userId
      });

      await db.transaction().execute(async (trx) => {
        // The receipt, then the line, as every receipt writer takes them
        // (`holdReceiptLine`): the split reads the line and its units only
        // once no other draft write is in flight and no post has claimed it.
        const receipt = await trx
          .selectFrom("receipt")
          .select("status")
          .where("id", "=", receiptId)
          .where("companyId", "=", companyId)
          .forShare()
          .executeTakeFirst();
        if (!receipt) throw new NotFoundError({ message: "Receipt not found" });
        if (receipt.status !== "Draft") {
          throw new ValidationError({
            message: "A posted receipt can no longer be changed"
          });
        }
        const locked = await trx
          .selectFrom("receiptLine")
          .select("id")
          .where("id", "=", receiptLineId)
          .where("receiptId", "=", receiptId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (!locked)
          throw new NotFoundError({ message: "Receipt line not found" });

        const [receiptLine, trackedEntities] = await inOrder([
          () => single(trx, "receiptLine", { companyId, id: receiptLineId }),
          () =>
            many(trx, "trackedEntity", {
              companyId,
              attributes: contains({ "Receipt Line": receiptLineId })
            })
        ]);

        createDocumentLogger.debug("Loaded the receipt line tracked entities", {
          trackedEntities
        });

        if (!receiptLine.data) {
          throw new NotFoundError({ message: "Receipt line not found" });
        }
        const { id: _id, ...data } = receiptLine.data;

        if (
          receiptLine.data.requiresSerialTracking &&
          trackedEntities.data?.length
        ) {
          // TODO: update the Receipt Line and Index attributes to point to the new line
          await releaseReceiptSerialEntities(
            trx,
            companyId,
            trackedEntities.data.map((d) => d.id)
          );
        }

        const newReceiptLineRows = await trx
          .insertInto("receiptLine")
          .values({
            ...data,
            orderQuantity: quantity,
            outstandingQuantity: quantity,
            receivedQuantity: quantity,
            createdBy: userId
          })
          .returning(["id"])
          .execute();

        const newReceiptLineId = newReceiptLineRows[0]?.id;

        await trx
          .updateTable("receiptLine")
          .set({
            orderQuantity: receiptLine.data.orderQuantity - quantity,
            outstandingQuantity:
              receiptLine.data.outstandingQuantity - quantity,
            receivedQuantity: receiptLine.data.receivedQuantity - quantity,
            updatedBy: userId
          })
          .where("id", "=", receiptLineId)
          .where("companyId", "=", companyId)
          .execute();

        // Carry batch tracking onto the new line: clone each existing
        // trackedEntity (batch number + expirationDate + attributes) and
        // shrink the original entity's quantity by the split amount.
        if (
          !receiptLine.data.requiresSerialTracking &&
          newReceiptLineId &&
          trackedEntities.data?.length
        ) {
          const splitEntities: Database["public"]["Tables"]["trackedEntity"]["Insert"][] =
            [];
          const shrunkEntities: {
            id: string;
            data: Database["public"]["Tables"]["trackedEntity"]["Update"];
          }[] = [];
          for (const entity of trackedEntities.data) {
            const attrs = (entity.attributes ?? {}) as Record<string, unknown>;
            const { "Receipt Line Index": _ignored, ...rest } = attrs;
            const newAttributes = {
              ...rest,
              "Receipt Line": newReceiptLineId
            };

            splitEntities.push({
              id: nanoid(),
              quantity: round(quantity),
              status: entity.status,
              sourceDocument: entity.sourceDocument,
              sourceDocumentId: entity.sourceDocumentId,
              sourceDocumentReadableId: entity.sourceDocumentReadableId,
              readableId: entity.readableId,
              attributes: newAttributes,
              companyId: entity.companyId,
              createdBy: userId,
              itemId: entity.itemId,
              expirationDate: entity.expirationDate
            });

            // A parent drained to zero by the split is Consumed, not a
            // zero-quantity Available husk; a Scrapped parent stays so.
            // The Math.max clamp is kept deliberately: a receipt-line
            // split over the parent's quantity has always clamped here
            // rather than refused, and that is not this change to make.
            const settled = settleQuantity({
              quantity: Math.max(0, (entity.quantity ?? 0) - quantity),
              status: entity.status
            });
            if (!trackedEntityStatus.can(entity.status, settled.status)) {
              throw new ValidationError({
                message: trackedEntityStatus.refusal(
                  entity.status,
                  settled.status
                )
              });
            }
            shrunkEntities.push({ id: entity.id, data: settled });
          }
          for (const rows of chunked(splitEntities)) {
            await trx.insertInto("trackedEntity").values(rows).execute();
          }
          await updateRowsById(
            trx,
            "trackedEntity",
            companyId,
            shrunkEntities,
            trackedEntityStatus
          );
        }
      });

      return { id: receiptLineId };
    }
    case "shipmentDefault": {
      let createdDocumentId;
      const { locationId } = payload;
      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        locationId,
        userId
      });
      const effectiveLocationId =
        locationId ?? (await getFallbackLocationId(db, companyId, userId));

      const id = await db.transaction().execute(async (trx) => {
        createdDocumentId = await getNextSequence(trx, "shipment", companyId);

        const newShipment = await trx
          .insertInto("shipment")
          .values({
            shipmentId: createdDocumentId,
            companyId: companyId,
            locationId: effectiveLocationId,
            createdBy: userId
          })
          .returning(["id", "shipmentId"])
          .execute();

        createdDocumentId = newShipment?.[0]?.id;
        if (!createdDocumentId) throw new Error("Failed to create shipment");
        return createdDocumentId;
      });

      return { id };
    }
    case "shipmentFromWarehouseTransfer": {
      const { warehouseTransferId, shipmentId: existingShipmentId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        warehouseTransferId,
        existingShipmentId,
        userId
      });

      const [warehouseTransfer, warehouseTransferLines, shipment] =
        await inOrder([
          () =>
            single(db, "warehouseTransfer", {
              companyId,
              id: warehouseTransferId
            }),
          () =>
            many(db, "warehouseTransferLine", {
              companyId,
              transferId: warehouseTransferId
            }),
          () =>
            maybeSingle(db, "shipment", {
              companyId,
              id: existingShipmentId!
            })
        ]);

      if (!warehouseTransfer.data)
        throw new NotFoundError({ message: "Warehouse transfer not found" });
      if (warehouseTransferLines.error)
        throw new Error(warehouseTransferLines.error.message);

      const locationId = warehouseTransfer.data.toLocationId;

      const items = await many(
        db,
        "item",
        {
          companyId,
          id: warehouseTransferLines.data
            .map((d) => d.itemId)
            .filter(Boolean) as string[]
        },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;

      const previouslyShippedQuantitiesByLine = (
        warehouseTransferLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.shippedQuantity ?? 0;
        return acc;
      }, {});

      const shipmentLineItems = warehouseTransferLines.data.reduce<
        ShipmentLineItem[]
      >((acc, d) => {
        if (!d.itemId || !d.quantity) return acc;

        const serialTracking = serializedItems.has(d.itemId);
        const batchTracking = batchItems.has(d.itemId);
        // For unshipped lines, we want all lines where shippedQuantity < quantity
        const quantityToShip = Math.max(
          0,
          (d.quantity ?? 0) - (previouslyShippedQuantitiesByLine[d.id] ?? 0)
        );

        if (quantityToShip === 0) return acc;

        acc.push({
          lineId: d.id,
          itemId: d.itemId,
          locationId: d.fromLocationId ?? locationId,
          storageUnitId: d.fromStorageUnitId,
          requiresSerialTracking: serialTracking,
          requiresBatchTracking: batchTracking,
          shippedQuantity: quantityToShip,
          outstandingQuantity: quantityToShip,
          unitPrice: 0, // Transfers don't have a unit price
          unitOfMeasure: d.unitOfMeasureCode ?? "EA",
          companyId,
          createdBy: userId,
          orderQuantity: d.quantity ?? 0
        });

        return acc;
      }, []);

      if (shipmentLineItems.length === 0) {
        throw new Error("No lines to ship");
      }

      const result = await db.transaction().execute(async (trx) => {
        const shipmentId = await getNextSequence(trx, "shipment", companyId);

        let id: string;
        if (hasShipment) {
          id = shipment.data!.id;
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Outbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId,
              sourceDocument: "Outbound Transfer",
              sourceDocumentId: warehouseTransferId,
              sourceDocumentReadableId: warehouseTransfer.data.transferId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertShipment[0]?.id ?? "";
        }

        if (hasShipment) {
          await clearShipmentTags(trx, { companyId, shipmentId: id });
        }
        await trx
          .deleteFrom("shipmentLine")
          .where("shipmentId", "=", id)
          .where("companyId", "=", companyId)
          .execute();

        // A line with no From bin ships from a bin at the From location that
        // holds the stock. A serial or batch line posts from its units' bins.
        const untrackedItemIds = new Set(
          items.data
            ?.filter((d) => d.itemTrackingType === "Inventory")
            .map((d) => d.id)
        );
        const chooseSourceStorageUnit = await shipmentSourceBinChooser(trx, {
          companyId,
          lines: shipmentLineItems
            .filter((line) => untrackedItemIds.has(line.itemId))
            .map((line) => ({
              itemId: line.itemId,
              locationId: line.locationId ?? null
            })),
          inspectionHolds: "all"
        });

        await trx
          .insertInto("shipmentLine")
          .values(
            shipmentLineItems.map((lineItem) => ({
              ...lineItem,
              storageUnitId: untrackedItemIds.has(lineItem.itemId)
                ? chooseSourceStorageUnit({
                    itemId: lineItem.itemId,
                    locationId: lineItem.locationId ?? null,
                    storageUnitId: lineItem.storageUnitId ?? null,
                    quantity: lineItem.shippedQuantity ?? 0
                  })
                : lineItem.storageUnitId,
              shipmentId: id
            }))
          )
          .execute();

        return { id };
      });

      return result;
    }
    case "shipmentFromSalesReturnOrder": {
      // Return-to-customer shipment: ships back RECEIVED quantity on lines
      // dispositioned "Return to Customer", and the serviced unit of a
      // Return for Service / Warranty line whose job is done, minus what
      // earlier posted shipments of this source already sent back.
      const {
        salesReturnOrderId,
        shipmentId: existingShipmentId,
        locationId: userLocationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        salesReturnOrderId,
        existingShipmentId,
        userId
      });

      const [salesReturnOrder, salesReturnOrderLines, shipment] = await inOrder(
        [
          () =>
            single(db, "salesReturnOrder", {
              id: salesReturnOrderId,
              companyId
            }),
          () =>
            many(db, "salesReturnOrderLine", {
              salesReturnOrderId,
              companyId
            }),
          () =>
            maybeSingle(db, "shipment", {
              companyId,
              id: existingShipmentId!
            })
        ]
      );

      if (!salesReturnOrder.data)
        throw new NotFoundError({ message: "Sales return order not found" });
      if (salesReturnOrderLines.error)
        throw new Error(salesReturnOrderLines.error.message);
      // Goods can only go back out once they came in: the return must be
      // confirmed (To Receive, In Progress) or already Completed — never
      // Draft/Cancelled.
      if (
        !["To Receive", "In Progress", "Completed"].includes(
          salesReturnOrder.data.status
        )
      )
        throw new Error(
          `Cannot create a shipment for a ${salesReturnOrder.data.status} return order`
        );

      const locationId =
        userLocationId ?? salesReturnOrder.data.locationId ?? null;
      if (!locationId) throw new Error("The return order has no location");

      // A Service or Warranty line ships its unit back once its job (the
      // live one, else the latest Cancelled one) is Completed, Invoiced or
      // Cancelled, unless the unit is to be scrapped.
      const serviceLines = salesReturnOrderLines.data.filter(
        (d) =>
          (d.returnType === "Return for Service" ||
            d.returnType === "Return for Warranty") &&
          d.disposition !== "Scrap"
      );
      const doneServiceLineIds = new Set<string>();
      if (serviceLines.length > 0) {
        const lineJobs = await loadReturnLineJobs(
          db,
          companyId,
          serviceLines.map((d) => d.id)
        );
        for (const [lineId, job] of lineJobs) {
          if (
            (SHIP_BACK_JOB_STATUSES as readonly string[]).includes(job.status)
          )
            doneServiceLineIds.add(lineId);
        }
      }

      const returnLines = salesReturnOrderLines.data.filter((d) =>
        d.returnType === "Return to Stock"
          ? d.disposition === "Return to Customer"
          : doneServiceLineIds.has(d.id)
      );
      if (returnLines.length === 0)
        throw new Error(
          'No lines are dispositioned "Return to Customer" or have a completed service job'
        );

      // Quantity already shipped back by earlier posted shipments
      const priorShipments = await many(
        db,
        "shipment",
        {
          sourceDocumentId: salesReturnOrderId,
          sourceDocument: "Sales Return Order",
          status: "Posted",
          companyId
        },
        { columns: ["id"] }
      );
      const priorShipmentIds = (priorShipments.data ?? []).map((d) => d.id);
      const shippedBackByLine = new Map<string, number>();
      if (priorShipmentIds.length > 0) {
        const priorLines = await many(
          db,
          "shipmentLine",
          { companyId, shipmentId: priorShipmentIds },
          { columns: ["lineId", "shippedQuantity"] }
        );
        for (const line of priorLines.data ?? []) {
          if (!line.lineId) continue;
          shippedBackByLine.set(
            line.lineId,
            (shippedBackByLine.get(line.lineId) ?? 0) +
              (line.shippedQuantity ?? 0)
          );
        }
      }

      const returnItemIds = returnLines
        .map((d) => d.itemId)
        .filter(Boolean) as string[];
      const items = await many(
        db,
        "item",
        { companyId, id: returnItemIds },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;
      if (hasShipment && shipment.data!.status !== "Draft")
        throw new Error(`Cannot re-source a ${shipment.data!.status} shipment`);

      const shipmentLineItems = returnLines.reduce<ShipmentLineItem[]>(
        (acc, d) => {
          if (!d.itemId) return acc;
          const outstanding = Math.max(
            0,
            (d.quantityReceived ?? 0) - (shippedBackByLine.get(d.id) ?? 0)
          );
          if (outstanding === 0) return acc;

          acc.push({
            lineId: d.id,
            itemId: d.itemId,
            locationId,
            requiresSerialTracking: serializedItems.has(d.itemId),
            requiresBatchTracking: batchItems.has(d.itemId),
            shippedQuantity: outstanding,
            outstandingQuantity: outstanding,
            orderQuantity: d.quantityReceived ?? 0,
            // No revenue on a rejected-claim return
            unitPrice: 0,
            unitOfMeasure: d.unitOfMeasureCode ?? "EA",
            companyId,
            createdBy: userId
          });
          return acc;
        },
        []
      );

      if (shipmentLineItems.length === 0) {
        throw new Error("No quantity remains to ship back");
      }

      const result = await db.transaction().execute(async (trx) => {
        const shipmentId = await getNextSequence(trx, "shipment", companyId);

        let id: string;
        if (hasShipment) {
          id = shipment.data!.id;
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Sales Return Order",
              sourceDocumentId: salesReturnOrderId,
              sourceDocumentReadableId:
                salesReturnOrder.data.salesReturnOrderId,
              customerId: salesReturnOrder.data.customerId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId,
              sourceDocument: "Sales Return Order",
              sourceDocumentId: salesReturnOrderId,
              sourceDocumentReadableId:
                salesReturnOrder.data.salesReturnOrderId,
              customerId: salesReturnOrder.data.customerId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertShipment[0]?.id ?? "";
        }

        if (hasShipment) {
          await clearShipmentTags(trx, { companyId, shipmentId: id });
        }
        await trx
          .deleteFrom("shipmentLine")
          .where("shipmentId", "=", id)
          .where("companyId", "=", companyId)
          .execute();

        // An untracked Return to Stock line ships from the bin that holds
        // the returned stock, held units first, from common stock (the
        // returned stock came in as common stock). A serviced unit ships at
        // no value and moves no stock, so its line names no bin.
        const binLineIds = new Set(
          returnLines
            .filter(
              (d) =>
                d.returnType === "Return to Stock" &&
                !!d.itemId &&
                items.data?.some(
                  (item) =>
                    item.id === d.itemId &&
                    item.itemTrackingType === "Inventory"
                )
            )
            .map((d) => d.id)
        );
        const chooseSourceStorageUnit = await returnShipmentSourceBinChooser(
          trx,
          {
            companyId,
            lines: shipmentLineItems
              .filter((line) => binLineIds.has(line.lineId ?? ""))
              .map((line) => ({
                itemId: line.itemId,
                locationId: line.locationId ?? null,
                stripe: null
              })),
            inspectionHolds: "all"
          }
        );

        await trx
          .insertInto("shipmentLine")
          .values(
            shipmentLineItems.map((lineItem) => ({
              ...lineItem,
              storageUnitId: binLineIds.has(lineItem.lineId ?? "")
                ? chooseSourceStorageUnit({
                    itemId: lineItem.itemId,
                    locationId: lineItem.locationId ?? null,
                    stripe: null,
                    storageUnitId: lineItem.storageUnitId ?? null,
                    quantity: lineItem.shippedQuantity ?? 0
                  })
                : lineItem.storageUnitId,
              shipmentId: id
            }))
          )
          .execute();

        return { id };
      });

      return result;
    }
    case "shipmentFromPurchaseReturnOrder": {
      // Supplier return shipment: open (not short-closed) return lines,
      // quantity minus already shipped. Quantities are inventory units.
      const {
        purchaseReturnOrderId,
        shipmentId: existingShipmentId,
        locationId: userLocationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        purchaseReturnOrderId,
        existingShipmentId,
        userId
      });

      const [purchaseReturnOrder, purchaseReturnOrderLines, shipment] =
        await inOrder([
          () =>
            single(db, "purchaseReturnOrder", {
              id: purchaseReturnOrderId,
              companyId
            }),
          () =>
            many(db, "purchaseReturnOrderLine", {
              purchaseReturnOrderId,
              companyId
            }),
          () =>
            maybeSingle(db, "shipment", {
              companyId,
              id: existingShipmentId!
            })
        ]);

      if (!purchaseReturnOrder.data)
        throw new NotFoundError({
          message: "Purchase return order not found"
        });
      if (purchaseReturnOrder.data.status !== "To Ship")
        throw new Error(
          `Cannot ship against a return order in ${purchaseReturnOrder.data.status} status`
        );
      if (purchaseReturnOrderLines.error)
        throw new Error(purchaseReturnOrderLines.error.message);

      const locationId =
        userLocationId ?? purchaseReturnOrder.data.locationId ?? null;
      if (!locationId) throw new Error("The return order has no location");

      const returnItemIds = purchaseReturnOrderLines.data
        .map((d) => d.itemId)
        .filter(Boolean) as string[];
      const items = await many(
        db,
        "item",
        { companyId, id: returnItemIds },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;
      if (hasShipment && shipment.data!.status !== "Draft")
        throw new Error(`Cannot re-source a ${shipment.data!.status} shipment`);

      const shipmentLineItems = purchaseReturnOrderLines.data.reduce<
        ShipmentLineItem[]
      >((acc, d) => {
        if (!d.itemId || d.closedComplete) return acc;
        const outstanding = Math.max(
          0,
          (d.quantity ?? 0) - (d.quantityShipped ?? 0)
        );
        if (outstanding === 0) return acc;

        acc.push({
          lineId: d.id,
          itemId: d.itemId,
          locationId,
          requiresSerialTracking: serializedItems.has(d.itemId),
          requiresBatchTracking: batchItems.has(d.itemId),
          shippedQuantity: outstanding,
          outstandingQuantity: outstanding,
          orderQuantity: d.quantity ?? 0,
          unitPrice: d.unitPrice ?? 0,
          unitOfMeasure: d.unitOfMeasureCode ?? "EA",
          companyId,
          createdBy: userId
        });
        return acc;
      }, []);

      if (shipmentLineItems.length === 0) {
        throw new Error("No lines to ship");
      }

      // Carry the batches/serials picked on each return line onto the
      // shipment's tracked entities, so the shipment already knows what to
      // send back (post-shipment reads entities via attributes ->> Shipment).
      const returnLineIds = purchaseReturnOrderLines.data.map((l) => l.id);
      const lineTrackedEntities = await many<
        "purchaseReturnOrderLineTrackedEntity",
        Pick<
          rowsModule.Tables["purchaseReturnOrderLineTrackedEntity"]["Row"],
          "purchaseReturnOrderLineId"
        > & {
          trackedEntity: Pick<
            rowsModule.Tables["trackedEntity"]["Row"],
            "id" | "attributes"
          > | null;
        }
      >(
        db,
        "purchaseReturnOrderLineTrackedEntity",
        { purchaseReturnOrderLineId: returnLineIds, companyId },
        {
          columns: ["purchaseReturnOrderLineId"],
          embed: {
            trackedEntity: {
              table: "trackedEntity",
              via: "trackedEntityId",
              columns: ["id", "attributes"]
            }
          }
        }
      );
      if (lineTrackedEntities.error)
        throw new Error(lineTrackedEntities.error.message);

      const entitiesByReturnLine = new Map<
        string,
        { id: string; attributes: Record<string, unknown> | null }[]
      >();
      for (const row of lineTrackedEntities.data ?? []) {
        const entity = row.trackedEntity;
        if (!entity) continue;
        const list =
          entitiesByReturnLine.get(row.purchaseReturnOrderLineId) ?? [];
        list.push({
          id: entity.id,
          attributes: entity.attributes as Record<string, unknown> | null
        });
        entitiesByReturnLine.set(row.purchaseReturnOrderLineId, list);
      }

      // An untracked line ships from the bin that holds the returned stock,
      // held units first, on the stripe its posting draws: the stripe its
      // purchase order line received into (its project's stock when the
      // project has project stock), else common stock.
      const untrackedItemIds = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Inventory")
          .map((d) => d.id)
      );
      const untrackedReturnLines = purchaseReturnOrderLines.data.filter((d) =>
        untrackedItemIds.has(d.itemId)
      );
      const returnPoLineIds = [
        ...new Set(
          untrackedReturnLines
            .map((d) => d.purchaseOrderLineId)
            .filter((lineId): lineId is string => !!lineId)
        )
      ];
      const returnPoLines =
        returnPoLineIds.length > 0
          ? await db
              .selectFrom("purchaseOrderLine")
              .select(["id", "projectId"])
              .where("id", "in", returnPoLineIds)
              .where("companyId", "=", companyId)
              .execute()
          : [];
      const returnProjectStock = await loadProjectStock(
        db,
        companyId,
        returnPoLines.map((line) => line.projectId)
      );
      const projectByPoLine = new Map(
        returnPoLines.map((line) => [line.id, line.projectId])
      );
      const poLineByReturnLine = new Map(
        untrackedReturnLines.map((d) => [d.id, d.purchaseOrderLineId])
      );
      const returnLineStripe = (
        lineId: string | null | undefined
      ): StockStripe => {
        const poLineId = lineId ? poLineByReturnLine.get(lineId) : null;
        const projectId = poLineId
          ? (projectByPoLine.get(poLineId) ?? null)
          : null;
        return projectId && returnProjectStock.has(projectId)
          ? projectId
          : null;
      };
      // Every untracked line takes a bin, a line an inspection reject wrote
      // off included: the posting puts the write-off back in the line's bin
      // before it ships from it.
      const binLineIds = new Set(untrackedReturnLines.map((d) => d.id));

      const result = await db.transaction().execute(async (trx) => {
        const shipmentId = await getNextSequence(trx, "shipment", companyId);

        let id: string;
        if (hasShipment) {
          id = shipment.data!.id;
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Purchase Return Order",
              sourceDocumentId: purchaseReturnOrderId,
              sourceDocumentReadableId:
                purchaseReturnOrder.data.purchaseReturnOrderId,
              supplierId: purchaseReturnOrder.data.supplierId,
              locationId,
              updatedBy: userId
            })
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          const insertShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId,
              sourceDocument: "Purchase Return Order",
              sourceDocumentId: purchaseReturnOrderId,
              sourceDocumentReadableId:
                purchaseReturnOrder.data.purchaseReturnOrderId,
              supplierId: purchaseReturnOrder.data.supplierId,
              locationId,
              status: "Draft",
              companyId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          id = insertShipment[0]?.id ?? "";
        }

        if (hasShipment) {
          await clearShipmentTags(trx, { companyId, shipmentId: id });
        }
        await trx
          .deleteFrom("shipmentLine")
          .where("shipmentId", "=", id)
          .where("companyId", "=", companyId)
          .execute();

        const chooseSourceStorageUnit = await returnShipmentSourceBinChooser(
          trx,
          {
            companyId,
            lines: shipmentLineItems
              .filter((line) => binLineIds.has(line.lineId ?? ""))
              .map((line) => ({
                itemId: line.itemId,
                locationId: line.locationId ?? null,
                stripe: returnLineStripe(line.lineId)
              })),
            inspectionHolds: "openLots"
          }
        );

        const insertedLines = await trx
          .insertInto("shipmentLine")
          .values(
            shipmentLineItems.map((lineItem) => ({
              ...lineItem,
              storageUnitId: binLineIds.has(lineItem.lineId ?? "")
                ? chooseSourceStorageUnit({
                    itemId: lineItem.itemId,
                    locationId: lineItem.locationId ?? null,
                    stripe: returnLineStripe(lineItem.lineId),
                    storageUnitId: lineItem.storageUnitId ?? null,
                    quantity: lineItem.shippedQuantity ?? 0
                  })
                : lineItem.storageUnitId,
              shipmentId: id
            }))
          )
          .returning(["id", "lineId"])
          .execute();

        // Stamp each return line's picked entities onto its shipment line, so
        // the batch/serial flows through to posting. post-shipment splits a
        // batch when the shipped quantity is less than the entity's quantity.
        // The index puts each serial in its own box on the shipment page,
        // which shows a serial only at the index it was assigned to.
        const shipmentEntityUpdates: {
          id: string;
          data: Database["public"]["Tables"]["trackedEntity"]["Update"];
        }[] = [];
        for (const shipmentLine of insertedLines) {
          const entities = shipmentLine.lineId
            ? entitiesByReturnLine.get(shipmentLine.lineId)
            : undefined;
          for (const [index, entity] of (entities ?? []).entries()) {
            const attrs = {
              ...(entity.attributes ?? {}),
              Shipment: id,
              "Shipment Line": shipmentLine.id,
              "Shipment Line Index": index
            };
            shipmentEntityUpdates.push({
              id: entity.id,
              data: { attributes: attrs as NonNullable<Json> }
            });
          }
        }
        await updateRowsById(
          trx,
          "trackedEntity",
          companyId,
          shipmentEntityUpdates
        );

        return { id };
      });

      return result;
    }
    case "shipmentFromPurchaseOrder": {
      const {
        purchaseOrderId,
        shipmentId: existingShipmentId,
        locationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        locationId,
        purchaseOrderId,
        existingShipmentId,
        userId
      });

      const [
        purchaseOrder,
        purchaseOrderLines,
        purchaseOrderDelivery,
        shipment
      ] = await inOrder([
        () => single(db, "purchaseOrder", { companyId, id: purchaseOrderId }),
        () =>
          many(db, "purchaseOrderLine", {
            companyId,
            purchaseOrderId,
            purchaseOrderLineType: [
              "Part",
              "Material",
              "Tool",
              "Fixture",
              "Consumable"
            ],
            locationId
          }),
        () =>
          maybeSingle(db, "purchaseOrderDelivery", {
            companyId,
            id: purchaseOrderId
          }),
        () =>
          maybeSingle(db, "shipment", { companyId, id: existingShipmentId! })
      ]);

      if (!purchaseOrder.data)
        throw new NotFoundError({ message: "Purchase order not found" });
      if (purchaseOrderLines.error)
        throw new Error(purchaseOrderLines.error.message);

      const items = await many(
        db,
        "item",
        {
          companyId,
          id: purchaseOrderLines.data.map((d) => d.itemId) as string[]
        },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;
      const isOutsideOperation =
        purchaseOrder.data.purchaseOrderType === "Outside Processing";

      const previouslyShippedQuantitiesByLine = (
        purchaseOrderLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.quantityShipped ?? 0;
        return acc;
      }, {});

      let shipmentId = hasShipment ? shipment.data?.id! : "";
      let shipmentIdReadable = hasShipment ? shipment.data?.shipmentId! : "";

      await db.transaction().execute(async (trx) => {
        if (hasShipment) {
          // update existing shipment
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Purchase Order",
              sourceDocumentId: purchaseOrder.data.id,
              sourceDocumentReadableId: purchaseOrder.data.purchaseOrderId,
              supplierId: purchaseOrder.data.supplierId,
              supplierInteractionId: purchaseOrder.data.supplierInteractionId,
              shippingMethodId: purchaseOrderDelivery.data?.shippingMethodId,
              locationId: locationId,
              updatedBy: userId
            })
            .where("id", "=", shipmentId)
            .returning(["id", "shipmentId"])
            .where("companyId", "=", companyId)
            .execute();
          // delete existing shipment lines, and the tags units hold for them
          await clearShipmentTags(trx, { companyId, shipmentId });
          await trx
            .deleteFrom("shipmentLine")
            .where("shipmentId", "=", shipmentId)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          shipmentIdReadable = await getNextSequence(
            trx,
            "shipment",
            companyId
          );

          const newShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId: shipmentIdReadable,
              sourceDocument: "Purchase Order",
              sourceDocumentId: purchaseOrder.data.id,
              sourceDocumentReadableId: purchaseOrder.data.purchaseOrderId,
              externalDocumentId: purchaseOrder.data.supplierReference,
              supplierId: purchaseOrder.data.supplierId,
              supplierInteractionId: purchaseOrder.data.supplierInteractionId,
              shippingMethodId: purchaseOrderDelivery.data?.shippingMethodId,
              companyId: companyId,
              locationId: locationId,
              createdBy: userId
            })
            .returning(["id", "shipmentId"])
            .execute();

          shipmentId = newShipment?.[0]?.id!;
          shipmentIdReadable = newShipment?.[0]?.shipmentId!;
        }

        // Process each sales order line
        const shipmentLineInserts: Database["public"]["Tables"]["shipmentLine"]["Insert"][] =
          [];
        for await (const purchaseOrderLine of purchaseOrderLines.data) {
          if (
            !purchaseOrderLine.itemId ||
            !purchaseOrderLine.purchaseQuantity ||
            purchaseOrderLine.purchaseOrderLineType === "Service" ||
            purchaseOrderLine.purchaseOrderLineType === "G/L Account"
          ) {
            continue;
          }

          const isSerial = serializedItems.has(purchaseOrderLine.itemId);
          const isBatch = batchItems.has(purchaseOrderLine.itemId);

          const outstandingQuantity =
            (purchaseOrderLine.purchaseQuantity ?? 0) -
            (previouslyShippedQuantitiesByLine[purchaseOrderLine.id] ?? 0);

          const shippingAndTaxUnitCost =
            ((purchaseOrderLine.shippingCost ?? 0) /
              (purchaseOrderLine.purchaseQuantity ?? 0) +
              (purchaseOrderLine.unitPrice ?? 0)) *
            (1 + (purchaseOrderLine.taxPercent ?? 0));

          shipmentLineInserts.push({
            shipmentId: shipmentId,
            lineId: purchaseOrderLine.id,
            companyId: companyId,
            itemId: purchaseOrderLine.itemId,
            orderQuantity: purchaseOrderLine.purchaseQuantity,
            outstandingQuantity: outstandingQuantity,
            shippedQuantity: outstandingQuantity ?? 0,
            requiresSerialTracking: isSerial && !isOutsideOperation,
            requiresBatchTracking: isBatch && !isOutsideOperation,
            unitPrice: shippingAndTaxUnitCost,
            unitOfMeasure: purchaseOrderLine.purchaseUnitOfMeasureCode ?? "EA",
            locationId: purchaseOrderLine.locationId,
            storageUnitId: purchaseOrderLine.storageUnitId,
            createdBy: userId ?? ""
          });
        }
        for (const rows of chunked(shipmentLineInserts)) {
          await trx.insertInto("shipmentLine").values(rows).execute();
        }
      });

      return { id: shipmentId };
    }
    case "shipmentFromSalesOrder": {
      const {
        salesOrderId,
        shipmentId: existingShipmentId,
        locationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        locationId,
        salesOrderId,
        existingShipmentId,
        userId
      });

      const [
        salesOrder,
        salesOrderLines,
        fixedAssetSoLines,
        salesOrderShipment,
        shipment,
        jobs
      ] = await inOrder([
        () => single(db, "salesOrder", { id: salesOrderId, companyId }),
        () =>
          many(db, "salesOrderLine", {
            companyId,
            salesOrderId,
            salesOrderLineType: [
              "Part",
              "Material",
              "Tool",
              "Fixture",
              "Consumable"
            ],
            locationId
          }),
        () =>
          many(
            db,
            "salesOrderLine",
            { companyId, salesOrderId, salesOrderLineType: "Fixed Asset" },
            {
              columns: [
                "id",
                "salesOrderLineType",
                "assetId",
                "saleQuantity",
                "quantitySent",
                "sentComplete"
              ]
            }
          ),
        () =>
          maybeSingle(db, "salesOrderShipment", {
            companyId,
            id: salesOrderId
          }),
        () =>
          maybeSingle(db, "shipment", { companyId, id: existingShipmentId! }),
        () =>
          many(db, "job", {
            companyId,
            salesOrderId,
            status: neq("Cancelled")
          })
      ]);

      if (!salesOrder.data)
        throw new NotFoundError({ message: "Sales order not found" });
      if (salesOrderLines.error) throw new Error(salesOrderLines.error.message);

      const items = await many(
        db,
        "item",
        {
          companyId,
          id: salesOrderLines.data.map((d) => d.itemId) as string[]
        },
        { columns: ["id", "itemTrackingType"] }
      );
      const serializedItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Serial")
          .map((d) => d.id)
      );
      const batchItems = new Set(
        items.data
          ?.filter((d) => d.itemTrackingType === "Batch")
          .map((d) => d.id)
      );

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;
      if (hasShipment && shipment.data!.status !== "Draft")
        throw new Error(`Cannot re-source a ${shipment.data!.status} shipment`);

      // Group jobs by sales order line ID
      const jobsBySalesOrderLine = (jobs.data || []).reduce<
        Record<string, Database["public"]["Tables"]["job"]["Row"][]>
      >((acc, job) => {
        if (job.salesOrderLineId) {
          if (!acc[job.salesOrderLineId]) {
            acc[job.salesOrderLineId] = [];
          }
          acc[job.salesOrderLineId]!.push(job);
        }
        return acc;
      }, {});

      const previouslyShippedQuantitiesByLine = (
        salesOrderLines.data ?? []
      ).reduce<Record<string, number>>((acc, d) => {
        if (d.id) acc[d.id] = d.quantitySent ?? 0;
        return acc;
      }, {});

      let shipmentId = hasShipment ? shipment.data?.id! : "";
      let shipmentIdReadable = hasShipment ? shipment.data?.shipmentId! : "";
      let warnings: string[] = [];

      await db.transaction().execute(async (trx) => {
        if (hasShipment) {
          // update existing shipment
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Sales Order",
              sourceDocumentId: salesOrder.data.id,
              sourceDocumentReadableId: salesOrder.data.salesOrderId,
              customerId: salesOrder.data.customerId,
              shippingMethodId: salesOrderShipment.data?.shippingMethodId,
              opportunityId: salesOrder.data.opportunityId,
              locationId: locationId,
              updatedBy: userId
            })
            .where("id", "=", shipmentId)
            .returning(["id", "shipmentId"])
            .where("companyId", "=", companyId)
            .execute();
          // delete existing shipment lines, and the tags units hold for them
          await clearShipmentTags(trx, { companyId, shipmentId });
          await trx
            .deleteFrom("shipmentLine")
            .where("shipmentId", "=", shipmentId)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          shipmentIdReadable = await getNextSequence(
            trx,
            "shipment",
            companyId
          );

          const newShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId: shipmentIdReadable,
              sourceDocument: "Sales Order",
              sourceDocumentId: salesOrder.data.id,
              sourceDocumentReadableId: salesOrder.data.salesOrderId,
              externalDocumentId: salesOrder.data.customerReference,
              shippingMethodId: salesOrderShipment.data?.shippingMethodId,
              customerId: salesOrder.data.customerId,
              opportunityId: salesOrder.data.opportunityId,
              companyId: companyId,
              locationId: locationId,
              createdBy: userId
            })
            .returning(["id", "shipmentId"])
            .execute();

          shipmentId = newShipment?.[0]?.id!;
          shipmentIdReadable = newShipment?.[0]?.shipmentId!;
        }

        const shipmentLineItems: ShipmentLineItem[] = [];

        const untrackedItemIds = new Set(
          items.data
            ?.filter((d) => d.itemTrackingType === "Inventory")
            .map((d) => d.id)
        );
        const chooseSourceStorageUnit = await shipmentSourceBinChooser(trx, {
          companyId,
          lines: salesOrderLines.data
            .filter(
              (line) =>
                !!line.itemId &&
                untrackedItemIds.has(line.itemId) &&
                line.methodType !== "Make to Order"
            )
            .map((line) => ({
              itemId: line.itemId!,
              locationId: line.locationId
            }))
        });

        const skippedJobItemIds = new Set<string>();
        // Process each sales order line
        for await (const salesOrderLine of salesOrderLines.data) {
          if (
            !salesOrderLine.itemId ||
            !salesOrderLine.saleQuantity ||
            salesOrderLine.salesOrderLineType === "Service"
          ) {
            continue;
          }

          const isSerial = serializedItems.has(salesOrderLine.itemId);
          const isBatch = batchItems.has(salesOrderLine.itemId);

          if (salesOrderLine.methodType === "Make to Order") {
            for await (const job of jobsBySalesOrderLine[salesOrderLine.id] ??
              []) {
              const skipped = await addJobShipmentLine(trx, {
                companyId,
                userId,
                locationId,
                shipmentId,
                job,
                tracking: isSerial ? "Serial" : isBatch ? "Batch" : null,
                salesOrderLine: {
                  id: salesOrderLine.id,
                  itemId: salesOrderLine.itemId,
                  shippingCost: salesOrderLine.shippingCost,
                  unitPrice: salesOrderLine.unitPrice,
                  taxPercent: salesOrderLine.taxPercent,
                  unitOfMeasureCode: salesOrderLine.unitOfMeasureCode,
                  partNumberDisplay: salesOrderLine.partNumberDisplay
                },
                orderQuantity: salesOrderLine.saleQuantity,
                outstandingQuantity:
                  salesOrderLine.quantityToSend ?? salesOrderLine.saleQuantity
              });
              if (skipped) skippedJobItemIds.add(salesOrderLine.itemId);
            }
          } else {
            const outstandingQuantity =
              (salesOrderLine.saleQuantity ?? 0) -
              (previouslyShippedQuantitiesByLine[salesOrderLine.id] ?? 0);

            const shippingAndTaxUnitCost =
              (salesOrderLine.shippingCost /
                (salesOrderLine.saleQuantity ?? 0) +
                (salesOrderLine.unitPrice ?? 0)) *
              (1 + salesOrderLine.taxPercent);

            await trx
              .insertInto("shipmentLine")
              .values({
                shipmentId: shipmentId,
                lineId: salesOrderLine.id,
                partNumberDisplay: salesOrderLine.partNumberDisplay,
                companyId: companyId,
                itemId: salesOrderLine.itemId,
                orderQuantity: salesOrderLine.saleQuantity,
                outstandingQuantity: outstandingQuantity,
                shippedQuantity: outstandingQuantity ?? 0,
                requiresSerialTracking: isSerial,
                requiresBatchTracking: isBatch,
                unitPrice: shippingAndTaxUnitCost,
                unitOfMeasure: salesOrderLine.unitOfMeasureCode ?? "EA",
                locationId: salesOrderLine.locationId,
                storageUnitId: untrackedItemIds.has(salesOrderLine.itemId)
                  ? chooseSourceStorageUnit({
                      itemId: salesOrderLine.itemId,
                      locationId: salesOrderLine.locationId,
                      storageUnitId: salesOrderLine.storageUnitId,
                      quantity: outstandingQuantity ?? 0
                    })
                  : salesOrderLine.storageUnitId,
                createdBy: userId ?? ""
              })
              .execute();
          }
        }

        if (shipmentLineItems.length > 0) {
          // Insert all shipment lines
          await trx
            .insertInto("shipmentLine")
            .values(
              shipmentLineItems.map((line) => ({
                ...line,
                shipmentId: shipmentId,
                locationId
              }))
            )
            .execute();
        }

        const unshippedFaLines = (fixedAssetSoLines.data ?? []).filter(
          (d) => d.assetId && d.saleQuantity && !d.sentComplete
        );
        if (unshippedFaLines.length > 0) {
          await trx
            .deleteFrom("shipmentFixedAssetLine")
            .where("shipmentId", "=", shipmentId)
            .where("companyId", "=", companyId)
            .execute();
          await trx
            .insertInto("shipmentFixedAssetLine")
            .values(
              unshippedFaLines.map((line) => ({
                shipmentId: shipmentId,
                salesOrderLineId: line.id,
                shipped: true,
                companyId,
                createdBy: userId
              }))
            )
            .execute();
        }

        warnings = await skippedJobLineMessages(trx, {
          companyId,
          shipmentId,
          locationId,
          itemIds: skippedJobItemIds
        });
      });

      return { id: shipmentId, warnings };
    }
    case "shipmentFromSalesOrderLine": {
      const {
        salesOrderLineId,
        shipmentId: existingShipmentId,
        locationId
      } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        locationId,
        salesOrderLineId,
        existingShipmentId,
        userId
      });

      const salesOrderLine = await single(db, "salesOrderLine", {
        companyId,
        id: salesOrderLineId,
        locationId
      });

      if (!salesOrderLine.data || !salesOrderLine.data.itemId)
        throw new NotFoundError({ message: "Sales order line not found" });
      // Services are never shipped
      if (salesOrderLine.data.salesOrderLineType === "Service")
        throw new Error("Service lines cannot be shipped");
      const salesOrderId = salesOrderLine.data.salesOrderId;

      const [salesOrder, salesOrderShipment, shipment, jobs] = await inOrder([
        () => single(db, "salesOrder", { companyId, id: salesOrderId }),
        () =>
          maybeSingle(db, "salesOrderShipment", {
            companyId,
            id: salesOrderId
          }),
        () =>
          maybeSingle(db, "shipment", { companyId, id: existingShipmentId! }),
        () =>
          many(db, "job", {
            companyId,
            salesOrderLineId,
            status: neq("Cancelled")
          })
      ]);

      if (!salesOrder.data)
        throw new NotFoundError({ message: "Sales order not found" });

      const item = await single(
        db,
        "item",
        { companyId, id: salesOrderLine.data.itemId },
        { columns: ["id", "itemTrackingType"] }
      );

      if (!item.data) throw new NotFoundError({ message: "Item not found" });

      const isSerial = item.data.itemTrackingType === "Serial";
      const isBatch = item.data.itemTrackingType === "Batch";

      // A supplied id that is not this company's shipment is a 404, not a
      // silent create-new.
      if (existingShipmentId && !shipment.data)
        throw new NotFoundError({ message: "Shipment not found" });
      const hasShipment = !!shipment.data?.id;
      if (hasShipment && shipment.data!.status !== "Draft")
        throw new Error(`Cannot re-source a ${shipment.data!.status} shipment`);
      const previouslyShippedQuantity = salesOrderLine.data.quantitySent ?? 0;

      let shipmentId = hasShipment ? shipment.data?.id! : "";
      let shipmentIdReadable = hasShipment ? shipment.data?.shipmentId! : "";
      let warnings: string[] = [];

      await db.transaction().execute(async (trx) => {
        if (hasShipment) {
          // update existing shipment
          await trx
            .updateTable("shipment")
            .set({
              sourceDocument: "Sales Order",
              sourceDocumentId: salesOrder.data.id,
              sourceDocumentReadableId: salesOrder.data.salesOrderId,
              locationId: locationId,
              updatedBy: userId
            })
            .where("id", "=", shipmentId)
            .returning(["id", "shipmentId"])
            .where("companyId", "=", companyId)
            .execute();
          // delete existing shipment lines, and the tags units hold for them
          await clearShipmentTags(trx, { companyId, shipmentId });
          await trx
            .deleteFrom("shipmentLine")
            .where("shipmentId", "=", shipmentId)
            .where("companyId", "=", companyId)
            .execute();
        } else {
          shipmentIdReadable = await getNextSequence(
            trx,
            "shipment",
            companyId
          );

          const newShipment = await trx
            .insertInto("shipment")
            .values({
              shipmentId: shipmentIdReadable,
              sourceDocument: "Sales Order",
              sourceDocumentId: salesOrder.data.id,
              sourceDocumentReadableId: salesOrder.data.salesOrderId,
              externalDocumentId: salesOrder.data.customerReference,
              shippingMethodId: salesOrderShipment.data?.shippingMethodId,
              customerId: salesOrder.data.customerId,
              opportunityId: salesOrder.data.opportunityId,
              companyId: companyId,
              locationId: locationId,
              createdBy: userId
            })
            .returning(["id", "shipmentId"])
            .execute();

          shipmentId = newShipment?.[0]?.id!;
          shipmentIdReadable = newShipment?.[0]?.shipmentId!;
        }

        if (salesOrderLine.data.methodType === "Make to Order") {
          const itemId = salesOrderLine.data.itemId;
          const skippedJobItemIds = new Set<string>();
          if (itemId) {
            for await (const job of jobs.data ?? []) {
              const skipped = await addJobShipmentLine(trx, {
                companyId,
                userId,
                locationId,
                shipmentId,
                job,
                tracking: isSerial ? "Serial" : isBatch ? "Batch" : null,
                salesOrderLine: {
                  id: salesOrderLineId,
                  itemId,
                  shippingCost: salesOrderLine.data.shippingCost,
                  unitPrice: salesOrderLine.data.unitPrice,
                  taxPercent: salesOrderLine.data.taxPercent,
                  unitOfMeasureCode: salesOrderLine.data.unitOfMeasureCode,
                  partNumberDisplay: salesOrderLine.data.partNumberDisplay
                },
                orderQuantity: job.productionQuantity ?? 0,
                outstandingQuantity: Math.max(0, job.productionQuantity ?? 0)
              });
              if (skipped) skippedJobItemIds.add(itemId);
            }
          }
          warnings = await skippedJobLineMessages(trx, {
            companyId,
            shipmentId,
            locationId,
            itemIds: skippedJobItemIds
          });
        } else {
          const outstandingQuantity = Math.max(
            0,
            (salesOrderLine.data.saleQuantity ?? 0) - previouslyShippedQuantity
          );

          const shippingAndTaxUnitCost =
            (salesOrderLine.data.shippingCost /
              (salesOrderLine.data.saleQuantity ?? 0) +
              (salesOrderLine.data.unitPrice ?? 0)) *
            (1 + salesOrderLine.data.taxPercent);

          const storageUnitId =
            item.data.itemTrackingType === "Inventory"
              ? (
                  await shipmentSourceBinChooser(trx, {
                    companyId,
                    lines: [
                      {
                        itemId: salesOrderLine.data.itemId!,
                        locationId: salesOrderLine.data.locationId
                      }
                    ]
                  })
                )({
                  itemId: salesOrderLine.data.itemId!,
                  locationId: salesOrderLine.data.locationId,
                  storageUnitId: salesOrderLine.data.storageUnitId,
                  quantity: outstandingQuantity
                })
              : salesOrderLine.data.storageUnitId;

          await trx
            .insertInto("shipmentLine")
            .values({
              shipmentId: shipmentId,
              lineId: salesOrderLineId,
              partNumberDisplay: salesOrderLine.data.partNumberDisplay,
              companyId: companyId,
              itemId: salesOrderLine.data.itemId!,
              orderQuantity: salesOrderLine.data.saleQuantity ?? 0,
              outstandingQuantity: outstandingQuantity,
              shippedQuantity: outstandingQuantity,
              requiresSerialTracking: isSerial,
              requiresBatchTracking: isBatch,
              unitPrice: shippingAndTaxUnitCost,
              unitOfMeasure: salesOrderLine.data.unitOfMeasureCode ?? "EA",
              locationId: salesOrderLine.data.locationId!,
              storageUnitId,
              createdBy: userId ?? ""
            })
            .execute();
        }
      });

      return { id: shipmentId, warnings };
    }
    case "shipmentLineSplit": {
      const { shipmentId, shipmentLineId, quantity, locationId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        locationId,
        shipmentId,
        shipmentLineId,
        quantity,
        userId
      });

      const [shipmentLine] = await inOrder([
        () => single(db, "shipmentLine", { companyId, id: shipmentLineId })
      ]);

      if (!shipmentLine.data)
        throw new NotFoundError({ message: "Shipment line not found" });

      await db.transaction().execute(async (trx) => {
        const { id: _id, ...data } = shipmentLine.data;

        await trx
          .insertInto("shipmentLine")
          .values({
            ...data,
            orderQuantity: quantity,
            outstandingQuantity: quantity,
            shippedQuantity: quantity,
            createdBy: userId
          })
          .execute();

        await trx
          .updateTable("shipmentLine")
          .set({
            orderQuantity: shipmentLine.data.orderQuantity - quantity,
            outstandingQuantity:
              shipmentLine.data.outstandingQuantity - quantity,
            shippedQuantity: shipmentLine.data.shippedQuantity - quantity,
            updatedBy: userId
          })
          .where("id", "=", shipmentLineId)
          .where("companyId", "=", companyId)
          .execute();
      });

      return { id: shipmentLineId };
    }
    case "shipmentFromRentalAgreement": {
      // A rental delivery: one Draft shipment per agreement holds the
      // Pending units. A per-unit shortcut adds (or ticks) its unit on it.
      const { rentalAgreementId, rentalAgreementLineId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        rentalAgreementId,
        rentalAgreementLineId,
        userId
      });

      return db.transaction().execute(async (trx) => {
        const agreement = await trx
          .selectFrom("rentalAgreement")
          .select([
            "id",
            "rentalAgreementId",
            "status",
            "customerId",
            "locationId"
          ])
          .where("id", "=", rentalAgreementId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (!agreement)
          throw new NotFoundError({ message: "Rental agreement not found" });
        if (agreement.status !== "Active") {
          throw new ValidationError({
            message: `Rental agreement ${agreement.rentalAgreementId} is ${agreement.status}; units are delivered from an Active agreement`
          });
        }

        const draft = await trx
          .selectFrom("shipment")
          .select("id")
          .where("sourceDocument", "=", "Rental Agreement")
          .where("sourceDocumentId", "=", agreement.id)
          .where("status", "=", "Draft")
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();

        const onOpenShipments = await trx
          .selectFrom("shipmentFixedAssetLine as sfl")
          .innerJoin("shipment as s", (join) =>
            join
              .onRef("s.id", "=", "sfl.shipmentId")
              .onRef("s.companyId", "=", "sfl.companyId")
          )
          .select([
            "sfl.id",
            "sfl.shipmentId",
            "sfl.rentalAgreementLineId",
            "sfl.shipped"
          ])
          .where("s.sourceDocument", "=", "Rental Agreement")
          .where("s.sourceDocumentId", "=", agreement.id)
          .where("s.status", "in", ["Draft", "Pending"])
          .where("sfl.companyId", "=", companyId)
          .execute();

        let candidatesQuery = trx
          .selectFrom("rentalAgreementLine")
          .select(["id", "status"])
          .where("rentalAgreementId", "=", agreement.id)
          .where("companyId", "=", companyId)
          .where("status", "=", "Pending");
        if (rentalAgreementLineId) {
          candidatesQuery = candidatesQuery.where(
            "id",
            "=",
            rentalAgreementLineId
          );
        }
        const candidates = await candidatesQuery.orderBy("id").execute();
        if (rentalAgreementLineId && candidates.length === 0) {
          throw new ValidationError({
            message: "Only a Pending unit can be delivered"
          });
        }

        if (draft) {
          if (!rentalAgreementLineId) return { id: draft.id };
          const onDocument = onOpenShipments.find(
            (row) => row.rentalAgreementLineId === rentalAgreementLineId
          );
          if (onDocument && onDocument.shipmentId !== draft.id) {
            throw new ValidationError({
              message: "The unit is already on an open shipment"
            });
          }
          if (onDocument) {
            if (!onDocument.shipped) {
              await trx
                .updateTable("shipmentFixedAssetLine")
                .set({ shipped: true, updatedBy: userId })
                .where("id", "=", onDocument.id)
                .where("companyId", "=", companyId)
                .execute();
            }
            return { id: draft.id };
          }
          await trx
            .insertInto("shipmentFixedAssetLine")
            .values({
              shipmentId: draft.id,
              rentalAgreementLineId,
              shipped: true,
              companyId,
              createdBy: userId
            })
            .execute();
          return { id: draft.id };
        }

        const onOpenDocument = new Set(
          onOpenShipments.map((row) => row.rentalAgreementLineId)
        );
        const units = candidates.filter((line) => !onOpenDocument.has(line.id));
        if (units.length === 0) {
          throw new ValidationError({ message: "No units to deliver" });
        }

        const header = await trx
          .insertInto("shipment")
          .values({
            shipmentId: await getNextSequence(trx, "shipment", companyId),
            sourceDocument: "Rental Agreement",
            sourceDocumentId: agreement.id,
            sourceDocumentReadableId: agreement.rentalAgreementId,
            customerId: agreement.customerId,
            locationId: agreement.locationId,
            status: "Draft",
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("shipmentFixedAssetLine")
          .values(
            units.map((line) => ({
              shipmentId: header.id,
              rentalAgreementLineId: line.id,
              shipped: true,
              companyId,
              createdBy: userId
            }))
          )
          .execute();
        return { id: header.id };
      });
    }
    case "shipmentFromCustomerContract": {
      // A contract delivery: one Draft shipment per
      // contract holds its part CLINs, each at what its jobs completed and
      // it has not delivered yet. The part moves no stock: the job consumed
      // it to the project. A per-CLIN shortcut adds its line to the Draft.
      const { customerContractId, customerContractLineId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        customerContractId,
        customerContractLineId,
        userId
      });

      return db.transaction().execute(async (trx) => {
        const contract = await trx
          .selectFrom("customerContract")
          .select([
            "id",
            "customerContractId",
            "status",
            "billingBasis",
            "customerId"
          ])
          .where("id", "=", customerContractId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (!contract)
          throw new NotFoundError({ message: "Contract not found" });
        if (contract.status !== "Active") {
          throw new ValidationError({
            message: `Contract ${contract.customerContractId} is ${contract.status}; parts are delivered on an Active contract`
          });
        }

        // The contract's current part CLINs (a line an amendment replaced
        // is not current).
        let linesQuery = trx
          .selectFrom("customerContractLine as l")
          .innerJoin("item as i", (join) =>
            join
              .onRef("i.id", "=", "l.itemId")
              .onRef("i.companyId", "=", "l.companyId")
          )
          .select([
            "l.id",
            "l.itemId",
            "l.quantity",
            "l.rate",
            "l.billingMethod",
            "i.unitOfMeasureCode"
          ])
          .where("l.customerContractId", "=", contract.id)
          .where("l.companyId", "=", companyId)
          .where("i.type", "=", "Part")
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom("customerContractLine as a")
                  .select("a.id")
                  .whereRef("a.amendsLineId", "=", "l.id")
                  .whereRef("a.companyId", "=", "l.companyId")
              )
            )
          );
        if (customerContractLineId) {
          linesQuery = linesQuery.where("l.id", "=", customerContractLineId);
        }
        const lines = await linesQuery.orderBy("l.sortOrder").execute();
        if (customerContractLineId && lines.length === 0) {
          throw new ValidationError({
            message: "Only a contract line that names a part is delivered"
          });
        }
        const lineIds = lines.map((line) => line.id);
        if (lineIds.length === 0) {
          throw new ValidationError({ message: "Nothing to deliver" });
        }

        const [jobs, shipped, draft] = await Promise.all([
          trx
            .selectFrom("job")
            .select([
              "customerContractLineId",
              "quantityComplete",
              "locationId"
            ])
            .where("customerContractLineId", "in", lineIds)
            .where("companyId", "=", companyId)
            .where("status", "<>", "Cancelled")
            .orderBy("createdAt")
            .execute(),
          trx
            .selectFrom("shipmentLine as sl")
            .innerJoin("shipment as s", (join) =>
              join
                .onRef("s.id", "=", "sl.shipmentId")
                .onRef("s.companyId", "=", "sl.companyId")
            )
            .select(["sl.lineId", "sl.shippedQuantity", "s.status"])
            .where("s.sourceDocument", "=", "Customer Contract")
            .where("s.sourceDocumentId", "=", contract.id)
            .where("s.status", "in", ["Draft", "Pending", "Posted"])
            .where("sl.companyId", "=", companyId)
            .execute(),
          trx
            .selectFrom("shipment")
            .select("id")
            .where("sourceDocument", "=", "Customer Contract")
            .where("sourceDocumentId", "=", contract.id)
            .where("status", "=", "Draft")
            .where("companyId", "=", companyId)
            .forUpdate()
            .executeTakeFirst()
        ]);

        const completed = new Map<string, number>();
        const locationByLine = new Map<string, string>();
        for (const job of jobs) {
          const lineId = job.customerContractLineId as string;
          completed.set(
            lineId,
            (completed.get(lineId) ?? 0) + Number(job.quantityComplete)
          );
          if (!locationByLine.has(lineId)) {
            locationByLine.set(lineId, job.locationId);
          }
        }
        const delivered = new Map<string, number>();
        const onOpenDocument = new Set<string>();
        for (const row of shipped) {
          if (!row.lineId) continue;
          if (row.status === "Posted") {
            delivered.set(
              row.lineId,
              (delivered.get(row.lineId) ?? 0) + Number(row.shippedQuantity)
            );
          } else {
            onOpenDocument.add(row.lineId);
          }
        }
        const openQuantity = (line: (typeof lines)[number]) => {
          const done = delivered.get(line.id) ?? 0;
          return Math.max(
            0,
            Math.min(
              (completed.get(line.id) ?? 0) - done,
              Number(line.quantity) - done
            )
          );
        };
        const toDeliver = lines.filter(
          (line) => !onOpenDocument.has(line.id) && openQuantity(line) > 0
        );

        if (draft && (!customerContractLineId || toDeliver.length === 0)) {
          if (
            customerContractLineId &&
            !onOpenDocument.has(customerContractLineId)
          ) {
            throw new ValidationError({ message: "Nothing to deliver" });
          }
          return { id: draft.id };
        }
        if (toDeliver.length === 0) {
          throw new ValidationError({
            message:
              customerContractLineId &&
              onOpenDocument.has(customerContractLineId)
                ? "The line is already on an open delivery"
                : "Nothing to deliver"
          });
        }

        const firstLocation = locationByLine.get(toDeliver[0]!.id);
        const shipmentId =
          draft?.id ??
          (
            await trx
              .insertInto("shipment")
              .values({
                shipmentId: await getNextSequence(trx, "shipment", companyId),
                sourceDocument: "Customer Contract",
                sourceDocumentId: contract.id,
                sourceDocumentReadableId: contract.customerContractId,
                customerId: contract.customerId,
                locationId: firstLocation ?? null,
                status: "Draft",
                companyId,
                createdBy: userId
              })
              .returning(["id"])
              .executeTakeFirstOrThrow()
          ).id;
        await trx
          .insertInto("shipmentLine")
          .values(
            toDeliver.map((line) => ({
              shipmentId,
              lineId: line.id,
              itemId: line.itemId,
              orderQuantity: openQuantity(line),
              outstandingQuantity: openQuantity(line),
              // Filled in, as a sales order shipment is: Deliver, then Post.
              shippedQuantity: openQuantity(line),
              locationId: locationByLine.get(line.id) ?? firstLocation ?? null,
              unitOfMeasure: line.unitOfMeasureCode ?? "EA",
              unitPrice: line.billingMethod === "Fixed" ? Number(line.rate) : 0,
              companyId,
              createdBy: userId
            }))
          )
          .execute();
        return { id: shipmentId };
      });
    }
    case "receiptFromRentalAgreement": {
      // A rental return: one Draft receipt per agreement holds the units
      // that can come back — On Rent ticked, Pending unticked. A
      // per-unit shortcut adds (or ticks) its unit on it.
      const { rentalAgreementId, rentalAgreementLineId } = payload;

      createDocumentLogger.info("Creating a {type} document", {
        type,
        companyId,
        rentalAgreementId,
        rentalAgreementLineId,
        userId
      });

      return db.transaction().execute(async (trx) => {
        const agreement = await trx
          .selectFrom("rentalAgreement")
          .select([
            "id",
            "rentalAgreementId",
            "status",
            "customerId",
            "locationId"
          ])
          .where("id", "=", rentalAgreementId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (!agreement)
          throw new NotFoundError({ message: "Rental agreement not found" });
        if (agreement.status !== "Active") {
          throw new ValidationError({
            message: `Rental agreement ${agreement.rentalAgreementId} is ${agreement.status}; units are returned from an Active agreement`
          });
        }

        const draft = await trx
          .selectFrom("receipt")
          .select("id")
          .where("sourceDocument", "=", "Rental Agreement")
          .where("sourceDocumentId", "=", agreement.id)
          .where("status", "=", "Draft")
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();

        // Only another open RECEIPT keeps a unit off this one: a Pending
        // unit may sit on an open shipment too, and the first to post wins.
        const onOpenReceipts = await trx
          .selectFrom("receiptFixedAssetLine as rfl")
          .innerJoin("receipt as r", (join) =>
            join
              .onRef("r.id", "=", "rfl.receiptId")
              .onRef("r.companyId", "=", "rfl.companyId")
          )
          .select([
            "rfl.id",
            "rfl.receiptId",
            "rfl.rentalAgreementLineId",
            "rfl.received"
          ])
          .where("r.sourceDocument", "=", "Rental Agreement")
          .where("r.sourceDocumentId", "=", agreement.id)
          .where("r.status", "in", ["Draft", "Pending"])
          .where("rfl.companyId", "=", companyId)
          .execute();

        let candidatesQuery = trx
          .selectFrom("rentalAgreementLine")
          .select(["id", "status"])
          .where("rentalAgreementId", "=", agreement.id)
          .where("companyId", "=", companyId)
          .where("status", "in", ["Pending", "On Rent"]);
        if (rentalAgreementLineId) {
          candidatesQuery = candidatesQuery.where(
            "id",
            "=",
            rentalAgreementLineId
          );
        }
        const candidates = await candidatesQuery.orderBy("id").execute();
        if (rentalAgreementLineId && candidates.length === 0) {
          throw new ValidationError({
            message: "Only a Pending or On Rent unit can be returned"
          });
        }

        if (draft) {
          if (!rentalAgreementLineId) return { id: draft.id };
          const onDocument = onOpenReceipts.find(
            (row) => row.rentalAgreementLineId === rentalAgreementLineId
          );
          if (onDocument && onDocument.receiptId !== draft.id) {
            throw new ValidationError({
              message: "The unit is already on an open receipt"
            });
          }
          if (onDocument) {
            if (!onDocument.received) {
              await trx
                .updateTable("receiptFixedAssetLine")
                .set({ received: true, updatedBy: userId })
                .where("id", "=", onDocument.id)
                .where("companyId", "=", companyId)
                .execute();
            }
            return { id: draft.id };
          }
          await trx
            .insertInto("receiptFixedAssetLine")
            .values({
              receiptId: draft.id,
              rentalAgreementLineId,
              received: true,
              companyId,
              createdBy: userId
            })
            .execute();
          return { id: draft.id };
        }

        const onOpenDocument = new Set(
          onOpenReceipts.map((row) => row.rentalAgreementLineId)
        );
        const units = candidates.filter((line) => !onOpenDocument.has(line.id));
        if (units.length === 0) {
          throw new ValidationError({ message: "No units to return" });
        }

        const header = await trx
          .insertInto("receipt")
          .values({
            receiptId: await getNextSequence(trx, "receipt", companyId),
            sourceDocument: "Rental Agreement",
            sourceDocumentId: agreement.id,
            sourceDocumentReadableId: agreement.rentalAgreementId,
            locationId: agreement.locationId,
            status: "Draft",
            companyId,
            createdBy: userId
          })
          .returning(["id"])
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("receiptFixedAssetLine")
          .values(
            units.map((line) => ({
              receiptId: header.id,
              rentalAgreementLineId: line.id,
              // The shortcut names its unit, so it comes back ticked; a
              // whole-agreement receipt ticks only what is out on rent.
              received: rentalAgreementLineId
                ? true
                : line.status === "On Rent",
              companyId,
              createdBy: userId
            }))
          )
          .execute();
        return { id: header.id };
      });
    }
    case "journalEntry": {
      let createdDocumentId;
      const id = await db.transaction().execute(async (trx) => {
        const journalEntryId = await getNextSequence(
          trx,
          "journalEntry",
          companyId
        );

        const newJournalEntry = await trx
          .insertInto("journal")
          .values({
            journalEntryId,
            postingDate: datetime
              .today(await resolveCompanyTimeZone(trx, companyId))
              .toString(),
            companyId,
            sourceType: "Manual",
            status: "Draft",
            createdBy: userId
          })
          .returning(["id"])
          .execute();

        createdDocumentId = newJournalEntry?.[0]?.id;
        if (!createdDocumentId)
          throw new Error("Failed to create journal entry");
        return createdDocumentId;
      });

      return { id };
    }
    default:
      throw new ValidationError({ message: "Invalid document type" });
  }
}

export type ReceiptLineItem = Omit<
  Database["public"]["Tables"]["receiptLine"]["Insert"],
  "id" | "receiptId" | "updatedBy" | "createdAt" | "updatedAt"
>;

export type ShipmentLineItem = Omit<
  Database["public"]["Tables"]["shipmentLine"]["Insert"],
  "id" | "shipmentId" | "updatedBy" | "createdAt" | "updatedAt"
>;
/**
 * Pure journal-line builders for moving value between inventory and the fixed
 * asset register — capitalising stock / WIP / CIP into an asset, and returning
 * an asset to stock at its net book value.
 *
 * A line's stored amount is natural-balance-signed the way `journalLine.amount`
 * is: on an Asset account `debit("asset", x)` is +x and `credit("asset", x)` is
 * −x. Every account is class Asset except the offset of `buildOffsetLines`
 * (and an entered cost's credit), which is signed by its own class. Each
 * amount is rounded to the internal scale before it is placed on a line, and
 * every builder refuses to return an unbalanced set of lines.
 */

export type PostingLine = {
  accountId: string;
  description: string;
  amount: number;
};

export type AssetAccounts = {
  assetAccountId: string;
  accumulatedDepreciationAccountId: string;
};

/** A finite input, rounded to the internal scale the ledger stores. */
function ledgerAmount(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return round(value);
}

// Every line here sits on an Asset-class account, so the stored amounts are
// already signed debits (+ debit, − credit) and a balanced journal sums to 0.
function assertAssetLinesBalance(lines: PostingLine[], label: string): void {
  const signedDebitTotal = round(
    lines.reduce((sum, line) => sum + line.amount, 0)
  );
  assertBalanced(signedDebitTotal, 0, EPSILON, label);
}

/** A stored, natural-balance-signed amount as a signed debit. */
function asSignedDebit(type: AccountType, amount: number): number {
  return amount * debit(type, 1);
}

/**
 * Capitalise `cost` into a fixed asset: Dr the asset account, Cr the account
 * the value came from — a stock account (Finished Goods / Raw Materials), WIP,
 * or CIP — under `creditDescription`. `creditAccountType` is that account's
 * class (default asset): an entered cost is credited to whatever account it
 * was spent from — Retained Earnings is Equity, so its credit is stored +x.
 */
export function buildCapitalizationLines(args: {
  cost: number;
  assetAccountId: string;
  creditAccountId: string;
  creditDescription: string;
  creditAccountType?: AccountType;
}): PostingLine[] {
  const cost = ledgerAmount(args.cost, "Asset cost");
  // A cost that rounds to nothing at ledger precision has nothing to post.
  if (cost <= 0) throw new Error("Asset cost must be positive");

  return buildOffsetLines({
    amount: cost,
    accountId: args.assetAccountId,
    description: "Fixed Asset Acquisition",
    offsetAccountId: args.creditAccountId,
    offsetDescription: args.creditDescription,
    offsetAccountType: args.creditAccountType ?? "asset",
    label: "Asset capitalization journal"
  });
}

/**
 * Raise (`amount` > 0) or lower (`amount` < 0) an Asset-class account against
 * an offset account of any class: Dr asset / Cr offset to raise, the reverse
 * to lower. Each line is signed by its own account's natural balance, and the
 * pair is checked as debits = credits.
 */
export function buildOffsetLines(args: {
  amount: number;
  accountId: string;
  description: string;
  offsetAccountId: string;
  offsetDescription: string;
  offsetAccountType: AccountType;
  label: string;
}): PostingLine[] {
  const amount = ledgerAmount(args.amount, args.label);
  if (amount === 0) throw new Error(`${args.label} has nothing to post`);
  const raise = amount > 0;
  const size = Math.abs(amount);
  const lines: PostingLine[] = [
    {
      accountId: args.accountId,
      description: args.description,
      amount: raise ? debit("asset", size) : credit("asset", size)
    },
    {
      accountId: args.offsetAccountId,
      description: args.offsetDescription,
      amount: raise
        ? credit(args.offsetAccountType, size)
        : debit(args.offsetAccountType, size)
    }
  ];
  const [assetLine, offsetLine] = lines as [PostingLine, PostingLine];
  assertBalanced(
    round(
      asSignedDebit("asset", assetLine.amount) +
        asSignedDebit(args.offsetAccountType, offsetLine.amount)
    ),
    0,
    EPSILON,
    args.label
  );
  return lines;
}

/**
 * Return a fixed asset to inventory at its net book value: Dr inventory for
 * `cost − accumulatedDepreciation`, Dr accumulated depreciation to clear it
 * (omitted when nothing has been depreciated), Cr the asset account at cost.
 */
export function buildReturnToInventoryLines(args: {
  cost: number;
  accumulatedDepreciation: number;
  inventoryAccountId: string;
  inventoryDescription: string;
  accounts: AssetAccounts;
}): PostingLine[] {
  const cost = ledgerAmount(args.cost, "Asset cost");
  const accumulatedDepreciation = ledgerAmount(
    args.accumulatedDepreciation,
    "Accumulated depreciation"
  );
  if (cost <= 0) throw new Error("Asset cost must be positive");
  if (accumulatedDepreciation < 0) {
    throw new Error("Accumulated depreciation must not be negative");
  }
  if (accumulatedDepreciation > cost) {
    throw new Error("Accumulated depreciation exceeds asset cost");
  }
  const netBookValue = round(cost - accumulatedDepreciation);

  const lines: PostingLine[] = [
    {
      accountId: args.inventoryAccountId,
      description: args.inventoryDescription,
      amount: debit("asset", netBookValue)
    }
  ];
  if (accumulatedDepreciation !== 0) {
    lines.push({
      accountId: args.accounts.accumulatedDepreciationAccountId,
      description: "Accumulated Depreciation",
      amount: debit("asset", accumulatedDepreciation)
    });
  }
  lines.push({
    accountId: args.accounts.assetAccountId,
    description: "Fixed Asset Cost",
    amount: credit("asset", cost)
  });
  assertAssetLinesBalance(lines, "Asset return to inventory journal");
  return lines;
}
export interface CostLayer {
  costLedgerId: string;
  quantityConsumed: number;
  unitCost: number;
}

export interface COGSResult {
  unitCost: number;
  totalCost: number;
  layersConsumed: CostLayer[];
}

export async function calculateCOGS(
  trx: Transaction<DB>,
  {
    itemId,
    quantity,
    companyId,
    trackedEntityIds,
    projectId
  }: {
    itemId: string;
    quantity: number;
    companyId: string;
    // The serial units leaving, when the caller knows them: each is relieved
    // from the layer booked for it (specific identification) before the
    // FIFO / LIFO layers (`orderLayersForConsumption`).
    trackedEntityIds?: readonly string[];
    // The stock stripe the quantity is drawn from: a project id for that
    // project's stock, or null / undefined for common stock. Layers of any
    // other stripe are never relieved.
    projectId?: string | null;
  }
): Promise<COGSResult> {
  const itemCost = await trx
    .selectFrom("itemCost")
    .selectAll()
    .where("itemId", "=", itemId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();

  const costingMethod = itemCost.costingMethod;

  switch (costingMethod) {
    case "Standard": {
      const standardCost = Number(itemCost.standardCost ?? 0);
      return {
        unitCost: standardCost,
        totalCost: standardCost * quantity,
        layersConsumed: []
      };
    }

    case "Average": {
      const unitCost = Number(itemCost.unitCost ?? 0);
      return {
        unitCost,
        totalCost: unitCost * quantity,
        layersConsumed: []
      };
    }

    case "FIFO":
    case "LIFO": {
      // The item's open layers, oldest first, and their open adjustment
      // children. Locked for this transaction: two concurrent consumers
      // would otherwise both read the same remainingQuantity and consume the
      // layer twice (lost update).
      const openLayers = trx
        .selectFrom("costLedger")
        .where("itemId", "=", itemId)
        .where("companyId", "=", companyId)
        .where("remainingQuantity", ">", 0)
        .where(isCostLayer)
        // only the stripe the quantity leaves from
        .where((eb) =>
          projectId
            ? eb("projectId", "=", projectId)
            : eb("projectId", "is", null)
        );
      const layers = await openLayers
        .select([
          "id",
          "quantity",
          "cost",
          "remainingQuantity",
          "trackedEntityId"
        ])
        .orderBy("postingDate", "asc")
        .orderBy("createdAt", "asc")
        .forUpdate()
        .execute();
      const children = await trx
        .selectFrom("costLedger")
        .select([
          "id",
          "appliesToCostLedgerId",
          "quantity",
          "cost",
          "remainingQuantity"
        ])
        .where("companyId", "=", companyId)
        .where("appliesToCostLedgerId", "in", openLayers.select("id"))
        .where("remainingQuantity", ">", 0)
        .orderBy("createdAt", "asc")
        .forUpdate()
        .execute();
      const childrenByLayer = Map.groupBy(
        children,
        (child) => child.appliesToCostLedgerId
      );

      const relief = relieveLayers(
        layers.map((layer) => ({
          id: layer.id,
          quantity: Number(layer.quantity),
          cost: Number(layer.cost),
          remainingQuantity: Number(layer.remainingQuantity),
          trackedEntityId: layer.trackedEntityId,
          children: (childrenByLayer.get(layer.id) ?? []).map((child) => ({
            id: child.id,
            quantity: Number(child.quantity),
            cost: Number(child.cost),
            remainingQuantity: Number(child.remainingQuantity)
          }))
        })),
        costingMethod,
        { quantity, trackedEntityIds: trackedEntityIds ?? [] },
        // Negative inventory: a quantity no layer covers.
        Number(itemCost.unitCost ?? 0)
      );

      if (relief.remaining.size > 0) {
        await sql`
          UPDATE "costLedger" AS c
          SET "remainingQuantity" = v."remaining"
          FROM (VALUES ${sql.join(
            [...relief.remaining].map(
              ([id, remaining]) => sql`(${id}, ${remaining}::numeric)`
            )
          )}) AS v("id", "remaining")
          WHERE c."id" = v."id" AND c."companyId" = ${companyId}
        `.execute(trx);
      }

      return {
        unitCost: quantity > 0 ? relief.totalCost / quantity : 0,
        totalCost: relief.totalCost,
        layersConsumed: relief.layersConsumed.map((layer) => ({
          costLedgerId: layer.layerId,
          quantityConsumed: layer.quantity,
          unitCost: layer.unitCost
        }))
      };
    }

    default:
      throw new Error(`Unsupported costing method: ${costingMethod}`);
  }
}
/**
 * Serializes every writer of one company's contract positions. A movement is
 * computed from the position as read, so two writers interleaving on one line
 * would both draw on the same pool. Transaction-scoped: released at commit.
 */
export async function lockContractPositions(
  trx: KyselyTx,
  companyId: string
): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${`contract-position:${companyId}`}))`.execute(
    trx
  );
}

/** Each line's position — the sum of its ledger entries — in one grouped
 *  read. A line with no entries is the empty position. */
export async function loadContractPositions(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  lineIds: string[]
): Promise<Map<string, ContractPosition>> {
  const positions = new Map<string, ContractPosition>();
  const ids = [...new Set(lineIds)];
  for (const id of ids) positions.set(id, { ...EMPTY_POSITION });
  if (ids.length === 0) return positions;
  const rows = await db
    .selectFrom("customerContractLedgerEntry")
    .select([
      "customerContractLineId",
      sql<number>`COALESCE(SUM("deferredAmount"), 0)`.as("deferredAmount"),
      sql<number>`COALESCE(SUM("deferredBase"), 0)`.as("deferredBase"),
      sql<number>`COALESCE(SUM("assetAmount"), 0)`.as("assetAmount"),
      sql<number>`COALESCE(SUM("assetBase"), 0)`.as("assetBase")
    ])
    .where("companyId", "=", companyId)
    .where("customerContractLineId", "in", ids)
    .groupBy("customerContractLineId")
    .execute();
  for (const row of rows) {
    positions.set(row.customerContractLineId, {
      deferredAmount: Number(row.deferredAmount),
      deferredBase: Number(row.deferredBase),
      assetAmount: Number(row.assetAmount),
      assetBase: Number(row.assetBase)
    });
  }
  return positions;
}

export function samePosition(a: ContractPosition, b: ContractPosition) {
  return (
    equals(a.deferredAmount, b.deferredAmount) &&
    equals(a.deferredBase, b.deferredBase) &&
    equals(a.assetAmount, b.assetAmount) &&
    equals(a.assetBase, b.assetBase)
  );
}

/** A signed credit (negative = debit) as the stored natural-balance amount of
 *  an account of `accountClass`. */
export function signedCreditAmount(accountClass: string, amount: number) {
  const type = accountTypeFromClass(accountClass);
  return amount >= 0 ? credit(type, amount) : debit(type, -amount);
}
/**
 * The dimension a charge or reimbursement line's cost center and project
 * post under: the oldest active Cost Center and Project dimension of the
 * company group, or null when the group has none. One read for both.
 */
export async function costCenterAndProjectDimensions(
  trx: Kysely<DB>,
  companyGroupId: string | null
): Promise<{ costCenter: string | null; project: string | null }> {
  // A company in no group has no dimensions.
  if (!companyGroupId) return { costCenter: null, project: null };
  const dimensions = await trx
    .selectFrom("dimension")
    .select(["id", "entityType"])
    .where("companyGroupId", "=", companyGroupId)
    .where("active", "=", true)
    .where("entityType", "in", ["CostCenter", "Project"])
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  return {
    costCenter:
      dimensions.find((dimension) => dimension.entityType === "CostCenter")
        ?.id ?? null,
    project:
      dimensions.find((dimension) => dimension.entityType === "Project")?.id ??
      null
  };
}
/**
 * The tracked entities an item's outgoing ledger rows name — the ids to pass
 * calculateCOGS as `trackedEntityIds`. Batch ids come along harmlessly: only
 * serial layers are ever stamped, so a batch id matches no layer.
 */
export function leavingTrackedEntityIds(
  ledgerRows: readonly {
    itemId?: string | null;
    trackedEntityId?: string | null;
    quantity?: number | null;
  }[],
  itemId: string
): string[] {
  const leaving = new Set<string>();
  for (const row of ledgerRows) {
    if (
      row.itemId === itemId &&
      row.trackedEntityId &&
      (row.quantity ?? 0) < 0
    ) {
      leaving.add(row.trackedEntityId);
    }
  }
  return [...leaving];
}
/** A currency's settlement precision for this company: the group's
 *  `currency.decimalPlaces`, never a literal. Billed amounts (rental billing
 *  periods, lease payment rows) are rounded to it. */
export async function currencyDecimals(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  currencyCode: string
): Promise<number> {
  const currency = await trx
    .selectFrom("currency")
    .innerJoin("company", "company.companyGroupId", "currency.companyGroupId")
    .select("currency.decimalPlaces")
    .where("company.id", "=", companyId)
    .where("currency.code", "=", currencyCode)
    .executeTakeFirst();
  if (!currency || currency.decimalPlaces === null) {
    throw new ValidationError({
      message: `Currency ${currencyCode} is not set up for this company`
    });
  }
  return currency.decimalPlaces;
}
export const INVENTORY_VOID_BEFORE_CUTOVER_ERROR =
  "This document is from before your accounting cutover. Record a return or an inventory adjustment instead.";

export const SALES_INVOICE_VOID_BEFORE_CUTOVER_ERROR =
  "This invoice is from before your accounting cutover and posted more than revenue and tax (stock, a rental, a service job, a schedule, a contract, a fixed asset, project billing or an intercompany receivable). Issue a credit memo instead.";

export const PURCHASE_INVOICE_VOID_BEFORE_CUTOVER_ERROR =
  "This invoice is from before your accounting cutover. Record a debit memo instead.";

export const CHARGE_VOID_BEFORE_CUTOVER_ERROR =
  "This charge is from before your accounting cutover. Record a journal entry to correct it instead.";

export const REIMBURSEMENT_VOID_BEFORE_CUTOVER_ERROR =
  "This reimbursement is from before your accounting cutover. Record a journal entry to correct it instead.";

export const STOCK_CORRECTION_BEFORE_CUTOVER_ERROR =
  "This movement is from before your accounting cutover. Record an inventory adjustment instead.";

export const TIME_ENTRY_BEFORE_CUTOVER_ERROR =
  "This time entry was posted before your accounting cutover. Record a journal entry to correct it instead.";

/**
 * Throws `message` when the document's posting date is before the company's
 * cutover. Call it before any write. A company with no cutover, or a document
 * with no posting date, passes.
 */
export async function refuseVoidBeforeCutover(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  postingDate: string | null | undefined,
  message: string
): Promise<void> {
  if (!postingDate) return;
  const cutoverDate = await readAccountingCutoverDate(db, companyId);
  if (isBeforeCutover(postingDate, cutoverDate)) {
    throw new ValidationError({ message: message });
  }
}

/**
 * Refuses a rebuilt void line on Migration Clearing. Only the opening journal
 * and the trial balance post there; a void that did would move the proof
 * that the opening ties out.
 */
export function assertNoMigrationClearing(
  lines: { accountId: string | null }[],
  migrationClearingAccountId: string | null
): void {
  if (
    migrationClearingAccountId &&
    lines.some((line) => line.accountId === migrationClearingAccountId)
  ) {
    throw new Error("A void never posts to the Migration Clearing account.");
  }
}
type DocumentType = Database["public"]["Enums"]["journalLineDocumentType"];

/** What narrows the lines. Every field set must match; an empty list matches
 *  nothing. */
export type DocumentJournalLineFilter = {
  documentId?: string | readonly string[];
  documentType?: DocumentType | readonly DocumentType[];
  documentLineReference?: readonly string[];
  journalId?: readonly string[];
  journalLineReference?: readonly string[];
  accrual?: boolean;
};

export async function documentJournalLines(
  db: Kysely<KyselyDatabase> | Transaction<KyselyDatabase>,
  companyId: string,
  filter: DocumentJournalLineFilter
): Promise<Selectable<KyselyDatabase["journalLine"]>[]> {
  const lists = [
    filter.documentId,
    filter.documentType,
    filter.documentLineReference,
    filter.journalId,
    filter.journalLineReference
  ];
  if (lists.some((list) => Array.isArray(list) && list.length === 0)) {
    return [];
  }
  let query = db
    .selectFrom("journalLine")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "journalLine.journalId")
        .onRef("journal.companyId", "=", "journalLine.companyId")
    )
    .selectAll("journalLine")
    .where("journalLine.companyId", "=", companyId)
    .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES]);
  if (typeof filter.documentId === "string") {
    query = query.where("journalLine.documentId", "=", filter.documentId);
  } else if (filter.documentId !== undefined) {
    query = query.where("journalLine.documentId", "in", filter.documentId);
  }
  if (typeof filter.documentType === "string") {
    query = query.where("journalLine.documentType", "=", filter.documentType);
  } else if (filter.documentType !== undefined) {
    query = query.where("journalLine.documentType", "in", [
      ...filter.documentType
    ]);
  }
  if (filter.documentLineReference !== undefined) {
    query = query.where("journalLine.documentLineReference", "in", [
      ...filter.documentLineReference
    ]);
  }
  if (filter.journalId !== undefined) {
    query = query.where("journalLine.journalId", "in", [...filter.journalId]);
  }
  if (filter.journalLineReference !== undefined) {
    query = query.where("journalLine.journalLineReference", "in", [
      ...filter.journalLineReference
    ]);
  }
  if (filter.accrual !== undefined) {
    query = query.where("journalLine.accrual", "=", filter.accrual);
  }
  return query.execute();
}
/**
 * Keeps Draft revenue recognition runs in step with a Planned schedule row a
 * document is about to delete or shrink. A run line copies its row's amount
 * when the run is proposed and posting uses that copy, so a credit memo that
 * trimmed a held deferral left the run recognizing the old amount, and a void
 * or memo that deleted one tripped the line's ON DELETE RESTRICT foreign key.
 * Only a Draft run can hold a Planned row (posting flips both), so this never
 * touches a posted run. A run left with no lines is deleted — it could not
 * post. Call it in the document's transaction, BEFORE the schedule write.
 */
export async function syncDraftRecognitionRuns(
  trx: KyselyTx,
  args: {
    companyId: string;
    userId: string;
    deletedScheduleIds?: string[];
    reduced?: { id: string; amount: number }[];
  }
): Promise<void> {
  const { companyId, userId, deletedScheduleIds = [], reduced = [] } = args;

  if (deletedScheduleIds.length > 0) {
    const released = await trx
      .deleteFrom("revenueRecognitionRunLine")
      .where("companyId", "=", companyId)
      .where("scheduleId", "in", deletedScheduleIds)
      .returning("runId")
      .execute();
    const runIds = [...new Set(released.map((line) => line.runId))];
    if (runIds.length > 0) {
      await trx
        .deleteFrom("revenueRecognitionRun")
        .where("companyId", "=", companyId)
        .where("status", "=", "Draft")
        .where("id", "in", runIds)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("revenueRecognitionRunLine as l")
                .select("l.id")
                .whereRef("l.runId", "=", "revenueRecognitionRun.id")
                .where("l.companyId", "=", companyId)
            )
          )
        )
        .execute();
    }
  }

  if (reduced.length > 0) {
    await trx
      .updateTable("revenueRecognitionRunLine")
      .set({
        amount: sql<number>`CASE "scheduleId" ${sql.join(
          reduced.map(
            ({ id, amount }) => sql`WHEN ${id} THEN ${amount}::numeric`
          ),
          sql` `
        )} END`,
        updatedBy: userId
      })
      .where("companyId", "=", companyId)
      .where(
        "scheduleId",
        "in",
        reduced.map(({ id }) => id)
      )
      .execute();
  }
}
type FixedAssetUpdate = Database["public"]["Tables"]["fixedAsset"]["Update"];

type Write = (trx: Kysely<KyselyDatabase>) => Promise<unknown>;

/** Fixed-asset writes decided while the journal is built, applied inside the
 *  posting transaction so a failed post leaves the asset register untouched. */
export class FixedAssetWrites {
  private patches = new Map<string, FixedAssetUpdate>();
  private writes: Write[] = [];

  /** Later lines of one document see what earlier lines staged. */
  overlay<T extends object>(assetId: string, row: T): T {
    return Object.assign(row, this.patches.get(assetId));
  }

  patch(assetId: string, set: FixedAssetUpdate): void {
    this.patches.set(assetId, { ...this.patches.get(assetId), ...set });
  }

  /** Does this posting change an asset? */
  get staged(): boolean {
    return this.patches.size > 0 || this.writes.length > 0;
  }

  defer(write: Write): void {
    this.writes.push(write);
  }

  async apply(trx: Kysely<KyselyDatabase>, companyId: string): Promise<void> {
    for (const [id, set] of this.patches) {
      await updateRows(trx, "fixedAsset", set, { id, companyId });
    }
    for (const write of this.writes) await write(trx);
  }
}
const MONTH_NUMBER: Record<string, number> = {
  January: 1,
  February: 2,
  March: 3,
  April: 4,
  May: 5,
  June: 6,
  July: 7,
  August: 8,
  September: 9,
  October: 10,
  November: 11,
  December: 12
};

type PeriodMode = "historical" | "historical-with-shift" | "current";

function closedPeriodError(mode: PeriodMode, closed: boolean): Error {
  if (mode === "historical") {
    return new Error(
      closed
        ? "The original movement's accounting period is closed — its movements can no longer be corrected."
        : "The original movement's accounting period is locked. Unlock it before posting a correction."
    );
  }
  return new Error(
    closed
      ? "Accounting period is closed. Reopen it before posting."
      : "Accounting period is locked. Unlock it before posting operational documents."
  );
}

/** Resolve a posting date and lock its period on the caller's transaction.
 * Historical card imports may shift to the next open period; corrections keep
 * their original date. Only current-period posting changes the Active period,
 * and only when the period contains the company's today: a posting dated in
 * another month (a catch-up run, a back-dated document) leaves it alone.
 */
export async function resolveAccountingPeriod(
  db: Kysely<DB>,
  companyId: string,
  requestedDate: string,
  mode: PeriodMode
): Promise<{ id: string; postingDate: string }> {
  // Reuse a transaction instead of borrowing a second pool connection. All
  // reads observe the same transaction.
  if (!db.isTransaction) {
    return db
      .transaction()
      .execute((trx) =>
        resolveAccountingPeriod(trx, companyId, requestedDate, mode)
      );
  }

  const periods = db
    .selectFrom("accountingPeriod")
    .select([
      "id",
      // Keep calendar values as ISO text, never passing through a JavaScript
      // Date.
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate"),
      "status",
      "closeStatus",
      "closedAt"
    ])
    .where("companyId", "=", companyId);
  const requested = periods
    .where("startDate", "<=", requestedDate)
    .where("endDate", ">=", requestedDate)
    .orderBy("startDate")
    .orderBy("id");
  const isCurrent = async (candidate: {
    startDate: string;
    endDate: string;
  }) => {
    const today = datetime
      .today(await resolveCompanyTimeZone(db, companyId))
      .toString();
    return candidate.startDate <= today && candidate.endDate >= today;
  };
  const found = mode === "current" ? await requested.executeTakeFirst() : null;
  const activates =
    found && found.status !== "Active" ? await isCurrent(found) : false;

  // A close waits for a share of the row, and two postings can hold one at
  // once. Alone with the row, a posting that then waits for its journal number
  // deadlocks with one that has its number and writes its journal, whose
  // trigger takes a share. Only the month's first posting, which activates the
  // period, takes it alone.
  let period = await (
    activates ? requested.forUpdate() : requested.forShare()
  ).executeTakeFirst();

  const isClosed =
    period &&
    (period.closeStatus === "Locked" ||
      period.closeStatus === "Closed" ||
      period.closedAt !== null);
  if (isClosed && mode === "historical-with-shift") {
    period = await periods
      .where("startDate", ">", requestedDate)
      .where("closeStatus", "=", "Open")
      .where("closedAt", "is", null)
      .orderBy("startDate")
      .orderBy("id")
      .forShare()
      .executeTakeFirst();
    if (!period) {
      throw new Error(
        "Accounting period is locked or closed; no open successor exists"
      );
    }
  } else if (period && isClosed) {
    throw closedPeriodError(
      mode,
      period.closeStatus === "Closed" || period.closedAt !== null
    );
  }

  if (!period) {
    const yearRefusal = postingYearRefusal(requestedDate);
    if (yearRefusal) throw new ValidationError({ message: yearRefusal });

    const date = parseDate(requestedDate);
    const fiscalSettings = await db
      .selectFrom("fiscalYearSettings")
      .select("startMonth")
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    const startMonth = fiscalSettings?.startMonth
      ? (MONTH_NUMBER[fiscalSettings.startMonth] ?? 1)
      : 1;
    const fiscalYear =
      startMonth === 1 || date.month < startMonth ? date.year : date.year + 1;
    const periodNumber = ((date.month - startMonth + 12) % 12) + 1;
    // Create inactive, then activate below: this also preserves one active
    // period while simultaneous first-time callers converge on the same row.
    await db
      .insertInto("accountingPeriod")
      .values({
        startDate: startOfMonth(date).toString(),
        endDate: endOfMonth(date).toString(),
        fiscalYear,
        periodNumber,
        status: "Inactive",
        closeStatus: "Open",
        companyId,
        createdBy: "system"
      })
      .onConflict((oc) =>
        oc.columns(["companyId", "fiscalYear", "periodNumber"]).doNothing()
      )
      .execute();
    period = await periods
      .where("fiscalYear", "=", fiscalYear)
      .where("periodNumber", "=", periodNumber)
      .forUpdate()
      .executeTakeFirstOrThrow();
    if (
      period.closeStatus === "Locked" ||
      period.closeStatus === "Closed" ||
      period.closedAt !== null
    ) {
      throw closedPeriodError(
        mode,
        period.closeStatus === "Closed" || period.closedAt !== null
      );
    }
  }

  // A period that stopped being Active since it was found, with only a share of
  // it held, is left for the next posting to activate.
  if (
    mode === "current" &&
    period.status !== "Active" &&
    (activates || !found) &&
    (await isCurrent(period))
  ) {
    await db
      .updateTable("accountingPeriod")
      .set({ status: "Inactive" })
      .where("companyId", "=", companyId)
      .where("status", "=", "Active")
      .execute();
    await db
      .updateTable("accountingPeriod")
      .set({ status: "Active" })
      .where("companyId", "=", companyId)
      .where("id", "=", period.id)
      .execute();
  }
  return {
    id: period.id,
    postingDate:
      mode === "historical-with-shift" && period.startDate > requestedDate
        ? period.startDate
        : requestedDate
  };
}

/** Original-period corrections retain the existing public calling contract. */
export async function getAccountingPeriodForDate(
  companyId: string,
  db: Kysely<DB>,
  date: string
) {
  return (await resolveAccountingPeriod(db, companyId, date, "historical")).id;
}

const BACKDATED_POSTING_DATE_MESSAGES = {
  afterToday: "The posting date cannot be after today.",
  accountingEnabled: "Accounting is enabled. A document posts on today's date."
} as const;

/**
 * The past date a caller asked to post on, or null when the post takes
 * today's: a company loads its open items on their own dates
 * before its accounting cutover.
 * `postingStatus` is the status the posting read before its transaction, so
 * `assertPostingStatusUnchanged` inside it also refuses an enable in between.
 */
export function backdatedPostingDate(
  ctx: ServiceContext,
  args: {
    requested: string | undefined;
    today: string;
    postingStatus: AutomaticJournalStatus;
  }
): string | null {
  const { requested, today, postingStatus } = args;
  if (!requested || requested === today) return null;
  const refusal = backdatedPostingDateRefusal(
    requested,
    today,
    postingStatus === "Posted"
  );
  if (refusal) {
    throw new ValidationError({
      message: BACKDATED_POSTING_DATE_MESSAGES[refusal]
    });
  }
  // Thrown, like the date refusals above: callers read the date inline.
  const lacking = ctx.lacks(Permissions.Accounting.JournalEntries.Edit);
  if (lacking) throw lacking;
  return requested;
}

/**
 * The date a void's rows take. Before the cutover it is the document's own
 * date: the enable drops what is dated before the cutover and keeps the rest,
 * so a void on a later date would be kept without the posting it reverses.
 */
export function voidPostingDate(args: {
  documentPostingDate: string | null;
  today: string;
  postingStatus: AutomaticJournalStatus;
}): string {
  const { documentPostingDate, today, postingStatus } = args;
  return (postingStatus === "Provisional" && documentPostingDate) || today;
}

/**
 * The past date a sales or purchase invoice, or a payment's void, asked to
 * post on once accounting is enabled, or null when it posts today. The date
 * may not be after today or before the accounting cutover, and needs Edit on
 * Journal Entries. Before accounting is enabled an invoice keeps the opening rules
 * of `backdatedPostingDate`.
 *
 * @throws ValidationError for a malformed, future or pre-cutover date, or
 *   before accounting is enabled.
 * @throws ForbiddenError without Edit on Journal Entries.
 */
export async function pastInvoicePostingDate(
  ctx: Pick<ServiceContext, "can" | "company" | "lacks">,
  db: Kysely<DB>,
  args: {
    requested: string | null | undefined;
    today: string;
    postingStatus: AutomaticJournalStatus;
    /** The cutover the caller already read; left out, it is read here. */
    cutoverDate?: string | null;
    /** The refusal before accounting is enabled, for a document that is not
     *  an invoice. */
    notEnabledMessage?: string;
  }
): Promise<string | null> {
  const { requested, today, postingStatus } = args;
  if (!requested || requested === today) return null;
  let date: CalendarDate;
  try {
    date = parseDate(requested);
  } catch {
    throw new ValidationError({
      message: "Use a posting date in YYYY-MM-DD form."
    });
  }
  if (date.compare(parseDate(today)) > 0) {
    throw new ValidationError({
      message: BACKDATED_POSTING_DATE_MESSAGES.afterToday
    });
  }
  if (postingStatus !== "Posted") {
    throw new ValidationError({
      message:
        args.notEnabledMessage ??
        "Accounting is not enabled. An invoice posts on today's date."
    });
  }
  const cutoverDate =
    args.cutoverDate ?? (await readAccountingCutoverDate(db, ctx.company.id));
  if (isBeforeCutover(requested, cutoverDate)) {
    throw new ValidationError({
      message: `The posting date cannot be before the accounting cutover (${cutoverDate}).`
    });
  }
  const lacking = ctx.lacks(Permissions.Accounting.JournalEntries.Edit);
  if (lacking) throw lacking;
  return date.toString();
}

/**
 * Refuses a posting date whose accounting period is Locked or Closed,
 * without locking or creating the period: a preview, and the post's early
 * refusal. The post resolves the period again in its transaction
 * (`confirmInvoicePostingPeriod`), which is what holds.
 *
 * @throws ValidationError when the period is Locked or Closed.
 */
export async function refuseClosedPostingPeriod(
  db: Kysely<DB>,
  companyId: string,
  postingDate: string
): Promise<void> {
  const period = await db
    .selectFrom("accountingPeriod")
    .select(["closeStatus", "closedAt"])
    .where("companyId", "=", companyId)
    .where("startDate", "<=", postingDate)
    .where("endDate", ">=", postingDate)
    .orderBy("startDate")
    .orderBy("id")
    .executeTakeFirst();
  if (!period) return;
  const closed = period.closeStatus === "Closed" || period.closedAt !== null;
  if (closed || period.closeStatus === "Locked") {
    throw new ValidationError({
      message: closed
        ? `The accounting period of ${postingDate} is closed. Reopen it, or post on a date in an open period.`
        : `The accounting period of ${postingDate} is locked. Unlock it, or post on a date in an open period.`
    });
  }
}

/**
 * The period of a chosen posting date, resolved inside the posting transaction
 * with a share of it held until commit: a close or lock that landed after the
 * date was first checked refuses the post instead of slipping it in, and a
 * close that starts now waits for the post. A missing period is created, as a
 * post on today's date does.
 *
 * @throws ValidationError when the period is Locked or Closed.
 */
export async function confirmInvoicePostingPeriod(
  trx: Kysely<DB>,
  companyId: string,
  postingDate: string
): Promise<string> {
  try {
    return (
      await resolveAccountingPeriod(trx, companyId, postingDate, "current")
    ).id;
  } catch (err) {
    if (
      err instanceof Error &&
      /^Accounting period is (locked|closed)\./.test(err.message)
    ) {
      throw new ValidationError({
        message: `The accounting period of ${postingDate} is locked or closed. Reopen it, or post on a date in an open period.`
      });
    }
    throw err;
  }
}

/** Pass the same business day used by the caller's journal and ledger rows. */
export async function getCurrentAccountingPeriod(
  companyId: string,
  db: Kysely<DB>,
  forDate?: string
) {
  const date =
    forDate ??
    datetime.today(await resolveCompanyTimeZone(db, companyId)).toString();
  return (await resolveAccountingPeriod(db, companyId, date, "current")).id;
}
/** The company's posting accounts. Pass `db` (or `trx`); a Supabase client still works. */
export async function getDefaultPostingGroup(
  client: AnyPostgresClient,
  companyId: string
) {
  if (isKysely(client)) {
    return await single(client, "accountDefault", { companyId });
  }
  return await client
    .from("accountDefault")
    .select("*")
    .eq("companyId", companyId)
    .single();
}

/**
 * Buy → Raw Materials; Make / Buy and Make → Finished Goods. The rule is a
 * stable property of the item so the debit side (receipt/job completion) and
 * the credit side (shipment/issue/invoice) always hit the same account.
 */
export function resolveInventoryAccount(
  replenishmentSystem:
    | Database["public"]["Enums"]["itemReplenishmentSystem"]
    | null,
  accountDefaults: {
    rawMaterialsAccount: string;
    finishedGoodsAccount: string;
  }
): { account: string; description: string } {
  return replenishmentSystem === "Make" ||
    replenishmentSystem === "Buy and Make"
    ? {
        account: accountDefaults.finishedGoodsAccount,
        description: "Finished Goods Account"
      }
    : {
        account: accountDefaults.rawMaterialsAccount,
        description: "Raw Materials Account"
      };
}
/** A journal line's dimension values, by entity type: the shape a pure
 *  posting builder returns and the legacy backfill writes as is. */
export type JournalLineDimensionValues = Partial<
  Record<Database["public"]["Enums"]["dimensionEntityType"], string | null>
>;

/**
 * The `journalLineDimension` rows of inserted lines: `journalLineIds[i]` is
 * the id of `lines[i]`. A value whose entity type has no active dimension
 * (`dimensionIdByEntity`) writes none. Rows follow each line's key order.
 */
export function journalLineDimensionRows({
  journalLineIds,
  lines,
  dimensionIdByEntity,
  companyId
}: {
  journalLineIds: string[];
  lines: { dimensions: JournalLineDimensionValues }[];
  dimensionIdByEntity: ReadonlyMap<string, string>;
  companyId: string;
}) {
  return journalLineIds.flatMap((journalLineId, index) =>
    Object.entries(lines[index]?.dimensions ?? {}).flatMap(
      ([entityType, valueId]) => {
        const dimensionId = dimensionIdByEntity.get(entityType);
        return dimensionId && valueId
          ? [{ journalLineId, dimensionId, valueId, companyId }]
          : [];
      }
    )
  );
}
/**
 * Allocate native journal-line ids before a bulk insert. Callers can then keep
 * related rows bound to the intended line without depending on PostgreSQL's
 * unspecified INSERT ... RETURNING row order.
 */
export async function allocateJournalLineIds(
  trx: Transaction<KyselyDatabase>,
  count: number
): Promise<string[]> {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error("Journal line id count must be a non-negative integer");
  }
  if (count === 0) return [];

  const allocated = await sql<{ id: string; position: number }>`
    SELECT id('jl') AS id, position::integer AS position
    FROM generate_series(1, ${count}) WITH ORDINALITY AS requested(_, position)
    ORDER BY position
  `.execute(trx);
  if (allocated.rows.length !== count) {
    throw new Error("Failed to allocate journal line ids");
  }
  return allocated.rows.map((row) => row.id);
}

/**
 * Gives each reversing journal line the dimensions of the line it negates, so
 * a void nets to zero in every report by dimension. One read and one insert.
 */
export async function copyJournalLineDimensions(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    reversals: { originalLineId: string; reversingLineId: string }[];
  }
): Promise<void> {
  if (args.reversals.length === 0) return;
  const reversingLineId = new Map(
    args.reversals.map((row) => [row.originalLineId, row.reversingLineId])
  );
  const dimensions = await trx
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", args.companyId)
    .where("journalLineId", "in", [...reversingLineId.keys()])
    .execute();
  if (dimensions.length === 0) return;
  await trx
    .insertInto("journalLineDimension")
    .values(
      dimensions.map((dimension) => ({
        journalLineId: reversingLineId.get(dimension.journalLineId)!,
        dimensionId: dimension.dimensionId,
        valueId: dimension.valueId,
        companyId: args.companyId
      }))
    )
    .execute();
}

type Enums = Database["public"]["Enums"];

/** The lease terms a payment row is cut from. */
export type LeasePaymentCutTerms = {
  commencementDate: string;
  /** Null is open-ended: pass `through`. */
  endDate: string | null;
  /** A row due before it was paid outside Carbon: it is Skipped. */
  invoiceFromDate: string;
  paymentFrequency: Enums["leasePaymentFrequency"];
  paymentTiming: Enums["rentalBillingTiming"];
  annualEscalationPercent: number;
};

/** The leased asset (`leaseLine`) whose rows are cut. */
export type LeasePaymentCutAsset = {
  id: string;
  /** The payment at commencement. */
  paymentAmount: number;
  purchaseOptionAmount: number | null;
  purchaseOptionReasonablyCertain: boolean;
};

export type CutLeasePaymentRow = LeasePaymentRowInput & {
  leaseLineId: string;
  status: Extract<Enums["leasePaymentStatus"], "Pending" | "Skipped">;
};

/**
 * One asset's payment rows, cut from the COMMENCEMENT so the escalation steps
 * up on its anniversaries and a lease from the 29th–31st keeps its clamped
 * months (`generateLeasePayments`: a short last period prorated by days; the
 * purchase option on the end date, only when it is reasonably certain). A row
 * due before `invoiceFromDate` was paid outside Carbon and is `Skipped`; a row
 * of 0 is never cut.
 *
 * - `through` — an open-ended lease: the last date a period may start on
 *   (`openEndedLeaseHorizon`).
 * - `after` — only the periods that start after it (the rows an open-ended
 *   lease already has end there, edited or not).
 * - `from` — Modify: only the rows from lease month `month` on, where the
 *   asset pays `paymentAtStart` (`remainingLeasePayments`, the math the
 *   Modify preview shares): its commencement payment is derived from it,
 *   and a period that started before the month (the frequency changed) is
 *   cut down to its days from there.
 *
 * Returns the commencement payment the rows are cut at, which Modify stores
 * on the asset.
 */
export function cutLeasePaymentRows(args: {
  lease: LeasePaymentCutTerms;
  asset: LeasePaymentCutAsset;
  decimals: number;
  through?: string;
  after?: string | null;
  from?: { month: number; paymentAtStart: number };
}): { commencementPayment: number; rows: CutLeasePaymentRow[] } {
  const { lease, asset, decimals, from } = args;
  const purchaseOptionAmount = asset.purchaseOptionReasonablyCertain
    ? (asset.purchaseOptionAmount ?? 0)
    : 0;
  let cut: { commencementPayment: number; rows: LeasePaymentRowInput[] };
  if (from) {
    if (!lease.endDate) {
      throw new Error("Only a lease with an end date is cut from a month");
    }
    cut = remainingLeasePayments({
      commencementDate: lease.commencementDate,
      fromMonth: from.month,
      endDate: lease.endDate,
      paymentAtStart: from.paymentAtStart,
      frequency: lease.paymentFrequency,
      timing: lease.paymentTiming,
      annualEscalationPercent: lease.annualEscalationPercent,
      purchaseOptionAmount,
      decimals
    });
  } else {
    cut = {
      commencementPayment: asset.paymentAmount,
      rows: generateLeasePayments({
        commencementDate: lease.commencementDate,
        endDate: lease.endDate,
        through: args.through,
        paymentAmount: asset.paymentAmount,
        frequency: lease.paymentFrequency,
        timing: lease.paymentTiming,
        annualEscalationPercent: lease.annualEscalationPercent,
        purchaseOptionAmount,
        decimals
      })
    };
  }

  const rows = cut.rows
    .filter(
      (row) => row.amount > 0 && (!args.after || row.periodStart > args.after)
    )
    .map((row): CutLeasePaymentRow => ({
      ...row,
      leaseLineId: asset.id,
      status: row.dueDate < lease.invoiceFromDate ? "Skipped" : "Pending"
    }));

  return { commencementPayment: round(cut.commencementPayment), rows };
}
/**
 * The account an entered cost is credited to: where that value was booked
 * when it was spent (an expense this year, Retained Earnings for an earlier
 * one). Any active posting account of the company group.
 */
export async function getOffsetAccount(
  db: Kysely<DB>,
  companyId: string,
  accountId: string | null | undefined
): Promise<{ id: string; type: AccountType }> {
  if (!accountId) {
    throw new ValidationError({
      message: "Choose the account the cost was booked to when it was spent"
    });
  }
  const account = await db
    .selectFrom("account")
    .innerJoin("company", "company.companyGroupId", "account.companyGroupId")
    .select(["account.id", "account.class"])
    .where("account.id", "=", accountId)
    .where("company.id", "=", companyId)
    .where("account.active", "=", true)
    .where("account.isGroup", "=", false)
    .executeTakeFirst();
  if (!account || !isAccountClass(account.class)) {
    throw new ValidationError({
      message: "The offset account must be an active posting account"
    });
  }
  // The credit is signed by the account's own class (Retained Earnings is
  // Equity), not as the inventory account it replaces.
  return { id: account.id, type: accountTypeFromClass(account.class) };
}
type PartyDimension = { id: string; entityType: string };

/** The company group's active party dimensions, for `partyDimensionValuesFrom`. */
export function loadPartyDimensions(
  trx: Transaction<KyselyDatabase>,
  companyGroupId: string,
  entityTypes: ("CustomerType" | "Customer" | "SupplierType" | "Supplier")[] = [
    "CustomerType",
    "Customer",
    "SupplierType",
    "Supplier"
  ]
): Promise<PartyDimension[]> {
  return trx
    .selectFrom("dimension")
    .select(["id", "entityType"])
    .where("companyGroupId", "=", companyGroupId)
    .where("active", "=", true)
    .where("entityType", "in", entityTypes)
    .execute();
}

/** `partyDimensionValues` over dimensions already read. */
export function partyDimensionValuesFrom(
  dimensions: PartyDimension[],
  args: { isAR: boolean; partyId: string; typeId: string | null }
): { dimensionId: string; valueId: string }[] {
  const { isAR, partyId, typeId } = args;
  const partyType = isAR ? "Customer" : "Supplier";
  return dimensions
    .filter((dimension) =>
      isAR
        ? dimension.entityType === "CustomerType" ||
          dimension.entityType === "Customer"
        : dimension.entityType === "SupplierType" ||
          dimension.entityType === "Supplier"
    )
    .flatMap((dimension) => {
      const valueId = dimension.entityType === partyType ? partyId : typeId;
      return valueId ? [{ dimensionId: dimension.id, valueId }] : [];
    });
}

/**
 * The party dimensions of a payment or memo journal: Customer and
 * CustomerType for a customer, Supplier and SupplierType for a supplier.
 * Every line of the journal carries each of them.
 */
export async function partyDimensionValues(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyGroupId: string;
    isAR: boolean;
    partyId: string;
    typeId: string | null;
  }
): Promise<{ dimensionId: string; valueId: string }[]> {
  const { companyGroupId, isAR } = args;
  const dimensions = await loadPartyDimensions(
    trx,
    companyGroupId,
    isAR ? ["CustomerType", "Customer"] : ["SupplierType", "Supplier"]
  );
  return partyDimensionValuesFrom(dimensions, args);
}
type ItemLedgerInsert = Database["public"]["Tables"]["itemLedger"]["Insert"];

type CostLedgerInsert = Database["public"]["Tables"]["costLedger"]["Insert"];

type JournalLineInsert = Database["public"]["Tables"]["journalLine"]["Insert"];

type JournalLineDimensionInsert =
  Database["public"]["Tables"]["journalLineDimension"]["Insert"];

type ItemLedgerDocumentType =
  Database["public"]["Enums"]["itemLedgerDocumentType"];

type JournalLineDocumentType =
  Database["public"]["Enums"]["journalLineDocumentType"];

/**
 * itemLedgerDocumentType values that also exist on journalLineDocumentType.
 * The journal line falls back to 'Inventory Adjustment' for ledger documentType
 * values the journal enum doesn't carry (e.g. 'Sales Invoice', 'Direct
 * Transfer', 'Posted Assembly') — inserting those would fail the enum cast.
 */
export const JOURNAL_LINE_SAFE_DOCUMENT_TYPES: ReadonlySet<string> = new Set([
  "Sales Shipment",
  "Purchase Receipt",
  "Purchase Invoice",
  "Transfer Shipment",
  "Job Consumption",
  "Job Receipt",
  "Batch Split",
  "Maintenance Consumption",
  "Inventory Count",
  "Non-Conformance",
  "Inbound Inspection",
  "Scrap",
  "Asset Transfer",
  "Project Issue",
  "Project Transfer",
  "Service Job Consumption"
]);

export function toJournalLineDocumentType(
  documentType: ItemLedgerDocumentType | null | undefined
): JournalLineDocumentType {
  return (
    documentType && JOURNAL_LINE_SAFE_DOCUMENT_TYPES.has(documentType)
      ? documentType
      : "Inventory Adjustment"
  ) as JournalLineDocumentType;
}

/**
 * The item ledger row for a movement — the stock movement itself, written
 * before anything that references it. `quantity` is SIGNED (positive for an
 * increase, negative for a decrease) and is the only field with arithmetic on
 * it. Every caller goes through here so a column added to the movement lands
 * on the single-record path and the bulk importer at once.
 */
export function buildItemLedgerRow(args: {
  postingDate: string;
  entryType: Database["public"]["Enums"]["itemLedgerType"];
  documentType?: ItemLedgerDocumentType | null;
  documentId?: string | null;
  // The document line the movement belongs to, when the reader needs it.
  documentLineId?: string | null;
  correctionOfItemLedgerId?: string | null;
  itemId: string;
  locationId: string | null;
  storageUnitId: string | null;
  trackedEntityId: string | null;
  quantity: number;
  comment?: string | null;
  scrapReasonId?: string | null;
  // The stock stripe: a project id, or null for common stock.
  projectId?: string | null;
  companyId: string;
  createdBy: string;
}): ItemLedgerInsert {
  return {
    postingDate: args.postingDate,
    entryType: args.entryType,
    documentType: args.documentType ?? null,
    documentId: args.documentId ?? null,
    documentLineId: args.documentLineId ?? null,
    correctionOfItemLedgerId: args.correctionOfItemLedgerId ?? null,
    itemId: args.itemId,
    locationId: args.locationId,
    storageUnitId: args.storageUnitId,
    trackedEntityId: args.trackedEntityId,
    quantity: round(args.quantity),
    comment: args.comment ?? null,
    scrapReasonId: args.scrapReasonId ?? null,
    projectId: args.projectId ?? null,
    companyId: args.companyId,
    createdBy: args.createdBy
  };
}

/**
 * One cost-ledger row for a movement. `quantity` and `cost` are SIGNED —
 * negative for a decrease (the relief of carrying value), positive for an
 * increase. A decrease leaves nothing to consume later, so its layer opens
 * with remainingQuantity 0; an increase opens a layer for its full quantity.
 */
export function buildCostLedgerRow(args: {
  entryType: Database["public"]["Enums"]["itemLedgerType"];
  documentType?: ItemLedgerDocumentType | null;
  documentId: string;
  itemId: string;
  quantity: number;
  cost: number;
  postingDate: string;
  // A serial unit's own layer (specific identification); null for FIFO/LIFO.
  trackedEntityId?: string | null;
  // The stock stripe: a project id, or null for common stock.
  projectId?: string | null;
  companyId: string;
}): CostLedgerInsert {
  const quantity = round(args.quantity);
  return {
    itemLedgerType: args.entryType,
    costLedgerType: "Direct Cost",
    adjustment: false,
    documentType: args.documentType ?? null,
    documentId: args.documentId,
    itemId: args.itemId,
    quantity,
    cost: round(args.cost),
    remainingQuantity: quantity > 0 ? quantity : 0,
    postingDate: args.postingDate,
    trackedEntityId: args.trackedEntityId ?? null,
    projectId: args.projectId ?? null,
    companyId: args.companyId
  };
}

/**
 * The balanced pair for a movement that carries value: the inventory account
 * against the offset (variance / scrap) account. `cost` and `quantity` are
 * ABSOLUTE; `isGain` picks which side each account takes.
 */
export function buildAdjustmentJournalLines(args: {
  journalId: string;
  documentId: string;
  documentType?: ItemLedgerDocumentType | null;
  journalLineReference: string;
  isGain: boolean;
  cost: number;
  quantity: number;
  replenishmentSystem:
    | Database["public"]["Enums"]["itemReplenishmentSystem"]
    | null;
  accountDefaults: {
    rawMaterialsAccount: string;
    finishedGoodsAccount: string;
    inventoryAdjustmentVarianceAccount: string;
  };
  offsetAccount?: string | null;
  // The offset account's type, which signs its line. An expense (the variance
  // or scrap account) unless the caller offsets elsewhere, such as Goods
  // Received Not Invoiced (a liability) when a receipt is reversed.
  offsetAccountType?: AccountType;
  offsetDescription?: string;
  companyId: string;
}): [JournalLineInsert, JournalLineInsert] {
  const inventoryAccount = resolveInventoryAccount(
    args.replenishmentSystem,
    args.accountDefaults
  );
  const documentType = toJournalLineDocumentType(args.documentType);
  const quantity = round(args.quantity);
  const shared = {
    journalId: args.journalId,
    quantity,
    documentType,
    documentId: args.documentId,
    journalLineReference: args.journalLineReference,
    companyId: args.companyId
  };
  return [
    {
      ...shared,
      accountId: inventoryAccount.account,
      description: inventoryAccount.description,
      amount: round(
        args.isGain ? debit("asset", args.cost) : credit("asset", args.cost)
      )
    },
    {
      ...shared,
      accountId:
        args.offsetAccount ??
        args.accountDefaults.inventoryAdjustmentVarianceAccount,
      description: args.offsetDescription ?? "Inventory Adjustment",
      amount: round(
        args.isGain
          ? credit(args.offsetAccountType ?? "expense", args.cost)
          : debit(args.offsetAccountType ?? "expense", args.cost)
      )
    }
  ];
}

/**
 * Dimension tags (post-shipment precedent): every line of the entry gets the
 * movement's Item / ItemPostingGroup / Location, for whichever dimensions are
 * active on the company group, plus any caller-supplied extras.
 */
export function buildJournalLineDimensions(args: {
  journalLineIds: string[];
  dimensions: Record<string, string>;
  itemId: string;
  itemPostingGroupId?: string | null;
  locationId: string | null;
  extraDimensions?: Array<{ entityType: string; valueId: string }>;
  companyId: string;
}): JournalLineDimensionInsert[] {
  const dimensionValues: Array<[string, string | null | undefined]> = [
    ["Item", args.itemId],
    ["ItemPostingGroup", args.itemPostingGroupId],
    ["Location", args.locationId],
    ...(args.extraDimensions ?? []).map(
      (d) => [d.entityType, d.valueId] as [string, string]
    )
  ];
  return args.journalLineIds.flatMap((journalLineId) =>
    dimensionValues
      .filter(([entityType, valueId]) => args.dimensions[entityType] && valueId)
      .map(([entityType, valueId]) => ({
        journalLineId,
        dimensionId: args.dimensions[entityType]!,
        valueId: valueId as string,
        companyId: args.companyId
      }))
  );
}

export interface PlannedIncrease {
  /** The layer's unit cost, as `computeCurrentUnitCost` would return it. */
  unitCost: number;
  /** quantity × unitCost, unrounded — `buildCostLedgerRow` rounds it. */
  cost: number;
}

/**
 * Successive increases for ONE item, in the order they will be written.
 *
 * Booking them one at a time re-reads the item's open cost layers before every
 * row, so row n+1 sees the layer row n just wrote. This replays that read in
 * memory from a SINGLE starting snapshot, which is what lets the caller write
 * the whole file in a few statements instead of a query per row.
 *
 * Why the replay and not one hoisted unit cost per item:
 *
 * - Standard and Average ignore the layers entirely (`computeCurrentUnitCost`
 *   returns standardCost / itemCost.unitCost), so every row of an item gets
 *   the same unit cost. The replay reproduces that for free.
 * - FIFO and LIFO take the remaining-quantity-weighted average of the open
 *   layers. Adding a layer of quantity q at exactly that average u contributes
 *   value q·u against quantity q, so the average is unchanged: (V + q·u) /
 *   (R + q) = (u·R + q·u) / (R + q) = u. In EXACT arithmetic the cost is
 *   therefore hoistable. It is not hoistable as written, because the layer is
 *   stored as round(q·u, 5) (`buildCostLedgerRow`): row n+1 reads the rounded
 *   cost back and divides by q, so the average drifts by up to half a unit of
 *   the 5th decimal per row — and the drift is scaled up by the next row's
 *   quantity. A 1-unit row at 1/3 stores 0.33333; a following 1000-unit row
 *   then books 333.33, not 333.33333. Replaying the rounded layer keeps the
 *   batch path byte-identical to the per-row path instead of "close".
 * - The fallback branch (no open layers → itemCost.unitCost) is covered by the
 *   same replay: the first row opens a layer at that fallback cost, and every
 *   later row averages over it.
 *
 * Rows whose quantity rounds to 0 open no layer the next row can see (the
 * open-layer query filters remainingQuantity > 0), so they are skipped here
 * exactly as the query would skip them.
 */
export function planIncreaseUnitCosts(
  itemCost: AdjustmentItemCost,
  openLayers: OpenCostLayer[],
  quantities: number[]
): PlannedIncrease[] {
  const layers = [...openLayers];
  return quantities.map((quantity) => {
    const unitCost = computeCurrentUnitCost(itemCost, layers);
    // Build the layer through the same builder the caller will insert with,
    // and read the stored values back off it — the replay must see what the
    // database would have handed the next row, not a second derivation of it.
    // Only quantity / remainingQuantity / cost are read, so the identity
    // fields are placeholders.
    const row = buildCostLedgerRow({
      entryType: "Positive Adjmt.",
      documentType: null,
      documentId: "",
      itemId: "",
      quantity,
      cost: quantity * unitCost,
      postingDate: "",
      companyId: ""
    });
    if ((row.remainingQuantity ?? 0) > 0) {
      // New layers carry no applied adjustment children.
      layers.push({
        quantity: row.quantity as number,
        remainingQuantity: row.remainingQuantity as number,
        cost: row.cost as number,
        appliedChildCost: 0
      });
    }
    return { unitCost, cost: quantity * unitCost };
  });
}

/**
 * Whether a movement carries value at all — `bookAdjustment`'s early return:
 * a Non-Inventory item or a zero-quantity movement books the ledger row alone,
 * with no cost layer and no journal.
 */
export function carriesAdjustmentValue(
  quantity: number,
  itemTrackingType: string | null
): boolean {
  return quantity !== 0 && itemTrackingType !== "Non-Inventory";
}

export interface StockRowPlanInput {
  itemId: string;
  quantity: number;
  itemTrackingType: string | null;
}

export interface StockRowPlan {
  /** false ⇒ ledger row only: no cost layer, no journal line. */
  carriesValue: boolean;
  /** The layer's cost, unrounded; 0 when the row carries no value. */
  cost: number;
  /** Whether this row contributes a journal line pair. */
  postsJournal: boolean;
}

/**
 * The whole-file plan the bulk opening-stock importer writes from, one entry
 * per source row in source order.
 *
 * This is the batching itself, kept pure and away from the transaction: group
 * the valued rows by item, replay each item's cost layers once
 * (`planIncreaseUnitCosts`), scatter the per-item costs back onto the rows
 * they came from, and decide which rows post to the GL. `bookAdjustment` makes
 * the same three decisions one movement at a time; getting the scatter or the
 * journal filter wrong here is what would put a wrong cost on every row, so it
 * is a function with a test rather than a loop inside a transaction.
 */
export function planStockRows(args: {
  rows: StockRowPlanInput[];
  itemCosts: ReadonlyMap<string, AdjustmentItemCost>;
  openLayersByItem: ReadonlyMap<string, OpenCostLayer[]>;
}): StockRowPlan[] {
  const plans: StockRowPlan[] = args.rows.map((row) => ({
    carriesValue: carriesAdjustmentValue(row.quantity, row.itemTrackingType),
    cost: 0,
    postsJournal: false
  }));

  const rowIndexesByItem = new Map<string, number[]>();
  args.rows.forEach((row, rowIndex) => {
    if (!plans[rowIndex]!.carriesValue) return;
    const indexes = rowIndexesByItem.get(row.itemId) ?? [];
    indexes.push(rowIndex);
    rowIndexesByItem.set(row.itemId, indexes);
  });

  for (const [itemId, rowIndexes] of rowIndexesByItem) {
    const itemCost = args.itemCosts.get(itemId);
    if (!itemCost) {
      throw new Error(`No item cost for item ${itemId}`);
    }
    const increases = planIncreaseUnitCosts(
      itemCost,
      args.openLayersByItem.get(itemId) ?? [],
      rowIndexes.map((rowIndex) => args.rows[rowIndex]!.quantity)
    );
    rowIndexes.forEach((rowIndex, n) => {
      const cost = increases[n]!.cost;
      plans[rowIndex]!.cost = cost;
      // A zero-value movement posts no journal — `bookAdjustment`'s
      // `!accounting || cost === 0` guard, per row.
      plans[rowIndex]!.postsJournal = cost !== 0;
    });
  }

  return plans;
}
export interface AdjustmentItemCost {
  costingMethod: Database["public"]["Enums"]["itemCostingMethod"];
  unitCost: number | null;
  standardCost: number | null;
}

export interface OpenCostLayer {
  quantity: number;
  remainingQuantity: number;
  cost: number;
  appliedChildCost: number;
}

/**
 * Current carrying unit cost for a POSITIVE adjustment's new layer / journal
 * value. Mirrors the valuation RPC's carrying CTE: FIFO/LIFO use the
 * weighted-average effective cost of open layers (including applied
 * invoice-vs-receipt children); Average/Standard come straight from itemCost.
 */
export function computeCurrentUnitCost(
  itemCost: AdjustmentItemCost,
  openLayers: OpenCostLayer[]
): number {
  switch (itemCost.costingMethod) {
    case "Standard":
      return Number(itemCost.standardCost ?? 0);
    case "Average":
      return Number(itemCost.unitCost ?? 0);
    case "FIFO":
    case "LIFO": {
      let remaining = 0;
      let value = 0;
      for (const layer of openLayers) {
        const quantity = Number(layer.quantity);
        const layerRemaining = Number(layer.remainingQuantity);
        if (quantity <= 0 || layerRemaining <= 0) continue;
        const effectiveUnitCost =
          (Number(layer.cost) + Number(layer.appliedChildCost)) / quantity;
        remaining += layerRemaining;
        value += layerRemaining * effectiveUnitCost;
      }
      if (remaining <= 0) return Number(itemCost.unitCost ?? 0);
      return value / remaining;
    }
    default:
      return Number(itemCost.unitCost ?? 0);
  }
}

/**
 * An Average item's unit cost after `quantity` units worth `value` come in
 * (or go out, both negative) at a cost of their own: a receipt, a voided
 * receipt, an invoice's write-up (`quantity` 0). The same moving average
 * complete_job_to_inventory keeps, so on-hand × unit cost stays what the
 * journals booked. With nothing left on hand the cost stays as it was.
 * Negative on-hand (shipped before it was received) blends in as zero: those
 * units hold no stock to average with, so a receipt into them takes its own
 * cost rather than a skewed, possibly negative, one.
 */
export function movingAverageUnitCost({
  onHand,
  unitCost,
  quantity,
  value
}: {
  onHand: number;
  unitCost: number;
  quantity: number;
  value: number;
}): number {
  const held = Math.max(onHand, 0);
  const after = held + quantity;
  if (after <= EPSILON) return unitCost;
  return (held * unitCost + value) / after;
}

/** Units and value a posting moves at their own cost, per item. */
export type AverageCostChange = {
  itemId: string;
  quantity: number;
  value: number;
};

/**
 * Folds `changes` into the unit cost of every Average item among them
 * (`movingAverageUnitCost`); other costing methods are left alone. Call it
 * BEFORE the posting inserts its own item ledger rows: on-hand is read as it
 * stood before them. Locks the cost rows, so two postings of one item
 * average in turn.
 */
export async function applyAverageCostChanges(
  trx: Kysely<DB>,
  { companyId, changes }: { companyId: string; changes: AverageCostChange[] }
): Promise<void> {
  const byItem = new Map<string, { quantity: number; value: number }>();
  for (const change of changes) {
    const total = byItem.get(change.itemId) ?? { quantity: 0, value: 0 };
    total.quantity += change.quantity;
    total.value += change.value;
    byItem.set(change.itemId, total);
  }
  if (byItem.size === 0) return;

  const averageCosts = await trx
    .selectFrom("itemCost")
    .select(["itemId", "unitCost"])
    .where("companyId", "=", companyId)
    .where("itemId", "in", [...byItem.keys()])
    .where("costingMethod", "=", "Average")
    .orderBy("itemId")
    .forUpdate()
    .execute();
  if (averageCosts.length === 0) return;

  const onHand = await trx
    .selectFrom("itemLedger")
    .select((eb) => ["itemId", eb.fn.sum<number>("quantity").as("quantity")])
    .where("companyId", "=", companyId)
    .where(
      "itemId",
      "in",
      averageCosts.map((row) => row.itemId)
    )
    .groupBy("itemId")
    .execute();
  const onHandByItem = new Map(
    onHand.map((row) => [row.itemId, Number(row.quantity ?? 0)])
  );

  const updates = averageCosts.flatMap((row) => {
    const unitCost = Number(row.unitCost ?? 0);
    const change = byItem.get(row.itemId)!;
    const next = round(
      movingAverageUnitCost({
        onHand: onHandByItem.get(row.itemId) ?? 0,
        unitCost,
        quantity: change.quantity,
        value: change.value
      })
    );
    return equals(next, unitCost) ? [] : [{ itemId: row.itemId, next }];
  });
  if (updates.length === 0) return;

  await trx
    .updateTable("itemCost")
    .set({
      unitCost: sql<number>`CASE "itemId" ${sql.join(
        updates.map(
          ({ itemId, next }) => sql`WHEN ${itemId} THEN ${next}::numeric`
        ),
        sql` `
      )} END`
    })
    .where("companyId", "=", companyId)
    .where(
      "itemId",
      "in",
      updates.map((update) => update.itemId)
    )
    .execute();
}
export interface BookAdjustmentArgs {
  ledger: {
    postingDate: string; // yyyy-MM-dd
    itemId: string;
    // SIGNED delta: > 0 for Positive Adjmt., < 0 for Negative Adjmt.
    quantity: number;
    locationId: string | null;
    storageUnitId: string | null;
    trackedEntityId: string | null;
    entryType: "Positive Adjmt." | "Negative Adjmt.";
    // itemLedgerDocumentType — manual adjustments stay NULL (ledger rows keep
    // today's shape; 'Inventory Adjustment' exists only on journalLineDocumentType).
    // Non-Conformance / Inbound Inspection tag NCR-disposition & inspection-reject
    // write-offs (these also flow to the journal line's documentType). The full
    // enum is accepted because stock-movement corrections copy the ORIGINAL
    // movement's documentType so document-scoped movement views keep including
    // the fix.
    documentType?: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
    documentId?: string | null;
    // The document line: an NCR's restore names the disposition row it
    // restores for, so Put Away can tell Use As Is stock from Rework stock.
    documentLineId?: string | null;
    correctionOfItemLedgerId?: string | null;
    comment?: string | null;
    // Reason for scrap/unscrap movements (documentType 'Scrap'); NULL for
    // every other adjustment. MES production scrap keeps its reason on
    // productionQuantity.scrapReasonId.
    scrapReasonId?: string | null;
    // The stock stripe the movement creates or draws: a project id, or
    // null / undefined for common stock. Its cost layers use the same stripe.
    projectId?: string | null;
    companyId: string;
    createdBy: string;
  };
  item: {
    itemTrackingType: string | null;
    replenishmentSystem:
      | Database["public"]["Enums"]["itemReplenishmentSystem"]
      | null;
    itemPostingGroupId?: string | null;
  };
  itemCost: AdjustmentItemCost;
  // null ⇒ no journal: ledger + cost layers only (asset transfers and rental
  // returns value the movement inside a journal of their own)
  accounting: {
    // Provisional before the company's accounting cutover, Posted after it
    // (journalPostingStatus). A Provisional journal has no accounting period.
    postingStatus: AutomaticJournalStatus;
    accountingPeriodId: string | null;
    accountDefaults: {
      rawMaterialsAccount: string;
      finishedGoodsAccount: string;
      inventoryAdjustmentVarianceAccount: string;
    };
    // Offset (non-inventory) side of the balanced pair. Defaults to
    // inventoryAdjustmentVarianceAccount; NCR-disposition / inspection-reject
    // write-offs pass the company's scrapAccount so cost of quality is separable
    // on the P&L.
    offsetAccount?: string | null;
    // The offset account's type (signs its line); expense by default.
    offsetAccountType?: AccountType;
    offsetDescription?: string;
    // journal.sourceType for a header this call creates (default
    // 'Inventory Adjustment'). Ignored when getJournalId supplies a shared journal.
    sourceType?: Database["public"]["Enums"]["journalEntrySourceType"];
    description: string;
    userId: string;
    // active dimensions for the company group, entityType → dimension id
    // (Item / ItemPostingGroup / Location are consulted) — journal lines get
    // journalLineDimension tags for whichever are configured
    dimensions?: Record<string, string>;
    // Additional journalLineDimension tags beyond Item/ItemPostingGroup/
    // Location (ScrapReason / WorkCenter / Employee for scrap postings).
    // entityType must be a dimensionEntityType value present in `dimensions`;
    // valueId is the referenced entity id (polymorphic, no FK).
    extraDimensions?: Array<{ entityType: string; valueId: string }>;
    // When set, lines append to this shared journal instead of the core
    // creating one journal per movement — inventory counts post ONE journal
    // per count with a line pair per variance. Lazy (called only when a
    // movement writes a pair: one with value, or any outbound one) so a run
    // of zero-cost increases never creates an empty journal.
    getJournalId?: () => Promise<string>;
  } | null;
  // storage-unit-transfer legs move stock between bins without changing its
  // value: ledger row only — no cost layers, no journal
  skipValuation?: boolean;
  // Book an INCREASE's new cost layer at this unit cost instead of
  // computeCurrentUnitCost — Unscrap reverses at the original scrapped cost
  // (Oracle Return-from-Scrap precedent). Ignored for decreases, which always
  // relieve via calculateCOGS.
  fixedUnitCost?: number;
}

export interface BookAdjustmentResult {
  itemLedgerId: string;
  journalId: string | null;
  // The journal line on the offset account (the project account for a
  // Project Issue), or null when no journal was written. A projectLedger row
  // stores it so the revenue run can find the account it charged.
  offsetJournalLineId: string | null;
  // The journal line on the inventory account, or null with no journal. A
  // Charge at receipt relocation row points at it.
  inventoryJournalLineId: string | null;
  cost: number;
}

export interface CreateAdjustmentJournalArgs {
  companyId: string;
  // null for a Provisional journal: it has no accounting period
  accountingPeriodId: string | null;
  status: AutomaticJournalStatus;
  description: string;
  postingDate: string;
  userId: string;
  sourceType?: Database["public"]["Enums"]["journalEntrySourceType"];
}

/**
 * One journal header for adjustment postings ('Inventory Adjustment' source,
 * Provisional before the accounting cutover, Posted after it). Manual adjustments create one per movement; inventory
 * counts share ONE journal per count post via accounting.getJournalId.
 */
export async function createAdjustmentJournal(
  trx: Transaction<DB>,
  args: CreateAdjustmentJournalArgs
): Promise<string> {
  const journalEntryId = await getNextSequence(
    trx,
    "journalEntry",
    args.companyId
  );
  const journal = await trx
    .insertInto("journal")
    .values({
      journalEntryId,
      accountingPeriodId: args.accountingPeriodId,
      description: args.description,
      postingDate: args.postingDate,
      companyId: args.companyId,
      sourceType: args.sourceType ?? "Inventory Adjustment",
      status: args.status,
      postedAt: datetime.timestamp(),
      postedBy: args.userId,
      createdBy: args.userId
    })
    .returning(["id"])
    .executeTakeFirstOrThrow();
  return journal.id;
}

// The open cost layers an INCREASE values itself against, per item. Same
// filters as calculateCOGS so both sides of the math agree: positive
// remaining quantity, not an adjustment child, and not a 'Purchase Order'
// planning artifact. Applied adjustment children (invoice-vs-receipt price
// corrections) are folded into each layer's `appliedChildCost`.
//
// Takes a LIST of items so the bulk importer reads every item it is about to
// post in a couple of queries instead of two per row. `bookAdjustment` passes
// one.
const CHILD_LAYER_CHUNK_SIZE = 500;

export async function loadOpenCostLayers(
  trx: Transaction<DB>,
  args: { itemIds: string[]; companyId: string }
): Promise<Map<string, OpenCostLayer[]>> {
  const byItem = new Map<string, OpenCostLayer[]>();
  if (args.itemIds.length === 0) return byItem;

  const openLayers = await trx
    .selectFrom("costLedger")
    .select(["id", "itemId", "quantity", "remainingQuantity", "cost"])
    .where("itemId", "in", args.itemIds)
    .where("companyId", "=", args.companyId)
    .where("remainingQuantity", ">", 0)
    .where("adjustment", "=", false)
    .where("appliesToCostLedgerId", "is", null)
    .where((eb) =>
      eb.or([
        eb("documentType", "is", null),
        eb("documentType", "!=", "Purchase Order")
      ])
    )
    .execute();
  if (openLayers.length === 0) return byItem;

  // The child lookup is chunked over the LAYER ids, not the item ids: open
  // layers are receipts not yet consumed, so their count is data-dependent and
  // unbounded. The bulk importer reaches here with every referenced item's
  // layers at once, and a single `in (...)` over them would exceed Postgres'
  // 65535 bind parameters on a large file against well-stocked items.
  const appliedChildCostByLayer = new Map<string, number>();
  const layerIds = openLayers.map((layer) => layer.id);
  for (let i = 0; i < layerIds.length; i += CHILD_LAYER_CHUNK_SIZE) {
    const children = await trx
      .selectFrom("costLedger")
      .select(["appliesToCostLedgerId", "cost"])
      .where(
        "appliesToCostLedgerId",
        "in",
        layerIds.slice(i, i + CHILD_LAYER_CHUNK_SIZE)
      )
      .where("companyId", "=", args.companyId)
      .execute();
    for (const child of children) {
      const key = child.appliesToCostLedgerId as string;
      appliedChildCostByLayer.set(
        key,
        (appliedChildCostByLayer.get(key) ?? 0) + Number(child.cost)
      );
    }
  }

  for (const layer of openLayers) {
    const itemId = layer.itemId as string;
    const list = byItem.get(itemId) ?? [];
    list.push({
      quantity: Number(layer.quantity),
      remainingQuantity: Number(layer.remainingQuantity),
      cost: Number(layer.cost),
      appliedChildCost: appliedChildCostByLayer.get(layer.id) ?? 0
    });
    byItem.set(itemId, list);
  }
  return byItem;
}

/**
 * Book one adjustment movement inside the caller's transaction: the item
 * ledger row, then its valuation (`valueMovement`). Tracked-entity mutations
 * are the caller's responsibility.
 */
export async function bookAdjustment(
  trx: Transaction<DB>,
  args: BookAdjustmentArgs
): Promise<BookAdjustmentResult> {
  const { ledger, item, itemCost, accounting, skipValuation } = args;

  const inserted = await trx
    .insertInto("itemLedger")
    .values(
      buildItemLedgerRow({
        postingDate: ledger.postingDate,
        entryType: ledger.entryType,
        documentType: ledger.documentType,
        documentId: ledger.documentId,
        documentLineId: ledger.documentLineId,
        correctionOfItemLedgerId: ledger.correctionOfItemLedgerId,
        itemId: ledger.itemId,
        locationId: ledger.locationId,
        storageUnitId: ledger.storageUnitId,
        trackedEntityId: ledger.trackedEntityId,
        quantity: ledger.quantity,
        comment: ledger.comment,
        scrapReasonId: ledger.scrapReasonId,
        projectId: ledger.projectId,
        companyId: ledger.companyId,
        createdBy: ledger.createdBy
      })
    )
    .returning(["id"])
    .executeTakeFirstOrThrow();

  if (skipValuation) {
    return {
      itemLedgerId: inserted.id,
      journalId: null,
      offsetJournalLineId: null,
      inventoryJournalLineId: null,
      cost: 0
    };
  }

  const { journalId, offsetJournalLineId, inventoryJournalLineId, cost } =
    await valueMovement(trx, {
      movement: {
        postingDate: ledger.postingDate,
        itemId: ledger.itemId,
        quantity: ledger.quantity,
        locationId: ledger.locationId,
        entryType: ledger.entryType,
        documentType: ledger.documentType,
        documentId: ledger.documentId ?? inserted.id,
        trackedEntityId: ledger.trackedEntityId,
        projectId: ledger.projectId,
        companyId: ledger.companyId
      },
      item,
      itemCost,
      accounting,
      fixedUnitCost: args.fixedUnitCost
    });

  return {
    itemLedgerId: inserted.id,
    journalId,
    offsetJournalLineId,
    inventoryJournalLineId,
    cost
  };
}

export interface ValueMovementArgs {
  movement: {
    postingDate: string; // yyyy-MM-dd
    itemId: string;
    // SIGNED: < 0 relieves cost layers, > 0 opens one
    quantity: number;
    locationId: string | null;
    entryType: Database["public"]["Enums"]["itemLedgerType"];
    documentType?: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
    // costLedger.documentId and journalLine.documentId
    documentId: string;
    // The moved unit or batch; only a serial unit's is used for costing.
    trackedEntityId?: string | null;
    // The stock stripe: a project id, or null / undefined for common stock.
    projectId?: string | null;
    companyId: string;
  };
  item: BookAdjustmentArgs["item"];
  itemCost: AdjustmentItemCost;
  accounting: BookAdjustmentArgs["accounting"];
  fixedUnitCost?: number;
}

/**
 * Value a stock movement whose item ledger row the caller has already written:
 * cost-layer maintenance (consume via calculateCOGS on decreases, open a layer
 * at current cost — or `fixedUnitCost` — on increases) and, when the caller
 * passes `accounting`, a balanced journal of the inventory account against
 * the offset account: for every decrease, and for an increase with value. `bookAdjustment` is this plus the ledger
 * row; maintenance consumption calls it directly because its ledger rows are
 * written alongside tracked-entity splits.
 */
export async function valueMovement(
  trx: Transaction<DB>,
  args: ValueMovementArgs
): Promise<{
  journalId: string | null;
  offsetJournalLineId: string | null;
  inventoryJournalLineId: string | null;
  cost: number;
}> {
  const { movement, item, itemCost, accounting } = args;
  const { companyId, documentId } = movement;

  if (!carriesAdjustmentValue(movement.quantity, item.itemTrackingType)) {
    return {
      journalId: null,
      offsetJournalLineId: null,
      inventoryJournalLineId: null,
      cost: 0
    };
  }

  const absQuantity = Math.abs(movement.quantity);
  // A serial unit's movement is costed by specific identification: an
  // increase books a layer that belongs to the unit, and a decrease relieves
  // that layer first (calculateCOGS / cost-layer-order.ts). A batch entity is
  // split and re-pointed as it moves, so its layers stay FIFO / LIFO.
  const serialId =
    item.itemTrackingType === "Serial"
      ? (movement.trackedEntityId ?? null)
      : null;
  let cost = 0;

  if (movement.quantity < 0) {
    // Decrease: relieve carrying value exactly as shipments do — consume
    // layers (FIFO/LIFO) / current cost (Average/Standard).
    const cogs = await calculateCOGS(trx, {
      itemId: movement.itemId,
      quantity: absQuantity,
      companyId,
      trackedEntityIds: serialId ? [serialId] : [],
      projectId: movement.projectId ?? null
    });
    cost = cogs.totalCost;

    await trx
      .insertInto("costLedger")
      .values(
        buildCostLedgerRow({
          entryType: movement.entryType,
          documentType: movement.documentType,
          documentId,
          itemId: movement.itemId,
          quantity: -absQuantity,
          cost: -cogs.totalCost,
          postingDate: movement.postingDate,
          trackedEntityId: serialId,
          projectId: movement.projectId ?? null,
          companyId
        })
      )
      .execute();
  } else if (args.fixedUnitCost != null) {
    // Increase at a caller-fixed unit cost: Unscrap restores stock at the
    // ORIGINAL scrapped cost so a scrap→unscrap round trip nets zero P&L.
    cost = absQuantity * args.fixedUnitCost;

    await trx
      .insertInto("costLedger")
      .values(
        buildCostLedgerRow({
          entryType: movement.entryType,
          documentType: movement.documentType,
          documentId,
          itemId: movement.itemId,
          quantity: absQuantity,
          cost,
          postingDate: movement.postingDate,
          trackedEntityId: serialId,
          projectId: movement.projectId ?? null,
          companyId
        })
      )
      .execute();
  } else {
    // Increase: create a layer at the item's current carrying cost.
    const openLayers = await loadOpenCostLayers(trx, {
      itemIds: [movement.itemId],
      companyId
    });
    const unitCost = computeCurrentUnitCost(
      itemCost,
      openLayers.get(movement.itemId) ?? []
    );
    cost = absQuantity * unitCost;

    await trx
      .insertInto("costLedger")
      .values(
        buildCostLedgerRow({
          entryType: movement.entryType,
          documentType: movement.documentType,
          documentId,
          itemId: movement.itemId,
          quantity: absQuantity,
          cost,
          postingDate: movement.postingDate,
          trackedEntityId: serialId,
          projectId: movement.projectId ?? null,
          companyId
        })
      )
      .execute();
  }

  // An inbound movement at no value posts no journal (nothing to tie out).
  // An outbound one always writes its pair, at zero too: every outbound cost
  // row carries a pair, because the accounting enable's re-cost may give it
  // a cost and adjusts the pair it finds. With no pair, and another journal
  // of the document that day, neither the legacy backfill (which skips a
  // document-day that has a journal) nor the re-cost could book the cost.
  if (!accounting || (cost === 0 && movement.quantity > 0)) {
    return {
      journalId: null,
      offsetJournalLineId: null,
      inventoryJournalLineId: null,
      cost
    };
  }

  const journalId = accounting.getJournalId
    ? await accounting.getJournalId()
    : await createAdjustmentJournal(trx, {
        companyId,
        accountingPeriodId: accounting.accountingPeriodId,
        status: accounting.postingStatus,
        description: accounting.description,
        postingDate: movement.postingDate,
        userId: accounting.userId,
        sourceType: accounting.sourceType
      });

  const [inventoryLine, offsetLine] = buildAdjustmentJournalLines({
    journalId,
    documentId,
    documentType: movement.documentType,
    journalLineReference: nanoid(),
    isGain: movement.quantity > 0,
    cost,
    quantity: absQuantity,
    replenishmentSystem: item.replenishmentSystem,
    accountDefaults: accounting.accountDefaults,
    offsetAccount: accounting.offsetAccount,
    offsetAccountType: accounting.offsetAccountType,
    offsetDescription: accounting.offsetDescription,
    companyId
  });
  const journalLines = await trx
    .insertInto("journalLine")
    .values([inventoryLine, offsetLine])
    .returning(["id"])
    .execute();

  const journalLineDimensionInserts = buildJournalLineDimensions({
    journalLineIds: journalLines.map((line) => line.id),
    dimensions: accounting.dimensions ?? {},
    itemId: movement.itemId,
    itemPostingGroupId: item.itemPostingGroupId,
    locationId: movement.locationId,
    extraDimensions: accounting.extraDimensions,
    companyId
  });
  if (journalLineDimensionInserts.length > 0) {
    await trx
      .insertInto("journalLineDimension")
      .values(journalLineDimensionInserts)
      .execute();
  }

  return {
    journalId,
    // Inserted in the order [inventoryLine, offsetLine].
    offsetJournalLineId: journalLines[1]?.id ?? null,
    inventoryJournalLineId: journalLines[0]?.id ?? null,
    cost
  };
}
type PostableTable =
  | "receipt"
  | "shipment"
  | "purchaseInvoice"
  | "salesInvoice";

/** Call BEFORE the posting function's `try`: its failure handler resets the
 *  document to Draft, which must not happen to one that is already posted. */
export async function assertPostable(
  db: Kysely<KyselyDatabase>,
  table: PostableTable,
  id: string,
  companyId: string
): Promise<void> {
  const document = await db
    .selectFrom(table)
    .select(["status"])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (document && !["Draft", "Pending"].includes(document.status ?? "")) {
    throw new ConflictError({
      message: `Cannot post: it is already ${document.status}`
    });
  }
}

/**
 * The first statement of a posting's transaction. The claim and
 * `assertPostable` let a second post of a Pending document through; it waits
 * here until the first commits, then sees it posted and refuses.
 */
export async function lockPostable(
  trx: Transaction<KyselyDatabase>,
  table: PostableTable,
  id: string,
  companyId: string
): Promise<void> {
  const document = await trx
    .selectFrom(table)
    .select(["status"])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (document && !["Draft", "Pending"].includes(document.status ?? "")) {
    throw new ConflictError({
      message: `Cannot post: it is already ${document.status}`
    });
  }
}
/**
 * Manual accounting work (recognition runs here) runs only after the
 * company's accounting cutover: before it, journals are Provisional and count
 * nowhere. The ERP service functions refuse the same work with the same
 * message.
 */
export const ACCOUNTING_NOT_STARTED =
  "Set up accounting before you post journals, runs or period closes.";

export async function assertAccountingCutover(
  db: Kysely<KyselyDatabase> | Transaction<KyselyDatabase>,
  companyId: string
) {
  if (!(await readAccountingCutoverDate(db, companyId))) {
    throw new ValidationError({ message: ACCOUNTING_NOT_STARTED });
  }
}
type AccountDefaults = Database["public"]["Tables"]["accountDefault"]["Row"];

/**
 * The optional defaults a sales invoice line may stand in for, with the class
 * each one must have. A stand-in line is signed for that class, so the enable
 * can re-point it without changing its amount.
 */
export const STAND_IN_CLASS = {
  leaseRevenueAccount: "Revenue",
  netInvestmentInLeasesAccount: "Asset",
  salesShippingRevenueAccount: "Revenue"
} as const satisfies Partial<Record<OptionalDefaultRole, string>>;

export type StandInRole = keyof typeof STAND_IN_CLASS;

/** The prefix of a placeholder id. Never an account id: those come from id('…'). */
export const STAND_IN_PREFIX = "stand-in:";

/** The stand-in bookkeeping of one sales invoice posting. */
export function salesInvoiceStandIns(
  defaults: Pick<AccountDefaults, StandInRole | "retainedEarningsAccount">,
  postingStatus: AutomaticJournalStatus
) {
  const roles = new Map<string, StandInRole>();

  /** The account a line takes for `role`: the default when it is set; a
   *  placeholder before the cutover; null after it. */
  const defaultId = (role: StandInRole): string | null => {
    if (defaults[role]) return defaults[role];
    if (postingStatus === "Posted") return null;
    const resolved = resolveDefaultAccount(defaults, role, postingStatus);
    if (!resolved.accountDefaultRole) return resolved.accountId;
    const placeholder = `${STAND_IN_PREFIX}${role}`;
    roles.set(placeholder, role);
    return placeholder;
  };

  const isPlaceholder = (id: string) => roles.has(id);

  /** The account id a row stores: Retained Earnings for a placeholder. */
  const storedAccountId = (id: string) =>
    roles.has(id) ? defaults.retainedEarningsAccount : id;

  /** A journal line as stored: a placeholder becomes Retained Earnings and
   *  the line names the default it stands in for. */
  const storedLine = <T extends { accountId?: string | null }>(line: T) =>
    line.accountId && roles.has(line.accountId)
      ? {
          ...line,
          accountId: defaults.retainedEarningsAccount,
          accountDefaultRole: roles.get(line.accountId)!
        }
      : line;

  /** One account per placeholder, of the class its default must have. */
  const placeholderAccounts = (companyGroupId: string): SalesPostingAccount[] =>
    [...roles].map(([placeholder, role]) => ({
      id: placeholder,
      class: STAND_IN_CLASS[role],
      active: true,
      isGroup: false,
      companyGroupId
    }));

  return {
    defaultId,
    isPlaceholder,
    storedAccountId,
    storedLine,
    placeholderAccounts
  };
}
// What ONE serial unit would leave stock at right now, without consuming
// anything: the same arithmetic calculateCOGS runs for a quantity of one —
// Standard at the standard cost, Average at the unit cost, FIFO / LIFO from
// the unit's own layer first (cost-layer-order.ts), then the unstamped layers,
// each with its price-correction children, falling back to the item's unit
// cost when no layer is left. Pure, so a whole item's units are valued from
// one read of its layers.

export type UnitCostLayer = {
  id: string;
  trackedEntityId: string | null;
  quantity: number;
  cost: number;
  remainingQuantity: number;
};

export type UnitCostChild = {
  quantity: number;
  cost: number;
  remainingQuantity: number;
};

export type UnitCostBasis = {
  costingMethod: Database["public"]["Enums"]["itemCostingMethod"];
  unitCost: number | null;
  standardCost: number | null;
};

export function serialUnitCost(args: {
  itemCost: UnitCostBasis;
  // Open layers already in FIFO / LIFO order, as calculateCOGS reads them.
  layers: UnitCostLayer[];
  // Open price-correction children per layer id, oldest first.
  childrenByLayer: ReadonlyMap<string, UnitCostChild[]>;
  trackedEntityId: string;
}): number {
  const { itemCost } = args;
  switch (itemCost.costingMethod) {
    case "Standard":
      return Number(itemCost.standardCost ?? 0);
    case "Average":
      return Number(itemCost.unitCost ?? 0);
    case "FIFO":
    case "LIFO": {
      let remaining = 1;
      let total = 0;
      const ordered = orderLayersForConsumption(args.layers, [
        args.trackedEntityId
      ]);
      for (const layer of ordered) {
        if (remaining <= 0) break;
        const layerRemaining = Number(layer.remainingQuantity);
        if (layerRemaining <= 0) continue;
        const layerUnitCost =
          Number(layer.quantity) > 0
            ? Number(layer.cost) / Number(layer.quantity)
            : 0;
        const taken = Math.min(remaining, layerRemaining);
        total += taken * layerUnitCost;
        remaining -= taken;

        let unapplied = taken;
        for (const child of args.childrenByLayer.get(layer.id) ?? []) {
          if (unapplied <= 0) break;
          const childRemaining = Number(child.remainingQuantity);
          const perUnitBump =
            Number(child.quantity) > 0
              ? Number(child.cost) / Number(child.quantity)
              : 0;
          const applied = Math.min(childRemaining, unapplied);
          total += applied * perUnitBump;
          unapplied -= applied;
        }
      }
      if (remaining > 0) total += remaining * Number(itemCost.unitCost ?? 0);
      return total;
    }
    default:
      throw new Error(`Unsupported costing method: ${itemCost.costingMethod}`);
  }
}
export async function getStorageUnitId(
  trx: Transaction<DB>,
  {
    companyId,
    itemId,
    locationId,
    storageUnitId,
    stripes = [null],
    allowFullestBin = true
  }: {
    companyId: string;
    itemId: string;
    locationId: string;
    storageUnitId?: string;
    // The stripes the demand may draw; common stock by default.
    stripes?: readonly StockStripe[];
    /** False under strict backflush: the fullest bin is a guess, not a choice. */
    allowFullestBin?: boolean;
  }
): Promise<string | undefined> {
  if (storageUnitId) return storageUnitId;

  const defaultStorageUnitId = await getNettableDefaultStorageUnitId(
    trx,
    itemId,
    locationId,
    companyId
  );
  if (defaultStorageUnitId) return defaultStorageUnitId;
  if (!allowFullestBin) return undefined;

  const storageUnitWithHighestQuantity =
    await getStorageUnitWithHighestQuantity(trx, {
      companyId,
      itemId,
      locationId,
      stripes
    });

  return storageUnitWithHighestQuantity?.storageUnitId ?? undefined;
}

/**
 * The item's pick method default bin at the location, when it is nettable.
 * Material is consumed from it, and stock in a non-nettable unit (quarantine)
 * is never consumed unless someone names that bin on the material.
 */
export async function getNettableDefaultStorageUnitId(
  trx: Transaction<DB>,
  itemId: string,
  locationId: string,
  companyId: string
): Promise<string | null> {
  const pickMethod = await trx
    .selectFrom("pickMethod")
    .innerJoin("storageUnit", (join) =>
      join
        .onRef("storageUnit.id", "=", "pickMethod.defaultStorageUnitId")
        .onRef("storageUnit.companyId", "=", "pickMethod.companyId")
    )
    .where("pickMethod.itemId", "=", itemId)
    .where("pickMethod.locationId", "=", locationId)
    .where("pickMethod.companyId", "=", companyId)
    .where("storageUnit.effectiveNettable", "=", true)
    .select("pickMethod.defaultStorageUnitId")
    .executeTakeFirst();

  return pickMethod?.defaultStorageUnitId ?? null;
}

/**
 * Where each tracked entity holds stock, and how much, per location (see
 * `resolveTrackedEntityBins`: `null` is the unassigned bin). The lookup returns
 * `undefined` for an entity with no positive bin at that location.
 */
export async function getTrackedEntityBins(
  db: Kysely<DB>,
  args: { trackedEntityIds: string[]; locationIds: string[]; companyId: string }
): Promise<
  (trackedEntityId: string, locationId: string) => TrackedEntityBin | undefined
> {
  if (args.trackedEntityIds.length === 0 || args.locationIds.length === 0) {
    return () => undefined;
  }

  const rows = await db
    .selectFrom("itemLedger")
    .where("trackedEntityId", "in", args.trackedEntityIds)
    .where("locationId", "in", args.locationIds)
    .where("companyId", "=", args.companyId)
    .select(["trackedEntityId", "locationId", "storageUnitId", "quantity"])
    .execute();

  const binsByLocation = new Map<string, Map<string, TrackedEntityBin>>();
  for (const locationId of args.locationIds) {
    binsByLocation.set(
      locationId,
      resolveTrackedEntityBins(rows.filter((r) => r.locationId === locationId))
    );
  }
  return (trackedEntityId, locationId) =>
    binsByLocation.get(locationId)?.get(trackedEntityId);
}

/** A tracked entity's on-hand in one bin; `null` is the unassigned bin. */
export async function getTrackedEntityOnHandInBin(
  trx: Transaction<DB>,
  args: {
    trackedEntityId: string;
    locationId: string;
    storageUnitId: string | null;
    companyId: string;
  }
): Promise<number> {
  const row = await trx
    .selectFrom("itemLedger")
    .where("trackedEntityId", "=", args.trackedEntityId)
    .where("locationId", "=", args.locationId)
    .where("storageUnitId", "is not distinct from", args.storageUnitId)
    .where("companyId", "=", args.companyId)
    .select((eb) => eb.fn.sum<number>("quantity").as("onHand"))
    .executeTakeFirst();
  return Number(row?.onHand ?? 0);
}

/**
 * The nettable storage unit holding the most of an item at a location, within
 * the stripes a demand may draw (stock-stripes.ts): the guess a consumption
 * (issue, backflush, maintenance) or a new job material falls back to when no
 * bin was chosen. A non-nettable unit (quarantine) is never guessed, so its
 * stock is only consumed when someone names it. The first stripe that holds
 * stock in any bin wins, so a project demand prefers its project's stock;
 * within a stripe, the bin with the highest quantity wins. Returns the bin and
 * its stripe, or null when no nettable bin of those stripes holds stock.
 */
export async function getStorageUnitWithHighestQuantity(
  trx: Transaction<DB>,
  {
    companyId,
    itemId,
    locationId,
    stripes
  }: {
    companyId: string;
    itemId: string;
    locationId: string;
    stripes: readonly StockStripe[];
  }
): Promise<{ storageUnitId: string; projectId: StockStripe } | null> {
  const bins = await trx
    .selectFrom("itemLedger")
    .innerJoin("storageUnit", "storageUnit.id", "itemLedger.storageUnitId")
    .where("itemLedger.itemId", "=", itemId)
    .where("itemLedger.locationId", "=", locationId)
    .where("itemLedger.companyId", "=", companyId)
    .where("storageUnit.companyId", "=", companyId)
    .where("storageUnit.effectiveNettable", "=", true)
    .where((eb) => itemLedgerInStripes(eb, stripes))
    .groupBy(["itemLedger.storageUnitId", "itemLedger.projectId"])
    .select([
      "itemLedger.storageUnitId",
      "itemLedger.projectId",
      (eb) => eb.fn.sum("itemLedger.quantity").as("totalQuantity")
    ])
    .having((eb) => eb.fn.sum("itemLedger.quantity"), ">", 0)
    .orderBy("totalQuantity", "desc")
    .execute();

  for (const stripe of stripes) {
    const bin = bins.find((row) => (row.projectId ?? null) === stripe);
    if (bin?.storageUnitId) {
      return { storageUnitId: bin.storageUnitId, projectId: stripe };
    }
  }
  return null;
}

/**
 * Locks each (location, item) in key-hash order, as SQL
 * `backflush_job_materials` does, so two draws cannot plan from the same
 * on-hand. Read the bins after this.
 */
export async function lockUntrackedDraws(
  db: Kysely<DB>,
  args: { companyId: string; locationId: string; itemIds: string[] }
): Promise<void> {
  const keys = [
    ...new Set(
      args.itemIds.map((itemId) =>
        untrackedDrawLockKey(args.companyId, args.locationId, itemId)
      )
    )
  ];
  if (keys.length === 0) return;
  await sql`SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtextextended(key, 0) AS k FROM unnest(${keys}::text[]) AS key ORDER BY k) AS locks`.execute(
    db
  );
}

/** Each order line table, its order, and the counters documents post into it. */
const ORDER_LINE_COUNTERS = {
  purchaseOrderLine: {
    order: "purchaseOrder",
    orderId: "purchaseOrderId",
    counters: [
      "quantityReceived",
      "quantityInvoiced",
      "quantityShipped",
      "receivedComplete",
      "invoicedComplete"
    ]
  },
  salesOrderLine: {
    order: "salesOrder",
    orderId: "salesOrderId",
    counters: [
      "quantitySent",
      "quantityInvoiced",
      "sentComplete",
      "invoicedComplete"
    ]
  },
  salesReturnOrderLine: {
    order: "salesReturnOrder",
    orderId: "salesReturnOrderId",
    counters: ["quantityReceived", "quantityShipped"]
  },
  purchaseReturnOrderLine: {
    order: "purchaseReturnOrder",
    orderId: "purchaseReturnOrderId",
    counters: ["quantityShipped"]
  },
  warehouseTransferLine: {
    order: "warehouseTransfer",
    orderId: "transferId",
    counters: ["shippedQuantity", "receivedQuantity"]
  }
} as const;

export type OrderLineTable = keyof typeof ORDER_LINE_COUNTERS;

/**
 * Locks the orders of `lineIds`, then the lines, each FOR UPDATE in id order.
 * Every writer of an order line's counters takes these locks first, in this
 * order, so two documents on one line run one after the other and never
 * deadlock. Returns the lines as they read under the lock.
 */
export async function lockOrderLines(
  db: Kysely<DB>,
  table: OrderLineTable,
  companyId: string,
  lineIds: readonly string[]
): Promise<Map<string, Record<string, unknown>>> {
  const ids = [...new Set(lineIds)];
  const locked = new Map<string, Record<string, unknown>>();
  if (ids.length === 0) return locked;
  const { order, orderId } = ORDER_LINE_COUNTERS[table];
  await sql`
    SELECT 1 FROM ${sql.table(order)}
    WHERE "companyId" = ${companyId}
      AND id IN (
        SELECT ${sql.ref(orderId)} FROM ${sql.table(table)}
        WHERE "companyId" = ${companyId} AND id = ANY(${ids}::text[])
      )
    ORDER BY id
    FOR UPDATE
  `.execute(db);
  const { rows } = await sql<Record<string, unknown>>`
    SELECT * FROM ${sql.table(table)}
    WHERE "companyId" = ${companyId} AND id = ANY(${ids}::text[])
    ORDER BY id
    FOR UPDATE
  `.execute(db);
  for (const row of rows) locked.set(row.id as string, row);
  return locked;
}

/**
 * {@link lockOrderLines}, then refuses when a counter of a line in `read`
 * moved since it was read: the document planned its counters, and the
 * journal lines that follow from them, from that read.
 */
export async function lockOrderLinesAsRead(
  db: Kysely<DB>,
  table: OrderLineTable,
  companyId: string,
  read: readonly { id: string }[],
  refusal: string
): Promise<void> {
  const locked = await lockOrderLines(
    db,
    table,
    companyId,
    read.map((line) => line.id)
  );
  const counters: readonly string[] = ORDER_LINE_COUNTERS[table].counters;
  const moved = read.some((line) => {
    const now = locked.get(line.id);
    return counters.some((counter) => {
      const before = (line as Record<string, unknown>)[counter];
      const after = now?.[counter];
      return typeof before === "boolean" || typeof after === "boolean"
        ? Boolean(before) !== Boolean(after)
        : Number(before ?? 0) !== Number(after ?? 0);
    });
  });
  if (moved) throw new ValidationError({ message: refusal });
}

/**
 * Each item's untracked on-hand per bin and stripe at a location. `nettable`:
 * a guess may take from it (active, nettable, not lineside; no storage unit
 * always is).
 *
 * `inspectionHolds`: a unit's stock is net of what open inspection lots hold
 * there (`inspection_held_quantity`; "openLots" leaves out a Partial lot's
 * remainder, as a supplier return does), taken off the common stripe first,
 * and the unit is marked `inspectionHeld`. The hold guard refuses any draw
 * that takes a unit below what its lots hold, so a guess must not count that
 * stock. Every path that guesses a bin passes it; the job backflush, which
 * the SQL backflush mirrors, does not yet.
 */
export async function getUntrackedBinStock(
  trx: Kysely<DB>,
  args: {
    companyId: string;
    itemIds: string[];
    locationId: string;
    stripes: readonly StockStripe[];
    inspectionHolds?: "all" | "openLots";
  }
): Promise<Map<string, BinStock[]>> {
  const bins = new Map<string, BinStock[]>();
  if (args.itemIds.length === 0) return bins;
  const rows = await trx
    .selectFrom("itemLedger")
    .leftJoin("storageUnit", (join) =>
      join
        .onRef("storageUnit.id", "=", "itemLedger.storageUnitId")
        .onRef("storageUnit.companyId", "=", "itemLedger.companyId")
    )
    .select([
      "itemLedger.itemId",
      "itemLedger.storageUnitId",
      "itemLedger.projectId",
      "storageUnit.effectiveNettable",
      "storageUnit.active",
      // A child of a lineside unit is lineside too.
      sql<
        string | null
      >`get_effective_work_center_id(${sql.ref("itemLedger.storageUnitId")})`.as(
        "workCenterId"
      ),
      (eb) => eb.fn.sum("itemLedger.quantity").as("quantity")
    ])
    .where("itemLedger.itemId", "in", args.itemIds)
    .where("itemLedger.locationId", "=", args.locationId)
    .where("itemLedger.companyId", "=", args.companyId)
    .where("itemLedger.trackedEntityId", "is", null)
    .where((eb) => itemLedgerInStripes(eb, args.stripes))
    .groupBy([
      "itemLedger.itemId",
      "itemLedger.storageUnitId",
      "itemLedger.projectId",
      "storageUnit.effectiveNettable",
      "storageUnit.active"
    ])
    .execute();
  for (const row of rows) {
    const list = bins.get(row.itemId) ?? [];
    list.push({
      storageUnitId: row.storageUnitId,
      projectId: row.projectId ?? null,
      nettable:
        row.storageUnitId === null ||
        (row.effectiveNettable === true &&
          row.active === true &&
          !row.workCenterId),
      held:
        row.storageUnitId !== null &&
        row.effectiveNettable === false &&
        row.active === true &&
        !row.workCenterId,
      quantity: Number(row.quantity ?? 0)
    });
    bins.set(row.itemId, list);
  }
  if (args.inspectionHolds) {
    await deductInspectionHolds(trx, {
      companyId: args.companyId,
      bins,
      openLotsOnly: args.inspectionHolds === "openLots"
    });
  }
  return bins;
}

// Takes what open inspection lots hold in each unit off that unit's stock
// (common stripe first), in one read over every (item, unit) with stock.
async function deductInspectionHolds(
  trx: Kysely<DB>,
  args: {
    companyId: string;
    bins: Map<string, BinStock[]>;
    openLotsOnly: boolean;
  }
): Promise<void> {
  const pairs = [...args.bins].flatMap(([itemId, list]) =>
    pluckUnique(
      list.filter((bin) => bin.storageUnitId !== null && bin.quantity > 0),
      (bin) => bin.storageUnitId as string
    ).map((storageUnitId) => ({ itemId, storageUnitId }))
  );
  if (pairs.length === 0) return;
  const { rows } = await sql<{
    itemId: string;
    storageUnitId: string;
    free: number;
  }>`
    SELECT p."itemId", p."storageUnitId",
      public.inspection_untracked_on_hand(${args.companyId}, p."itemId", p."storageUnitId")
        - public.inspection_held_quantity(${args.companyId}, p."itemId", p."storageUnitId", ${args.openLotsOnly}) AS "free"
    FROM unnest(
      ${pairs.map((p) => p.itemId)}::text[],
      ${pairs.map((p) => p.storageUnitId)}::text[]
    ) AS p("itemId", "storageUnitId")
    WHERE public.inspection_held_quantity(${args.companyId}, p."itemId", p."storageUnitId", ${args.openLotsOnly}) > 0
  `.execute(trx);
  for (const row of rows) {
    const unitBins = (args.bins.get(row.itemId) ?? [])
      .filter((bin) => bin.storageUnitId === row.storageUnitId)
      .sort(
        (a, b) =>
          Number((a.projectId ?? null) !== null) -
          Number((b.projectId ?? null) !== null)
      );
    let excess = round(
      unitBins.reduce((sum, bin) => sum + Math.max(0, bin.quantity), 0) -
        Math.max(0, Number(row.free))
    );
    for (const bin of unitBins) {
      bin.inspectionHeld = true;
      if (excess <= 0) continue;
      const take = Math.min(excess, Math.max(0, bin.quantity));
      bin.quantity = round(bin.quantity - take);
      excess = round(excess - take);
    }
  }
}

/**
 * The item's pick method default as a guess may take it: nettable
 * (`getNettableDefaultStorageUnitId`), active and not lineside, the units
 * `getUntrackedBinStock` marks `nettable`. Else null, so the draw takes the
 * bins that hold the stock.
 */
async function getGuessableDefaultStorageUnitId(
  trx: Transaction<DB>,
  args: { companyId: string; locationId: string; itemId: string }
): Promise<string | null> {
  const storageUnitId = await getNettableDefaultStorageUnitId(
    trx,
    args.itemId,
    args.locationId,
    args.companyId
  );
  if (!storageUnitId) return null;
  const unit = await trx
    .selectFrom("storageUnit")
    .select(
      sql<
        string | null
      >`get_effective_work_center_id(${sql.ref("storageUnit.id")})`.as(
        "workCenterId"
      )
    )
    .where("id", "=", storageUnitId)
    .where("companyId", "=", args.companyId)
    .where("active", "=", true)
    .executeTakeFirst();
  return unit && !unit.workCenterId ? storageUnitId : null;
}

/**
 * Where an untracked draw of one item comes from: the bin the caller names,
 * else the item's nettable default, then the other bins that hold the stock,
 * fullest first, stripe by stripe (`planStripedUntrackedDraw`). Quarantine and
 * lineside units are never guessed. Locks the draw before it reads the bins,
 * so two draws never plan from the same on-hand. Every posting that takes
 * untracked stock out with no bin chosen goes through this or
 * `planHeldUntrackedDraw`; never post such a row at a NULL bin by default.
 */
export async function planUntrackedDraw(
  trx: Transaction<DB>,
  args: {
    companyId: string;
    locationId: string;
    itemId: string;
    quantity: number;
    storageUnitId: string | null;
    stripes: readonly StockStripe[];
  }
): Promise<{ draws: StripedBinDraw[]; available: number }> {
  await lockUntrackedDraws(trx, {
    companyId: args.companyId,
    locationId: args.locationId,
    itemIds: [args.itemId]
  });
  const preferredStorageUnitId =
    args.storageUnitId ??
    (await getGuessableDefaultStorageUnitId(trx, {
      companyId: args.companyId,
      locationId: args.locationId,
      itemId: args.itemId
    }));
  const bins =
    (
      await getUntrackedBinStock(trx, {
        companyId: args.companyId,
        itemIds: [args.itemId],
        locationId: args.locationId,
        stripes: args.stripes,
        inspectionHolds: "all"
      })
    ).get(args.itemId) ?? [];
  const draws = keepInspectionHeldStock(
    planStripedUntrackedDraw({
      bins,
      stripes: args.stripes,
      preferredStorageUnitId,
      quantity: args.quantity
    }),
    bins
  );
  // What the plan may draw: nettable bins and no storage unit, and the
  // preferred bin even when it is not nettable.
  const available = round(
    bins
      .filter(
        (bin) =>
          bin.nettable ||
          (bin.storageUnitId !== null &&
            bin.storageUnitId === preferredStorageUnitId)
      )
      .reduce((sum, bin) => sum + Math.max(0, bin.quantity), 0)
  );
  return { draws, available };
}

/**
 * Where a draw of nonconforming or returned untracked stock comes from (an
 * NCR's Scrap or Return to Supplier): the bin the caller names, else held
 * units (quarantine, MRB, rejected) first, then the other bins, fullest first
 * (`planHeldStockDraw`). Locks the draw before it reads the bins.
 */
export async function planHeldUntrackedDraw(
  trx: Transaction<DB>,
  args: {
    companyId: string;
    locationId: string;
    itemId: string;
    quantity: number;
    storageUnitId: string | null;
    stripe: string | null;
  }
): Promise<StripedBinDraw[]> {
  await lockUntrackedDraws(trx, {
    companyId: args.companyId,
    locationId: args.locationId,
    itemIds: [args.itemId]
  });
  const bins =
    (
      await getUntrackedBinStock(trx, {
        companyId: args.companyId,
        itemIds: [args.itemId],
        locationId: args.locationId,
        stripes: [args.stripe],
        inspectionHolds: "all"
      })
    ).get(args.itemId) ?? [];
  return keepInspectionHeldStock(
    planHeldStockDraw({
      bins,
      preferredStorageUnitId: args.storageUnitId,
      quantity: args.quantity
    }).map((draw) => ({ ...draw, projectId: args.stripe })),
    bins
  );
}

/**
 * The bin each untracked shipment line ships from. A bin the order line names
 * is kept, even when short: posting warns about it (`shipmentStockWarnings`),
 * so a user's choice never changes silently. A line with no bin takes one that
 * holds the stock (`chooseSourceBin`). Lines are planned in order, so two lines
 * of one item do not count the same stock. Shipments draw common stock only.
 * With `inspectionHolds`, stock open inspection lots hold is not counted.
 */
export async function shipmentSourceBinChooser(
  db: Kysely<DB>,
  args: {
    companyId: string;
    lines: { itemId: string; locationId: string | null }[];
    inspectionHolds?: "all" | "openLots";
  }
): Promise<
  (line: {
    itemId: string;
    locationId: string | null;
    storageUnitId: string | null;
    quantity: number;
  }) => string | null
> {
  const choose = await lineBinChooser(db, {
    companyId: args.companyId,
    lines: args.lines.map((line) => ({ ...line, stripe: null })),
    inspectionHolds: args.inspectionHolds,
    pick: chooseSourceBin
  });
  return (line) => choose({ ...line, stripe: null });
}

/**
 * The bin each untracked line of a return shipment (Sales or Purchase Return
 * Order) ships from. Returned and rejected stock is set aside in a held unit
 * (quarantine, MRB, rejected), so a line with no bin takes a held unit that
 * holds the stock first, then another bin, fullest first
 * (`chooseHeldStockBin`). A bin the line names is kept. Each line draws one
 * stripe: the stripe its posting draws. Stock open inspection lots hold
 * (`inspectionHolds`: "openLots" for a supplier return, which may ship a
 * Partial lot's remainder) is not counted. Lines are planned in order, so two
 * lines of one item do not count the same stock.
 */
export async function returnShipmentSourceBinChooser(
  db: Kysely<DB>,
  args: {
    companyId: string;
    lines: { itemId: string; locationId: string | null; stripe: StockStripe }[];
    inspectionHolds: "all" | "openLots";
  }
) {
  return lineBinChooser(db, { ...args, pick: chooseHeldStockBin });
}

// The shared body of the line bin choosers: one stock read per location, then
// each line in order, less what earlier lines of the item already took.
async function lineBinChooser(
  db: Kysely<DB>,
  args: {
    companyId: string;
    lines: { itemId: string; locationId: string | null; stripe: StockStripe }[];
    inspectionHolds?: "all" | "openLots";
    pick: (args: {
      bins: readonly BinStock[];
      preferredStorageUnitId: string | null;
      quantity: number;
    }) => string | null;
  }
): Promise<
  (line: {
    itemId: string;
    locationId: string | null;
    stripe: StockStripe;
    storageUnitId: string | null;
    quantity: number;
  }) => string | null
> {
  const locationIds = pluckUnique(
    args.lines.filter((line) => !!line.locationId),
    (line) => line.locationId as string
  );
  // One read per location: getUntrackedBinStock reads one location, and a
  // shipment has one or two.
  const stockByLocation = new Map<string, Map<string, BinStock[]>>();
  for (const locationId of locationIds) {
    const lines = args.lines.filter((line) => line.locationId === locationId);
    stockByLocation.set(
      locationId,
      await getUntrackedBinStock(db, {
        companyId: args.companyId,
        itemIds: pluckUnique(lines, (line) => line.itemId),
        locationId,
        stripes: [...new Set(lines.map((line) => line.stripe ?? null))],
        inspectionHolds: args.inspectionHolds
      })
    );
  }
  const assigned = new Map<string, number>();
  const key = (
    itemId: string,
    locationId: string,
    stripe: StockStripe,
    bin: string | null
  ) => `${locationId}\u0000${itemId}\u0000${stripe ?? ""}\u0000${bin ?? ""}`;

  return (line) => {
    if (!line.locationId) return line.storageUnitId;
    const locationId = line.locationId;
    const stripe = line.stripe ?? null;
    const chosen =
      line.storageUnitId ??
      args.pick({
        bins: (stockByLocation.get(locationId)?.get(line.itemId) ?? [])
          .filter((bin) => (bin.projectId ?? null) === stripe)
          .map((bin) => ({
            ...bin,
            quantity:
              bin.quantity -
              (assigned.get(
                key(line.itemId, locationId, stripe, bin.storageUnitId)
              ) ?? 0)
          })),
        preferredStorageUnitId: null,
        quantity: line.quantity
      });
    const k = key(line.itemId, locationId, stripe, chosen);
    assigned.set(k, (assigned.get(k) ?? 0) + line.quantity);
    return chosen;
  };
}

/**
 * Updates pickMethod.defaultStorageUnitId if this is the only non-null storage unit.
 */
export async function updatePickMethodDefaultStorageUnitIfNeeded(
  trx: Transaction<DB>,
  itemId: string,
  locationId: string | null | undefined,
  storageUnitId: string | null | undefined,
  companyId: string,
  userId: string
): Promise<void> {
  await updatePickMethodDefaultStorageUnits(
    trx,
    [{ itemId, locationId, storageUnitId }],
    companyId,
    userId
  );
}

/**
 * Makes a bin the item's default at its location when the item's ledger at
 * that location names no other bin, for every row in one statement. Call it
 * after the rows' item ledger entries are inserted. A non-nettable
 * (quarantine) bin is never made the default: nobody chose it.
 */
export async function updatePickMethodDefaultStorageUnits(
  trx: Transaction<DB>,
  rows: {
    itemId: string;
    locationId?: string | null;
    storageUnitId?: string | null;
  }[],
  companyId: string,
  userId: string
): Promise<void> {
  const candidates = [
    ...indexByMapped(
      rows.filter((row) => row.storageUnitId && row.locationId),
      (row) => `${row.itemId}:${row.locationId}:${row.storageUnitId}`,
      ({ itemId, locationId, storageUnitId }) => ({
        itemId,
        locationId,
        storageUnitId
      })
    ).values()
  ];
  if (candidates.length === 0) return;
  const now = datetime.timestamp();
  await sql`
    INSERT INTO "pickMethod" ("itemId", "locationId", "defaultStorageUnitId", "companyId", "createdBy", "createdAt")
    SELECT c."itemId", c."locationId", c."storageUnitId", ${companyId}, ${userId}, ${now}
    FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
      AS c("itemId" text, "locationId" text, "storageUnitId" text)
    WHERE (
        SELECT s."effectiveNettable" FROM "storageUnit" s
        WHERE s.id = c."storageUnitId" AND s."companyId" = ${companyId}
      ) IS DISTINCT FROM false
      AND NOT EXISTS (
        SELECT 1 FROM "itemLedger" l
        WHERE l."companyId" = ${companyId}
          AND l."itemId" = c."itemId"
          AND l."locationId" = c."locationId"
          AND l."storageUnitId" IS NOT NULL
          AND l."storageUnitId" <> c."storageUnitId"
      )
    ON CONFLICT ("itemId", "locationId") DO UPDATE SET
      "defaultStorageUnitId" = EXCLUDED."defaultStorageUnitId",
      "updatedBy" = ${userId},
      "updatedAt" = ${now}
  `.execute(trx);
}
export type SupplierPartPriceConverter = {
  /** The currency a supplier part's price is in (NULL = base). */
  currencyOf: (partCurrencyCode: string | null) => string;
  /** A price per purchase unit in the DOCUMENT's currency, in the part's. */
  toPartCurrency: (price: number, partCurrencyCode: string | null) => number;
};

/**
 * Converts prices learned from a purchase document (a supplier quote, order or
 * invoice) into the currency of the supplier part that records them. A part
 * keeps the currency it was set up in; a price in that same currency is copied
 * exactly, any other crosses through base at the document's own rate and the
 * part currency's CURRENT rate. A missing rate raises (`get_exchange_rate`)
 * rather than recording the price at par.
 *
 * A NULL document or part currency is the company base currency. Rates are
 * loaded once, for every part currency the caller will convert into.
 */
export async function getSupplierPartPriceConverter(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  document: { currencyCode: string | null; exchangeRate: number },
  partCurrencyCodes: (string | null)[]
): Promise<SupplierPartPriceConverter> {
  const company = await db
    .selectFrom("company")
    .select("baseCurrencyCode")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  const baseCurrencyCode = company.baseCurrencyCode;

  const currencyOf = (code: string | null) =>
    supplierPartCurrency(code, baseCurrencyCode);
  const from: CurrencyRate = {
    currencyCode: currencyOf(document.currencyCode),
    exchangeRate: document.exchangeRate
  };

  const codes = [
    ...new Set(
      partCurrencyCodes
        .map(currencyOf)
        .filter((code) => code !== from.currencyCode)
    )
  ];

  const rates = new Map<string, number>();
  if (codes.length > 0) {
    const { rows } = await sql<{ code: string; rate: number }>`
      SELECT code, get_exchange_rate(${companyId}, code) AS rate
      FROM unnest(${codes}::text[]) AS code
    `.execute(db);
    for (const row of rows) rates.set(row.code, Number(row.rate));
  }

  return {
    currencyOf,
    toPartCurrency: (price, partCurrencyCode) => {
      const currencyCode = currencyOf(partCurrencyCode);
      return convertUnitPrice(price, from, {
        currencyCode,
        exchangeRate:
          currencyCode === from.currencyCode
            ? from.exchangeRate
            : rates.get(currencyCode)!
      });
    }
  };
}
type JournalLine = Selectable<KyselyDatabase["journalLine"]>;

/**
 * Voids a journal with a negated copy: a new journal dated `date` (in the
 * period `periodMode` resolves for it once the company has a cutover; a
 * Provisional journal has none), each original line negated with its
 * documents, account default role and dimensions. The caller checks the
 * original's provenance and passes its lines. Returns the copy's id.
 *
 * Used by the charge, reimbursement and lease voids.
 */
export async function insertNegatedJournal(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    originalLines: JournalLine[];
    description: string;
    sourceType: Database["public"]["Enums"]["journalEntrySourceType"];
    postingStatus: AutomaticJournalStatus;
    date: string;
    periodMode: "current" | "historical-with-shift";
    postedAt: string;
  }
): Promise<string> {
  const { companyId, userId, originalLines } = args;
  const period =
    args.postingStatus === "Posted"
      ? await resolveAccountingPeriod(
          trx,
          companyId,
          args.date,
          args.periodMode
        )
      : null;
  const reversal = await trx
    .insertInto("journal")
    .values({
      journalEntryId: await getNextSequence(trx, "journalEntry", companyId),
      accountingPeriodId: period?.id ?? null,
      description: args.description,
      postingDate: period?.postingDate ?? args.date,
      companyId,
      sourceType: args.sourceType,
      status: args.postingStatus,
      postedAt: args.postedAt,
      postedBy: userId,
      createdBy: userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (originalLines.length === 0) return reversal.id;

  const reversalLineIds = await allocateJournalLineIds(
    trx,
    originalLines.length
  );
  await trx
    .insertInto("journalLine")
    .values(
      originalLines.map((line, index) => ({
        id: reversalLineIds[index],
        journalId: reversal.id,
        accountId: line.accountId,
        amount: -Number(line.amount),
        quantity: line.quantity,
        description: `VOID: ${line.description ?? ""}`,
        documentType: line.documentType,
        documentId: line.documentId,
        documentLineReference: line.documentLineReference,
        journalLineReference: line.journalLineReference,
        accountDefaultRole: line.accountDefaultRole,
        companyId
      }))
    )
    .execute();

  const dimensions = await trx
    .selectFrom("journalLineDimension")
    .select(["journalLineId", "dimensionId", "valueId"])
    .where("companyId", "=", companyId)
    .where(
      "journalLineId",
      "in",
      originalLines.map((line) => line.id)
    )
    .execute();
  if (dimensions.length > 0) {
    const reversalByOriginal = new Map(
      originalLines.map((line, index) => [line.id, reversalLineIds[index]])
    );
    await trx
      .insertInto("journalLineDimension")
      .values(
        dimensions.map((dimension) => {
          const journalLineId = reversalByOriginal.get(dimension.journalLineId);
          if (!journalLineId) {
            throw new Error("Failed to map a reversed journal line");
          }
          return { ...dimension, journalLineId, companyId };
        })
      )
      .execute();
  }
  return reversal.id;
}
// Record ids in an input come straight from the caller and prove nothing about
// tenancy: a permission check authorizes the CALLER for companyId, not the ids it
// sends. Several of these ids are only ever written as references into the
// caller's own rows (a ledger's locationId, an activity's trackedEntityId), and
// their single-column FKs accept a row from any company, so nothing downstream
// refuses a foreign id. Re-read them under companyId before writing.

type CompanyRecordTable =
  | "inspection"
  | "inspectionSample"
  | "item"
  | "jobOperationStep"
  | "location"
  | "nonConformance"
  | "productionEvent"
  | "project"
  | "purchaseOrder"
  | "scrapReason"
  | "storageUnit"
  | "trackedEntity"
  | "workCenter";

/**
 * Throws `NotFoundError` unless every provided id is a row of `table` in
 * `companyId`. Null / undefined / duplicate ids are ignored, so optional input
 * fields stay optional. One query per call — collect the ids first.
 */
export async function assertCompanyRecords(
  db: Kysely<KyselyDatabase>,
  table: CompanyRecordTable,
  ids: Iterable<string | null | undefined>,
  companyId: string,
  label: string
): Promise<void> {
  const unique = [
    ...new Set([...ids].filter((id): id is string => typeof id === "string"))
  ];
  if (unique.length === 0) return;

  const rows = await db
    .selectFrom(table)
    .select("id")
    .where("id", "in", unique)
    .where("companyId", "=", companyId)
    .execute();

  if (rows.length !== unique.length) {
    throw new NotFoundError({ message: `${label} not found` });
  }
}
export type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";

/** An operator's request to consume or move expired material anyway. */
export type ExpiryOverride = { allowed: boolean; reason: string | null };

/**
 * The company's expired-entity policy (`companySettings.inventoryShelfLife`).
 * `Block` when unset, so the safe behavior is the default.
 */
export async function getExpiredEntityPolicy(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<ExpiredEntityPolicy> {
  const row = await db
    .selectFrom("companySettings")
    .select("inventoryShelfLife")
    .where("id", "=", companyId)
    .executeTakeFirst();
  const settings = row?.inventoryShelfLife as {
    expiredEntityPolicy?: ExpiredEntityPolicy;
  } | null;
  return settings?.expiredEntityPolicy ?? "Block";
}

/** The entities that expired before `today`; an unparseable date never counts. */
export function expiredEntities<E extends { expirationDate: string | null }>(
  entities: E[],
  today: CalendarDate
): E[] {
  return entities.filter(({ expirationDate }) => {
    if (!expirationDate) return false;
    try {
      return parseDate(expirationDate).compare(today) < 0;
    } catch {
      return false;
    }
  });
}

/**
 * What the policy does with expired material: `warn` under `Warn`, `allow`
 * under `BlockWithOverride` when the override carries a reason, else `block`.
 */
export function expiryVerdict(
  policy: ExpiredEntityPolicy,
  override: ExpiryOverride
): "warn" | "allow" | "block" {
  if (policy === "Warn") return "warn";
  if (
    policy === "BlockWithOverride" &&
    override.allowed &&
    (override.reason?.trim().length ?? 0) > 0
  ) {
    return "allow";
  }
  return "block";
}
/**
 * `"attributes" @> {…}`: the containment form the `trackedEntity` GIN index
 * serves. `attributes->>'Key' = value` reads the same rows but cannot use the
 * index, so it walks every tracked entity of the company.
 */
export function attributesContain(values: Record<string, string>) {
  return sql<boolean>`"attributes" @> ${JSON.stringify(values)}::jsonb`;
}
/**
 * The credential a posting's client carries: the service role (the system),
 * an API key (checked against its permissions) or the signed-in user's token
 * (checked against the user's claims, read through that client). Not an
 * `Actor`: the key is not yet authenticated and no claims are read. Never
 * derive it from input.
 */
export type PostingCredential =
  | { type: "system" }
  | { type: "apiKey"; apiKey: string }
  | { type: "user"; client: SupabaseClient<Database> };

/**
 * The client's key decides the caller. A user's token must be `userId`'s,
 * since the permissions are read for that user. Never replace this with a flag
 * the caller passes: /api/v1 fills unknown parameters from the body.
 */
export function postingCredential(
  client: SupabaseClient<Database>,
  userId: string
): PostingCredential {
  const { supabaseKey, headers = {} } = client as unknown as {
    supabaseKey?: string;
    headers?: Record<string, string>;
  };
  const apiKey = headers["carbon-key"];
  if (apiKey) return { type: "apiKey", apiKey };
  if (SUPABASE_SERVICE_ROLE_KEY && supabaseKey === SUPABASE_SERVICE_ROLE_KEY) {
    return { type: "system" };
  }
  if (bearerSubject(headers.Authorization) !== userId) {
    throw new ForbiddenError({
      message: "userId does not match the signed-in user"
    });
  }
  return { type: "user", client };
}

/** The `sub` of a `Bearer` JWT, unverified. The token comes from this
 *  process's own session, or from an MES internal call that forwards it under
 *  its signature (caller mode). Either way the authority is the `userId` that
 *  session or signature vouches for: this only checks that the token names the
 *  same user. */
function bearerSubject(authorization: string | undefined): string | undefined {
  const payload = authorization?.replace(/^Bearer\s+/i, "").split(".")[1];
  if (!payload) return undefined;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).sub;
  } catch {
    return undefined;
  }
}

/** Refuses a caller who does not pass `required` in the company (`admits`). */
export async function authorizePostingCaller(
  handles: Pick<PostingHandles, "db" | "companyId" | "userId">,
  caller: PostingCredential,
  resolved: Requirement | RowsToRead
): Promise<void> {
  await admitPostingCaller(handles, caller, resolved);
}

/** `authorizePostingCaller`, returning what else the caller holds. */
async function admitPostingCaller(
  {
    db,
    companyId,
    userId
  }: Pick<PostingHandles, "db" | "companyId" | "userId">,
  caller: PostingCredential,
  resolved: Requirement | RowsToRead
): Promise<(required: AccessRequirement) => boolean> {
  if (caller.type === "system") return () => true;
  if (resolved === "system") {
    throw new ForbiddenError({
      message: "Only server-side callers may run this"
    });
  }
  // A row rule reads its rows the way the service function gate does.
  const required =
    typeof resolved === "object" && "ids" in resolved
      ? await readRowRequirement(db, companyId, resolved)
      : resolved;
  if (caller.type === "apiKey") {
    const { key, refusal } = await authenticateApiKey(caller.apiKey);
    if (refusal?.status === 429) {
      throw new RateLimitedError({ message: refusal.message });
    }
    if (!key || key.companyId !== companyId) {
      throw new ForbiddenError({
        message: refusal?.message ?? "Invalid API key"
      });
    }
    const actor = { type: "apiKey" as const, permissions: key.permissions };
    return admitOrRefuse(actor, companyId, required);
  }
  const { role, permissions } = await readClaimsFresh(
    caller.client,
    userId,
    companyId
  );
  return admitOrRefuse(userActor({ role, permissions }), companyId, required);
}

/**
 * Throws the refusal naming the pages `actor` lacks for `required`, as
 * `ctx.lacks` gives it; otherwise returns what else `actor` holds.
 */
function admitOrRefuse(
  actor: AccessActor,
  companyId: string,
  required: AccessRequirement
): (other: AccessRequirement) => boolean {
  if (!admits(actor, companyId, required)) {
    const reason = refusalReason(required, actor, companyId);
    const title = "You do not have permission to do this";
    throw reason
      ? new ForbiddenError({ message: reasonText(reason), title, reason })
      : new ForbiddenError({ message: title });
  }
  return (other) => admits(actor, companyId, other);
}

// ---------------------------------------------------------------------------
// Tax codes and the tax ledger, shared by every posting path
// ---------------------------------------------------------------------------

/**
 * The tax of new sales lines, by item, read inside `db` (a transaction sees
 * its own inserts): one decision for the customer and ship-to on `date`
 * (`decideLineTax`, the customer's bare percent included), zeroed for a
 * non-taxable item (`itemTaxDecision`). A code with no rate in force on
 * `date` is refused.
 */
export async function customerLineTaxes(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    customerId: string;
    customerLocationId: string | null;
    date: string;
    itemIds: ReadonlyArray<string | null | undefined>;
  }
): Promise<(itemId: string | null | undefined) => LineTax> {
  const { companyId } = args;
  const itemIds = [...new Set(args.itemIds.filter((id): id is string => !!id))];
  const [customer, customerTax, location, items] = await Promise.all([
    db
      .selectFrom("customer")
      .select("taxPercent")
      .where("companyId", "=", companyId)
      .where("id", "=", args.customerId)
      .executeTakeFirst(),
    db
      .selectFrom("customerTax")
      .select(["taxExempt", "taxExemptionReason", "taxCodeId"])
      .where("companyId", "=", companyId)
      .where("customerId", "=", args.customerId)
      .executeTakeFirst(),
    args.customerLocationId
      ? db
          .selectFrom("customerLocation")
          .select("taxCodeId")
          .where("companyId", "=", companyId)
          .where("id", "=", args.customerLocationId)
          .executeTakeFirst()
      : undefined,
    itemIds.length > 0
      ? db
          .selectFrom("item")
          .select(["id", "taxable"])
          .where("companyId", "=", companyId)
          .where("id", "in", itemIds)
          .execute()
      : []
  ]);
  const locationCodeId = location?.taxCodeId ?? null;
  const partyCodeId = customerTax?.taxCodeId ?? null;
  const codes = await loadTaxCodes(
    db,
    companyId,
    [locationCodeId, partyCodeId],
    null
  );
  const decision = decideLineTax({
    source: "sales",
    taxExempt: customerTax?.taxExempt ?? false,
    taxExemptionReason: customerTax?.taxExemptionReason ?? null,
    itemTaxable: true,
    locationTaxCode: locationCodeId
      ? (codes.get(locationCodeId) ?? null)
      : null,
    partyTaxCode: partyCodeId ? (codes.get(partyCodeId) ?? null) : null,
    fallbackTaxPercent: Number(customer?.taxPercent ?? 0),
    date: args.date
  });
  if (hasNoRateInForce(decision)) {
    throw new ValidationError({ message: noRateInForceMessage(args.date) });
  }
  const taxable = new Map(items.map((item) => [item.id, item.taxable]));
  return (itemId) => {
    const tax = itemTaxDecision(
      decision,
      !itemId || taxable.get(itemId) !== false
    );
    return { taxCodeId: tax.taxCodeId, taxPercent: tax.taxPercent };
  };
}

/**
 * The tax codes `ids` name, each with only the components in force on
 * `date` (YYYY-MM-DD), in two queries. A null `date` keeps every component,
 * for a caller that reads documents of many dates (`taxCodesOn`). Shared by
 * every posting path that splits a line's tax into components. A code of
 * another company, or one that no longer exists, is simply absent from the
 * map.
 */
export async function loadTaxCodes(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  ids: ReadonlyArray<string | null | undefined>,
  date: string | null
): Promise<Map<string, TaxCodeInput>> {
  const taxCodeIds = [...new Set(ids.filter((id): id is string => !!id))];
  if (taxCodeIds.length === 0) return new Map();

  const [codes, components] = await Promise.all([
    db
      .selectFrom("taxCode")
      .select(["id", "calculationType", "taxesShipping"])
      .where("companyId", "=", companyId)
      .where("id", "in", taxCodeIds)
      .execute(),
    db
      .selectFrom("taxCodeComponent")
      .select([
        "id",
        "taxCodeId",
        "name",
        "taxAuthorityId",
        "taxPercent",
        "recoverablePercent",
        "sequence",
        "isCompound",
        "taxReceivedAccountId",
        "taxPaidAccountId",
        "effectiveDate",
        "expirationDate"
      ])
      .where("companyId", "=", companyId)
      .where("taxCodeId", "in", taxCodeIds)
      .execute()
  ]);

  return new Map(
    codes.map((code) => {
      const all = components
        .filter((c) => c.taxCodeId === code.id)
        .map((c) => ({
          id: c.id,
          name: c.name,
          taxAuthorityId: c.taxAuthorityId,
          taxPercent: Number(c.taxPercent),
          recoverablePercent: Number(c.recoverablePercent),
          sequence: c.sequence,
          isCompound: c.isCompound,
          taxReceivedAccountId: c.taxReceivedAccountId,
          taxPaidAccountId: c.taxPaidAccountId,
          effectiveDate: c.effectiveDate,
          expirationDate: c.expirationDate
        }));
      return [
        code.id,
        {
          id: code.id,
          calculationType: code.calculationType,
          taxesShipping: code.taxesShipping,
          components:
            date === null ? all : effectiveComponents({ components: all }, date)
        }
      ];
    })
  );
}

/** Every code of `codes` (loaded with a null date) on `date`. */
export function taxCodesOn(
  codes: ReadonlyMap<string, TaxCodeInput>,
  date: string
): Map<string, TaxCodeInput> {
  return new Map(
    [...codes].map(([id, code]) => [
      id,
      { ...code, components: effectiveComponents(code, date) }
    ])
  );
}

/**
 * `taxCodesOn` for one document of a batch (the cutover backfill, a memo
 * rebuild): refuses, as live posting does, a code the document names with no
 * component in force on its tax point, instead of posting its tax unsplit.
 * `document` names it: "Purchase invoice PI000012".
 */
export function taxCodesInForceOn(
  codes: ReadonlyMap<string, TaxCodeInput>,
  args: {
    taxCodeIds: ReadonlyArray<string | null | undefined>;
    taxPointDate: string;
    document: string;
  }
): Map<string, TaxCodeInput> {
  if (
    taxCodesWithoutComponents(codes, args.taxCodeIds, args.taxPointDate)
      .length > 0
  ) {
    throw new ValidationError({
      message: `${args.document} has a tax code with no component in force on ${args.taxPointDate}, its tax date. Add a component that covers that date, or change the tax code.`
    });
  }
  return taxCodesOn(codes, args.taxPointDate);
}

/**
 * The codes a document's lines name, each with the components in force on
 * the document's tax point: the date its lines' rates were taken on (one per
 * document). Refuses a code with no component in force then, so a coded
 * line never posts its tax unsplit, with no authority, or into cost.
 */
export async function loadTaxCodesInForce(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    taxCodeIds: ReadonlyArray<string | null | undefined>;
    taxPointDate: string;
    /** Names the document in the refusal: "sales invoice", "memo". */
    document: string;
  }
): Promise<Map<string, TaxCodeInput>> {
  const codes = taxCodesOn(
    await loadTaxCodes(db, args.companyId, args.taxCodeIds, null),
    args.taxPointDate
  );
  const missing = taxCodesWithoutComponents(
    codes,
    args.taxCodeIds,
    args.taxPointDate
  );
  if (missing.length > 0) {
    const named = await db
      .selectFrom("taxCode")
      .select("name")
      .where("companyId", "=", args.companyId)
      .where("id", "in", missing)
      .execute();
    const names = named.length
      ? named.map((code) => code.name).join(", ")
      : missing.join(", ");
    throw new ValidationError({
      message: `Tax code ${names} has no component in force on ${args.taxPointDate}, the ${args.document}'s tax date. Add a component that covers that date, or change the line's tax code.`
    });
  }
  return codes;
}

/** A rate as the user reads it: 0.175 -> "17.5%". */
function percentLabel(rate: number | string | null): string {
  return `${round(Number(rate ?? 0) * 100, 4)}%`;
}

/**
 * Refuses a document whose coded line's stored rate is not its code's
 * charged rate on the tax point (`lineRateMismatches`): an order line rated
 * on the order date and invoiced later, or a draft whose date changed after
 * its lines were rated. `taxCodes` holds the lines' codes
 * (`loadTaxCodesInForce`) and `lines` every line of the document, so the
 * refusal can name the line.
 */
export async function refuseLineRateMismatches<
  T extends PositionedLine & {
    taxCodeId: string | null;
    taxPercent: number | string | null;
  }
>(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    lines: ReadonlyArray<T>;
    taxCodes: ReadonlyMap<string, TaxCodeInput>;
    taxPointDate: string;
    /** Names the document in the refusal: "sales invoice". */
    document: string;
  }
): Promise<void> {
  const mismatch = lineRateMismatches(
    args.lines,
    args.taxCodes,
    args.taxPointDate
  )[0];
  if (!mismatch) return;
  const named = await db
    .selectFrom("taxCode")
    .select("name")
    .where("companyId", "=", args.companyId)
    .where("id", "=", mismatch.line.taxCodeId!)
    .executeTakeFirst();
  throw new ValidationError({
    message: `${documentLineLabel(mismatch.line, args.lines)} charges ${percentLabel(mismatch.line.taxPercent)}, but tax code ${named?.name ?? mismatch.line.taxCodeId} is ${percentLabel(mismatch.chargedPercent)} on ${args.taxPointDate}, the ${args.document}'s tax date. Save the line again to take the code's rate on that date. Recalculate taxes replaces every line's code with the customer's default.`
  });
}

type TaxedPurchaseLine = {
  id: string;
  quantity: number;
  unitPrice: number | null;
  shippingCost: number | null;
  taxAmount: number | null;
  taxCodeId: string | null;
};

/** What names a document line to the user: where the document lists it. */
type PositionedLine = {
  id: string;
  /** DOUBLE PRECISION: node-postgres hands it over as a string. */
  sortOrder: number | string;
  /** A timestamp: a string through PostgREST, a `Date` through Kysely. */
  createdAt: string | Date;
  description?: string | null;
};

/** The moment a row was created, for ordering only (an absolute instant). */
function createdInstant(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * "Line 2 (Freight services)": the line's 1-based position among the
 * document's lines in the order the document lists them (sortOrder, then
 * createdAt), and its description when it has one. `lines` must be every
 * line of the document.
 */
function documentLineLabel(
  line: PositionedLine,
  lines: ReadonlyArray<PositionedLine>
): string {
  const ordered = [...lines].sort(
    (a, b) =>
      Number(a.sortOrder) - Number(b.sortOrder) ||
      createdInstant(a.createdAt) - createdInstant(b.createdAt) ||
      a.id.localeCompare(b.id)
  );
  const position = ordered.findIndex((other) => other.id === line.id) + 1;
  const description = line.description?.trim();
  return description ? `Line ${position} (${description})` : `Line ${position}`;
}

/**
 * Each purchase line with its tax split by its code's components (base
 * amounts): the supplier's tax for a Normal code, self-assessed tax for a
 * Reverse Charge code. A line with no code is returned as it is. Shared by
 * the posting and the cutover backfill so both split the same way.
 *
 * Refuses a Reverse Charge line that carries a tax amount: the supplier
 * charges no tax on a reverse charge, so that amount would be paid to the
 * supplier AND self-assessed — the same tax twice. `lines` is every line of
 * one invoice, so the refusal can name the line as the invoice lists it.
 */
export function withPurchaseTax<T extends TaxedPurchaseLine & PositionedLine>(
  lines: ReadonlyArray<T>,
  taxCodes: ReadonlyMap<string, TaxCodeInput>
): Array<T & Pick<PurchasePostingLine, "taxParts" | "selfAssessedParts">> {
  return lines.map((line) => {
    const code = line.taxCodeId ? taxCodes.get(line.taxCodeId) : undefined;
    if (!code || code.components.length === 0) return line;
    if (
      code.calculationType === "Reverse Charge" &&
      !equals(line.taxAmount ?? 0, 0)
    ) {
      throw new ValidationError({
        message: `${documentLineLabel(line, lines)} has a Reverse Charge tax code and a tax amount of ${line.taxAmount}. A supplier charges no tax on a reverse charge, and Carbon self-assesses it when it posts. Clear the line's tax amount.`
      });
    }
    return {
      ...line,
      ...purchaseLineTaxParts({
        base: line.quantity * (line.unitPrice ?? 0) + (line.shippingCost ?? 0),
        taxAmount: line.taxAmount ?? 0,
        code
      })
    };
  });
}

/** The tax-ledger inputs of a posted purchase invoice, from its amounts. */
export function purchaseTaxLedgerLines(
  lines: ReadonlyArray<
    TaxedPurchaseLine & { invoiceLineType: string; taxPercent: number | null }
  >,
  amountsByLineId: ReadonlyMap<string, PurchasePostingAmounts>
): TaxLedgerLine[] {
  return lines
    .filter((line) => line.invoiceLineType !== "Comment")
    .map((line) => {
      const amounts = amountsByLineId.get(line.id);
      const legs = amounts?.taxLegs ?? [];
      const selfAssessed = legs.some((leg) => leg.selfAssessed);
      return {
        documentLineId: line.id,
        taxCodeId: line.taxCodeId,
        taxableBase: (amounts?.nominalBaseCost ?? 0) + (line.shippingCost ?? 0),
        components: legs.map((leg) => leg.part),
        taxPercent: line.taxPercent ?? 0,
        taxAmount: selfAssessed
          ? (amounts?.selfAssessedTaxBase ?? 0)
          : (line.taxAmount ?? 0),
        exempt: null,
        selfAssessed
      };
    });
}

/**
 * The class of each account a purchase posting's tax legs can hit: the Tax
 * Paid and reverse charge defaults and every component's Tax Paid account
 * (`taxAccountClasses` on `buildPurchaseInvoicePostingLines`). One query.
 *
 * Refuses an account that is not in the company's group: the posting would
 * otherwise default its class and post to another company's account.
 */
export async function loadTaxAccountClasses(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    defaults: {
      taxPaidAccount: string | null;
      reverseChargeSalesTaxPayableAccount: string | null;
    };
    taxCodes: ReadonlyMap<string, TaxCodeInput>;
  }
): Promise<Map<string, string>> {
  const ids = [
    args.defaults.taxPaidAccount,
    args.defaults.reverseChargeSalesTaxPayableAccount,
    ...[...args.taxCodes.values()].flatMap((code) =>
      code.components.map((component) => component.taxPaidAccountId)
    )
  ].filter((id): id is string => !!id);
  if (ids.length === 0) return new Map();
  const requested = [...new Set(ids)];
  const rows = await db
    .selectFrom("account")
    .innerJoin("company", "company.companyGroupId", "account.companyGroupId")
    .select(["account.id", "account.class"])
    .where("company.id", "=", args.companyId)
    .where("account.id", "in", requested)
    .execute();
  const found = new Set(rows.map((row) => row.id));
  const foreign = requested.find((id) => !found.has(id));
  if (foreign) {
    throw new ValidationError({
      message: `Tax account ${foreign} is not an account of this company. Choose one of this company's accounts on the tax code or in the account defaults.`
    });
  }
  return new Map(
    rows.flatMap((row) => (row.class ? [[row.id, row.class] as const] : []))
  );
}

export type SalesTaxLedgerSourceLine = SalesPostingAmountsInput & {
  id: string;
  invoiceLineType: string;
  itemId: string | null;
  taxCodeId: string | null;
};

/**
 * The tax-ledger inputs of a posted sales invoice's lines, from the same
 * rounded amounts the journal posts (`roundSalesPostingAmounts`) and the same
 * tax base (`salesTaxableBase`), so the subledger agrees with the journal.
 * An exempt customer or a non-taxable item writes an exempt-base row.
 */
export function salesTaxLedgerLines(args: {
  lines: ReadonlyArray<SalesTaxLedgerSourceLine>;
  headerShipping: ReadonlyMap<string, number>;
  taxCodes: ReadonlyMap<string, TaxCodeInput>;
  nonTaxableItemIds: ReadonlySet<string>;
  exemption: {
    reason: Database["public"]["Enums"]["taxExemptionReason"] | null;
    certificateNumber: string | null;
  } | null;
}): TaxLedgerLine[] {
  return args.lines
    .filter((line) => line.invoiceLineType !== "Comment")
    .map((line) => {
      const code = line.taxCodeId
        ? args.taxCodes.get(line.taxCodeId)
        : undefined;
      // The line's own snapshot of its code's "taxes shipping".
      const postingLine = {
        ...line,
        allocatedHeaderShipping: args.headerShipping.get(line.id) ?? 0,
        taxesShipping: line.taxesShipping ?? false
      };
      const taxableBase = salesTaxableBase(postingLine);
      const taxAmount = roundSalesPostingAmounts(postingLine).salesTaxBase;
      const nonTaxable =
        !!line.itemId && args.nonTaxableItemIds.has(line.itemId);
      const exempt =
        taxAmount === 0 && (args.exemption || nonTaxable)
          ? {
              reason: nonTaxable ? null : (args.exemption?.reason ?? null),
              certificateNumber: nonTaxable
                ? null
                : (args.exemption?.certificateNumber ?? null)
            }
          : null;
      return {
        documentLineId: line.id,
        taxCodeId: line.taxCodeId,
        taxableBase,
        components:
          !exempt && code && code.components.length > 0
            ? splitLineTax({
                base: taxableBase,
                lineTax: taxAmount,
                components: code.components,
                scale: SCALE
              })
            : [],
        taxPercent: line.taxPercent ?? 0,
        taxAmount,
        exempt
      };
    });
}

/**
 * A void's tax-ledger rows: every row the document wrote, negated, on the
 * void's journal and date. The liability report then nets the document to
 * zero. Writes nothing for a document that wrote no rows.
 */
export async function negateDocumentTaxLedger(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    documentType: TaxLedgerRow["documentType"];
    documentId: string;
    journalId: string;
    postingDate: string;
    createdBy: string;
  }
): Promise<void> {
  // Every column, so one added later is carried into the negation too.
  const rows = (
    await trx
      .selectFrom("taxLedger")
      .selectAll()
      .where("companyId", "=", args.companyId)
      .where("documentType", "=", args.documentType)
      .where("documentId", "=", args.documentId)
      .execute()
  ).map(
    ({ id: _id, createdAt: _createdAt, updatedBy: _updatedBy, ...row }) => row
  );
  if (rows.length === 0) return;
  await trx
    .insertInto("taxLedger")
    .values(
      negateTaxLedgerRows(rows as TaxLedgerRow[], {
        journalId: args.journalId,
        postingDate: args.postingDate,
        createdBy: args.createdBy
      })
    )
    .execute();
}

export function designatedApproverId(
  documentType: "documentForceDelete" | "purchaseOrderForceDelete",
  requestIdRef: "forceDeleteRequest.id" | "purchaseOrderForceDeleteRequest.id"
) {
  return sql<
    string | null
  >`(select "approverId" from "approvalRequest" where "documentType" = ${documentType} and "documentId" = ${sql.ref(requestIdRef)} limit 1)`.as(
    "approverId"
  );
}

// Payroll total import

// Payroll totals (Government Contracting 5a): one row per employee and pay
// period, the gross wages and the hours paid, from the payroll system's
// export. The labor distribution report compares them with the timesheets.
// A re-import of the same period updates its row, never adds a second.

type PayrollTotalSummary = {
  inserted: number;
  updated: number;
  errors: Array<{ row: number; reason: string }>;
  skipped: Array<{ row: number; reason: string }>;
};

export type PayrollTotalRow = {
  employeeId: string;
  periodStart: string;
  periodEnd: string;
  grossWages: number;
  hoursPaid: number;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` that is a real calendar date. */
function isCalendarDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  try {
    return parseDate(value).toString() === value;
  } catch {
    return false;
  }
}

/** A money or hours cell: "1,234.50" and "$1,234.50" read as 1234.5. */
function readAmount(value: string | undefined): number | null {
  const text = (value ?? "").trim().replace(/[$,]/g, "");
  if (text === "") return null;
  const amount = Number(text);
  return Number.isFinite(amount) ? amount : null;
}

/**
 * Reads one mapped CSV row. Returns the row, or the reason it is refused.
 * Whether the employee belongs to the company is checked by the caller.
 */
export function readPayrollTotalRow(
  record: Rec
): { row: PayrollTotalRow } | { error: string } {
  const employeeId = (record.employeeId ?? "").trim();
  if (!employeeId) return { error: "Employee is required" };

  const periodStart = (record.periodStart ?? "").trim();
  const periodEnd = (record.periodEnd ?? "").trim();
  if (!isCalendarDate(periodStart)) {
    return { error: "Period Start must be a date as YYYY-MM-DD" };
  }
  if (!isCalendarDate(periodEnd)) {
    return { error: "Period End must be a date as YYYY-MM-DD" };
  }
  if (periodEnd < periodStart) {
    return { error: "Period End is before Period Start" };
  }

  const grossWages = readAmount(record.grossWages);
  if (grossWages === null || grossWages < 0) {
    return { error: "Gross Wages must be a number of 0 or more" };
  }
  const hoursPaid = readAmount(record.hoursPaid);
  if (hoursPaid === null || hoursPaid < 0) {
    return { error: "Hours Paid must be a number of 0 or more" };
  }

  return { row: { employeeId, periodStart, periodEnd, grossWages, hoursPaid } };
}

/**
 * Writes the payroll totals of a file: one `INSERT … ON CONFLICT DO UPDATE`
 * per 500 rows, in one transaction. A row with an unknown employee or bad
 * dates or amounts is a row error and does not stop the file. A second row
 * for the same employee and period is skipped.
 */
export async function importPayrollTotals(
  db: Kysely<KyselyDatabase>,
  args: {
    mappedRecords: Rec[];
    companyId: string;
    userId: string;
    summary: PayrollTotalSummary;
  }
) {
  const { mappedRecords, companyId, userId, summary } = args;

  const read = mappedRecords.map((record) => readPayrollTotalRow(record));
  const employeeIds = [
    ...new Set(
      read.flatMap((result) => ("row" in result ? [result.row.employeeId] : []))
    )
  ];
  const employees =
    employeeIds.length === 0
      ? []
      : await db
          .selectFrom("employee")
          .select("id")
          .where("companyId", "=", companyId)
          .where("id", "in", employeeIds)
          .execute();
  const knownEmployees = new Set(employees.map((employee) => employee.id));

  const accepted: PayrollTotalRow[] = [];
  const firstRowByKey = new Map<string, number>();
  read.forEach((result, index) => {
    if ("error" in result) {
      summary.errors.push({ row: index, reason: result.error });
      return;
    }
    const { row } = result;
    if (!knownEmployees.has(row.employeeId)) {
      summary.errors.push({
        row: index,
        reason: "The employee was not found in this company"
      });
      return;
    }
    const key = `${row.employeeId}|${row.periodStart}|${row.periodEnd}`;
    const first = firstRowByKey.get(key);
    if (first !== undefined) {
      summary.skipped.push({
        row: index,
        reason: `Repeats the employee and period of row ${first + 1}`
      });
      return;
    }
    firstRowByKey.set(key, index);
    accepted.push(row);
  });
  if (accepted.length === 0) return;

  const written = await db.transaction().execute((trx) =>
    inChunks(accepted, (chunk) =>
      trx
        .insertInto("payrollPeriodTotal")
        .values(
          chunk.map((row) => ({
            ...row,
            companyId,
            importedBy: userId
          }))
        )
        .onConflict((oc) =>
          oc
            .columns(["employeeId", "periodStart", "periodEnd", "companyId"])
            .doUpdateSet((eb) => ({
              grossWages: eb.ref("excluded.grossWages"),
              hoursPaid: eb.ref("excluded.hoursPaid"),
              updatedBy: userId,
              updatedAt: sql<string>`now()`
            }))
        )
        // `xmax = 0` on a row the statement inserted, not on one it updated.
        .returning(sql<boolean>`(xmax = 0)`.as("inserted"))
        .execute()
    )
  );
  for (const row of written) {
    if (row.inserted) summary.inserted += 1;
    else summary.updated += 1;
  }
}

// Sort order

// Drag-sort persistence for every child list (document lines, assembly steps,
// change-notice actions). Not a `*.service.ts` on purpose: a generic
// "reorder any table" function must never be scanned into the API/MCP
// manifest — the per-table wrappers in each module's service are the contract.
//
// Kysely bypasses RLS, and the ids come from the request body, so the
// companyId AND parent-document predicates are the only thing stopping a
// request made through one document's route from reordering another
// document's rows. Both are mandatory arguments, not options.

type Row<T extends keyof PublicTables> = PublicTables[T]["Row"];

type SortColumnName = "sortOrder" | "order";
type RequiredColumns = "id" | "companyId" | "updatedBy" | "updatedAt";

/** Columns of `T` holding a text value (ids, foreign keys). */
type TextColumn<T extends keyof PublicTables> = {
  [K in keyof Row<T>]: Row<T>[K] extends string | null ? K : never;
}[keyof Row<T>] &
  string;

/** Tables with an `id` and a `companyId` — anything a parent can be. */
export type TenantTable = {
  [T in keyof PublicTables]: "id" | "companyId" extends keyof Row<T>
    ? T
    : never;
}[keyof PublicTables];

/** Tables a drag-sort can reorder: tenant key, audit columns and a sort column. */
export type SortableTable = {
  [T in keyof PublicTables]: RequiredColumns extends keyof Row<T>
    ? [Extract<keyof Row<T>, SortColumnName>] extends [never]
      ? never
      : T
    : never;
}[keyof PublicTables];

export type SortColumn<T extends SortableTable> = Extract<
  keyof Row<T>,
  SortColumnName
>;

export type ParentColumn<T extends keyof PublicTables> = Exclude<
  TextColumn<T>,
  RequiredColumns | "createdBy"
>;

/**
 * How the rows are tied to the document whose route is reordering them.
 * `id` when the row carries the parent's id itself (`quoteLine.quoteId`);
 * `via` when it is one hop away (`assemblyInstructionStepMaterial.stepId` →
 * `assemblyInstructionStep.assemblyInstructionId`).
 */
export type SortParent<T extends SortableTable, P extends TenantTable> =
  | { column: ParentColumn<T>; id: string }
  | {
      column: ParentColumn<T>;
      via: { table: P; column: ParentColumn<P>; id: string };
    };

export type UpdateSortOrderArgs<
  T extends SortableTable,
  P extends TenantTable = TenantTable
> = {
  table: T;
  column: SortColumn<T>;
  companyId: string;
  userId: string;
  parent: SortParent<T, P>;
  updates: { id: string; sortOrder: number }[];
  /** Runs in the same transaction after the reorder, for rules the new order can break. */
  afterUpdate?: (trx: Transaction<KyselyDatabase>) => Promise<void>;
};

/** The single statement behind `updateSortOrder`. */
function buildSortOrderUpdate<
  T extends SortableTable,
  P extends TenantTable = TenantTable
>(args: UpdateSortOrderArgs<T, P> & { updatedAt: string }) {
  const { table, column, companyId, userId, parent, updates, updatedAt } = args;

  const values = sql.join(
    updates.map(
      ({ id, sortOrder }) => sql`(${id}::text, ${sortOrder}::numeric)`
    )
  );

  const parentPredicate =
    "via" in parent
      ? sql`${sql.ref(`t.${parent.column}`)} IN (SELECT p."id" FROM ${sql.table(parent.via.table)} AS p WHERE ${sql.ref(`p.${parent.via.column}`)} = ${parent.via.id} AND p."companyId" = ${companyId})`
      : sql`${sql.ref(`t.${parent.column}`)} = ${parent.id}`;

  return sql<{
    id: string;
  }>`UPDATE ${sql.table(table)} AS t SET ${sql.ref(column)} = v."sortOrder", "updatedBy" = ${userId}, "updatedAt" = ${updatedAt} FROM (VALUES ${values}) AS v("id", "sortOrder") WHERE t."id" = v."id" AND t."companyId" = ${companyId} AND ${parentPredicate} RETURNING t."id"`;
}

/**
 * Persist a drag-sort in ONE `UPDATE … FROM (VALUES …)`, scoped to the company
 * and the parent document. All-or-nothing: if any id is outside that scope (or
 * missing, or repeated) fewer rows come back than were sent, and the
 * transaction rolls the whole reorder back.
 *
 * Takes the Kysely handle as an argument — never builds one (see AGENTS.md:
 * service files are browser-bundled). Throws; the route try/catches it.
 */
export async function updateSortOrder<
  T extends SortableTable,
  P extends TenantTable = TenantTable
>(db: Kysely<KyselyDatabase>, args: UpdateSortOrderArgs<T, P>) {
  if (args.updates.length === 0) return;

  const parentId = "via" in args.parent ? args.parent.via.id : args.parent.id;
  if (!parentId) throw new Error(`${args.table}: missing parent id`);

  const query = buildSortOrderUpdate({
    ...args,
    updatedAt: datetime.timestamp()
  });

  await db.transaction().execute(async (trx) => {
    const { rows } = await query.execute(trx);
    if (rows.length !== args.updates.length) {
      throw new Error(
        `${args.table}: ${args.updates.length - rows.length} of ${args.updates.length} rows are not on this document`
      );
    }
    await args.afterUpdate?.(trx);
  });
}

// The drag-sort UI posts `updates` as a JSON map of row id → new sort order.
// A value must be a real finite number (or a numeric string): `Number()` turns
// garbage into NaN and "" into 0, and either would be written as a sort order.
const sortOrderValue = z.union([
  z.number(),
  z.string().trim().min(1).pipe(z.coerce.number())
]);
const sortOrderUpdatesValidator = z
  .record(z.string().min(1), sortOrderValue)
  .refine((map) => Object.keys(map).length > 0);

/**
 * Parse a reorder route's `updates` form field. Returns null when it is
 * missing, not JSON, empty, or carries a non-numeric sort order — the route
 * flashes an error instead of writing anything.
 */
export function parseSortOrderUpdates(
  formData: FormData
): { id: string; sortOrder: number }[] | null {
  const raw = formData.get("updates");
  if (typeof raw !== "string" || !raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = sortOrderUpdatesValidator.safeParse(json);
  if (!parsed.success) return null;
  return Object.entries(parsed.data).map(([id, sortOrder]) => ({
    id,
    sortOrder
  }));
}

// The assembly step list also moves steps in and out of sub-assemblies: each
// id maps to a sort order, or to `{ sortOrder, parentStepId }` when its
// sub-assembly changed (`parentStepId: null` = back to the top level).
const stepOrderUpdatesValidator = z
  .record(
    z.string().min(1),
    z.union([
      sortOrderValue,
      z.object({
        sortOrder: sortOrderValue,
        parentStepId: z.string().min(1).nullable()
      })
    ])
  )
  .refine((map) => Object.keys(map).length > 0);

/** `parseSortOrderUpdates` for the assembly step list (see above). */
export function parseStepOrderUpdates(
  formData: FormData
): { id: string; sortOrder: number; parentStepId?: string | null }[] | null {
  const raw = formData.get("updates");
  if (typeof raw !== "string" || !raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = stepOrderUpdatesValidator.safeParse(json);
  if (!parsed.success) return null;
  return Object.entries(parsed.data).map(([id, value]) =>
    typeof value === "number" ? { id, sortOrder: value } : { id, ...value }
  );
}

// Strict backflush

// SQL `backflush_job_materials` mirrors these rules.

const strictBackflushLogger = getLogger("erp", "strict-backflush");

type LedgerInsert = Database["public"]["Tables"]["itemLedger"]["Insert"];

export async function isStrictBackflush(
  db: Kysely<DB>,
  companyId: string
): Promise<boolean> {
  return (await getStrictBackflushSettings(db, companyId)).strict;
}

type BinCoverArgs = {
  companyId: string;
  itemId: string;
  locationId: string;
  storageUnitId: string | null | undefined;
  quantity: number;
  plannedRows: LedgerInsert[];
  preventNegative: boolean;
  jobReadableId: string;
  /** False in a dry run: its lock would end with its rollback. */
  lock?: boolean;
};

export async function resolvePullFromStorageUnits(
  db: Kysely<DB>,
  companyId: string,
  materials: { id: string; storageUnitId: string | null }[]
): Promise<Map<string, string | null>> {
  const ids = materials.map((material) => material.id);
  const pickLines =
    ids.length === 0
      ? []
      : await db
          .selectFrom("pickingListLine")
          .where("companyId", "=", companyId)
          .where("jobMaterialId", "in", ids)
          .where("storageUnitId", "is not", null)
          .select(["jobMaterialId", "storageUnitId", "toStorageUnitId"])
          .orderBy("createdAt")
          .orderBy("id")
          .execute();
  return new Map(
    materials.map((material) => [
      material.id,
      pullFromStorageUnit(
        material.storageUnitId,
        pickLines.filter((line) => line.jobMaterialId === material.id)
      )
    ])
  );
}

/** Locks every (bin, item) pair in key-hash order, as the SQL does, so two
 *  completions cannot deadlock. */
export async function lockStrictBins(
  db: Kysely<DB>,
  companyId: string,
  pairs: { storageUnitId: string | null | undefined; itemId: string }[]
): Promise<void> {
  const keys = [
    ...new Set(
      pairs.flatMap((pair) =>
        pair.storageUnitId
          ? [strictBackflushLockKey(companyId, pair.storageUnitId, pair.itemId)]
          : []
      )
    )
  ];
  if (keys.length === 0) return;
  await sql`SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtextextended(key, 0) AS k FROM unnest(${keys}::text[]) AS key ORDER BY k) AS locks`.execute(
    db
  );
}

/** `plannedRows`: ledger rows built but not yet written. */
export async function assertBinCovers(
  db: Kysely<DB>,
  args: BinCoverArgs
): Promise<void> {
  const problem = await binCoverProblem(db, args);
  if (problem) throw strictBackflushRefusal([problem]);
}

const SHORTFALLS_SHOWN = 3;

export function strictBackflushRefusal(problems: string[]): ServiceError {
  if (problems.length > SHORTFALLS_SHOWN) {
    strictBackflushLogger.warning("Strict backflush refused", { problems });
  }
  return new ConflictError({
    message: summarizeList(problems, SHORTFALLS_SHOWN)
  });
}

export async function binCoverProblem(
  db: Kysely<DB>,
  args: BinCoverArgs
): Promise<string | null> {
  const { companyId, itemId, locationId, storageUnitId, quantity } = args;

  if (!storageUnitId) {
    const item = await readItemName(db, itemId, companyId);
    return `${item} has no Pull From storage unit on job ${args.jobReadableId}`;
  }

  if (!args.preventNegative) return null;

  // Held until the caller's transaction ends, so two completions cannot both
  // pass the check and overdraw the bin.
  if (args.lock !== false) {
    await lockStrictBins(db, companyId, [{ storageUnitId, itemId }]);
  }

  const row = await db
    .selectFrom("itemLedger")
    .where("itemId", "=", itemId)
    .where("storageUnitId", "=", storageUnitId)
    .where("locationId", "=", locationId)
    .where("companyId", "=", companyId)
    .where("trackedEntityId", "is", null)
    .select((eb) => eb.fn.sum<number>("quantity").as("onHand"))
    .executeTakeFirst();
  const onHand = Number(row?.onHand ?? 0);

  const alreadyDrawn = args.plannedRows
    .filter(
      (planned) =>
        planned.itemId === itemId && planned.storageUnitId === storageUnitId
    )
    .reduce((sum, planned) => sum - Number(planned.quantity), 0);

  if (binShortfall({ onHand, alreadyDrawn, quantity }) === 0) return null;

  const [item, storageUnit] = await inOrder([
    () => readItemName(db, itemId, companyId),
    () =>
      db
        .selectFrom("storageUnit")
        .where("id", "=", storageUnitId)
        .where("companyId", "=", companyId)
        .select("name")
        .executeTakeFirst()
  ]);
  const have = round(Math.max(onHand - alreadyDrawn, 0));
  return `Not enough ${item} in ${storageUnit?.name ?? storageUnitId}: need ${round(quantity)}, have ${have}`;
}

export async function assertMethodHasPullFrom(
  db: Kysely<DB>,
  args: { makeMethodId: string; companyId: string }
): Promise<void> {
  const parts = await getMethodPartsMissingPullFrom(db, args);
  if (parts.length > 0) {
    throw new ValidationError({ message: activationRefusalMessage(parts) });
  }
}

async function readItemName(
  db: Kysely<DB>,
  itemId: string,
  companyId: string
): Promise<string> {
  const item = await db
    .selectFrom("item")
    .where("id", "=", itemId)
    .where("companyId", "=", companyId)
    .select("readableIdWithRevision")
    .executeTakeFirst();
  return item?.readableIdWithRevision ?? itemId;
}

// Journal entry import

// Journal entries from another accounting system, one row per journal line.

const journalImportLogger = getLogger("erp", "shared", "journal-entry-import");

type Issue = { row: number; reason: string };

type JournalImportSummary = {
  inserted: number;
  updated: number;
  errors: Issue[];
  skipped: Issue[];
};

type DimensionEntityType = Database["public"]["Enums"]["dimensionEntityType"];

export type JournalEntryImportStatus =
  (typeof journalEntryImportStatuses)[number];

export const JOURNAL_ENTRY_DIMENSION_SLOTS = [1, 2, 3] as const;

const JOURNAL_MAPPING_ENTITY = "journal";
const CSV_INTEGRATION = "csv";

export type JournalEntryImportRow = {
  reference: string;
  postingDate: string;
  accountNumber: string;
  debit: number;
  credit: number;
  description: string;
  journalDescription: string;
  status: JournalEntryImportStatus;
  dimensions: Array<{ slot: number; dimensionId: string; value: string }>;
};

export type JournalEntryImportLookups = {
  accountIdByNumber: ReadonlyMap<string, string>;
  dimensions: ReadonlyMap<string, { name: string }>;
  /** Per dimension id: the value ids under each normalized value name. */
  dimensionValueIds: ReadonlyMap<string, ReadonlyMap<string, string[]>>;
  periods: ReadonlyArray<{
    startDate: string;
    endDate: string;
    closeStatus: string;
  }>;
  hasCutover: boolean;
  /**
   * The newest closing snapshot's date. Balances start from it and add only
   * journals dated after it, so a journal on or before it would be in the
   * ledger but in no balance.
   */
  latestSnapshotDate: string | null;
  /** References a previous import wrote, with their journal entry number. */
  importedReferences: ReadonlyMap<string, string>;
};

export type PlannedJournalLine = {
  accountId: string;
  description?: string;
  debit: number;
  credit: number;
  dimensions: Array<{ dimensionId: string; valueId: string }>;
};

export type PlannedJournalEntry = {
  reference: string;
  rows: number[];
  postingDate: string;
  description: string;
  status: JournalEntryImportStatus;
  lines: PlannedJournalLine[];
};

function readJournalAmount(
  value: string | undefined,
  label: "Debit" | "Credit"
): { amount: number } | { error: string } {
  const result = parseTrialBalanceAmount(value);
  if (!("error" in result)) return result;
  return result.error === "ambiguous-amount"
    ? {
        error: `${label} "${(value ?? "").trim()}" has a comma. Write amounts with a point for decimals and no thousands separator, such as 1234.56`
      }
    : { error: `${label} must be a number of 0 or more` };
}

/** A row's own checks; the plan checks its account and dimension values. */
export function readJournalEntryRow(
  record: Rec
): { row: JournalEntryImportRow } | { error: string } {
  const reference = (record.journalReference ?? "").trim();
  if (!reference) return { error: "Journal Reference is required" };

  const postingDate = (record.postingDate ?? "").trim();
  if (!isCalendarDate(postingDate)) {
    return { error: "Posting Date must be a date as YYYY-MM-DD" };
  }
  const yearRefusal = postingYearRefusal(postingDate);
  if (yearRefusal) return { error: yearRefusal };

  const accountNumber = (record.accountNumber ?? "").trim();
  if (!accountNumber) return { error: "Account Number is required" };

  const debit = readJournalAmount(record.debit, "Debit");
  if ("error" in debit) return debit;
  const credit = readJournalAmount(record.credit, "Credit");
  if ("error" in credit) return credit;
  // The manual journal entry's rule (`saveJournalEntry`).
  if (
    (debit.amount <= 0 && credit.amount <= 0) ||
    (debit.amount > 0 && credit.amount > 0)
  ) {
    return { error: "Each line must have either a debit or credit amount" };
  }

  // Blank (no column, Default cleared) is a Draft, as a new manual entry is.
  const statusText = (record.status ?? "").trim() || "Draft";
  const status = journalEntryImportStatuses.find(
    (option) => option === statusText
  );
  if (!status) return { error: "Status must be Draft or Posted" };

  const dimensions: JournalEntryImportRow["dimensions"] = [];
  for (const slot of JOURNAL_ENTRY_DIMENSION_SLOTS) {
    const dimensionId = (record[`dimension${slot}`] ?? "").trim();
    const value = (record[`dimension${slot}Value`] ?? "").trim();
    if (!value) continue;
    if (!dimensionId) {
      return {
        error: `Dimension ${slot} Value has no dimension. Choose the dimension for Dimension ${slot}`
      };
    }
    // journalLineDimension is unique on (line, dimension): one value each.
    if (dimensions.some((d) => d.dimensionId === dimensionId)) {
      return {
        error: `Dimension ${slot} names a dimension another Dimension column already names`
      };
    }
    dimensions.push({ slot, dimensionId, value });
  }

  return {
    row: {
      reference,
      postingDate,
      accountNumber,
      debit: debit.amount,
      credit: credit.amount,
      description: (record.description ?? "").trim(),
      journalDescription: (record.journalDescription ?? "").trim(),
      status,
      dimensions
    }
  };
}

function resolveLine(
  row: JournalEntryImportRow,
  lookups: JournalEntryImportLookups
): { line: PlannedJournalLine } | { error: string } {
  const accountId = lookups.accountIdByNumber.get(row.accountNumber);
  if (!accountId) {
    return {
      error: `Account "${row.accountNumber}" was not found in the chart of accounts`
    };
  }
  const dimensions: PlannedJournalLine["dimensions"] = [];
  for (const { slot, dimensionId, value } of row.dimensions) {
    const dimension = lookups.dimensions.get(dimensionId);
    if (!dimension) {
      return { error: `Dimension ${slot} is not an active dimension` };
    }
    const valueIds =
      lookups.dimensionValueIds
        .get(dimensionId)
        ?.get(normalizeLookupName(value)) ?? [];
    if (valueIds.length === 0) {
      return { error: `${dimension.name} "${value}" was not found` };
    }
    if (valueIds.length > 1) {
      return {
        error: `${dimension.name} "${value}" matches more than one value`
      };
    }
    dimensions.push({ dimensionId, valueId: valueIds[0]! });
  }
  return {
    line: {
      accountId,
      description: row.description || undefined,
      debit: row.debit,
      credit: row.credit,
      dimensions
    }
  };
}

/**
 * Rows group by Journal Reference, in first-appearance order. A journal is
 * whole or nothing: any refusal puts every row of it in `errors`, so the rows
 * to fix and import again are the whole journal. A reference a previous
 * import wrote is skipped.
 */
export function planJournalEntryImport(
  records: Rec[],
  lookups: JournalEntryImportLookups
): { journals: PlannedJournalEntry[]; errors: Issue[]; skipped: Issue[] } {
  const errors: Issue[] = [];
  const skipped: Issue[] = [];
  const journals: PlannedJournalEntry[] = [];

  const rowsByReference = new Map<string, number[]>();
  records.forEach((record, index) => {
    const reference = (record.journalReference ?? "").trim();
    if (!reference) {
      errors.push({ row: index, reason: "Journal Reference is required" });
      return;
    }
    const rows = rowsByReference.get(reference) ?? [];
    rows.push(index);
    rowsByReference.set(reference, rows);
  });

  for (const [reference, rows] of rowsByReference) {
    const refuse = (reason: string) => {
      for (const row of rows) errors.push({ row, reason });
    };

    const imported = lookups.importedReferences.get(reference);
    if (imported !== undefined) {
      for (const row of rows) {
        skipped.push({
          row,
          reason: `Journal ${reference} was imported before as ${imported}`
        });
      }
      continue;
    }

    const read: JournalEntryImportRow[] = [];
    const lines: PlannedJournalLine[] = [];
    const rowErrors = new Map<number, string>();
    for (const row of rows) {
      const result = readJournalEntryRow(records[row]!);
      const resolved =
        "error" in result ? result : resolveLine(result.row, lookups);
      if ("error" in resolved) {
        rowErrors.set(row, resolved.error);
        continue;
      }
      if ("row" in result) read.push(result.row);
      lines.push(resolved.line);
    }
    if (rowErrors.size > 0) {
      for (const row of rows) {
        errors.push({
          row,
          reason:
            rowErrors.get(row) ??
            `Not imported: another row of journal ${reference} needs fixing`
        });
      }
      continue;
    }

    const first = read[0]!;
    if (read.some((row) => row.postingDate !== first.postingDate)) {
      refuse(`Journal ${reference} has rows with different posting dates`);
      continue;
    }
    if (read.some((row) => row.status !== first.status)) {
      refuse(`Journal ${reference} has rows with different statuses`);
      continue;
    }

    const debits = read.reduce((sum, row) => sum + row.debit, 0);
    const credits = read.reduce((sum, row) => sum + row.credit, 0);
    // The manual journal entry's test (`postJournalEntry`), for a Draft too:
    // the file is the legacy books, and an unbalanced journal is a broken one.
    if (!isBalanced(debits, credits, JOURNAL_BALANCE_TOLERANCE)) {
      refuse(
        `Journal ${reference} does not balance: debits ${round(debits)}, credits ${round(credits)}`
      );
      continue;
    }

    if (first.status === "Posted" && !lookups.hasCutover) {
      refuse(`Journal ${reference}: ${ACCOUNTING_NOT_STARTED}`);
      continue;
    }

    // A manual journal posts as an "accounting" source: a Closed period
    // refuses it, a Locked one accepts it. A Draft is held to the same rule,
    // so the import never leaves a Draft that cannot post.
    const period = lookups.periods.find(
      (p) => p.startDate <= first.postingDate && first.postingDate <= p.endDate
    );
    const refusal = period
      ? periodPostingRefusal(period.closeStatus, "accounting")
      : null;
    if (refusal) {
      refuse(`Journal ${reference}: ${refusal}`);
      continue;
    }

    if (
      lookups.latestSnapshotDate &&
      first.postingDate <= lookups.latestSnapshotDate
    ) {
      refuse(
        `Journal ${reference}: dated on or before ${lookups.latestSnapshotDate}, the end of the latest closed period. Reopen the periods back to this date first.`
      );
      continue;
    }

    journals.push({
      reference,
      rows,
      postingDate: first.postingDate,
      description:
        read.find((row) => row.journalDescription)?.journalDescription ??
        reference,
      status: first.status,
      lines
    });
  }

  return { journals, errors, skipped };
}

// Values match the label the journal form's DimensionSelector shows.
const ENTITY_DIMENSION_SOURCES: Record<
  Exclude<DimensionEntityType, "Custom">,
  { table: string; label: string; only?: "active" | "isChargeable" }
> = {
  Location: { table: "location", label: "name" },
  ItemPostingGroup: { table: "itemPostingGroup", label: "name" },
  SupplierType: { table: "supplierType", label: "name" },
  CustomerType: { table: "customerType", label: "name" },
  Department: { table: "department", label: "name" },
  Employee: { table: "employeeSummary", label: "name" },
  CostCenter: { table: "costCenter", label: "name" },
  WorkCenter: { table: "workCenter", label: "name" },
  Process: { table: "process", label: "name" },
  FixedAssetClass: { table: "fixedAssetClass", label: "name" },
  Customer: { table: "customer", label: "name" },
  Supplier: { table: "supplier", label: "name" },
  Item: { table: "item", label: "readableIdWithRevision" },
  ScrapReason: { table: "scrapReason", label: "name" },
  // Only what the form offers: active projects, chargeable elements by number.
  Project: { table: "project", label: "name", only: "active" },
  ProjectElement: {
    table: "projectElement",
    label: "readableId",
    only: "isChargeable"
  }
};

function groupIdsByName(rows: Array<{ id: string; label: string | null }>) {
  const idsByName = new Map<string, string[]>();
  for (const { id, label } of rows) {
    if (!label) continue;
    const key = normalizeLookupName(label);
    const ids = idsByName.get(key) ?? [];
    if (!ids.includes(id)) ids.push(id);
    idsByName.set(key, ids);
  }
  return idsByName;
}

function distinct<T extends string>(values: Iterable<T>): T[] {
  return [...new Set([...values].filter((value) => value !== ""))];
}

async function loadJournalEntryImportLookups(
  db: Kysely<KyselyDatabase>,
  {
    records,
    companyId,
    companyGroupId
  }: { records: Rec[]; companyId: string; companyGroupId: string }
): Promise<JournalEntryImportLookups> {
  const text = (value: string | undefined) => (value ?? "").trim();
  const accountNumbers = distinct(records.map((r) => text(r.accountNumber)));
  const references = distinct(records.map((r) => text(r.journalReference)));
  const dates = distinct(
    records.map((r) => text(r.postingDate)).filter(isCalendarDate)
  ).sort();
  const valueNamesByDimension = new Map<string, Set<string>>();
  for (const record of records) {
    for (const slot of JOURNAL_ENTRY_DIMENSION_SLOTS) {
      const dimensionId = text(record[`dimension${slot}`]);
      const value = text(record[`dimension${slot}Value`]);
      if (!dimensionId || !value) continue;
      const names = valueNamesByDimension.get(dimensionId) ?? new Set();
      names.add(normalizeLookupName(value));
      valueNamesByDimension.set(dimensionId, names);
    }
  }

  const [accounts, dimensionRows, periods, settings, snapshot, imported] =
    await Promise.all([
      inChunks(accountNumbers, (chunk) =>
        db
          .selectFrom("account")
          .select(["id", "number"])
          .where("companyGroupId", "=", companyGroupId)
          .where("isGroup", "=", false)
          .where("active", "=", true)
          .where("number", "in", chunk)
          .execute()
      ),
      valueNamesByDimension.size === 0
        ? []
        : db
            .selectFrom("dimension")
            .select(["id", "name", "entityType"])
            .where("companyGroupId", "=", companyGroupId)
            .where("active", "=", true)
            .where("id", "in", [...valueNamesByDimension.keys()])
            .execute(),
      dates.length === 0
        ? []
        : db
            .selectFrom("accountingPeriod")
            .select([
              sql<string>`"startDate"::text`.as("startDate"),
              sql<string>`"endDate"::text`.as("endDate"),
              "closeStatus"
            ])
            .where("companyId", "=", companyId)
            .where("endDate", ">=", dates[0]!)
            .where("startDate", "<=", dates[dates.length - 1]!)
            .execute(),
      db
        .selectFrom("companySettings")
        .select("accountingCutoverDate")
        .where("id", "=", companyId)
        .executeTakeFirst(),
      db
        .selectFrom("accountingPeriodBalance")
        .select(sql<string | null>`MAX("endingBalanceDate")::text`.as("date"))
        .where("companyId", "=", companyId)
        .executeTakeFirst(),
      // A mapping counts only while its journal exists: a deleted Draft can
      // be imported again.
      inChunks(references, (chunk) =>
        db
          .selectFrom("externalIntegrationMapping as mapping")
          .innerJoin("journal", (join) =>
            join
              .onRef("journal.id", "=", "mapping.entityId")
              .onRef("journal.companyId", "=", "mapping.companyId")
          )
          .select(["mapping.externalId", "journal.journalEntryId"])
          .where("mapping.integration", "=", CSV_INTEGRATION)
          .where("mapping.entityType", "=", JOURNAL_MAPPING_ENTITY)
          .where("mapping.companyId", "=", companyId)
          .where("mapping.externalId", "in", chunk)
          .execute()
      )
    ]);

  const customIds = dimensionRows
    .filter((d) => d.entityType === "Custom")
    .map((d) => d.id);
  const entityTypes = distinct(dimensionRows.map((d) => d.entityType)).filter(
    (type): type is Exclude<DimensionEntityType, "Custom"> => type !== "Custom"
  );
  const namesOf = (types: DimensionEntityType[]) =>
    distinct(
      dimensionRows
        .filter((d) => types.includes(d.entityType))
        .flatMap((d) => [...(valueNamesByDimension.get(d.id) ?? [])])
    );

  const [customValues, ...entityValues] = await Promise.all([
    customIds.length === 0
      ? []
      : inChunks(namesOf(["Custom"]), (chunk) =>
          db
            .selectFrom("dimensionValue")
            .select(["id", "name as label", "dimensionId"])
            .where("companyGroupId", "=", companyGroupId)
            .where("dimensionId", "in", customIds)
            .where(sql<string>`lower(trim("name"))`, "in", chunk)
            .execute()
        ),
    ...entityTypes.map((type) => {
      const source = ENTITY_DIMENSION_SOURCES[type];
      return inChunks(namesOf([type]), (chunk) => {
        let query = db
          // The table varies by type; each has an id and a companyId.
          .selectFrom(source.table as "location")
          .select([
            sql<string>`${sql.ref("id")}`.as("id"),
            sql<string | null>`${sql.ref(source.label)}`.as("label")
          ])
          .where(sql.ref("companyId"), "=", companyId)
          .where(sql`lower(trim(${sql.ref(source.label)}))`, "in", chunk);
        if (source.only) query = query.where(sql.ref(source.only), "=", true);
        return query.execute();
      });
    })
  ]);

  const valuesByType = new Map(
    entityTypes.map((type, index) => [
      type,
      groupIdsByName(entityValues[index] ?? [])
    ])
  );
  const dimensionValueIds = new Map<string, Map<string, string[]>>();
  for (const dimension of dimensionRows) {
    dimensionValueIds.set(
      dimension.id,
      dimension.entityType === "Custom"
        ? groupIdsByName(
            customValues.filter((v) => v.dimensionId === dimension.id)
          )
        : (valuesByType.get(dimension.entityType) ?? new Map())
    );
  }

  return {
    accountIdByNumber: new Map(
      accounts.flatMap((account) =>
        account.number ? [[account.number, account.id] as const] : []
      )
    ),
    dimensions: new Map(dimensionRows.map((d) => [d.id, { name: d.name }])),
    dimensionValueIds,
    periods,
    hasCutover: hasAccountingCutover(settings),
    latestSnapshotDate: snapshot?.date ?? null,
    importedReferences: new Map(
      imported.flatMap((row) =>
        row.externalId ? [[row.externalId, row.journalEntryId] as const] : []
      )
    )
  };
}

/** A failure's own message, unless it is a database error, which is logged. */
function reasonOf(err: unknown, fallback: string, context: object) {
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof message === "string" && message !== "" && !isDataLayerError(err)) {
    return message;
  }
  journalImportLogger.error(fallback, { ...context, error: err });
  return fallback;
}

/**
 * Writes each journal in file order through the manual journal entry's
 * building blocks, as the caller, so its number, Manual source, period rules
 * and audit trail are a manual entry's. A journal that fails part-way is
 * deleted while still a Draft.
 *
 * Each journal claims its reference in `externalIntegrationMapping` right
 * after it is created, before its lines are saved or it is posted, so a
 * retried or overlapping import of the same file never writes a reference
 * twice: the claim succeeds only when no existing journal holds the
 * reference, and the import that loses it deletes its empty Draft.
 */
export async function importJournalEntries(
  ctx: ServiceContext,
  {
    mappedRecords,
    summary
  }: { mappedRecords: Rec[]; summary: JournalImportSummary }
) {
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const companyGroupId = ctx.company.groupId;
  const userId = ctx.auditUserId;

  const lookups = await loadJournalEntryImportLookups(db, {
    records: mappedRecords,
    companyId,
    companyGroupId
  });
  const plan = planJournalEntryImport(mappedRecords, lookups);
  summary.errors.push(...plan.errors);
  summary.skipped.push(...plan.skipped);

  const discardDraft = (journalId: string) =>
    db
      .deleteFrom("journal")
      .where("id", "=", journalId)
      .where("companyId", "=", companyId)
      .where("status", "=", "Draft")
      .execute();

  for (const journal of plan.journals) {
    const refuse = (reason: string) => {
      for (const row of journal.rows) {
        summary.errors.push({
          row,
          reason: `Journal ${journal.reference} was not imported: ${reason}`
        });
      }
    };
    const context = { companyId, reference: journal.reference };

    const created = await invokeCreate(ctx, { type: "journalEntry" });
    if (created.error || !created.data) {
      refuse(
        reasonOf(created.error, "Failed to create journal entry", context)
      );
      continue;
    }
    const journalId = String(created.data.id);

    let claimed: string | undefined;
    try {
      claimed = await claimJournalReference(db, {
        journalId,
        reference: journal.reference,
        companyId,
        userId
      });
    } catch (err) {
      await discardDraft(journalId);
      refuse(reasonOf(err, "Failed to record the journal reference", context));
      continue;
    }
    if (claimed !== journalId) {
      await discardDraft(journalId);
      for (const row of journal.rows) {
        summary.skipped.push({
          row,
          reason: `Journal ${journal.reference} was imported by another import at the same time`
        });
      }
      continue;
    }

    const saved = await saveJournalEntryWithLines(ctx.asCaller.supabase, {
      journalEntryId: journalId,
      postingDate: journal.postingDate,
      description: journal.description,
      updatedBy: userId,
      lines: journal.lines,
      companyId,
      companyGroupId
    });
    if (saved.error) {
      await discardDraft(journalId);
      refuse(reasonOf(saved.error, "Failed to save journal entry", context));
      continue;
    }

    if (journal.status === "Posted") {
      const posted = await postJournalEntry(
        ctx.asCaller.supabase,
        journalId,
        userId
      );
      if (posted.error) {
        await discardDraft(journalId);
        refuse(reasonOf(posted.error, "Failed to post journal entry", context));
        continue;
      }
    }

    summary.inserted += 1;
  }
}

/**
 * Points the reference's mapping at the journal and returns the journal the
 * mapping names afterwards. A mapping whose journal still exists is kept, so
 * the returned id differs from `journalId` when another import holds the
 * reference; a mapping left by a deleted journal is taken over.
 */
async function claimJournalReference(
  db: Kysely<KyselyDatabase>,
  {
    journalId,
    reference,
    companyId,
    userId
  }: { journalId: string; reference: string; companyId: string; userId: string }
) {
  const now = datetime.timestamp();
  const row = await db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType: JOURNAL_MAPPING_ENTITY,
      entityId: journalId,
      integration: CSV_INTEGRATION,
      externalId: reference,
      companyId,
      allowDuplicateExternalId: false,
      createdBy: userId,
      createdAt: now,
      updatedAt: now
    })
    .onConflict((oc) =>
      oc
        .columns(["integration", "externalId", "entityType", "companyId"])
        .where("allowDuplicateExternalId", "=", false)
        .doUpdateSet((eb) => ({
          entityId: eb.ref("excluded.entityId"),
          updatedAt: eb.ref("excluded.updatedAt")
        }))
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom("journal")
                .select("journal.id")
                .whereRef(
                  "journal.id",
                  "=",
                  "externalIntegrationMapping.entityId"
                )
                .whereRef(
                  "journal.companyId",
                  "=",
                  "externalIntegrationMapping.companyId"
                )
            )
          )
        )
    )
    .returning("entityId")
    .executeTakeFirst();
  return row?.entityId;
}

type DescribedLine = {
  itemId?: string | null;
  description?: string | null;
};

/**
 * Whether a new document line takes its item's name as its description: it
 * names an item and was sent no description of its own.
 */
export function takesItemDescription(line: DescribedLine): boolean {
  return Boolean(line.itemId) && !line.description?.trim();
}

/**
 * Fills a new line's missing description with its item's name.
 *
 * @remarks
 * Every line form fills the description when an item is picked. This gives a
 * line added through the API, MCP, planning or an import the same text, so
 * the document and its PDF name the part.
 */
export async function withItemDescription<T extends DescribedLine>(
  client: SupabaseClient<Database>,
  companyId: string,
  line: T
) {
  if (!takesItemDescription(line)) return { data: line, error: null };
  const item = await client
    .from("item")
    .select("name")
    .eq("id", line.itemId!)
    .eq("companyId", companyId)
    .maybeSingle();
  if (item.error) return { data: null, error: item.error };
  return {
    data: { ...line, description: item.data?.name ?? line.description },
    error: null
  };
}

// ─── Source-independent migration batch staging & replay ────────────────────

const migrationLogger = getLogger("erp", "shared", "migration-batch");

export class MigrationPayloadConflict extends defineServiceError(
  "MigrationPayloadConflict",
  "conflict"
)<{
  integration: string;
  entityType: string;
  conflicts: MigrationRowPlan[];
  summary: MigrationBatchSummary;
}> {}

export class MigrationCrosswalkConflict extends defineServiceError(
  "MigrationCrosswalkConflict",
  "conflict"
)<{
  integration: string;
  entityType: string;
  conflicts: MigrationRowPlan[];
  summary: MigrationBatchSummary;
}> {}

export class StaleConfirmation extends defineServiceError(
  "StaleConfirmation",
  "conflict"
)<{
  integration: string;
  entityType: string;
}> {}

export class MigrationBatchInvalid extends defineServiceError(
  "MigrationBatchInvalid",
  "validation"
)<{
  entityType?: string;
  errors?: MigrationRowPlan[];
  summary?: MigrationBatchSummary;
}> {}

export class MigrationDependencyMissing extends defineServiceError(
  "MigrationDependencyMissing",
  "validation"
)<{
  integration: string;
  entityType: string;
  errors: MigrationRowPlan[];
  summary: MigrationBatchSummary;
}> {}

/**
 * Lock order shared across migration batch loaders:
 * 1. `companySettings FOR SHARE` (blocks cutover activation from flipping
 *    `accountingCutoverDate` mid-batch, matching activation's lock hierarchy)
 * 2. `pg_advisory_xact_lock` on `(company | group, entityType)` so concurrent
 *    submissions for the same target serialize cleanly without duplicate writes.
 */
async function lockCompanyForMigrationBatch(
  trx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    entityType: string;
  }
): Promise<{ accountingCutoverDate: string | null }> {
  const settings = await sql<{
    id: string;
    accountingCutoverDate: string | null;
  }>`SELECT "id", "accountingCutoverDate"::text AS "accountingCutoverDate"
     FROM "companySettings"
     WHERE "id" = ${args.companyId}
     FOR SHARE`.execute(trx);
  if (!settings.rows[0]) {
    throw new NotFoundError({ message: "Company settings not found" });
  }
  await lockInTransaction(
    trx,
    migrationBatchLockKey({
      companyId: args.companyId,
      companyGroupId: args.companyGroupId,
      entityType: args.entityType
    })
  );
  return { accountingCutoverDate: settings.rows[0].accountingCutoverDate };
}

/**
 * Suppress outbound SYNC / WEBHOOK / WORKFLOW / ISSUE_SYNC event subscriptions
 * during migration batch writes while retaining AUDIT / SEARCH / EMBEDDING and
 * structural triggers (`dispatch_event_batch.sql` reads `app.sync_in_progress`).
 */
export async function withMigrationSyncSuppression<T>(
  trx: Kysely<KyselyDatabase>,
  fn: () => Promise<T>
): Promise<T> {
  const prev = await sql<{ previous: string | null }>`
    SELECT current_setting('app.sync_in_progress', true) AS previous
  `.execute(trx);
  const previous = prev.rows[0]?.previous ?? "";
  await sql`SELECT set_config('app.sync_in_progress', 'true', true)`.execute(
    trx
  );
  const result = await fn();
  await sql`SELECT set_config('app.sync_in_progress', ${previous}, true)`.execute(
    trx
  );
  return result;
}

/** Batch-load existing migration mappings for one `(companyId, integration, entityType)`. */
export async function loadMigrationMappingsByExternalIds(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    integration: string;
    entityType: string;
    externalIds: readonly string[];
    checkLiveEntityIds?: (
      entityIds: readonly string[]
    ) => Promise<ReadonlySet<string>>;
  }
): Promise<Map<string, ExistingMigrationMapping[]>> {
  const uniqueExternalIds = [...new Set(args.externalIds.filter(Boolean))];
  const map = new Map<string, ExistingMigrationMapping[]>();
  if (uniqueExternalIds.length === 0) return map;

  const rows = await inChunks(uniqueExternalIds, (chunk) =>
    db
      .selectFrom("externalIntegrationMapping")
      .select([
        "id",
        "entityId",
        "externalId",
        "allowDuplicateExternalId",
        "metadata"
      ])
      .where("companyId", "=", args.companyId)
      .where("integration", "=", args.integration)
      .where("entityType", "=", args.entityType)
      .where("externalId", "in", chunk)
      .orderBy("createdAt", "asc")
      .orderBy("id", "asc")
      .execute()
  );

  const liveIds = args.checkLiveEntityIds
    ? await args.checkLiveEntityIds([...new Set(rows.map((r) => r.entityId))])
    : null;

  for (const row of rows) {
    if (!row.externalId) continue;
    const parsed = parseMigrationMappingMetadata(row.metadata);
    const entry: ExistingMigrationMapping = {
      id: row.id,
      entityId: row.entityId,
      externalId: row.externalId,
      allowDuplicateExternalId: row.allowDuplicateExternalId,
      sourceRevision: parsed?.sourceRevision ?? null,
      supersededRevisions: parsed?.supersededRevisions,
      payloadDigest: parsed?.payloadDigest ?? null,
      crosswalkKey: parsed?.crosswalkKey ?? null,
      entityExists: liveIds ? liveIds.has(row.entityId) : true
    };
    const bucket = map.get(row.externalId);
    if (bucket) bucket.push(entry);
    else map.set(row.externalId, [entry]);
  }
  return map;
}

/**
 * Resolve source `externalId`s to live Carbon entity IDs inside one company's
 * migration integration namespace. Used to link dependent batches (e.g.
 * `storageUnit` -> `location`, `dimensionValue` -> `dimension`,
 * `customer` -> `paymentTerm` / `taxCode`).
 */
export async function resolveMigrationExternalIds(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    integration: string;
    entityType: MigrationMasterDataEntityType;
    externalIds: readonly string[];
  }
): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(args.externalIds.filter(Boolean))];
  const resolved = new Map<string, string>();
  if (uniqueIds.length === 0) return resolved;

  const mappings = await loadMigrationMappingsByExternalIds(db, {
    companyId: args.companyId,
    integration: args.integration,
    entityType: args.entityType,
    externalIds: uniqueIds,
    checkLiveEntityIds: (entityIds) =>
      fetchLiveMasterEntityIds(
        db,
        args.entityType,
        args.companyId,
        args.companyGroupId,
        entityIds
      )
  });

  for (const [externalId, list] of mappings) {
    // A source ID without its crosswalk key cannot choose between live targets.
    const targets = new Set(
      list.filter((m) => m.entityExists).map((m) => m.entityId)
    );
    if (targets.size === 1) resolved.set(externalId, [...targets][0]!);
  }
  return resolved;
}

export async function loadOpeningStockReferences(
  db: Kysely<KyselyDatabase>,
  scope: { companyId: string; companyGroupId: string; integration: string },
  rows: readonly {
    itemId?: string | null;
    itemExternalId?: string | null;
    locationId?: string | null;
    locationExternalId?: string | null;
    storageUnitId?: string | null;
    storageUnitExternalId?: string | null;
    projectId?: string | null;
  }[]
) {
  const resolve = (
    entityType: "item" | "location" | "storageUnit",
    externalIds: (string | null | undefined)[]
  ) =>
    resolveMigrationExternalIds(db, {
      ...scope,
      entityType,
      externalIds: externalIds.filter((id): id is string => !!id)
    });
  const [
    itemIdByExternalId,
    locationIdByExternalId,
    storageUnitIdByExternalId
  ] = await Promise.all([
    resolve(
      "item",
      rows.map((r) => r.itemExternalId)
    ),
    resolve(
      "location",
      rows.map((r) => r.locationExternalId)
    ),
    resolve(
      "storageUnit",
      rows.map((r) => r.storageUnitExternalId)
    )
  ]);
  const unique = (ids: (string | null | undefined)[]) => [
    ...new Set(ids.filter((id): id is string => !!id))
  ];
  const itemIds = unique(
    rows.map((r) => r.itemId ?? itemIdByExternalId.get(r.itemExternalId ?? ""))
  );
  const locationIds = unique(
    rows.map(
      (r) =>
        r.locationId ?? locationIdByExternalId.get(r.locationExternalId ?? "")
    )
  );
  const storageUnitIds = unique(
    rows.map(
      (r) =>
        r.storageUnitId ??
        storageUnitIdByExternalId.get(r.storageUnitExternalId ?? "")
    )
  );
  const projectIds = unique(rows.map((r) => r.projectId));
  const [locations, storageUnits, projects] = await Promise.all([
    inChunks(locationIds, (ids) =>
      db
        .selectFrom("location")
        .select("id")
        .where("companyId", "=", scope.companyId)
        .where("id", "in", ids)
        .execute()
    ),
    inChunks(storageUnitIds, (ids) =>
      db
        .selectFrom("storageUnit")
        .select(["id", "locationId"])
        .where("companyId", "=", scope.companyId)
        .where("id", "in", ids)
        .execute()
    ),
    inChunks(projectIds, (ids) =>
      db
        .selectFrom("project")
        .select("id")
        .where("companyId", "=", scope.companyId)
        .where("id", "in", ids)
        .execute()
    )
  ]);
  return {
    itemIdByExternalId,
    locationIdByExternalId,
    storageUnitIdByExternalId,
    itemIds,
    validLocationIds: new Set(locations.map((l) => l.id)),
    storageUnitById: new Map(storageUnits.map((s) => [s.id, s])),
    validProjectIds: new Set(projects.map((p) => p.id))
  };
}

export type MigrationMappingWriteEntry = {
  mode: "create" | "update";
  existingMappingId?: string;
  entityId: string;
  externalId: string;
  allowDuplicateExternalId: boolean;
  metadata: Record<string, unknown>;
};

/**
 * Persist migration provenance rows into `externalIntegrationMapping` inside
 * the caller's transaction. Deletes only stale orphan rows whose target entity
 * no longer exists so Postgres's partial unique index
 * `externalIntegrationMapping_unique_externalId_idx` always guards live rows.
 */
async function writeMigrationMappings(
  trx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    integration: string;
    entityType: string;
    userId: string;
    now: string;
    orphanMappingIdsToDelete?: readonly string[];
    entries: readonly MigrationMappingWriteEntry[];
  }
): Promise<void> {
  const { companyId, integration, entityType, userId, now } = args;
  const orphanIds = [...new Set(args.orphanMappingIdsToDelete ?? [])];
  if (orphanIds.length > 0) {
    await inChunks(orphanIds, (chunk) =>
      trx
        .deleteFrom("externalIntegrationMapping")
        .where("companyId", "=", companyId)
        .where("integration", "=", integration)
        .where("entityType", "=", entityType)
        .where("id", "in", chunk)
        .returning("id")
        .execute()
    );
  }

  const creates = args.entries.filter((e) => e.mode === "create");
  if (creates.length > 0) {
    await inChunks(creates, (chunk) =>
      trx
        .insertInto("externalIntegrationMapping")
        .values(
          chunk.map((entry) => ({
            companyId,
            integration,
            entityType,
            entityId: entry.entityId,
            externalId: entry.externalId,
            allowDuplicateExternalId: entry.allowDuplicateExternalId,
            metadata: toJson(entry.metadata),
            lastSyncedAt: now,
            createdBy: userId,
            updatedBy: userId,
            createdAt: now,
            updatedAt: now
          }))
        )
        .returning("id")
        .execute()
    );
  }

  const updates = args.entries.filter(
    (e) => e.mode === "update" && e.existingMappingId
  );
  if (updates.length > 0) {
    // updateRowsById serializes the whole batch via JSON.stringify into
    // jsonb_populate_recordset, so pass the plain object (not toJson string).
    await updateRowsById(
      trx,
      "externalIntegrationMapping",
      companyId,
      updates.map((entry) => ({
        id: entry.existingMappingId!,
        data: {
          metadata: entry.metadata as Json,
          lastSyncedAt: now,
          updatedBy: userId,
          updatedAt: now
        }
      }))
    );
  }
}

/**
 * Record durable batch checkpoint & row disposition evidence in
 * `externalIntegrationMapping` (`entityType = "migrationCheckpoint"`) in the
 * same transaction as the business writes.
 */
async function recordMigrationBatchCheckpoint(
  trx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    integration: string;
    entityType: string;
    snapshotId: string;
    batchId: string;
    sourceSystem: string;
    sourceCompanyId: string;
    sourceRevision: string;
    userId: string;
    now: string;
    summary: MigrationBatchSummary;
    rows: readonly MigrationRowPlan[];
  }
): Promise<void> {
  const checkpointExternalId = migrationCheckpointExternalId(
    args.entityType,
    args.batchId
  );
  const checkpointEntityId = migrationCheckpointEntityId(
    args.entityType,
    args.batchId
  );
  const metadata = {
    version: 1,
    targetEntityType: args.entityType,
    sourceSystem: args.sourceSystem,
    sourceCompanyId: args.sourceCompanyId,
    snapshotId: args.snapshotId,
    batchId: args.batchId,
    sourceRevision: args.sourceRevision,
    status: "applied",
    committedAt: args.now,
    committedBy: args.userId,
    summary: args.summary,
    dispositions: args.rows.map((r) => ({
      index: r.index,
      externalId: r.externalId,
      crosswalkKey: r.crosswalkKey,
      sourceRevision: r.sourceRevision,
      payloadDigest: r.payloadDigest,
      disposition: r.disposition,
      entityId: r.entityId,
      code: r.code
    }))
  };

  const checkpoint = await trx
    .insertInto("externalIntegrationMapping")
    .values({
      companyId: args.companyId,
      integration: args.integration,
      entityType: MIGRATION_CHECKPOINT_ENTITY_TYPE,
      entityId: checkpointEntityId,
      externalId: checkpointExternalId,
      allowDuplicateExternalId: false,
      metadata: toJson(metadata),
      lastSyncedAt: args.now,
      createdBy: args.userId,
      updatedBy: args.userId,
      createdAt: args.now,
      updatedAt: args.now
    })
    .onConflict((oc) => oc.doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!checkpoint) throw checkpointConflict(args);
}

function checkpointConflict(args: {
  integration: string;
  entityType: string;
  batchId: string;
  summary: MigrationBatchSummary;
  rows: readonly MigrationRowPlan[];
}) {
  return new MigrationPayloadConflict({
    integration: args.integration,
    entityType: args.entityType,
    summary: args.summary,
    conflicts: [...args.rows],
    message: `Batch "${args.batchId}" was already committed. Use a new batch ID for different contents.`
  });
}

export function migrationWrittenIds(rows: readonly MigrationRowPlan[]) {
  const entityIdByExternalId: Record<string, string> = {};
  const createdIds: string[] = [];
  const updatedIds: string[] = [];
  for (const row of rows) {
    if (!row.entityId) continue;
    if (row.disposition === "create") createdIds.push(row.entityId);
    if (row.disposition === "update") updatedIds.push(row.entityId);
    if (!row.allowDuplicateExternalId)
      entityIdByExternalId[row.externalId] = row.entityId;
  }
  return { entityIdByExternalId, createdIds, updatedIds };
}

type PlannedMigrationBatch = {
  plan: MigrationBatchPlan;
  digests: MigrationConfirmationDigests;
  existingByExternalId: ReadonlyMap<
    string,
    readonly ExistingMigrationMapping[]
  >;
};

export async function finishMigrationBatch(
  trx: Kysely<KyselyDatabase>,
  scope: MigrationConfirmationScope,
  input: {
    sourceSystem: string;
    sourceCompanyId: string;
    sourceRevision?: string;
  },
  { plan, existingByExternalId }: PlannedMigrationBatch,
  {
    batchId,
    now,
    mappingEntries,
    writtenIds
  }: {
    batchId: string;
    now: string;
    mappingEntries: readonly MigrationMappingWriteEntry[];
    writtenIds: ReadonlyMap<number, string>;
  }
) {
  const {
    companyId,
    integration,
    entityType,
    snapshotId,
    auditUserId: userId
  } = scope;
  const orphanMappingIdsToDelete = plan.rows
    .filter((r) => r.disposition === "create")
    .flatMap((r) =>
      (existingByExternalId.get(r.externalId) ?? [])
        .filter((m) => !m.entityExists)
        .map((m) => m.id)
    );
  await writeMigrationMappings(trx, {
    companyId,
    integration,
    entityType,
    userId,
    now,
    orphanMappingIdsToDelete,
    entries: mappingEntries
  });
  const rows: MigrationRowPlan[] = plan.rows.map((row) => ({
    ...row,
    entityId: writtenIds.get(row.index) ?? row.entityId
  }));
  await recordMigrationBatchCheckpoint(trx, {
    companyId,
    integration,
    entityType,
    userId,
    now,
    snapshotId,
    batchId,
    sourceSystem: input.sourceSystem.trim().toLowerCase(),
    sourceCompanyId: input.sourceCompanyId.trim(),
    sourceRevision: input.sourceRevision ?? "1",
    summary: plan.summary,
    rows
  });
  return rows;
}

export async function prepareMigrationBatch<T extends PlannedMigrationBatch>(
  db: Kysely<KyselyDatabase>,
  scope: MigrationConfirmationScope,
  input: { batchId?: string; dryRun: boolean; confirmationToken?: string },
  load: () => Promise<T>,
  alreadyActivated?: (date: string) => ServiceError
) {
  const { integration, entityType, companyId, snapshotId } = scope;
  if (!input.dryRun) {
    const { accountingCutoverDate } = await lockCompanyForMigrationBatch(
      db,
      scope
    );
    if (accountingCutoverDate && alreadyActivated)
      throw alreadyActivated(accountingCutoverDate);
  } else if (alreadyActivated) {
    const cutover = await readAccountingCutoverDate(db, companyId);
    if (cutover) throw alreadyActivated(cutover);
  }
  const planned = await load();
  const { plan, digests } = planned;
  const batchId =
    input.batchId ??
    computeDefaultMigrationBatchId({ snapshotId, entityType, rows: plan.rows });
  // Generated IDs already include the snapshot and ordered row digests.
  if (input.batchId) {
    const prior = await db
      .selectFrom("externalIntegrationMapping")
      .select([
        sql<string>`metadata ->> 'snapshotId'`.as("snapshotId"),
        sql<MigrationRowPlan[]>`metadata -> 'dispositions'`.as("rows")
      ])
      .where("companyId", "=", companyId)
      .where("integration", "=", integration)
      .where("entityType", "=", MIGRATION_CHECKPOINT_ENTITY_TYPE)
      .where(
        "externalId",
        "=",
        migrationCheckpointExternalId(entityType, input.batchId)
      )
      .executeTakeFirst();
    if (
      prior &&
      (!plan.allSkipped ||
        prior.snapshotId !== snapshotId ||
        prior.rows?.length !== plan.rows.length ||
        !prior.rows.every((row, i) => {
          const next = plan.rows[i]!;
          return (
            row.externalId === next.externalId &&
            row.crosswalkKey === next.crosswalkKey &&
            row.sourceRevision === next.sourceRevision &&
            row.payloadDigest === next.payloadDigest
          );
        }))
    ) {
      throw checkpointConflict({
        integration,
        entityType,
        batchId: input.batchId,
        summary: plan.summary,
        rows: plan.rows
      });
    }
  }

  if (input.dryRun)
    return {
      planned,
      batchId,
      confirmationToken: plan.canCommit
        ? signMigrationConfirmationToken(SESSION_SECRET ?? "", scope, digests)
        : null
    };
  if (input.confirmationToken) {
    const verified = verifyMigrationConfirmationToken(
      SESSION_SECRET ?? "",
      input.confirmationToken,
      scope,
      { ...digests, allRowsAlreadyApplied: plan.allSkipped }
    );
    if (!verified.ok)
      throw new StaleConfirmation({
        integration,
        entityType,
        message: verified.reason
      });
  }
  if (plan.canCommit) return { planned, batchId, confirmationToken: null };

  const { conflicts, errors, summary } = plan;
  const message =
    conflicts[0]?.reason ??
    errors[0]?.reason ??
    "Migration batch failed validation.";
  switch (plan.blockingCode) {
    case "MigrationCrosswalkConflict":
      throw new MigrationCrosswalkConflict({
        integration,
        entityType,
        conflicts,
        summary,
        message
      });
    case "MigrationPayloadConflict":
      throw new MigrationPayloadConflict({
        integration,
        entityType,
        conflicts,
        summary,
        message
      });
    case "MigrationDependencyMissing":
      throw new MigrationDependencyMissing({
        integration,
        entityType,
        errors,
        summary,
        message
      });
    default:
      throw new MigrationBatchInvalid({ entityType, errors, summary, message });
  }
}

/**
 * Resolve the page permission gate required for a master data batch.
 * Matches every supported master entity type to its owning page(s) at `Edit`
 * (which holds `view`, `create`, and `update`). Planning checks each item's
 * page once its source ID resolves to a stored item.
 */
export function masterDataBatchPermissionGate(
  entityType: MigrationMasterDataEntityType
): PageGate | AnyOfGate | readonly PageGate[] {
  switch (entityType) {
    case "dimension":
    case "dimensionValue":
      return Permissions.Accounting.Dimensions.Edit;
    case "taxCode":
      return Permissions.Accounting.TaxCodes.Edit;
    case "paymentTerm":
      return Permissions.Accounting.PaymentTerms.Edit;
    case "unitOfMeasure":
      return Permissions.Parts.Units.Edit;
    case "itemPostingGroup":
      return Permissions.some(
        Permissions.Parts.ItemGroups.Edit,
        Permissions.Accounting.DefaultAccounts.Edit
      );
    case "location":
      return Permissions.Resources.Locations.Edit;
    case "storageUnit":
      return Permissions.some(
        Permissions.Inventory.StorageUnits.Edit,
        Permissions.Parts.Parts.Edit
      );
    case "customer":
      return Permissions.Sales.Customers.Edit;
    case "supplier":
      return Permissions.Purchasing.Suppliers.Edit;
    case "item":
      return anyOf(ITEM_PAGES, "Edit");
  }
}

async function fetchLiveMasterEntityIds(
  db: Kysely<KyselyDatabase>,
  entityType: MigrationMasterDataEntityType,
  companyId: string,
  companyGroupId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length === 0) return new Set();

  const rows = await inChunks(uniqueIds, (chunk) =>
    entityType === "dimension" || entityType === "dimensionValue"
      ? db
          .selectFrom(entityType)
          .select("id")
          .where("companyGroupId", "=", companyGroupId)
          .where("id", "in", chunk)
          .execute()
      : db
          .selectFrom(entityType)
          .select("id")
          .where("companyId", "=", companyId)
          .where("id", "in", chunk)
          .execute()
  );
  return new Set(rows.map((r) => r.id));
}

type NormalizedMasterDataRow = {
  index: number;
  raw: MigrationMasterDataRowInput;
  externalId: string;
  sourceObjectType: string;
  parentExternalId: string | null;
  sourceRevision: string;
  allowDuplicateExternalId: boolean;
  crosswalkKey: string | null;
  payloadDigest: string;
  suppliedPayloadDigest: string | null;
  parsedData: Record<string, unknown> | null;
  schemaError: string | null;
};

const renumberedItemTables = {
  Part: "part",
  Material: "material",
  Tool: "tool",
  Consumable: "consumable"
} as const;

type ResolvedMasterRowContext = {
  defaultMethodType?: Database["public"]["Enums"]["methodType"] | null;
  renumber?: {
    table: (typeof renumberedItemTables)[keyof typeof renumberedItemTables];
    previous: string;
    next: string;
  };
  dimensionId?: string;
  locationId?: string;
  parentStorageUnitId?: string | null;
  paymentTermId?: string | null;
  taxCodeId?: string | null;
  itemPostingGroupId?: string | null;
  inventoryAccountId?: string | null;
  defaultTimezone?: string;
};

function extractRowEnvelopeMetadata(
  row: MigrationMasterDataRowInput
): Record<string, unknown> | undefined {
  const envelope: Record<string, unknown> = {};
  if (row.originalDate !== undefined) envelope.originalDate = row.originalDate;
  if (row.postingDate !== undefined) envelope.postingDate = row.postingDate;
  if (row.period !== undefined) envelope.period = row.period;
  if (row.currencyCode !== undefined) envelope.currencyCode = row.currencyCode;
  if (row.exchangeRate !== undefined) envelope.exchangeRate = row.exchangeRate;
  if (row.quantity !== undefined) envelope.quantity = row.quantity;
  if (row.unitOfMeasureCode !== undefined)
    envelope.unitOfMeasureCode = row.unitOfMeasureCode;
  if (row.amount !== undefined) envelope.amount = row.amount;
  if (row.dimensions !== undefined) envelope.dimensions = row.dimensions;
  if (row.supportingReferences !== undefined)
    envelope.supportingReferences = row.supportingReferences;
  return Object.keys(envelope).length > 0 ? envelope : undefined;
}

function defaultPartnerReadableId(row: NormalizedMasterDataRow): string {
  const explicit = row.parsedData?.readableId;
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return explicit.trim();
  }
  return row.allowDuplicateExternalId && row.crosswalkKey
    ? `${row.externalId}-${row.crosswalkKey}`
    : row.externalId;
}

// Dimensions belong to a company group. An editor may only learn which
// submitted IDs are fixed by an existing tag, never its journal or company.
async function referencedDimensionIds(
  db: Kysely<KyselyDatabase>,
  companyGroupId: string,
  entityType: "dimension" | "dimensionValue",
  ids: string[]
) {
  const column = entityType === "dimension" ? "tag.dimensionId" : "tag.valueId";
  const tags = await db
    .selectFrom("journalLineDimension as tag")
    .innerJoin("company", "company.id", "tag.companyId")
    .select((eb) => eb.ref(column).as("id"))
    .distinct()
    .where("company.companyGroupId", "=", companyGroupId)
    .where(column, "in", ids)
    // valueId is polymorphic. An unrelated entity can have the same ID.
    .$if(entityType === "dimensionValue", (query) =>
      query.where((eb) =>
        eb.exists(
          eb
            .selectFrom("dimensionValue as value")
            .select("value.id")
            .where("value.companyGroupId", "=", companyGroupId)
            .whereRef("value.id", "=", "tag.valueId")
            .whereRef("value.dimensionId", "=", "tag.dimensionId")
        )
      )
    )
    .execute();
  return new Set(tags.map(({ id }) => id));
}

async function loadAndPlanMasterDataBatch(
  db: Kysely<KyselyDatabase>,
  args: {
    ctx: ServiceContext;
    companyId: string;
    companyGroupId: string;
    integration: string;
    entityType: MigrationMasterDataEntityType;
    normalizedRows: readonly NormalizedMasterDataRow[];
    payloadBytes: number;
    updateOnNewRevision: boolean;
  }
) {
  const {
    companyId,
    companyGroupId,
    integration,
    entityType,
    normalizedRows,
    payloadBytes,
    updateOnNewRevision
  } = args;

  const mappedItems = new Map<
    string,
    Pick<
      Database["public"]["Tables"]["item"]["Row"],
      "type" | "readableId" | "revision"
    >
  >();
  const existingByExternalId = await loadMigrationMappingsByExternalIds(db, {
    companyId,
    integration,
    entityType,
    externalIds: normalizedRows.map((r) => r.externalId),
    checkLiveEntityIds: async (entityIds) => {
      if (entityType !== "item") {
        return fetchLiveMasterEntityIds(
          db,
          entityType,
          companyId,
          companyGroupId,
          entityIds
        );
      }
      // A renumbered item still belongs to its stored page. Check its
      // identity again under lock after taking the material number locks.
      const items = await inChunks([...entityIds].sort(), (ids) =>
        db
          .selectFrom("item")
          .select(["id", "type", "readableId", "revision"])
          .where("companyId", "=", companyId)
          .where("id", "in", ids)
          .execute()
      );
      for (const item of items) mappedItems.set(item.id, item);
      return new Set(mappedItems.keys());
    }
  });

  // Track which live entityId a mapped row already owns so natural-key checks
  // ignore its own row on skip/update paths.
  const ownedEntityIdByIndex = new Map<number, string>();
  const existingMappingByIndex = new Map<number, ExistingMigrationMapping>();
  for (const row of normalizedRows) {
    const live = (existingByExternalId.get(row.externalId) ?? []).filter(
      (m) => m.entityExists
    );
    const match = row.allowDuplicateExternalId
      ? live.find((m) => m.crosswalkKey === row.crosswalkKey)
      : live[0];
    if (match) {
      ownedEntityIdByIndex.set(row.index, match.entityId);
      existingMappingByIndex.set(row.index, match);
    }
  }

  const domainIssues = new Map<
    number,
    { code: MigrationRefusalCode; reason: string }
  >();
  const naturalKeyConflicts = new Map<
    number,
    { existingEntityId: string; reason: string }
  >();
  const resolvedByIndex = new Map<number, ResolvedMasterRowContext>();
  const dependencyDigestSnapshot: Record<string, unknown> = {};
  const naturalKeyDigestSnapshot: Record<string, unknown> = {};

  for (const row of normalizedRows) {
    if (row.schemaError) {
      domainIssues.set(row.index, {
        code: "MigrationBatchInvalid",
        reason: row.schemaError
      });
    }
  }

  const validRows = normalizedRows.filter((r) => r.parsedData !== null);

  switch (entityType) {
    case "dimension": {
      const names = [
        ...new Set(
          validRows.map((r) => String(r.parsedData!.name).toLowerCase())
        )
      ];
      const existingRows =
        names.length === 0
          ? []
          : await inChunks(names, (chunk) =>
              db
                .selectFrom("dimension")
                .select(["id", "name"])
                .where("companyGroupId", "=", companyGroupId)
                .where(sql<string>`lower("name")`, "in", chunk)
                .execute()
            );
      const idByName = new Map(
        existingRows.map((r) => [r.name.toLowerCase(), r.id])
      );
      naturalKeyDigestSnapshot.dimensions = existingRows
        .map((r) => ({ id: r.id, name: r.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenNames = new Set<string>();
      for (const row of validRows) {
        const lower = String(row.parsedData!.name).toLowerCase();
        const existingId = idByName.get(lower);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Dimension "${row.parsedData!.name}" already exists in this company group.`
          });
        } else if (seenNames.has(lower)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate dimension name "${row.parsedData!.name}" within batch.`
          });
        } else {
          seenNames.add(lower);
        }
      }
      break;
    }

    case "dimensionValue": {
      const directDimIds = validRows
        .map((r) => r.parsedData!.dimensionId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extDimIds = validRows
        .map(
          (r) =>
            (r.parsedData!.dimensionExternalId as string | undefined) ??
            r.parentExternalId ??
            undefined
        )
        .filter((v): v is string => typeof v === "string" && v.length > 0);

      const [liveDirectDims, mappedDims] = await Promise.all([
        fetchLiveMasterEntityIds(
          db,
          "dimension",
          companyId,
          companyGroupId,
          directDimIds
        ),
        resolveMigrationExternalIds(db, {
          companyId,
          companyGroupId,
          integration,
          entityType: "dimension",
          externalIds: extDimIds
        })
      ]);
      dependencyDigestSnapshot.dimensions = {
        direct: [...liveDirectDims].sort(),
        mapped: [...mappedDims.entries()].sort(([a], [b]) => a.localeCompare(b))
      };

      const resolvedDimIds = new Set<string>();
      for (const row of validRows) {
        const directId = row.parsedData!.dimensionId as string | undefined;
        const extId =
          (row.parsedData!.dimensionExternalId as string | undefined) ??
          row.parentExternalId ??
          undefined;
        let dimensionId: string | undefined;
        if (directId) {
          if (liveDirectDims.has(directId)) dimensionId = directId;
        } else if (extId) {
          dimensionId = mappedDims.get(extId);
        }
        if (!dimensionId) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Parent dimension (${directId ?? extId ?? "unspecified"}) was not found in this company group.`
          });
        } else {
          resolvedDimIds.add(dimensionId);
          resolvedByIndex.set(row.index, { dimensionId });
        }
      }

      const existingValues =
        resolvedDimIds.size === 0
          ? []
          : await inChunks([...resolvedDimIds], (chunk) =>
              db
                .selectFrom("dimensionValue")
                .select(["id", "dimensionId", "name"])
                .where("companyGroupId", "=", companyGroupId)
                .where("dimensionId", "in", chunk)
                .execute()
            );
      const idByKey = new Map(
        existingValues.map((v) => [
          `${v.dimensionId}\0${v.name.toLowerCase()}`,
          v.id
        ])
      );
      naturalKeyDigestSnapshot.dimensionValues = existingValues
        .map((v) => ({ id: v.id, dimensionId: v.dimensionId, name: v.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenKeys = new Set<string>();
      for (const row of validRows) {
        const resolved = resolvedByIndex.get(row.index);
        if (!resolved?.dimensionId) continue;
        const key = `${resolved.dimensionId}\0${String(row.parsedData!.name).toLowerCase()}`;
        const existingId = idByKey.get(key);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Dimension value "${row.parsedData!.name}" already exists on dimension "${resolved.dimensionId}".`
          });
        } else if (seenKeys.has(key)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate dimension value "${row.parsedData!.name}" for the same dimension within batch.`
          });
        } else {
          seenKeys.add(key);
        }
      }
      break;
    }

    case "taxCode": {
      const countryCodes = [
        ...new Set(
          validRows
            .map((r) => r.parsedData!.countryCode)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
        )
      ];
      const accountIds = [
        ...new Set(
          validRows.flatMap((r) => {
            const comps =
              (r.parsedData!.components as
                | Array<{
                    taxReceivedAccountId?: string | null;
                    taxPaidAccountId?: string | null;
                  }>
                | undefined) ?? [];
            return comps.flatMap((c) =>
              [c.taxReceivedAccountId, c.taxPaidAccountId].filter(
                (id): id is string => typeof id === "string" && id.length > 0
              )
            );
          })
        )
      ];
      const names = [
        ...new Set(validRows.map((r) => String(r.parsedData!.name)))
      ];

      const [countryRows, accountRows, existingCodes] = await Promise.all([
        countryCodes.length === 0
          ? []
          : inChunks(countryCodes, (chunk) =>
              db
                .selectFrom("country")
                .select("alpha2")
                .where("alpha2", "in", chunk)
                .execute()
            ),
        accountIds.length === 0
          ? []
          : inChunks(accountIds, (chunk) =>
              db
                .selectFrom("account")
                .select("id")
                .where("companyGroupId", "=", companyGroupId)
                .where("id", "in", chunk)
                .execute()
            ),
        names.length === 0
          ? []
          : inChunks(names, (chunk) =>
              db
                .selectFrom("taxCode")
                .select(["id", "name"])
                .where("companyId", "=", companyId)
                .where("name", "in", chunk)
                .execute()
            )
      ]);
      const validCountries = new Set(countryRows.map((c) => c.alpha2));
      const validAccounts = new Set(accountRows.map((a) => a.id));
      const idByName = new Map(existingCodes.map((c) => [c.name, c.id]));

      dependencyDigestSnapshot.countries = [...validCountries].sort();
      dependencyDigestSnapshot.accounts = [...validAccounts].sort();
      naturalKeyDigestSnapshot.taxCodes = existingCodes
        .map((c) => ({ id: c.id, name: c.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenNames = new Set<string>();
      for (const row of validRows) {
        const data = row.parsedData!;
        if (
          typeof data.countryCode === "string" &&
          !validCountries.has(data.countryCode)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Country "${data.countryCode}" does not exist.`
          });
          continue;
        }
        const comps =
          (data.components as
            | Array<{
                taxReceivedAccountId?: string | null;
                taxPaidAccountId?: string | null;
              }>
            | undefined) ?? [];
        const missingAcct = comps
          .flatMap((c) => [c.taxReceivedAccountId, c.taxPaidAccountId])
          .find(
            (id): id is string =>
              typeof id === "string" && id.length > 0 && !validAccounts.has(id)
          );
        if (missingAcct) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `GL account "${missingAcct}" referenced by taxCode component was not found in this company group.`
          });
          continue;
        }
        const name = String(data.name);
        const existingId = idByName.get(name);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Tax code "${name}" already exists in this company.`
          });
        } else if (seenNames.has(name)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate tax code name "${name}" within batch.`
          });
        } else {
          seenNames.add(name);
        }
      }
      break;
    }

    case "paymentTerm": {
      const names = [
        ...new Set(validRows.map((r) => String(r.parsedData!.name)))
      ];
      const existingTerms =
        names.length === 0
          ? []
          : await inChunks(names, (chunk) =>
              db
                .selectFrom("paymentTerm")
                .select(["id", "name", "active"])
                .where("companyId", "=", companyId)
                .where("name", "in", chunk)
                .execute()
            );
      const idByKey = new Map(
        existingTerms.map((t) => [`${t.name}\0${t.active}`, t.id])
      );
      naturalKeyDigestSnapshot.paymentTerms = existingTerms
        .map((t) => ({ id: t.id, name: t.name, active: t.active }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenKeys = new Set<string>();
      for (const row of validRows) {
        const name = String(row.parsedData!.name);
        const active =
          typeof row.parsedData!.active === "boolean"
            ? row.parsedData!.active
            : true;
        const key = `${name}\0${active}`;
        const existingId = idByKey.get(key);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Payment term "${name}" already exists in this company.`
          });
        } else if (seenKeys.has(key)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate payment term "${name}" within batch.`
          });
        } else {
          seenKeys.add(key);
        }
      }
      break;
    }

    case "unitOfMeasure": {
      const codes = [
        ...new Set(
          validRows.map((r) => String(r.parsedData!.code).toLowerCase())
        )
      ];
      const existingUnits =
        codes.length === 0
          ? []
          : await inChunks(codes, (chunk) =>
              db
                .selectFrom("unitOfMeasure")
                .select(["id", "code"])
                .where("companyId", "=", companyId)
                .where(sql<string>`lower("code")`, "in", chunk)
                .execute()
            );
      const idByCode = new Map(
        existingUnits.map((u) => [u.code.toLowerCase(), u.id])
      );
      naturalKeyDigestSnapshot.units = existingUnits
        .map((u) => ({ id: u.id, code: u.code }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenCodes = new Set<string>();
      for (const row of validRows) {
        const code = String(row.parsedData!.code);
        const lower = code.toLowerCase();
        const existingId = idByCode.get(lower);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Unit of measure code "${code}" already exists in this company.`
          });
        } else if (seenCodes.has(lower)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate unit of measure code "${code}" within batch.`
          });
        } else {
          seenCodes.add(lower);
        }
      }
      break;
    }

    case "itemPostingGroup": {
      const names = [
        ...new Set(
          validRows.map((r) => String(r.parsedData!.name).toLowerCase())
        )
      ];
      const existingGroups =
        names.length === 0
          ? []
          : await inChunks(names, (chunk) =>
              db
                .selectFrom("itemPostingGroup")
                .select(["id", "name"])
                .where("companyId", "=", companyId)
                .where(sql<string>`lower("name")`, "in", chunk)
                .execute()
            );
      const idByName = new Map(
        existingGroups.map((g) => [g.name.toLowerCase(), g.id])
      );
      naturalKeyDigestSnapshot.itemPostingGroups = existingGroups
        .map((g) => ({ id: g.id, name: g.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenNames = new Set<string>();
      for (const row of validRows) {
        const lower = String(row.parsedData!.name).toLowerCase();
        const existingId = idByName.get(lower);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Item posting group "${row.parsedData!.name}" already exists in this company.`
          });
        } else if (seenNames.has(lower)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate item posting group "${row.parsedData!.name}" within batch.`
          });
        } else {
          seenNames.add(lower);
        }
      }
      break;
    }

    case "location": {
      const countryCodes = [
        ...new Set(
          validRows
            .map((r) => r.parsedData!.countryCode)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
        )
      ];
      const names = [
        ...new Set(validRows.map((r) => String(r.parsedData!.name)))
      ];
      const [companyRow, countryRows, existingLocations] = await Promise.all([
        db
          .selectFrom("company")
          .select("timezone")
          .where("id", "=", companyId)
          .executeTakeFirst(),
        countryCodes.length === 0
          ? []
          : inChunks(countryCodes, (chunk) =>
              db
                .selectFrom("country")
                .select("alpha2")
                .where("alpha2", "in", chunk)
                .execute()
            ),
        names.length === 0
          ? []
          : inChunks(names, (chunk) =>
              db
                .selectFrom("location")
                .select(["id", "name"])
                .where("companyId", "=", companyId)
                .where("name", "in", chunk)
                .execute()
            )
      ]);
      const defaultTimezone = companyRow?.timezone || "UTC";
      const validCountries = new Set(countryRows.map((c) => c.alpha2));
      const idByName = new Map(existingLocations.map((l) => [l.name, l.id]));

      dependencyDigestSnapshot.countries = [...validCountries].sort();
      naturalKeyDigestSnapshot.locations = existingLocations
        .map((l) => ({ id: l.id, name: l.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenNames = new Set<string>();
      for (const row of validRows) {
        const data = row.parsedData!;
        if (
          typeof data.countryCode === "string" &&
          !validCountries.has(data.countryCode)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Country "${data.countryCode}" does not exist.`
          });
          continue;
        }
        resolvedByIndex.set(row.index, { defaultTimezone });
        const name = String(data.name);
        const existingId = idByName.get(name);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Location "${name}" already exists in this company.`
          });
        } else if (seenNames.has(name)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate location name "${name}" within batch.`
          });
        } else {
          seenNames.add(name);
        }
      }
      break;
    }

    case "storageUnit": {
      const directLocationIds = validRows
        .map((r) => r.parsedData!.locationId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extLocationIds = validRows
        .map(
          (r) =>
            (r.parsedData!.locationExternalId as string | undefined) ??
            r.parentExternalId ??
            undefined
        )
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const directParentUnitIds = validRows
        .map((r) => r.parsedData!.parentStorageUnitId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extParentUnitIds = validRows
        .map((r) => r.parsedData!.parentStorageUnitExternalId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);

      const [liveLocations, mappedLocations, mappedParentUnits] =
        await Promise.all([
          fetchLiveMasterEntityIds(
            db,
            "location",
            companyId,
            companyGroupId,
            directLocationIds
          ),
          resolveMigrationExternalIds(db, {
            companyId,
            companyGroupId,
            integration,
            entityType: "location",
            externalIds: extLocationIds
          }),
          resolveMigrationExternalIds(db, {
            companyId,
            companyGroupId,
            integration,
            entityType: "storageUnit",
            externalIds: extParentUnitIds
          })
        ]);

      const candidateParentUnitIds = [
        ...new Set([...directParentUnitIds, ...mappedParentUnits.values()])
      ];
      const parentUnitRows =
        candidateParentUnitIds.length === 0
          ? []
          : await inChunks(candidateParentUnitIds, (chunk) =>
              db
                .selectFrom("storageUnit")
                .select(["id", "locationId"])
                .where("companyId", "=", companyId)
                .where("id", "in", chunk)
                .execute()
            );
      const parentUnitLocationById = new Map(
        parentUnitRows.map((u) => [u.id, u.locationId])
      );

      dependencyDigestSnapshot.locations = {
        direct: [...liveLocations].sort(),
        mapped: [...mappedLocations.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        )
      };
      dependencyDigestSnapshot.parentUnits = parentUnitRows
        .map((u) => ({ id: u.id, locationId: u.locationId }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const resolvedLocationIds = new Set<string>();
      for (const row of validRows) {
        const data = row.parsedData!;
        const directLoc = data.locationId as string | undefined;
        const extLoc =
          (data.locationExternalId as string | undefined) ??
          row.parentExternalId ??
          undefined;
        let locationId: string | undefined;
        if (directLoc) {
          if (liveLocations.has(directLoc)) locationId = directLoc;
        } else if (extLoc) {
          locationId = mappedLocations.get(extLoc);
        }
        if (!locationId) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Location (${directLoc ?? extLoc ?? "unspecified"}) was not found in this company.`
          });
          continue;
        }

        let parentStorageUnitId: string | null = null;
        const directParent = data.parentStorageUnitId as
          | string
          | null
          | undefined;
        const extParent = data.parentStorageUnitExternalId as
          | string
          | null
          | undefined;
        if (directParent) {
          const parentLoc = parentUnitLocationById.get(directParent);
          if (!parentLoc) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Parent storage unit "${directParent}" was not found in this company.`
            });
            continue;
          }
          if (parentLoc !== locationId) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Parent storage unit "${directParent}" belongs to a different location.`
            });
            continue;
          }
          parentStorageUnitId = directParent;
        } else if (extParent) {
          const mappedParent = mappedParentUnits.get(extParent);
          const parentLoc = mappedParent
            ? parentUnitLocationById.get(mappedParent)
            : undefined;
          if (!mappedParent || !parentLoc) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Parent storage unit externalId "${extParent}" was not found in this company.`
            });
            continue;
          }
          if (parentLoc !== locationId) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Parent storage unit "${extParent}" belongs to a different location.`
            });
            continue;
          }
          parentStorageUnitId = mappedParent;
        }

        resolvedLocationIds.add(locationId);
        resolvedByIndex.set(row.index, { locationId, parentStorageUnitId });
      }

      const existingUnits =
        resolvedLocationIds.size === 0
          ? []
          : await inChunks([...resolvedLocationIds], (chunk) =>
              db
                .selectFrom("storageUnit")
                .select(["id", "locationId", "name"])
                .where("companyId", "=", companyId)
                .where("locationId", "in", chunk)
                .execute()
            );
      const idByKey = new Map(
        existingUnits.map((u) => [`${u.locationId}\0${u.name}`, u.id])
      );
      naturalKeyDigestSnapshot.storageUnits = existingUnits
        .map((u) => ({ id: u.id, locationId: u.locationId, name: u.name }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenKeys = new Set<string>();
      for (const row of validRows) {
        const resolved = resolvedByIndex.get(row.index);
        if (!resolved?.locationId) continue;
        const name = String(row.parsedData!.name);
        const key = `${resolved.locationId}\0${name}`;
        const existingId = idByKey.get(key);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Storage unit "${name}" already exists at location "${resolved.locationId}".`
          });
        } else if (seenKeys.has(key)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate storage unit "${name}" at the same location within batch.`
          });
        } else {
          seenKeys.add(key);
        }
      }
      break;
    }

    case "customer":
    case "supplier": {
      const currencyCodes = [
        ...new Set(
          validRows
            .map((r) => r.parsedData!.currencyCode)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
        )
      ];
      const directPtIds = validRows
        .map((r) => r.parsedData!.paymentTermId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extPtIds = validRows
        .map((r) => r.parsedData!.paymentTermExternalId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const directTcIds = validRows
        .map((r) => r.parsedData!.taxCodeId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extTcIds = validRows
        .map((r) => r.parsedData!.taxCodeExternalId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const names = [
        ...new Set(validRows.map((r) => String(r.parsedData!.name)))
      ];
      const readableIds = [
        ...new Set(validRows.map((r) => defaultPartnerReadableId(r)))
      ];

      const [
        currencyRows,
        livePtIds,
        mappedPtIds,
        liveTcIds,
        mappedTcIds,
        existingByName,
        existingByReadableId
      ] = await Promise.all([
        currencyCodes.length === 0
          ? []
          : inChunks(currencyCodes, (chunk) =>
              db
                .selectFrom("currency")
                .select("code")
                .where("companyGroupId", "=", companyGroupId)
                .where("code", "in", chunk)
                .execute()
            ),
        fetchLiveMasterEntityIds(
          db,
          "paymentTerm",
          companyId,
          companyGroupId,
          directPtIds
        ),
        resolveMigrationExternalIds(db, {
          companyId,
          companyGroupId,
          integration,
          entityType: "paymentTerm",
          externalIds: extPtIds
        }),
        fetchLiveMasterEntityIds(
          db,
          "taxCode",
          companyId,
          companyGroupId,
          directTcIds
        ),
        resolveMigrationExternalIds(db, {
          companyId,
          companyGroupId,
          integration,
          entityType: "taxCode",
          externalIds: extTcIds
        }),
        names.length === 0
          ? []
          : inChunks(names, (chunk) =>
              entityType === "customer"
                ? db
                    .selectFrom("customer")
                    .select(["id", "name", "readableId"])
                    .where("companyId", "=", companyId)
                    .where("name", "in", chunk)
                    .execute()
                : db
                    .selectFrom("supplier")
                    .select(["id", "name", "readableId"])
                    .where("companyId", "=", companyId)
                    .where("name", "in", chunk)
                    .execute()
            ),
        readableIds.length === 0
          ? []
          : inChunks(readableIds, (chunk) =>
              entityType === "customer"
                ? db
                    .selectFrom("customer")
                    .select(["id", "name", "readableId"])
                    .where("companyId", "=", companyId)
                    .where("readableId", "in", chunk)
                    .execute()
                : db
                    .selectFrom("supplier")
                    .select(["id", "name", "readableId"])
                    .where("companyId", "=", companyId)
                    .where("readableId", "in", chunk)
                    .execute()
            )
      ]);

      const validCurrencies = new Set(currencyRows.map((c) => c.code));
      const idByName = new Map(existingByName.map((r) => [r.name, r.id]));
      const idByReadableId = new Map(
        existingByReadableId.map((r) => [r.readableId, r.id])
      );

      dependencyDigestSnapshot.currencies = [...validCurrencies].sort();
      dependencyDigestSnapshot.paymentTerms = {
        direct: [...livePtIds].sort(),
        mapped: [...mappedPtIds.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        )
      };
      dependencyDigestSnapshot.taxCodes = {
        direct: [...liveTcIds].sort(),
        mapped: [...mappedTcIds.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        )
      };
      naturalKeyDigestSnapshot.partners = [
        ...existingByName,
        ...existingByReadableId
      ]
        .map((r) => ({ id: r.id, name: r.name, readableId: r.readableId }))
        .sort((a, b) => a.id.localeCompare(b.id));

      const seenNames = new Set<string>();
      const seenReadableIds = new Set<string>();
      for (const row of validRows) {
        const data = row.parsedData!;
        if (
          typeof data.currencyCode === "string" &&
          !validCurrencies.has(data.currencyCode)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Currency "${data.currencyCode}" does not exist in this company group.`
          });
          continue;
        }

        let paymentTermId: string | null = null;
        if (typeof data.paymentTermId === "string") {
          if (!livePtIds.has(data.paymentTermId)) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Payment term "${data.paymentTermId}" was not found in this company.`
            });
            continue;
          }
          paymentTermId = data.paymentTermId;
        } else if (typeof data.paymentTermExternalId === "string") {
          const mapped = mappedPtIds.get(data.paymentTermExternalId);
          if (!mapped) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Payment term externalId "${data.paymentTermExternalId}" was not found in this company.`
            });
            continue;
          }
          paymentTermId = mapped;
        }

        let taxCodeId: string | null = null;
        if (typeof data.taxCodeId === "string") {
          if (!liveTcIds.has(data.taxCodeId)) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Tax code "${data.taxCodeId}" was not found in this company.`
            });
            continue;
          }
          taxCodeId = data.taxCodeId;
        } else if (typeof data.taxCodeExternalId === "string") {
          const mapped = mappedTcIds.get(data.taxCodeExternalId);
          if (!mapped) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Tax code externalId "${data.taxCodeExternalId}" was not found in this company.`
            });
            continue;
          }
          taxCodeId = mapped;
        }

        resolvedByIndex.set(row.index, { paymentTermId, taxCodeId });

        const name = String(data.name);
        const readableId = defaultPartnerReadableId(row);
        const ownedId = ownedEntityIdByIndex.get(row.index);
        const existingNameId = idByName.get(name);
        const existingReadable = idByReadableId.get(readableId);

        if (existingNameId && existingNameId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingNameId,
            reason: `${entityType === "customer" ? "Customer" : "Supplier"} name "${name}" already exists in this company.`
          });
        } else if (existingReadable && existingReadable !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingReadable,
            reason: `${entityType === "customer" ? "Customer" : "Supplier"} readableId "${readableId}" already exists in this company.`
          });
        } else if (seenNames.has(name)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate ${entityType} name "${name}" within batch.`
          });
        } else if (seenReadableIds.has(readableId)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate ${entityType} readableId "${readableId}" within batch.`
          });
        } else {
          seenNames.add(name);
          seenReadableIds.add(readableId);
        }
      }
      break;
    }

    case "item": {
      const gate: PageGate = {};
      const renumbers = new Map<
        number,
        NonNullable<ResolvedMasterRowContext["renumber"]>
      >();
      const requestedNumbers = new Map<string, number>();
      for (const row of validRows) {
        const owned = ownedEntityIdByIndex.get(row.index);
        const item = owned ? mappedItems.get(owned) : undefined;
        const stored = item?.type;
        const supplied = row.parsedData!.type;
        const type = stored ?? String(supplied ?? "Part");
        const key = `${type}\0${row.parsedData!.readableId}`;
        requestedNumbers.set(key, (requestedNumbers.get(key) ?? 0) + 1);
        const page = ITEM_TYPE_PAGES[type];
        if (!page)
          throw new MigrationBatchInvalid({ message: "Unknown item type." });
        gate[page] = "Edit";
        if (stored && supplied && stored !== supplied) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Cannot change the type of mapped item "${row.externalId}".`
          });
        } else if (item && item.readableId !== row.parsedData!.readableId) {
          if (item.type === "Service" || item.type === "Fixture") {
            domainIssues.set(row.index, {
              code: "MigrationBatchInvalid",
              reason: `Rename this ${item.type} in Items before importing its new number.`
            });
          } else {
            renumbers.set(row.index, {
              table: renumberedItemTables[item.type],
              previous: item.readableId,
              next: String(row.parsedData!.readableId)
            });
          }
        }
      }
      if (validRows.length) {
        const denied = args.ctx.lacks(gate);
        if (denied) throw denied;
      }
      if (db.isTransaction && renumbers.size > 0) {
        const materials = [...renumbers.values()].filter(
          (row) => row.table === "material"
        );
        await lockMaterialReadableIds(
          db as KyselyTx,
          companyId,
          materials.flatMap((row) => [row.previous, row.next])
        );
      }
      const uomCodes = [
        ...new Set(
          validRows
            .map((r) => r.parsedData!.unitOfMeasureCode)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
        )
      ];
      const directPgIds = validRows
        .map((r) => r.parsedData!.itemPostingGroupId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const extPgIds = validRows
        .map((r) => r.parsedData!.itemPostingGroupExternalId)
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const accountIds = [
        ...new Set(
          validRows
            .map((r) => r.parsedData!.inventoryAccountId)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
        )
      ];
      const readableIds = [
        ...new Set([
          ...validRows.map((r) => String(r.parsedData!.readableId)),
          ...[...renumbers.values()].map((row) => row.previous)
        ])
      ].sort();

      const [uomRows, livePgIds, mappedPgIds, accountRows, existingItems] =
        await Promise.all([
          uomCodes.length === 0
            ? []
            : inChunks(uomCodes, (chunk) =>
                db
                  .selectFrom("unitOfMeasure")
                  .select("code")
                  .where("companyId", "=", companyId)
                  .where("code", "in", chunk)
                  .execute()
              ),
          fetchLiveMasterEntityIds(
            db,
            "itemPostingGroup",
            companyId,
            companyGroupId,
            directPgIds
          ),
          resolveMigrationExternalIds(db, {
            companyId,
            companyGroupId,
            integration,
            entityType: "itemPostingGroup",
            externalIds: extPgIds
          }),
          accountIds.length === 0
            ? []
            : inChunks(accountIds, (chunk) =>
                db
                  .selectFrom("account")
                  .select("id")
                  .where("companyGroupId", "=", companyGroupId)
                  .where("id", "in", chunk)
                  .execute()
              ),
          readableIds.length === 0
            ? []
            : inChunks(readableIds, (chunk) =>
                db
                  .selectFrom("item")
                  .select([
                    "id",
                    "readableId",
                    "revision",
                    "type",
                    "replenishmentSystem",
                    "defaultMethodType",
                    "sourcingType"
                  ])
                  .where("companyId", "=", companyId)
                  .where("readableId", "in", chunk)
                  .$if(db.isTransaction && mappedItems.size > 0, (query) =>
                    query.orderBy("readableId").orderBy("id").forUpdate()
                  )
                  .execute()
              )
        ]);

      const validUoms = new Set(uomRows.map((u) => u.code));
      const validAccounts = new Set(accountRows.map((a) => a.id));
      const idByKey = new Map(
        existingItems.map((i) => [
          `${i.readableId}\0${i.revision ?? "0"}\0${i.type}`,
          i.id
        ])
      );

      dependencyDigestSnapshot.uoms = [...validUoms].sort();
      dependencyDigestSnapshot.postingGroups = {
        direct: [...livePgIds].sort(),
        mapped: [...mappedPgIds.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        )
      };
      dependencyDigestSnapshot.accounts = [...validAccounts].sort();
      naturalKeyDigestSnapshot.items = existingItems
        .slice()
        .sort((a, b) => a.id.localeCompare(b.id));

      const currentItems = new Map(
        existingItems.map((item) => [item.id, item])
      );
      const itemsByNumber = Map.groupBy(
        existingItems,
        (item) => `${item.type}\0${item.readableId}`
      );
      for (const [index, move] of renumbers) {
        const item = mappedItems.get(ownedEntityIdByIndex.get(index)!)!;
        const from = `${item.type}\0${move.previous}`;
        const to = `${item.type}\0${move.next}`;
        // A type row serves all revisions. A row import cannot renumber
        // siblings or merge their properties into a different item.
        if (
          itemsByNumber.get(from)?.length !== 1 ||
          itemsByNumber.has(to) ||
          requestedNumbers.has(from) ||
          requestedNumbers.get(to) !== 1
        ) {
          domainIssues.set(index, {
            code: "MigrationBatchInvalid",
            reason: `Cannot renumber "${move.previous}" to "${move.next}" because another revision uses one of these numbers. Rename the item in Items first.`
          });
        }
      }
      const seenKeys = new Set<string>();
      for (const row of validRows) {
        const data = row.parsedData!;
        if (
          typeof data.unitOfMeasureCode === "string" &&
          !validUoms.has(data.unitOfMeasureCode)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Unit of measure "${data.unitOfMeasureCode}" does not exist in this company.`
          });
          continue;
        }
        if (
          typeof data.inventoryAccountId === "string" &&
          !validAccounts.has(data.inventoryAccountId)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationDependencyMissing",
            reason: `Inventory GL account "${data.inventoryAccountId}" was not found in this company group.`
          });
          continue;
        }

        let itemPostingGroupId: string | null | undefined =
          data.itemPostingGroupId === null ||
          data.itemPostingGroupExternalId === null
            ? null
            : undefined;
        if (typeof data.itemPostingGroupId === "string") {
          if (!livePgIds.has(data.itemPostingGroupId)) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Item posting group "${data.itemPostingGroupId}" was not found in this company.`
            });
            continue;
          }
          itemPostingGroupId = data.itemPostingGroupId;
        } else if (typeof data.itemPostingGroupExternalId === "string") {
          const mapped = mappedPgIds.get(data.itemPostingGroupExternalId);
          if (!mapped) {
            domainIssues.set(row.index, {
              code: "MigrationDependencyMissing",
              reason: `Item posting group externalId "${data.itemPostingGroupExternalId}" was not found in this company.`
            });
            continue;
          }
          itemPostingGroupId = mapped;
        }

        const ownedId = ownedEntityIdByIndex.get(row.index);
        const current = ownedId ? currentItems.get(ownedId) : undefined;
        const replenishmentSystem =
          (data.replenishmentSystem as string | undefined) ??
          current?.replenishmentSystem ??
          "Buy";
        const derived =
          typeof data.sourcingType === "string"
            ? deriveItemMethodUpdate("sourcingType", data.sourcingType)
                .itemUpdate.defaultMethodType
            : undefined;
        if (
          derived &&
          data.defaultMethodType !== undefined &&
          data.defaultMethodType !== derived
        ) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Sourcing "${data.sourcingType}" requires method "${derived}".`
          });
          continue;
        }
        const defaultMethodType =
          derived ??
          (data.defaultMethodType as ResolvedMasterRowContext["defaultMethodType"]);
        if (
          defaultMethodType &&
          !getValidMethodTypes(replenishmentSystem).includes(defaultMethodType)
        ) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Default method type "${defaultMethodType}" is not valid for replenishmentSystem "${replenishmentSystem}".`
          });
          continue;
        }

        resolvedByIndex.set(row.index, {
          renumber: renumbers.get(row.index),
          defaultMethodType,
          itemPostingGroupId,
          inventoryAccountId:
            (data.inventoryAccountId as string | null | undefined) ?? null
        });

        const readableId = String(data.readableId);
        const stored = ownedId ? mappedItems.get(ownedId) : undefined;
        if (
          stored &&
          !domainIssues.has(row.index) &&
          (current?.type !== stored.type ||
            current.readableId !== stored.readableId ||
            current.revision !== stored.revision)
        ) {
          throw new StaleConfirmation({
            integration,
            entityType,
            message:
              "A mapped item changed during import. Preview the batch again."
          });
        }
        const revision = data.revision ?? stored?.revision ?? "0";
        const type = stored?.type ?? data.type ?? "Part";
        const key = `${readableId}\0${revision}\0${type}`;
        const existingId = idByKey.get(key);
        if (existingId && existingId !== ownedId) {
          naturalKeyConflicts.set(row.index, {
            existingEntityId: existingId,
            reason: `Item "${readableId}" (rev ${revision}, ${type}) already exists in this company.`
          });
        } else if (seenKeys.has(key)) {
          domainIssues.set(row.index, {
            code: "MigrationBatchInvalid",
            reason: `Duplicate item "${readableId}" (rev ${revision}, ${type}) within batch.`
          });
        } else {
          seenKeys.add(key);
        }
      }
      break;
    }
  }

  if (
    updateOnNewRevision &&
    (entityType === "dimension" || entityType === "dimensionValue")
  ) {
    const changes = validRows.flatMap((row) => {
      const mapped = existingMappingByIndex.get(row.index);
      const target =
        entityType === "dimension"
          ? row.parsedData!.entityType
          : resolvedByIndex.get(row.index)?.dimensionId;
      if (!mapped || mapped.payloadDigest === row.payloadDigest || !target)
        return [];
      return [{ index: row.index, id: mapped.entityId, target }];
    });
    if (changes.length) {
      const ids = [...new Set(changes.map((change) => change.id))].sort();
      // Historical journals and opening jobs take shared locks in this order.
      // A second statement after the wait sees the tags they just committed.
      const current =
        entityType === "dimension"
          ? await db
              .selectFrom("dimension")
              .select(["id", "entityType as target"])
              .where("companyGroupId", "=", companyGroupId)
              .where("id", "in", ids)
              .orderBy("id")
              .$if(db.isTransaction, (q) => q.forUpdate())
              .execute()
          : await db
              .selectFrom("dimensionValue")
              .select(["id", "dimensionId as target"])
              .where("companyGroupId", "=", companyGroupId)
              .where("id", "in", ids)
              .orderBy("id")
              .$if(db.isTransaction, (q) => q.forUpdate())
              .execute();
      dependencyDigestSnapshot.mappedDimensions = current;
      const targets = new Map(current.map((row) => [row.id, row.target]));
      const moved = changes.filter(
        ({ id, target }) => targets.get(id) !== target
      );
      if (moved.length) {
        const referenced = await referencedDimensionIds(
          db,
          companyGroupId,
          entityType,
          moved.map(({ id }) => id)
        );
        for (const { index, id } of moved) {
          if (referenced.has(id)) {
            domainIssues.set(index, {
              code: "MigrationBatchInvalid",
              reason:
                entityType === "dimension"
                  ? "A journal uses this dimension. Its type cannot change."
                  : "A journal uses this value. Its parent dimension cannot change."
            });
          }
        }
      }
    }
  }

  const plannerInputs: MigrationPlannerRowInput[] = normalizedRows.map(
    (row) => ({
      index: row.index,
      externalId: row.externalId,
      sourceRevision: row.sourceRevision,
      payloadDigest: row.payloadDigest,
      suppliedPayloadDigest: row.suppliedPayloadDigest,
      allowDuplicateExternalId: row.allowDuplicateExternalId,
      crosswalkKey: row.crosswalkKey,
      domainIssue: domainIssues.get(row.index) ?? null,
      naturalKeyConflict: naturalKeyConflicts.get(row.index) ?? null
    })
  );

  const plan = planMigrationBatchRows({
    rows: plannerInputs,
    existingByExternalId,
    payloadBytes,
    updateOnNewRevision
  });

  const existingFlat = [...existingByExternalId.values()].flat();
  const beforeDigest = computeMigrationBeforeDigest({
    existingMappings: existingFlat,
    dependencies: dependencyDigestSnapshot,
    naturalKeys: naturalKeyDigestSnapshot
  });
  const resultDigest = computeMigrationResultDigest(plan.rows);
  const planDigest = computeMigrationPlanDigest(plan.rows);

  return {
    plan,
    existingByExternalId,
    existingMappingByIndex,
    resolvedByIndex,
    digests: {
      before: beforeDigest,
      result: resultDigest,
      plan: planDigest
    }
  };
}

async function applyMasterDataBatchWrites(
  trx: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    userId: string;
    now: string;
    entityType: MigrationMasterDataEntityType;
    normalizedRows: readonly NormalizedMasterDataRow[];
    planRows: readonly MigrationRowPlan[];
    resolvedByIndex: ReadonlyMap<number, ResolvedMasterRowContext>;
  }
): Promise<Map<number, string>> {
  const {
    companyId,
    companyGroupId,
    userId,
    now,
    entityType,
    normalizedRows,
    planRows,
    resolvedByIndex
  } = args;

  const rowByIndex = new Map(normalizedRows.map((r) => [r.index, r]));
  function dataFor<E extends MigrationMasterDataEntityType>(
    type: E,
    row: MigrationRowPlan
  ) {
    const data = rowByIndex.get(row.index)?.parsedData;
    if (type !== entityType || !data)
      throw new Error("Missing validated migration data.");
    return data as z.output<(typeof migrationMasterDataRowDataValidators)[E]>;
  }
  const creates = planRows.filter((p) => p.disposition === "create");
  const updates = planRows.filter(
    (p) => p.disposition === "update" && p.entityId !== null
  );
  const entityIdByIndex = new Map<number, string>();

  switch (entityType) {
    case "dimension": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("dimension")
            .values(
              chunk.map((p) => {
                const data = dataFor(entityType, p);
                return {
                  companyGroupId,
                  name: data.name,
                  entityType: data.entityType ?? "Custom",
                  active: data.active ?? true,
                  required: data.required ?? false,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        const batchPayload = updates.map((p) => {
          const data = dataFor(entityType, p);
          return {
            id: p.entityId!,
            name: data.name,
            entityType: data.entityType ?? null,
            active: data.active ?? null,
            required: data.required ?? null
          };
        });
        const updated = await sql<{ id: string }>`
          UPDATE "dimension" AS t0
          SET "name" = r."name",
              "entityType" = COALESCE(r."entityType"::"dimensionEntityType", t0."entityType"),
              "active" = COALESCE(r."active", t0."active"),
              "required" = COALESCE(r."required", t0."required"),
              "updatedBy" = ${userId},
              "updatedAt" = ${now}
          FROM jsonb_to_recordset(${JSON.stringify(batchPayload)}::jsonb)
            AS r("id" text, "name" text, "entityType" text, "active" boolean, "required" boolean)
          WHERE t0."id" = r."id" AND t0."companyGroupId" = ${companyGroupId}
          RETURNING t0."id"
        `.execute(trx);
        if (updated.rows.length !== updates.length) {
          throw new ConflictError({
            message: "One or more dimensions changed during migration commit."
          });
        }
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "dimensionValue": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("dimensionValue")
            .values(
              chunk.map((p) => {
                const data = dataFor(entityType, p);
                const resolved = resolvedByIndex.get(p.index)!;
                return {
                  companyGroupId,
                  dimensionId: resolved.dimensionId!,
                  name: data.name,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        const batchPayload = updates.map((p) => {
          const data = dataFor(entityType, p);
          const resolved = resolvedByIndex.get(p.index)!;
          return {
            id: p.entityId!,
            name: data.name,
            dimensionId: resolved.dimensionId!
          };
        });
        const updated = await sql<{ id: string }>`
          UPDATE "dimensionValue" AS t0
          SET "name" = r."name",
              "dimensionId" = r."dimensionId",
              "updatedBy" = ${userId},
              "updatedAt" = ${now}
          FROM jsonb_to_recordset(${JSON.stringify(batchPayload)}::jsonb)
            AS r("id" text, "name" text, "dimensionId" text)
          WHERE t0."id" = r."id" AND t0."companyGroupId" = ${companyGroupId}
          RETURNING t0."id"
        `.execute(trx);
        if (updated.rows.length !== updates.length) {
          throw new ConflictError({
            message:
              "One or more dimension values changed during migration commit."
          });
        }
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "taxCode": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("taxCode")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                return {
                  companyId,
                  name: String(data.name),
                  description:
                    (data.description as string | null | undefined) ?? null,
                  calculationType:
                    (data.calculationType as Database["public"]["Enums"]["taxCalculationType"]) ??
                    "Normal",
                  reportingCategory:
                    (data.reportingCategory as Database["public"]["Enums"]["taxReportingCategory"]) ??
                    "Standard",
                  taxesShipping:
                    typeof data.taxesShipping === "boolean"
                      ? data.taxesShipping
                      : false,
                  invoiceMessage:
                    (data.invoiceMessage as string | null | undefined) ?? null,
                  countryCode:
                    (data.countryCode as string | null | undefined) ?? null,
                  state: (data.state as string | null | undefined) ?? null,
                  active: typeof data.active === "boolean" ? data.active : true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        const componentInserts: Insertable<
          KyselyDatabase["taxCodeComponent"]
        >[] = [];
        creates.forEach((p, i) => {
          const taxCodeId = inserted[i]!.id;
          entityIdByIndex.set(p.index, taxCodeId);
          const comps =
            (rowByIndex.get(p.index)!.parsedData!.components as
              | Array<{
                  name: string;
                  taxPercent: number;
                  recoverablePercent?: number;
                  sequence?: number;
                  isCompound?: boolean;
                  taxReceivedAccountId?: string | null;
                  taxPaidAccountId?: string | null;
                }>
              | undefined) ?? [];
          comps.forEach((c, compIdx) => {
            componentInserts.push({
              companyId,
              taxCodeId,
              name: c.name,
              taxPercent: c.taxPercent,
              recoverablePercent: c.recoverablePercent ?? 0,
              sequence: c.sequence ?? compIdx + 1,
              isCompound: c.isCompound ?? false,
              taxReceivedAccountId: c.taxReceivedAccountId ?? null,
              taxPaidAccountId: c.taxPaidAccountId ?? null,
              createdBy: userId,
              createdAt: now
            });
          });
        });
        if (componentInserts.length > 0) {
          await inChunks(componentInserts, (chunk) =>
            trx
              .insertInto("taxCodeComponent")
              .values(chunk)
              .returning("id")
              .execute()
          );
        }
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "taxCode",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            return {
              id: p.entityId!,
              data: {
                name: String(data.name),
                description:
                  (data.description as string | null | undefined) ?? null,
                ...(data.calculationType
                  ? {
                      calculationType:
                        data.calculationType as Database["public"]["Enums"]["taxCalculationType"]
                    }
                  : {}),
                ...(data.reportingCategory
                  ? {
                      reportingCategory:
                        data.reportingCategory as Database["public"]["Enums"]["taxReportingCategory"]
                    }
                  : {}),
                ...(typeof data.taxesShipping === "boolean"
                  ? { taxesShipping: data.taxesShipping }
                  : {}),
                invoiceMessage:
                  (data.invoiceMessage as string | null | undefined) ?? null,
                countryCode:
                  (data.countryCode as string | null | undefined) ?? null,
                state: (data.state as string | null | undefined) ?? null,
                ...(typeof data.active === "boolean"
                  ? { active: data.active }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        const componentReplaceIds: string[] = [];
        const replacementComponents: Insertable<
          KyselyDatabase["taxCodeComponent"]
        >[] = [];
        for (const p of updates) {
          entityIdByIndex.set(p.index, p.entityId!);
          const data = rowByIndex.get(p.index)!.parsedData!;
          if (Array.isArray(data.components)) {
            componentReplaceIds.push(p.entityId!);
            const comps = data.components as Array<{
              name: string;
              taxPercent: number;
              recoverablePercent?: number;
              sequence?: number;
              isCompound?: boolean;
              taxReceivedAccountId?: string | null;
              taxPaidAccountId?: string | null;
            }>;
            comps.forEach((c, compIdx) => {
              replacementComponents.push({
                companyId,
                taxCodeId: p.entityId!,
                name: c.name,
                taxPercent: c.taxPercent,
                recoverablePercent: c.recoverablePercent ?? 0,
                sequence: c.sequence ?? compIdx + 1,
                isCompound: c.isCompound ?? false,
                taxReceivedAccountId: c.taxReceivedAccountId ?? null,
                taxPaidAccountId: c.taxPaidAccountId ?? null,
                createdBy: userId,
                createdAt: now
              });
            });
          }
        }
        if (componentReplaceIds.length > 0) {
          await inChunks(componentReplaceIds, (chunk) =>
            trx
              .deleteFrom("taxCodeComponent")
              .where("taxCodeId", "in", chunk)
              .where("companyId", "=", companyId)
              .returning("id")
              .execute()
          );
        }
        if (replacementComponents.length > 0) {
          await inChunks(replacementComponents, (chunk) =>
            trx
              .insertInto("taxCodeComponent")
              .values(chunk)
              .returning("id")
              .execute()
          );
        }
      }
      break;
    }

    case "paymentTerm": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("paymentTerm")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                return {
                  companyId,
                  name: String(data.name),
                  daysDue: typeof data.daysDue === "number" ? data.daysDue : 0,
                  daysDiscount:
                    typeof data.daysDiscount === "number"
                      ? data.daysDiscount
                      : 0,
                  discountPercentage:
                    typeof data.discountPercentage === "number"
                      ? data.discountPercentage
                      : 0,
                  calculationMethod:
                    (data.calculationMethod as Database["public"]["Enums"]["paymentTermCalculationMethod"]) ??
                    "Net",
                  active: typeof data.active === "boolean" ? data.active : true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "paymentTerm",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            return {
              id: p.entityId!,
              data: {
                name: String(data.name),
                ...(typeof data.daysDue === "number"
                  ? { daysDue: data.daysDue }
                  : {}),
                ...(typeof data.daysDiscount === "number"
                  ? { daysDiscount: data.daysDiscount }
                  : {}),
                ...(typeof data.discountPercentage === "number"
                  ? { discountPercentage: data.discountPercentage }
                  : {}),
                ...(data.calculationMethod
                  ? {
                      calculationMethod:
                        data.calculationMethod as Database["public"]["Enums"]["paymentTermCalculationMethod"]
                    }
                  : {}),
                ...(typeof data.active === "boolean"
                  ? { active: data.active }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "unitOfMeasure": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("unitOfMeasure")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                return {
                  companyId,
                  code: String(data.code),
                  name: String(data.name),
                  active: typeof data.active === "boolean" ? data.active : true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "unitOfMeasure",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            return {
              id: p.entityId!,
              data: {
                code: String(data.code),
                name: String(data.name),
                ...(typeof data.active === "boolean"
                  ? { active: data.active }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "itemPostingGroup": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("itemPostingGroup")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                return {
                  companyId,
                  name: String(data.name),
                  description:
                    (data.description as string | null | undefined) ?? null,
                  active: typeof data.active === "boolean" ? data.active : true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "itemPostingGroup",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            return {
              id: p.entityId!,
              data: {
                name: String(data.name),
                description:
                  (data.description as string | null | undefined) ?? null,
                ...(typeof data.active === "boolean"
                  ? { active: data.active }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "location": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("location")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                const resolved = resolvedByIndex.get(p.index);
                return {
                  companyId,
                  name: String(data.name),
                  code: (data.code as string | null | undefined) ?? null,
                  addressLine1: (data.addressLine1 as string | undefined) ?? "",
                  addressLine2:
                    (data.addressLine2 as string | null | undefined) ?? null,
                  city: (data.city as string | undefined) ?? "",
                  stateProvince:
                    (data.stateProvince as string | null | undefined) ?? null,
                  postalCode: (data.postalCode as string | undefined) ?? "",
                  countryCode:
                    (data.countryCode as string | null | undefined) ?? null,
                  timezone:
                    (data.timezone as string | undefined) ??
                    resolved?.defaultTimezone ??
                    "UTC",
                  requiresStaffing:
                    typeof data.requiresStaffing === "boolean"
                      ? data.requiresStaffing
                      : false,
                  ...(typeof data.planningTimeFenceDays === "number"
                    ? { planningTimeFenceDays: data.planningTimeFenceDays }
                    : {}),
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "location",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            return {
              id: p.entityId!,
              data: {
                name: String(data.name),
                ...(data.code !== undefined
                  ? { code: data.code as string | null }
                  : {}),
                ...(data.addressLine1 !== undefined
                  ? { addressLine1: String(data.addressLine1) }
                  : {}),
                ...(data.addressLine2 !== undefined
                  ? { addressLine2: data.addressLine2 as string | null }
                  : {}),
                ...(data.city !== undefined ? { city: String(data.city) } : {}),
                ...(data.stateProvince !== undefined
                  ? { stateProvince: data.stateProvince as string | null }
                  : {}),
                ...(data.postalCode !== undefined
                  ? { postalCode: String(data.postalCode) }
                  : {}),
                ...(data.countryCode !== undefined
                  ? { countryCode: data.countryCode as string | null }
                  : {}),
                ...(data.timezone !== undefined
                  ? { timezone: String(data.timezone) }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "storageUnit": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("storageUnit")
            .values(
              chunk.map((p) => {
                const data = rowByIndex.get(p.index)!.parsedData!;
                const resolved = resolvedByIndex.get(p.index)!;
                return {
                  companyId,
                  name: String(data.name),
                  locationId: resolved.locationId!,
                  parentId: resolved.parentStorageUnitId ?? null,
                  nettable:
                    typeof data.nettable === "boolean" ? data.nettable : true,
                  kitRack:
                    typeof data.kitRack === "boolean" ? data.kitRack : false,
                  active: typeof data.active === "boolean" ? data.active : true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning("id")
            .execute()
        );
        creates.forEach((p, i) => {
          entityIdByIndex.set(p.index, inserted[i]!.id);
        });
      }
      if (updates.length > 0) {
        await updateRowsById(
          trx,
          "storageUnit",
          companyId,
          updates.map((p) => {
            const data = rowByIndex.get(p.index)!.parsedData!;
            const resolved = resolvedByIndex.get(p.index)!;
            return {
              id: p.entityId!,
              data: {
                name: String(data.name),
                locationId: resolved.locationId!,
                parentId: resolved.parentStorageUnitId ?? null,
                ...(typeof data.nettable === "boolean"
                  ? { nettable: data.nettable }
                  : {}),
                ...(typeof data.kitRack === "boolean"
                  ? { kitRack: data.kitRack }
                  : {}),
                ...(typeof data.active === "boolean"
                  ? { active: data.active }
                  : {}),
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        for (const p of updates) entityIdByIndex.set(p.index, p.entityId!);
      }
      break;
    }

    case "customer":
    case "supplier": {
      const paymentWrites: Array<{ entityId: string; paymentTermId: string }> =
        [];
      const taxWrites: Array<{
        entityId: string;
        taxId: string | null | undefined;
        taxCodeId: string | null | undefined;
      }> = [];

      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          entityType === "customer"
            ? trx
                .insertInto("customer")
                .values(
                  chunk.map((p) => {
                    const row = rowByIndex.get(p.index)!;
                    const data = row.parsedData!;
                    return {
                      companyId,
                      name: String(data.name),
                      readableId: defaultPartnerReadableId(row),
                      currencyCode:
                        (data.currencyCode as string | null | undefined) ??
                        null,
                      taxPercent:
                        typeof data.taxPercent === "number"
                          ? data.taxPercent
                          : 0,
                      phone: (data.phone as string | null | undefined) ?? null,
                      website:
                        (data.website as string | null | undefined) ?? null,
                      fax: (data.fax as string | null | undefined) ?? null,
                      createdBy: userId,
                      createdAt: now
                    };
                  })
                )
                .returning("id")
                .execute()
            : trx
                .insertInto("supplier")
                .values(
                  chunk.map((p) => {
                    const row = rowByIndex.get(p.index)!;
                    const data = row.parsedData!;
                    return {
                      companyId,
                      name: String(data.name),
                      readableId: defaultPartnerReadableId(row),
                      currencyCode:
                        (data.currencyCode as string | null | undefined) ??
                        null,
                      taxPercent:
                        typeof data.taxPercent === "number"
                          ? data.taxPercent
                          : 0,
                      phone: (data.phone as string | null | undefined) ?? null,
                      website:
                        (data.website as string | null | undefined) ?? null,
                      fax: (data.fax as string | null | undefined) ?? null,
                      supplierStatus:
                        (data.supplierStatus as
                          | Database["public"]["Enums"]["supplierStatusType"]
                          | null
                          | undefined) ?? null,
                      createdBy: userId,
                      createdAt: now
                    };
                  })
                )
                .returning("id")
                .execute()
        );
        creates.forEach((p, i) => {
          const entityId = inserted[i]!.id;
          entityIdByIndex.set(p.index, entityId);
          const data = rowByIndex.get(p.index)!.parsedData!;
          const resolved = resolvedByIndex.get(p.index);
          if (resolved?.paymentTermId) {
            paymentWrites.push({
              entityId,
              paymentTermId: resolved.paymentTermId
            });
          }
          if (resolved?.taxCodeId || data.taxId) {
            taxWrites.push({
              entityId,
              taxId: (data.taxId as string | null | undefined) ?? null,
              taxCodeId: resolved?.taxCodeId ?? null
            });
          }
        });
      }

      if (updates.length > 0) {
        if (entityType === "customer") {
          await updateRowsById(
            trx,
            "customer",
            companyId,
            updates.map((p) => {
              const row = rowByIndex.get(p.index)!;
              const data = row.parsedData!;
              return {
                id: p.entityId!,
                data: {
                  name: String(data.name),
                  readableId: defaultPartnerReadableId(row),
                  ...(data.currencyCode !== undefined
                    ? { currencyCode: data.currencyCode as string | null }
                    : {}),
                  ...(typeof data.taxPercent === "number"
                    ? { taxPercent: data.taxPercent }
                    : {}),
                  ...(data.phone !== undefined
                    ? { phone: data.phone as string | null }
                    : {}),
                  ...(data.website !== undefined
                    ? { website: data.website as string | null }
                    : {}),
                  ...(data.fax !== undefined
                    ? { fax: data.fax as string | null }
                    : {}),
                  updatedBy: userId,
                  updatedAt: now
                }
              };
            })
          );
        } else {
          await updateRowsById(
            trx,
            "supplier",
            companyId,
            updates.map((p) => {
              const row = rowByIndex.get(p.index)!;
              const data = row.parsedData!;
              return {
                id: p.entityId!,
                data: {
                  name: String(data.name),
                  readableId: defaultPartnerReadableId(row),
                  ...(data.currencyCode !== undefined
                    ? { currencyCode: data.currencyCode as string | null }
                    : {}),
                  ...(typeof data.taxPercent === "number"
                    ? { taxPercent: data.taxPercent }
                    : {}),
                  ...(data.phone !== undefined
                    ? { phone: data.phone as string | null }
                    : {}),
                  ...(data.website !== undefined
                    ? { website: data.website as string | null }
                    : {}),
                  ...(data.fax !== undefined
                    ? { fax: data.fax as string | null }
                    : {}),
                  ...(data.supplierStatus !== undefined
                    ? {
                        supplierStatus: data.supplierStatus as
                          | Database["public"]["Enums"]["supplierStatusType"]
                          | null
                      }
                    : {}),
                  updatedBy: userId,
                  updatedAt: now
                }
              };
            }),
            supplierSupplierStatus
          );
        }
        for (const p of updates) {
          entityIdByIndex.set(p.index, p.entityId!);
          const data = rowByIndex.get(p.index)!.parsedData!;
          const resolved = resolvedByIndex.get(p.index);
          if (resolved?.paymentTermId) {
            paymentWrites.push({
              entityId: p.entityId!,
              paymentTermId: resolved.paymentTermId
            });
          }
          if (resolved?.taxCodeId || data.taxId) {
            taxWrites.push({
              entityId: p.entityId!,
              taxId: (data.taxId as string | null | undefined) ?? null,
              taxCodeId: resolved?.taxCodeId ?? null
            });
          }
        }
      }

      if (paymentWrites.length > 0) {
        if (entityType === "customer") {
          await inChunks(paymentWrites, (chunk) =>
            trx
              .insertInto("customerPayment")
              .values(
                chunk.map((w) => ({
                  customerId: w.entityId,
                  paymentTermId: w.paymentTermId,
                  companyId,
                  updatedAt: now,
                  updatedBy: userId
                }))
              )
              .onConflict((oc) =>
                oc.column("customerId").doUpdateSet((eb) => ({
                  paymentTermId: eb.ref("excluded.paymentTermId"),
                  updatedAt: now,
                  updatedBy: userId
                }))
              )
              .returning("customerId")
              .execute()
          );
        } else {
          await inChunks(paymentWrites, (chunk) =>
            trx
              .insertInto("supplierPayment")
              .values(
                chunk.map((w) => ({
                  supplierId: w.entityId,
                  paymentTermId: w.paymentTermId,
                  companyId,
                  updatedAt: now,
                  updatedBy: userId
                }))
              )
              .onConflict((oc) =>
                oc.column("supplierId").doUpdateSet((eb) => ({
                  paymentTermId: eb.ref("excluded.paymentTermId"),
                  updatedAt: now,
                  updatedBy: userId
                }))
              )
              .returning("supplierId")
              .execute()
          );
        }
      }

      if (taxWrites.length > 0) {
        await upsertTaxIdentifiers(
          trx,
          entityType === "customer" ? "customerTax" : "supplierTax",
          taxWrites,
          companyId,
          userId
        );
      }
      break;
    }

    case "item": {
      if (creates.length > 0) {
        const inserted = await inChunks(creates, (chunk) =>
          trx
            .insertInto("item")
            .values(
              chunk.map((p) => {
                const data = dataFor(entityType, p);
                const type = data.type ?? "Part";
                return {
                  companyId,
                  readableId: data.readableId,
                  revision: data.revision ?? "0",
                  name: data.name,
                  description: data.description ?? null,
                  mpn: data.mpn ?? null,
                  type,
                  itemTrackingType:
                    data.itemTrackingType ??
                    (type === "Service" ? "Non-Inventory" : "Inventory"),
                  replenishmentSystem: data.replenishmentSystem ?? "Buy",
                  defaultMethodType:
                    resolvedByIndex.get(p.index)?.defaultMethodType ?? null,
                  sourcingType: data.sourcingType ?? "Specified",
                  unitOfMeasureCode: data.unitOfMeasureCode ?? null,
                  active: data.active ?? true,
                  taxable: data.taxable ?? true,
                  createdBy: userId,
                  createdAt: now
                };
              })
            )
            .returning(["id", "readableId", "type"])
            .execute()
        );

        const bySubTable = new Map<
          "part" | "material" | "tool" | "consumable" | "service",
          string[]
        >();
        creates.forEach((p, i) => {
          const item = inserted[i]!;
          entityIdByIndex.set(p.index, item.id);
          const tableKey = item.type.toLowerCase() as
            | "part"
            | "material"
            | "tool"
            | "consumable"
            | "service";
          const bucket = bySubTable.get(tableKey) ?? [];
          bucket.push(item.readableId);
          bySubTable.set(tableKey, bucket);
        });

        for (const [subTable, readableIds] of bySubTable.entries()) {
          const uniqueReadableIds = [...new Set(readableIds)];
          await inChunks(uniqueReadableIds, (chunk) =>
            subTable === "service"
              ? trx
                  .insertInto("service")
                  .values(
                    chunk.map((id) => ({
                      id,
                      serviceType: "External" as const,
                      companyId,
                      createdBy: userId,
                      createdAt: now
                    }))
                  )
                  .onConflict((oc) =>
                    oc.columns(["id", "companyId"]).doNothing()
                  )
                  .execute()
              : subTable === "material"
                ? trx
                    .insertInto("material")
                    .values(
                      chunk.map((id) => ({
                        id,
                        companyId,
                        createdBy: userId,
                        createdAt: now
                      }))
                    )
                    .onConflict((oc) =>
                      oc.columns(["id", "companyId"]).doNothing()
                    )
                    .execute()
                : trx
                    .insertInto(subTable)
                    .values(
                      chunk.map((id) => ({
                        id,
                        approved: true,
                        companyId,
                        createdBy: userId,
                        createdAt: now
                      }))
                    )
                    .onConflict((oc) =>
                      oc.columns(["id", "companyId"]).doNothing()
                    )
                    .execute()
          );
        }
      }

      if (updates.length > 0) {
        // Each item type row is keyed by its readable number. Move those rows
        // in the same transaction as the item, one statement per type.
        const moves = updates.flatMap((row) => {
          const move = resolvedByIndex.get(row.index)?.renumber;
          return move ? [move] : [];
        });
        for (const [table, changes] of Map.groupBy(
          moves,
          (move) => move.table
        )) {
          const moved = await sql<{ id: string }>`
            UPDATE ${sql.table(table)} AS target
            SET id = changes.next, "updatedAt" = ${now}, "updatedBy" = ${userId}
            FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) AS changes(previous text, next text)
            WHERE target."companyId" = ${companyId} AND target.id = changes.previous
            RETURNING target.id`.execute(trx);
          if (moved.rows.length !== changes.length) {
            throw new MigrationBatchInvalid({
              message: `Cannot renumber an item without its ${table} record.`
            });
          }
        }
        await updateRowsById(
          trx,
          "item",
          companyId,
          updates.map((p) => {
            const data = dataFor(entityType, p);
            return {
              id: p.entityId!,
              data: {
                readableId: data.readableId,
                name: data.name,
                revision: data.revision,
                description: data.description,
                mpn: data.mpn,
                itemTrackingType: data.itemTrackingType,
                replenishmentSystem: data.replenishmentSystem,
                defaultMethodType: resolvedByIndex.get(p.index)
                  ?.defaultMethodType,
                sourcingType: data.sourcingType,
                unitOfMeasureCode: data.unitOfMeasureCode,
                active: data.active,
                taxable: data.taxable,
                updatedBy: userId,
                updatedAt: now
              }
            };
          })
        );
        // One update per distinct sourcing/method pair, in the same transaction
        // as the item and its mapping. Active and Archived methods stay frozen.
        const cascades = updates.flatMap((p) => {
          const itemId = p.entityId!;
          entityIdByIndex.set(p.index, itemId);
          const { sourcingType } = dataFor(entityType, p);
          const methodType =
            resolvedByIndex.get(p.index)?.defaultMethodType ?? undefined;
          return sourcingType || methodType
            ? [{ itemId, sourcingType, methodType }]
            : [];
        });
        for (const group of Map.groupBy(
          cascades,
          (row) => `${row.sourcingType}\0${row.methodType}`
        ).values()) {
          const { sourcingType, methodType } = group[0]!;
          await withTransaction(trx, (tx) =>
            cascadeSourcingAndMethodTypeToMethodMaterials(tx, {
              companyId,
              userId,
              itemIds: group.map((row) => row.itemId),
              newSourcingType: sourcingType,
              newMethodType: methodType
            })
          );
        }
      }
      const costUpdates = [...creates, ...updates].flatMap((p) => {
        const { costingMethod, standardCost, unitCost } = dataFor(
          entityType,
          p
        );
        const itemPostingGroupId = resolvedByIndex.get(
          p.index
        )?.itemPostingGroupId;
        if (
          costingMethod === undefined &&
          standardCost === undefined &&
          unitCost === undefined &&
          itemPostingGroupId === undefined
        )
          return [];
        return [
          {
            itemId: entityIdByIndex.get(p.index)!,
            costingMethod,
            standardCost,
            unitCost,
            itemPostingGroupId
          }
        ];
      });
      if (costUpdates.length > 0) {
        const costGroups = new Map<
          string,
          { columns: string[]; rows: Record<string, unknown>[] }
        >();
        for (const cost of costUpdates) {
          const fields: Record<string, unknown> = {
            updatedBy: userId,
            updatedAt: now
          };
          if (cost.costingMethod !== undefined)
            fields.costingMethod = cost.costingMethod;
          if (cost.standardCost !== undefined)
            fields.standardCost = cost.standardCost;
          if (cost.unitCost !== undefined) fields.unitCost = cost.unitCost;
          if (cost.itemPostingGroupId !== undefined)
            fields.itemPostingGroupId = cost.itemPostingGroupId;
          const columns = Object.keys(fields).sort();
          const key = columns.join(",");
          const group = costGroups.get(key) ?? { columns, rows: [] };
          group.rows.push({ ...fields, itemId: cost.itemId });
          costGroups.set(key, group);
        }
        for (const { columns, rows } of costGroups.values()) {
          await sql<{ itemId: string }>`
            UPDATE "itemCost" AS t0
            SET ${sql.join(columns.map((column) => sql`${sql.ref(column)} = r.${sql.ref(column)}`))}
            FROM jsonb_populate_recordset(null::"itemCost", ${JSON.stringify(rows)}::jsonb) AS r
            WHERE t0."itemId" = r."itemId" AND t0."companyId" = ${companyId}
            RETURNING t0."itemId"
          `.execute(trx);
        }
      }
      break;
    }
  }

  return entityIdByIndex;
}

export type MasterDataBatchPreviewResult = {
  status: "preview";
  integration: string;
  entityType: MigrationMasterDataEntityType;
  snapshotId: string;
  batchId: string;
  canCommit: boolean;
  summary: MigrationBatchSummary;
  projectedTotals: {
    totalRows: number;
    toCreate: number;
    toUpdate: number;
    toSkip: number;
    conflicts: number;
    errors: number;
  };
  rows: MigrationRowPlan[];
  errors: MigrationRowPlan[];
  skippedExternalIds: string[];
  confirmationToken: string | null;
};

export type MasterDataBatchCommitResult = {
  status: "applied" | "unchanged";
  integration: string;
  entityType: MigrationMasterDataEntityType;
  snapshotId: string;
  batchId: string;
  createdIds: string[];
  updatedIds: string[];
  skippedExternalIds: string[];
  entityIdByExternalId: Record<string, string>;
  summary: MigrationBatchSummary;
  rows: MigrationRowPlan[];
};

export type MasterDataBatchResult =
  | MasterDataBatchPreviewResult
  | MasterDataBatchCommitResult;

/**
 * Preview (`dryRun: true`) or atomically commit (`dryRun: false`) a
 * source-independent master data migration batch.
 *
 * Destination `companyId` and `companyGroupId` always come from `ctx.company`
 * (authorized credentials), while `(sourceSystem, sourceCompanyId)` isolates
 * source tenants inside `externalIntegrationMapping.integration`.
 */
export async function stageMasterDataBatch(
  ctx: ServiceContext,
  input: ImportMasterDataBatchInput
): Promise<MasterDataBatchResult | ServiceError> {
  const payloadBytes = measureMigrationBatchBytes(input);
  const limits = validateMigrationBatchLimits(input.rows.length, payloadBytes);
  if (!limits.ok) {
    return new MigrationBatchInvalid({
      entityType: input.entityType,
      message: limits.message
    });
  }

  const integration = migrationIntegrationKey(
    input.sourceSystem,
    input.sourceCompanyId
  );
  const batchRevision = input.sourceRevision ?? "1";
  const rowValidator = migrationMasterDataRowDataValidators[input.entityType];

  const normalizedRows: NormalizedMasterDataRow[] = input.rows.map(
    (raw, index) => {
      const parsed = rowValidator.safeParse(raw.data);
      const dataForDigest = parsed.success ? parsed.data : raw.data;
      const sourceRevision = raw.sourceRevision ?? batchRevision;
      const payloadDigest = computeMigrationRowDigest({
        entityType: input.entityType,
        parentExternalId: raw.parentExternalId ?? null,
        crosswalkKey: raw.crosswalkKey ?? null,
        originalDate: raw.originalDate ?? null,
        postingDate: raw.postingDate ?? null,
        period: raw.period ?? null,
        currencyCode: raw.currencyCode ?? null,
        exchangeRate: raw.exchangeRate ?? null,
        quantity: raw.quantity ?? null,
        unitOfMeasureCode: raw.unitOfMeasureCode ?? null,
        amount: raw.amount ?? null,
        dimensions: raw.dimensions ?? null,
        supportingReferences: raw.supportingReferences ?? null,
        data: dataForDigest
      });

      return {
        index,
        raw,
        externalId: raw.externalId,
        sourceObjectType: raw.sourceObjectType ?? input.entityType,
        parentExternalId: raw.parentExternalId ?? null,
        sourceRevision,
        allowDuplicateExternalId: raw.allowDuplicateExternalId ?? false,
        crosswalkKey: raw.crosswalkKey ?? null,
        payloadDigest,
        suppliedPayloadDigest: raw.payloadDigest ?? null,
        parsedData: parsed.success ? parsed.data : null,
        schemaError: parsed.success ? null : z.prettifyError(parsed.error)
      };
    }
  );

  const scope: MigrationConfirmationScope = {
    operation: "shared_importMasterDataBatch",
    companyId: ctx.company.id,
    companyGroupId: ctx.company.groupId,
    actorType: ctx.actor.type,
    auditUserId: ctx.auditUserId,
    integration,
    entityType: input.entityType,
    snapshotId: input.snapshotId
  };

  const prepare = (pg: Kysely<KyselyDatabase>) =>
    prepareMigrationBatch(pg, scope, input, () =>
      loadAndPlanMasterDataBatch(pg, {
        ctx,
        companyId: ctx.company.id,
        companyGroupId: ctx.company.groupId,
        integration,
        entityType: input.entityType,
        normalizedRows,
        payloadBytes,
        updateOnNewRevision: input.updateOnNewRevision ?? false
      })
    );

  if (input.dryRun) {
    const { planned, batchId, confirmationToken } = await prepare(
      ctx.asSystem.pg
    );

    return {
      status: "preview",
      integration,
      entityType: input.entityType,
      snapshotId: input.snapshotId,
      batchId,
      canCommit: planned.plan.canCommit,
      summary: planned.plan.summary,
      projectedTotals: {
        totalRows: planned.plan.summary.totalRows,
        toCreate: planned.plan.summary.createCount,
        toUpdate: planned.plan.summary.updateCount,
        toSkip: planned.plan.summary.skipCount,
        conflicts: planned.plan.summary.conflictCount,
        errors: planned.plan.summary.errorCount
      },
      rows: planned.plan.rows,
      errors: [...planned.plan.conflicts, ...planned.plan.errors],
      skippedExternalIds: planned.plan.skippedExternalIds,
      confirmationToken
    };
  }

  const settled = await ctx.transaction(async (tx) => {
    const trx = tx.asSystem.pg;
    const { planned, batchId } = await prepare(trx);

    // A new revision can repeat the current values. Retain its identity so a
    // delayed replay cannot revert a later change. Only the mapping changes.
    const mappingsToWrite = planned.plan.rows.filter((row) => {
      if (row.disposition !== "skip") return true;
      const previous = planned.existingMappingByIndex.get(row.index);
      return (
        previous &&
        previous.sourceRevision !== row.sourceRevision &&
        !previous.supersededRevisions?.includes(row.sourceRevision)
      );
    });
    const now = datetime.timestamp();
    const rowByIndex = new Map(normalizedRows.map((r) => [r.index, r]));

    const apply = async () => {
      const writtenIds = planned.plan.allSkipped
        ? new Map<number, string>()
        : await applyMasterDataBatchWrites(trx, {
            companyId: tx.company.id,
            companyGroupId: tx.company.groupId,
            userId: tx.auditUserId,
            now,
            entityType: input.entityType,
            normalizedRows,
            planRows: planned.plan.rows,
            resolvedByIndex: planned.resolvedByIndex
          });

      const mappingEntries: MigrationMappingWriteEntry[] = [];
      for (const p of mappingsToWrite) {
        const entityId = writtenIds.get(p.index) ?? p.entityId!;
        const norm = rowByIndex.get(p.index)!;
        const resolved = planned.resolvedByIndex.get(p.index);
        const previous = planned.existingMappingByIndex.get(p.index);
        const provenance: Record<string, unknown> = {};
        if (resolved?.inventoryAccountId) {
          provenance.inventoryAccountId = resolved.inventoryAccountId;
        }
        mappingEntries.push({
          mode: p.disposition === "create" ? "create" : "update",
          existingMappingId: previous?.id,
          entityId,
          externalId: norm.externalId,
          allowDuplicateExternalId: norm.allowDuplicateExternalId,
          metadata: buildMigrationMappingMetadata({
            sourceSystem: input.sourceSystem.trim().toLowerCase(),
            sourceCompanyId: input.sourceCompanyId.trim(),
            snapshotId: input.snapshotId,
            batchId,
            sourceObjectType: norm.sourceObjectType,
            sourceRevision: norm.sourceRevision,
            supersededRevisions: previous
              ? [
                  ...(previous.supersededRevisions ?? []),
                  previous.sourceRevision ?? "1"
                ]
              : undefined,
            parentExternalId: norm.parentExternalId,
            crosswalkKey: norm.crosswalkKey,
            payloadDigest: norm.payloadDigest,
            importedAt: now,
            importedBy: tx.auditUserId,
            envelope: extractRowEnvelopeMetadata(norm.raw),
            provenance:
              Object.keys(provenance).length > 0 ? provenance : undefined
          })
        });
      }

      if (planned.plan.allSkipped) {
        await writeMigrationMappings(trx, {
          companyId: tx.company.id,
          integration,
          entityType: input.entityType,
          userId: tx.auditUserId,
          now,
          entries: mappingEntries
        });
        return planned.plan.rows;
      }
      return finishMigrationBatch(trx, scope, input, planned, {
        batchId,
        now,
        mappingEntries,
        writtenIds
      });
    };
    const finalRows =
      mappingsToWrite.length === 0
        ? planned.plan.rows
        : await withMigrationSyncSuppression(trx, apply);
    const { createdIds, entityIdByExternalId, updatedIds } =
      migrationWrittenIds(finalRows);

    migrationLogger.info("Applied migration master data batch", {
      companyId: tx.company.id,
      integration,
      entityType: input.entityType,
      snapshotId: input.snapshotId,
      batchId,
      created: createdIds.length,
      updated: updatedIds.length,
      skipped: planned.plan.summary.skipCount
    });

    return {
      status: planned.plan.allSkipped
        ? ("unchanged" as const)
        : ("applied" as const),
      integration,
      entityType: input.entityType,
      snapshotId: input.snapshotId,
      batchId,
      createdIds,
      updatedIds,
      skippedExternalIds: planned.plan.skippedExternalIds,
      entityIdByExternalId,
      summary: planned.plan.summary,
      rows: finalRows
    };
  });

  if (settled.isErr()) return settled.error;
  return settled.value;
}
