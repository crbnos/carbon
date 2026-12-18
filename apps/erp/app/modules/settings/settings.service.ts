// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

import type { PermissionRule } from "@carbon/api/permissions";
import {
  ForbiddenRefusal,
  InternalFailure,
  NotFoundRefusal,
  RuleRefusal,
  type ServiceError,
  ValidationRefusal
} from "@carbon/api/refusal";
import type { Actor, ServiceContext } from "@carbon/api/service-fn.server";
import {
  CarbonEdition,
  CONTROLLED_ENVIRONMENT,
  getAppUrl,
  SUPABASE_INTERNAL_URL,
  SUPABASE_URL,
  VERCEL_URL
} from "@carbon/auth";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { userHasVerifiedTotpFactor } from "@carbon/auth/mfa.server";
import {
  consumeOAuthState,
  type OAuthStateExtras,
  type OAuthStatePayload
} from "@carbon/auth/oauth-state.server";
import type { Database, Json, WeekStartDay } from "@carbon/database";
import {
  activeJobStatuses,
  fetchAllFromTable,
  getCompanyTimeZone,
  PERIOD_LOCK_KEY,
  planningWeekIsoDay
} from "@carbon/database";
import { ownersOf } from "@carbon/database/access";
import { ACCOUNT_DEFAULT_COLUMNS } from "@carbon/database/account-import";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { accountingSyncOperationStatus } from "@carbon/database/lifecycle";
import { equals, round } from "@carbon/database/precision";
import { single } from "@carbon/database/rows";
import {
  accountDefaults,
  accounts,
  changeOrderRequiredActions,
  changeOrderTypes,
  currencies,
  customerStatuses,
  dimensions,
  failureModes,
  fiscalYearSettings,
  fixedAssetClasses,
  gaugeTypes,
  getGroupId,
  groups,
  nonConformanceRequiredActions,
  nonConformanceTypes,
  pauseReasons,
  paymentTerms,
  periodCloseTaskDefinitions,
  projectStates,
  returnReasons,
  scrapReasons,
  seedUnitsOfMeasure,
  sequences,
  supplierStages
} from "@carbon/database/seed-data";
import {
  asWeekNumbering,
  interpolateSequenceFormat
} from "@carbon/database/sequence-tokens";
import {
  getPullFromLocations,
  missingPullFromLocations,
  PULLED_ITEM_TYPES
} from "@carbon/database/strict-backflush";
import {
  chargedTaxPercent,
  effectiveComponents
} from "@carbon/database/tax-components";
import type {
  DocumentBlock,
  DocumentEdit,
  DocumentEditType,
  DocumentSectionPlacement,
  DocumentSettings,
  DocumentTemplate,
  DocumentTemplateType,
  DocumentTheme,
  ResolvedSection,
  ValueEdits
} from "@carbon/documents/template";
import {
  CURRENT_TEMPLATE_FORMAT_VERSION,
  getBuiltInSection,
  isBuiltInSectionId,
  isEmptyDocumentEdit,
  toDocumentTemplate
} from "@carbon/documents/template";
import {
  type PartNumberDisplay,
  summarizePartNumberDisplay,
  TAX_CODE_SUMMARY_SELECT,
  withRevisionSuffix
} from "@carbon/documents/utils";
import { generateTestLabelZPL } from "@carbon/documents/zpl";
import type {
  DescriptionModes,
  ItemEdit,
  ItemFieldSnapshot,
  MappedRowPlan,
  OnshapeBomNode,
  OnshapePushDefaults,
  OwnedFieldChange,
  PartPlan,
  PartPlanRow,
  PlanCustomField,
  PlanCustomFieldDefinition,
  PlanItemRow,
  PropertyMapEntry,
  ProposedItem,
  ReleasePlanItem,
  StandardFieldWriter
} from "@carbon/ee";
import {
  integrations as availableIntegrations,
  type IntegrationHealthcheckResult,
  type IntegrationID,
  getIntegrationConfigById,
  getIntegrationIdsByRole,
  type OAuthConfig,
  type OAuthConnectStep,
  type OAuthConnectTarget,
  picksCredentialFreeEmail,
  resolveIntegrationSecrets,
  resolveIntegrationTopology,
  splitSecrets
} from "@carbon/ee";
import {
  buildRilletFieldTarget,
  buildTaxCodeMappingEntityId,
  buildXeroTrackingTarget,
  computeUnmappedTaxCodes,
  getAccountingIntegration,
  getAccountMappings,
  getAccountsBlockingSync,
  getFullChartMappableAccounts,
  getProviderIntegration,
  getTaxCodeMappings,
  isAccountingSyncEnabled,
  loadRequiredMappingAccountIds,
  loadTaxCodeUsage,
  matchAccountsByCode,
  matchTaxCodesByRate,
  NO_TAX_CODE_FALLBACK_PROVIDERS,
  NO_TAX_CODE_MAPPING_ID,
  planSyncOperationRetry,
  type LedgerProfile,
  type PostingUse,
  type ProviderChartAccount,
  ProviderID,
  proposeAccountMatchesByType,
  QBO_DIMENSION_TARGET_CLASS,
  QBO_DIMENSION_TARGET_DEPARTMENT,
  type QboProvider,
  resolvePostingSyncSettings,
  resolveSyncConfig,
  type RilletProvider,
  selectUnmappedRequiredAccounts,
  syncSwitchBlockers,
  TAX_DIRECTIONS,
  type TaxDirection,
  type TaxRateOption,
  toXeroTaxRateOptions,
  unmappedNoTaxCodeDirections,
  XERO_MAX_JOURNAL_DIMENSION_SLOTS,
  type XeroProvider,
  SYNC_OPERATION_ALLOWED_TRANSITIONS
} from "@carbon/ee/accounting";
import { enableAuditLog } from "@carbon/ee/audit.server";
import {
  ensureOnshapeReleaseWebhook,
  getIntegrationServerHooks,
  onshapeConnectionHasWriteScope
} from "@carbon/ee/hooks.server";
import {
  connectionsHealthy,
  needsReconnect,
  readConnections
} from "@carbon/ee/integrations/connections";
import {
  discardPendingOAuthApp,
  stagePendingOAuthApp
} from "@carbon/ee/integrations/pending-app";
import type { OeeDevice } from "@carbon/ee/oee";
import { getOeeProvider } from "@carbon/ee/oee.server";
import type {
  DraftCandidate,
  ManualLineRow,
  MappedLineRow,
  ReleaseExportSelection,
  StoredAssemblyPlan,
  StoredReleasePlan
} from "@carbon/ee/onshape";
import {
  chunkFilterValues,
  DRAFT_MARKER_ENTITY_TYPE,
  exchangeOnshapeAuthorizationCode,
  getConflictingOnshapeConnection,
  loadActiveMakeMethods,
  loadMethodLineOwnership,
  loadPartCustomFieldDefinitions,
  loadPlanOptions,
  loadReusableDrafts,
  ONSHAPE_OAUTH_SCOPES,
  type OnshapeOAuthIntegrationId,
  pairOwnedCopiedLines,
  peekPanelPlan,
  releaseExportSelection,
  selectInBatches,
  takePanelPlan
} from "@carbon/ee/onshape";
import {
  isOnshapeOAuthIntegrationId,
  loadOnshapeOAuthConfig,
  patchOnshapeOAuthGrant,
  patchOnshapeSettings
} from "@carbon/ee/onshape.server";
import {
  BOM_LINE_FIELDS,
  CUSTOM_FIELD_TYPE_LABELS,
  IDENTITY_FIELDS,
  ITEM_METHOD_TYPES,
  ITEM_REPLENISHMENT_SYSTEMS,
  ITEM_TRACKING_TYPES,
  MAPPABLE_VALUE_TYPES,
  MAPPING_MODES,
  STANDARD_FIELD_IDS,
  assemblyAssetRows,
  bomAssemblySources,
  bomLineItemType,
  changeNoticeDescriptionJson,
  createdItemExtras,
  defaultUnitOfMeasureCode,
  externalIdForAssembly,
  externalIdForBomLine,
  externalIdForPart,
  flattenNodes,
  isModelReleaseItem,
  mappedFieldValues,
  mergeChangeNoticeEdit,
  mergeCustomFieldValues,
  mergeEditsForCreates,
  mergeExistingItemEdits,
  normalizeConfiguration,
  pickAdoptTarget,
  pickBomChildRow,
  pickReuseRow,
  pickRevisionBase,
  proposeItem,
  reconcilePushDefaults,
  releaseBomKey,
  standardField,
  standardSourceErrors,
  targetKey,
  translationErrors
} from "@carbon/ee/onshape/fields";
import {
  ONSHAPE_PANEL_INTEGRATION_IDS,
  ONSHAPE_V2_INTEGRATION_ID
} from "@carbon/ee/onshape/integration-id";
import { panelCompanyChoices } from "@carbon/ee/onshape/panel-session.server";
import {
  isIntegrationComingSoon,
  isIntegrationWhitelisted
} from "@carbon/ee/plan";
import {
  companyHasFeature,
  hasIntegrationEarlyAccess
} from "@carbon/ee/plan.server";
import { patchRampSettings } from "@carbon/ee/ramp.server";
import { applyLedgerDelegation, resolveCapabilities } from "@carbon/ee/sync";
import { flags } from "@carbon/env/flags.server";
import { isStorageNotFound } from "@carbon/files";
import { type Events, trigger } from "@carbon/jobs";
import {
  compatibilityStatus,
  getCompanyTableCatalog,
  purgeScopeViolations,
  reportBackupCompatibility,
  selectExportableTables,
  removeBucketPrefix,
  type Manifest,
  type CompatibilityFinding,
  type BackupCompatibilityStatus
} from "@carbon/jobs/backups";
import { packBySize } from "@carbon/jobs/events";
import { allowlistEntry, requiredScopesFor } from "@carbon/jobs/integrations";
import { redis } from "@carbon/kv";
import { loadTaxSummary } from "@carbon/lib/sales-invoice-document.server";
import { getLogger } from "@carbon/logger";
import type { JSONContent } from "@carbon/react";
import { indexBy } from "@carbon/utils/arrays";
import {
  isInternalEmail,
  requiresItarEntityCertification
} from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { labelSizes, withLabelDpi } from "@carbon/utils/labels";
import { requireAffected } from "@carbon/utils/require-affected";
import { stripSpecialCharacters } from "@carbon/utils/string";
import { searchFilter } from "@carbon/utils/supabase";
import { toSafeHref } from "@carbon/utils/url";
import { parseAbsolute, parseDate } from "@internationalized/date";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { type Insertable, type Selectable, sql } from "kysely";
import isEqual from "lodash/isEqual";
import { nanoid } from "nanoid";
import { data } from "react-router";
import { extract as tarExtract } from "tar-stream";
import { z } from "zod";
import {
  getPaymentTermsList,
  getTaxCodesList
} from "~/modules/accounting/accounting.service";
import { toTaxCodeInput } from "~/modules/accounting/accounting.utils";
import {
  getShippingMethodsList,
  getShippingTermsList,
  getStockTransfer,
  getStockTransferLines
} from "~/modules/inventory/inventory.service";
import {
  getSalesInvoice,
  getSalesInvoiceCustomerDetails,
  getSalesInvoiceLines,
  getSalesInvoiceShipment
} from "~/modules/invoicing/invoicing.service";
import { canEditChangeNoticeEngineering } from "~/modules/items/items.models";
import {
  createMakeMethodVersion,
  createRevision,
  deleteChangeNotice,
  deleteItem,
  type getItem,
  insertChangeNotice,
  methodWriteRefusal,
  type ReleaseControl,
  requireChangeNoticeEditable,
  updateDefaultRevision,
  updateItemMethodAndSourcing,
  upsertPart
} from "~/modules/items/items.service";
import { insertEmployeeJob } from "~/modules/people/people.service";
import {
  getPurchaseOrder,
  getPurchaseOrderApproval,
  getPurchaseOrderLines,
  getPurchaseOrderLocations,
  getPurchasingTerms
} from "~/modules/purchasing/purchasing.service";
import { upsertLocation } from "~/modules/resources/resources.service";
import {
  getQuote,
  getQuoteCustomerDetails,
  getQuotePayment,
  getQuoteShipment,
  getSalesOrder,
  getSalesOrderCustomerDetails,
  getSalesOrderLines,
  getSalesTerms
} from "~/modules/sales/sales.service";
import {
  getQuoteLinePricesByQuoteId,
  getQuoteLines
} from "~/modules/sales/sales.utils";
import type {
  Integration,
  JobMissingStorageUnit,
  MethodMissingPullFrom
} from "~/modules/settings/types";
import { oAuthCallbackSchema } from "~/modules/shared/shared.models";
import * as sharedService from "~/modules/shared/shared.service";
import { DataType } from "~/modules/shared/types";
import { getItarCertificationStatus } from "~/modules/users/users.service";
import { canAccessBackups } from "~/utils/backups";
import { path } from "~/utils/path";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import { listCount, setGenericQueryFilters } from "~/utils/query";
import { sanitize } from "~/utils/supabase";
import type {
  itemSerialSequenceValidator,
  sequenceValidator,
  subsidiaryValidator
} from "./settings.models";
import {
  type BaseCurrencyChangeBlocker,
  companyValidator,
  type customFieldValidator
} from "./settings.models";
import type {
  IntegrationErrorCode,
  SharedIntegrationErrorCode,
  RowsByTable,
  OAuthPopupOutcome,
  OAuthPopupResult
} from "./settings.utils";
import {
  integrationErrorSearch,
  OAUTH_POPUP_MESSAGE,
  OWN_APP_FIELD_MAX_LENGTH,
  DOCUMENT_EDIT_RECORDS,
  partNumberLinesRefusal
} from "./settings.utils";

const jsonb = (value: unknown) =>
  sql<NonNullable<Json>>`${JSON.stringify(value)}::jsonb`;

const PUBLIC_STORAGE_URL_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/public/`;

export async function getAccountsPayableBillingAddress(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("companyAccountsPayableBillingAddress")
    .select("*")
    .eq("id", companyId)
    .maybeSingle();
}

export async function getAccountsReceivableBillingAddress(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("companyAccountsReceivableBillingAddress")
    .select("*")
    .eq("id", companyId)
    .maybeSingle();
}

export async function deleteSubsidiary(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return requireAffected(
    client.from("company").delete().eq("id", companyId).select("id")
  );
}

/** The key hash never leaves the server. */
export async function getApiKey(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("apiKey")
    .select(
      "id, name, expiresAt, keyPreview, lastUsedAt, rateLimit, rateLimitWindow, createdAt, createdBy, updatedBy, companyId, permission(module, page, level)"
    )
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export const API_KEYS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: true }]
};

export async function getApiKeys(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  // Every column but `keyHash`: the hash never leaves the server.
  let query = client
    .from("apiKey")
    .select(
      "id, companyId, name, keyPreview, scopes, rateLimit, rateLimitWindow, expiresAt, lastUsedAt, createdAt, createdBy, updatedBy, permission(module, page, level)",
      { count: listCount(args) }
    )
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, API_KEYS_PAGING);
  }

  return query;
}

type CompaniesRow = Database["public"]["Views"]["companies"]["Row"];

const logoUrl = (path: string | null) =>
  path ? `${PUBLIC_STORAGE_URL_PREFIX}${path}` : null;

export function withLogoUrls(company: CompaniesRow) {
  return {
    ...company,
    logoLight: logoUrl(company.logoLight),
    logoDark: logoUrl(company.logoDark),
    logoLightIcon: logoUrl(company.logoLightIcon),
    logoDarkIcon: logoUrl(company.logoDarkIcon),
    logoWatermark: logoUrl(company.logoWatermark)
  };
}

/**
 * The view already carries `companyGroupName`, so there is nothing to embed.
 */
export async function getCompanies(
  client: SupabaseClient<Database>,
  userId: string
) {
  const companies = await client
    .from("companies")
    .select("*")
    .eq("userId", userId)
    .order("name");

  if (companies.error) {
    return companies;
  }

  return { data: companies.data.map(withLogoUrls), error: null };
}

/** The `getEmployeeCompanies` filter, for a list already loaded by `getCompanies`. */
export function employeeCompaniesOf<T extends { role: string | null }>(
  companies: T[]
) {
  return companies.filter((company) => company.role === "employee");
}

/**
 * The companies a user can enter in the ERP. ERP is an employee app, so
 * supplier/customer-only memberships (which belong to the portals) are
 * excluded. Single source of truth for the login callback, the select-company
 * picker, and the x+/_layout enforcement guard — keep those in sync via this.
 */
export async function getEmployeeCompanies(
  client: SupabaseClient<Database>,
  userId: string
) {
  const companies = await client
    .from("companies")
    .select("*")
    .eq("userId", userId)
    .eq("role", "employee")
    .order("name");

  if (companies.error) {
    return companies;
  }

  return { data: companies.data.map(withLogoUrls), error: null };
}

export async function getIndustries(client: SupabaseClient<Database>) {
  return client
    .from("industry")
    .select("id, name, description, iconName")
    .eq("active", true)
    .order("sortOrder");
}

export async function getCompany(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const company = await client
    .from("company")
    .select("*")
    .eq("id", companyId)
    .single();
  if (company.error) {
    return company;
  }

  return {
    data: {
      ...company.data,
      logoLight: company.data.logoLight
        ? `${PUBLIC_STORAGE_URL_PREFIX}${company.data.logoLight}`
        : null,
      logoDark: company.data.logoDark
        ? `${PUBLIC_STORAGE_URL_PREFIX}${company.data.logoDark}`
        : null,
      logoLightIcon: company.data.logoLightIcon
        ? `${PUBLIC_STORAGE_URL_PREFIX}${company.data.logoLightIcon}`
        : null,
      logoDarkIcon: company.data.logoDarkIcon
        ? `${PUBLIC_STORAGE_URL_PREFIX}${company.data.logoDarkIcon}`
        : null,
      logoWatermark: company.data.logoWatermark
        ? `${PUBLIC_STORAGE_URL_PREFIX}${company.data.logoWatermark}`
        : null
    },
    error: null
  };
}

export async function getCompanyIntegrations(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("companyIntegration")
    .select("*")
    .eq("companyId", companyId);
}

export async function getCompanyPlan(
  client: SupabaseClient,
  companyId: string
) {
  return client
    .from("companyPlan")
    .select("*")
    .eq("id", companyId)
    .maybeSingle();
}

export async function getCompanySettings(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("companySettings")
    .select("*")
    .eq("id", companyId)
    .single();
}

export async function getConfig(client: SupabaseClient<Database>) {
  return client.from("config").select("*").single();
}

export async function getCurrentSequence(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  const sequence = await getSequence(client, table, companyId);
  if (sequence.error) {
    return sequence;
  }

  const { prefix, suffix, next, size } = sequence.data;

  const currentSequence = next.toString().padStart(size, "0");
  // Same calendar as get_next_sequence (SQL): tokens roll over at the
  // company's midnight and count weeks its way, or the preview disagrees with
  // the issued number.
  const [timezone, settings] = await Promise.all([
    getCompanyTimeZone(client, companyId),
    client
      .from("companySettings")
      .select("sequenceWeekNumbering")
      .eq("id", companyId)
      .maybeSingle()
  ]);
  if (settings.error) return settings;
  const { prefix: derivedPrefix, suffix: derivedSuffix } =
    interpolateSequenceFormat(prefix, suffix, {
      timezone,
      weekNumbering: asWeekNumbering(settings.data?.sequenceWeekNumbering)
    });

  return {
    data: `${derivedPrefix}${currentSequence}${derivedSuffix}`,
    error: null
  };
}

export async function getCustomField(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("customField").select("*").eq("id", id).single();
}

export async function getCustomFields(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client
    .from("customFieldTables")
    .select("*")
    .eq("table", table)
    .eq("companyId", companyId)
    .single();
}

/** The `customFieldTables` view has no `id`; one row is one table. */
export const CUSTOM_FIELD_TABLES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }],
  idColumn: "table"
};

export async function getCustomFieldsTables(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("customFieldTables")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, CUSTOM_FIELD_TABLES_PAGING);
  return query;
}

// Custom field tables whose rows a company group shares: a record carries
// `companyGroupId`, not `companyId`.
const GROUP_CUSTOM_FIELD_TABLES = new Set(["account", "currency"]);

/**
 * What edits the records of a custom field table: the pages that own the
 * table, whose Edit row-level security asks of a write (one page per item type
 * for a table the item pages share), and the column that ties a record to the
 * company. Data is null when the table has no custom fields.
 */
export async function getCustomFieldTableEditScope(
  client: SupabaseClient<Database>,
  table: string
) {
  const { data, error } = await client
    .from("customFieldTable")
    .select("table")
    .eq("table", table)
    .maybeSingle();
  if (error || !data) return { data: null, error };
  return {
    data: {
      pages: ownersOf(table),
      scopeColumn: GROUP_CUSTOM_FIELD_TABLES.has(table)
        ? ("companyGroupId" as const)
        : ("companyId" as const)
    },
    error: null
  };
}

/** A table's custom fields, with what decides the values each takes. */
export async function getTableCustomFieldTypes(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client
    .from("customField")
    .select("id, dataTypeId, listOptions")
    .eq("table", table)
    .eq("companyId", companyId);
}

export type CustomFieldType = {
  id: string;
  dataTypeId: number;
  listOptions: string[] | null;
};

function isIsoDate(value: string) {
  try {
    parseDate(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a record's properties panel (`CustomFormInlineFields`) can send
 * this value for a field of this type. A File field has no input there.
 */
function isCustomFieldValue(field: CustomFieldType, value: unknown) {
  switch (field.dataTypeId) {
    case DataType.Boolean:
      return value === "on" || value === "";
    case DataType.Date:
      return value === null || (typeof value === "string" && isIsoDate(value));
    case DataType.List:
      return (
        value === null ||
        (typeof value === "string" && (field.listOptions ?? []).includes(value))
      );
    case DataType.Numeric:
      return (
        value === null ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" &&
          value.trim() !== "" &&
          Number.isFinite(Number(value)))
      );
    case DataType.Text:
      return typeof value === "string";
    case DataType.Link:
      return (
        typeof value === "string" &&
        (value === "" || toSafeHref(value) !== null)
      );
    case DataType.User:
    case DataType.Customer:
    case DataType.Supplier:
      return typeof value === "string" && value.length > 0;
    default:
      return false;
  }
}

/**
 * What a save does with each custom field key it sent, given the values the
 * records hold (`stored`, one map per record). `write` is the values it
 * writes: each a value its field's panel input sends. `notFields` (keys that
 * are not one of the table's custom fields) and `badValues` (a value its
 * field's input never sends) refuse the save, unless every record already
 * holds that value: such a key is in none of the three, taken but not written.
 * A caller that sends back the stored map (a panel loaded before the panel
 * sent only its changed field, an API caller) sends a deleted field's value,
 * or one stored in another shape, unchanged. Values compare as JSON: an
 * object's members in any order, an array's items in theirs.
 */
export function classifyCustomFieldKeys(
  sent: Record<string, unknown>,
  fields: readonly CustomFieldType[],
  stored: readonly (Record<string, unknown> | null)[]
) {
  const fieldById = indexBy(fields, (field) => field.id);
  const heldByEveryRecord = (key: string) =>
    stored.length > 0 &&
    stored.every((values) => isEqual(values?.[key], sent[key]));
  const write: Record<string, unknown> = {};
  const notFields: string[] = [];
  const badValues: string[] = [];
  for (const [key, value] of Object.entries(sent)) {
    const field = fieldById.get(key);
    if (field && isCustomFieldValue(field, value)) write[key] = value;
    else if (heldByEveryRecord(key)) continue;
    else if (field) badValues.push(key);
    else notFields.push(key);
  }
  return { write, notFields, badValues };
}

type CustomFieldRecord = {
  id: string;
  customFields: Record<string, unknown> | null;
};

function fromCustomFieldTable(client: SupabaseClient<Database>, table: string) {
  // The table is only known at runtime, so the generated types cannot name it.
  return (client as unknown as SupabaseClient).from(table);
}

/** The stored custom field values of some records of one table. */
export async function getRecordsCustomFields(
  client: SupabaseClient<Database>,
  args: {
    table: string;
    ids: string[];
    scopeColumn: "companyId" | "companyGroupId";
    scopeId: string;
  }
) {
  return fromCustomFieldTable(client, args.table)
    .select("id, customFields")
    .in("id", args.ids)
    .eq(args.scopeColumn, args.scopeId)
    .overrideTypes<CustomFieldRecord[], { merge: false }>();
}

/**
 * The change a save makes to a record's custom fields: the values it sets,
 * and the keys a null clears. Keys it does not name are left as stored.
 */
function customFieldsPatch(customFields: Record<string, unknown>) {
  const set: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const [key, value] of Object.entries(customFields)) {
    if (value === null) clear.push(key);
    else if (value !== undefined) set[key] = value;
  }
  return { set, clear };
}

/**
 * Set some custom field values on the records of one company (or, for a table
 * a company group shares, of its group), as one UPDATE that merges them into
 * each record's stored map (`set_record_custom_fields`): a value another save
 * wrote to a field this one does not name is kept. RLS on the table applies.
 */
export async function updateRecordCustomFields(
  client: SupabaseClient<Database>,
  args: {
    table: string;
    ids: string[];
    scopeColumn: "companyId" | "companyGroupId";
    scopeId: string;
    customFields: Record<string, unknown>;
    updatedBy: string;
  }
) {
  const { set, clear } = customFieldsPatch(args.customFields);
  const { data, error } = await client.rpc("set_record_custom_fields", {
    p_table: args.table,
    p_ids: args.ids,
    p_scope_column: args.scopeColumn,
    p_scope_id: args.scopeId,
    p_set: set as Json,
    p_clear: clear,
    p_updated_by: args.updatedBy
  });
  return { data: data ?? null, error };
}

export async function getIntegration(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("companyIntegration")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
}

const integrationInstallLogger = getLogger("erp", "settings", "integrations");

/** The install action's checks, for the piece connect route and callback, which install without it. */
export async function pieceConnectRefusal(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    integrationId: string;
    email: string;
    userId: string;
  }
): Promise<"unavailable" | SharedIntegrationErrorCode | null> {
  const integration = availableIntegrations.find(
    (i) => i.id === args.integrationId
  );
  if (!integration?.active) return "unavailable";
  const planRefusal = await integrationPlanRefusal(client, args);
  if (planRefusal) return planRefusal;
  if (await isIntegrationInstallWithheld(client, args)) return "coming-soon";
  return null;
}

/**
 * "plan-required" when the company's plan has no integrations and this one is
 * not always available. The install action checks it; a connect route or an
 * OAuth callback that installs on its own must too, or a direct link installs
 * past the plan.
 */
export async function integrationPlanRefusal(
  client: SupabaseClient<Database>,
  args: { companyId: string; integrationId: string }
): Promise<"plan-required" | null> {
  if (isIntegrationWhitelisted(args.integrationId)) return null;
  return (await companyHasFeature(client, args.companyId, {
    feature: "INTEGRATIONS"
  }))
    ? null
    : "plan-required";
}

/**
 * Whether a new install is refused: an `internalOnly` integration this user
 * sees as "Coming soon" (`isIntegrationComingSoon`), in a company that does not
 * have it installed. A failed read refuses.
 */
export async function isIntegrationInstallWithheld(
  client: SupabaseClient<Database>,
  {
    companyId,
    integrationId,
    email,
    userId
  }: { companyId: string; integrationId: string; email: string; userId: string }
): Promise<boolean> {
  const integration = availableIntegrations.find((i) => i.id === integrationId);
  if (
    !integration ||
    !isIntegrationComingSoon(integration, {
      edition: CarbonEdition,
      email,
      hasEarlyAccess: await hasIntegrationEarlyAccess({
        companyId,
        userId,
        email
      })
    })
  ) {
    return false;
  }

  const existing = await getIntegration(client, integrationId, companyId);
  if (existing.error) {
    integrationInstallLogger.error("Failed to read the integration install", {
      companyId,
      integrationId,
      error: existing.error
    });
  }
  return isWithheldByInstall(existing);
}

/**
 * Whether the company's install of a withheld integration still withholds it:
 * where it was installed, its own admins can still reconnect it. A failed
 * read withholds.
 */
export function isWithheldByInstall(install: {
  data: { active: boolean | null } | null;
  error: unknown;
}): boolean {
  if (install.error) return true;
  return install.data?.active !== true;
}

export async function getIntegrations(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client.from("integrations").select("*").eq("companyId", companyId);
}

export async function getKanbanOutputSetting(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("companySettings")
    .select("kanbanOutput, kanbanLabelSize")
    .eq("id", companyId)
    .single();
}

/**
 * Takes the next number of a sequence, which advances it.
 */
export async function getNextSequence(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client.rpc("get_next_sequence", {
    sequence_name: table,
    company_id: companyId
  });
}

export async function getPlanById(client: SupabaseClient, planId: string) {
  return client.from("plan").select("*").eq("id", planId).single();
}

export async function getPlans(client: SupabaseClient) {
  return client.from("plan").select("*");
}

export async function getSequence(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client
    .from("sequence")
    .select("*")
    .eq("table", table)
    .eq("companyId", companyId)
    .single();
}

export const SEQUENCES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getSequences(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("sequence")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, SEQUENCES_PAGING);
  return query;
}

export async function getSequencesList(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string
) {
  return client
    .from("sequence")
    .select("id")
    .eq("table", table)
    .eq("companyId", companyId)
    .order("table");
}

export const ITEM_SERIAL_SEQUENCES_PAGING: Paging = {
  defaultSorts: [{ column: "itemReadableId", ascending: true }]
};

export async function getItemSerialSequences(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("itemSerialSequences")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(searchFilter(["itemReadableId", "itemName"], args.search));
  }

  query = setGenericQueryFilters(query, args, ITEM_SERIAL_SEQUENCES_PAGING);
  return query;
}

export async function getItemSerialSequence(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("itemSerialSequences")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

export async function getItemSerialSequenceByItemId(
  client: SupabaseClient<Database>,
  itemId: string,
  companyId: string
) {
  return client
    .from("itemSerialSequence")
    .select("*")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .maybeSingle();
}

/**
 * A sequence's fields as the form or the API sends them: the API may send a
 * null timing (follow the company setting) and leave the label flag out.
 */
type ItemSerialSequenceFields = Omit<
  z.infer<typeof itemSerialSequenceValidator>,
  "id" | "serialNumberTiming" | "printLabelOnCompletion"
> & {
  serialNumberTiming?:
    | z.infer<typeof itemSerialSequenceValidator>["serialNumberTiming"]
    | null;
  printLabelOnCompletion?: boolean;
};

export async function upsertItemSerialSequence(
  client: SupabaseClient<Database>,
  itemSerialSequence:
    | (ItemSerialSequenceFields & {
        companyId: string;
        createdBy: string;
      })
    | (ItemSerialSequenceFields & {
        id: string;
        companyId: string;
        updatedBy: string;
      })
) {
  if ("createdBy" in itemSerialSequence) {
    return client
      .from("itemSerialSequence")
      .insert([itemSerialSequence])
      .select("id")
      .single();
  }
  // A sequence stays on its item: the update matches only that item's row.
  const { id, companyId, ...update } = itemSerialSequence;
  return requireAffected(
    client
      .from("itemSerialSequence")
      .update(sanitize(update))
      .eq("id", id)
      .eq("companyId", companyId)
      .eq("itemId", update.itemId)
      .select("id")
  );
}

export async function deleteItemSerialSequence(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("itemSerialSequence")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

export async function getSubsidiaries(
  client: SupabaseClient<Database>,
  companyGroupId: string
) {
  return client
    .from("company")
    .select(
      "id, name, baseCurrencyCode, countryCode, parentCompanyId, isEliminationEntity, active"
    )
    .eq("companyGroupId", companyGroupId)
    .order("name");
}

export async function getSubsidiary(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client.from("company").select("*").eq("id", companyId).single();
}

export async function getTerms(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client.from("terms").select("*").eq("id", companyId).single();
}

export async function getDocumentTemplate(
  client: SupabaseClient<Database>,
  companyId: string,
  documentType: DocumentTemplateType
) {
  return client
    .from("documentTemplate")
    .select("*")
    .eq("companyId", companyId)
    .eq("documentType", documentType)
    .maybeSingle();
}

/**
 * Load a stored document template as a `DocumentTemplate | null` ready to pass
 * to a PDF (which runs it through `resolveTemplate`). Returns null when no row
 * is stored, so the PDF falls back to the type's default.
 */
export async function getDocumentTemplateConfig(
  client: SupabaseClient<Database>,
  companyId: string,
  documentType: DocumentTemplateType
): Promise<DocumentTemplate | null> {
  const stored = await getDocumentTemplate(client, companyId, documentType);
  return toDocumentTemplate(stored.data, documentType);
}

/**
 * The template row and, when given, its header section's layout, in one
 * transaction: `settings.documentTemplate.save` is the operation. The header
 * row is inserted when the company has none under that id (a built-in header
 * is forked into the company's copy); an existing row takes only the new
 * `config`.
 */
export async function upsertDocumentTemplate(
  db: Kysely<KyselyDatabase>,
  documentTemplate: {
    companyId: string;
    documentType: DocumentTemplateType;
    blocks: DocumentBlock[];
    theme: DocumentTheme;
    settings: DocumentSettings;
    headerSectionId: string | null;
    footerSectionId: string | null;
    userId: string;
  },
  header?: {
    id: string;
    name: string;
    content: JSONContent;
    config: Record<string, unknown>;
  }
) {
  const { companyId, userId } = documentTemplate;
  const now = datetime.timestamp();

  await withTransaction(db, async (trx) => {
    if (header) {
      await trx
        .insertInto("documentSection")
        .values({
          id: header.id,
          companyId,
          name: header.name,
          placement: "header",
          content: jsonb(header.content),
          config: jsonb(header.config),
          createdBy: userId
        })
        .onConflict((oc) =>
          oc.columns(["id", "companyId"]).doUpdateSet({
            config: jsonb(header.config),
            updatedBy: userId,
            updatedAt: now
          })
        )
        .execute();
    }

    const template = {
      blocks: jsonb(documentTemplate.blocks),
      theme: jsonb(documentTemplate.theme),
      settings: jsonb(documentTemplate.settings),
      headerSectionId: documentTemplate.headerSectionId,
      footerSectionId: documentTemplate.footerSectionId,
      // Always persist the current schema version of the JSON we're writing.
      formatVersion: CURRENT_TEMPLATE_FORMAT_VERSION,
      updatedBy: userId,
      updatedAt: now
    };
    await trx
      .insertInto("documentTemplate")
      .values({
        ...template,
        companyId,
        documentType: documentTemplate.documentType,
        createdBy: userId
      })
      .onConflict((oc) =>
        oc.columns(["companyId", "documentType"]).doUpdateSet(template)
      )
      .execute();
  });
}

export async function getDocumentSections(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("documentSection")
    .select("*")
    .eq("companyId", companyId)
    .order("name");
}

export async function getDocumentSection(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return client
    .from("documentSection")
    .select("*")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
}

export async function getDocumentSectionsByIds(
  client: SupabaseClient<Database>,
  companyId: string,
  ids: string[]
) {
  return client
    .from("documentSection")
    .select("*")
    .eq("companyId", companyId)
    .in("id", ids);
}

/** The section row: `settings.documentSection.save` is the operation. */
export async function upsertDocumentSection(
  client: SupabaseClient<Database>,
  documentSection: {
    id?: string;
    companyId: string;
    name: string;
    placement: DocumentSectionPlacement;
    content: JSONContent;
    config?: Record<string, unknown>;
  } & ({ createdBy: string } | { updatedBy: string })
) {
  // Editing a system default forks it into a real row keyed by the same id, so
  // it overrides the built-in everywhere it's referenced. Upsert keeps repeat
  // edits idempotent (the row may or may not exist yet).
  if (documentSection.id && isBuiltInSectionId(documentSection.id)) {
    const actor =
      "createdBy" in documentSection
        ? documentSection.createdBy
        : documentSection.updatedBy;
    return client
      .from("documentSection")
      .upsert(
        {
          id: documentSection.id,
          companyId: documentSection.companyId,
          name: documentSection.name,
          placement: documentSection.placement,
          content: documentSection.content as NonNullable<Json>,
          config: (documentSection.config ?? {}) as NonNullable<Json>,
          createdBy: actor,
          updatedBy: actor,
          updatedAt: new Date().toISOString()
        },
        { onConflict: "id,companyId" }
      )
      .select("id");
  }

  if ("createdBy" in documentSection) {
    return client
      .from("documentSection")
      .insert({
        ...documentSection,
        content: documentSection.content as NonNullable<Json>,
        config: (documentSection.config ?? {}) as NonNullable<Json>
      })
      .select("id");
  }
  const { id, companyId, ...update } = documentSection;
  return requireAffected(
    client
      .from("documentSection")
      .update({
        ...update,
        content: update.content as NonNullable<Json>,
        config: (update.config ?? {}) as NonNullable<Json>,
        updatedAt: new Date().toISOString()
      })
      .eq("id", id ?? "")
      .eq("companyId", companyId)
      .select("id")
  );
}

/** The section row: `settings.documentSection.delete` is the operation. */
export async function deleteDocumentSection(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("documentSection")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

/**
 * Fetch the given section ids and return them keyed by id for rendering.
 */
export async function resolveSections(
  client: SupabaseClient<Database>,
  companyId: string,
  ids: string[]
): Promise<Record<string, ResolvedSection>> {
  if (ids.length === 0) return {};
  const map: Record<string, ResolvedSection> = {};

  // System sections live in code, not the DB. Seed them first so a stored row
  // with the same id (a customized/forked default) overrides below.
  for (const id of ids) {
    const builtIn = getBuiltInSection(id);
    if (builtIn) map[id] = builtIn;
  }

  const dbIds = ids.filter((id) => !map[id] || map[id]?.builtIn);
  const { data } = await getDocumentSectionsByIds(client, companyId, dbIds);
  for (const row of (data ?? []) as ResolvedSection[]) {
    map[row.id] = {
      id: row.id,
      name: row.name,
      placement: row.placement,
      content: row.content,
      config: row.config
    };
  }
  return map;
}

export async function getWebhook(client: SupabaseClient<Database>, id: string) {
  return client.from("webhook").select("*").eq("id", id).single();
}

export const WEBHOOKS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: true }]
};

export async function getWebhooks(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("webhook")
    .select("*", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, WEBHOOKS_PAGING);
  }

  return query;
}

export async function getWebhookTables(client: SupabaseClient<Database>) {
  return client.from("webhookTable").select("*").order("name");
}

export async function insertCompany(
  client: SupabaseClient<Database>,
  company: z.infer<typeof companyValidator>,
  companyGroupId?: string
) {
  return client
    .from("company")
    .insert({ ...company, companyGroupId })
    .select("id")
    .single();
}

export async function insertSubsidiary(
  client: SupabaseClient<Database>,
  subsidiary: z.infer<typeof subsidiaryValidator> & {
    companyGroupId: string;
    createdBy: string;
    isEliminationEntity?: boolean;
  }
) {
  // company has no createdBy column.
  const { id: _, createdBy: _createdBy, ...data } = subsidiary;
  return client.from("company").insert(data).select("id").single();
}

/** Only the company fields: `updateSubsidiaryDetails` gates it and drops the cached time zone. */
/**
 * Writes a subsidiary's details. Bypasses row-level security when given the
 * system client (Settings → Company owns `company`), so it is scoped to the
 * caller's company group.
 */
export async function updateSubsidiary(
  client: SupabaseClient<Database>,
  id: string,
  companyGroupId: string,
  subsidiary: Partial<z.infer<typeof subsidiaryValidator>> & {
    updatedBy: string;
  }
) {
  const { id: _, ...data } = subsidiary;
  return requireAffected(
    client
      .from("company")
      .update(data)
      .eq("id", id)
      .eq("companyGroupId", companyGroupId)
      .select("id")
  );
}

/**
 * Who may own a company group: an active employee of any company in it. The
 * one rule behind the billing page's list (`listOwnershipCandidates`) and the
 * transfer's check (`readOwnershipTransfer`). Read past RLS: the group's other
 * companies are not the caller's.
 */
function ownershipCandidates(db: Kysely<KyselyDatabase>, groupId: string) {
  return db
    .selectFrom("employee")
    .innerJoin("company", "company.id", "employee.companyId")
    .innerJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
    )
    .where("employee.active", "=", true)
    .where("userToCompany.role", "=", "employee")
    .where("company.companyGroupId", "=", groupId);
}

/** The users the owner of `companyId`'s group may hand it to (`ownershipCandidates`). */
export async function listOwnershipCandidates(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ id: string; fullName: string | null; email: string }[]> {
  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirst();
  if (!company?.companyGroupId) return [];
  return ownershipCandidates(db, company.companyGroupId)
    .innerJoin("user", "user.id", "employee.id")
    .select(["user.id", "user.fullName", "user.email"])
    .distinct()
    .orderBy("user.fullName")
    .execute();
}

/**
 * What deciding a transfer of the company group's ownership reads: the group
 * and its owner, and whether the new owner is one of its
 * `ownershipCandidates`. Read past RLS: `transferCompanyOwnership` decides
 * itself.
 */
export async function readOwnershipTransfer(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; newOwnerId: string }
): Promise<{
  groupId: string;
  ownerId: string | null;
  newOwnerIsGroupEmployee: boolean;
} | null> {
  const group = await db
    .selectFrom("company")
    .innerJoin("companyGroup", "companyGroup.id", "company.companyGroupId")
    .select(["companyGroup.id as groupId", "companyGroup.ownerId"])
    .where("company.id", "=", args.companyId)
    .executeTakeFirst();
  if (!group) return null;

  const employee = await ownershipCandidates(db, group.groupId)
    .select("employee.id")
    .where("employee.id", "=", args.newOwnerId)
    .limit(1)
    .executeTakeFirst();

  return {
    groupId: group.groupId,
    ownerId: group.ownerId,
    newOwnerIsGroupEmployee: employee !== undefined
  };
}

/**
 * Hand the company group to `toOwnerId`, only while `fromOwnerId` still owns
 * it. False when the group changed hands since it was read.
 */
export async function setCompanyGroupOwner(
  db: Kysely<KyselyDatabase>,
  args: {
    groupId: string;
    fromOwnerId: string;
    toOwnerId: string;
    userId: string;
  }
): Promise<boolean> {
  const updated = await db
    .updateTable("companyGroup")
    .set({ ownerId: args.toOwnerId, updatedBy: args.userId })
    .where("id", "=", args.groupId)
    .where("ownerId", "=", args.fromOwnerId)
    .returning("id")
    .executeTakeFirst();
  return updated !== undefined;
}

export async function updateCompanyPlan(
  client: SupabaseClient<Database>,
  data: {
    companyId: string;
    stripeCustomerId: string;
    stripeSubscriptionId: string;
    stripeSubscriptionStatus: string;
    subscriptionStartDate: string;
  }
) {
  // Extract companyId and build the update data without it
  const { companyId, ...updateData } = data;

  return requireAffected(
    client
      .from("companyPlan")
      .update(updateData)
      .eq("id", companyId)
      .select("id")
  );
}

/** Only the company row: `settings.company.update` also handles a base-currency change and the cached time zone. */
export async function updateCompany(
  client: SupabaseClient<Database>,
  companyId: string,
  company: Partial<z.infer<typeof companyValidator>> & {
    updatedBy: string;
  }
) {
  return requireAffected(
    client
      .from("company")
      .update(sanitize(company))
      .eq("id", companyId)
      .select("id")
  );
}

/**
 * Why the company's base currency cannot change: the reason codes of SQL
 * `base_currency_change_blockers`, which the `company` trigger also enforces.
 * Empty when it may change.
 */
export async function getBaseCurrencyChangeBlockers(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string
): Promise<BaseCurrencyChangeBlocker[]> {
  const result = await sql<{ reason: BaseCurrencyChangeBlocker }>`
    SELECT "reason" FROM public.base_currency_change_blockers(${companyId})
  `.execute(db);
  return result.rows.map((row) => row.reason);
}

/**
 * What a base currency change of the company would touch: the blockers, the
 * stored amounts that keep their numbers and are read in the new currency,
 * and the records set to the current base that move with it.
 */
export async function getBaseCurrencyChangePreview(
  db: Kysely<KyselyDatabase>,
  companyId: string
) {
  const [blockers, counts] = await Promise.all([
    getBaseCurrencyChangeBlockers(db, companyId),
    sql<{
      baseCurrencyCode: string;
      itemCosts: number;
      itemPrices: number;
      workCenterRates: number;
      approvalRules: number;
      customers: number;
      suppliers: number;
      supplierParts: number;
      bankAccounts: number;
    }>`
      SELECT
        c."baseCurrencyCode",
        (SELECT count(*)::int FROM "itemCost"
          WHERE "companyId" = c."id"
            AND (coalesce("unitCost", 0) <> 0 OR coalesce("standardCost", 0) <> 0)) AS "itemCosts",
        (SELECT count(*)::int FROM "itemUnitSalePrice"
          WHERE "companyId" = c."id" AND coalesce("unitSalePrice", 0) <> 0) AS "itemPrices",
        (SELECT count(*)::int FROM "workCenter"
          WHERE "companyId" = c."id"
            AND (coalesce("laborRate", 0) <> 0 OR coalesce("machineRate", 0) <> 0
              OR coalesce("overheadRate", 0) <> 0)) AS "workCenterRates",
        (SELECT count(*)::int FROM "approvalRule" WHERE "companyId" = c."id") AS "approvalRules",
        (SELECT count(*)::int FROM "customer"
          WHERE "companyId" = c."id" AND "currencyCode" = c."baseCurrencyCode") AS "customers",
        (SELECT count(*)::int FROM "supplier"
          WHERE "companyId" = c."id" AND "currencyCode" = c."baseCurrencyCode") AS "suppliers",
        (SELECT count(*)::int FROM "supplierPart"
          WHERE "companyId" = c."id" AND "currencyCode" = c."baseCurrencyCode") AS "supplierParts",
        (SELECT count(*)::int FROM "customerBankAccount"
          WHERE "companyId" = c."id" AND "currencyCode" = c."baseCurrencyCode")
          + (SELECT count(*)::int FROM "supplierBankAccount"
          WHERE "companyId" = c."id" AND "currencyCode" = c."baseCurrencyCode") AS "bankAccounts"
      FROM "company" c
      WHERE c."id" = ${companyId}
    `.execute(db)
  ]);
  const row = counts.rows[0];
  if (!row) throw new NotFoundRefusal({ message: "Company not found" });
  const { baseCurrencyCode, ...relabel } = row;
  return { baseCurrencyCode, blockers, ...relabel };
}

/**
 * Company update for a BASE-CURRENCY change. The change relabels: every
 * stored amount keeps its number and is read in the new currency, which the
 * `company` trigger allows only while no amount depends on the old base. In
 * the same transaction:
 * - exchange-rate overrides are deleted: they are denominated in the old
 *   base and would rate every new document wrong;
 * - for the company at the top of its group, the group's historical rates
 *   are cleared: they are stated against its old base;
 * - the new base is made active in the group's currencies, which posting
 *   reads for its decimal places;
 * - the item price ladders and the item, customer and customer-type rental
 *   rates written in the old base move to the new one (the item page reads
 *   the ladder of the base, rentals the rates of the agreement's currency);
 * - unless `keepRecordCurrencies`, the customers, suppliers, supplier parts
 *   and bank accounts set to the old base move with it;
 * - a parent's elimination entity, which copied the parent's base, follows.
 * Kysely throws on rollback; the service functions try/catch.
 */
export async function updateCompanyWithBaseCurrencyChange(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  company: Partial<z.infer<typeof subsidiaryValidator>> & {
    updatedBy: string;
    keepRecordCurrencies?: boolean;
  },
  // The subsidiary update also writes `parentCompanyId`.
  allowedFields: readonly string[] = Object.keys(companyValidator.shape)
) {
  // An explicit allow-list of the company form's fields, never the caller's
  // object: Kysely bypasses RLS and the API passes `company` through with
  // whatever keys were sent, so a spread would reach any column of the row.
  const allowed = new Set<string>(allowedFields);
  const fields = Object.fromEntries(
    Object.entries(sanitize(company)).filter(([key]) => allowed.has(key))
  ) as Partial<z.infer<typeof subsidiaryValidator>>;

  return db.transaction().execute(async (trx) => {
    // The `company` trigger refuses a base change in a transaction without
    // this flag: no other writer moves the rows below.
    await sql`SELECT set_config('app.base_currency_change', 'true', true)`.execute(
      trx
    );
    const current = await trx
      .selectFrom("company")
      .select(["baseCurrencyCode", "companyGroupId", "parentCompanyId"])
      .where("id", "=", companyId)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const oldBase = current.baseCurrencyCode;
    const newBase = fields.baseCurrencyCode ?? oldBase;

    await trx
      .updateTable("company")
      .set({ ...fields, updatedBy: company.updatedBy })
      .where("id", "=", companyId)
      .execute();
    // `oldBase` is read under the row lock: a save that lost a race to the
    // same change finds the base moved and leaves later overrides alone.
    if (newBase === oldBase) return;

    const restamp = { currencyCode: newBase, updatedBy: company.updatedBy };
    await trx
      .deleteFrom("exchangeRateOverride")
      .where("companyId", "=", companyId)
      .execute();

    if (current.companyGroupId) {
      const decimalPlaces =
        currencies.find((currency) => currency.code === newBase)
          ?.decimalPlaces ?? 2;
      await trx
        .insertInto("currency")
        .values({
          code: newBase,
          decimalPlaces,
          active: true,
          companyGroupId: current.companyGroupId,
          createdBy: company.updatedBy
        })
        .onConflict((oc) =>
          oc
            .columns(["code", "companyGroupId"])
            .doUpdateSet({ active: true, updatedBy: company.updatedBy })
        )
        .execute();
      // A historical rate is stated against the group's presentation
      // currency, the base of the company at the top of the group.
      if (!current.parentCompanyId) {
        await trx
          .updateTable("currency")
          .set({ historicalExchangeRate: null, updatedBy: company.updatedBy })
          .where("companyGroupId", "=", current.companyGroupId)
          .where("historicalExchangeRate", "is not", null)
          .execute();
      }
    }

    await trx
      .updateTable("itemUnitSalePrice")
      .set(restamp)
      .where("companyId", "=", companyId)
      .where("currencyCode", "=", oldBase)
      .execute();
    // A rate that already exists in the new base keeps both (one per currency).
    await trx
      .updateTable("itemRentalRate")
      .set(restamp)
      .where("companyId", "=", companyId)
      .where("currencyCode", "=", oldBase)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("itemRentalRate as existing")
              .select("existing.id")
              .where("existing.companyId", "=", companyId)
              .where("existing.currencyCode", "=", newBase)
              .whereRef("existing.itemId", "=", "itemRentalRate.itemId")
          )
        )
      )
      .execute();
    await trx
      .updateTable("customerItemRentalRate")
      .set(restamp)
      .where("companyId", "=", companyId)
      .where("currencyCode", "=", oldBase)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom("customerItemRentalRate as existing")
              .select("existing.id")
              .where("existing.companyId", "=", companyId)
              .where("existing.currencyCode", "=", newBase)
              .whereRef("existing.itemId", "=", "customerItemRentalRate.itemId")
              .where((sub) =>
                sub.or([
                  sub(
                    "existing.customerId",
                    "=",
                    sub.ref("customerItemRentalRate.customerId")
                  ),
                  sub(
                    "existing.customerTypeId",
                    "=",
                    sub.ref("customerItemRentalRate.customerTypeId")
                  )
                ])
              )
          )
        )
      )
      .execute();

    if (!company.keepRecordCurrencies) {
      for (const table of [
        "customer",
        "supplier",
        "supplierPart",
        "customerBankAccount",
        "supplierBankAccount"
      ] as const) {
        await trx
          .updateTable(table)
          .set(restamp)
          .where("companyId", "=", companyId)
          .where("currencyCode", "=", oldBase)
          .execute();
      }
    }

    if (!current.companyGroupId) return;
    const eliminationEntity = await trx
      .selectFrom("company")
      .select("id")
      .where("parentCompanyId", "=", companyId)
      .where("companyGroupId", "=", current.companyGroupId)
      .where("isEliminationEntity", "=", true)
      .where("baseCurrencyCode", "=", oldBase)
      .executeTakeFirst();
    if (eliminationEntity) {
      await trx
        .updateTable("company")
        .set({ baseCurrencyCode: newBase, updatedBy: company.updatedBy })
        .where("id", "=", eliminationEntity.id)
        .execute();
    }
  });
}

// NOTE: updateIntegrationMetadata lives in settings.server.ts, NOT here. It needs
// the service-role client for the Vault RPC, and this file is re-exported by the
// client barrel (~/modules/settings) — a `@carbon/auth/client.server` import here
// would pull the service-role client into the browser bundle (Vite blocks it).

export async function updateLogoDark(
  client: SupabaseClient<Database>,
  companyId: string,
  logoDark: string | null
) {
  return requireAffected(
    client
      .from("company")
      .update(
        sanitize({
          logoDark
        })
      )
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateLogoDarkIcon(
  client: SupabaseClient<Database>,
  companyId: string,
  logoDarkIcon: string | null
) {
  return requireAffected(
    client
      .from("company")
      .update(sanitize({ logoDarkIcon }))
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateLogoLight(
  client: SupabaseClient<Database>,
  companyId: string,
  logoLight: string | null
) {
  return requireAffected(
    client
      .from("company")
      .update(sanitize({ logoLight }))
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateLogoLightIcon(
  client: SupabaseClient<Database>,
  companyId: string,
  logoLightIcon: string | null
) {
  return requireAffected(
    client
      .from("company")
      .update(sanitize({ logoLightIcon }))
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateLogoWatermark(
  client: SupabaseClient<Database>,
  companyId: string,
  logoWatermark: string | null
) {
  return requireAffected(
    client
      .from("company")
      .update(sanitize({ logoWatermark }))
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateProductLabelSize(
  client: SupabaseClient<Database>,
  companyId: string,
  productLabelSize: string
) {
  return requireAffected(
    client
      .from("companySettings")
      .update(sanitize({ productLabelSize }))
      .eq("id", companyId)
      .select("id")
  );
}

export async function updateSequence(
  client: SupabaseClient<Database>,
  table: string,
  companyId: string,
  sequence: Partial<z.infer<typeof sequenceValidator>> & {
    updatedBy: string;
  }
) {
  return client
    .from("sequence")
    .update(sanitize(sequence))
    .eq("companyId", companyId)
    .eq("table", table);
}

// ── Planning ownership + tolerance (spec §P1.3 / §P1.6) ────────────────────
// The responsibleEmployee ladder's configurable rungs: company default →
// per-location → per-(location, item group). The item-group tier is
// LOCATION-SPECIFIC, stored sparsely in itemPostingGroupResponsibility — an
// inheritance tree (the printer AssignmentsCard model), never a matrix.

export async function getItemPostingGroupResponsibilities(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("itemPostingGroupResponsibility")
    .select("id, locationId, itemPostingGroupId, responsibleEmployee")
    .eq("companyId", companyId);
}

export async function setLocationResponsibleEmployee(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    employeeId: string | null;
    userId: string;
  }
) {
  // `location` belongs to Resources → Locations; the operation passes the
  // system client, so the write is scoped to the company. Returning the row
  // tells a location of another company (no row) from a written one.
  return client
    .from("location")
    .update({ responsibleEmployee: args.employeeId, updatedBy: args.userId })
    .eq("id", args.locationId)
    .eq("companyId", args.companyId)
    .select("id");
}

/**
 * Set a location's goods-in storage units (null clears one). The Kysely handle
 * bypasses row-level security, so the caller checks `resources` update.
 * Undefined when the location is not the company's; "sameUnit" when the two
 * would be one unit.
 */
export async function setLocationGoodsInStorage(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    locationId: string;
    inspectionStorageUnitId?: string | null;
    rejectedStorageUnitId?: string | null;
    userId: string;
  }
) {
  return withTransaction(db, async (trx) => {
    const stored = await trx
      .selectFrom("location")
      .select(["inspectionStorageUnitId", "rejectedStorageUnitId"])
      .where("id", "=", args.locationId)
      .where("companyId", "=", args.companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!stored) return undefined;
    const inspection =
      args.inspectionStorageUnitId === undefined
        ? stored.inspectionStorageUnitId
        : args.inspectionStorageUnitId;
    const rejected =
      args.rejectedStorageUnitId === undefined
        ? stored.rejectedStorageUnitId
        : args.rejectedStorageUnitId;
    if (inspection && inspection === rejected) return "sameUnit" as const;
    return trx
      .updateTable("location")
      .set({
        ...(args.inspectionStorageUnitId !== undefined
          ? { inspectionStorageUnitId: args.inspectionStorageUnitId }
          : {}),
        ...(args.rejectedStorageUnitId !== undefined
          ? { rejectedStorageUnitId: args.rejectedStorageUnitId }
          : {}),
        updatedBy: args.userId
      })
      .where("id", "=", args.locationId)
      .where("companyId", "=", args.companyId)
      .returning("id")
      .executeTakeFirst();
  });
}

/**
 * Upsert one (location, item group) ownership cell; clearing the employee
 * DELETES the row (unset → inherit up the tree, matching printers).
 */
export async function upsertItemPostingGroupResponsibility(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    itemPostingGroupId: string;
    employeeId: string | null;
    userId: string;
  }
) {
  if (!args.employeeId) {
    return client
      .from("itemPostingGroupResponsibility")
      .delete()
      .eq("companyId", args.companyId)
      .eq("locationId", args.locationId)
      .eq("itemPostingGroupId", args.itemPostingGroupId);
  }
  // Update first, insert only when the cell is new: an upsert would restate
  // `createdBy` on every reassignment.
  const updated = await client
    .from("itemPostingGroupResponsibility")
    .update({
      responsibleEmployee: args.employeeId,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .eq("companyId", args.companyId)
    .eq("locationId", args.locationId)
    .eq("itemPostingGroupId", args.itemPostingGroupId)
    .select("id");
  if (updated.error || (updated.data?.length ?? 0) > 0) return updated;
  return client
    .from("itemPostingGroupResponsibility")
    .insert({
      companyId: args.companyId,
      locationId: args.locationId,
      itemPostingGroupId: args.itemPostingGroupId,
      responsibleEmployee: args.employeeId,
      createdBy: args.userId
    })
    .select("id");
}
/**
 * Unpack a `.carbon.tar.gz` (a whole backup folder) into a fresh
 * `exports/<name>/` so restore/import can read it. Streams entry-by-entry — every
 * file is small and under the bucket size cap — so a multi-GB prod backup is
 * never uploaded as one (over-cap) object. Returns the folder name.
 *
 * Server-only (tar-stream + zlib). Shared by the Settings upload route and the
 * onboarding "restore from a backup" flow.
 */
export async function unpackBackupArchive(
  client: SupabaseClient<Database>,
  companyId: string,
  source: Readable
): Promise<{ name: string; assetErrors: number }> {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${ts}_uploaded`;
  const dir = `exports/${name}`;
  let manifestSeen = false;
  // Split critical (manifest + table) failures from asset failures: a missing
  // table breaks the load, but assets are best-effort downstream (the restore
  // only warns on a failed asset copy), so a hiccuped asset must not block it.
  let criticalErrors = 0;
  let assetErrors = 0;

  const extract = tarExtract();
  const gunzip = createGunzip();
  source.on("error", (err) => extract.destroy(err));
  gunzip.on("error", (err) => extract.destroy(err));

  await new Promise<void>((resolve, reject) => {
    extract.on("entry", (header, stream, next) => {
      const chunks: Buffer[] = [];
      stream.on("data", (c: Buffer) => chunks.push(c));
      stream.on("error", next);
      stream.on("end", async () => {
        try {
          const rel = header.name;
          // Reject path traversal; only land files inside this backup's folder.
          if (rel.includes("..") || rel.startsWith("/")) {
            next();
            return;
          }
          const up = await client.storage
            .from(companyId)
            .upload(
              `${dir}/${stripSpecialCharacters(rel)}`,
              Buffer.concat(chunks),
              {
                upsert: true
              }
            );
          if (up.error) {
            if (rel.startsWith("assets/")) assetErrors++;
            else criticalErrors++;
          } else if (rel === "manifest.json") {
            // Only mark the manifest seen once it's actually landed — an
            // interrupted/failed upload must not pass the completeness check
            // below and yield a phantom folder a restore would fire against.
            manifestSeen = true;
          }
          next();
        } catch (err) {
          next(err as Error);
        }
      });
    });
    extract.on("finish", resolve);
    extract.on("error", reject);
    source.pipe(gunzip).pipe(extract);
  });

  if (!manifestSeen) {
    throw new Error("Archive is missing manifest.json");
  }
  if (criticalErrors > 0) {
    // A manifest or table file failed to land — the folder is unrestorable.
    // Surface it rather than return a name a restore would later fail on with
    // an opaque "manifest not found".
    throw new Error(
      `${criticalErrors} critical file(s) failed to upload — the backup is incomplete. Retry the upload.`
    );
  }
  return { name, assetErrors };
}
const log = getLogger("erp", "settings", "backups");

/**
 * Backups are a Business/Enterprise feature (`BACKUPS`), plus an escape hatch for
 * internal staff and local dev (`canAccessBackups`). Community/Starter cannot
 * reach them. Shared by every backup route gate so they can never diverge.
 */
export async function canManageBackups(
  client: SupabaseClient<Database>,
  companyId: string,
  email: string | null | undefined
): Promise<boolean> {
  if (canAccessBackups(email)) return true;
  return companyHasFeature(client, companyId, { feature: "BACKUPS" });
}

// Server-only: enqueues the in-place restore inngest jobs and computes the
// live compatibility verdict. Kept out of the route module so `@carbon/jobs`
// (which pulls Node `Buffer` via the Inngest client) never lands in the
// browser bundle.

/**
 * The Backups loader's list: each ready backup's manifest diffed against
 * TODAY's schema, so the badge and the restore disclosure describe what a
 * restore would actually do right now. Computed on every load rather than
 * stored — a verdict written at export time compares the manifest against the
 * very schema it was projected from and can only ever say "ready".
 */
export async function getCompanyBackups(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ data: CompanyBackupSummary[] | null; error: Error | null }> {
  const { data, error } = await listCompanyBackupFolders(client, companyId);
  if (error || !data) return { data: null, error };

  // One schema read per page load, shared by every row. A failure here must
  // NOT take the page down: listing, downloading and deleting backups all work
  // without a verdict, and the restore has its own gate. So a database that is
  // unreachable or out of connections costs the badges, not the screen.
  let catalog: Awaited<ReturnType<typeof getCompanyTableCatalog>> | null = null;
  if (data.some((b) => b.manifest)) {
    try {
      catalog = await getCompanyTableCatalog(db);
    } catch (err) {
      log.warning(
        "Backups: live compatibility unavailable — listing without it",
        {
          companyId,
          error: err
        }
      );
    }
  }

  return {
    data: data.map(({ manifest, ...summary }) => {
      // No catalog (schema unreadable) or no manifest (incomplete export) →
      // `compatibility` stays null: "not checked", never a green "ready".
      if (!catalog || !manifest) return summary;
      const report = reportBackupCompatibility(catalog, manifest);
      return {
        ...summary,
        compatibility: {
          status: compatibilityStatus(report),
          findings: report.findings
        }
      };
    }),
    error: null
  };
}

/**
 * Kick off an in-place restore of `filePath` (one of this company's own
 * backups). The job snapshots the current state, wipes the company's data and
 * loads the backup. Returns the restore run id used to poll status and to
 * keep/revert the result.
 */
export async function startCompanyRestore(args: {
  companyId: string;
  userId: string;
  filePath: string;
  includeStorage: "none" | "all";
  label?: string;
}): Promise<string> {
  const restoreRunId = nanoid();
  await trigger("company-restore", { ...args, restoreRunId });
  return restoreRunId;
}

/** Keep a restore — drop the pre-restore snapshot + marker. */
export async function finalizeCompanyRestore(args: {
  companyId: string;
  restoreRunId: string;
}): Promise<void> {
  await trigger("company-restore-finalize", args);
}

/** Undo a restore — wipe again and reload the pre-restore snapshot. */
export async function revertCompanyRestore(args: {
  companyId: string;
  restoreRunId: string;
}): Promise<void> {
  await trigger("company-restore-revert", args);
}

/**
 * Clear the failed-export marker once the user has acknowledged it. Service
 * role: `externalIntegrationMapping` has no DELETE policy, and the marker is
 * written by the export job (see EXPORT_INTEGRATION in
 * packages/jobs/src/inngest/functions/tasks/company-export.ts).
 */
export async function dismissCompanyExportFailure(
  companyId: string
): Promise<void> {
  const serviceRole = getCarbonServiceRole();
  await serviceRole
    .from("externalIntegrationMapping")
    .delete()
    .eq("integration", "company-export")
    .eq("companyId", companyId);
}

/**
 * Permanently delete this company's rows whose NOT-NULL FK escapes company scope
 * (and rows depending on them) — the data the export guard refuses on, and the
 * reason a restore's pre-restore snapshot fails on a company with them. Only
 * ever called from the user-confirmed "Remove corrupted data and restore"
 * action. One transaction; children first (see `purgeScopeViolations`).
 */
export async function purgeCorruptedRows(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ deleted: Array<{ table: string; rows: number }> }> {
  const serviceRole = getCarbonServiceRole();
  const company = await serviceRole
    .from("company")
    .select("companyGroupId")
    .eq("id", companyId)
    .single();
  if (company.error) throw new Error(company.error.message);

  const catalog = await getCompanyTableCatalog(db);
  const { exportable } = selectExportableTables(catalog);
  const byName = new Map(catalog.tables.map((t) => [t.name, t]));
  const result = await db
    .transaction()
    .execute((trx) =>
      purgeScopeViolations(
        trx,
        exportable,
        byName,
        companyId,
        company.data.companyGroupId ?? null
      )
    );
  log.warning("Backups: purged out-of-scope rows before restore", {
    companyId,
    deleted: result.deleted
  });
  return result;
}

/**
 * Starts a company backup export (`carbon/company-export`). The caller has
 * already checked `update: settings` and `canManageBackups`; the job itself
 * enforces the BACKUPS entitlement.
 */
export async function exportCompanyBackup(args: {
  companyId: string;
  userId: string;
  label?: string;
  includeStorage?: "none" | "all";
  /** Opt-in recovery: leave out rows whose links escape company scope. */
  skipCorrupted?: boolean;
}): Promise<{ error: Error | null }> {
  try {
    await trigger("company-export", {
      companyId: args.companyId,
      userId: args.userId,
      label: args.label?.slice(0, 80),
      includeStorage: args.includeStorage ?? "none",
      skipCorrupted: args.skipCorrupted === true
    });
    return { error: null };
  } catch (error) {
    log.error("Failed to start backup export", {
      companyId: args.companyId,
      error
    });
    return { error: error as Error };
  }
}
// Server-only: enqueues the demo-template inngest jobs. Kept out of the route
// module so `@carbon/jobs` (which pulls Node `Buffer` via the Inngest client)
// never lands in the browser bundle.

/**
 * Apply a demo dataset to this company. Always snapshots first, so the result is
 * revertible — `snapshot: true` also drives the wipe, since wiping without a
 * snapshot would be unrecoverable. Returns the run id used to poll status and to
 * keep/revert the result.
 */
export async function startCompanyTemplate(args: {
  companyId: string;
  userId: string;
  datasetKey: string;
}): Promise<string> {
  const templateRunId = nanoid();
  await trigger("company-template", {
    ...args,
    templateRunId,
    snapshot: true
  });
  return templateRunId;
}

/**
 * Resolve a settled template run — drop the pre-apply snapshot, then the marker.
 * Backs both "Keep" (on a ready run) and "Dismiss" (on a failed one): they are
 * the same operation. Deleting the marker row from here instead would strand the
 * snapshot folder in storage, since a failed revert keeps its `snapshotPath` so
 * the user can retry.
 */
export async function finalizeCompanyTemplate(args: {
  companyId: string;
  templateRunId: string;
}): Promise<void> {
  await trigger("company-template-finalize", args);
}

/** Undo an applied template — wipe again and reload the pre-apply snapshot. */
export async function revertCompanyTemplate(args: {
  companyId: string;
  userId: string;
  templateRunId: string;
}): Promise<void> {
  await trigger("company-template-revert", args);
}
type Client = SupabaseClient<Database>;

export interface PreviewEntity {
  id: string;
  label: string;
}

/** A recent record for the preview picker; `revisionId` only on revised types. */
type PreviewRow = {
  id: string | null;
  readableId: string | null;
  revisionId?: number | null;
};

/**
 * The latest handful of records of a document type that supports previewing
 * against a real record; null for any other type. The picker is for sampling,
 * not browsing.
 *
 * Purchase orders and quotes are revised: two revisions share a readable id,
 * so they read `revisionId` for the picker to label them apart. Sales orders
 * are NOT revised (the column exists but nothing writes it).
 */
async function recentPreviewRows(
  client: Client,
  companyId: string,
  documentType: string
): Promise<PreviewRow[] | null> {
  const latest = { ascending: false };
  switch (documentType) {
    case "salesInvoice": {
      const { data, error } = await client
        .from("salesInvoices")
        .select("id, invoiceId")
        .eq("companyId", companyId)
        .order("createdAt", latest)
        .limit(6);
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        readableId: row.invoiceId
      }));
    }
    case "salesOrder": {
      const { data, error } = await client
        .from("salesOrders")
        .select("id, salesOrderId")
        .eq("companyId", companyId)
        .order("createdAt", latest)
        .limit(6);
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        readableId: row.salesOrderId
      }));
    }
    case "purchaseOrder": {
      const { data, error } = await client
        .from("purchaseOrders")
        .select("id, purchaseOrderId, revisionId")
        .eq("companyId", companyId)
        .order("createdAt", latest)
        .limit(6);
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        readableId: row.purchaseOrderId,
        revisionId: row.revisionId
      }));
    }
    case "quote": {
      const { data, error } = await client
        .from("quotes")
        .select("id, quoteId, revisionId")
        .eq("companyId", companyId)
        .order("createdAt", latest)
        .limit(6);
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        readableId: row.quoteId,
        revisionId: row.revisionId
      }));
    }
    case "stockTransfer": {
      const { data, error } = await client
        .from("stockTransfer")
        .select("id, stockTransferId")
        .eq("companyId", companyId)
        .order("createdAt", latest)
        .limit(6);
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        readableId: row.stockTransferId
      }));
    }
    default:
      return null;
  }
}

/** Recent records of a document type, to populate the preview record picker. */
export async function listPreviewEntities(
  client: Client,
  companyId: string,
  documentType: string
): Promise<PreviewEntity[]> {
  const rows = await recentPreviewRows(client, companyId, documentType);
  return (rows ?? []).flatMap(({ id, readableId, revisionId }) =>
    id ? [{ id, label: withRevisionSuffix(readableId, revisionId) || id }] : []
  );
}

const emptyThumbnails: Record<string, string | null> = {};

/**
 * The codes a picked quote's or order's lines name, for its tax summary, as the
 * PDF route reads them. Service role: the caller checked `update: settings`,
 * and the tax tables need accounting, sales or purchasing view.
 */
async function previewTaxCodes(
  companyId: string,
  lines: ReadonlyArray<{ taxCodeId: string | null }> | null
) {
  const taxCodeIds = [
    ...new Set(
      (lines ?? []).flatMap((line) => (line.taxCodeId ? [line.taxCodeId] : []))
    )
  ];
  if (taxCodeIds.length === 0) return null;
  const taxCodes = await getCarbonServiceRole()
    .from("taxCode")
    .select(TAX_CODE_SUMMARY_SELECT)
    .eq("companyId", companyId)
    .in("id", taxCodeIds);
  if (taxCodes.error) throw taxCodes.error;
  return taxCodes.data;
}

/**
 * Fetch the real data props a document's PDF needs for a record id, mirroring
 * the live PDF route loaders. Returns null when unsupported / not found, so the
 * preview falls back to sample data.
 */
export async function buildPreviewProps(
  client: Client,
  companyId: string,
  documentType: string,
  id: string
): Promise<Record<string, unknown> | null> {
  const [company, companySettings] = await Promise.all([
    getCompany(client, companyId),
    getCompanySettings(client, companyId)
  ]);
  if (!company.data) return null;
  const base = {
    company: company.data,
    companySettings: companySettings.data,
    thumbnails: emptyThumbnails
  };

  switch (documentType) {
    case "salesInvoice": {
      const [
        invoice,
        lines,
        locations,
        shipment,
        terms,
        payment,
        shipping,
        shippingTerms,
        ar
      ] = await Promise.all([
        getSalesInvoice(client, id),
        getSalesInvoiceLines(client, id),
        getSalesInvoiceCustomerDetails(client, id),
        getSalesInvoiceShipment(client, id),
        getSalesTerms(client, companyId),
        getPaymentTermsList(client, companyId),
        getShippingMethodsList(client, companyId),
        getShippingTermsList(client, companyId),
        getAccountsReceivableBillingAddress(client, companyId)
      ]);
      if (!invoice.data) return null;
      const tax = await loadTaxSummary({
        // The caller checked `update: settings`; the tax tables need
        // accounting, sales or purchasing view.
        taxClient: getCarbonServiceRole(),
        companyId,
        invoiceId: id,
        company: company.data,
        salesInvoice: invoice.data,
        lines: lines.data ?? [],
        headerShipping:
          (shipment.data?.shippingCost ?? 0) * (invoice.data.exchangeRate ?? 1),
        currencyDecimals: null
      });
      return {
        ...base,
        ...tax,
        salesInvoice: invoice.data,
        salesInvoiceLines: lines.data ?? [],
        salesInvoiceLocations: locations.data,
        salesInvoiceShipment: shipment.data,
        accountsReceivableBillingAddress: companySettings.data
          ?.accountsReceivableAddress
          ? ar.data
          : null,
        terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
        paymentTerms: payment.data ?? [],
        shippingMethods: shipping.data ?? [],
        shippingTerms: shippingTerms.data ?? []
      };
    }
    case "salesOrder": {
      const [order, lines, locations, terms, payment, shipping, ar] =
        await Promise.all([
          getSalesOrder(client, id),
          getSalesOrderLines(client, id),
          getSalesOrderCustomerDetails(client, id),
          getSalesTerms(client, companyId),
          getPaymentTermsList(client, companyId),
          getShippingMethodsList(client, companyId),
          getAccountsReceivableBillingAddress(client, companyId)
        ]);
      if (!order.data) return null;
      return {
        ...base,
        taxCodes: await previewTaxCodes(companyId, lines.data),
        taxDate:
          order.data.orderDate ??
          datetime.today(company.data.timezone ?? "UTC").toString(),
        salesOrder: order.data,
        salesOrderLines: lines.data ?? [],
        salesOrderLocations: locations.data,
        accountsReceivableBillingAddress: companySettings.data
          ?.accountsReceivableAddress
          ? ar.data
          : null,
        terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
        paymentTerms: payment.data ?? [],
        shippingMethods: shipping.data ?? []
      };
    }
    case "purchaseOrder": {
      const [order, lines, locations, terms, payment, ap, approval] =
        await Promise.all([
          getPurchaseOrder(client, id),
          getPurchaseOrderLines(client, id),
          getPurchaseOrderLocations(client, id),
          getPurchasingTerms(client, companyId),
          getPaymentTermsList(client, companyId),
          getAccountsPayableBillingAddress(client, companyId),
          getPurchaseOrderApproval(getCarbonServiceRole(), {
            companyId,
            purchaseOrderId: id,
            timezone: company.data.timezone,
            withSignature: true
          })
        ]);
      if (!order.data) return null;
      return {
        ...base,
        approval,
        purchaseOrder: order.data,
        purchaseOrderLines: lines.data ?? [],
        purchaseOrderLocations: locations.data,
        accountsPayableBillingAddress: companySettings.data
          ?.accountsPayableAddress
          ? ap.data
          : null,
        terms: (terms?.data?.purchasingTerms ?? {}) as JSONContent,
        paymentTerms: payment.data ?? []
      };
    }
    case "quote": {
      const [
        quote,
        lines,
        prices,
        locations,
        payment,
        shipment,
        terms,
        paymentTerms,
        shipping,
        timeZone
      ] = await Promise.all([
        getQuote(client, id),
        getQuoteLines(client, id),
        getQuoteLinePricesByQuoteId(client, id),
        getQuoteCustomerDetails(client, id),
        getQuotePayment(client, id),
        getQuoteShipment(client, id),
        getSalesTerms(client, companyId),
        getPaymentTermsList(client, companyId),
        getShippingMethodsList(client, companyId),
        getCompanyTimeZone(client, companyId)
      ]);
      if (!quote.data) return null;
      // The document's own stamped rate — never a live lookup, so a reprint
      // can't silently change. Legacy pre-stamping quotes (null) render at 1,
      // consistent with their line snapshots' default.
      const exchangeRate = quote.data.exchangeRate ?? 1;
      return {
        ...base,
        exchangeRate,
        printDate: datetime.today(timeZone).toString(),
        // A quote has no document date; its codes are read on today.
        taxCodes: await previewTaxCodes(companyId, lines.data),
        taxDate: datetime.today(timeZone).toString(),
        quote: quote.data,
        quoteLines: lines.data ?? [],
        quoteLinePrices: prices.data ?? [],
        quoteCustomerDetails: locations.data,
        payment: payment?.data,
        shipment: shipment?.data,
        terms: (terms?.data?.salesTerms ?? {}) as JSONContent,
        paymentTerms: paymentTerms.data ?? [],
        shippingMethods: shipping.data ?? []
      };
    }
    case "stockTransfer": {
      const [transfer, lines] = await Promise.all([
        getStockTransfer(client, id),
        getStockTransferLines(client, id)
      ]);
      if (!transfer.data) return null;
      const location = await client
        .from("location")
        .select("*")
        .eq("id", transfer.data.locationId)
        .single();
      return {
        ...base,
        stockTransfer: transfer.data,
        stockTransferLines: lines.data ?? [],
        location: location.data
      };
    }
    default:
      return null;
  }
}
export {
  type ResolvedLabelLogo,
  resolveLabelLogo
} from "@carbon/documents/labels";

type CompanyLogoPaths = {
  logoLight: string | null;
  logoLightIcon: string | null;
  /** The label's `company.*` variables, read in the same query. */
  name: string;
  city: string | null;
  countryCode: string | null;
};

/**
 * Reads the company's logo storage paths fresh (not `getCompany`'s
 * already-public-URL result — that one is shared with browser-facing callers
 * like the company picker and settings page, and cannot be pointed at the
 * internal URL without breaking those) and expands them against the internal
 * URL. Label routes feed this into `resolveLabelLogo` instead of `getCompany`'s
 * `logoLight`/`logoLightIcon`; `getCompany`'s own result stays public and is
 * still safe to use for everything else a label route needs (name, text vars).
 */
export async function getCompanyLogoForLabel(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<CompanyLogoPaths | null> {
  const { data } = await client
    .from("company")
    .select("logoLight, logoLightIcon, name, city, countryCode")
    .eq("id", companyId)
    .maybeSingle();

  if (!data) return null;

  const expand = (path: string | null) =>
    path
      ? `${SUPABASE_INTERNAL_URL}/storage/v1/object/public/public/${path}`
      : null;

  return {
    logoLight: expand(data.logoLight),
    logoLightIcon: expand(data.logoLightIcon),
    name: data.name,
    city: data.city,
    countryCode: data.countryCode
  };
}
const logger = getLogger("erp", "settings", "oee-devices");

// Picking a work center revalidates the tab, and a mapping change does not
// change the provider's device list. A short TTL keeps those revalidations off
// the provider. A change to the integration's connection (its API key or
// environment) clears it: `clearCompanyIntegrationCache` deletes these keys.
// The @carbon/kv wrapper fails soft: a Redis miss or outage just calls the
// provider.
const DEVICES_TTL_SECONDS = 60;

async function getCachedDevices(
  companyId: string,
  integrationId: string
): Promise<OeeDevice[] | null> {
  const key = oeeDevicesCacheKey(companyId, integrationId);
  const cached = await redis.get(key);
  if (!cached) return null;
  try {
    return JSON.parse(cached) as OeeDevice[];
  } catch (err) {
    logger.error("Failed to parse cached OEE devices", {
      companyId,
      integrationId,
      error: err
    });
    await redis.del(key);
    return null;
  }
}

/**
 * The provider's devices for an OEE integration, cached for 60 seconds. A
 * provider error is never cached.
 */
export async function listOeeDevices(
  companyId: string,
  integrationId: string
): Promise<{ devices: OeeDevice[]; error: string | null }> {
  const cached = await getCachedDevices(companyId, integrationId);
  if (cached) return { devices: cached, error: null };

  let error: string | null = null;
  try {
    const oee = await getOeeProvider(
      getCarbonServiceRole(),
      companyId,
      integrationId
    );
    if (oee.error || !oee.data) {
      error = oee.error ?? "Could not connect to the provider";
    } else {
      const devices = await oee.data.provider.listDevices();
      await redis.set(
        oeeDevicesCacheKey(companyId, integrationId),
        JSON.stringify(devices),
        "EX",
        DEVICES_TTL_SECONDS
      );
      return { devices, error: null };
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  logger.error("Failed to list OEE devices", {
    companyId,
    integrationId,
    error
  });
  return { devices: [], error };
}

/**
 * Device-mapping data for an OEE integration's Devices tab: the provider's
 * devices, this integration's saved mappings, the work centers another OEE
 * integration already holds, and the active work centers (plus any inactive
 * one a device of this integration is still mapped to) with their location
 * timezone. A provider failure renders the mappings with no devices and the
 * error above the list rather than failing the drawer. The device list is
 * cached for 60 seconds; a provider error is never cached.
 */
export async function getOeeDevicesTabData(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
) {
  // The provider read runs alongside the mappings. Mappings come before the
  // work centers: the work center list must include an inactive work center a
  // device is still mapped to, or its row shows no work center.
  const [{ devices, error: providerError }, mappings] = await Promise.all([
    listOeeDevices(companyId, integrationId),
    client
      .from("workCenterDevice")
      .select(
        "externalDeviceId, deviceName, externalSiteId, siteTimezone, workCenterId, currentState, lastSyncedAt, lastSyncError"
      )
      .eq("companyId", companyId)
      .eq("integration", integrationId)
  ]);

  const mappedIds = (mappings.data ?? []).map((m) => m.workCenterId);
  const workCentersQuery = client
    .from("workCenter")
    .select("id, name, location(timezone)")
    .eq("companyId", companyId);

  const [takenWorkCenters, workCenters] = await Promise.all([
    client
      .from("workCenterDevice")
      .select("workCenterId, deviceName, integration")
      .eq("companyId", companyId)
      .neq("integration", integrationId),
    (mappedIds.length > 0
      ? workCentersQuery.or(`active.eq.true,id.in.(${mappedIds.join(",")})`)
      : workCentersQuery.eq("active", true)
    ).order("name")
  ]);

  for (const result of [mappings, takenWorkCenters, workCenters]) {
    if (result.error) {
      logger.error("Failed to load OEE device mapping data", {
        companyId,
        integrationId,
        error: result.error
      });
    }
  }

  return {
    devices,
    mappings: mappings.data ?? [],
    takenWorkCenters: takenWorkCenters.data ?? [],
    workCenters: (workCenters.data ?? []).map((workCenter) => ({
      id: workCenter.id,
      name: workCenter.name,
      // Null when the location inherits the company's timezone ('' or null):
      // the tab falls back to the company's.
      locationTimezone: workCenter.location?.timezone || null
    })),
    error: providerError
  };
}

const INTEGRATION_CACHE_TTL = 3600;
const PIECE_HEALTHY_CACHE_TTL = 300;

export async function clearCustomFieldsCache(companyId?: string) {
  const keys = companyId ? `customFields:${companyId}:*` : "customFields:*";
  redis.keys(keys).then(function (keys) {
    const pipeline = redis.pipeline();
    keys.forEach(function (key) {
      pipeline.del(key);
    });
    return pipeline.exec();
  });
}

export async function clearCompanyIntegrationCache(
  companyId: string
): Promise<void> {
  const cacheKey = `integrations:${companyId}`;

  try {
    // Clear both old and new key formats, and the OEE device lists: a new API
    // key or environment can name different stations.
    await redis.del(
      cacheKey,
      `json:${cacheKey}`,
      ...getIntegrationIdsByRole("oee").map((integrationId) =>
        oeeDevicesCacheKey(companyId, integrationId)
      )
    );
  } catch (error) {
    logger.error("Redis cache invalidation error", { error });
  }
}

export async function clearAllIntegrationCaches(): Promise<void> {
  try {
    // Clear both old and new key patterns
    const oldPattern = "integrations:*";
    const newPattern = "json:integrations:*";

    const [oldKeys, newKeys] = await Promise.all([
      redis.keys(oldPattern),
      redis.keys(newPattern)
    ]);

    const allKeys = [...oldKeys, ...newKeys];
    if (allKeys.length > 0) {
      logger.info("Clearing integration cache entries", {
        count: allKeys.length
      });
      await redis.del(...allKeys);
    }
  } catch (error) {
    logger.error("Error clearing all integration caches", { error });
  }
}

/**
 * Move accounting sync operations to `to` in one UPDATE. The statement itself
 * holds the transition rule: it matches only operations whose CURRENT status
 * may move to `to`, so one changed since it was read is left alone. Each
 * operation it did not move is reported with its reason.
 */
export async function transitionSyncOperations(
  client: SupabaseClient<Database>,
  args: {
    ids: string[];
    companyId: string;
    to: "Pending" | "Skipped";
    userId: string;
  }
): Promise<
  | {
      moved: number;
      /** The integrations of the operations moved. */
      integrations: string[];
      failures: { id: string; reason: string }[];
      error: null;
    }
  | { moved: 0; integrations: []; failures: []; error: PostgrestError }
> {
  const { ids, companyId, to, userId } = args;
  // Back to Pending only for a record not already queued: the update would
  // otherwise break the one-live-row index and move nothing at all.
  const queued =
    to === "Pending"
      ? await alreadyQueuedSyncOperations(client, { ids, companyId })
      : { data: new Set<string>(), error: null };
  if (queued.error)
    return { moved: 0, integrations: [], failures: [], error: queued.error };
  const toMove = ids.filter((id) => !queued.data.has(id));

  // A person moves only what the UI allows; the drain's own moves (In Flight
  // → Pending among them) stay the drain's.
  const movable = (
    Object.keys(SYNC_OPERATION_ALLOWED_TRANSITIONS) as Array<
      keyof typeof SYNC_OPERATION_ALLOWED_TRANSITIONS
    >
  ).filter((from) => SYNC_OPERATION_ALLOWED_TRANSITIONS[from].includes(to));
  const updated = await client
    .from("accountingSyncOperation")
    .update({ status: to, updatedBy: userId, updatedAt: datetime.timestamp() })
    .eq("companyId", companyId)
    .in("id", toMove)
    .in("status", accountingSyncOperationStatus.from(to, movable))
    .select("id, integration");
  if (updated.error)
    return { moved: 0, integrations: [], failures: [], error: updated.error };

  const moved = new Set(updated.data.map((row) => row.id));
  const integrations = [...new Set(updated.data.map((row) => row.integration))];
  const missed = [...new Set(toMove)].filter((id) => !moved.has(id));
  const queuedFailures = [...queued.data].map((id) => ({
    id,
    reason: `Sync operation ${id} is already queued: a newer sync of its record is pending`
  }));
  if (missed.length === 0) {
    return {
      moved: moved.size,
      integrations,
      failures: queuedFailures,
      error: null
    };
  }

  const current = await client
    .from("accountingSyncOperation")
    .select("id, status")
    .eq("companyId", companyId)
    .in("id", missed);
  const statusById = new Map(
    (current.data ?? []).map((row) => [row.id, row.status])
  );
  const movableSet = new Set<string>(movable);
  const failures = missed.map((id) => {
    const status = statusById.get(id);
    return {
      id,
      reason: current.error
        ? current.error.message
        : !status
          ? `Sync operation ${id} not found`
          : movableSet.has(status)
            ? `Sync operation ${id} changed while it was being updated`
            : status === "In Flight"
              ? `Sync operation ${id} is being synced now. Wait for it to finish, then try again.`
              : accountingSyncOperationStatus.refusal(status, to)
    };
  });
  return {
    moved: moved.size,
    integrations,
    failures: [...queuedFailures, ...failures],
    error: null
  };
}

/**
 * Push what a person just queued now, not at the next sweep. A failed start
 * is logged and leaves the operations Pending for the sweep. The drain job
 * takes an accounting provider; another integration's operations wait for its
 * own sweep.
 */
export async function startSyncDrain(
  companyId: string,
  integrations: readonly string[]
): Promise<void> {
  const providers = Object.values(ProviderID).filter((provider) =>
    integrations.includes(provider)
  );
  const started = await Promise.allSettled(
    providers.map((provider) =>
      trigger("sync-external-accounting", {
        companyId,
        provider,
        syncType: "trigger",
        syncDirection: "push-to-accounting",
        entities: []
      })
    )
  );
  started.forEach((outcome, index) => {
    if (outcome.status === "rejected") {
      integrationInstallLogger.error("Failed to start the sync drain", {
        companyId,
        provider: providers[index],
        error: outcome.reason
      });
    }
  });
}

/**
 * The selected operations whose record a retry must not queue again: one
 * already live, or an older row of a record selected twice.
 */
async function alreadyQueuedSyncOperations(
  client: SupabaseClient<Database>,
  args: { ids: string[]; companyId: string }
): Promise<{ data: Set<string>; error: PostgrestError | null }> {
  const columns = "id, createdAt, integration, entityType, entityId, direction";
  const selected = await client
    .from("accountingSyncOperation")
    .select(columns)
    .eq("companyId", args.companyId)
    .in("id", args.ids);
  if (selected.error) return { data: new Set(), error: selected.error };
  if (selected.data.length === 0) return { data: new Set(), error: null };

  const live = await client
    .from("accountingSyncOperation")
    .select(columns)
    .eq("companyId", args.companyId)
    .in("entityId", [...new Set(selected.data.map((row) => row.entityId))])
    .in("status", ["Pending", "In Flight"]);
  if (live.error) return { data: new Set(), error: live.error };

  const { alreadyQueued } = planSyncOperationRetry({
    selected: selected.data,
    live: live.data
  });
  return { data: new Set(alreadyQueued), error: null };
}

export async function deactivateIntegration(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    companyId: string;
    updatedBy: string;
  }
) {
  const { id, companyId, updatedBy } = args;

  const result = await requireAffected(
    client
      .from("companyIntegration")
      .update({
        active: false,
        updatedBy,
        updatedAt: new Date().toISOString()
      })
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );

  if (result.error) {
    return result;
  }

  await clearCompanyIntegrationCache(companyId);

  return result;
}

export async function deleteCustomField(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  try {
    clearCustomFieldsCache(companyId);
  } finally {
    return requireAffected(
      client
        .from("customField")
        .delete()
        .eq("id", id)
        .eq("companyId", companyId)
        .select("id")
    );
  }
}

interface CompanyIntegration {
  id: string;
  companyId: string;
  metadata: Record<string, any>;
  active: boolean;
}

export async function getCachedCompanyIntegrations(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<CompanyIntegration[]> {
  const cacheKey = `integrations:${companyId}`;

  try {
    // Try the new prefixed key first
    let cached = await redis.get(`json:${cacheKey}`);
    if (cached && typeof cached === "string") {
      try {
        return JSON.parse(cached);
      } catch (parseError) {
        logger.error("JSON parse error for prefixed cache key", {
          cacheKey: `json:${cacheKey}`,
          error: parseError
        });
        await redis.del(`json:${cacheKey}`);
      }
    }

    // Fallback to old key format for backwards compatibility
    cached = await redis.get(cacheKey);
    if (cached !== null && cached !== undefined) {
      logger.info("Cache hit", {
        cacheKey,
        type: typeof cached,
        isArray: Array.isArray(cached),
        value: cached,
        constructor: cached?.constructor?.name
      });

      // Handle different response types from Upstash
      if (Array.isArray(cached)) {
        // Direct array return from Upstash
        return cached as CompanyIntegration[];
      } else if (typeof cached === "object" && cached !== null) {
        // Object return from Upstash - could be a parsed JSON already
        return cached as CompanyIntegration[];
      } else if (typeof cached === "string") {
        // String return - needs JSON parsing
        try {
          return JSON.parse(cached);
        } catch (parseError) {
          logger.error("JSON parse error for cache key", {
            cacheKey,
            error: parseError,
            cached
          });
          await redis.del(cacheKey);
        }
      } else {
        logger.warning("Unexpected cache format for key", {
          cacheKey,
          type: typeof cached,
          cached
        });
        await redis.del(cacheKey);
      }
    }
  } catch (error) {
    logger.error("Redis cache read error", { error });
    // Clear the corrupted cache entry
    try {
      await redis.del(cacheKey);
    } catch (deleteError) {
      logger.error("Failed to delete corrupted cache entry", {
        error: deleteError
      });
    }
  }

  const { data, error } = await client
    .from("companyIntegration")
    .select("*")
    .eq("companyId", companyId);

  if (error) {
    throw error;
  }

  // Secret material must never reach Redis. Strip each integration's secret keys
  // into the vault-backed shape (config only) before caching AND returning, so no
  // consumer of this function depends on a plaintext secret in `metadata` (secret
  // reads go through resolveIntegrationSecrets against the row, not this cache).
  const integrations = (data || []).map((integration) => ({
    ...integration,
    metadata: splitSecrets(integration.id, integration.metadata).config
  }));

  try {
    // Force string storage to avoid Upstash automatic deserialization issues
    const serializedData = JSON.stringify(integrations);
    if (typeof serializedData === "string" && serializedData.length > 0) {
      // Use a prefixed key to ensure we know this is a JSON string
      await redis.setex(
        `json:${cacheKey}`,
        INTEGRATION_CACHE_TTL,
        serializedData
      );
    } else {
      logger.error("Failed to serialize integrations data for cache");
    }
  } catch (error) {
    logger.error("Redis cache write error", { error });
  }

  return integrations as CompanyIntegration[];
}

export async function hasIntegration(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<boolean> {
  const integrations = await getCachedCompanyIntegrations(client, companyId);
  return integrations.some((i) => i.id === integrationId && i.active === true);
}

export async function getCompanyIntegration(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<CompanyIntegration | null> {
  const integrations = await getCachedCompanyIntegrations(client, companyId);
  return (
    integrations.find((i) => i.id === integrationId && i.active === true) ||
    null
  );
}

export async function upsertCompanyIntegration(
  client: SupabaseClient<Database>,
  update: {
    id: string;
    active: boolean;
    metadata: Json;
    companyId: string;
    updatedBy: string;
  }
) {
  if (update.id === "ramp") {
    try {
      const data = await patchRampSettings(
        getCarbonServiceRole(),
        update.companyId,
        {
          metadata: update.metadata as Record<string, unknown>,
          active: update.active,
          updatedBy: update.updatedBy
        }
      );
      await clearCompanyIntegrationCache(update.companyId);
      return { data, error: null };
    } catch (error) {
      logger.error("Failed to atomically patch Ramp settings", {
        error,
        companyId: update.companyId
      });
      return { data: null, error };
    }
  }

  // The Onshape rows are shared with the token refresh, the OAuth callback and
  // the panel's property map, so a settings save patches only its own keys.
  if (isOnshapeOAuthIntegrationId(update.id)) {
    try {
      const data = await patchOnshapeSettings(
        getCarbonServiceRole(),
        update.companyId,
        update.id,
        {
          metadata: update.metadata as Record<string, unknown>,
          active: update.active,
          updatedBy: update.updatedBy
        }
      );
      await clearCompanyIntegrationCache(update.companyId);
      return { data, error: null };
    } catch (error) {
      logger.error("Failed to patch Onshape settings", {
        error,
        companyId: update.companyId,
        integrationId: update.id
      });
      return { data: null, error };
    }
  }

  // Split secret material out of the metadata: only the non-secret config is
  // written to the column; the secrets go to Supabase Vault. The row is upserted
  // FIRST (so it exists), then the vault RPC stamps `secretRef` onto it.
  // `secrets` is a PARTIAL bag — splitSecrets omits untouched masked fields — so
  // `upsert_integration_secret` MERGES it into the stored bag (an omitted secret
  // keeps its value). A full replace here silently wiped a multi-secret
  // integration's other credential on a partial save.
  const { config, secrets } = splitSecrets(update.id, update.metadata);

  const result = await client
    .from("companyIntegration")
    .upsert([{ ...update, metadata: config as NonNullable<Json> }], {
      onConflict: "id,companyId"
    })
    .select()
    .single();

  if (result.error) {
    return result;
  }

  if (Object.keys(secrets).length > 0) {
    const serviceRole = getCarbonServiceRole();
    const { error: vaultError } = await serviceRole.rpc(
      "upsert_integration_secret",
      {
        p_company_id: update.companyId,
        p_integration_id: update.id,
        p_secret: secrets
      }
    );
    if (vaultError) {
      logger.error("Failed to persist integration secret to vault", {
        error: vaultError,
        id: update.id
      });
      return { ...result, data: null, error: vaultError };
    }
  }

  await clearCompanyIntegrationCache(update.companyId);

  return result;
}

/**
 * Flip an integration to installed without touching anything else on the row. The
 * piece callback marks its card installed after a connection is saved; an upsert
 * that UPDATES on conflict would write empty metadata over whatever settings the
 * row already holds.
 */
export async function markIntegrationInstalled(
  client: SupabaseClient<Database>,
  args: { id: string; companyId: string; updatedBy: string }
): Promise<{ error: PostgrestError | null }> {
  // Two statements that are each safe against a concurrent callback, instead of
  // read-then-insert (two callbacks both read "absent" and the second insert
  // failed on the primary key): insert only when absent, then activate only
  // when inactive. Neither touches `metadata`.
  const inserted = await client.from("companyIntegration").upsert(
    {
      id: args.id,
      companyId: args.companyId,
      active: true,
      metadata: {},
      updatedBy: args.updatedBy
    },
    { onConflict: "id,companyId", ignoreDuplicates: true }
  );
  let error: PostgrestError | null = inserted.error;
  if (error === null) {
    ({ error } = await client
      .from("companyIntegration")
      .update({ active: true, updatedBy: args.updatedBy })
      .eq("id", args.id)
      .eq("companyId", args.companyId)
      .eq("active", false));
  }
  if (error === null) await clearCompanyIntegrationCache(args.companyId);
  return { error };
}

export async function upsertCustomField(
  client: SupabaseClient<Database>,
  customField:
    | (Omit<z.infer<typeof customFieldValidator>, "id"> & {
        companyId: string;
        createdBy: string;
      })
    // An update writes only the fields it is given: its table and data type
    // never change.
    | (Partial<
        Pick<
          z.infer<typeof customFieldValidator>,
          "name" | "listOptions" | "tags" | "required"
        >
      > & {
        id: string;
        companyId: string;
        updatedBy: string;
      })
) {
  try {
    clearCustomFieldsCache();
  } finally {
    if ("createdBy" in customField) {
      const sortOrders = await client
        .from("customField")
        .select("sortOrder")
        .eq("table", customField.table)
        .eq("companyId", customField.companyId);

      if (sortOrders.error) return sortOrders;
      const maxSortOrder = sortOrders.data.reduce((max, item) => {
        return Math.max(max, item.sortOrder);
      }, 0);

      return client
        .from("customField")
        .insert([{ ...customField, sortOrder: maxSortOrder + 1 }])
        .select("id")
        .single();
    }
    const { id, companyId, ...changes } = customField;
    return requireAffected(
      client
        .from("customField")
        // Not sanitized: a key left undefined is left out of the JSON, so a
        // field the update was not given is not written.
        .update(changes)
        .eq("id", id)
        .eq("companyId", companyId)
        .select("id")
    );
  }
}

export async function updateCustomFieldsSortOrder(
  client: SupabaseClient<Database>,
  updates: {
    id: string;
    sortOrder: number;
    updatedBy: string;
  }[]
) {
  try {
    clearCustomFieldsCache();
  } finally {
    const updatePromises = updates.map(({ id, sortOrder, updatedBy }) =>
      client.from("customField").update({ sortOrder, updatedBy }).eq("id", id)
    );
    return Promise.all(updatePromises);
  }
}

export type IntegrationHealthStatus =
  | "healthy"
  | "unhealthy"
  | "inactive"
  | "sync-off";

type IntegrationHealthFields = {
  health: IntegrationHealthStatus;
  /** Why an unhealthy check failed, when the integration says. */
  healthReason: string | null;
};

/**
 * Connection health, plus `sync-off` for an accounting integration whose
 * connection works but whose sync switch is off (a new connection still being
 * set up, or one switched off since). A broken connection still reads
 * `unhealthy` — that is the more urgent thing to show.
 */
export async function getIntegrationHealth(
  companyId: string,
  integration: Integration
): Promise<Integration & IntegrationHealthFields> {
  const result = await getConnectionHealth(companyId, integration);
  if (
    result.health === "healthy" &&
    (getIntegrationIdsByRole("accounting") as string[]).includes(
      integration.id ?? ""
    ) &&
    !isAccountingSyncEnabled(integration.metadata)
  ) {
    return { ...result, health: "sync-off" };
  }
  return result;
}

async function getConnectionHealth(
  companyId: string,
  integration: Integration
): Promise<
  Integration &
    IntegrationHealthFields & { health: "healthy" | "unhealthy" | "inactive" }
> {
  if (!integration.active) {
    return {
      ...integration,
      health: "inactive",
      healthReason: null
    };
  }

  const key = `integrations:${companyId}:${integration.id}:health`;

  // A workflow-piece card's health is its accounts: none revoked/expired, and none
  // predating a scope the piece now needs (its steps would fail with
  // `missing_scope`). One read serves both questions. Decided here rather than in
  // an ee hook because only this side can see the allowlist's required list, and
  // an ee hook would read the same rows a second time.
  if (allowlistEntry(integration.id!) !== undefined) {
    const cached = await redis.get(key);
    if (cached === "1")
      return { ...integration, health: "healthy", healthReason: null };
    if (cached === "0")
      return { ...integration, health: "unhealthy", healthReason: null };

    // A failed read is one unhealthy card, never a crashed Settings page —
    // `getIntegrationsWithHealth` runs these in a Promise.all with no catch. It
    // is not cached: the next load should re-ask rather than pin a transient
    // failure for the TTL.
    let healthy: boolean;
    try {
      const [rows, required] = await Promise.all([
        readConnections(getCarbonServiceRole(), companyId, integration.id!),
        requiredScopesFor(integration.id!)
      ]);
      healthy =
        connectionsHealthy(rows) &&
        !rows.some((row) => needsReconnect(row, required));
    } catch {
      return { ...integration, health: "unhealthy", healthReason: null };
    }
    // The callback, disconnect and uninstall invalidate this key. A refresh the
    // vendor rejects does not: ee's `markExpired` sets the connection Expired and
    // cannot reach this key. So a healthy answer is kept for five minutes, not
    // hours, and an unhealthy one for a minute.
    await redis.set(
      key,
      healthy ? "1" : "0",
      "EX",
      healthy ? PIECE_HEALTHY_CACHE_TTL : 60
    );
    return {
      ...integration,
      health: healthy ? "healthy" : "unhealthy",
      healthReason: null
    };
  }

  const serverHooks = getIntegrationServerHooks(integration.id!);
  const config = getIntegrationConfigById(integration.id as IntegrationID);
  const healthcheck = serverHooks?.onHealthcheck ?? config?.onHealthcheck;

  if (!healthcheck) {
    return {
      ...integration,
      health: "healthy",
      healthReason: null
    };
  }

  const cached = await redis.get(key);

  // Only cache healthy status
  if (cached === "1") {
    return {
      ...integration,
      health: "healthy",
      healthReason: null
    };
  }

  // Resolve vaulted secrets back into the metadata before the healthcheck
  // builds its provider/client. Since the secret-vault refactor, credentials no
  // longer live in the plaintext `metadata` column, so an unresolved metadata
  // authenticates with nothing and every secret-bearing healthcheck (Rillet,
  // Xero, Email) would read "unhealthy". `resolveIntegrationSecrets` looks up
  // the row's `secretRef` itself (the `integrations` view doesn't expose it) and
  // throws when the secret can't be read — treat that as unhealthy rather than
  // crashing the whole settings page.
  const metadata = (integration.metadata as Record<string, any>) ?? {};
  let resolvedMetadata: Record<string, any>;
  try {
    // Email's server mail and Gmail store no secret for the vault to return.
    resolvedMetadata = picksCredentialFreeEmail(integration.id!, metadata)
      ? metadata
      : ((await resolveIntegrationSecrets(
          getCarbonServiceRole(),
          companyId,
          integration.id!,
          metadata
        )) as Record<string, any>);
  } catch {
    return {
      ...integration,
      health: "unhealthy",
      healthReason: null
    };
  }

  const result = await (
    healthcheck as (
      companyId: string,
      metadata: Record<string, any>
    ) => Promise<boolean | IntegrationHealthcheckResult>
  )(companyId, resolvedMetadata);
  const healthy = typeof result === "boolean" ? result : result.healthy;
  const reason = typeof result === "boolean" ? null : (result.reason ?? null);

  await redis.set(key, healthy ? "1" : "0", "EX", INTEGRATION_CACHE_TTL * 5); // Cache for 5 hours

  return {
    ...integration,
    health: healthy ? "healthy" : "unhealthy",
    healthReason: healthy ? null : reason
  };
}

export async function getIntegrationsWithHealth(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const results = await client
    .from("integrations")
    .select("*")
    .eq("companyId", companyId);

  if (results.error) return results;

  const integrations = results.data;

  const withHealth = await Promise.all(
    integrations.map((i) => getIntegrationHealth(companyId, i))
  );

  return {
    data: withHealth,
    error: null
  };
}

export async function invalidateIntegrationHealthCache(
  integrationId: string,
  companyId: string
) {
  const key = `integrations:${companyId}:${integrationId}:health`;

  return await redis.del(key);
}

/** Needs the service-role client for the Vault RPC. */
export async function updateIntegrationMetadata(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string,
  metadata: any,
  updatedBy?: string
) {
  if (integrationId === "ramp") {
    try {
      const data = await patchRampSettings(getCarbonServiceRole(), companyId, {
        metadata: metadata as Record<string, unknown>,
        updatedBy
      });
      await clearCompanyIntegrationCache(companyId);
      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  }

  if (isOnshapeOAuthIntegrationId(integrationId)) {
    try {
      const data = await patchOnshapeSettings(
        getCarbonServiceRole(),
        companyId,
        integrationId,
        { metadata: metadata as Record<string, unknown>, updatedBy }
      );
      await clearCompanyIntegrationCache(companyId);
      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  }

  // Split secret material out to Supabase Vault; only the non-secret config is
  // written to the column. The row already exists (this is an update), so vault
  // FIRST (fail-closed: if the vault write fails, the plaintext is left intact
  // rather than stripped-and-lost), then write the stripped config.
  const { config, secrets } = splitSecrets(integrationId, metadata);

  if (Object.keys(secrets).length > 0) {
    const serviceRole = getCarbonServiceRole();
    const { error } = await serviceRole.rpc("upsert_integration_secret", {
      p_company_id: companyId,
      p_integration_id: integrationId,
      p_secret: secrets
    });
    if (error) {
      return { data: null, error };
    }
  }

  return requireAffected(
    client
      .from("companyIntegration")
      .update(
        sanitize({
          metadata: config as NonNullable<Json>,
          updatedAt: new Date().toISOString(),
          updatedBy
        })
      )
      .eq("companyId", companyId)
      .eq("id", integrationId)
      .select("id")
  );
}

/**
 * Where a sync operation's `entityId` resolves to a human-readable document
 * number, per `entityType` (the keys of the accounting sync engine's
 * `ENTITY_DEFINITIONS`). `employee` and `inventoryAdjustment` are absent on
 * purpose: the first is a `user` id with no readable column of its own, the
 * second an `itemLedger` row with no document number at all.
 */
const SYNC_ENTITY_READABLE_ID_SOURCES: Record<
  string,
  { table: string; column: string }
> = {
  customer: { table: "customer", column: "name" },
  vendor: { table: "supplier", column: "name" },
  item: { table: "item", column: "readableId" },
  purchaseOrder: { table: "purchaseOrder", column: "purchaseOrderId" },
  bill: { table: "purchaseInvoice", column: "invoiceId" },
  salesOrder: { table: "salesOrder", column: "salesOrderId" },
  invoice: { table: "salesInvoice", column: "invoiceId" },
  payment: { table: "payment", column: "paymentId" },
  charge: { table: "charge", column: "chargeId" },
  reimbursement: { table: "reimbursement", column: "reimbursementId" },
  attachment: { table: "document", column: "name" },
  journalEntry: { table: "journal", column: "journalEntryId" },
  // One table, two entity types — the sweep splits `memo` by party.
  creditMemo: { table: "memo", column: "memoId" },
  supplierCredit: { table: "memo", column: "memoId" }
};

const JOURNAL_REVERSAL_SUFFIX = ":reversal";

const DAILY_CONSOLIDATION_PREFIX = "daily:";

/** The fields of a sync operation this resolver reads. */
type SyncOperationReference = {
  integration: string;
  entityType: string;
  entityId: string;
  direction: string;
};

/**
 * The lookup key, built identically here and in `SyncActivity`'s
 * `getEntityReference`.
 */
function syncOperationReadableIdKey(operation: {
  entityType: string;
  entityId: string;
}) {
  return `${operation.entityType}:${operation.entityId}`;
}

/**
 * A pulled operation is keyed by the PROVIDER's remote id, so it only
 * reaches a Carbon row through `externalIntegrationMapping`. One query for
 * the whole page, keyed back by `entityType:externalId`.
 */
async function getPulledEntityIds(
  client: SupabaseClient<Database>,
  companyId: string,
  operations: SyncOperationReference[]
): Promise<Map<string, string>> {
  const pulled = operations.filter(
    (operation) =>
      operation.direction === "pull-from-accounting" &&
      operation.entityType in SYNC_ENTITY_READABLE_ID_SOURCES
  );
  if (pulled.length === 0) return new Map();

  const { data, error } = await client
    .from("externalIntegrationMapping")
    .select("entityType, entityId, externalId")
    .eq("companyId", companyId)
    .in("integration", [
      ...new Set(pulled.map((operation) => operation.integration))
    ])
    .in("entityType", [
      ...new Set(pulled.map((operation) => operation.entityType))
    ])
    .in("externalId", [
      ...new Set(pulled.map((operation) => operation.entityId))
    ]);

  if (error || !data) return new Map();

  return new Map(
    data.map((row) => [`${row.entityType}:${row.externalId}`, row.entityId])
  );
}

/**
 * Resolve one page of sync operations to the document numbers a human reads
 * — `PO000001` rather than `po_6UyRfXggN6YrmCSauBaVf1`. One query per entity
 * type on the page (plus one for pulled records' mappings), never one per
 * row.
 *
 * Silently incomplete by design, and the caller falls back to the raw id: a
 * pulled record that never landed a Carbon row has only the provider's
 * remote id, a pulled payment's id is a composite of two remote ids, and a
 * daily-consolidation journal marker backs no row at all.
 *
 * `recordId` is the CARBON row id — the same as `entityId` for a push, the
 * mapped id for a pull — so the table's link goes somewhere real instead of
 * to the provider's remote id.
 */
export async function getSyncOperationReadableIds(
  client: SupabaseClient<Database>,
  companyId: string,
  operations: SyncOperationReference[]
): Promise<Record<string, { label: string; recordId: string }>> {
  const pulledEntityIds = await getPulledEntityIds(
    client,
    companyId,
    operations
  );

  // entityType -> the ids to look up, mapped back to the operation keys they
  // came from (a journal reversal's id is the journal's id plus a suffix, so
  // one row can answer two keys).
  const byEntityType = new Map<string, Map<string, string[]>>();

  for (const operation of operations) {
    if (!(operation.entityType in SYNC_ENTITY_READABLE_ID_SOURCES)) continue;

    let lookupId =
      pulledEntityIds.get(syncOperationReadableIdKey(operation)) ??
      operation.entityId;

    if (operation.entityType === "journalEntry") {
      if (lookupId.startsWith(DAILY_CONSOLIDATION_PREFIX)) continue;
      if (lookupId.endsWith(JOURNAL_REVERSAL_SUFFIX)) {
        lookupId = lookupId.slice(0, -JOURNAL_REVERSAL_SUFFIX.length);
      }
    } else if (operation.entityType === "attachment") {
      // `<document id>:<mapped Ramp id>`: a file has a row for each Ramp record it goes on.
      lookupId = lookupId.split(":")[0]!;
    } else if (lookupId.includes(":")) {
      // A pulled payment's composite remote id — no Carbon row behind it.
      continue;
    }

    const ids = byEntityType.get(operation.entityType) ?? new Map();
    ids.set(lookupId, [
      ...(ids.get(lookupId) ?? []),
      syncOperationReadableIdKey(operation)
    ]);
    byEntityType.set(operation.entityType, ids);
  }

  if (byEntityType.size === 0) return {};

  const results = await Promise.all(
    Array.from(byEntityType.entries()).map(async ([entityType, ids]) => {
      const source = SYNC_ENTITY_READABLE_ID_SOURCES[entityType]!;
      // The table and column are chosen from the const map above, never from
      // request input — but they are values, so the select string can't be
      // typed. Cast, the same way the tie-out read in the route does.
      const { data, error } = (await (client.from(source.table as any) as any)
        .select(`id, ${source.column}`)
        .eq("companyId", companyId)
        .in("id", Array.from(ids.keys()))) as {
        data: { id: string }[] | null;
        error: unknown;
      };

      if (error || !data)
        return [] as [string, { label: string; recordId: string }][];

      return data.flatMap((row) => {
        const value = (row as Record<string, unknown>)[source.column];
        if (typeof value !== "string" || value.length === 0) return [];
        return (ids.get(row.id) ?? []).map(
          (key): [string, { label: string; recordId: string }] => [
            key,
            {
              label: key.endsWith(JOURNAL_REVERSAL_SUFFIX)
                ? `${value} (reversal)`
                : value,
              recordId: row.id
            }
          ]
        );
      });
    })
  );

  return Object.fromEntries(results.flat());
}

/**
 * Each operation with its `reference` (`getSyncOperationReadableIds`), or
 * null when it has none. Every page of the Sync Activity tab carries its own.
 */
export async function withSyncOperationReferences<
  T extends SyncOperationReference
>(
  client: SupabaseClient<Database>,
  companyId: string,
  operations: T[]
): Promise<(T & { reference: { label: string; recordId: string } | null })[]> {
  const readableIds = await getSyncOperationReadableIds(
    client,
    companyId,
    operations
  );
  return operations.map((operation) => ({
    ...operation,
    reference: readableIds[syncOperationReadableIdKey(operation)] ?? null
  }));
}

/** One provider analytics target with its selectable option values. */
export type DimensionTargetWithValues = {
  id: string;
  label: string;
  capacity: number;
  values: { id: string; name: string }[];
};

/**
 * Provider journal-dimension targets with their selectable values, for
 * the Dimensions tab and the slot-save validation. Guarded on the
 * provider actually implementing `journalDimensionTargets`; option values
 * come from the provider's list methods (Rillet Fields carry their values
 * inline; QBO Classes/Departments and Xero tracking options are the
 * target's own list). A provider API failure degrades to an empty target
 * list + `targetsError` so the settings drawer never blocks on a provider
 * outage.
 */
export async function getProviderDimensionTargets(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<{
  supported: boolean;
  targets: DimensionTargetWithValues[];
  maxSlots: number | null;
  targetsError: boolean;
}> {
  const unsupported = {
    supported: false,
    targets: [],
    maxSlots: null,
    targetsError: false
  };

  const providerId = (Object.values(ProviderID) as string[]).includes(
    integrationId
  )
    ? (integrationId as ProviderID)
    : null;
  if (!providerId) return unsupported;

  try {
    const accountingIntegration = await getAccountingIntegration(
      client,
      companyId,
      providerId
    );
    const provider = getProviderIntegration(
      client,
      companyId,
      providerId,
      accountingIntegration.metadata
    );

    if (typeof provider.journalDimensionTargets !== "function") {
      return unsupported;
    }

    if (providerId === ProviderID.RILLET) {
      // One GET /fields serves both the targets and their values (calling
      // journalDimensionTargets() separately would hit the same endpoint
      // twice); target ids come from the engine's composite-id helper.
      const fields = await (provider as RilletProvider).listFields();
      return {
        supported: true,
        targets: fields.map((field) => ({
          id: buildRilletFieldTarget(field.id),
          label: field.name,
          capacity: 1,
          values: (field.values ?? [])
            .filter((value) => !value.deactivated)
            .map((value) => ({ id: value.id, name: value.name }))
        })),
        maxSlots:
          resolveCapabilities(provider.capabilities).maxJournalDimensionSlots ??
          null,
        targetsError: false
      };
    }

    if (providerId === ProviderID.QUICKBOOKS) {
      // journalDimensionTargets() probes the Intuit feature gates, so an
      // org without class/location tracking sees a reduced target list;
      // the values then load from the matching list method.
      const qbo = provider as QboProvider;
      const declared = await qbo.journalDimensionTargets();
      const targets: DimensionTargetWithValues[] = [];
      for (const target of declared) {
        const options =
          target.id === QBO_DIMENSION_TARGET_CLASS
            ? await qbo.listClasses()
            : target.id === QBO_DIMENSION_TARGET_DEPARTMENT
              ? await qbo.listDepartments()
              : [];
        targets.push({
          id: target.id,
          label: target.label,
          capacity: target.capacity ?? 1,
          values: options.map((option) => ({
            id: option.Id,
            name: option.Name
          }))
        });
      }
      return {
        supported: true,
        targets,
        maxSlots:
          resolveCapabilities(qbo.capabilities).maxJournalDimensionSlots ??
          null,
        targetsError: false
      };
    }

    // Xero: one target per active tracking category, options inline.
    const categories = await (
      provider as XeroProvider
    ).listTrackingCategories();
    return {
      supported: true,
      targets: categories.map((category) => ({
        id: buildXeroTrackingTarget(category.TrackingCategoryID),
        label: category.Name,
        capacity: 1,
        values: (category.Options ?? [])
          .filter(
            (option) =>
              option.Status === "ACTIVE" || option.Status === undefined
          )
          .map((option) => ({ id: option.TrackingOptionID, name: option.Name }))
      })),
      maxSlots: XERO_MAX_JOURNAL_DIMENSION_SLOTS,
      targetsError: false
    };
  } catch (err) {
    logger.error("Failed to load provider dimension targets", {
      companyId,
      integrationId,
      error: err
    });
    return { supported: true, targets: [], maxSlots: null, targetsError: true };
  }
}

// ─── Operations (`defineServiceFn`) ─────────────────────────────────────────
// What the routes, the API and MCP all run. A settings page has ONE update
// operation: it takes the page's fields, all optional, and writes the ones
// sent. An absent field keeps its stored value, so one form never blanks a
// neighbouring setting.

type CompanySettingsUpdate =
  Database["public"]["Tables"]["companySettings"]["Update"];

/**
 * Whose console PIN turning console mode on generates: a person's own. An
 * API key gets none, since whoever holds the key may not be its creator.
 */
export function consolePinUserId(actor: Actor): string | undefined {
  return actor.type === "user" ? actor.userId : undefined;
}

/** The fields the caller sent: an absent (undefined) one is left out. */
export function sentFields<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

export function nothingSent(
  ctx: ServiceContext,
  input: object
): ServiceError | null {
  return Object.keys(sentFields(input)).length === 0
    ? new ValidationRefusal({ message: "Send at least one setting to change" })
    : null;
}

const sandboxLog = getLogger("erp", "settings", "sandbox");

/** Why a person who is not Carbon staff cannot change the sandbox flag. */
const SANDBOX_STAFF_ONLY =
  "Only Carbon staff can change whether a company is a sandbox";

/**
 * Refuses anyone but Carbon staff: a signed-in user with an internal email.
 * An API key or a job is never staff.
 */
export async function refuseUnlessCarbonStaff(
  ctx: ServiceContext
): Promise<ServiceError | null> {
  if (ctx.actor.type !== "user") {
    return new ForbiddenRefusal({ message: SANDBOX_STAFF_ONLY });
  }
  const user = await ctx.asSystem.supabase
    .from("user")
    .select("email")
    .eq("id", ctx.actor.userId)
    .single();
  if (user.error) {
    return new InternalFailure({
      message: "Failed to read the user",
      cause: user.error
    });
  }
  return isInternalEmail(user.data.email)
    ? null
    : new ForbiddenRefusal({ message: SANDBOX_STAFF_ONLY });
}

/**
 * Records who changed whether the company is a sandbox. The audit log has no
 * company entity, so the server log keeps the record.
 */
export function recordSandboxChange(
  ctx: ServiceContext,
  change: { old: boolean; new: boolean }
) {
  sandboxLog.info("Company sandbox flag changed", {
    companyId: ctx.company.id,
    actorId: ctx.auditUserId,
    from: change.old,
    to: change.new
  });
}

/**
 * Writes the company row's sandbox columns. Bypasses row-level security, and
 * the service role passes the `guard_company_sandbox_flag` trigger: the
 * operation's gate is the only check, so call it only after that gate.
 */
export async function saveCompanySandbox(
  ctx: ServiceContext,
  fields: { isSandbox?: boolean; sandboxRecipients?: string[] },
  failure: string
): Promise<ServiceError | null> {
  const { error } = await requireAffected(
    ctx.asSystem.supabase
      .from("company")
      .update(fields)
      .eq("id", ctx.company.id)
      .select("id")
  );
  return error ? new InternalFailure({ message: failure, cause: error }) : null;
}

/**
 * Writes the sent fields to the company's settings row. Bypasses row-level
 * security: Settings → Company owns the row, and the calling settings page's
 * operation permission is the gate. Call it only with that operation's
 * validated fields.
 */
export async function saveCompanySettings(
  ctx: ServiceContext,
  fields: CompanySettingsUpdate,
  failure: string
): Promise<ServiceError | null> {
  const changes = sentFields(fields);
  if (Object.keys(changes).length === 0) return null;
  const { error } = await requireAffected(
    ctx.asSystem.supabase
      .from("companySettings")
      .update(changes)
      .eq("id", ctx.company.id)
      .select("id")
  );
  return error ? new InternalFailure({ message: failure, cause: error }) : null;
}

/**
 * Writes the company's settings row on a Kysely handle, so an operation can
 * write it in one transaction with another table. Bypasses row-level security:
 * the operation's permission is the gate. False when the row was not written.
 */
export async function saveCompanySettingsIn(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  fields: CompanySettingsUpdate
): Promise<boolean> {
  const changes = sentFields(fields);
  if (Object.keys(changes).length === 0) return true;
  const row = await db
    .updateTable("companySettings")
    .set(changes)
    .where("id", "=", companyId)
    .returning("id")
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Sets the day the company's planning weeks start on, and moves what the
 * company keeps on its weeks onto the new ones: its demand projections, its
 * open and dismissed planning actions and its Firm planned orders. A
 * projection or an action moves to the new week that shares six of its seven
 * days: a day later for Monday, a day earlier for Sunday. A Firm planned
 * order moves to the new week that holds its due date.
 * Without the move the entered forecast would sit on weeks the planning
 * screens and MRP no longer read, and MRP would read every action of an old
 * week as one of the present week, so a dismissal or an assignee would pass to
 * another week's action.
 *
 * A row already on its target week (a save that raced an earlier change) is
 * kept, and the one that would move onto it is dropped. Of two rows that
 * would move onto one week (`period` has no unique key, so one week can have
 * two rows), one moves. MRP's actual demand and supply on the old weeks are
 * deleted: MRP rewrites them on the new weeks, and it never reads the old
 * ones again, so they would stay counted beside the new ones.
 *
 * Run it in a transaction (`ctx.transaction`). True when the day changed,
 * false when it is the same day, null when the company has no settings row.
 */
export async function setPlanningWeekStartDay(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; userId: string; startDay: WeekStartDay }
): Promise<boolean | null> {
  const { companyId, userId, startDay } = args;
  // The lock orders the change with MRP's writes, which lock the row too
  // (`assertPlanningWeekUnchanged`, `writeMrpPlan`).
  const current = await db
    .selectFrom("companySettings")
    .select("planningWeekStartDay")
    .where("id", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!current) return null;
  if (current.planningWeekStartDay === startDay) return false;

  if (
    !(await saveCompanySettingsIn(db, companyId, {
      planningWeekStartDay: startDay
    }))
  ) {
    return null;
  }

  const shift = startDay === "Monday" ? 1 : -1;
  const oldDay = planningWeekIsoDay(current.planningWeekStartDay);
  const movedAt = datetime.timestamp();
  // The first week row of the day a moved row's week starts on.
  const targetWeek = sql`(
    SELECT t."id" FROM "period" t
    WHERE t."periodType" = 'Week'
      AND t."startDate" = p."startDate" + ${shift}::int
    ORDER BY t."id"
    LIMIT 1
  )`;

  // The first day of the new week that holds a planned order's due date.
  const dueWeekStart = sql`(po."dueDate" - (
    (EXTRACT(ISODOW FROM po."dueDate")::int - ${planningWeekIsoDay(startDay)}::int + 7) % 7
  ))`;

  for (const table of ["demandActual", "supplyActual"] as const) {
    await db
      .deleteFrom(table)
      .where("companyId", "=", companyId)
      .where("periodId", "in", (eb) =>
        eb
          .selectFrom("period")
          .select("id")
          .where("periodType", "=", "Week")
          .where(sql<number>`EXTRACT(ISODOW FROM "startDate")`, "=", oldDay)
      )
      .execute();
  }

  // `period` is shared by every company with no unique key on a week: missing
  // weeks are inserted under the lock every period writer takes.
  await sql`SELECT pg_advisory_xact_lock(${PERIOD_LOCK_KEY}::bigint)`.execute(
    db
  );
  await sql`
    INSERT INTO "period" ("startDate", "endDate", "periodType")
    SELECT DISTINCT
      p."startDate" + ${shift}::int,
      p."endDate" + ${shift}::int,
      'Week'::"periodType"
    FROM "period" p
    WHERE p."periodType" = 'Week'
      AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
      AND (
        EXISTS (
          SELECT 1 FROM "demandProjection" dp
          WHERE dp."periodId" = p."id" AND dp."companyId" = ${companyId}
        )
        OR EXISTS (
          SELECT 1 FROM "planningAction" pa
          WHERE pa."periodId" = p."id"
            AND pa."companyId" = ${companyId}
            AND pa."status" <> 'Actioned'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM "period" t
        WHERE t."periodType" = 'Week'
          AND t."startDate" = p."startDate" + ${shift}::int
      )
  `.execute(db);
  await sql`
    INSERT INTO "period" ("startDate", "endDate", "periodType")
    SELECT DISTINCT ${dueWeekStart}, ${dueWeekStart} + 6, 'Week'::"periodType"
    FROM "plannedOrder" po
    JOIN "period" p ON p."id" = po."periodId"
    WHERE po."companyId" = ${companyId}
      AND po."status" = 'Firm'
      AND p."periodType" = 'Week'
      AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
      AND NOT EXISTS (
        SELECT 1 FROM "period" t
        WHERE t."periodType" = 'Week'
          AND t."startDate" = ${dueWeekStart}
      )
  `.execute(db);

  // One projection per item, location and week: the one already on the target
  // week, else the one written last.
  await sql`
    DELETE FROM "demandProjection" dp
    USING (
      SELECT
        m."id",
        row_number() OVER (
          PARTITION BY m."itemId", m."locationId", p."startDate"
          ORDER BY m."updatedAt" DESC, m."id"
        ) AS "rank",
        EXISTS (
          SELECT 1
          FROM "demandProjection" t
          JOIN "period" tp ON tp."id" = t."periodId"
          WHERE t."companyId" = ${companyId}
            AND t."itemId" = m."itemId"
            AND t."locationId" = m."locationId"
            AND tp."periodType" = 'Week'
            AND tp."startDate" = p."startDate" + ${shift}::int
        ) AS "taken"
      FROM "demandProjection" m
      JOIN "period" p ON p."id" = m."periodId"
      WHERE m."companyId" = ${companyId}
        AND p."periodType" = 'Week'
        AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
    ) mover
    WHERE dp."id" = mover."id"
      AND dp."companyId" = ${companyId}
      AND (mover."taken" OR mover."rank" > 1)
  `.execute(db);
  await sql`
    UPDATE "demandProjection" dp
    SET "periodId" = ${targetWeek},
        "updatedBy" = ${userId},
        "updatedAt" = ${movedAt}
    FROM "period" p
    WHERE p."id" = dp."periodId"
      AND dp."companyId" = ${companyId}
      AND p."periodType" = 'Week'
      AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
  `.execute(db);

  // An action with no order (Order, Make, Transfer, Borrow) is one per item,
  // location, segment, type and week (`planningAction_natural_key_idx`): the
  // one already on the target week is kept. An action on an order has no week
  // in its key, and an Actioned one is history that stays on its week.
  await sql`
    DELETE FROM "planningAction" pa
    USING (
      SELECT
        m."id",
        row_number() OVER (
          PARTITION BY
            m."itemId", m."locationId", m."planningSegmentId", m."type",
            COALESCE(m."fromProjectId", ''), COALESCE(m."toProjectId", ''),
            p."startDate"
          ORDER BY m."id"
        ) AS "rank",
        EXISTS (
          SELECT 1
          FROM "planningAction" t
          JOIN "period" tp ON tp."id" = t."periodId"
          WHERE t."companyId" = ${companyId}
            AND t."status" <> 'Actioned'
            AND COALESCE(
              t."purchaseOrderLineId", t."jobId", t."plannedOrderId"
            ) IS NULL
            AND t."itemId" = m."itemId"
            AND t."locationId" = m."locationId"
            AND t."planningSegmentId" = m."planningSegmentId"
            AND t."type" = m."type"
            AND COALESCE(t."fromProjectId", '')
              = COALESCE(m."fromProjectId", '')
            AND COALESCE(t."toProjectId", '') = COALESCE(m."toProjectId", '')
            AND tp."periodType" = 'Week'
            AND tp."startDate" = p."startDate" + ${shift}::int
        ) AS "taken"
      FROM "planningAction" m
      JOIN "period" p ON p."id" = m."periodId"
      WHERE m."companyId" = ${companyId}
        AND m."status" <> 'Actioned'
        AND COALESCE(
          m."purchaseOrderLineId", m."jobId", m."plannedOrderId"
        ) IS NULL
        AND p."periodType" = 'Week'
        AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
    ) mover
    WHERE pa."id" = mover."id"
      AND pa."companyId" = ${companyId}
      AND (mover."taken" OR mover."rank" > 1)
  `.execute(db);
  await sql`
    UPDATE "planningAction" pa
    SET "periodId" = ${targetWeek},
        "updatedBy" = ${userId},
        "updatedAt" = ${movedAt}
    FROM "period" p
    WHERE p."id" = pa."periodId"
      AND pa."companyId" = ${companyId}
      AND pa."status" <> 'Actioned'
      AND p."periodType" = 'Week'
      AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
  `.execute(db);

  // A Firm order is the planner's: MRP never rewrites it, so its week is set
  // here, to the new week that holds its due date (a Planned one MRP rewrites
  // on its run, and a Converted one is history). The order was not edited, so
  // its `updatedBy` and `updatedAt` stay.
  await sql`
    UPDATE "plannedOrder" po
    SET "periodId" = (
      SELECT t."id" FROM "period" t
      WHERE t."periodType" = 'Week'
        AND t."startDate" = ${dueWeekStart}
      ORDER BY t."id"
      LIMIT 1
    )
    FROM "period" p
    WHERE p."id" = po."periodId"
      AND po."companyId" = ${companyId}
      AND po."status" = 'Firm'
      AND p."periodType" = 'Week'
      AND EXTRACT(ISODOW FROM p."startDate") = ${oldDay}
  `.execute(db);
  return true;
}

const timekeepingLogger = getLogger("erp", "settings", "time");

/**
 * Why the company cannot turn DCAA timekeeping on, or null. DCAA mode needs a
 * cost objective on every Released project, so each charge lands in a known
 * pool, and the certification text each employee signs at submit (the sent
 * text, else the stored one). The projects are checked only when the mode
 * turns on.
 */
export async function dcaaTimekeepingRefusal(
  ctx: ServiceContext,
  sent: {
    certificationTextExempt?: string | null;
    certificationTextNonExempt?: string | null;
  }
): Promise<ServiceError | null> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const current = await client
    .from("companySettings")
    .select(
      "timekeepingControls, certificationTextExempt, certificationTextNonExempt"
    )
    .eq("id", companyId)
    .maybeSingle();
  if (current.error) {
    timekeepingLogger.error("Failed to read the timekeeping settings", {
      companyId,
      error: current.error
    });
    return new InternalFailure({
      message: "Failed to read the timekeeping settings",
      cause: current.error
    });
  }

  const exempt =
    sent.certificationTextExempt !== undefined
      ? sent.certificationTextExempt
      : current.data?.certificationTextExempt;
  if (!exempt) {
    return new ValidationRefusal({
      message: "DCAA mode needs the certification text for exempt staff"
    });
  }
  const nonExempt =
    sent.certificationTextNonExempt !== undefined
      ? sent.certificationTextNonExempt
      : current.data?.certificationTextNonExempt;
  if (!nonExempt) {
    return new ValidationRefusal({
      message: "DCAA mode needs the certification text for non-exempt staff"
    });
  }

  if (current.data?.timekeepingControls === "DCAA") return null;
  const missing = await client
    .from("project")
    .select("identifier", { count: "exact" })
    .eq("companyId", companyId)
    .eq("status", "Released")
    .is("costObjective", null)
    .order("identifier")
    .limit(3);
  if (missing.error) {
    timekeepingLogger.error("Failed to count projects with no cost objective", {
      companyId,
      error: missing.error
    });
    return new InternalFailure({
      message: "Failed to check the projects' cost objectives",
      cause: missing.error
    });
  }
  const count = missing.count ?? 0;
  if (count > 0) {
    // Name the projects, so the person can find them: a Released project
    // with none shows the field on its Settings page.
    const named = (missing.data ?? [])
      .map((project) => project.identifier)
      .filter(Boolean)
      .join(", ");
    const more = count > 3 ? ` and ${count - 3} more` : "";
    return new RuleRefusal({
      message: `Set a cost objective on ${count} ${
        count === 1 ? "project" : "projects"
      } first${named ? ` (${named}${more})` : ""}`
    });
  }
  return null;
}

const BASE_CURRENCY_BLOCKER_MESSAGES: Record<
  BaseCurrencyChangeBlocker,
  string
> = {
  "ledger-has-amounts": "the ledger has entries",
  "has-documents": "quotes, orders, invoices or other documents exist",
  "has-stock-or-costs": "stock has been received, moved or used",
  "has-fixed-assets": "fixed assets exist",
  "group-has-data": "another company in the group has transactions",
  "accounting-integration": "an accounting or spend integration is connected"
};

/**
 * A refusal naming why the company's base currency cannot change, or null
 * when it can. The `company` trigger refuses the same change; this check
 * gives the caller the reasons instead of a failed write.
 */
export async function refuseBaseCurrencyChange(
  ctx: ServiceContext,
  companyId: string
): Promise<ServiceError | null> {
  const blockers = await getBaseCurrencyChangeBlockers(
    ctx.asSystem.pg,
    companyId
  );
  if (blockers.length === 0) return null;
  return new RuleRefusal({
    message: `The base currency can't change: ${blockers
      .map((blocker) => BASE_CURRENCY_BLOCKER_MESSAGES[blocker])
      .join("; ")}.`
  });
}

/** Multi-company management: Carbon staff, and the companies the `multi-company-management` flag turns it on for. */
export async function refuseUnlessCanManageCompanies(
  ctx: ServiceContext
): Promise<ServiceError | null> {
  const refused = new ForbiddenRefusal({
    message: "Managing companies is not available to this account"
  });
  if (ctx.actor.type !== "user") return refused;
  const { data } = await ctx.asSystem.supabase
    .from("user")
    .select("email")
    .eq("id", ctx.actor.userId)
    .maybeSingle();
  const email = data?.email ?? "";
  if (isInternalEmail(email)) return null;
  // The same rule as the Settings → Companies pages: Carbon staff, and the
  // companies the `multi-company-management` flag turns it on for.
  const enabled = await flags.bool("multi-company-management", {
    companyId: ctx.company.id,
    email
  });
  return enabled ? null : refused;
}

/** The headquarters location and the creator's job at it: what a new company starts with. */
export async function createHeadquarters(
  ctx: ServiceContext,
  companyId: string,
  location: Omit<z.output<typeof companyValidator>, "baseCurrencyCode">
): Promise<ServiceError | null> {
  const client = ctx.asSystem.supabase;

  // Controlled environments (ITAR/CUI, NIST 800-171 3.3.1) capture audit from
  // day one: enable it at company creation, not just when settings are opened.
  if (CONTROLLED_ENVIRONMENT) {
    await enableAuditLog(client, companyId).catch((err) =>
      logger.error("Failed to enable audit log for new company", {
        companyId,
        error: err
      })
    );
  }

  const headquarters = await upsertLocation(client, {
    ...location,
    name: "Headquarters",
    companyId,
    // The timezone comes with the company's address: HQ shares it.
    createdBy: ctx.auditUserId
  });
  if (headquarters.error || !headquarters.data?.id) {
    return new InternalFailure({
      message: "Failed to create headquarters location",
      cause: headquarters.error
    });
  }

  // No claims clear: the cache holds one field per company, and a company
  // just created has none yet.
  const job = await insertEmployeeJob(client, {
    id: ctx.auditUserId,
    companyId,
    locationId: headquarters.data.id
  });
  if (job.error) {
    return new InternalFailure({
      message: "Failed to create employee job record",
      cause: job.error
    });
  }
  return null;
}

/** A one-label ZPL test page for the route's media size; null for a PDF route or no size. */
export function generateTestLabel(
  format: string,
  mediaSizeId: string | null,
  dpi: number,
  printedAt: string
): string | null {
  if (format !== "zpl" || !mediaSizeId) return null;
  const labelSize = labelSizes.find((s) => s.id === mediaSizeId);
  if (!labelSize?.zpl) return null;
  return generateTestLabelZPL(withLabelDpi(labelSize, dpi), printedAt);
}

/** The integration's stored metadata and its `settings` object, for a merge. */
export async function integrationSettings(
  ctx: ServiceContext,
  integrationId: string
) {
  const existing = await getIntegration(
    ctx.asCaller.supabase,
    integrationId,
    ctx.company.id
  );
  if (existing.error || !existing.data) return null;
  const metadata = (existing.data.metadata as Record<string, unknown>) ?? {};
  return {
    active: existing.data.active,
    metadata,
    settings: (metadata.settings as Record<string, unknown> | undefined) ?? {}
  };
}

/** Write an integration's merged metadata and drop its cached health. */
export async function saveIntegrationMetadata(
  ctx: ServiceContext,
  integrationId: string,
  active: boolean,
  metadata: Record<string, unknown>,
  failure: string
): Promise<ServiceError | null> {
  const update = await upsertCompanyIntegration(ctx.asCaller.supabase, {
    id: integrationId,
    active,
    metadata: metadata as Json,
    companyId: ctx.company.id,
    updatedBy: ctx.auditUserId
  });
  if (update.error)
    return new InternalFailure({ message: failure, cause: update.error });
  await invalidateIntegrationHealthCache(integrationId, ctx.company.id);
  return null;
}
type Account = Pick<
  Database["public"]["Tables"]["account"]["Row"],
  | "id"
  | "name"
  | "companyGroupId"
  | "active"
  | "isGroup"
  | "class"
  | "incomeBalance"
  | "accountType"
  | "consolidatedRate"
  | "parentId"
>;

export function resolveShippingDefault({
  parentDefaultId,
  accounts,
  companyGroupId
}: {
  parentDefaultId: string | null;
  accounts: readonly Account[];
  companyGroupId: string;
}): string {
  const eligible = (account: Account) =>
    account.companyGroupId === companyGroupId &&
    account.active === true &&
    account.isGroup === false &&
    account.class === "Revenue" &&
    account.incomeBalance === "Income Statement";
  const mapped = accounts.find((account) => account.id === parentDefaultId);
  if (mapped && eligible(mapped)) return mapped.id;

  const byId = new Map(accounts.map((account) => [account.id, account]));
  const candidates = accounts.filter((account) => {
    const parent = account.parentId ? byId.get(account.parentId) : undefined;
    return (
      eligible(account) &&
      account.name === "Shipping Revenue" &&
      account.accountType === "Income" &&
      account.consolidatedRate === "Average" &&
      parent?.companyGroupId === companyGroupId &&
      parent.active === true &&
      parent.isGroup === true &&
      parent.class === "Revenue" &&
      parent.accountType === "Income" &&
      parent.incomeBalance === "Income Statement"
    );
  });
  if (candidates.length !== 1) {
    throw new Error(
      "A unique compatible Shipping Revenue default is required for this company group"
    );
  }
  return candidates[0]!.id;
}
const seedCompanyLogger = getLogger("erp", "settings", "seed-company");

export const seedCompanyInput = z.object({
  parentCompanyId: z.string().optional(),
  identityOnly: z.boolean().optional()
});

export const seedCompanyPermission = "system" satisfies PermissionRule<
  z.output<typeof seedCompanyInput>
>;

/** Seeds a new company's reference data, groups and admin link, in one transaction. */
export async function seedCompany(
  ctx: ServiceContext,
  raw: z.input<typeof seedCompanyInput>
) {
  const { parentCompanyId, identityOnly } = seedCompanyInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  seedCompanyLogger.info("Seeding a company", {
    companyId,
    userId,
    parentCompanyId,
    identityOnly: identityOnly === true
  });

  const company = await single(db, "company", { id: companyId });
  if (company.error) throw new Error(company.error.message);
  if (!company.data)
    throw new NotFoundRefusal({ message: "Company not found" });

  // Idempotency guard. The whole seed runs in a single transaction, so a
  // committed run has inserted `userToCompany(userId, companyId)`. A caller
  // that retries a seed which already committed would otherwise throw 23505
  // on the identity inserts. If the link already exists, the prior run
  // finished: no-op.
  const existingLink = await db
    .selectFrom("userToCompany")
    .select("userId")
    .where("userId", "=", userId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();

  if (existingLink) {
    return { success: true, alreadySeeded: true };
  }

  // Determine if this is a new root company or joining an existing group
  let companyGroupId = company.data.companyGroupId;
  const isNewGroup = !companyGroupId && !parentCompanyId;

  // If this is a subsidiary, get the parent's companyGroupId
  if (parentCompanyId && !companyGroupId) {
    const parent = await single(
      db,
      "company",
      { id: parentCompanyId },
      { columns: ["companyGroupId"] }
    );
    if (parent.error) throw new Error(parent.error.message);
    if (!parent.data?.companyGroupId)
      throw new Error("Parent company has no group");
    companyGroupId = parent.data.companyGroupId;
  }

  await db.transaction().execute(async (trx) => {
    // If no companyGroupId, create a new company group and assign it
    if (isNewGroup) {
      const companyGroupResult = await trx
        .insertInto("companyGroup")
        .values({
          name: company.data.name,
          createdBy: userId,
          ownerId: userId
        })
        .returning(["id"])
        .execute();

      companyGroupId = companyGroupResult[0]!.id;
      if (!companyGroupId) throw new Error("Failed to create company group");

      await trx
        .updateTable("company")
        .set({ companyGroupId })
        .where("id", "=", companyId)
        .execute();
    }

    // For subsidiaries, companyGroupId + parentCompanyId are set LATER (just
    // before the elimination-entity block), not here. Setting companyGroupId
    // fires the `company_sync_ic_partners` trigger, which inserts an
    // intercompany supplier/customer row in this company for each sibling. Those
    // inserts rely on the `set_{supplier,customer}_readable_id_on_insert`
    // triggers to stamp a readableId from the company's sequence — and the
    // sequences aren't seeded until the reference-data block below. Firing the
    // trigger here left every intercompany row with readableId '' (the auto-fill
    // no-ops when no sequence row exists yet). Since
    // `supplier_readableId_companyId_unique` treats '' as a real value, only the
    // FIRST sibling's row survived; every later sibling collided on
    // (companyId, '') and was silently dropped by ON CONFLICT DO NOTHING — so a
    // company created into a group of 3+ only ever saw one sibling.

    // The generated types cover the public schema only.
    await (
      trx.withSchema("storage") as unknown as Kysely<{
        buckets: { id: string; name: string; public: boolean };
      }>
    )
      .insertInto("buckets")
      .values({
        id: companyId,
        name: companyId,
        public: false
      })
      .onConflict((oc) => oc.column("id").doNothing())
      .execute();

    await trx
      .insertInto("userToCompany")
      .values([{ userId, companyId, role: "employee" }])
      .execute();

    // high-order groups — identity infrastructure: the employeeType insert
    // below fires a trigger that creates a membership row referencing these,
    // so they must exist even in identity-only mode. (The onboarding import
    // skips `group` so the template doesn't duplicate them.)
    await trx
      .insertInto("group")
      .values(
        groups.map(({ idPrefix, ...g }) => ({
          ...g,
          id: getGroupId(idPrefix, companyId),
          companyId
        }))
      )
      .execute();

    const employeeTypes = await trx
      .insertInto("employeeType")
      .values([
        {
          name: "Admin",
          companyId,
          protected: true,
          systemType: "Admin" as const
        }
      ])
      .returning(["id"])
      .execute();

    const employeeTypeId = employeeTypes[0]!.id;
    if (!employeeTypeId)
      throw new Error("Failed to insert admin employee type");

    // The Admin type resolves to Full on every page with no permission rows.

    // insert employee
    await trx
      .insertInto("employee")
      .values([
        {
          id: String(userId),
          employeeTypeId,
          companyId,
          active: true
        }
      ])
      .execute();

    // Reference + accounting data (customer statuses, UoMs, sequences,
    // chart of accounts, …). Skipped in identity-only mode — a company
    // backup carries all of this, so onboarding-from-a-backup seeds only
    // the identity layer above and lets the import provide the rest.
    if (!identityOnly) {
      // customer status
      await trx
        .insertInto("customerStatus")
        .values(
          customerStatuses.map((name) => ({
            name,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      await trx
        .insertInto("supplierStage")
        .values(
          supplierStages.map((name) => ({
            name,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // scrap reason codes
      await trx
        .insertInto("scrapReason")
        .values(
          scrapReasons.map((name) => ({
            name,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // pause reason codes
      await trx
        .insertInto("pauseReason")
        .values(
          pauseReasons.map((name) => ({
            name,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // return reason codes (shared by customer RMAs and supplier returns)
      await trx
        .insertInto("returnReason")
        .values(
          returnReasons.map((name) => ({
            name,
            inventoryValueZero: false,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // payment terms
      await trx
        .insertInto("paymentTerm")
        .values(paymentTerms.map((pt) => ({ ...pt, companyId })))
        .execute();

      // Every standard unit, those of the company's measurement system
      // active. The company-insert interceptor sets useMetric from the
      // company's country.
      const measurement = await trx
        .selectFrom("companySettings")
        .select("useMetric")
        .where("id", "=", companyId)
        .executeTakeFirst();
      await trx
        .insertInto("unitOfMeasure")
        .values(
          seedUnitsOfMeasure(measurement?.useMetric ?? false).map((uom) => ({
            ...uom,
            companyId
          }))
        )
        .execute();

      await trx
        .insertInto("gaugeType")
        .values(
          gaugeTypes.map((gt) => ({
            name: gt,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      await trx
        .insertInto("maintenanceFailureMode")
        .values(
          failureModes.map((name) => ({
            name,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      await trx
        .insertInto("nonConformanceType")
        .values(nonConformanceTypes.map((nc) => ({ ...nc, companyId })))
        .execute();

      await trx
        .insertInto("nonConformanceRequiredAction")
        .values(
          nonConformanceRequiredActions.map((nc) => ({ ...nc, companyId }))
        )
        .execute();

      // change-order default types (the changeOrderType lookup). New on this
      // branch and not yet in the cloud-generated Kysely types, so the insert
      // goes through a cast (mirrors changeOrderRequiredAction below).
      await (trx as any)
        .insertInto("changeOrderType")
        .values(changeOrderTypes.map((ct) => ({ ...ct, companyId })))
        .execute();

      // change-order default actions (system template rows). New on this branch
      // and not yet in the cloud-generated Kysely types, so the insert goes
      // through a cast (mirrors periodCloseTaskDefinition below).
      await (trx as any)
        .insertInto("changeOrderRequiredAction")
        .values(changeOrderRequiredActions.map((ca) => ({ ...ca, companyId })))
        .execute();

      await trx
        .insertInto("sequence")
        .values(sequences.map((s) => ({ ...s, companyId })))
        .execute();

      // project states: company-wide, shared by every project and service
      // order (Settings → Projects)
      await trx
        .insertInto("projectState")
        .values(
          projectStates.map((state) => ({
            ...state,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // period-close checklist definitions (system template rows). The table is
      // new on this branch and not yet in the cloud-generated Kysely types, so
      // the insert goes through a cast (mirrors accounting.service.ts).
      await (trx as any)
        .insertInto("periodCloseTaskDefinition")
        .values(
          periodCloseTaskDefinitions.map((d) => ({
            ...d,
            companyId,
            createdBy: "system"
          }))
        )
        .execute();

      // Shared tables: only seed for new groups (existing groups already have these)
      let accountIdByKey: Record<string, string> = {};
      let siblingDefaults:
        | Selectable<KyselyDatabase["accountDefault"]>
        | undefined;
      let siblingAssetClasses: Selectable<KyselyDatabase["fixedAssetClass"]>[] =
        [];
      if (isNewGroup) {
        await trx
          .insertInto("currency")
          .values(
            currencies.map((c) => ({ ...c, companyGroupId: companyGroupId! }))
          )
          .execute();

        // Insert accounts in order, resolving parentKey to parentId
        for (const { key, parentKey, ...acc } of accounts) {
          const result = await trx
            .insertInto("account")
            .values({
              ...acc,
              companyGroupId: companyGroupId!,
              parentId: parentKey ? (accountIdByKey[parentKey] ?? null) : null
            })
            .returning(["id"])
            .execute();
          if (result[0]?.id) {
            accountIdByKey[key] = result[0].id;
          }
        }

        await trx
          .insertInto("dimension")
          .values(
            dimensions.map((d) => ({
              name: d.name,
              entityType: d.entityType,
              companyGroupId: companyGroupId!,
              createdBy: userId
            }))
          )
          .execute();
      } else {
        // A subsidiary joining an existing group copies the account ids of a
        // company already in it. Its chart may have been imported, so the
        // seeded numbers below are only the fallback for a group with none.
        const sibling = await trx
          .selectFrom("accountDefault")
          .innerJoin("company", "company.id", "accountDefault.companyId")
          .selectAll("accountDefault")
          .where("company.companyGroupId", "=", companyGroupId!)
          .where("accountDefault.companyId", "!=", companyId)
          .orderBy(
            sql`"accountDefault"."companyId" = ${parentCompanyId ?? ""}`,
            "desc"
          )
          .orderBy("accountDefault.companyId")
          .executeTakeFirst();
        if (sibling) {
          siblingDefaults = sibling;
          siblingAssetClasses = await trx
            .selectFrom("fixedAssetClass")
            .selectAll()
            .where("companyId", "=", sibling.companyId)
            .execute();
        } else {
          const existingAccounts = await trx
            .selectFrom("account")
            .select([
              "id",
              "number",
              "name",
              "companyGroupId",
              "active",
              "isGroup",
              "class",
              "incomeBalance",
              "accountType",
              "consolidatedRate",
              "parentId"
            ])
            .where("companyGroupId", "=", companyGroupId!)
            .execute();
          for (const acc of existingAccounts) {
            if (acc.number) {
              accountIdByKey[acc.number] = acc.id;
            }
          }
          accountIdByKey["4050"] = resolveShippingDefault({
            parentDefaultId: null,
            accounts: existingAccounts.filter(
              (account) => account.id !== accountIdByKey["4010"]
            ),
            companyGroupId: companyGroupId!
          });
        }
      }

      // Resolve account numbers to IDs for account defaults
      const resolvedDefaults: Record<string, string | null> = {};
      for (const [key, number] of Object.entries(accountDefaults)) {
        resolvedDefaults[key] = accountIdByKey[number] ?? null;
      }
      // A sibling's defaults are copied exactly, empty ones included: after
      // a chart import the seeded numbers may name unrelated accounts.
      if (siblingDefaults) {
        for (const column of ACCOUNT_DEFAULT_COLUMNS) {
          resolvedDefaults[column] =
            (siblingDefaults[column] as string | null) ?? null;
        }
      }

      // These defaults are NOT NULL in the schema. If a customized COA
      // on an existing group is missing one of their accounts
      // (6050/4130/4120/7060/1150/1210/1220), the lookup yields null and the
      // insert below would violate the not-null constraint. Fall back to an
      // existing default of the same nature so the insert can't fail — mirrors
      // the COALESCE backfills in 20260630093809_ar-ap-payments.sql,
      // 20260711155312_supplier-prepayment-account.sql, and
      // 20260713190909_raw-materials-finished-goods-accounts.sql.
      // Order matters: rawMaterialsAccount resolves before finishedGoodsAccount
      // chains onto it.
      const arApDefaultFallbacks: Record<string, string> = {
        customerWriteOffAccount: "salesDiscountAccount",
        supplierWriteOffAccount: "salesAccount",
        realizedExchangeGainAccount: "salesAccount",
        realizedExchangeLossAccount: "interestAccount",
        assetGainOnDisposalAccount: "assetLossOnDisposalAccount",
        supplierPrepaymentAccount: "receivablesAccount",
        rawMaterialsAccount: "workInProgressAccount",
        finishedGoodsAccount: "rawMaterialsAccount"
      };
      for (const [key, fallbackKey] of Object.entries(arApDefaultFallbacks)) {
        if (!resolvedDefaults[key]) {
          resolvedDefaults[key] = resolvedDefaults[fallbackKey] ?? null;
        }
      }

      // Company-specific accounting defaults and posting groups
      await trx
        .insertInto("accountDefault")
        .values([
          {
            ...resolvedDefaults,
            companyId
          } as Insertable<KyselyDatabase["accountDefault"]>
        ])
        .execute();

      await trx
        .insertInto("fiscalYearSettings")
        .values([{ ...fiscalYearSettings, companyId }])
        .execute();

      // A new company stays Provisional until the activation wizard sets
      // its cutover, so the chart can be imported before anything is
      // Posted (.ai/specs/implemented/2026-10-12-chart-of-accounts-import.md).

      // A subsidiary copies the group's fixed asset classes from a sibling,
      // every setting included; a new group seeds them by account number.
      const classRows = siblingDefaults
        ? siblingAssetClasses.map(
            ({
              id: _id,
              createdAt: _createdAt,
              updatedAt: _updatedAt,
              updatedBy: _updatedBy,
              ...fac
            }) => ({ ...fac, companyId, createdBy: userId })
          )
        : fixedAssetClasses.map((fac) => ({
            name: fac.name,
            depreciationMethod: fac.depreciationMethod,
            usefulLifeMonths: fac.usefulLifeMonths,
            residualValuePercent: fac.residualValuePercent,
            assetAccountId: accountIdByKey[fac.assetAccount]!,
            accumulatedDepreciationAccountId:
              accountIdByKey[fac.accumulatedDepreciationAccount]!,
            depreciationExpenseAccountId:
              accountIdByKey[fac.depreciationExpenseAccount]!,
            writeOffAccountId: accountIdByKey[fac.writeOffAccount]!,
            writeDownAccountId: accountIdByKey[fac.writeDownAccount]!,
            gainOnDisposalAccountId: accountIdByKey[fac.gainOnDisposalAccount]!,
            lossOnDisposalAccountId: accountIdByKey[fac.lossOnDisposalAccount]!,
            isConstructionInProgress: fac.isConstructionInProgress,
            companyId,
            createdBy: userId
          }));
      if (classRows.length > 0) {
        await trx.insertInto("fixedAssetClass").values(classRows).execute();
      }
    } // end if (!identityOnly)

    // For subsidiaries: set companyGroupId + parentCompanyId now that the
    // reference data (including the supplier/customer sequences) has been
    // seeded. This is what fires `company_sync_ic_partners`; running it here
    // guarantees the readableId auto-fill triggers can stamp a real id on every
    // intercompany partner row, so no two siblings collide on (companyId, '').
    if (parentCompanyId) {
      await trx
        .updateTable("company")
        .set({ companyGroupId, parentCompanyId })
        .where("id", "=", companyId)
        .execute();
    }

    // Auto-create elimination entity if this is a subsidiary
    if (parentCompanyId && companyGroupId) {
      const siblings = await trx
        .selectFrom("company")
        .select(["id", "isEliminationEntity"])
        .where("companyGroupId", "=", companyGroupId)
        .where("parentCompanyId", "=", parentCompanyId)
        .execute();

      const hasElimination = siblings.some((s) => s.isEliminationEntity);

      if (!hasElimination) {
        const parent = await trx
          .selectFrom("company")
          .select(["name", "baseCurrencyCode", "countryCode"])
          .where("id", "=", parentCompanyId)
          .executeTakeFirst();

        const eliminationCompany = await trx
          .insertInto("company")
          .values({
            name: `Elimination - ${parent?.name ?? "Unknown"}`,
            addressLine1: "",
            city: "",
            stateProvince: "",
            postalCode: "",
            baseCurrencyCode:
              parent?.baseCurrencyCode ?? company.data.baseCurrencyCode,
            countryCode: parent?.countryCode ?? company.data.countryCode ?? "",
            parentCompanyId,
            isEliminationEntity: true,
            companyGroupId
          })
          .returning(["id"])
          .executeTakeFirst();

        // Seed sequences for the elimination entity. It is otherwise a bare
        // consolidation shell, but generateEliminationEntries posts an
        // elimination journal on it and stamps journalEntryId from
        // get_next_sequence('journalEntry', <elim>) — without its own
        // sequence rows that raises "Sequence not found".
        if (eliminationCompany?.id) {
          await trx
            .insertInto("sequence")
            .values(
              sequences.map((s) => ({
                ...s,
                companyId: eliminationCompany.id
              }))
            )
            .execute();
        }
      }
    }
  });

  return { success: true };
}
/**
 * OAuth callback page: posts the outcome to the popup's opener and closes, or
 * goes to `fallbackUrl` when there is no opener (popup blocked, callback opened
 * directly). Only Carbon-authored values reach the page, never provider text.
 */
export function oauthPopupResponse(
  outcome: OAuthPopupOutcome,
  fallbackUrl: string
) {
  const message: OAuthPopupResult = { type: OAUTH_POPUP_MESSAGE, ...outcome };

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Carbon</title>
</head>
<body>
<script>
(function () {
  var message = ${embed(message)};
  var fallback = ${embed(fallbackUrl)};
  var opener = window.opener;
  var delivered = false;
  try {
    if (opener && !opener.closed) {
      opener.postMessage(message, window.location.origin);
      delivered = true;
    }
  } catch (_) {}
  if (delivered) {
    window.close();
  }
  // Still here: no opener, or the browser refused to close the window. Land
  // where a plain redirect would have.
  window.setTimeout(function () {
    window.location.replace(fallback);
  }, delivered ? 500 : 0);
})();
</script>
<noscript><a href="${escapeAttribute(fallbackUrl)}">Continue</a></noscript>
</body>
</html>
`;

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

/** JSON that is safe inside a <script> element. */
function embed(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeAttribute(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

type ItemRevisionStatus = Database["public"]["Enums"]["itemRevisionStatus"];
const onshapeDraftMethodLogger = getLogger(
  "erp",
  "settings",
  "onshape",
  "draft-method"
);

/**
 * Why the assembly push, or the sync connection's BOM sync (`syncMakeMethod`),
 * must not write a parent's BOM, per item id: `methodWriteRefusal`. A Draft a
 * change notice holds is the notice's to change, whatever its stage. A
 * released (Production) revision follows `plmReleaseControl` through
 * `getLockVerdict`, as the BOM editor's `checkRevisionLock` does: `enforce`
 * refuses, `warn` and `off` write. Two reads in all, not one per method.
 */
export async function loadMethodWriteRefusals(
  client: Client,
  companyId: string,
  targets: Array<{
    itemId: string;
    method: { changeOrderId?: string | null };
    revisionStatus: ItemRevisionStatus | null | undefined;
  }>
): Promise<Map<string, string>> {
  const reasons = new Map<string, string>();
  const changeOrderIds = [
    ...new Set(
      targets
        .map((target) => target.method.changeOrderId)
        .filter((id): id is string => !!id)
    )
  ];
  const anyProduction = targets.some(
    (target) =>
      !target.method.changeOrderId && target.revisionStatus === "Production"
  );
  const [notices, settings] = await Promise.all([
    selectInBatches(changeOrderIds, (batch) =>
      client
        .from("changeOrder")
        .select("id, changeOrderId")
        .eq("companyId", companyId)
        .in("id", batch)
    ),
    anyProduction ? getCompanySettings(client, companyId) : null
  ]);
  // The notice's number is for the message only; the refusal stands without it.
  const noticeNumber = new Map(
    (notices.data ?? []).map((notice) => [notice.id, notice.changeOrderId])
  );
  const releaseControl = (settings?.data?.plmReleaseControl ??
    "enforce") as ReleaseControl;
  for (const target of targets) {
    const changeOrderId = target.method.changeOrderId;
    const reason = methodWriteRefusal(
      { changeOrderId, revisionStatus: target.revisionStatus },
      {
        noticeNumber: changeOrderId ? noticeNumber.get(changeOrderId) : null,
        releaseControl
      }
    );
    if (reason) reasons.set(target.itemId, reason);
  }
  return reasons;
}

/**
 * The Draft a push writes into when the item's method is Active: the one this
 * integration made from that method (`pickReusableDraft`), else a new copy. A
 * new copy, its line ownership and its reusable marker are one transaction.
 */
export async function ensureDraftMakeMethod(
  client: Client,
  db: Kysely<KyselyDatabase>,
  args: {
    itemId: string;
    activeMethodId: string;
    companyId: string;
    userId: string;
    /** Preloaded with `loadReusableDrafts`; null when none, omitted to read it here. */
    reusableDraft?: DraftCandidate | null;
  }
): Promise<
  | { ok: true; id: string; created: boolean; version: number | null }
  | { ok: false; error: string }
> {
  const { itemId, activeMethodId, companyId, userId } = args;
  const serviceRole = getCarbonServiceRole();

  let existing = args.reusableDraft;
  if (existing === undefined) {
    try {
      const reusable = await loadReusableDrafts(
        client,
        serviceRole,
        companyId,
        new Map([[itemId, activeMethodId]])
      );
      existing = reusable.get(itemId) ?? null;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "could not read Drafts"
      };
    }
  }
  if (existing) {
    return {
      ok: true,
      id: existing.id,
      created: false,
      version: existing.version
    };
  }

  // max(version) + 1, not Active + 1: parallel Drafts collide on (itemId, version).
  const highest = await client
    .from("makeMethod")
    .select("version")
    .eq("itemId", itemId)
    .eq("companyId", companyId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (highest.error) {
    return { ok: false, error: highest.error.message };
  }
  const version = (highest.data?.version ?? 0) + 1;

  // The Draft, its copied BOM and routing, the line ownership and the marker
  // are one transaction: a failure in any of them leaves no Draft behind.
  try {
    const draftId = await withTransaction(db, async (trx) => {
      const draft = await createMakeMethodVersion(client, trx, {
        copyFromId: activeMethodId,
        // No `activate`: the push leaves live methods alone.
        version,
        companyId,
        createdBy: userId
      });
      if (draft.error) {
        throw new Error(
          draft.error.message || "could not create a draft version"
        );
      }
      await carryLineOwnership(trx, {
        sourceMethodId: activeMethodId,
        targetMethodId: draft.data.id,
        companyId,
        userId
      });
      await trx
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: DRAFT_MARKER_ENTITY_TYPE,
          entityId: draft.data.id,
          integration: ONSHAPE_V2_INTEGRATION_ID,
          // Not the source id: two Drafts of one method would collide on the unique index.
          externalId: draft.data.id,
          metadata: { sourceMethodId: activeMethodId, itemId } as Json,
          lastSyncedAt: datetime.timestamp(),
          companyId,
          createdBy: userId
        })
        .execute();
      return draft.data.id;
    });
    return { ok: true, id: draftId, created: true, version };
  } catch (error) {
    onshapeDraftMethodLogger.error("Failed to create an Onshape Draft", {
      companyId,
      activeMethodId,
      version,
      error
    });
    return {
      ok: false,
      error:
        error instanceof Error && error.message
          ? error.message
          : "could not create a draft version"
    };
  }
}

/**
 * Copy this integration's line mappings onto the copied lines: ownership is
 * keyed on line id, and unmapped copies would read as manual and be duplicated.
 * Runs in the transaction that copied the lines, so it reads them there.
 */
async function carryLineOwnership(
  trx: KyselyTx,
  args: {
    sourceMethodId: string;
    targetMethodId: string;
    companyId: string;
    userId: string;
  }
): Promise<void> {
  const { sourceMethodId, targetMethodId, companyId, userId } = args;

  const mappings = await trx
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "externalId", "metadata", "lastSyncedAt"])
    .where("companyId", "=", companyId)
    .where("integration", "=", ONSHAPE_V2_INTEGRATION_ID)
    .where("entityType", "=", "methodMaterial")
    .where(sql<string>`"metadata"->>'makeMethodId'`, "=", sourceMethodId)
    .execute();
  if (mappings.length === 0) return;

  const lines = (makeMethodId: string) =>
    trx
      .selectFrom("methodMaterial")
      .select(["id", "itemId", "order", "quantity"])
      .where("makeMethodId", "=", makeMethodId)
      .where("companyId", "=", companyId)
      // A correction's materials are not BOM lines Onshape owns.
      .where("methodCorrectionId", "is", null)
      .execute();
  const [sourceLines, targetLines] = [
    await lines(sourceMethodId),
    await lines(targetMethodId)
  ];

  const paired = pairOwnedCopiedLines(
    sourceLines,
    targetLines,
    new Set(mappings.map((row) => row.entityId))
  );

  const inserts = [];
  for (const mapping of mappings) {
    const targetLineId = paired.get(mapping.entityId);
    // Unpaired: left unmapped, so it reads as manual and is kept, not duplicated.
    if (!targetLineId) continue;
    inserts.push({
      entityType: "methodMaterial",
      entityId: targetLineId,
      integration: ONSHAPE_V2_INTEGRATION_ID,
      externalId: mapping.externalId,
      metadata: {
        ...((mapping.metadata as Record<string, unknown> | null) ?? {}),
        makeMethodId: targetMethodId
      } as Json,
      lastSyncedAt: mapping.lastSyncedAt,
      companyId,
      createdBy: userId
    });
  }
  if (inserts.length === 0) return;

  await trx.insertInto("externalIntegrationMapping").values(inserts).execute();
}

type MethodMaterialInsert =
  Database["public"]["Tables"]["methodMaterial"]["Insert"];

export type OwnedMethodLine = {
  row: Omit<MethodMaterialInsert, "companyId" | "createdBy">;
  /** Ownership row metadata; `makeMethodId` names the line's method. */
  metadata: Record<string, unknown>;
};
const onshapePushLogger = getLogger("erp", "settings", "onshape", "push");

/**
 * Replace an item's Onshape link in one transaction: delete any row for this
 * item or this externalId, then insert. Both unique indexes need the deletes first.
 */
export async function swapItemMapping(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    itemId: string;
    externalId: string;
    metadata: Record<string, unknown>;
  }
): Promise<{ id: string; error: null } | { id: null; error: string }> {
  const { companyId, userId, itemId, externalId } = args;
  const now = datetime.timestamp();
  try {
    const inserted = await db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("externalIntegrationMapping")
        .where("companyId", "=", companyId)
        .where("integration", "=", ONSHAPE_V2_INTEGRATION_ID)
        .where("entityType", "=", "item")
        .where((eb) =>
          eb.or([
            eb("entityId", "=", itemId),
            eb("externalId", "=", externalId)
          ])
        )
        .execute();
      return trx
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "item",
          entityId: itemId,
          integration: ONSHAPE_V2_INTEGRATION_ID,
          externalId,
          metadata: args.metadata as Json,
          lastSyncedAt: now,
          companyId,
          createdBy: userId,
          updatedBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    });
    return { id: inserted.id, error: null };
  } catch (error) {
    onshapePushLogger.error("Failed to link an item to Onshape", {
      companyId,
      itemId,
      error
    });
    return {
      id: null,
      error: error instanceof Error ? error.message : "link failed"
    };
  }
}

/**
 * Insert BOM lines and their ownership rows in one transaction. A line without
 * its ownership row reads as manual, so the next push keeps it and adds a copy.
 */
export async function insertOwnedMethodLines(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    lines: OwnedMethodLine[];
  }
): Promise<
  { mappingIds: string[]; error: null } | { mappingIds: null; error: string }
> {
  const { companyId, userId, lines } = args;
  if (lines.length === 0) return { mappingIds: [], error: null };
  const now = datetime.timestamp();
  try {
    const mappingIds = await db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto("methodMaterial")
        .values(
          lines.map((line) => ({
            ...line.row,
            companyId,
            createdBy: userId,
            updatedBy: userId
          }))
        )
        .returning("id")
        .execute();
      // Mappings pair with lines by index (RETURNING follows VALUES order).
      if (inserted.length !== lines.length) {
        throw new Error(
          `wrote ${inserted.length} of ${lines.length} lines; nothing was kept`
        );
      }
      const mappings = await trx
        .insertInto("externalIntegrationMapping")
        .values(
          lines.map((line, index) => ({
            entityType: "methodMaterial",
            entityId: inserted[index]!.id,
            integration: ONSHAPE_V2_INTEGRATION_ID,
            metadata: line.metadata as Json,
            lastSyncedAt: now,
            companyId,
            createdBy: userId,
            updatedBy: userId
          }))
        )
        .returning("id")
        .execute();
      return mappings.map((mapping) => mapping.id);
    });
    return { mappingIds, error: null };
  } catch (error) {
    onshapePushLogger.error("Failed to write Onshape BOM lines", {
      companyId,
      count: lines.length,
      error
    });
    return {
      mappingIds: null,
      error: error instanceof Error ? error.message : "line insert failed"
    };
  }
}

/**
 * Take over a manual line in one transaction: set the Onshape-owned columns and
 * write its ownership row. Operation, scrap, tags and kit are kept.
 */
export async function claimManualMethodLine(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    lineId: string;
    update: {
      itemId: string;
      quantity: number;
      order: number;
      materialMakeMethodId: string | null;
    };
    metadata: Record<string, unknown>;
  }
): Promise<
  { mappingId: string; error: null } | { mappingId: null; error: string }
> {
  const { companyId, userId, lineId } = args;
  const now = datetime.timestamp();
  try {
    const mappingId = await db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("methodMaterial")
        .set({ ...args.update, updatedBy: userId, updatedAt: now })
        .where("id", "=", lineId)
        .where("companyId", "=", companyId)
        .returning("id")
        .executeTakeFirst();
      if (!updated) throw new Error("the line no longer exists");
      const mapping = await trx
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "methodMaterial",
          entityId: lineId,
          integration: ONSHAPE_V2_INTEGRATION_ID,
          metadata: args.metadata as Json,
          lastSyncedAt: now,
          companyId,
          createdBy: userId,
          updatedBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return mapping.id;
    });
    return { mappingId, error: null };
  } catch (error) {
    onshapePushLogger.error("Failed to take over a BOM line for Onshape", {
      companyId,
      lineId,
      error
    });
    return {
      mappingId: null,
      error: error instanceof Error ? error.message : "line takeover failed"
    };
  }
}

export type OpenReleaseNotice = {
  id: string;
  changeNoticeId: string;
  affectedCount: number;
};

/**
 * Revisions held by a change notice whose engineering is locked
 * (Implementation onward, or awaiting approval), by item id, with the reason.
 * Release clears `changeOrderId`, so a set one is a current hold.
 */
export async function loadLockedRevisions(
  client: SupabaseClient<Database>,
  companyId: string,
  itemIds: string[]
): Promise<
  { data: Map<string, string>; error: null } | { data: null; error: string }
> {
  const lockedByItemId = new Map<string, string>();
  if (itemIds.length === 0) return { data: lockedByItemId, error: null };
  const held = await selectInBatches(itemIds, (batch) =>
    client
      .from("makeMethod")
      .select("itemId, changeOrderId, changeOrder(changeOrderId)")
      .eq("companyId", companyId)
      .in("itemId", batch)
      .not("changeOrderId", "is", null)
  );
  if (held.error) return { data: null, error: held.error.message };
  const noticeIds = [
    ...new Set(
      held.data.flatMap((method) =>
        method.changeOrderId ? [method.changeOrderId] : []
      )
    )
  ];
  // One check per notice; a release's revisions share one or two.
  const lockByNoticeId = new Map(
    await Promise.all(
      noticeIds.map(
        async (changeNoticeId) =>
          [
            changeNoticeId,
            (
              await requireChangeNoticeEditable(client, {
                changeNoticeId,
                companyId,
                scope: "engineering"
              })
            )?.error.message ?? null
          ] as const
      )
    )
  );
  for (const method of held.data) {
    const lock = method.changeOrderId
      ? lockByNoticeId.get(method.changeOrderId)
      : null;
    if (!lock || lockedByItemId.has(method.itemId)) continue;
    const notice = method.changeOrder?.changeOrderId;
    lockedByItemId.set(
      method.itemId,
      notice ? `change notice ${notice}: ${lock}` : lock
    );
  }
  return { data: lockedByItemId, error: null };
}

/**
 * The notice an earlier push of this release made, while it still takes items:
 * a release spanning two documents is pushed once per document into one notice.
 * Fails closed: a read that fails is an error, never "no open notice", which
 * would open a second notice for the release.
 */
export async function findOpenReleaseNotice(
  client: SupabaseClient<Database>,
  companyId: string,
  releaseId: string
): Promise<
  | { data: OpenReleaseNotice | null; error: null }
  | { data: null; error: string }
> {
  const failed = (what: string, error: unknown) => {
    onshapePushLogger.error("Could not read a release's earlier push", {
      companyId,
      releaseId,
      read: what,
      error
    });
    return {
      data: null,
      error: `Carbon couldn't read this release's earlier ${what}`
    };
  };

  // Matched on the release id the link's metadata carries, not a LIKE on the
  // key: a synthetic release id holds a part number, which may contain % or _.
  const links = await client
    .from("externalIntegrationMapping")
    .select("entityId")
    .eq("companyId", companyId)
    .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
    .eq("entityType", "item")
    .like("externalId", "release:%")
    .eq("metadata->>releaseId", releaseId);
  if (links.error) return failed("links", links.error);
  if (!links.data?.length) return { data: null, error: null };

  const items = await selectInBatches(
    links.data.map((link) => link.entityId),
    (batch) =>
      client
        .from("item")
        .select("changeOrderId")
        .eq("companyId", companyId)
        .in("id", batch)
        .not("changeOrderId", "is", null)
  );
  if (items.error) return failed("items", items.error);
  const noticeIds = [
    ...new Set(
      items.data
        .map((item) => item.changeOrderId)
        .filter((id): id is string => !!id)
    )
  ];
  if (noticeIds.length === 0) return { data: null, error: null };

  const notices = await selectInBatches(noticeIds, (batch) =>
    client
      .from("changeOrder")
      .select(
        "id, changeOrderId, status, createdAt, changeOrderAffectedItem(id)"
      )
      .eq("companyId", companyId)
      .in("id", batch)
  );
  if (notices.error) return failed("change notices", notices.error);
  // Batches arrive in batch order: the oldest open notice wins.
  const editable = notices.data
    .filter((notice) => canEditChangeNoticeEngineering(notice.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  // A pending approval freezes the notice's engineering content; one can be
  // pending only at Engineering Complete. approvalRequest is service-role only.
  const awaitingIds = editable
    .filter((notice) => notice.status === "Engineering Complete")
    .map((notice) => notice.id);
  const awaiting = new Set<string>();
  if (awaitingIds.length > 0) {
    const pending = await selectInBatches(awaitingIds, (batch) =>
      getCarbonServiceRole()
        .from("approvalRequest")
        .select("documentId")
        .eq("companyId", companyId)
        .eq("documentType", "changeOrder")
        .eq("status", "Pending")
        .in("documentId", batch)
    );
    if (pending.error) return failed("change notice approvals", pending.error);
    for (const row of pending.data) awaiting.add(row.documentId);
  }
  const open = editable.find((notice) => !awaiting.has(notice.id));
  return {
    data: open
      ? {
          id: open.id,
          changeNoticeId: open.changeOrderId,
          affectedCount: open.changeOrderAffectedItem?.length ?? 0
        }
      : null,
    error: null
  };
}

/**
 * Stage a created item under a change notice as `createChangeNoticeDraftMethod`
 * does: item inactive, item and Draft method stamped, one affected-item row.
 */
export async function stageChangeNoticeItem(
  db: Kysely<KyselyDatabase>,
  args: {
    /** `changeOrder.id`, not its readable id. */
    changeOrderId: string;
    companyId: string;
    userId: string;
    itemId: string;
    /** The revision this one replaces; null for a New Part. */
    baseItemId: string | null;
    sortOrder: number;
  }
): Promise<{ error: string | null }> {
  const { changeOrderId, companyId, userId, itemId, baseItemId } = args;
  const now = datetime.timestamp();
  try {
    await db.transaction().execute(async (trx) => {
      const draft = await trx
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", itemId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Draft")
        .orderBy("version", "desc")
        .executeTakeFirst();
      // Release refuses an affected item with no Draft to activate.
      if (!draft) throw new Error("the item has no Draft make method");
      const base = baseItemId
        ? await trx
            .selectFrom("activeMakeMethods")
            .select("id")
            .where("itemId", "=", baseItemId)
            .where("companyId", "=", companyId)
            .executeTakeFirst()
        : undefined;

      await trx
        .updateTable("item")
        .set({
          active: false,
          changeOrderId,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", itemId)
        .where("companyId", "=", companyId)
        .execute();
      await trx
        .updateTable("makeMethod")
        .set({ changeOrderId, updatedBy: userId, updatedAt: now })
        .where("id", "=", draft.id)
        .where("companyId", "=", companyId)
        .execute();
      await trx
        .insertInto("changeOrderAffectedItem")
        .values({
          changeOrderId,
          itemId: baseItemId ?? itemId,
          changeType: baseItemId ? "Revision" : "New Part",
          sortOrder: args.sortOrder,
          draftMakeMethodId: draft.id,
          baseMakeMethodId: base?.id ?? null,
          newItemId: itemId,
          companyId,
          createdBy: userId
        })
        .execute();
    });
    return { error: null };
  } catch (error) {
    onshapePushLogger.error("Failed to stage an item under a change notice", {
      companyId,
      changeOrderId,
      itemId,
      error
    });
    return {
      error: error instanceof Error ? error.message : "staging failed"
    };
  }
}

type ItemEnums = Database["public"]["Enums"];

/** Item field values a push writes; an absent key is not written. */
export type ItemFieldWrite = {
  replenishmentSystem?: ItemEnums["itemReplenishmentSystem"];
  defaultMethodType?: ItemEnums["methodType"];
  sourcingType?: ItemEnums["sourcingType"];
  itemTrackingType?: ItemEnums["itemTrackingType"];
  unitOfMeasureCode?: string;
  mpn?: string | null;
};

type WriterContext = {
  client: SupabaseClient<Database>;
  db: Kysely<KyselyDatabase>;
  itemId: string;
  companyId: string;
  userId: string;
};

export async function updateItemColumns(
  client: SupabaseClient<Database>,
  args: {
    itemId: string;
    companyId: string;
    userId: string;
    values: Pick<ItemFieldWrite, "mpn" | "unitOfMeasureCode">;
  }
) {
  return client
    .from("item")
    .update({
      ...(args.values.mpn !== undefined ? { mpn: args.values.mpn } : {}),
      ...(args.values.unitOfMeasureCode !== undefined
        ? { unitOfMeasureCode: args.values.unitOfMeasureCode }
        : {}),
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", args.itemId)
    .eq("companyId", args.companyId);
}

/**
 * One writer per `StandardFieldWriter` key. Each writes as the item page does,
 * so the cascades onto Draft method lines and open documents follow.
 */
const STANDARD_FIELD_WRITERS: Record<
  StandardFieldWriter,
  (ctx: WriterContext, write: ItemFieldWrite) => Promise<string | null>
> = {
  itemMethod: async (ctx, write) => {
    const { replenishmentSystem, defaultMethodType, sourcingType } = write;
    await updateItemMethodAndSourcing(ctx.db, {
      itemIds: [ctx.itemId],
      companyId: ctx.companyId,
      userId: ctx.userId,
      itemUpdate: { replenishmentSystem, defaultMethodType, sourcingType },
      cascade: {
        ...(defaultMethodType !== undefined
          ? { methodType: defaultMethodType }
          : {}),
        ...(sourcingType !== undefined ? { sourcingType } : {})
      }
    });
    return null;
  },
  itemTracking: async (ctx, write) => {
    if (write.itemTrackingType === undefined) return null;
    const updated = await ctx.client
      .from("item")
      .update({
        itemTrackingType: write.itemTrackingType,
        updatedBy: ctx.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", ctx.itemId)
      .eq("companyId", ctx.companyId);
    // The database gives the new flags to the open documents in the same
    // statement (`sync_item_tracking_type_change`), or refuses the change.
    return updated.error ? updated.error.message : null;
  },
  itemColumn: async (ctx, write) => {
    const updated = await updateItemColumns(ctx.client, {
      itemId: ctx.itemId,
      companyId: ctx.companyId,
      userId: ctx.userId,
      values: write
    });
    return updated.error ? updated.error.message : null;
  }
};

const WRITER_ORDER: StandardFieldWriter[] = [
  "itemMethod",
  "itemTracking",
  "itemColumn"
];

/** Values must be final: this applies no interlock. Returns an error message, or null. */
export async function applyItemFieldWrites(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    itemId: string;
    companyId: string;
    userId: string;
    changed: ItemFieldWrite;
  }
): Promise<string | null> {
  const { itemId, companyId, userId } = args;
  const ctx: WriterContext = { client, db, itemId, companyId, userId };
  try {
    for (const writer of WRITER_ORDER) {
      const write: ItemFieldWrite = {};
      for (const [field, value] of Object.entries(args.changed)) {
        if (value === undefined) continue;
        if (standardField(field)?.writer !== writer) continue;
        (write as Record<string, unknown>)[field] = value;
      }
      if (Object.keys(write).length === 0) continue;
      const error = await STANDARD_FIELD_WRITERS[writer](ctx, write);
      if (error) return error;
    }
    return null;
  } catch (error) {
    onshapePushLogger.error("Failed to write item fields from Onshape", {
      companyId,
      itemId,
      error
    });
    return error instanceof Error ? error.message : "Failed to update the item";
  }
}

/**
 * Write to an item the push did not create: the "everyPush" descriptions, then
 * the plan's target with the reviewer's edits on top. Returns the fields after
 * the write, which a BOM line written later copies its method and unit from.
 */
export async function applyExistingItemFields(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    itemId: string;
    companyId: string;
    userId: string;
    current: ItemFieldSnapshot | null | undefined;
    target?: ItemFieldSnapshot;
    edit?: ItemEdit;
    descriptions?: OwnedFieldChange[];
  }
): Promise<{ values: ItemFieldSnapshot | null; error: string | null }> {
  const { itemId, companyId, userId } = args;
  const merged = args.current
    ? mergeExistingItemEdits(args.current, args.edit, args.target)
    : null;
  if (merged && !merged.ok) {
    return { values: null, error: merged.errors.join("; ") };
  }

  const text: { name?: string; description?: string } = {};
  for (const change of args.descriptions ?? []) {
    if (change.to !== null) text[change.field] = change.to;
  }
  if (Object.keys(text).length > 0) {
    const updated = await client
      .from("item")
      .update({ ...text, updatedBy: userId, updatedAt: datetime.timestamp() })
      .eq("id", itemId)
      .eq("companyId", companyId);
    if (updated.error) {
      return { values: null, error: updated.error.message };
    }
  }

  if (merged?.ok && Object.keys(merged.changed).length > 0) {
    const error = await applyItemFieldWrites(client, db, {
      itemId,
      companyId,
      userId,
      changed: merged.changed
    });
    if (error) return { values: null, error };
  }
  return { values: merged?.ok ? merged.values : null, error: null };
}
const onshapeOauthLogger = getLogger("erp", "settings", "onshape", "oauth");

/** Absolute integrations-page URL on this request's origin. */
function integrationsUrl(request: Request) {
  const requestUrl = new URL(request.url);

  if (!VERCEL_URL || VERCEL_URL.includes("localhost")) {
    requestUrl.protocol = "http";
  }

  return `${requestUrl.origin}${path.to.integrations}`;
}

/**
 * The companies this user can move the Onshape panel to. Service role: the
 * connection's SELECT needs settings view, which a parts-only user lacks.
 */
export async function getOnshapePanelCompanies(
  client: SupabaseClient<Database>,
  userId: string,
  currentCompanyId: string
) {
  const memberships = await client
    .from("companies")
    .select("id, name, companyGroupId, role")
    .eq("userId", userId)
    .order("name");
  if (memberships.error) {
    return { data: null, error: memberships.error };
  }

  const serviceRole = getCarbonServiceRole();
  const connected = await selectInBatches(
    memberships.data.flatMap(({ id }) => (id ? [id] : [])),
    (batch) =>
      serviceRole
        .from("companyIntegration")
        .select("companyId")
        .in("id", [...ONSHAPE_PANEL_INTEGRATION_IDS])
        .eq("active", true)
        .in("companyId", batch),
    { orderBy: "companyId" }
  );
  if (connected.error) {
    return { data: null, error: connected.error };
  }

  return {
    data: panelCompanyChoices(
      memberships.data,
      new Set(connected.data.map(({ companyId }) => companyId)),
      currentCompanyId
    ),
    error: null
  };
}

/**
 * The app shell's MFA and ITAR gates for one company: the panel skips the
 * shell, so its sign-in and company switch apply them here. A failed read
 * answers `unavailable`, never `open`.
 */
export async function getOnshapePanelAccountGate(
  client: SupabaseClient<Database>,
  account: {
    companyId: string;
    userId: string;
    email: string;
    ssoProviderId?: string;
  }
): Promise<"open" | "setup-required" | "unavailable"> {
  const { companyId, userId, email, ssoProviderId } = account;
  const [companySettings, itar] = await Promise.all([
    getCompanySettings(client, companyId),
    CONTROLLED_ENVIRONMENT
      ? getItarCertificationStatus(client, companyId, userId)
      : Promise.resolve({ entityCertified: true, userCertified: true })
  ]);
  if (companySettings.error) return "unavailable";

  const itarBlocked =
    CONTROLLED_ENVIRONMENT &&
    ((requiresItarEntityCertification(email) && !itar.entityCertified) ||
      !itar.userCertified);
  const mfaRequired =
    (CONTROLLED_ENVIRONMENT || companySettings.data?.requireMfa === true) &&
    !ssoProviderId;
  return itarBlocked ||
    (mfaRequired && !(await userHasVerifiedTotpFactor(userId)))
    ? "setup-required"
    : "open";
}

/**
 * The OAuth callback for every Onshape grant (`onshape`, `onshape-government`,
 * `onshape-v2`); `loadOnshapeOAuthConfig` picks the client. Onshape redirects
 * the browser here, in the install popup or the whole tab, so the outcome
 * renders through `oauthPopupResponse`. Only an error code crosses;
 * `integrationErrors` owns the copy.
 */
export async function completeOnshapeAuthorization({
  request,
  integrationId,
  userId,
  companyId
}: {
  request: Request;
  integrationId: OnshapeOAuthIntegrationId;
  userId: string;
  companyId: string;
}) {
  const url = new URL(request.url);
  const searchParams = Object.fromEntries(url.searchParams.entries());

  // The state must be the one issued to THIS browser for this user, company and
  // integration. Without the check anyone could send a victim a callback URL
  // carrying the attacker's own Onshape code, linking the victim's company to
  // the attacker's Onshape account. Single-use: consumed whether it matches or
  // not.
  const consumedState = await consumeOAuthState(
    request,
    url.searchParams.get("state") ?? "",
    { integrationId, userId, companyId }
  );

  // Every Onshape integration declares the same codes, each with its copy.
  const connectionFailed = (
    reason: IntegrationErrorCode<OnshapeOAuthIntegrationId>
  ) =>
    withCookie(
      oauthPopupResponse(
        { integration: integrationId, ok: false, error: reason },
        `${integrationsUrl(request)}${integrationErrorSearch<OnshapeOAuthIntegrationId>(integrationId, reason)}`
      ),
      consumedState.cookie
    );

  if (!consumedState.valid) {
    onshapeOauthLogger.error("Invalid Onshape OAuth state", {
      integrationId,
      companyId
    });
    return connectionFailed("invalid-state");
  }

  // Onshape reports a refused authorization by redirecting here with `error`
  // (and usually `error_description`) in place of `code`. `invalid_scope`
  // means the OAuth application isn't granted a scope we asked for — in
  // practice `OAuth2Write` ("Application can write to your documents"), so the
  // UI can name the exact fix instead of echoing Onshape's wording.
  if (searchParams.error) {
    onshapeOauthLogger.error("Onshape authorization refused", {
      integrationId,
      error: searchParams.error,
      errorDescription: searchParams.error_description
    });
    return connectionFailed(
      searchParams.error === "invalid_scope" ? "write-permission" : "denied"
    );
  }

  const authResponse = oAuthCallbackSchema.safeParse(searchParams);
  if (!authResponse.success) {
    // Log the parameter names (never the values — `code` is a live credential).
    onshapeOauthLogger.error("Invalid Onshape auth response", {
      integrationId,
      params: Object.keys(searchParams)
    });
    return connectionFailed("invalid-response");
  }

  const serviceRole = getCarbonServiceRole();

  // A company holds one Onshape sync connection and one panel connection at a
  // time; two would leave every background job (or the panel) guessing which
  // tenant to talk to.
  if (
    await getConflictingOnshapeConnection(serviceRole, companyId, integrationId)
  ) {
    return connectionFailed("connection-conflict");
  }

  const oauth = await loadOnshapeOAuthConfig(companyId, integrationId);
  if (!oauth) return connectionFailed("not-configured");

  try {
    let tokenData: Awaited<ReturnType<typeof exchangeOnshapeAuthorizationCode>>;
    try {
      tokenData = await exchangeOnshapeAuthorizationCode(
        oauth,
        authResponse.data.code
      );
    } catch (error) {
      onshapeOauthLogger.error("Onshape token exchange failed", {
        integrationId,
        error
      });
      return connectionFailed("token-exchange");
    }

    if (!tokenData.access_token) {
      onshapeOauthLogger.error("Onshape token response had no access token", {
        integrationId
      });
      return connectionFailed("token-exchange");
    }

    // The scope actually granted by this authorization. Onshape returns it on
    // the token response; fall back to what we requested. A token minted
    // without write can't export assets or manage the release webhook, and a
    // refresh can't widen it, so the grant patch turns asset sync off. The
    // patch writes only the grant's keys, so settings survive a reconnect.
    const scope = tokenData.scope ?? ONSHAPE_OAUTH_SCOPES.join(" ");
    let saved: Awaited<ReturnType<typeof patchOnshapeOAuthGrant>>;
    try {
      saved = await patchOnshapeOAuthGrant(
        serviceRole,
        companyId,
        integrationId,
        {
          accessToken: tokenData.access_token,
          refreshToken: tokenData.refresh_token,
          expiresAt: parseAbsolute(datetime.timestamp(), "UTC")
            .add({ seconds: tokenData.expires_in ?? 3600 })
            .toAbsoluteString(),
          scope,
          baseUrl: oauth.baseUrl,
          canWrite: onshapeConnectionHasWriteScope({ scope }),
          updatedBy: userId
        }
      );
    } catch (error) {
      onshapeOauthLogger.error("Failed to save Onshape integration", {
        integrationId,
        error
      });
      return connectionFailed("save-failed");
    }
    await clearCompanyIntegrationCache(companyId);
    const metadata = (saved.metadata ?? {}) as Record<string, unknown>;

    // A Government connection is configured BEFORE it is authorized, so asset
    // sync may already be on: subscribe to releases now that there is a token.
    // Best-effort — the settings save retries it and reports a failure there.
    if (metadata.assetSyncEnabled === true) {
      const webhook = await ensureOnshapeReleaseWebhook(companyId, true);
      if (!webhook.ok) {
        onshapeOauthLogger.error(
          "Onshape release webhook registration failed",
          {
            integrationId,
            error: webhook.error
          }
        );
      }
    }

    return withCookie(
      oauthPopupResponse(
        { integration: integrationId, ok: true },
        integrationsUrl(request)
      ),
      consumedState.cookie
    );
  } catch (error) {
    onshapeOauthLogger.error("Onshape OAuth Error", { integrationId, error });
    return connectionFailed("unexpected");
  }
}

/** Sets the OAuth state cookie a consume rewrote on the reply that ends the flow. */
export function withCookie(response: Response, cookie: string) {
  response.headers.append("Set-Cookie", cookie);
  return response;
}

/**
 * What an Onshape panel operation answers. The panel reads the HTTP status
 * and the JSON body (`error`, `fieldErrors`, `code`), so its route sends both
 * as given (`panelResponse`).
 */
export type PanelReply = { status: number; body: unknown };

export function panelReply(
  body: unknown,
  init?: { status?: number; headers?: HeadersInit }
): PanelReply {
  return { status: init?.status ?? 200, body };
}
const itemEditSchema = z.object({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  replenishmentSystem: z.string().optional(),
  defaultMethodType: z.string().optional(),
  itemTrackingType: z.string().optional(),
  unitOfMeasureCode: z.string().optional()
});

export const onshapePartPushInput = z.object({
  planId: z.string().min(1),
  selected: z.array(z.string().min(1)).min(1).max(50),
  edits: z.record(z.string(), itemEditSchema).default({})
});

type ApplyResult = {
  partId: string;
  action: "created" | "adopted" | "updated" | "unchanged" | "skipped" | "error";
  itemId?: string;
  readableId?: string;
  message?: string;
};

/** Apply a reviewed part plan: create or adopt items, link them, queue model exports. */
export async function pushOnshapePart(
  ctx: ServiceContext,
  input: z.infer<typeof onshapePartPushInput>
): Promise<PanelReply> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const { planId } = input;
  const selected = [...new Set(input.selected)];
  const edits = input.edits as Record<string, ItemEdit>;

  const stored = await peekPanelPlan(planId, { companyId, userId });
  if (!stored) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }
  if (stored.plan.kind !== "part") {
    return panelReply(
      { error: "This review is not a part push" },
      { status: 400 }
    );
  }
  const plan: PartPlan = stored.plan;
  const { documentId, wv, wvId, elementId, options } = plan;
  const configuration = plan.configuration ?? null;

  const rowByPartId = new Map(plan.rows.map((row) => [row.partId, row]));
  const selectedRows = selected
    .map((partId) => rowByPartId.get(partId))
    .filter((row): row is PartPlanRow => !!row);

  const merged = mergeEditsForCreates(
    selectedRows
      .filter((row) => row.action === "create" && row.partNumber)
      .map((row) => ({ key: row.partId, proposed: proposedFor(row, plan) })),
    edits,
    options
  );
  const fieldErrors = merged.errors;
  if (fieldErrors.length > 0) {
    return panelReply(
      { error: "Some edits are not valid", fieldErrors },
      { status: 422 }
    );
  }

  if (!(await takePanelPlan(planId, { companyId, userId }))) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }

  // A create whose number now exists adopts it: `upsertPart` reads its new id
  // back by readableId and could get another revision.
  const partNumbers = [
    ...new Set(
      selectedRows
        .map((row) => row.partNumber)
        .filter((number): number is string => !!number)
    )
  ];
  const targetItemIds = [
    ...new Set(
      selectedRows
        .filter((row) => row.action === "adopt" || row.action === "update")
        .map((row) => row.itemId)
        .filter((id): id is string => !!id)
    )
  ];
  const [byNumber, byId] = await Promise.all([
    selectInBatches(partNumbers, (batch) =>
      client
        .from("item")
        .select("id, readableId, revision, active, name, type")
        .eq("companyId", companyId)
        .in("readableId", batch)
        .order("revision")
    ),
    selectInBatches(targetItemIds, (batch) =>
      client
        .from("item")
        .select("id, readableId, revision, active, name, type")
        .eq("companyId", companyId)
        .in("id", batch)
    )
  ]);
  if (byNumber.error || byId.error) {
    return panelReply(
      { error: "Failed to read Carbon items" },
      { status: 500 }
    );
  }
  const rowsByReadableId = new Map<string, PlanItemRow[]>();
  for (const item of (byNumber.data ?? []) as PlanItemRow[]) {
    const list = rowsByReadableId.get(item.readableId) ?? [];
    list.push(item);
    rowsByReadableId.set(item.readableId, list);
  }
  const itemById = new Map(
    ((byId.data ?? []) as PlanItemRow[]).map((item) => [item.id, item])
  );

  const serviceRole = getCarbonServiceRole();
  const db = ctx.asSystem.pg;

  const resolveTarget = (row: PartPlanRow): PlanItemRow | undefined => {
    let target: PlanItemRow | undefined;
    if (row.action === "adopt" || row.action === "update") {
      target = row.itemId ? itemById.get(row.itemId) : undefined;
    }
    if (!target && row.partNumber) {
      target = pickAdoptTarget(
        rowsByReadableId.get(row.partNumber) ?? [],
        row.revision
      );
    }
    return target;
  };

  // `part.id` is the readableId, shared across revisions. Kept current as the
  // loop writes, so a later row cannot clobber a create.
  const partCustomFieldsByReadableId = new Map<string, unknown>();
  const ownedReadableIds = [
    ...new Set(
      selectedRows.flatMap((row) => {
        if (existingCustomFieldValues(row) === null) return [];
        const ids: string[] = [];
        if (row.partNumber) ids.push(row.partNumber);
        const target = row.itemId ? itemById.get(row.itemId) : undefined;
        if (target) ids.push(target.readableId);
        return ids;
      })
    )
  ];
  const partRows = await selectInBatches(ownedReadableIds, (batch) =>
    client
      .from("part")
      .select("id, customFields")
      .eq("companyId", companyId)
      .in("id", batch)
  );
  if (partRows.error) {
    return panelReply(
      { error: "Failed to read Carbon parts" },
      { status: 500 }
    );
  }
  for (const partRow of partRows.data) {
    partCustomFieldsByReadableId.set(partRow.id, partRow.customFields);
  }

  const results: ApplyResult[] = [];

  for (const partId of selected) {
    const row = rowByPartId.get(partId);
    if (!row) {
      results.push({
        partId,
        action: "error",
        message: "Part is not in this review"
      });
      continue;
    }

    if (row.action === "skip-no-part-number") {
      results.push({
        partId,
        action: "skipped",
        message: "Set a part number in Onshape first"
      });
      continue;
    }

    if (row.action === "released") {
      results.push({
        partId,
        action: "skipped",
        message: `Released in Onshape as Rev ${row.item?.revision ?? "?"}: changes come through a release`
      });
      continue;
    }

    if (row.action === "unchanged") {
      // A reviewer edit is still written; no link re-stamp, no export.
      if (row.itemId && edits[partId]) {
        const applied = await applyExistingItemFields(client, db, {
          itemId: row.itemId,
          companyId,
          userId,
          current: row.current,
          edit: edits[partId]
        });
        if (applied.error) {
          results.push({ partId, action: "error", message: applied.error });
          continue;
        }
        results.push({
          partId,
          action: "updated",
          itemId: row.itemId,
          readableId: row.item?.readableId
        });
        continue;
      }
      results.push({
        partId,
        action: "unchanged",
        itemId: row.itemId ?? undefined,
        readableId: row.item?.readableId
      });
      continue;
    }

    const target = resolveTarget(row);
    const resolved: "create" | "adopt" | "update" = target
      ? row.action === "update" && target.id === row.itemId
        ? "update"
        : "adopt"
      : "create";

    let itemId: string;
    let readableId: string;
    if (resolved === "create") {
      const item = merged.items.get(row.partId) ?? proposedFor(row, plan);
      const fieldValues = planCustomFieldValues(row);
      const created = await upsertPart(client, {
        id: item.readableId,
        name: item.name,
        description: item.description ?? undefined,
        revision: item.revision,
        replenishmentSystem: item.replenishmentSystem,
        defaultMethodType: item.defaultMethodType,
        itemTrackingType: item.itemTrackingType,
        unitOfMeasureCode: item.unitOfMeasureCode,
        companyId,
        createdBy: userId,
        ...(Object.keys(fieldValues).length > 0 && {
          customFields: fieldValues
        })
        // partValidator carries many optional form-only fields the panel never sets
      } as any);
      if (created.error || !created.data) {
        results.push({
          partId,
          action: "error",
          message: created.error?.message ?? "Failed to create the item"
        });
        continue;
      }
      itemId = created.data.id as string;
      readableId = item.readableId;
      const extras = createdItemExtras(item);
      if (Object.keys(extras).length > 0) {
        const error = await applyItemFieldWrites(client, db, {
          itemId,
          companyId,
          userId,
          changed: extras
        });
        if (error) {
          results.push({
            partId,
            action: "error",
            itemId,
            readableId,
            message: `Item created, but its mapped fields were not written (${error})`
          });
          continue;
        }
      }
      // A later row with the same number adopts this item, not a second create.
      rowsByReadableId.set(readableId, [
        ...(rowsByReadableId.get(readableId) ?? []),
        {
          id: itemId,
          readableId,
          revision: item.revision,
          name: item.name,
          type: "Part"
        }
      ]);
      if (Object.keys(fieldValues).length > 0) {
        partCustomFieldsByReadableId.set(readableId, fieldValues);
      }
    } else {
      itemId = (target as PlanItemRow).id;
      readableId = (target as PlanItemRow).readableId;
      const applied = await applyExistingItemFields(client, db, {
        itemId,
        companyId,
        userId,
        current: row.current,
        target: row.target,
        edit: edits[partId],
        descriptions: row.changes
      });
      if (applied.error) {
        results.push({ partId, action: "error", message: applied.error });
        continue;
      }
      const owned = existingCustomFieldValues(row);
      if (owned) {
        const mergedFields = mergeCustomFieldValues(
          partCustomFieldsByReadableId.get(readableId),
          owned.values,
          owned.fieldIds
        );
        const partUpdate = await client
          .from("part")
          .update({
            customFields: mergedFields as Json,
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
          .eq("id", readableId)
          .eq("companyId", companyId);
        if (partUpdate.error) {
          results.push({
            partId,
            action: "error",
            message: partUpdate.error.message
          });
          continue;
        }
        partCustomFieldsByReadableId.set(readableId, mergedFields);
      }
    }

    const externalId = externalIdForPart(
      documentId,
      elementId,
      partId,
      configuration
    );
    const now = datetime.timestamp();
    const linked = await swapItemMapping(db, {
      companyId,
      userId,
      itemId,
      externalId,
      metadata: {
        documentId,
        elementId,
        partId,
        configuration,
        wv,
        wvId,
        // A later plan's only "unchanged" signal.
        microversionId: row.microversionId,
        partNumber: row.partNumber,
        name: row.name,
        revision: row.revision,
        pushedBy: userId,
        pushedAt: now,
        planId
      }
    });
    if (linked.error !== null) {
      results.push({
        partId,
        action: "error",
        message: "Item saved but the Onshape link failed; push again"
      });
      continue;
    }

    if (row.cadUnchanged && resolved === "update") {
      results.push({ partId, action: "updated", itemId, readableId });
      continue;
    }

    try {
      await trigger(
        "onshape-panel-sync",
        {
          companyId,
          userId,
          itemId,
          documentId,
          wvm: wv,
          wvmId: wvId,
          elementId,
          elementKind: "partstudio",
          partId,
          ...(configuration ? { configuration } : {}),
          ...(wv === "w" && row.microversionId
            ? { microversionId: row.microversionId }
            : {}),
          assetBaseName: row.partNumber ?? row.name
        },
        { id: `${planId}:${itemId}:${elementId}` }
      );
    } catch (error) {
      // Unlink so the next plan does not read "unchanged" and skip the export.
      // By id, not externalId: a concurrent push may have replaced the row.
      const rolledBack = await serviceRole
        .from("externalIntegrationMapping")
        .delete()
        .eq("companyId", companyId)
        .eq("id", linked.id);
      results.push({
        partId,
        action: "error",
        itemId,
        readableId,
        message: rolledBack.error
          ? `Item saved but the model export could not be queued, and the Onshape link could not be rolled back (${rolledBack.error.message}); detach this item before pushing again`
          : `Item saved but the model export could not be queued; push again (${
              error instanceof Error ? error.message : "event send failed"
            })`
      });
      continue;
    }

    results.push({
      partId,
      action:
        resolved === "create"
          ? "created"
          : resolved === "adopt"
            ? "adopted"
            : "updated",
      itemId,
      readableId
    });
  }

  return panelReply(
    { results },
    {
      headers: { "Cache-Control": "no-store" }
    }
  );
}

/** The plan's proposal, or one built from the row when the target vanished. */
function proposedFor(row: PartPlanRow, plan: PartPlan): ProposedItem {
  if (row.proposed) return row.proposed;
  return proposeItem(
    {
      partNumber: row.partNumber as string,
      name: row.name,
      description: row.description,
      revision: row.revision
    },
    plan.options
  );
}

function planCustomFieldValues(
  row: PartPlanRow
): Record<string, string | number | boolean | null> {
  return mappedFieldValues(row.customFields ?? [], true).values;
}

/** The "everyPush" values an adopt or update writes; a null value deletes the key. */
function existingCustomFieldValues(row: PartPlanRow): {
  values: Record<string, string | number | boolean | null>;
  fieldIds: Set<string>;
} | null {
  if (row.action === "create") return null;
  const mapped = mappedFieldValues(row.customFields ?? [], false);
  return mapped.fieldIds.size > 0 ? mapped : null;
}
// Shape only: `mergeItemEdits` validates values, so a bad one is a 422 naming the row.

export const onshapeAssemblyPushInput = z.object({
  planId: z.string().min(1),
  edits: z.record(z.string(), itemEditSchema).default({}),
  excluded: z.array(z.string().min(1)).default([]),
  /** Part numbers whose STEP model the reviewer picked. */
  modelRows: z.array(z.string().min(1)).default([]),
  /** Part numbers whose drawings the reviewer picked. */
  drawingRows: z.array(z.string().min(1)).default([])
});

type AssemblyPushSummary = {
  assemblyItemId: string | null;
  itemsCreated: number;
  itemsReused: number;
  linesWritten: number;
  linesUnchanged: number;
  /** Manual lines now following Onshape; also counted in `linesWritten`. */
  linesTakenOver: number;
  descriptionsUpdated: number;
  /** Reused items whose mapped fields this push wrote. */
  fieldsUpdated: number;
  methodsTouched: number;
  /** Parent part numbers whose BOM went into a new Draft. */
  draftVersionsCreated: string[];
  modelsQueued: number;
  drawingsQueued: number;
  /** Picked rows whose item did not end up linked to the row's source. */
  assetsSkipped: number;
  /** Queued files current at review; the export skips those still current. */
  modelsCurrent: number;
  drawingsCurrent: number;
  /** The assembly's own model, when queued; "current" as of the review. */
  rootModel?: "exporting" | "current";
  skipped: string[];
  errors: string[];
};

type AssemblyPushItemRow = {
  id: string;
  readableId: string;
  revision: string | null;
  /** Absent on an item this push created (Design). */
  revisionStatus?: Database["public"]["Enums"]["itemRevisionStatus"] | null;
  active?: boolean | null;
  type: string | null;
  defaultMethodType: string | null;
  sourcingType: string | null;
  unitOfMeasureCode: string | null;
};

/** Apply a reviewed assembly plan: items, BOM lines per method, links, model export. */
export async function pushOnshapeAssembly(
  ctx: ServiceContext,
  input: z.infer<typeof onshapeAssemblyPushInput>
): Promise<PanelReply> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const { planId } = input;
  const edits = input.edits as Record<string, ItemEdit>;
  const excluded = new Set(input.excluded);

  // Peek, not take: a 422 on the edits leaves the plan for a retry.
  const stored = await peekPanelPlan(planId, { companyId, userId });
  if (!stored) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }
  if (stored.plan.kind !== "assembly") {
    return panelReply(
      { error: "This review is not an assembly push" },
      { status: 400 }
    );
  }
  const plan = stored.plan;
  const { documentId, wv, wvId, elementId, root, options } = plan;
  const configuration = plan.configuration ?? null;

  if (excluded.has(root.partNumber)) {
    return panelReply(
      { error: "The assembly itself cannot be excluded" },
      { status: 400 }
    );
  }

  const creates: Array<{ key: string; proposed: ProposedItem }> = [];
  if (root.action === "create" && root.proposed) {
    creates.push({ key: root.partNumber, proposed: root.proposed });
  }
  for (const item of plan.items) {
    if (
      item.action === "create" &&
      item.proposed &&
      !excluded.has(item.partNumber)
    ) {
      creates.push({ key: item.partNumber, proposed: item.proposed });
    }
  }
  const merged = mergeEditsForCreates(creates, edits, options);
  if (merged.errors.length > 0) {
    return panelReply(
      { error: "Some edits are not valid", fieldErrors: merged.errors },
      { status: 422 }
    );
  }

  if (!(await takePanelPlan(planId, { companyId, userId }))) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }

  const summary: AssemblyPushSummary = {
    assemblyItemId: null,
    itemsCreated: 0,
    itemsReused: 0,
    linesWritten: 0,
    linesUnchanged: 0,
    linesTakenOver: 0,
    descriptionsUpdated: 0,
    fieldsUpdated: 0,
    methodsTouched: 0,
    draftVersionsCreated: [],
    modelsQueued: 0,
    drawingsQueued: 0,
    assetsSkipped: 0,
    modelsCurrent: 0,
    drawingsCurrent: 0,
    skipped: [...plan.skipped],
    errors: []
  };
  for (const item of plan.items) {
    if (excluded.has(item.partNumber)) {
      summary.skipped.push(`${item.partNumber}: excluded`);
    }
  }

  const includedItems = plan.items.filter(
    (item) => !excluded.has(item.partNumber)
  );
  const partNumbers = [
    ...new Set([root.partNumber, ...includedItems.map((i) => i.partNumber)])
  ];
  const existing = await selectInBatches(partNumbers, (batch) =>
    client
      .from("item")
      .select(
        "id, readableId, revision, revisionStatus, active, type, defaultMethodType, sourcingType, unitOfMeasureCode"
      )
      .eq("companyId", companyId)
      .in("readableId", batch)
      .order("revision")
  );
  if (existing.error) {
    return panelReply(
      { error: "Failed to read Carbon items" },
      { status: 500 }
    );
  }
  const rowsByReadableId = new Map<string, AssemblyPushItemRow[]>();
  for (const row of (existing.data ?? []) as AssemblyPushItemRow[]) {
    const list = rowsByReadableId.get(row.readableId) ?? [];
    list.push(row);
    rowsByReadableId.set(row.readableId, list);
  }

  // A reuse whose row vanished becomes a create, described from the BOM row.
  const allNodes = flattenNodes(plan.nodes);
  const nodeByPartNumber = new Map<string, OnshapeBomNode>();
  for (const node of allNodes) {
    if (node.partNumber && !nodeByPartNumber.has(node.partNumber)) {
      nodeByPartNumber.set(node.partNumber, node);
    }
  }

  const itemByReadableId = new Map<string, AssemblyPushItemRow>();
  const fallbackUnit = defaultUnitOfMeasureCode(options);

  const serviceRole = getCarbonServiceRole();
  const db = ctx.asSystem.pg;

  type PlannedItem = MappedRowPlan & {
    itemId: string | null;
    current?: ItemFieldSnapshot | null;
    changes?: OwnedFieldChange[];
  };

  const customFieldReadIds = [root, ...includedItems]
    .filter(
      (row) =>
        row.action === "reuse" &&
        mappedFieldValues(row.customFields ?? [], false).fieldIds.size > 0
    )
    .map((row) => row.partNumber);
  const heldParts = await selectInBatches(customFieldReadIds, (batch) =>
    client
      .from("part")
      .select("id, customFields")
      .eq("companyId", companyId)
      .in("id", batch)
  );
  if (heldParts.error) {
    return panelReply(
      { error: "Failed to read Carbon parts" },
      { status: 500 }
    );
  }
  const heldCustomFields = new Map<string, unknown>(
    (heldParts.data ?? []).map((part) => [part.id, part.customFields])
  );

  const ensureItem = async (
    partNumber: string,
    planned: PlannedItem,
    propose: () => ProposedItem
  ): Promise<AssemblyPushItemRow | null> => {
    const rows = rowsByReadableId.get(partNumber) ?? [];
    const found =
      rows.find((row) => row.id === planned.itemId) ??
      pickReuseRow(rows) ??
      null;
    if (found) {
      summary.itemsReused += 1;
      if (planned.itemId === null) {
        summary.skipped.push(
          `${partNumber}: added to Carbon since the review; reused as is`
        );
      }
      // Only the row the review was about takes its values and edits.
      if (planned.itemId !== found.id) {
        itemByReadableId.set(partNumber, found);
        return found;
      }
      const applied = await applyExistingItemFields(client, db, {
        itemId: found.id,
        companyId,
        userId,
        current: planned.current,
        target: planned.target,
        edit: edits[partNumber],
        descriptions: planned.changes
      });
      let fieldsWritten = false;
      if (applied.error) {
        summary.errors.push(`${partNumber}: ${applied.error}`);
      } else {
        if (planned.changes?.length) summary.descriptionsUpdated += 1;
        fieldsWritten = (planned.itemFieldChanges?.length ?? 0) > 0;
      }
      const values = mappedFieldValues(planned.customFields ?? [], false);
      if (values.fieldIds.size > 0) {
        const updatedPart = await client
          .from("part")
          .update({
            customFields: mergeCustomFieldValues(
              heldCustomFields.get(partNumber),
              values.values,
              values.fieldIds
            ) as Json,
            updatedAt: datetime.timestamp(),
            updatedBy: userId
          })
          .eq("id", partNumber)
          .eq("companyId", companyId);
        if (updatedPart.error) {
          summary.errors.push(
            `${partNumber}: failed to write custom fields (${updatedPart.error.message})`
          );
        } else {
          fieldsWritten = true;
        }
      }
      if (fieldsWritten) summary.fieldsUpdated += 1;
      const row: AssemblyPushItemRow = applied.values
        ? {
            ...found,
            defaultMethodType: applied.values.defaultMethodType,
            sourcingType: applied.values.sourcingType ?? found.sourcingType,
            unitOfMeasureCode:
              applied.values.unitOfMeasureCode ?? found.unitOfMeasureCode
          }
        : found;
      itemByReadableId.set(partNumber, row);
      return row;
    }

    const item = merged.items.get(partNumber) ?? propose();
    const customFields = mappedFieldValues(
      planned.customFields ?? [],
      true
    ).values;
    const created = await upsertPart(client, {
      id: item.readableId,
      name: item.name,
      description: item.description ?? undefined,
      revision: item.revision,
      replenishmentSystem: item.replenishmentSystem,
      defaultMethodType: item.defaultMethodType,
      itemTrackingType: item.itemTrackingType,
      unitOfMeasureCode: item.unitOfMeasureCode,
      ...(Object.keys(customFields).length > 0
        ? { customFields: customFields as Json }
        : {}),
      companyId,
      createdBy: userId
    } as any);
    if (created.error || !created.data) {
      summary.errors.push(
        `${partNumber}: ${created.error?.message ?? "failed to create"}`
      );
      return null;
    }
    const row: AssemblyPushItemRow = {
      id: created.data.id as string,
      readableId: partNumber,
      revision: item.revision,
      type: "Part",
      defaultMethodType: item.defaultMethodType,
      sourcingType: item.sourcingType ?? null,
      unitOfMeasureCode: item.unitOfMeasureCode
    };
    const extras = createdItemExtras(item);
    if (Object.keys(extras).length > 0) {
      const error = await applyItemFieldWrites(client, db, {
        itemId: row.id,
        companyId,
        userId,
        changed: extras
      });
      if (error) {
        summary.errors.push(
          `${partNumber}: created, but its mapped fields were not written (${error})`
        );
      }
    }
    itemByReadableId.set(partNumber, row);
    summary.itemsCreated += 1;
    return row;
  };

  const rootItem = await ensureItem(root.partNumber, root, () =>
    proposeItem(
      {
        partNumber: root.partNumber,
        name: root.name,
        description: root.description,
        revision: root.revision
      },
      options
    )
  );
  if (!rootItem) {
    return panelReply(
      { error: summary.errors.join("; ") || "Failed to create the assembly" },
      { status: 500 }
    );
  }
  summary.assemblyItemId = rootItem.id;

  for (const item of includedItems) {
    await ensureItem(item.partNumber, item, () =>
      proposeItem(
        {
          partNumber: item.partNumber,
          name: item.name,
          description: nodeByPartNumber.get(item.partNumber)?.description,
          revision: item.revision,
          hasChildren: item.isAssembly
        },
        options
      )
    );
  }

  const isAssemblyByPartNumber = new Map(
    plan.items.map((item) => [item.partNumber, item.isAssembly])
  );

  // Every sub-assembly, even one this push writes no lines into: its parent's line
  // points at its method, and a null pointer flattens a `top` push's tree.
  const parentItemIds = [
    ...new Set(
      [
        ...plan.methods.map(
          (method) => itemByReadableId.get(method.parentPartNumber)?.id
        ),
        ...plan.items
          .filter((item) => item.isAssembly)
          .map((item) => itemByReadableId.get(item.partNumber)?.id)
      ].filter((id): id is string => !!id)
    )
  ];
  // A failed read must stop the writes, or a `top` push writes null child pointers.
  let methodByItemId: Awaited<ReturnType<typeof loadActiveMakeMethods>>;
  try {
    methodByItemId = await loadActiveMakeMethods(
      client,
      companyId,
      parentItemIds
    );
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to read the make methods"
      },
      { status: 500 }
    );
  }
  // A Make to Order line points at its component's make method, as the BOM
  // editor does; this reads it for made parts that are not sub-assemblies.
  const madePartIds = [
    ...new Set(
      plan.items
        .filter((item) => !item.isAssembly && !excluded.has(item.partNumber))
        .map((item) => itemByReadableId.get(item.partNumber))
        .filter(
          (row): row is AssemblyPushItemRow =>
            !!row &&
            row.defaultMethodType === "Make to Order" &&
            !methodByItemId.has(row.id)
        )
        .map((row) => row.id)
    )
  ];
  let madePartMethodByItemId: Awaited<ReturnType<typeof loadActiveMakeMethods>>;
  try {
    madePartMethodByItemId = await loadActiveMakeMethods(
      client,
      companyId,
      madePartIds
    );
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to read the make methods"
      },
      { status: 500 }
    );
  }
  const childMethodFor = (childItem: AssemblyPushItemRow, childMade: boolean) =>
    childMade
      ? methodByItemId.get(childItem.id)
      : childItem.defaultMethodType === "Make to Order"
        ? (madePartMethodByItemId.get(childItem.id) ??
          methodByItemId.get(childItem.id))
        : null;

  // Not written: a change notice's Draft, or a released revision under
  // `enforce`. Rechecked here; the plan only listed them.
  const refusalByItemId = await loadMethodWriteRefusals(
    client,
    companyId,
    plan.methods.flatMap((planned) => {
      const parentItem = itemByReadableId.get(planned.parentPartNumber);
      const method = parentItem ? methodByItemId.get(parentItem.id) : undefined;
      return parentItem && method
        ? [
            {
              itemId: parentItem.id,
              method,
              revisionStatus: parentItem.revisionStatus
            }
          ]
        : [];
    })
  );

  // An Active method is written through a Draft, made before ownership is read:
  // ownership is keyed by method id, so a later Draft's lines would read as manual.
  const targetMethodByItemId = new Map<string, string>();
  const methodErrorByItemId = new Map<string, string>();
  const activeMethodIdByItemId = new Map<string, string>();
  for (const planned of plan.methods) {
    const parentItem = itemByReadableId.get(planned.parentPartNumber);
    const method = parentItem ? methodByItemId.get(parentItem.id) : undefined;
    if (parentItem && method?.status === "Active") {
      activeMethodIdByItemId.set(parentItem.id, method.id);
    }
  }
  let reusableDraftByItemId: Awaited<ReturnType<typeof loadReusableDrafts>>;
  try {
    reusableDraftByItemId = await loadReusableDrafts(
      client,
      serviceRole,
      companyId,
      activeMethodIdByItemId
    );
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error ? error.message : "Failed to read the Drafts"
      },
      { status: 500 }
    );
  }
  // An Active method whose Onshape lines already match gets no Draft. The
  // check pairs lines as the write loop does.
  let activeOwnership: Awaited<ReturnType<typeof loadMethodLineOwnership>>;
  try {
    activeOwnership = await loadMethodLineOwnership(
      client,
      serviceRole,
      companyId,
      [...activeMethodIdByItemId.entries()]
        .filter(([itemId]) => !reusableDraftByItemId.has(itemId))
        .map(([, methodId]) => methodId)
    );
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to read the existing BOM lines"
      },
      { status: 500 }
    );
  }
  const linesWouldChange = (
    planned: (typeof plan.methods)[number],
    methodId: string
  ) => {
    const reusable = new Map<string, MappedLineRow[]>();
    for (const row of activeOwnership.mappedRows.get(methodId) ?? []) {
      const queue = reusable.get(row.itemId) ?? [];
      queue.push(row);
      reusable.set(row.itemId, queue);
    }
    let order = 0;
    for (const write of planned.writes) {
      if (excluded.has(write.partNumber)) continue;
      const childItem = itemByReadableId.get(write.partNumber);
      if (!childItem || !bomLineItemType(childItem)) continue;
      const childMethod = childMethodFor(
        childItem,
        isAssemblyByPartNumber.get(write.partNumber) === true
      );
      const reuse = reusable.get(childItem.id)?.shift();
      if (!reuse) return true;
      if (
        reuse.quantity !== write.quantity ||
        reuse.order !== order ||
        reuse.materialMakeMethodId !== (childMethod?.id ?? null)
      ) {
        return true;
      }
      order += 1;
    }
    // A leftover line would be removed.
    return [...reusable.values()].some((queue) => queue.length > 0);
  };
  const unchangedItemIds = new Set<string>();

  for (const planned of plan.methods) {
    const parentItem = itemByReadableId.get(planned.parentPartNumber);
    if (!parentItem) continue;
    if (
      targetMethodByItemId.has(parentItem.id) ||
      unchangedItemIds.has(parentItem.id)
    ) {
      continue;
    }
    const method = methodByItemId.get(parentItem.id);
    if (!method) continue; // reported in the write loop
    if (method.status !== "Active") {
      if (!refusalByItemId.has(parentItem.id)) {
        targetMethodByItemId.set(parentItem.id, method.id);
      }
      continue;
    }
    if (
      !reusableDraftByItemId.has(parentItem.id) &&
      !linesWouldChange(planned, method.id)
    ) {
      unchangedItemIds.add(parentItem.id);
      continue;
    }
    // Checked before a Draft is made, so a refusal leaves no Draft behind.
    if (refusalByItemId.has(parentItem.id)) continue;
    const draft = await ensureDraftMakeMethod(client, ctx.asSystem.pg, {
      itemId: parentItem.id,
      activeMethodId: method.id,
      companyId,
      userId,
      reusableDraft: reusableDraftByItemId.get(parentItem.id) ?? null
    });
    if (!draft.ok) {
      methodErrorByItemId.set(parentItem.id, draft.error);
      continue;
    }
    targetMethodByItemId.set(parentItem.id, draft.id);
    if (draft.created) {
      summary.draftVersionsCreated.push(
        draft.version === null
          ? planned.parentPartNumber
          : `${planned.parentPartNumber} (version ${draft.version})`
      );
    }
  }

  // A failed read must stop the writes, or every Onshape line is duplicated.
  let ownership: Awaited<ReturnType<typeof loadMethodLineOwnership>>;
  try {
    ownership = await loadMethodLineOwnership(client, serviceRole, companyId, [
      ...new Set([
        ...[...methodByItemId.values()].map((method) => method.id),
        ...targetMethodByItemId.values()
      ])
    ]);
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to read the existing BOM lines"
      },
      { status: 500 }
    );
  }

  for (const planned of plan.methods) {
    const parentLabel = planned.parentPartNumber;
    const parentItem = itemByReadableId.get(planned.parentPartNumber);
    if (!parentItem) continue;

    const method = methodByItemId.get(parentItem.id);
    if (!method) {
      summary.errors.push(`${parentLabel}: no make method found`);
      continue;
    }
    if (unchangedItemIds.has(parentItem.id)) {
      summary.linesUnchanged += planned.writes.filter(
        (write) => !excluded.has(write.partNumber)
      ).length;
      continue;
    }
    const refusal = refusalByItemId.get(parentItem.id);
    if (refusal) {
      summary.skipped.push(`${parentLabel}: ${refusal}`);
      continue;
    }
    const methodId = targetMethodByItemId.get(parentItem.id);
    if (!methodId) {
      summary.errors.push(
        `${parentLabel}: ${methodErrorByItemId.get(parentItem.id) ?? "no make method to write to"}`
      );
      continue;
    }

    // Owned lines are updated in place so Carbon's columns (operation, scrap,
    // tags, kit, customFields) survive; FIFO per item keeps a repeated component's lines.
    const reusableByItemId = new Map<string, MappedLineRow[]>();
    for (const row of ownership.mappedRows.get(methodId) ?? []) {
      const queue = reusableByItemId.get(row.itemId) ?? [];
      queue.push(row);
      reusableByItemId.set(row.itemId, queue);
    }
    // Manual lines pair by part number in line order, as `pairManualLines` does at plan.
    const manualByReadableId = new Map<string, ManualLineRow[]>();
    for (const row of ownership.manualRows.get(methodId) ?? []) {
      const queue = manualByReadableId.get(row.readableId) ?? [];
      queue.push(row);
      manualByReadableId.set(row.readableId, queue);
    }
    // Mapping rows this method still owns; any other is cleared as an orphan.
    const liveMappingIds: string[] = [];
    const pendingInserts: Array<{
      row: OwnedMethodLine["row"];
      metadata: Record<string, unknown>;
    }> = [];

    summary.methodsTouched += 1;

    let order = 0;
    for (const write of planned.writes) {
      if (excluded.has(write.partNumber)) continue;
      const childItem = itemByReadableId.get(write.partNumber);
      if (!childItem) continue;

      const itemType = bomLineItemType(childItem);
      if (!itemType) {
        summary.errors.push(
          `${parentLabel} → ${write.partNumber}: a ${childItem.type ?? "Part"} cannot be a BOM line`
        );
        continue;
      }

      const childMade = isAssemblyByPartNumber.get(write.partNumber) === true;
      const childMethod = childMethodFor(childItem, childMade);
      const lineSyncedAt = datetime.timestamp();
      const lineMetadata = {
        makeMethodId: methodId,
        documentId,
        elementId,
        partNumber: write.partNumber,
        index: write.index
      };

      // Onshape owns quantity, order and the child-method pointer; method type,
      // sourcing and unit come from the item, at insert only.
      const reuse = reusableByItemId.get(childItem.id)?.shift();
      if (reuse) {
        // Unchanged lines are not written, so the audit log shows no edit.
        const unchanged =
          reuse.quantity === write.quantity &&
          reuse.order === order &&
          reuse.materialMakeMethodId === (childMethod?.id ?? null);
        if (unchanged) {
          liveMappingIds.push(reuse.mappingId);
          order += 1;
          summary.linesUnchanged += 1;
          continue;
        }
        const updated = await client
          .from("methodMaterial")
          .update({
            quantity: write.quantity,
            materialMakeMethodId: childMethod?.id ?? null,
            order,
            updatedBy: userId,
            updatedAt: lineSyncedAt
          })
          .eq("id", reuse.lineId)
          .eq("companyId", companyId);
        if (updated.error) {
          summary.errors.push(
            `${parentLabel} → ${write.partNumber}: ${updated.error.message}`
          );
          // Keep its ownership row, or the next push reads it as manual.
          liveMappingIds.push(reuse.mappingId);
          order += 1;
          continue;
        }
        const remapped = await serviceRole
          .from("externalIntegrationMapping")
          .update({
            metadata: lineMetadata,
            lastSyncedAt: lineSyncedAt,
            updatedBy: userId,
            updatedAt: lineSyncedAt
          })
          .eq("id", reuse.mappingId)
          .eq("companyId", companyId);
        if (remapped.error) {
          summary.errors.push(
            `${parentLabel} → ${write.partNumber}: line updated but its Onshape link was not refreshed (${remapped.error.message})`
          );
        }
        liveMappingIds.push(reuse.mappingId);
        order += 1;
        summary.linesWritten += 1;
        continue;
      }

      // Same item type only: a Material sharing a Part's number is a different item.
      const queue = manualByReadableId.get(write.partNumber);
      const claimIndex =
        queue?.findIndex((row) => !row.itemType || row.itemType === itemType) ??
        -1;
      const claim =
        queue && claimIndex >= 0 ? queue.splice(claimIndex, 1)[0] : undefined;
      if (claim) {
        const claimed = await claimManualMethodLine(db, {
          companyId,
          userId,
          lineId: claim.lineId,
          update: {
            itemId: childItem.id,
            quantity: write.quantity,
            order,
            materialMakeMethodId: childMethod?.id ?? null
          },
          metadata: lineMetadata
        });
        if (claimed.error !== null) {
          summary.errors.push(
            `${parentLabel} → ${write.partNumber}: the line added by hand was not taken over (${claimed.error})`
          );
          continue;
        }
        liveMappingIds.push(claimed.mappingId);
        order += 1;
        summary.linesWritten += 1;
        summary.linesTakenOver += 1;
        continue;
      }

      pendingInserts.push({
        row: {
          itemId: childItem.id,
          quantity: write.quantity,
          makeMethodId: methodId,
          materialMakeMethodId: childMethod?.id ?? null,
          methodType:
            (childItem.defaultMethodType as OwnedMethodLine["row"]["methodType"]) ??
            (childMade ? "Make to Order" : "Pull from Inventory"),
          sourcingType:
            (childItem.sourcingType as OwnedMethodLine["row"]["sourcingType"]) ??
            "Specified",
          order,
          itemType,
          unitOfMeasureCode: childItem.unitOfMeasureCode ?? fallbackUnit
        },
        metadata: lineMetadata
      });
      order += 1;
    }

    if (pendingInserts.length > 0) {
      const written = await insertOwnedMethodLines(db, {
        companyId,
        userId,
        lines: pendingInserts.map((pending) => ({
          row: pending.row,
          metadata: pending.metadata
        }))
      });
      if (written.error !== null) {
        summary.errors.push(
          `${parentLabel}: ${pendingInserts.length} new lines were not written (${written.error})`
        );
      } else {
        summary.linesWritten += pendingInserts.length;
        liveMappingIds.push(...written.mappingIds);
      }
    }

    // Anything still queued is a component the Onshape BOM no longer has.
    const removed = [...reusableByItemId.values()].flat();
    if (removed.length > 0) {
      for (const batch of chunkFilterValues(removed.map((row) => row.lineId))) {
        const removedLines = await client
          .from("methodMaterial")
          .delete()
          .eq("companyId", companyId)
          .in("id", batch);
        if (removedLines.error) {
          summary.errors.push(
            `${parentLabel}: could not remove the lines Onshape no longer lists (${removedLines.error.message})`
          );
          const failed = new Set(batch);
          for (const row of removed) {
            if (failed.has(row.lineId)) liveMappingIds.push(row.mappingId);
          }
        }
      }
    }

    // Orphans are filtered here: a `not in` filter puts every live id in the URL.
    const methodMappings = await serviceRole
      .from("externalIntegrationMapping")
      .select("id")
      .eq("companyId", companyId)
      .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
      .eq("entityType", "methodMaterial")
      .eq("metadata->>makeMethodId", methodId);
    if (methodMappings.error) {
      summary.errors.push(
        `${parentLabel}: could not read the existing line ownership records (${methodMappings.error.message})`
      );
    } else {
      const live = new Set(liveMappingIds);
      const orphaned = (methodMappings.data ?? [])
        .map((row) => row.id)
        .filter((id) => !live.has(id));
      for (const batch of chunkFilterValues(orphaned)) {
        const clearedMappings = await serviceRole
          .from("externalIntegrationMapping")
          .delete()
          .eq("companyId", companyId)
          .in("id", batch);
        if (clearedMappings.error) {
          summary.errors.push(
            `${parentLabel}: could not clear orphaned line ownership records (${clearedMappings.error.message})`
          );
        }
      }
    }
  }

  // A root released in Carbon keeps the link and model its release gave it.
  if (root.released) {
    summary.skipped.push(
      `${root.partNumber}: released in Carbon as Rev ${root.released.revision}; its fields, link and model stay as its release left them`
    );
    const childLinks = await linkChildParts(client, serviceRole, {
      companyId,
      userId,
      nodes: allNodes,
      itemByReadableId
    });
    summary.errors.push(...childLinks.problems);
    await queueAssemblyAssets({
      companyId,
      userId,
      planId,
      plan,
      excluded,
      modelRows: new Set(input.modelRows),
      drawingRows: new Set(input.drawingRows),
      itemByReadableId,
      linkedSourceByItemId: childLinks.linkedSourceByItemId,
      // Released: the root keeps its release's link and files.
      root: null,
      summary
    });
    return panelReply(
      { summary },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  const pushedAt = datetime.timestamp();
  const assemblyExternalId = externalIdForAssembly(
    documentId,
    elementId,
    configuration
  );
  const assemblyMapping = await swapItemMapping(db, {
    companyId,
    userId,
    itemId: rootItem.id,
    externalId: assemblyExternalId,
    metadata: {
      documentId,
      elementId,
      configuration,
      wv,
      wvId,
      kind: "assembly",
      partNumber: root.partNumber,
      name: root.name,
      pushedBy: userId,
      pushedAt,
      planId
    }
  });
  if (assemblyMapping.error !== null) {
    summary.errors.push(
      `${root.partNumber}: pushed, but not linked to Onshape (${assemblyMapping.error}); the next push will not recognise it`
    );
  }

  const childLinks = await linkChildParts(client, serviceRole, {
    companyId,
    userId,
    nodes: allNodes,
    itemByReadableId
  });
  summary.errors.push(...childLinks.problems);

  try {
    await trigger(
      "onshape-panel-sync",
      {
        companyId,
        userId,
        itemId: rootItem.id,
        documentId,
        wvm: wv,
        wvmId: wvId,
        elementId,
        elementKind: "assembly",
        ...(configuration ? { configuration } : {}),
        assetBaseName: root.partNumber
      },
      { id: `${planId}:${rootItem.id}:${elementId}` }
    );
    summary.rootModel = plan.root.modelCurrent ? "current" : "exporting";
  } catch {
    summary.errors.push(
      `${root.partNumber}: pushed, but the model export couldn't be queued. Push again to retry the export.`
    );
  }

  await queueAssemblyAssets({
    companyId,
    userId,
    planId,
    plan,
    excluded,
    modelRows: new Set(input.modelRows),
    drawingRows: new Set(input.drawingRows),
    itemByReadableId,
    linkedSourceByItemId: childLinks.linkedSourceByItemId,
    // Its drawings go where its model goes: only when the link holds.
    root:
      assemblyMapping.error === null
        ? {
            itemId: rootItem.id,
            partNumber: root.partNumber,
            kind: "assembly",
            documentId,
            wvm: wv,
            wvmId: wvId,
            elementId,
            configuration: normalizeConfiguration(configuration)
          }
        : null,
    summary
  });

  return panelReply({ summary }, { headers: { "Cache-Control": "no-store" } });
}

// Model rows per `onshape-panel-assets` event: each row's export is a step of
// the run, and a run has a step limit.
const ASSET_ROWS_PER_EVENT = 100;

// Bytes of drawing targets per `onshape-panel-assets` event, under Inngest's
// 256 KB event limit with room for the rest of the event. One event is one
// search for drawings, so a push's targets share one event whenever they fit
// (about 800 rows): a drawing showing rows of two events would be exported
// once per event, and one whose document only the other event reads missed.
const DRAWING_TARGET_BYTES = 150_000;

// Every drawing event repeats `assemblies` and `skipElementIds`. The targets
// get what those leave under this budget for the whole event (Inngest takes at
// most 256 KB), never less than the floor: a shared payload that large still
// sends, and a rejected event is reported as not queued.
const DRAWING_EVENT_BYTES = 240_000;
const MIN_DRAWING_TARGET_BYTES = 10_000;

/** Sends a push's drawings, every target in as few events as fit. */
async function queueDrawingEvents(input: {
  companyId: string;
  userId: string;
  planId: string;
  /** The event ids' prefix, `<planId>:<kind>`. */
  idPrefix: string;
  targets: DrawingTargetRow[];
  assemblies: NonNullable<
    Events["carbon/onshape-panel-assets"]["data"]["drawings"]
  >["assemblies"];
  skipElementIds?: string[];
}): Promise<boolean> {
  const sharedBytes = Buffer.byteLength(
    JSON.stringify({
      assemblies: input.assemblies,
      skipElementIds: input.skipElementIds ?? []
    })
  );
  const events = packBySize(
    input.targets,
    Math.max(
      Math.min(DRAWING_TARGET_BYTES, DRAWING_EVENT_BYTES - sharedBytes),
      MIN_DRAWING_TARGET_BYTES
    )
  );
  let queued = true;
  for (const [index, targets] of events.entries()) {
    try {
      await trigger(
        "onshape-panel-assets",
        {
          companyId: input.companyId,
          userId: input.userId,
          planId: input.planId,
          models: [],
          drawings: {
            targets,
            assemblies: input.assemblies,
            ...(input.skipElementIds
              ? { skipElementIds: input.skipElementIds }
              : {})
          }
        },
        // A retried apply sends the same events once.
        { id: `${input.idPrefix}:${index}` }
      );
    } catch (error) {
      onshapePushLogger.error("Failed to queue the Onshape drawings", {
        companyId: input.companyId,
        planId: input.planId,
        error
      });
      queued = false;
    }
  }
  return queued;
}

type DrawingTargetRow = NonNullable<
  Events["carbon/onshape-panel-assets"]["data"]["drawings"]
>["targets"][number];

/**
 * Queues the picked models and drawings of rows whose item ended up linked
 * to the row's source; other picks count in `assetsSkipped`. The root's
 * model is queued with every push, not here.
 */
async function queueAssemblyAssets(input: {
  companyId: string;
  userId: string;
  planId: string;
  plan: StoredAssemblyPlan;
  excluded: Set<string>;
  modelRows: Set<string>;
  drawingRows: Set<string>;
  itemByReadableId: Map<string, { id: string }>;
  linkedSourceByItemId: Map<string, string>;
  /** Null when the push leaves the root as its release left it. */
  root: DrawingTargetRow | null;
  summary: AssemblyPushSummary;
}): Promise<void> {
  const { plan, summary } = input;
  if (input.modelRows.size === 0 && input.drawingRows.size === 0) return;

  const picked = assemblyAssetRows({
    plan,
    modelRows: input.modelRows,
    drawingRows: input.drawingRows,
    excluded: input.excluded,
    root: input.root
      ? { ...input.root, configuration: input.root.configuration ?? null }
      : null,
    linkFor: (partNumber, source) => {
      const item = input.itemByReadableId.get(partNumber);
      const externalId = externalIdForBomLine({
        documentId: source.documentId,
        elementId: source.elementId,
        partId: source.partId,
        configuration: source.configuration ?? undefined
      });
      return item &&
        externalId &&
        input.linkedSourceByItemId.get(item.id) === externalId
        ? { itemId: item.id, externalId }
        : null;
    }
  });
  summary.assetsSkipped += picked.unlinked;

  // Every assembly of the push, so a drawing of one never lands on its parts.
  const assemblies = [
    {
      documentId: plan.documentId,
      wvm: plan.wv,
      wvmId: plan.wvId,
      elementId: plan.elementId,
      configuration: normalizeConfiguration(plan.configuration)
    },
    ...bomAssemblySources(plan.nodes).map(
      ({ kind: _kind, ...source }) => source
    )
  ];

  let failed = false;
  for (
    let start = 0;
    start < picked.models.length;
    start += ASSET_ROWS_PER_EVENT
  ) {
    const models = picked.models.slice(start, start + ASSET_ROWS_PER_EVENT);
    try {
      await trigger(
        "onshape-panel-assets",
        {
          companyId: input.companyId,
          userId: input.userId,
          planId: input.planId,
          models
        },
        // A retried apply sends the same events once.
        { id: `${input.planId}:assets:${start / ASSET_ROWS_PER_EVENT}` }
      );
      summary.modelsQueued += models.length;
    } catch (error) {
      onshapePushLogger.error("Failed to queue the Onshape assembly files", {
        companyId: input.companyId,
        planId: input.planId,
        error
      });
      failed = true;
    }
  }
  // The picked rows' drawings in one search, apart from the models' batches.
  if (picked.drawingTargets.length > 0) {
    const queued = await queueDrawingEvents({
      companyId: input.companyId,
      userId: input.userId,
      planId: input.planId,
      idPrefix: `${input.planId}:drawings`,
      targets: picked.drawingTargets,
      assemblies
    });
    if (queued) summary.drawingsQueued += picked.drawings;
    else failed = true;
  }
  if (failed) {
    // The plan is consumed, so a re-push starts a review with nothing picked.
    summary.errors.push(
      "STEP models or drawings couldn't be queued. Re-push the assembly and pick them again."
    );
    return;
  }
  // The files the review marked current: queued, but the export skips them.
  summary.modelsCurrent += picked.current.models;
  summary.drawingsCurrent += picked.current.drawings;
}

/**
 * `linkedSourceByItemId`: each item now linked to its row's Onshape source, by
 * the link it had or the one this call wrote. A row whose link failed is left
 * out, so nothing is exported onto it.
 */
async function linkChildParts(
  client: SupabaseClient<Database>,
  serviceRole: SupabaseClient<Database>,
  input: {
    companyId: string;
    userId: string;
    nodes: OnshapeBomNode[];
    itemByReadableId: Map<string, { id: string; readableId: string }>;
  }
): Promise<{
  problems: string[];
  linkedSourceByItemId: Map<string, string>;
}> {
  const linkedSourceByItemId = new Map<string, string>();
  // Links only where neither the item nor the source is linked: a part push owns that link.
  const candidates: Array<{
    itemId: string;
    externalId: string;
    partNumber: string;
    source: NonNullable<OnshapeBomNode["itemSource"]>;
  }> = [];
  const seen = new Set<string>();
  for (const node of input.nodes) {
    const source = node.itemSource;
    if (!node.partNumber) continue;
    const externalId = externalIdForBomLine(source);
    if (!source || !externalId) continue;
    const item = input.itemByReadableId.get(node.partNumber);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    candidates.push({
      itemId: item.id,
      externalId,
      partNumber: node.partNumber,
      source
    });
  }
  if (candidates.length === 0) return { problems: [], linkedSourceByItemId };

  // One Onshape source claimed by two items is reported, not guessed at.
  const itemsByExternalId = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const items = itemsByExternalId.get(candidate.externalId) ?? new Set();
    items.add(candidate.itemId);
    itemsByExternalId.set(candidate.externalId, items);
  }
  const problems: string[] = [];
  const ambiguous = new Set(
    [...itemsByExternalId.entries()]
      .filter(([, items]) => items.size > 1)
      .map(([externalId]) => externalId)
  );
  for (const externalId of ambiguous) {
    const numbers = candidates
      .filter((candidate) => candidate.externalId === externalId)
      .map((candidate) => candidate.partNumber);
    problems.push(
      `${numbers.join(" and ")} come from the same Onshape part, so neither was linked to it`
    );
  }
  const unambiguous = candidates.filter(
    (candidate) => !ambiguous.has(candidate.externalId)
  );
  const [byEntity, byExternal] = await Promise.all([
    selectInBatches(
      candidates.map((candidate) => candidate.itemId),
      (batch) =>
        serviceRole
          .from("externalIntegrationMapping")
          .select("entityId, externalId")
          .eq("companyId", input.companyId)
          .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
          .eq("entityType", "item")
          .in("entityId", batch)
    ),
    selectInBatches(
      unambiguous.map((candidate) => candidate.externalId),
      (batch) =>
        serviceRole
          .from("externalIntegrationMapping")
          .select("externalId")
          .eq("companyId", input.companyId)
          .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
          .eq("entityType", "item")
          .in("externalId", batch)
    )
  ]);
  // A failed read is not "no links": that would claim links a part push owns.
  if (byEntity.error || byExternal.error) {
    return {
      problems: [
        ...problems,
        `child parts were not linked to Onshape: ${
          (byEntity.error ?? byExternal.error)?.message ?? "lookup failed"
        }`
      ],
      linkedSourceByItemId
    };
  }
  const linkedItemIds = new Set(
    (byEntity.data ?? []).map((row) => row.entityId)
  );
  const existingSourceByItemId = new Map(
    (byEntity.data ?? []).map((row) => [row.entityId, row.externalId])
  );
  for (const candidate of candidates) {
    if (existingSourceByItemId.get(candidate.itemId) === candidate.externalId) {
      linkedSourceByItemId.set(candidate.itemId, candidate.externalId);
    }
  }
  if (unambiguous.length === 0) return { problems, linkedSourceByItemId };
  const usedExternalIds = new Set(
    (byExternal.data ?? []).map((row) => row.externalId)
  );

  const linkedAt = datetime.timestamp();
  const rows = unambiguous
    .filter(
      (candidate) =>
        !linkedItemIds.has(candidate.itemId) &&
        !usedExternalIds.has(candidate.externalId)
    )
    .map((candidate) => ({
      entityType: "item" as const,
      entityId: candidate.itemId,
      integration: ONSHAPE_V2_INTEGRATION_ID,
      externalId: candidate.externalId,
      metadata: {
        documentId: candidate.source.documentId,
        elementId: candidate.source.elementId,
        partId: candidate.source.partId ?? null,
        configuration: normalizeConfiguration(candidate.source.configuration),
        kind: candidate.source.partId ? "part" : "assembly",
        partNumber: candidate.partNumber,
        viaAssemblyPush: true,
        pushedBy: input.userId,
        pushedAt: linkedAt
      },
      lastSyncedAt: linkedAt,
      companyId: input.companyId,
      createdBy: input.userId
    }));
  if (rows.length === 0) return { problems, linkedSourceByItemId };

  // The bulk insert is all-or-nothing; on refusal retry row by row, so one
  // conflicting row (a concurrent push's link) does not block the rest.
  const linked = await client.from("externalIntegrationMapping").insert(rows);
  if (!linked.error) {
    for (const row of rows) {
      linkedSourceByItemId.set(row.entityId, row.externalId);
    }
    return { problems, linkedSourceByItemId };
  }

  const failed: string[] = [];
  for (const row of rows) {
    const single = await client.from("externalIntegrationMapping").insert(row);
    if (single.error) {
      failed.push(row.metadata.partNumber);
    } else {
      linkedSourceByItemId.set(row.entityId, row.externalId);
    }
  }
  if (failed.length > 0) {
    problems.push(
      `${failed.length} part${failed.length === 1 ? "" : "s"} could not be linked to Onshape (${failed
        .slice(0, 5)
        .join(", ")}${failed.length > 5 ? ", …" : ""}); push again to retry`
    );
  }
  return { problems, linkedSourceByItemId };
}

export const onshapeReleasePushInput = z.object({
  planId: z.string().min(1),
  edits: z.record(z.string(), itemEditSchema).default({}),
  changeNotice: z
    .object({
      name: z.string().optional(),
      description: z.string().nullable().optional()
    })
    .nullable()
    .optional(),
  makeDefault: z.boolean().optional(),
  createChangeNotice: z.boolean().optional()
});

type ReleasePushSummary = {
  releaseName: string | null;
  revisionsCreated: number;
  itemsCreated: number;
  /** BOM children the push created; not on the change notice. */
  childrenCreated: number;
  drawingsQueued: number;
  drawingsOnly: boolean;
  reused: number;
  linesWritten: number;
  methodsTouched: number;
  defaultsUpdated: number;
  changeNotice: string | null;
  alreadyPushed: boolean;
  skipped: string[];
  errors: string[];
};

type ReleasePushItemRow = {
  id: string;
  readableId: string;
  revision: string;
  active?: boolean | null;
  name: string;
  type: string | null;
  defaultMethodType: string | null;
  sourcingType: string | null;
  unitOfMeasureCode: string | null;
};

type CreatedEntry = {
  partNumber: string;
  revision: string;
  itemId: string;
  baseItemId: string | null;
};

function partInsert(
  proposed: ProposedItem,
  companyId: string,
  userId: string,
  customFields: PlanCustomField[] | undefined
) {
  const values = mappedFieldValues(customFields ?? [], true).values;
  return {
    id: proposed.readableId,
    name: proposed.name,
    description: proposed.description ?? undefined,
    revision: proposed.revision,
    replenishmentSystem: proposed.replenishmentSystem,
    defaultMethodType: proposed.defaultMethodType,
    itemTrackingType: proposed.itemTrackingType,
    unitOfMeasureCode: proposed.unitOfMeasureCode,
    ...(Object.keys(values).length > 0 ? { customFields: values as Json } : {}),
    companyId,
    createdBy: userId
  } as any;
}

/** Apply a reviewed release plan; Carbon's state at apply time outranks the plan. */
export async function pushOnshapeRelease(
  ctx: ServiceContext,
  input: z.infer<typeof onshapeReleasePushInput>
): Promise<PanelReply> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const { planId, changeNotice: changeNoticeEdit } = input;
  const edits = input.edits as Record<string, ItemEdit>;

  const stored = await peekPanelPlan(planId, { companyId, userId });
  if (!stored) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }
  if (stored.plan.kind !== "release") {
    return panelReply(
      { error: "This review is not a release push" },
      { status: 400 }
    );
  }
  const plan = stored.plan as StoredReleasePlan;
  const makeDefault = input.makeDefault ?? plan.makeDefault;
  // Unset: a notice whenever this push creates something.
  const createChangeNoticeChoice = input.createChangeNotice;

  const merged = mergeEditsForCreates(
    [
      ...plan.items
        .filter((item) => item.action === "create" && item.proposed)
        .map((item) => ({
          key: item.partNumber,
          proposed: item.proposed as ProposedItem
        })),
      ...plan.children
        .filter((child) => child.action === "create" && child.proposed)
        .map((child) => ({
          key: child.partNumber,
          proposed: child.proposed as ProposedItem
        }))
    ],
    edits,
    plan.options
  );
  // A row that vanished since review becomes a create, so even a re-push needs notice values.
  const changeNoticeMerge = mergeChangeNoticeEdit(
    plan.changeNotice ?? {
      name: plan.releaseName ?? `Onshape release ${plan.releaseId}`,
      description: null
    },
    changeNoticeEdit
  );
  if (!changeNoticeMerge.ok) {
    return panelReply(
      {
        error: "Some edits are not valid",
        fieldErrors: [
          ...merged.errors,
          { key: "changeNotice", errors: changeNoticeMerge.errors }
        ]
      },
      { status: 422 }
    );
  }
  if (merged.errors.length > 0) {
    return panelReply(
      { error: "Some edits are not valid", fieldErrors: merged.errors },
      { status: 422 }
    );
  }
  const changeNoticeValues = changeNoticeMerge.changeNotice;

  const modelItems = plan.items.filter(isModelReleaseItem);
  const drawingItems = plan.items.filter((item) => !isModelReleaseItem(item));

  const summary: ReleasePushSummary = {
    releaseName: plan.releaseName,
    revisionsCreated: 0,
    itemsCreated: 0,
    childrenCreated: 0,
    drawingsQueued: 0,
    drawingsOnly: modelItems.length === 0,
    reused: 0,
    linesWritten: 0,
    methodsTouched: 0,
    defaultsUpdated: 0,
    changeNotice: null,
    alreadyPushed: false,
    skipped: [],
    errors: []
  };

  // A part number that is both a release item and a BOM child uses the release item's plan.
  type PlannedRow = MappedRowPlan & {
    current?: ItemFieldSnapshot | null;
    changes?: OwnedFieldChange[];
  };
  const plannedByPartNumber = new Map<string, PlannedRow>();
  for (const child of plan.children) {
    if (child.current) plannedByPartNumber.set(child.partNumber, child);
  }
  for (const item of plan.items) {
    if (item.current) plannedByPartNumber.set(item.partNumber, item);
  }
  // Written at insert. A revision shares its base's `part` row: no create-time values.
  const createdFieldsByPartNumber = new Map<string, PlanCustomField[]>();
  for (const row of [...plan.children, ...plan.items]) {
    if (row.action === "create" && row.customFields) {
      createdFieldsByPartNumber.set(row.partNumber, row.customFields);
    }
  }
  const fieldEditsApplied = new Set<string>();
  /** Writes the plan's values to an item the push did not create; updates `row` in place. */
  const applyItemFieldEdit = async (
    partNumber: string,
    row: ReleasePushItemRow
  ) => {
    if (fieldEditsApplied.has(partNumber)) return;
    const planned = plannedByPartNumber.get(partNumber);
    if (!planned?.current) return;
    fieldEditsApplied.add(partNumber);
    const applied = await applyExistingItemFields(client, db, {
      itemId: row.id,
      companyId,
      userId,
      current: planned.current,
      target: planned.target,
      edit: edits[partNumber],
      descriptions: planned.changes
    });
    if (applied.error) {
      summary.errors.push(`${partNumber}: ${applied.error}`);
      return;
    }
    if (applied.values) {
      row.defaultMethodType = applied.values.defaultMethodType;
      row.sourcingType = applied.values.sourcingType ?? row.sourcingType;
      row.unitOfMeasureCode =
        applied.values.unitOfMeasureCode ?? row.unitOfMeasureCode;
    }
    const values = mappedFieldValues(planned.customFields ?? [], false);
    if (values.fieldIds.size === 0) return;
    const held = await client
      .from("part")
      .select("customFields")
      .eq("id", partNumber)
      .eq("companyId", companyId)
      .maybeSingle();
    if (held.error) {
      summary.errors.push(
        `${partNumber}: failed to read custom fields (${held.error.message})`
      );
      return;
    }
    const updated = await client
      .from("part")
      .update({
        customFields: mergeCustomFieldValues(
          held.data?.customFields,
          values.values,
          values.fieldIds
        ) as Json,
        updatedAt: datetime.timestamp(),
        updatedBy: userId
      })
      .eq("id", partNumber)
      .eq("companyId", companyId);
    if (updated.error) {
      summary.errors.push(
        `${partNumber}: failed to write custom fields (${updated.error.message})`
      );
    }
  };
  /** The values `upsertPart` does not take: MPN and Sourcing. */
  const writeCreatedExtras = async (
    label: string,
    itemId: string,
    proposed: ProposedItem
  ) => {
    const extras = createdItemExtras(proposed);
    if (Object.keys(extras).length === 0) return;
    const error = await applyItemFieldWrites(client, db, {
      itemId,
      companyId,
      userId,
      changed: extras
    });
    if (error) {
      summary.errors.push(
        `${label}: created, but its mapped fields were not written (${error})`
      );
    }
  };

  // Every revision of every part number, re-read: the plan may be minutes old.
  const partNumbers = [
    ...new Set([
      ...modelItems.map((item) => item.partNumber),
      ...Object.values(plan.bomLinesByElementId)
        .flatMap((lines) => (lines ?? []).map((line) => line.partNumber))
        .filter((partNumber): partNumber is string => !!partNumber)
    ])
  ];
  const existing = await selectInBatches(partNumbers, (batch) =>
    client
      .from("item")
      .select(
        "id, readableId, revision, active, name, type, defaultMethodType, sourcingType, unitOfMeasureCode"
      )
      .eq("companyId", companyId)
      .in("readableId", batch)
      .order("revision")
  );
  if (existing.error) {
    return panelReply(
      { error: "Failed to read Carbon items" },
      { status: 500 }
    );
  }
  const byReadable = new Map<string, ReleasePushItemRow[]>();
  const rememberRow = (row: ReleasePushItemRow) => {
    const list = byReadable.get(row.readableId) ?? [];
    list.push(row);
    byReadable.set(row.readableId, list);
  };
  for (const row of (existing.data ?? []) as ReleasePushItemRow[])
    rememberRow(row);
  const letterRowFor = (partNumber: string, revision: string) =>
    (byReadable.get(partNumber) ?? []).find((row) => row.revision === revision);

  const created: CreatedEntry[] = [];
  const revisionItemByPartNumber = new Map<string, ReleasePushItemRow>();

  // The base the plan pinned is honoured while its row exists.
  type Decision =
    | { item: ReleasePlanItem; kind: "reuse"; row: ReleasePushItemRow }
    | { item: ReleasePlanItem; kind: "revision"; base: ReleasePushItemRow }
    | { item: ReleasePlanItem; kind: "create"; proposed: ProposedItem };
  const decisions: Decision[] = modelItems.map((item): Decision => {
    const existingLetter = letterRowFor(item.partNumber, item.revision);
    if (existingLetter) return { item, kind: "reuse", row: existingLetter };
    const bases = byReadable.get(item.partNumber) ?? [];
    const base =
      bases.find((row) => row.id === item.baseItemId) ??
      pickRevisionBase(bases, item.revision);
    if (base) return { item, kind: "revision", base };
    return {
      item,
      kind: "create",
      proposed:
        merged.items.get(item.partNumber) ??
        proposeItem(
          { partNumber: item.partNumber, name: null, revision: item.revision },
          plan.options
        )
    };
  });

  // An assembly whose BOM was not read at review is not minted: a revision would
  // carry the base's Onshape lines unmapped, and a new item would have no BOM.
  for (const decision of decisions) {
    if (
      decision.kind !== "reuse" &&
      decision.item.elementType === 1 &&
      plan.bomLinesByElementId[releaseBomKey(decision.item)] === null
    ) {
      summary.errors.push(
        `${decision.item.partNumber} Rev ${decision.item.revision}: the BOM was not read at review — review and push again`
      );
    }
  }
  const applicable = decisions.filter(
    (decision) =>
      decision.kind === "reuse" ||
      decision.item.elementType !== 1 ||
      plan.bomLinesByElementId[releaseBomKey(decision.item)] !== null
  );
  decisions.length = 0;
  decisions.push(...applicable);

  const baseIds = [
    ...new Set(
      decisions.flatMap((decision) =>
        decision.kind === "revision" ? [decision.base.id] : []
      )
    )
  ];
  type FullItem = NonNullable<Awaited<ReturnType<typeof getItem>>["data"]>;
  const fullBaseById = new Map<string, FullItem>();
  const bases = await selectInBatches(baseIds, (batch) =>
    client.from("item").select("*").eq("companyId", companyId).in("id", batch)
  );
  // A failed read would look like "no base" and skip revisions: a partial push.
  if (bases.error) {
    return panelReply(
      { error: "Failed to read the base revisions" },
      { status: 500 }
    );
  }
  for (const row of bases.data as FullItem[]) {
    fullBaseById.set(row.id, row);
  }

  // `createRevision` copies the base's lines without mapping rows. Key the base's
  // Onshape lines now: after the revision exists, a failed read leaves manual-looking copies.
  const assemblyBaseIds = [
    ...new Set(
      decisions.flatMap((decision) =>
        decision.kind === "revision" && decision.item.elementType === 1
          ? [decision.base.id]
          : []
      )
    )
  ];
  const lineKey = (line: { itemId: string; order: number; quantity: number }) =>
    `${line.itemId}:${line.order}:${line.quantity}`;
  let baseMethodByItemId: Awaited<ReturnType<typeof loadActiveMakeMethods>>;
  try {
    baseMethodByItemId = await loadActiveMakeMethods(
      client,
      companyId,
      assemblyBaseIds
    );
  } catch (error) {
    return panelReply(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to read the base revisions' make methods"
      },
      { status: 500 }
    );
  }
  const serviceRole = getCarbonServiceRole();
  const db = ctx.asSystem.pg;
  const copiedKeysByBaseMethodId = new Map<string, Set<string>>();
  const baseMethodIds = [
    ...new Set([...baseMethodByItemId.values()].map((method) => method.id))
  ];
  if (baseMethodIds.length > 0) {
    const baseMapped = await selectInBatches(baseMethodIds, (batch) =>
      serviceRole
        .from("externalIntegrationMapping")
        .select("entityId")
        .eq("companyId", companyId)
        .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
        .eq("entityType", "methodMaterial")
        .in("metadata->>makeMethodId", batch)
    );
    const baseLines = baseMapped.error
      ? null
      : await selectInBatches(
          baseMapped.data.map((mapping) => mapping.entityId),
          (batch) =>
            client
              .from("methodMaterial")
              .select("makeMethodId, itemId, order, quantity")
              .eq("companyId", companyId)
              .in("id", batch)
        );
    const baseReadError = baseMapped.error ?? baseLines?.error;
    if (baseReadError || !baseLines) {
      return panelReply(
        {
          error: `Couldn't identify the Onshape lines on the base revisions (${
            baseReadError?.message ?? "read failed"
          }); nothing was written. Try again.`
        },
        { status: 500 }
      );
    }
    for (const line of baseLines.data) {
      const keys =
        copiedKeysByBaseMethodId.get(line.makeMethodId) ?? new Set<string>();
      keys.add(lineKey(line));
      copiedKeysByBaseMethodId.set(line.makeMethodId, keys);
    }
  }

  // A locked notice's revisions take no writes: reused rows, and the revision
  // outside the release that a drawing attaches to.
  const lockedRevisions = await loadLockedRevisions(client, companyId, [
    ...new Set([
      ...decisions.flatMap((decision) =>
        decision.kind === "reuse" ? [decision.row.id] : []
      ),
      ...drawingItems.flatMap((drawing) =>
        drawing.drawingOf?.itemId ? [drawing.drawingOf.itemId] : []
      )
    ])
  ]);
  if (lockedRevisions.error !== null) {
    return panelReply(
      {
        error: `Couldn't check the change notices that hold the existing revisions (${lockedRevisions.error}); nothing was written. Try again.`
      },
      { status: 500 }
    );
  }
  const lockedByItemId = lockedRevisions.data;

  // The notice exists before the first item write, so each item is staged as it
  // is written. A second document of the same release reuses the open notice.
  // Read before the take: a failed read must not open a second notice.
  const needsNotice =
    (createChangeNoticeChoice ?? true) &&
    decisions.some((decision) => decision.kind !== "reuse");
  const openNotice = needsNotice
    ? await findOpenReleaseNotice(client, companyId, plan.releaseId)
    : { data: null, error: null };
  if (openNotice.error !== null) {
    return panelReply(
      {
        error: `${openNotice.error}, so it can't tell which change notice to add to; nothing was written. Try again.`
      },
      { status: 500 }
    );
  }

  // Taken after the reads the writes depend on, so a failed read keeps the review;
  // one-shot, so a concurrent apply of the same review finds nothing.
  if (!(await takePanelPlan(planId, { companyId, userId }))) {
    return panelReply(
      { error: "This review has expired — review again" },
      { status: 410 }
    );
  }

  let changeNotice: { id: string; changeNoticeId: string } | null = null;
  let noticeReused = false;
  let noticeSortOrder = 0;
  if (openNotice.data) {
    changeNotice = {
      id: openNotice.data.id,
      changeNoticeId: openNotice.data.changeNoticeId
    };
    noticeReused = true;
    noticeSortOrder = openNotice.data.affectedCount;
    summary.changeNotice = openNotice.data.changeNoticeId;
  } else if (needsNotice) {
    const description = changeNoticeDescriptionJson(
      changeNoticeValues.description
    );
    const inserted = await insertChangeNotice(client, {
      companyId,
      createdBy: userId,
      name: changeNoticeValues.name,
      // Tiptap JSON; omitted, not nulled, when empty.
      ...(description ? { description: description as Json } : {}),
      openDate: datetime
        .today(await sharedService.getCompanyTimeZone(client, companyId))
        .toString()
    });
    if (inserted.error || !inserted.data) {
      return panelReply(
        {
          error: `Couldn't create the change notice (${
            inserted.error?.message ?? "no row returned"
          }); nothing was written. Review and push again.`
        },
        { status: 500 }
      );
    }
    changeNotice = inserted.data;
    summary.changeNotice = inserted.data.changeNoticeId;
  }
  // An item the notice could not take is removed: left in place it is outside
  // change control, and a re-push would reuse it instead of staging it. The
  // service role removes it because the pusher may lack Full on its page.
  const stageInNotice = async (
    label: string,
    itemId: string,
    baseItemId: string | null
  ): Promise<boolean> => {
    if (!changeNotice) return true;
    const staged = await stageChangeNoticeItem(db, {
      changeOrderId: changeNotice.id,
      companyId,
      userId,
      itemId,
      baseItemId,
      sortOrder: noticeSortOrder
    });
    if (!staged.error) {
      noticeSortOrder += 1;
      return true;
    }
    const notice = changeNotice.changeNoticeId;
    const removed = await deleteItem(serviceRole, db, itemId, companyId);
    summary.errors.push(
      removed.error
        ? `${label}: created but not added to change notice ${notice} (${staged.error}), and could not be removed (${removed.error.message}). Delete it in Carbon, then push again.`
        : `${label}: not created, because it could not be added to change notice ${notice} (${staged.error}). Push again.`
    );
    return false;
  };

  for (const decision of decisions) {
    const { item } = decision;
    if (decision.kind === "reuse") {
      summary.reused += 1;
      revisionItemByPartNumber.set(item.partNumber, decision.row);
      const lock = lockedByItemId.get(decision.row.id);
      if (lock) {
        // Also keeps the BOM-child pass from writing its fields.
        fieldEditsApplied.add(item.partNumber);
        summary.skipped.push(
          `${item.partNumber} Rev ${item.revision}: ${lock} Its fields, BOM, model and drawings were left as they are.`
        );
        continue;
      }
      await applyItemFieldEdit(item.partNumber, decision.row);
      continue;
    }

    let row: ReleasePushItemRow | null = null;
    if (decision.kind === "revision") {
      const full = fullBaseById.get(decision.base.id);
      if (!full) {
        summary.errors.push(`${item.partNumber}: failed to read the base item`);
        continue;
      }
      const inserted = await createRevision(client, db, {
        item: full,
        revision: item.revision,
        createdBy: userId,
        active: !changeNotice
      });
      if (inserted.error || !inserted.data) {
        summary.errors.push(
          `${item.partNumber}: ${
            inserted.error?.message ?? "failed to create the revision"
          }`
        );
        continue;
      }
      if (
        !(await stageInNotice(
          `${item.partNumber} Rev ${item.revision}`,
          inserted.data.id,
          decision.base.id
        ))
      ) {
        continue;
      }
      row = {
        id: inserted.data.id,
        readableId: item.partNumber,
        revision: item.revision,
        name: full.name,
        type: full.type,
        defaultMethodType: full.defaultMethodType ?? "Make to Order",
        sourcingType: full.sourcingType ?? null,
        unitOfMeasureCode: full.unitOfMeasureCode ?? "EA"
      };
      created.push({
        partNumber: item.partNumber,
        revision: item.revision,
        itemId: row.id,
        baseItemId: decision.base.id
      });
      summary.revisionsCreated += 1;
    } else {
      // Safe with `upsertPart`'s readback by readableId: no other revision exists.
      const { proposed } = decision;
      const insertedItem = await upsertPart(
        client,
        partInsert(
          proposed,
          companyId,
          userId,
          createdFieldsByPartNumber.get(item.partNumber)
        )
      );
      if (insertedItem.error || !insertedItem.data) {
        summary.errors.push(
          `${item.partNumber}: ${
            insertedItem.error?.message ?? "failed to create the item"
          }`
        );
        continue;
      }
      row = {
        id: insertedItem.data.id as string,
        readableId: item.partNumber,
        revision: item.revision,
        name: proposed.name,
        type: "Part",
        defaultMethodType: proposed.defaultMethodType,
        sourcingType: proposed.sourcingType ?? null,
        unitOfMeasureCode: proposed.unitOfMeasureCode
      };
      await writeCreatedExtras(item.partNumber, row.id, proposed);
      if (
        !(await stageInNotice(
          `${item.partNumber} Rev ${item.revision}`,
          row.id,
          null
        ))
      ) {
        continue;
      }
      created.push({
        partNumber: item.partNumber,
        revision: item.revision,
        itemId: row.id,
        baseItemId: null
      });
      summary.itemsCreated += 1;
    }

    revisionItemByPartNumber.set(item.partNumber, row);
    rememberRow(row);
    await applyItemFieldEdit(item.partNumber, row);
  }

  summary.alreadyPushed = created.length === 0;
  if (changeNotice && !noticeReused && created.length === 0) {
    const dropped = await deleteChangeNotice(
      client,
      db,
      changeNotice.id,
      companyId
    );
    if (dropped.error) {
      summary.errors.push(
        `Change notice ${changeNotice.changeNoticeId} is empty and could not be removed (${dropped.error.message})`
      );
    } else {
      summary.changeNotice = null;
    }
    changeNotice = null;
  }

  // Any BOM read failure skips every BOM write: writing on a partial read
  // duplicates or orphans lines.
  let bomReadFailure: string | null = null;

  const methodByItemId = new Map(baseMethodByItemId);
  try {
    for (const [itemId, method] of await loadActiveMakeMethods(
      client,
      companyId,
      [
        ...[...revisionItemByPartNumber.values()].map((row) => row.id),
        ...created.flatMap((entry) =>
          entry.baseItemId ? [entry.baseItemId] : []
        )
      ]
    )) {
      methodByItemId.set(itemId, method);
    }
  } catch (error) {
    bomReadFailure =
      error instanceof Error ? error.message : "failed to read make methods";
  }

  type BomTarget = {
    item: ReleasePlanItem;
    label: string;
    methodId: string;
    lines: OnshapeBomNode[];
    /** The base method whose Onshape-origin lines the revision copy carries. */
    baseMethodId: string | null;
  };
  const bomTargets: BomTarget[] = [];
  for (const item of bomReadFailure
    ? []
    : modelItems.filter((candidate) => candidate.elementType === 1)) {
    const target = revisionItemByPartNumber.get(item.partNumber);
    if (!target) continue; // creation failed above; error already recorded
    const label = `${item.partNumber} Rev ${item.revision}`;

    const method = methodByItemId.get(target.id);
    if (!method) {
      summary.errors.push(`${label}: no make method found`);
      continue;
    }
    if (method.status === "Active") {
      summary.skipped.push(
        `${label}: make method is released in Carbon, so its BOM was left as it is`
      );
      continue;
    }
    // Reported with its fields above.
    if (lockedByItemId.has(target.id)) continue;

    // null: the review could not read the BOM, so the method is left alone. An
    // empty BOM is [] and is applied.
    const lines = plan.bomLinesByElementId[releaseBomKey(item)];
    if (!lines) {
      summary.skipped.push(
        `${label}: the BOM was not read at review — review and push again`
      );
      continue;
    }

    const createdEntry = created.find(
      (candidate) =>
        candidate.partNumber === item.partNumber &&
        candidate.revision === item.revision
    );
    bomTargets.push({
      item,
      label,
      methodId: method.id,
      lines,
      baseMethodId: createdEntry?.baseItemId
        ? (methodByItemId.get(createdEntry.baseItemId)?.id ?? null)
        : null
    });
  }

  const childItemByPartNumber = new Map<string, ReleasePushItemRow>();
  const childFailed = new Set<string>();
  const releaseItemByPartNumber = new Map(
    modelItems.map((item) => [item.partNumber, item])
  );
  for (const target of bomTargets) {
    for (const child of target.lines) {
      if (!child.partNumber) continue;
      if (
        childItemByPartNumber.has(child.partNumber) ||
        childFailed.has(child.partNumber)
      ) {
        continue;
      }
      // A release item that was held back or failed (its error is reported
      // above) is neither created off the notice nor swapped for another revision.
      const releaseItem = releaseItemByPartNumber.get(child.partNumber);
      if (releaseItem && !revisionItemByPartNumber.has(child.partNumber)) {
        summary.errors.push(
          `${target.label} → ${child.partNumber}: line not written, because ${child.partNumber} Rev ${releaseItem.revision} was not pushed`
        );
        childFailed.add(child.partNumber);
        continue;
      }
      const existingChild =
        revisionItemByPartNumber.get(child.partNumber) ??
        pickBomChildRow(byReadable.get(child.partNumber) ?? [], child.revision)
          .row;
      if (existingChild) {
        childItemByPartNumber.set(child.partNumber, existingChild);
        await applyItemFieldEdit(child.partNumber, existingChild);
        continue;
      }
      const proposed =
        merged.items.get(child.partNumber) ??
        proposeItem(
          {
            partNumber: child.partNumber,
            name: child.name,
            description: child.description,
            revision: child.revision,
            hasChildren: child.children.length > 0,
            standardContent: child.standardContent === true
          },
          plan.options
        );
      const createdChild = await upsertPart(
        client,
        partInsert(
          proposed,
          companyId,
          userId,
          createdFieldsByPartNumber.get(child.partNumber)
        )
      );
      if (createdChild.error || !createdChild.data) {
        summary.errors.push(
          `${target.label} → ${child.partNumber}: ${
            createdChild.error?.message ?? "failed to create the item"
          }`
        );
        childFailed.add(child.partNumber);
        continue;
      }
      const childRow: ReleasePushItemRow = {
        id: createdChild.data.id as string,
        readableId: child.partNumber,
        revision: proposed.revision,
        name: proposed.name,
        type: "Part",
        defaultMethodType: proposed.defaultMethodType,
        sourcingType: proposed.sourcingType ?? null,
        unitOfMeasureCode: proposed.unitOfMeasureCode
      };
      await writeCreatedExtras(child.partNumber, childRow.id, proposed);
      childItemByPartNumber.set(child.partNumber, childRow);
      rememberRow(childRow);
      summary.childrenCreated += 1;
    }
  }

  const madeChildItemIds = [
    ...new Set(
      bomTargets.flatMap((target) =>
        target.lines.flatMap((child) => {
          if (!child.partNumber) return [];
          const row = childItemByPartNumber.get(child.partNumber);
          if (
            child.children.length === 0 &&
            row?.defaultMethodType !== "Make to Order"
          ) {
            return [];
          }
          return row && !methodByItemId.has(row.id) ? [row.id] : [];
        })
      )
    )
  ];
  if (!bomReadFailure) {
    try {
      for (const [itemId, method] of await loadActiveMakeMethods(
        client,
        companyId,
        madeChildItemIds
      )) {
        methodByItemId.set(itemId, method);
      }
    } catch (error) {
      // Without them every sub-assembly line gets a null method and flattens the tree.
      bomReadFailure =
        error instanceof Error
          ? error.message
          : "failed to read the sub-assemblies' make methods";
    }
  }

  // Delete the revision's copies of the base's Onshape lines (manual lines stay),
  // then the lines a previous push of this release wrote.
  const baseMethodIdByTargetMethodId = new Map<string, string>(
    bomTargets.flatMap((target): Array<[string, string]> =>
      target.baseMethodId ? [[target.methodId, target.baseMethodId]] : []
    )
  );
  const copyTargetMethodIds = [...baseMethodIdByTargetMethodId.entries()]
    .filter(([, baseMethodId]) => copiedKeysByBaseMethodId.has(baseMethodId))
    .map(([targetMethodId]) => targetMethodId);
  const targetMethodIds = bomTargets.map((target) => target.methodId);
  const [copies, mapped] = bomReadFailure
    ? [null, null]
    : await Promise.all([
        selectInBatches(copyTargetMethodIds, (batch) =>
          client
            .from("methodMaterial")
            .select("id, makeMethodId, itemId, order, quantity")
            .eq("companyId", companyId)
            .in("makeMethodId", batch)
            // Never dedupe away a correction's material.
            .is("methodCorrectionId", null)
        ),
        selectInBatches(targetMethodIds, (batch) =>
          serviceRole
            .from("externalIntegrationMapping")
            .select("id, entityId")
            .eq("companyId", companyId)
            .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
            .eq("entityType", "methodMaterial")
            .in("metadata->>makeMethodId", batch)
        )
      ]);
  if (!bomReadFailure && (copies?.error || mapped?.error)) {
    bomReadFailure =
      (copies?.error ?? mapped?.error)?.message ?? "failed to read BOM lines";
  }

  if (bomReadFailure) {
    const carriesCopies = created.some((entry) => {
      const baseMethod = entry.baseItemId
        ? baseMethodByItemId.get(entry.baseItemId)
        : undefined;
      return !!baseMethod && copiedKeysByBaseMethodId.has(baseMethod.id);
    });
    summary.errors.push(
      `The released BOMs were not written: Carbon couldn't read what they replace (${bomReadFailure}). Push the release again.${
        carriesCopies
          ? " A revision this push created still carries its base revision's lines — check its bill of materials before pushing again."
          : ""
      }`
    );
    bomTargets.length = 0;
  }

  const toDelete = (copies?.data ?? [])
    .filter((line) => {
      const baseMethodId = baseMethodIdByTargetMethodId.get(line.makeMethodId);
      return (
        !!baseMethodId &&
        copiedKeysByBaseMethodId.get(baseMethodId)?.has(lineKey(line))
      );
    })
    .map((line) => line.id);
  for (const batch of bomReadFailure ? [] : chunkFilterValues(toDelete)) {
    const deduped = await client
      .from("methodMaterial")
      .delete()
      .eq("companyId", companyId)
      .in("id", batch);
    if (deduped.error) {
      summary.errors.push(
        `Could not remove the lines copied from the base revisions (${deduped.error.message}); released BOMs may contain duplicates`
      );
    }
  }

  if (mapped && !bomReadFailure) {
    const failedLineIds = new Set<string>();
    for (const batch of chunkFilterValues(
      mapped.data.map((mapping) => mapping.entityId)
    )) {
      const removedLines = await client
        .from("methodMaterial")
        .delete()
        .eq("companyId", companyId)
        .in("id", batch);
      if (removedLines.error) {
        for (const id of batch) failedLineIds.add(id);
        summary.errors.push(
          `Could not replace the lines a previous release push wrote (${removedLines.error.message}); this push may add a second copy of them`
        );
      }
    }
    for (const batch of chunkFilterValues(
      mapped.data
        .filter((mapping) => !failedLineIds.has(mapping.entityId))
        .map((mapping) => mapping.id)
    )) {
      const removedMappings = await serviceRole
        .from("externalIntegrationMapping")
        .delete()
        .eq("companyId", companyId)
        .in("id", batch);
      if (removedMappings.error) {
        summary.errors.push(
          `Could not clear the ownership records for the replaced released lines (${removedMappings.error.message})`
        );
      }
    }
  }
  summary.methodsTouched += bomTargets.length;

  // One level only: a sub-assembly gets its lines from its own release item.
  for (const target of bomTargets) {
    const { item, label, methodId } = target;
    const lines: OwnedMethodLine[] = [];
    for (const child of target.lines) {
      if (!child.partNumber) {
        summary.skipped.push(
          `${label} → ${child.name ?? child.index}: no part number in Onshape`
        );
        continue;
      }
      const childItem = childItemByPartNumber.get(child.partNumber);
      if (!childItem) continue; // creation failed above; error already recorded

      // A reused Material or Consumable keeps its type; a Tool or Service cannot be a line.
      const itemType = bomLineItemType(childItem);
      if (!itemType) {
        summary.errors.push(
          `${label} → ${child.partNumber}: a ${
            childItem.type ?? "Part"
          } item cannot be a BOM line`
        );
        continue;
      }

      const childMethod =
        child.children.length > 0 ||
        childItem.defaultMethodType === "Make to Order"
          ? methodByItemId.get(childItem.id)
          : null;
      lines.push({
        row: {
          itemId: childItem.id,
          quantity: child.quantity,
          makeMethodId: methodId,
          materialMakeMethodId: childMethod?.id ?? null,
          methodType:
            (childItem.defaultMethodType as OwnedMethodLine["row"]["methodType"]) ??
            (child.children.length > 0
              ? "Make to Order"
              : "Pull from Inventory"),
          sourcingType:
            (childItem.sourcingType as OwnedMethodLine["row"]["sourcingType"]) ??
            "Specified",
          order: lines.length,
          itemType,
          unitOfMeasureCode: childItem.unitOfMeasureCode ?? "EA"
        },
        metadata: {
          makeMethodId: methodId,
          documentId: plan.documentId,
          elementId: item.elementId,
          partNumber: child.partNumber,
          index: child.index,
          releaseId: plan.releaseId
        }
      });
    }
    const written = await insertOwnedMethodLines(db, {
      companyId,
      userId,
      lines
    });
    if (written.error !== null) {
      summary.errors.push(
        `${label}: the released BOM lines were not written (${written.error}); push the release again`
      );
    } else {
      summary.linesWritten += lines.length;
    }
  }

  // An item holds one Onshape link: a reused revision linked to its part or
  // assembly keeps that link, which status and change detection read.
  const reusedIds = decisions
    .filter((decision) => decision.kind === "reuse")
    .map((decision) => decision.row.id);
  const keepsLink = new Set<string>();
  if (reusedIds.length > 0) {
    const links = await selectInBatches(reusedIds, (batch) =>
      serviceRole
        .from("externalIntegrationMapping")
        .select("entityId, externalId")
        .eq("companyId", companyId)
        .eq("integration", ONSHAPE_V2_INTEGRATION_ID)
        .eq("entityType", "item")
        .in("entityId", batch)
    );
    if (links.error) {
      for (const id of reusedIds) keepsLink.add(id);
      summary.errors.push(
        `Could not read the Onshape links of existing revisions (${links.error.message}); they keep their current links`
      );
    } else {
      for (const link of links.data) {
        if (!link.externalId?.startsWith("release:")) {
          keepsLink.add(link.entityId);
        }
      }
    }
  }
  for (const item of modelItems) {
    const row = revisionItemByPartNumber.get(item.partNumber);
    if (!row || keepsLink.has(row.id)) continue;
    const externalId = `release:${plan.releaseId}:${item.partNumber}`;
    const pushedAt = datetime.timestamp();
    const releaseMapping = await swapItemMapping(db, {
      companyId,
      userId,
      itemId: row.id,
      externalId,
      metadata: {
        kind: "release",
        releaseId: plan.releaseId,
        releaseName: plan.releaseName,
        documentId: plan.documentId,
        elementId: item.elementId,
        wv: "v",
        wvId: item.versionId,
        partNumber: item.partNumber,
        revision: item.revision,
        pushedBy: userId,
        pushedAt,
        planId
      }
    });
    if (releaseMapping.error !== null) {
      summary.errors.push(
        `${item.partNumber} Rev ${item.revision}: revision written but not linked to Onshape (${releaseMapping.error}); it is invisible to change detection and to Detach`
      );
    }
  }

  // Make Default repoints every BOM line using a sibling revision to the new one.
  // Not for a staged revision: releasing its notice supersedes the old one instead.
  if (makeDefault && !changeNotice) {
    for (const entry of created) {
      if (!entry.baseItemId) continue; // brand-new item: it is the only revision
      const updated = await updateDefaultRevision(client, {
        id: entry.itemId,
        updatedBy: userId
      });
      if (updated.error) {
        summary.errors.push(
          `${entry.partNumber}: failed to make Rev ${entry.revision} the default`
        );
      } else {
        summary.defaultsUpdated += 1;
      }
    }
  }

  const assetTargets: Array<{
    item: ReleasePlanItem;
    itemId: string;
    kind: "partstudio" | "assembly" | "drawing";
  }> = [];
  for (const item of modelItems) {
    const row = revisionItemByPartNumber.get(item.partNumber);
    // A revision a locked notice holds takes no model; its skip is reported.
    if (!row || lockedByItemId.has(row.id)) continue;
    assetTargets.push({
      item,
      itemId: row.id,
      kind: item.elementType === 1 ? "assembly" : "partstudio"
    });
  }
  for (const drawing of drawingItems) {
    // The drawing's model: in this release, or in Carbon at the revision the plan named.
    const model = drawing.drawingOf;
    const targetId = model
      ? (revisionItemByPartNumber.get(model.partNumber)?.id ??
        model.itemId ??
        null)
      : null;
    if (!targetId) {
      summary.skipped.push(
        model
          ? `${drawing.partNumber}: drawing waits for ${model.partNumber}${
              model.revision ? ` Rev ${model.revision}` : ""
            }, which isn't in Carbon; push its release first`
          : `${drawing.partNumber}: drawing has no matching model item in this release`
      );
      continue;
    }
    const lock = lockedByItemId.get(targetId);
    if (lock) {
      // A model in the release already reported its own skip.
      if (model && targetId === model.itemId) {
        summary.skipped.push(
          `${model.partNumber}${
            model.revision ? ` Rev ${model.revision}` : ""
          }: ${lock} Drawing ${drawing.partNumber} was not added to it.`
        );
      }
      continue;
    }
    assetTargets.push({ item: drawing, itemId: targetId, kind: "drawing" });
  }
  for (const target of assetTargets) {
    const selection: ReleaseExportSelection =
      target.kind === "drawing"
        ? { ok: true }
        : releaseExportSelection(target.item);
    if (!selection.ok) {
      summary.skipped.push(
        `${target.item.partNumber} Rev ${target.item.revision}: ${selection.reason}`
      );
      continue;
    }
    // The event id dedupes a retried apply (each run spends Onshape quota). The
    // writes have landed, so a queue failure is reported, not thrown.
    try {
      await trigger(
        "onshape-panel-sync",
        {
          companyId,
          userId,
          itemId: target.itemId,
          documentId: plan.documentId,
          wvm: "v",
          wvmId: target.item.versionId,
          elementId: target.item.elementId,
          elementKind: target.kind,
          ...(selection.partId ? { partId: selection.partId } : {}),
          ...(selection.configuration
            ? { configuration: selection.configuration }
            : {}),
          assetBaseName: `${target.item.partNumber}-${target.item.revision}`
        },
        { id: `${planId}:${target.itemId}:${target.item.elementId}` }
      );
      if (target.kind === "drawing") summary.drawingsQueued += 1;
    } catch {
      summary.errors.push(
        `${target.item.partNumber} Rev ${target.item.revision}: pushed, but the ${
          target.kind === "drawing" ? "drawing" : "model"
        } export couldn't be queued. Push again to retry the export.`
      );
    }
  }

  // Every other drawing of a released model at the released version, on each
  // model it shows. The release's own drawings went above, under their own
  // part number and revision.
  type ReleaseDrawingTarget = NonNullable<
    Events["carbon/onshape-panel-assets"]["data"]["drawings"]
  >["targets"][number];
  const drawingTargets = assetTargets.flatMap(
    (target): ReleaseDrawingTarget[] => {
      if (target.kind === "drawing") return [];
      const selection = releaseExportSelection(target.item);
      if (!selection.ok) return [];
      return [
        {
          itemId: target.itemId,
          partNumber: target.item.partNumber,
          kind: target.kind,
          documentId: plan.documentId,
          wvm: "v",
          wvmId: target.item.versionId,
          elementId: target.item.elementId,
          ...(selection.partId ? { partId: selection.partId } : {}),
          configuration: normalizeConfiguration(target.item.configuration)
        }
      ];
    }
  );
  const releasedAssemblies = modelItems
    .filter((item) => item.elementType === 1)
    .map((item) => ({
      documentId: plan.documentId,
      wvm: "v" as const,
      wvmId: item.versionId,
      elementId: item.elementId,
      configuration: normalizeConfiguration(item.configuration)
    }));
  const releasedDrawingIds = drawingItems.map((item) => item.elementId);
  if (
    drawingTargets.length > 0 &&
    !(await queueDrawingEvents({
      companyId,
      userId,
      planId,
      idPrefix: `${planId}:release-drawings`,
      targets: drawingTargets,
      assemblies: releasedAssemblies,
      skipElementIds: releasedDrawingIds
    }))
  ) {
    summary.errors.push(
      "The drawings of the released parts couldn't be queued. Push again to retry."
    );
  }

  return panelReply({ summary }, { headers: { "Cache-Control": "no-store" } });
}
export const onshapePanelFieldsLogger = getLogger(
  "erp",
  "settings",
  "onshape",
  "panel-fields"
);

const modeSchema = z.enum(MAPPING_MODES);

const entrySchema = z.object({
  onshapePropertyId: z.string().min(1),
  onshapeName: z.string(),
  valueType: z.string().min(1),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("customField"), fieldId: z.string().min(1) }),
    z.object({ kind: z.literal("item"), field: z.enum(STANDARD_FIELD_IDS) }),
    z.object({ kind: z.literal("identity"), field: z.enum(IDENTITY_FIELDS) }),
    z.object({ kind: z.literal("bomLine"), field: z.enum(BOM_LINE_FIELDS) })
  ]),
  mode: modeSchema,
  translations: z
    .array(
      z.object({
        onshape: z.string().max(255),
        carbon: z.string().nullable()
      })
    )
    .max(100)
    .optional()
});

export const onshapePropertyMapInput = z.object({
  entries: z
    .array(entrySchema)
    .max(100)
    // A duplicate propertyId would make one entry silently win.
    .refine(
      (entries) =>
        new Set(entries.map((e) => e.onshapePropertyId)).size === entries.length
    ),
  descriptionModes: z.object({ name: modeSchema, description: modeSchema }),
  pushDefaults: z.object({
    replenishmentSystem: z.enum(ITEM_REPLENISHMENT_SYSTEMS),
    methodTypeForMake: z.enum(ITEM_METHOD_TYPES),
    methodTypeForBuy: z.enum(ITEM_METHOD_TYPES),
    itemTrackingType: z.enum(ITEM_TRACKING_TYPES),
    unitOfMeasureCode: z.string().min(1).nullable()
  })
});

// The metadata keys `parsePushDefaults` reads. No unit key when the unit is
// left to the company's list.
function pushDefaultsMetadata(defaults: OnshapePushDefaults) {
  return {
    defaultReplenishmentSystem: defaults.replenishmentSystem,
    defaultMethodTypeForMake: defaults.methodTypeForMake,
    defaultMethodTypeForBuy: defaults.methodTypeForBuy,
    defaultItemTrackingType: defaults.itemTrackingType,
    ...(defaults.unitOfMeasureCode
      ? { defaultUnitOfMeasureCode: defaults.unitOfMeasureCode }
      : {})
  };
}

type PropertyMapFieldError = { key: string; errors: string[] };

/** "A, B or C". */
function orList(values: readonly string[]): string {
  return values.length > 1
    ? `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`
    : (values[0] ?? "");
}

/** Replace the property map, the description modes and the push defaults. */
export async function saveOnshapePropertyMap(
  ctx: ServiceContext,
  input: z.infer<typeof onshapePropertyMapInput>
): Promise<PanelReply> {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const { entries } = input;
  const descriptionModes: DescriptionModes = input.descriptionModes;
  const pushDefaults: OnshapePushDefaults = input.pushDefaults;

  // The same pairs the Part form allows; refused here so the saved value is
  // the value pushes use, not one the plan quietly corrects.
  const reconciled = reconcilePushDefaults(pushDefaults);
  if (reconciled.methodTypeForMake !== pushDefaults.methodTypeForMake) {
    return panelReply(
      {
        error: `${pushDefaults.methodTypeForMake} isn't allowed with ${pushDefaults.replenishmentSystem}`
      },
      { status: 422 }
    );
  }
  if (reconciled.methodTypeForBuy !== pushDefaults.methodTypeForBuy) {
    return panelReply(
      {
        error: `${pushDefaults.methodTypeForBuy} isn't allowed for Buy items`
      },
      { status: 422 }
    );
  }

  const fieldErrors: PropertyMapFieldError[] = [];

  // The editor hides unmappable rows; this guards a hand-made payload.
  for (const entry of entries) {
    // A source for Part number, Item, … writes no field: its own rules.
    if (entry.target.kind === "identity" || entry.target.kind === "bomLine") {
      const errors = standardSourceErrors(entry);
      if (errors.length > 0) {
        fieldErrors.push({ key: entry.onshapePropertyId, errors });
      }
      continue;
    }
    if (!Object.hasOwn(MAPPABLE_VALUE_TYPES, entry.valueType)) {
      fieldErrors.push({
        key: entry.onshapePropertyId,
        errors: [`${entry.valueType} properties cannot be mapped`]
      });
    }
  }

  // A target takes one property; each clashing entry names the others.
  const namesByTarget = new Map<string, string[]>();
  for (const entry of entries) {
    const key = targetKey(entry.target);
    namesByTarget.set(key, [
      ...(namesByTarget.get(key) ?? []),
      entry.onshapeName || entry.onshapePropertyId
    ]);
  }
  for (const entry of entries) {
    const own = entry.onshapeName || entry.onshapePropertyId;
    const others = (namesByTarget.get(targetKey(entry.target)) ?? []).filter(
      (name) => name !== own
    );
    if (others.length > 0) {
      fieldErrors.push({
        key: entry.onshapePropertyId,
        errors: [
          `${others.join(", ")} already maps to this Carbon field. A Carbon field takes one property.`
        ]
      });
    }
  }

  const itemEntries = entries.filter((entry) => entry.target.kind === "item");
  let units: Awaited<ReturnType<typeof loadPlanOptions>>["unitsOfMeasure"] = [];
  if (itemEntries.length > 0 || pushDefaults.unitOfMeasureCode) {
    units = (await loadPlanOptions(client, companyId)).unitsOfMeasure;
  }
  if (
    pushDefaults.unitOfMeasureCode &&
    !units.some((unit) => unit.code === pushDefaults.unitOfMeasureCode)
  ) {
    return panelReply(
      {
        error: `${pushDefaults.unitOfMeasureCode} is not a unit of measure in Carbon`
      },
      { status: 422 }
    );
  }
  for (const entry of itemEntries) {
    if (entry.target.kind !== "item") continue;
    const field = standardField(entry.target.field);
    if (!field) continue;
    const errors: string[] = [];
    if (!field.valueTypes.includes(entry.valueType)) {
      errors.push(
        `An Onshape ${entry.valueType} property can't set ${field.label}. It takes ${orList(field.valueTypes)} properties.`
      );
    }
    errors.push(...translationErrors(field, entry.translations ?? [], units));
    if (errors.length > 0) {
      fieldErrors.push({ key: entry.onshapePropertyId, errors });
    }
  }

  const customFieldIds = entries.flatMap((entry) =>
    entry.target.kind === "customField" ? [entry.target.fieldId] : []
  );
  const existingIds = [...new Set(customFieldIds)];
  if (existingIds.length > 0) {
    const existing = await client
      .from("customField")
      .select("id, name, dataTypeId")
      .eq("companyId", companyId)
      .eq("table", "part")
      .in("id", existingIds);
    if (existing.error) {
      onshapePanelFieldsLogger.error("Failed to read custom fields", {
        companyId,
        error: existing.error
      });
      return panelReply(
        { error: "Failed to read custom fields" },
        { status: 500 }
      );
    }
    const fields = new Map((existing.data ?? []).map((row) => [row.id, row]));
    for (const entry of entries) {
      if (entry.target.kind !== "customField") continue;
      const field = fields.get(entry.target.fieldId);
      const dataTypeId = field?.dataTypeId;
      if (field === undefined || dataTypeId === undefined) {
        fieldErrors.push({
          key: entry.onshapePropertyId,
          errors: ["The mapped Carbon field no longer exists"]
        });
      } else if (
        Object.hasOwn(MAPPABLE_VALUE_TYPES, entry.valueType) &&
        !MAPPABLE_VALUE_TYPES[entry.valueType]?.includes(dataTypeId)
      ) {
        const needed = orList(
          (MAPPABLE_VALUE_TYPES[entry.valueType] ?? []).map(
            (id) => CUSTOM_FIELD_TYPE_LABELS[id] ?? String(id)
          )
        );
        fieldErrors.push({
          key: entry.onshapePropertyId,
          errors: [
            `${field.name} is a ${CUSTOM_FIELD_TYPE_LABELS[dataTypeId] ?? "different"} field. An Onshape ${entry.valueType} property needs a ${needed} field.`
          ]
        });
      }
    }
  }
  if (fieldErrors.length > 0) {
    return panelReply(
      { error: "Some field mappings are not valid", fieldErrors },
      { status: 422 }
    );
  }

  // Translations are kept for list item fields only.
  const mapEntries: PropertyMapEntry[] = entries.map((entry) => {
    const field =
      entry.target.kind === "item" ? standardField(entry.target.field) : null;
    return {
      onshapePropertyId: entry.onshapePropertyId,
      onshapeName: entry.onshapeName,
      valueType: entry.valueType,
      target: entry.target,
      mode: entry.mode,
      ...(field?.kind === "list"
        ? {
            translations: (entry.translations ?? []).map((row) => ({
              onshape: row.onshape.trim(),
              carbon: row.carbon
            }))
          }
        : {})
    };
  });

  // Writes only this page's keys (map, modes, push defaults); other writers own
  // the sibling keys. The column is json, hence the casts.
  const db = ctx.asSystem.pg;
  let updatedRows: bigint;
  try {
    const updated = await db
      .updateTable("companyIntegration")
      .set({
        metadata: sql<
          NonNullable<Json>
        >`((jsonb_set(jsonb_set(metadata::jsonb, '{propertyMap}', ${JSON.stringify(
          mapEntries
        )}::jsonb, true), '{descriptionModes}', ${JSON.stringify(
          descriptionModes
        )}::jsonb, true) || ${JSON.stringify(
          pushDefaultsMetadata(pushDefaults)
        )}::jsonb)${
          pushDefaults.unitOfMeasureCode
            ? sql``
            : sql` - 'defaultUnitOfMeasureCode'`
        })::json`
      })
      // The row the panel reads: the active one, else the newest.
      .where("id", "=", (eb) =>
        eb
          .selectFrom("companyIntegration as panel")
          .select("panel.id")
          .where("panel.companyId", "=", companyId)
          .where("panel.id", "in", [...ONSHAPE_PANEL_INTEGRATION_IDS])
          .orderBy("panel.active", "desc")
          .orderBy("panel.updatedAt", "desc")
          .limit(1)
      )
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    updatedRows = updated.numUpdatedRows;
  } catch (error) {
    onshapePanelFieldsLogger.error("Failed to save the property map", {
      companyId,
      error
    });
    return panelReply(
      { error: "Failed to save the property map" },
      { status: 500 }
    );
  }
  if (Number(updatedRows) === 0) {
    return panelReply(
      { error: "Onshape is not connected for this company" },
      { status: 422 }
    );
  }

  // The map is saved; a failed re-read is a warning, not a failed save.
  let definitions: PlanCustomFieldDefinition[] | null = null;
  let warning: string | undefined;
  try {
    definitions = await loadPartCustomFieldDefinitions(client, companyId);
  } catch (error) {
    onshapePanelFieldsLogger.error(
      "Failed to re-read custom fields after saving the map",
      {
        companyId,
        error
      }
    );
    warning =
      "Saved. The custom field list couldn't be refreshed — press Refresh to see the latest fields.";
  }

  return panelReply(
    {
      map: mapEntries,
      descriptionModes,
      pushDefaults,
      definitions,
      ...(warning ? { warning } : {})
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** A panel operation's result, as its route sends it to the panel. */
export function panelResponse(
  result:
    | { data: PanelReply; error: null }
    | { data: null; error: { message: string; status: number } }
) {
  const headers = { "Cache-Control": "no-store" };
  return result.error
    ? data(
        { error: result.error.message },
        { status: result.error.status, headers }
      )
    : data(result.data.body, { status: result.data.status, headers });
}

/**
 * The connected ledger's profile, read now (home currency, multicurrency,
 * sales-tax mode), or null when the integration is no accounting provider or
 * its provider reports none. Throws when the provider cannot be built or its
 * read fails.
 */
export async function readLedgerProfile(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<LedgerProfile | null> {
  const providerId = Object.values(ProviderID).find(
    (id) => id === integrationId
  );
  if (!providerId) return null;
  const integration = await getAccountingIntegration(
    client,
    companyId,
    providerId
  );
  const provider = getProviderIntegration(
    client,
    companyId,
    providerId,
    integration.metadata
  );
  if (!("getLedgerProfile" in provider)) return null;
  return (await provider.getLedgerProfile?.()) ?? null;
}

/** The company's base currency code. */
export function getCompanyBaseCurrencyCode(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("company")
    .select("baseCurrencyCode")
    .eq("id", companyId)
    .single();
}

const integrationTabLogger = getLogger("erp", "integrations-id");

/** A provider account with a code, which every mapping here needs. */
export type MappableProviderAccount = ProviderChartAccount & {
  code: string;
  name: string;
};

/**
 * Account-mapping data for the integration drawer's Account Mapping tab.
 * The @carbon/ee account-mapping services are Kysely-based (DISTINCT +
 * unbounded reads that supabase-js can't express), so they get `db`. Kysely
 * bypasses RLS: the caller has passed the drawer's gate, and every query is
 * companyId-scoped.
 */
export async function getAccountMappingTabData(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string,
  integrationId: string,
  chart: MappableProviderAccount[],
  uses: ReadonlySet<PostingUse>
) {
  const [mappings, proposals, requiredAccountIds, allAccounts, blocking] =
    await Promise.all([
      getAccountMappings(db, { companyId, integration: integrationId }),
      chart.length > 0
        ? matchAccountsByCode(db, {
            companyId,
            integration: integrationId,
            providerAccounts: chart
          })
        : Promise.resolve({ data: [], error: null }),
      loadRequiredMappingAccountIds(db, { companyId, uses }),
      getFullChartMappableAccounts(db, { companyId }),
      getAccountsBlockingSync(client, { companyId, integration: integrationId })
    ]);

  // Don't block the settings drawer on a mapping load failure — render
  // what loaded and log the cause.
  for (const result of [mappings, proposals, allAccounts, blocking]) {
    if (result.error) {
      integrationTabLogger.error("Failed to load account mapping data", {
        error: result.error
      });
    }
  }

  // The tab spans the FULL chart of accounts (getAccountMappings is unscoped and
  // the syncers already see every mapping). The "required" set is badged, and is
  // what must be mapped before sync can be turned on.
  const fullChart = allAccounts.data ?? [];
  const unmapped = selectUnmappedRequiredAccounts({
    requiredAccountIds,
    chart: fullChart,
    mappedAccountIds: new Set(
      (mappings.data ?? [])
        .filter((mapping) => mapping.externalId)
        .map((mapping) => mapping.accountId)
    )
  });
  const unmappedIds = new Set(unmapped.map((account) => account.id));

  return {
    mappings: mappings.data ?? [],
    unmapped,
    chart: chart.map(({ id, code, name }) => ({ id, code, name })),
    proposals: proposals.data ?? [],
    typeProposals: proposeAccountMatchesByType({
      accounts: fullChart.filter((account) => unmappedIds.has(account.id)),
      providerAccounts: chart
    }),
    requiredAccountIds,
    allAccounts: fullChart,
    blocking: blocking.data ?? []
  };
}

/**
 * Tax-rate mapping data for the integration drawer's Tax Rates tab: every
 * active tax code at its charged rate today (0 for Reverse Charge), the
 * retired codes that documents still use, the "no tax code" fallback row
 * (Xero), the provider's rates per direction, the stored mappings, the
 * mappings whose rate the provider no longer offers, the unmapped
 * (code, direction) pairs that hold the sync switch off, and exact-rate
 * proposals. Null for a provider that does not map tax codes (Rillet), so no
 * tab renders. The mapping services are Kysely-based (RLS bypassed) — same
 * auth stance as getAccountMappingTabData.
 */
export async function getTaxRateTabData(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    integrationId: string;
    /** The directions the integration sends documents with a tax code in. */
    sentDirections: TaxDirection[];
  }
) {
  const { companyId, integrationId, sentDirections } = args;
  if (!TAX_RATE_MAPPING_PROVIDERS.has(integrationId)) return null;

  const [provider, codesResult, timeZone, mappingsResult, usageResult] =
    await Promise.all([
      getProviderTaxRateOptions(client, companyId, integrationId),
      getTaxCodesList(client, companyId),
      sharedService.getCompanyTimeZone(client, companyId),
      getTaxCodeMappings(db, { companyId, integration: integrationId }),
      loadTaxCodeUsage(db, companyId).then(
        (data) => ({ data, error: null }),
        (error: unknown) => ({ data: null, error })
      )
    ]);

  // Don't block the settings drawer on a load failure — render what
  // loaded and log the cause.
  for (const result of [codesResult, mappingsResult, usageResult]) {
    if (result.error) {
      integrationTabLogger.error("Failed to load tax rate mapping data", {
        companyId,
        integrationId,
        error: result.error
      });
    }
  }

  const today = datetime.today(timeZone).toString();
  const activeCodes = (codesResult.data ?? []).map((code) => {
    const input = toTaxCodeInput(code);
    return {
      id: code.id,
      name: code.name,
      rate: chargedTaxPercent(input, today),
      reverseCharge: code.calculationType === "Reverse Charge",
      retired: false,
      // A code that starts later charges 0% today: match by rate skips it.
      inForce: effectiveComponents(input, today).length > 0
    };
  });
  const usage = usageResult.data ?? [];
  const activeIds = new Set(activeCodes.map((code) => code.id));
  // A retired code still on open documents parks them until it is mapped.
  const retiredCodes = usage
    .filter(
      (code) =>
        !activeIds.has(code.id) && (code.usedForSales || code.usedForPurchase)
    )
    .map((code) => ({
      id: code.id,
      name: code.name,
      rate: null,
      reverseCharge: code.reverseCharge,
      retired: true
    }));
  const mappings = mappingsResult.data ?? [];
  const noTaxCodeFallback = NO_TAX_CODE_FALLBACK_PROVIDERS.has(integrationId);

  return {
    codes: [...activeCodes, ...retiredCodes],
    noTaxCodeId: noTaxCodeFallback ? NO_TAX_CODE_MAPPING_ID : null,
    options: provider.options,
    optionsError: provider.optionsError,
    mappings,
    // Mapped to a rate the provider no longer offers (archived): sync parks.
    staleMappingKeys: provider.optionsError
      ? []
      : mappings
          .filter(
            (mapping) =>
              !provider.options.some(
                (option) =>
                  option.id === mapping.externalId &&
                  option.direction === mapping.direction
              )
          )
          .map((mapping) =>
            buildTaxCodeMappingEntityId(mapping.taxCodeId, mapping.direction)
          ),
    directions: provider.directions,
    unmapped: computeUnmappedTaxCodes({
      usage,
      mappings,
      directions: sentDirections.filter((direction) =>
        provider.directions.includes(direction)
      )
    }),
    // Exempt and zero-rated lines go out at "no tax" until the fallback is mapped.
    unmappedFallbackDirections: noTaxCodeFallback
      ? unmappedNoTaxCodeDirections(usage, mappings).filter((direction) =>
          sentDirections.includes(direction)
        )
      : [],
    proposals: matchTaxCodesByRate({
      codes: activeCodes,
      options: provider.options,
      mapped: new Set(
        mappings.map((mapping) =>
          buildTaxCodeMappingEntityId(mapping.taxCodeId, mapping.direction)
        )
      )
    })
  };
}

/** A tax rate fraction as the percent the Tax Rates tab shows (0.0825 → "8.25%"). */
function formatTaxRate(rate: number): string {
  return `${round(rate * 100, 4)}%`;
}

/**
 * The refusal for the first mapping whose provider rate charges another
 * percentage than its Carbon code does today, or null. Such a mapping parks
 * every document that uses the code. Reverse Charge codes are left out by the
 * caller: they charge no tax and have their own rule.
 */
export function taxMappingRateMismatch(
  mappings: {
    codeName: string;
    /** The Carbon code's charged rate today, as a fraction. */
    charged: number;
    direction: TaxDirection;
    option: Pick<TaxRateOption, "name" | "rate">;
  }[]
): string | null {
  const mismatch = mappings.find(
    ({ charged, option }) => !equals(charged, option.rate)
  );
  if (!mismatch) return null;
  const { codeName, charged, direction, option } = mismatch;
  return `${codeName} charges ${formatTaxRate(charged)} and ${option.name} charges ${formatTaxRate(option.rate)}. Map it to a ${direction} rate of ${formatTaxRate(charged)}.`;
}

/** The providers that map Carbon tax codes to their own tax rates. */
export const TAX_RATE_MAPPING_PROVIDERS: ReadonlySet<string> = new Set([
  ProviderID.XERO,
  ProviderID.QUICKBOOKS
]);

/**
 * The provider's active tax rates as mapping options, and the directions the
 * company maps codes in (both, except sales only for a US QuickBooks company).
 * Xero's read returns [] on failure, and an organisation always has active
 * rates, so an empty Xero list sets `optionsError` like a thrown read. A
 * failed QuickBooks read answers the sales direction, which every company
 * maps. The settings drawer shows what loaded; saving a mapping refuses when
 * the read fails.
 */
export async function getProviderTaxRateOptions(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<{
  options: TaxRateOption[];
  optionsError: boolean;
  directions: readonly TaxDirection[];
}> {
  try {
    const provider = await getTaxMappingProvider(
      client,
      companyId,
      integrationId
    );
    if (provider.id === ProviderID.XERO) {
      const rates = await provider.client.listTaxRates();
      // listTaxRates answers [] on failure; an organisation always has rates.
      return {
        options: toXeroTaxRateOptions(rates),
        optionsError: rates.length === 0,
        directions: TAX_DIRECTIONS
      };
    }
    const { options, directions } = await provider.client.listTaxRateOptions();
    return { options, optionsError: false, directions };
  } catch (err) {
    getLogger("erp", "settings", "tax-rates").error(
      "Failed to load provider tax rates",
      { companyId, integrationId, error: err }
    );
    return {
      options: [],
      optionsError: true,
      // Which country the QuickBooks company files in is unknown here. Asking
      // for purchase rates would show a US company's mapped codes as unmapped.
      directions:
        integrationId === ProviderID.QUICKBOOKS ? ["sales"] : TAX_DIRECTIONS
    };
  }
}

/**
 * What an accounting integration sends for this company: its posting settings
 * and entity switches, with the families another installed integration posts
 * turned off, and the topology that says which those are.
 */
export async function getEffectivePostingState(
  client: SupabaseClient<Database>,
  args: { companyId: string; integrationId: string; metadata: unknown }
) {
  const installs = await client
    .from("companyIntegration")
    // `metadata` carries the install mode, which decides what a spend
    // provider owns.
    .select("id, active, metadata")
    .eq("companyId", args.companyId);
  if (installs.error) return { data: null, error: installs.error };
  const topology = resolveIntegrationTopology(installs.data);
  return {
    data: {
      ...applyLedgerDelegation({
        settings: resolvePostingSyncSettings(args.metadata),
        syncConfig: resolveSyncConfig(args.metadata),
        topology,
        integrationId: args.integrationId
      }),
      topology
    },
    error: null
  };
}

/**
 * The integration drawer's sync switch, read the way
 * `setIntegrationSyncEnabled` reads it: what the integration sends, and the
 * connection problems that hold the switch off besides mappings.
 */
export async function getAccountingSyncState(
  client: SupabaseClient<Database>,
  args: { companyId: string; integrationId: string; metadata: unknown }
) {
  const [sends, baseCurrency] = await Promise.all([
    getEffectivePostingState(client, args),
    getCompanyBaseCurrencyCode(client, args.companyId)
  ]);
  if (sends.error) return { data: null, error: sends.error };
  if (baseCurrency.error) return { data: null, error: baseCurrency.error };
  return {
    data: {
      sends: sends.data,
      blockers: syncSwitchBlockers({
        metadata: args.metadata,
        baseCurrency: baseCurrency.data.baseCurrencyCode
      })
    },
    error: null
  };
}

/**
 * The directions the company maps tax codes in, for the sync switch's gate:
 * both for Xero, read from the company's country for QuickBooks (sales only
 * in the US, which has no purchase tax).
 */
export async function getProviderTaxDirections(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<
  | { data: readonly TaxDirection[]; error: null }
  | { data: null; error: unknown }
> {
  if (integrationId === ProviderID.XERO) {
    return { data: TAX_DIRECTIONS, error: null };
  }
  try {
    const provider = await getTaxMappingProvider(
      client,
      companyId,
      integrationId
    );
    if (provider.id === ProviderID.XERO) {
      return { data: TAX_DIRECTIONS, error: null };
    }
    return { data: await provider.client.listTaxDirections(), error: null };
  } catch (error) {
    return { data: null, error };
  }
}

async function getTaxMappingProvider(
  client: SupabaseClient<Database>,
  companyId: string,
  integrationId: string
): Promise<
  | { id: typeof ProviderID.XERO; client: XeroProvider }
  | { id: typeof ProviderID.QUICKBOOKS; client: QboProvider }
> {
  const providerId =
    integrationId === ProviderID.XERO ? ProviderID.XERO : ProviderID.QUICKBOOKS;
  const accountingIntegration = await getAccountingIntegration(
    client,
    companyId,
    providerId
  );
  const provider = getProviderIntegration(
    client,
    companyId,
    providerId,
    accountingIntegration.metadata
  );
  return providerId === ProviderID.XERO
    ? { id: ProviderID.XERO, client: provider as XeroProvider }
    : { id: ProviderID.QUICKBOOKS, client: provider as QboProvider };
}

// Strict backflush gaps. Each count and its drawer list share one query, the
// SQL form of `needsPullFrom`, so they cannot disagree.

function methodLinesMissingPullFrom(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  locationIds: string[]
) {
  // A line with no Pull From at a location, or a non-nettable (quarantine) one.
  return db
    .selectFrom("methodMaterial")
    .innerJoin("makeMethod", (join) =>
      join
        .onRef("makeMethod.id", "=", "methodMaterial.makeMethodId")
        .on("makeMethod.companyId", "=", companyId)
        .on("makeMethod.status", "=", "Active")
    )
    .innerJoin("item as component", (join) =>
      join
        .onRef("component.id", "=", "methodMaterial.itemId")
        .on("component.companyId", "=", companyId)
    )
    .where("methodMaterial.companyId", "=", companyId)
    .where("methodMaterial.methodCorrectionId", "is", null)
    .where("methodMaterial.methodType", "!=", "Make to Order")
    .where("methodMaterial.itemType", "in", [...PULLED_ITEM_TYPES])
    .where(
      sql<boolean>`COALESCE("component"."itemTrackingType", 'Inventory') <> 'Non-Inventory'`
    )
    .where(
      sql<boolean>`EXISTS (
        SELECT 1 FROM unnest(${locationIds}::text[]) AS loc
        WHERE COALESCE("methodMaterial"."storageUnitIds" ->> loc, '') = ''
          OR EXISTS (
            SELECT 1 FROM "storageUnit" su
            WHERE su."id" = "methodMaterial"."storageUnitIds" ->> loc
              AND su."companyId" = ${companyId}
              AND su."effectiveNettable" = false
          )
      )`
    );
}

function jobLinesMissingStorageUnit(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  locationIds: string[]
) {
  // A line with no storage unit, or a non-nettable (quarantine) one.
  return db
    .selectFrom("jobMaterial")
    .innerJoin("job", (join) =>
      join
        .onRef("job.id", "=", "jobMaterial.jobId")
        .on("job.companyId", "=", companyId)
        .on("job.status", "in", [...activeJobStatuses])
    )
    .innerJoin("item as component", (join) =>
      join
        .onRef("component.id", "=", "jobMaterial.itemId")
        .on("component.companyId", "=", companyId)
    )
    .where("job.locationId", "in", locationIds)
    .where("jobMaterial.companyId", "=", companyId)
    .where((eb) =>
      eb.or([
        eb("jobMaterial.storageUnitId", "is", null),
        eb(
          "jobMaterial.storageUnitId",
          "in",
          eb
            .selectFrom("storageUnit")
            .select("storageUnit.id")
            .where("storageUnit.companyId", "=", companyId)
            .where("storageUnit.effectiveNettable", "=", false)
        )
      ])
    )
    .where("jobMaterial.methodType", "!=", "Make to Order")
    .where("jobMaterial.itemType", "in", [...PULLED_ITEM_TYPES])
    .where("jobMaterial.requiresBatchTracking", "=", false)
    .where("jobMaterial.requiresSerialTracking", "=", false)
    .where("jobMaterial.quantityToIssue", ">", 0)
    .where(
      sql<boolean>`COALESCE("component"."itemTrackingType", 'Inventory') <> 'Non-Inventory'`
    );
}

export async function getStrictBackflushGapCounts(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{
  data: { methods: number; jobs: number } | null;
  error: Error | null;
}> {
  try {
    // One query at a time: each would otherwise take its own pooled connection.
    const locationIds = (await getPullFromLocations(db, companyId)).map(
      (location) => location.id
    );
    if (locationIds.length === 0) {
      return { data: { methods: 0, jobs: 0 }, error: null };
    }
    const methods = await methodLinesMissingPullFrom(db, companyId, locationIds)
      .select(
        sql<string>`count(DISTINCT "methodMaterial"."makeMethodId")`.as("count")
      )
      .executeTakeFirst();
    const jobs = await jobLinesMissingStorageUnit(db, companyId, locationIds)
      .select(sql<string>`count(DISTINCT "job"."id")`.as("count"))
      .executeTakeFirst();
    return {
      data: {
        methods: Number(methods?.count ?? 0),
        jobs: Number(jobs?.count ?? 0)
      },
      error: null
    };
  } catch (error) {
    return { data: null, error: error as Error };
  }
}

export async function getActiveMethodsMissingPullFrom(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ data: MethodMissingPullFrom[] | null; error: Error | null }> {
  try {
    const locations = await getPullFromLocations(db, companyId);
    if (locations.length === 0) return { data: [], error: null };
    const locationIds = locations.map((location) => location.id);
    const locationName = new Map(
      locations.map((location) => [location.id, location.name])
    );

    const lines = await methodLinesMissingPullFrom(db, companyId, locationIds)
      .innerJoin("item as parent", (join) =>
        join
          .onRef("parent.id", "=", "makeMethod.itemId")
          .on("parent.companyId", "=", companyId)
      )
      .select([
        "makeMethod.id as makeMethodId",
        "makeMethod.version",
        "parent.id as itemId",
        "parent.type as itemType",
        "parent.readableIdWithRevision as readableId",
        "parent.name",
        "methodMaterial.storageUnitIds",
        "component.id as componentId",
        "component.readableIdWithRevision as componentReadableId"
      ])
      .execute();

    // The Pull Froms at these locations that are non-nettable (quarantine),
    // which count as missing too.
    const pullFromAt = (storageUnitIds: unknown, locationId: string) => {
      const value =
        storageUnitIds && typeof storageUnitIds === "object"
          ? (storageUnitIds as Record<string, unknown>)[locationId]
          : undefined;
      return typeof value === "string" && value.length > 0 ? value : null;
    };
    const namedIds = [
      ...new Set(
        lines.flatMap((line) =>
          locationIds.flatMap((id) => pullFromAt(line.storageUnitIds, id) ?? [])
        )
      )
    ];
    const nonNettable = new Set(
      namedIds.length === 0
        ? []
        : (
            await db
              .selectFrom("storageUnit")
              .where("companyId", "=", companyId)
              // One array parameter: a large company can name more units
              // than Postgres allows bound parameters.
              .where(sql<boolean>`"id" = ANY(${namedIds}::text[])`)
              .where("effectiveNettable", "=", false)
              .select("id")
              .execute()
          ).map((unit) => unit.id)
    );

    const methods = new Map<
      string,
      Omit<MethodMissingPullFrom, "materials" | "locations"> & {
        materials: Set<string>;
        locations: Set<string>;
      }
    >();
    for (const line of lines) {
      const method = methods.get(line.makeMethodId) ?? {
        makeMethodId: line.makeMethodId,
        itemId: line.itemId,
        itemType: line.itemType,
        readableId: line.readableId ?? line.itemId,
        name: line.name,
        version: Number(line.version),
        materials: new Set<string>(),
        locations: new Set<string>()
      };
      method.materials.add(line.componentReadableId ?? line.componentId);
      for (const id of missingPullFromLocations(
        line.storageUnitIds,
        locationIds
      ))
        method.locations.add(locationName.get(id) ?? id);
      for (const id of locationIds) {
        const pullFrom = pullFromAt(line.storageUnitIds, id);
        if (pullFrom && nonNettable.has(pullFrom)) {
          method.locations.add(locationName.get(id) ?? id);
        }
      }
      methods.set(line.makeMethodId, method);
    }

    return {
      data: [...methods.values()]
        .map((method) => ({
          ...method,
          materials: [...method.materials].sort(),
          locations: [...method.locations].sort()
        }))
        .sort((a, b) => a.readableId.localeCompare(b.readableId)),
      error: null
    };
  } catch (error) {
    return { data: null, error: error as Error };
  }
}

export async function getOpenJobsMissingStorageUnit(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<{ data: JobMissingStorageUnit[] | null; error: Error | null }> {
  try {
    const locationIds = (await getPullFromLocations(db, companyId)).map(
      (location) => location.id
    );
    if (locationIds.length === 0) return { data: [], error: null };

    const lines = await jobLinesMissingStorageUnit(db, companyId, locationIds)
      .leftJoin("item as jobItem", (join) =>
        join
          .onRef("jobItem.id", "=", "job.itemId")
          .on("jobItem.companyId", "=", companyId)
      )
      .leftJoin("location", (join) =>
        join
          .onRef("location.id", "=", "job.locationId")
          .on("location.companyId", "=", companyId)
      )
      .select([
        "job.id",
        "job.jobId",
        "job.status",
        "jobItem.readableIdWithRevision as readableId",
        "location.name as locationName",
        "component.id as componentId",
        "component.readableIdWithRevision as componentReadableId"
      ])
      .execute();

    const jobs = new Map<
      string,
      Omit<JobMissingStorageUnit, "materials"> & { materials: Set<string> }
    >();
    for (const line of lines) {
      const job = jobs.get(line.id) ?? {
        id: line.id,
        jobId: line.jobId,
        status: line.status,
        readableId: line.readableId,
        locationName: line.locationName,
        materials: new Set<string>()
      };
      job.materials.add(line.componentReadableId ?? line.componentId);
      jobs.set(line.id, job);
    }

    return {
      data: [...jobs.values()]
        .map((job) => ({ ...job, materials: [...job.materials].sort() }))
        .sort((a, b) => a.jobId.localeCompare(b.jobId)),
      error: null
    };
  } catch (error) {
    return { data: null, error: error as Error };
  }
}

/**
 * The record a document prints, for the "Edit document" modal: its readable
 * number, whether it is locked, whether it prints lines whose part numbers a
 * pick sets and whether they can change, and the notes its Notes block prints. Read with the caller's client, so a record
 * the caller cannot see is not found.
 */
export async function getDocumentEditRecord(
  client: SupabaseClient<Database>,
  companyId: string,
  documentType: DocumentEditType,
  documentId: string
) {
  const record = DOCUMENT_EDIT_RECORDS[documentType];
  const noLinesWhen = record.partNumberLines?.noLinesWhen;
  const { data, error } = await client
    .from(record.table as "purchaseOrder")
    .select(
      ["status", record.readableId, record.notesColumn, noLinesWhen?.column]
        .filter(Boolean)
        .join(", ")
    )
    .eq("id", documentId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (error || !data) return { data: null, error };
  const row = data as unknown as Record<string, unknown>;
  const status = row.status as string | null;

  return {
    data: {
      label: String(row[record.readableId] ?? documentId),
      locked: record.isLocked(status),
      partNumbersShown:
        !!record.partNumberLines &&
        !noLinesWhen?.values.includes(String(row[noLinesWhen.column])),
      partNumbersLocked:
        !record.partNumberLines ||
        partNumberLinesRefusal(documentType, status) !== null,
      notes: record.notesColumn
        ? ((row[record.notesColumn] as JSONContent | null) ?? null)
        : null
    },
    error: null
  };
}

/**
 * The part number choices of a document's item lines, summed up for the Edit
 * document select: their common choice, "mixed", or null for legacy lines, and
 * how many lines there are. Lines with no item print no part number.
 */
export async function getDocumentPartNumberLines(
  client: SupabaseClient<Database>,
  companyId: string,
  documentType: DocumentEditType,
  documentId: string
) {
  const partNumberLines = DOCUMENT_EDIT_RECORDS[documentType].partNumberLines;
  if (!partNumberLines) return { data: null, error: null };
  const lines = await fetchAllFromTable<{
    partNumberDisplay: PartNumberDisplay | null;
  }>(client, partNumberLines.table, "id, partNumberDisplay", (query) =>
    query
      .eq(partNumberLines.documentColumn, documentId)
      .eq("companyId", companyId)
      .not("itemId", "is", null)
      .order("id")
  );
  if (lines.error) return { data: null, error: lines.error };
  return {
    data: {
      summary: summarizePartNumberDisplay(
        lines.data.map((line) => line.partNumberDisplay)
      ),
      count: lines.data.length
    },
    error: null
  };
}

/**
 * Save one document's edits and, when given, its notes, together. An empty edit
 * deletes the row, so the document follows the template again. Writes nothing and
 * says why when the record is locked or gone.
 */
export async function saveDocumentEditRow(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    documentType: DocumentEditType;
    documentId: string;
    edit: DocumentEdit;
    notes?: JSONContent | null;
    /** The modal's pick for every item line of the document. */
    partNumberDisplay?: PartNumberDisplay;
    userId: string;
  }
) {
  const { companyId, documentType, documentId, edit, userId } = args;
  const now = datetime.timestamp();
  const record = DOCUMENT_EDIT_RECORDS[documentType];

  return withTransaction(db, async (trx) => {
    // Lock the record row while the edit is written: a finalize that runs at the
    // same time waits for this save, or this save sees the record locked.
    const current = await trx
      .selectFrom(record.table as "purchaseOrder")
      .select("status")
      .where("id", "=", documentId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!current) return "notFound" as const;
    if (record.isLocked(current.status)) return "locked" as const;
    if (args.partNumberDisplay !== undefined) {
      const refusal = partNumberLinesRefusal(documentType, current.status);
      if (refusal) return { refusal };
    }

    if (isEmptyDocumentEdit(edit)) {
      await trx
        .deleteFrom("documentEdit")
        .where("companyId", "=", companyId)
        .where("documentType", "=", documentType)
        .where("documentId", "=", documentId)
        .execute();
    } else {
      await trx
        .insertInto("documentEdit")
        .values({
          companyId,
          documentType,
          documentId,
          blocks: jsonb(edit.blocks),
          settings: jsonb(edit.settings),
          createdBy: userId
        })
        .onConflict((oc) =>
          oc.columns(["companyId", "documentType", "documentId"]).doUpdateSet({
            blocks: jsonb(edit.blocks),
            settings: jsonb(edit.settings),
            updatedBy: userId,
            updatedAt: now
          })
        )
        .execute();
    }

    if (args.notes !== undefined && record.notesColumn) {
      // The record's own notes column: the same text its page edits.
      await trx
        .updateTable(record.table as "purchaseOrder")
        .set({
          [record.notesColumn]: jsonb(args.notes ?? {}),
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", documentId)
        .where("companyId", "=", companyId)
        .execute();
    }

    if (args.partNumberDisplay !== undefined && record.partNumberLines) {
      // Every item line takes the one choice the modal made.
      await trx
        .updateTable(record.partNumberLines.table as "purchaseOrderLine")
        .set({
          partNumberDisplay: args.partNumberDisplay,
          updatedBy: userId,
          updatedAt: now
        })
        .where(
          record.partNumberLines.documentColumn as "purchaseOrderId",
          "=",
          documentId
        )
        .where("companyId", "=", companyId)
        .where("itemId", "is not", null)
        .execute();
    }
    return "saved" as const;
  });
}

/**
 * Give a document the edits another carries: a quote revision prints like the
 * quote it revises, and a drafted rental invoice like its agreement's invoice
 * edit. `mapValueEdits` maps the source's value edits onto the copy's rows.
 * Nothing happens when the source has none.
 */
export async function copyDocumentEdit(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    from: { documentType: DocumentEditType; documentId: string };
    to: { documentType: DocumentEditType; documentId: string };
    userId: string;
    mapValueEdits: (edits: ValueEdits | undefined) => ValueEdits | undefined;
  }
) {
  const source = await db
    .selectFrom("documentEdit")
    .select(["blocks", "settings"])
    .where("companyId", "=", args.companyId)
    .where("documentType", "=", args.from.documentType)
    .where("documentId", "=", args.from.documentId)
    .executeTakeFirst();
  if (!source) return;

  const settings = (source.settings ?? {}) as { valueEdits?: ValueEdits };
  await db
    .insertInto("documentEdit")
    .values({
      companyId: args.companyId,
      documentType: args.to.documentType,
      documentId: args.to.documentId,
      blocks: jsonb(source.blocks),
      settings: jsonb({
        ...settings,
        valueEdits: args.mapValueEdits(settings.valueEdits)
      }),
      createdBy: args.userId
    })
    .onConflict((oc) =>
      oc.columns(["companyId", "documentType", "documentId"]).doNothing()
    )
    .execute();
}

// Backups

// Company backup data access. Export is enqueued server-side
// (exportCompanyBackup in backups.server.ts) and runs in the
// carbon/company-export inngest job. Restore is also enqueued server-side (see
// backups.server.ts) and tracked via the externalIntegrationMapping marker
// (getCompanyRestoreRuns).

// A backup is a folder `exports/<name>/` of small objects: `manifest.json`, one
// `tables/<table>.ndjson.gz` per table, and `assets/<path>` files. Pre-restore
// snapshots use the same layout under a `_pre-restore-*` name. Must match the
// `backup*Path` helpers in packages/jobs/.../company-backup.ts.
const SNAPSHOT_PREFIX = "_pre-restore-";

/**
 * One FK edge whose rows escape company scope, as the export/restore jobs record
 * it in their failure marker. Typed here rather than imported from `@carbon/jobs`
 * — the app must not pull job internals (and Node `Buffer` with them) into its
 * bundle.
 */
export type ScopeViolationSummary = {
  table: string;
  column: string;
  refTable: string;
  rows: number;
};
/** Supabase storage caps a `list` call; page until a short page comes back. */
const BACKUP_LIST_PAGE_SIZE = 100;
const BACKUP_LIST_MAX_PAGES = 50;

/**
 * Remove every object under a prefix (recursing into folders) so a deleted
 * backup actually releases its bucket space rather than orphaning files.
 */
export type CompanyBackupSummary = {
  /** Backup folder name (also the restore `source` identifier). */
  name: string;
  /** "ready" once manifest.json (the last-written commit marker) exists;
   *  "pending" while the export is still writing the folder. */
  status: "ready" | "pending";
  exportedAt: string | null;
  label: string | null;
  rows: number;
  /** Total bundled asset bytes (the bulk of a backup's footprint). */
  sizeBytes: number;
  /**
   * "Would this backup restore into TODAY's schema?" — computed live against
   * the current schema by `getCompanyBackups` (settings.service.ts) on every
   * load, never stored. The hard refusal is still `assertBackupImportable`
   * inside the restore job; this is the same diff, disclosed upfront.
   *
   * `null` when the schema could not be read (database unreachable, pool
   * exhausted). That is "we did not check", NOT "clean" — the row shows no
   * badge and the restore screen says so. Never substitute a `ready` verdict
   * here: claiming a backup is restorable without comparing anything is the
   * exact failure this whole computation replaced.
   */
  compatibility: {
    status: BackupCompatibilityStatus;
    findings: CompatibilityFinding[];
  } | null;
  /** Per-edge breakdown of what a `skipCorrupted` export left out; `[]` for a full export. */
  excludedRows: NonNullable<Manifest["excludedRows"]>;
  /** DISTINCT excluded rows per table — sum this, never `excludedRows`. */
  excludedRowsByTable: RowsByTable[];
};

/**
 * List a company's backup folders (`exports/<name>/`, snapshots excluded),
 * reading each manifest for its metadata. Storage layer only: `compatibility`
 * is a placeholder here — `getCompanyBackups` in settings.service.ts computes
 * the real verdict from the returned `manifest` (server-only, since it needs
 * `@carbon/jobs/backups` and a schema read) and strips it before the loader
 * returns.
 */
export async function listCompanyBackupFolders(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<{
  data: (CompanyBackupSummary & { manifest: Manifest | null })[] | null;
  error: Error | null;
}> {
  // Paged: storage caps a list call, and an un-listed backup can be neither
  // restored nor deleted. The page cap only guards a misbehaving storage
  // response from looping forever.
  const entries: Awaited<
    ReturnType<ReturnType<typeof client.storage.from>["list"]>
  >["data"] = [];
  for (let page = 0; page < BACKUP_LIST_MAX_PAGES; page++) {
    const { data, error } = await client.storage
      .from(companyId)
      .list("exports", {
        limit: BACKUP_LIST_PAGE_SIZE,
        offset: page * BACKUP_LIST_PAGE_SIZE
      });
    if (error) return { data: null, error };
    entries.push(...(data ?? []));
    if ((data?.length ?? 0) < BACKUP_LIST_PAGE_SIZE) break;
  }

  const folders = entries.filter(
    (e) => e.id === null && !e.name.startsWith(SNAPSHOT_PREFIX)
  );

  const backups = await Promise.all(
    folders.map(
      async (
        folder
      ): Promise<CompanyBackupSummary & { manifest: Manifest | null }> => {
        const summary: CompanyBackupSummary & { manifest: Manifest | null } = {
          name: folder.name,
          status: "pending",
          exportedAt: null,
          label: null,
          rows: 0,
          sizeBytes: 0,
          compatibility: null,
          excludedRows: [],
          excludedRowsByTable: [],
          manifest: null
        };
        const mf = await client.storage
          .from(companyId)
          .download(`exports/${folder.name}/manifest.json`);
        if (mf.error) {
          // A running export has no manifest yet; either way the backup stays
          // "pending" and listed, so the user can still delete it.
          if (!(await isStorageNotFound(mf.error))) {
            log.warning("Failed to read a backup manifest", {
              companyId,
              folder: folder.name,
              error: mf.error
            });
          }
        } else if (mf.data) {
          try {
            const m = JSON.parse(await mf.data.text()) as Manifest;
            summary.status = "ready";
            summary.exportedAt = m.exportedAt ?? null;
            summary.label = m.label ?? null;
            summary.rows = (m.tables ?? []).reduce(
              (sum, t) => sum + (t.rows ?? 0),
              0
            );
            summary.sizeBytes = (m.storage ?? [])
              .filter((x) => x.included)
              .reduce((sum, x) => sum + (x.size ?? 0), 0);
            summary.excludedRows = m.excludedRows ?? [];
            summary.excludedRowsByTable = m.excludedRowsByTable ?? [];
            summary.manifest = { ...m, tables: m.tables ?? [] };
          } catch {
            // Manifest present but unreadable — treat as a partial/aborted
            // export (stays "pending"); still listed so the user can delete it.
          }
        }
        return summary;
      }
    )
  );

  backups.sort((a, b) =>
    (b.exportedAt ?? "").localeCompare(a.exportedAt ?? "")
  );
  return { data: backups, error: null };
}

/** Delete a backup — the whole `exports/<name>/` folder (data + manifest + assets). */
export async function deleteCompanyBackup(
  client: SupabaseClient<Database>,
  companyId: string,
  name: string
) {
  try {
    await removeBucketPrefix(client, companyId, `exports/${name}`, {
      strict: true
    });
    return { error: null as Error | null };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error(String(err)) };
  }
}

/**
 * Pending in-place restore runs. One marker row per restore (integration =
 * 'company-restore'), holding the pre-restore snapshot path in metadata. A row
 * exists between the restore completing and the user keeping or reverting it.
 */
export async function getCompanyRestoreRuns(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const markers = await client
    .from("externalIntegrationMapping")
    .select("entityId, metadata, createdAt")
    .eq("integration", "company-restore")
    .eq("companyId", companyId)
    .order("createdAt", { ascending: false });

  if (markers.error) return { data: null, error: markers.error };

  const runs = (markers.data ?? []).map((m) => {
    const meta = (m.metadata ?? {}) as {
      restoreRunId?: string;
      status?: "running" | "ready" | "failed" | "reverting";
      rows?: number;
      label?: string | null;
      error?: string | null;
      startedAt?: string;
      progress?: { phase: string; done: number; total: number };
      filePath?: string;
      includeStorage?: "none" | "all";
      reason?: "scope-violations";
      violations?: ScopeViolationSummary[];
      violationRowsByTable?: RowsByTable[];
    };
    return {
      restoreRunId: meta.restoreRunId ?? m.entityId,
      status: meta.status ?? "running",
      rows: meta.rows ?? 0,
      label: meta.label ?? null,
      error: meta.error ?? null,
      progress: meta.progress ?? null,
      startedAt: meta.startedAt ?? m.createdAt,
      // Why it failed + what it was restoring, so the recovery action can
      // restart the same restore once the live data is fixed.
      reason: meta.reason ?? null,
      violations: meta.violations ?? [],
      violationRowsByTable: meta.violationRowsByTable ?? [],
      filePath: meta.filePath ?? null,
      includeStorage: meta.includeStorage ?? null
    };
  });

  return { data: runs, error: null };
}

/**
 * The one-per-company marker row for a long-running job, or null when none.
 * Shared by the export and demo-template readers below: both are a single row
 * keyed on `integration`, whose `metadata` JSON the job owns. `createdAt` comes
 * back too, as the fallback for a marker written before its first heartbeat.
 */
async function readIntegrationMarker(
  client: SupabaseClient<Database>,
  companyId: string,
  integration: "company-export" | "company-template"
): Promise<{
  data: { meta: Record<string, unknown>; createdAt: string } | null;
  error: Error | null;
}> {
  const marker = await client
    .from("externalIntegrationMapping")
    .select("metadata, createdAt")
    .eq("integration", integration)
    .eq("companyId", companyId)
    .maybeSingle();

  if (marker.error) return { data: null, error: marker.error };
  if (!marker.data) return { data: null, error: null };

  return {
    data: {
      meta: (marker.data.metadata ?? {}) as Record<string, unknown>,
      createdAt: marker.data.createdAt
    },
    error: null
  };
}

export type CompanyExportRun = {
  status: "running" | "failed";
  progress: { phase: string; done: number; total: number } | null;
  startedAt: string | null;
  error: string | null;
  /** "scope-violations" = the closure guard refused; the only failure with a skip recovery. */
  reason: "scope-violations" | null;
  /** Per-edge breakdown for the details popover. */
  violations: ScopeViolationSummary[];
  /** DISTINCT rows per table — sum this for anything a user reads. */
  violationRowsByTable: RowsByTable[];
  /** What the failed run asked for, so the retry can reuse it. */
  label: string | null;
  includeStorage: "none" | "all" | null;
};

/**
 * The current export marker, or null when none. One marker per company
 * (integration = 'company-export'), written by the export job: absent = not
 * running (the new backup appearing in the list is what signals completion),
 * "running" = in flight, "failed" = the last export died and the user hasn't
 * dismissed it yet.
 */
export async function getCompanyExportRun(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<{
  data: CompanyExportRun | null;
  error: Error | null;
}> {
  const marker = await readIntegrationMarker(
    client,
    companyId,
    "company-export"
  );
  if (marker.error || !marker.data) return { data: null, error: marker.error };

  const meta = marker.data.meta as {
    status?: "running" | "failed";
    startedAt?: string;
    progress?: { phase: string; done: number; total: number };
    error?: string;
    reason?: "scope-violations";
    violations?: ScopeViolationSummary[];
    violationRowsByTable?: RowsByTable[];
    label?: string | null;
    includeStorage?: "none" | "all";
  };
  return {
    data: {
      status: meta.status ?? "running",
      progress: meta.progress ?? null,
      startedAt: meta.startedAt ?? marker.data.createdAt,
      error: meta.error ?? null,
      reason: meta.reason ?? null,
      violations: meta.violations ?? [],
      violationRowsByTable: meta.violationRowsByTable ?? [],
      label: meta.label ?? null,
      includeStorage: meta.includeStorage ?? null
    },
    error: null
  };
}

export type CompanyTemplateRun = {
  templateRunId: string;
  status: "running" | "ready" | "failed" | "reverting";
  datasetKey: string | null;
  startedAt: string | null;
  error: string | null;
  /** Phase + done/total while the apply or revert is in flight. */
  progress: { phase: string; done: number; total: number } | null;
  /** Whether a pre-apply snapshot exists yet — the UI offers a revert retry on a
   *  stalled run only when there is actually something to put back. */
  hasSnapshot: boolean;
  reason: "scope-violations" | null;
  violations: ScopeViolationSummary[];
  violationRowsByTable: RowsByTable[];
};

/**
 * The current demo-template marker, or null when none. Written by the
 * company-template job: absent = no demo data change is outstanding, "running" =
 * in flight, "ready" = applied and waiting on a keep/revert decision,
 * "reverting" = the undo is in flight, "failed" = it did not land and the user
 * hasn't dismissed it yet.
 *
 * The metadata shape is typed here rather than imported from `@carbon/jobs` —
 * the app must not pull job internals (and Node `Buffer` with them) into its
 * bundle.
 */
export async function getCompanyTemplateRun(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<{
  data: CompanyTemplateRun | null;
  error: Error | null;
}> {
  const marker = await readIntegrationMarker(
    client,
    companyId,
    "company-template"
  );
  if (marker.error || !marker.data) return { data: null, error: marker.error };

  const meta = marker.data.meta as {
    templateRunId?: string;
    status?: "running" | "ready" | "failed" | "reverting";
    datasetKey?: string;
    startedAt?: string;
    error?: string;
    progress?: { phase: string; done: number; total: number } | null;
    snapshotPath?: string;
    reason?: "scope-violations" | null;
    violations?: ScopeViolationSummary[] | null;
    violationRowsByTable?: RowsByTable[] | null;
  };

  // Only whether a snapshot EXISTS is projected, never where — the job owns its
  // lifecycle end to end, and the client has no use for the location.
  return {
    data: {
      templateRunId: meta.templateRunId ?? "",
      status: meta.status ?? "running",
      datasetKey: meta.datasetKey ?? null,
      startedAt: meta.startedAt ?? marker.data.createdAt,
      error: meta.error ?? null,
      progress: meta.progress ?? null,
      hasSnapshot: Boolean(meta.snapshotPath),
      reason: meta.reason ?? null,
      violations: meta.violations ?? [],
      violationRowsByTable: meta.violationRowsByTable ?? []
    },
    error: null
  };
}

// Integration OAuth

type IntegrationOAuthConfig = {
  authUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
};

export function buildIntegrationOAuthUrl(
  oauth: IntegrationOAuthConfig,
  state: string | undefined,
  origin: string
): string | null {
  if (!state) return null;

  const url = new URL(oauth.authUrl);
  url.searchParams.set("client_id", oauth.clientId);
  url.searchParams.set("redirect_uri", `${origin}${oauth.redirectUri}`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  url.searchParams.set("scope", oauth.scopes.join(" "));
  return url.toString();
}

export type IntegrationRole = "accounting" | "spend" | "oee";

/** Several OEE providers may be active at once, so the role has no incumbent. */
export function takesRoleSlot(
  role: IntegrationRole | undefined
): role is Exclude<IntegrationRole, "oee"> {
  return role !== undefined && role !== "oee";
}

/** The mode and scopes of a connect, or why it is refused before consent. */
export function planIntegrationConnect(args: {
  integrationId: string;
  scopes: readonly string[];
  modes: readonly {
    id: string;
    scopes: readonly string[];
    settingScopes?: Readonly<Record<string, readonly string[]>>;
  }[];
  requestedMode: string | null;
  /** The settings stored on this integration's install, if it has one. */
  stored?: unknown;
  /** The integrations that share this one's role slot. */
  roleIds: readonly string[];
  /** The company's active integrations. */
  activeIds: readonly (string | null)[];
}):
  | { error: "role-conflict" | "invalid-mode"; conflictsWith?: string }
  | { mode: string | undefined; scopes: readonly string[] } {
  const incumbent = args.activeIds.find(
    (id) => id && id !== args.integrationId && args.roleIds.includes(id)
  );
  if (incumbent) return { error: "role-conflict", conflictsWith: incumbent };

  if (args.modes.length === 0) return { mode: undefined, scopes: args.scopes };
  // An unrecognised or absent mode is an ERROR, never a silent default. Falling
  // back to the first mode would request `accounting:write` against a customer
  // who chose push-only — exactly the thing the mode exists to prevent.
  const chosen = args.modes.find((mode) => mode.id === args.requestedMode);
  if (!chosen) return { error: "invalid-mode" };
  const stored = (args.stored ?? {}) as Record<string, unknown>;
  const turnedOn = Object.entries(chosen.settingScopes ?? {}).flatMap(
    ([setting, scopes]) =>
      stored[setting] === true || stored[setting] === "true" ? scopes : []
  );
  return {
    mode: chosen.id,
    scopes: [...new Set([...chosen.scopes, ...turnedOn])]
  };
}

/**
 * An OAuth integration whose connect asks for a mode or an environment is
 * installed only by its consent (`api+/integrations.$id.connect`): saving its
 * settings first would show it installed with no connection.
 */
export function installsOnlyThroughConsent(
  integration: object,
  active: boolean
): boolean {
  if (active || !("oauth" in integration) || !integration.oauth) return false;
  const { modes, connectStep } = integration as {
    modes?: readonly unknown[];
    connectStep?: unknown;
  };
  return (modes?.length ?? 0) > 0 || !!connectStep;
}

/** The connect step's choices as the connect form posts them. */
export type IntegrationConnectAppRequest = {
  environment?: string;
  /** `carbon` for the deployment's app, `own` for the company's. */
  app?: string;
  clientId?: string;
  clientSecret?: string;
  /** The person confirmed the company is a test company. */
  testCompany?: boolean;
};

/**
 * The environment and OAuth app of a connect, or why it is refused before
 * consent. `authorize` is all the consent URL needs; the own app's secret is
 * kept apart from it so it can only be staged in the vault.
 */
export function planIntegrationConnectApp(
  args: {
    step: {
      environments: readonly {
        id: string;
        authUrl: string;
        testData?: boolean;
      }[];
      carbonAppEnvironment: string;
    };
    /** The deployment's app, empty when it has none. */
    carbonClientId: string;
    /**
     * The company's install. `synced`: documents synced in its environment,
     * read only when the connect names another.
     */
    installed?: { active: boolean; environment: string; synced?: boolean };
  } & IntegrationConnectAppRequest
):
  | {
      error:
        | "invalid-environment"
        | "environment-locked"
        | "environment-synced"
        | "test-company-required"
        | "invalid-app"
        | "app-required";
    }
  | {
      environment: string;
      authorize: { authUrl: string; clientId: string };
      ownApp?: { clientId: string; clientSecret: string };
    } {
  const environment = args.step.environments.find(
    (e) => e.id === args.environment
  );
  if (!environment) return { error: "invalid-environment" };
  if (args.installed && args.installed.environment !== environment.id) {
    // A live install moves to another environment only through an uninstall,
    // which takes its connection down at the provider first.
    if (args.installed.active) return { error: "environment-locked" };
    // After documents synced, a move would leave one environment's data in
    // the books beside the other's.
    if (args.installed.synced) return { error: "environment-synced" };
  }
  // Demo data posts to the company's books like real data.
  if (environment.testData && !args.testCompany) {
    return { error: "test-company-required" };
  }

  if (args.app === "carbon") {
    // The deployment's app is registered in one environment; its client id is
    // refused everywhere else, after the customer has already been sent there.
    if (
      environment.id !== args.step.carbonAppEnvironment ||
      !args.carbonClientId
    ) {
      return { error: "invalid-app" };
    }
    return {
      environment: environment.id,
      authorize: {
        authUrl: environment.authUrl,
        clientId: args.carbonClientId
      }
    };
  }

  if (args.app !== "own") return { error: "invalid-app" };
  const clientId = args.clientId?.trim() ?? "";
  const clientSecret = args.clientSecret?.trim() ?? "";
  if (
    !clientId ||
    !clientSecret ||
    clientId.length > OWN_APP_FIELD_MAX_LENGTH ||
    clientSecret.length > OWN_APP_FIELD_MAX_LENGTH
  ) {
    return { error: "app-required" };
  }
  return {
    environment: environment.id,
    authorize: { authUrl: environment.authUrl, clientId },
    ownApp: { clientId, clientSecret }
  };
}

/** Why a connect is refused before consent: a code the integrations page explains. */
export type IntegrationConnectRefusal = {
  integrationId?: string;
  error: string;
  conflictsWith?: string;
};

/**
 * Start an OAuth connect: everything checked before consent, the company's
 * own app staged in the vault when the connect step names one, the signed
 * state issued, and the provider's consent URL built.
 *
 * `step` is the connect step's posted choice. Without it the connect starts
 * from a link, which an integration with a connect step refuses: its choice
 * may carry a client secret.
 *
 * A staged app the connect then cannot use is removed before the refusal.
 *
 * @param issueState - Signs the state and sets its cookie, keeping the other
 * integrations' pending states in the request's cookie.
 */
export async function startIntegrationConnect(
  db: Kysely<KyselyDatabase>,
  serviceRole: SupabaseClient<Database>,
  caller: {
    client: SupabaseClient<Database>;
    companyId: string;
    userId: string;
    email: string;
  },
  request: {
    integrationId: string | undefined;
    mode: string | undefined;
    step?: IntegrationConnectAppRequest;
  },
  issueState: (
    payload: OAuthStatePayload & OAuthStateExtras
  ) => Promise<{ state: string; cookie: string }>
): Promise<
  | { refused: IntegrationConnectRefusal }
  | { authorizeUrl: string; cookie: string }
> {
  const { companyId, userId } = caller;
  const integration = availableIntegrations.find(
    (i) => i.id === request.integrationId
  );
  if (!integration) return { refused: { error: "not-found" } };
  const integrationId = integration.id;
  const refused = (error: string, conflictsWith?: string) => ({
    refused: { integrationId, error, conflictsWith }
  });

  const oauth: OAuthConfig | undefined =
    "oauth" in integration ? integration.oauth : undefined;
  if (!oauth) return refused("not-oauth");

  if (
    await isIntegrationInstallWithheld(caller.client, {
      companyId,
      integrationId,
      email: caller.email,
      userId
    })
  ) {
    return refused("coming-soon");
  }

  const { connectStep, resolveConnectTarget, providerRole, modes } =
    integration as {
      connectStep?: OAuthConnectStep;
      resolveConnectTarget?: (metadata: unknown) => OAuthConnectTarget;
      providerRole?: IntegrationRole;
      modes?: Array<{
        id: string;
        scopes: readonly string[];
        settingScopes?: Readonly<Record<string, readonly string[]>>;
      }>;
    };

  // The active rows, for the role slot, and this integration's own row, for
  // its install, in one read. A failed read must not pass as a free slot.
  let rows: { id: string; active: boolean | null; metadata: unknown }[];
  try {
    rows = await db
      .selectFrom("companyIntegration")
      .select(["id", "active", "metadata"])
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.or([eb("active", "=", true), eb("id", "=", integrationId)])
      )
      .execute();
  } catch (error) {
    integrationInstallLogger.error(
      "Failed to read the company's integrations before a connect",
      { companyId, integrationId, error }
    );
    return refused("connect-failed");
  }

  // Refuse before consent when the role slot is taken. The database enforces
  // it too (`companyIntegration_single_active_role`), but refusing AFTER the
  // customer authorized at the provider leaves a live grant and no install.
  const plan = planIntegrationConnect({
    integrationId,
    scopes: oauth.scopes,
    modes: modes ?? [],
    requestedMode: request.mode ?? null,
    stored: rows.find((row) => row.id === integrationId)?.metadata,
    roleIds: takesRoleSlot(providerRole)
      ? getIntegrationIdsByRole(providerRole)
      : [],
    activeIds: rows.filter((row) => row.active).map((row) => row.id)
  });
  if ("error" in plan) return refused(plan.error, plan.conflictsWith);

  const hasStep = !!(connectStep && resolveConnectTarget);
  if (hasStep !== !!request.step) {
    return refused(hasStep ? "install-required" : "not-oauth");
  }

  let app:
    | Exclude<ReturnType<typeof planIntegrationConnectApp>, { error: string }>
    | undefined;
  if (connectStep && resolveConnectTarget && request.step) {
    const row = rows.find((r) => r.id === integrationId);
    const installedEnvironment = row
      ? resolveConnectTarget(row.metadata).environment
      : undefined;
    let synced = false;
    if (
      row &&
      !row.active &&
      request.step.environment !== installedEnvironment
    ) {
      try {
        synced = await hasSyncedDocuments(
          db,
          companyId,
          integrationId,
          connectStep.setupEntityTypes
        );
      } catch (error) {
        integrationInstallLogger.error(
          "Failed to read what synced before a connect",
          { companyId, integrationId, error }
        );
        return refused("connect-failed");
      }
    }
    const planned = planIntegrationConnectApp({
      step: connectStep,
      carbonClientId: oauth.clientId,
      installed:
        row && installedEnvironment
          ? {
              active: row.active === true,
              environment: installedEnvironment,
              synced
            }
          : undefined,
      ...request.step
    });
    if ("error" in planned) return refused(planned.error);
    app = planned;
  }

  let pendingAppId: string | undefined;
  if (app?.ownApp) {
    pendingAppId = crypto.randomUUID();
    try {
      await stagePendingOAuthApp(
        serviceRole,
        companyId,
        integrationId,
        { id: pendingAppId, environment: app.environment, ...app.ownApp },
        userId
      );
    } catch (error) {
      integrationInstallLogger.error(
        "Failed to stage the company's OAuth app before consent",
        { companyId, integrationId, error }
      );
      return refused("connect-failed");
    }
  }

  try {
    const { state, cookie } = await issueState({
      integrationId,
      userId,
      companyId,
      mode: plan.mode,
      environment: app?.environment,
      clientId: app?.ownApp?.clientId,
      pendingAppId,
      scopes: plan.scopes.join(" ")
    });
    const authorizeUrl = buildIntegrationOAuthUrl(
      { ...oauth, ...app?.authorize, scopes: [...plan.scopes] },
      state,
      getAppUrl()
    );
    if (authorizeUrl) return { authorizeUrl, cookie };
    integrationInstallLogger.error("No consent URL for a connect", {
      companyId,
      integrationId
    });
  } catch (error) {
    integrationInstallLogger.error("Failed to issue a connect's state", {
      companyId,
      integrationId,
      error
    });
  }
  if (pendingAppId) {
    try {
      await discardPendingOAuthApp(db, companyId, integrationId, pendingAppId);
    } catch (error) {
      integrationInstallLogger.error(
        "Could not discard the OAuth app of a connect that did not start",
        { companyId, integrationId, error }
      );
    }
  }
  return refused("connect-failed");
}

/**
 * Whether a document synced with the integration for the company: any of its
 * mappings that is not setup (`setupEntityTypes`).
 */
async function hasSyncedDocuments(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  integrationId: string,
  setupEntityTypes: readonly string[]
): Promise<boolean> {
  let query = db
    .selectFrom("externalIntegrationMapping")
    .select("id")
    .where("companyId", "=", companyId)
    .where("integration", "=", integrationId);
  if (setupEntityTypes.length > 0) {
    query = query.where("entityType", "not in", [...setupEntityTypes]);
  }
  return (await query.limit(1).executeTakeFirst()) !== undefined;
}

export type XeroConnection = {
  id: string;
  authEventId?: string;
  tenantId: string;
  tenantName?: string | null;
};

/** The `authentication_event_id` claim of a Xero access token (a JWT), or null. */
export function xeroAuthEventId(accessToken: string): string | null {
  const payload = accessToken.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof claims?.authentication_event_id === "string"
      ? claims.authentication_event_id
      : null;
  } catch {
    return null;
  }
}

/**
 * The organisation the user picked in this authorisation: the connection made
 * by this auth event. Earlier connections stay listed, so the first entry is
 * not necessarily the one just chosen.
 */
export function pickXeroConnection(
  connections: ReadonlyArray<XeroConnection>,
  authEventId: string | null
): XeroConnection | null {
  const fromThisAuth = authEventId
    ? connections.find((c) => c.authEventId === authEventId)
    : undefined;
  return fromThisAuth ?? connections[0] ?? null;
}

// OEE devices cache

/**
 * The Redis key of an OEE integration's cached device list. Its own module so
 * `settings.server.ts` can clear the key without importing the provider code
 * in `oee-devices.server.ts`.
 */
export const oeeDevicesCacheKey = (companyId: string, integrationId: string) =>
  `oee-devices:${companyId}:${integrationId}`;
