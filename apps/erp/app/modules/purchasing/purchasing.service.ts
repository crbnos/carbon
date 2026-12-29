// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { isDataLayerError } from "@carbon/api/errors";
import type { PermissionRule } from "@carbon/api/permissions";
import { type ServiceContext } from "@carbon/api/service-fn.server";
import { Constants, type Database, type Json } from "@carbon/database";
import {
  fetchAllByIds,
  fetchAllFromTable,
  fetchAllRecords,
  getCompanyTimeZone,
  journalReference
} from "@carbon/database";
import {
  type ExpandedClaims,
  holdsGate,
  Permissions
} from "@carbon/database/access";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import { isBeforeCutover } from "@carbon/database/accounting-cutover-dates";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { classify } from "@carbon/database/database-error";
import {
  type AutomaticJournalStatus,
  journalPostingStatus,
  readAccountingCutoverDate,
  readPostingContext
} from "@carbon/database/journal-posting-status";
import { toJson } from "@carbon/database/json";
import type { AccountClass } from "@carbon/database/ledger";
import { credit, debit, toStoredAmount } from "@carbon/database/ledger";
import {
  approvalRequestStatus,
  inspectionStatus,
  leaseLineStatus,
  leasePaymentStatus,
  leaseStatus,
  purchaseOrderForceDeleteRequestStatus,
  purchaseOrderStatus,
  purchaseRequisitionStatus,
  purchaseReturnOrderStatus,
  purchasingRfqStatus,
  receiptStatus,
  supplierQuoteStatus,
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
  type MigrationBatchSummary,
  type MigrationConfirmationDigests,
  type MigrationConfirmationScope,
  type MigrationPlannerRowInput,
  type MigrationRowPlan,
  migrationIntegrationKey,
  planMigrationBatchRows,
  signMigrationConfirmationToken,
  validateMigrationBatchLimits,
  verifyMigrationConfirmationToken
} from "@carbon/database/migration-batch";
import { Result } from "@carbon/database/postgrest";
import {
  assertBalanced,
  equals,
  applyRate,
  deriveRate,
  EPSILON,
  round
} from "@carbon/database/precision";
import {
  releasePurchaseRequisitions,
  syncReceivedPurchaseRequisitions
} from "@carbon/database/purchase-requisition";
import { withInspectionRelease } from "@carbon/database/quality";
import {
  gte,
  inOrder,
  many,
  maybeSingle,
  selectRows,
  updateRowsById
} from "@carbon/database/rows";
import { getNextSequence, getNextSequences } from "@carbon/database/sequence";
import {
  findStorageObjectBuckets,
  listStorageObjects
} from "@carbon/database/storage-objects";
import {
  groupByTaxRate,
  memoAmounts,
  type TaxCodeInput
} from "@carbon/database/tax-components";
import { PurchaseOrderEmail } from "@carbon/documents/email";
import {
  getPurchaseOrderDisplayId,
  type PurchaseOrderApproval
} from "@carbon/documents/pdf";
import { adminApprovalApproverIds } from "@carbon/ee/approvals";
import {
  approveRequest,
  canApproveRequest,
  getApprovalRuleByAmount,
  getApproverUserIdsForRule,
  getDocumentApproval,
  getLowerTierApproverUserIds,
  isApprovalRequired,
  rejectRequest
} from "@carbon/ee/approvals.server";
import { insertAuditLogEntries } from "@carbon/ee/audit.server";
import { SESSION_SECRET } from "@carbon/env";
import {
  ConflictError,
  defineServiceError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  refusal,
  type ServiceError,
  ValidationError,
  withFailureMessage
} from "@carbon/errors";
import {
  getCompanyPrivateBucket,
  getFileExtension,
  isStoredDocumentPdf,
  storage,
  storedDocumentPdfName,
  TEMP_STAGING_BUCKET
} from "@carbon/files";
import { isModelRawDownloadable } from "@carbon/files/cad";
import { trigger } from "@carbon/jobs";
import { getPrintedDocument } from "@carbon/lib/document-edit.server";
import { isEmailableContact } from "@carbon/lib/party-contact";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import { chunkArray } from "@carbon/utils/arrays";
import { async } from "@carbon/utils/async";
import {
  EMAIL_ATTACHMENT_URL_SECONDS,
  PO_EMAIL_ATTACHMENT_LIMIT_MB
} from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { buildJournalLineDimensionInserts } from "@carbon/utils/journal-dimensions";
import {
  addMonths,
  BILLABLE_LEASE_STATUSES,
  buildLesseeSchedule,
  escalatedLeasePayment,
  isBillableLeaseStatus,
  isPaidBeforeOpening,
  isTermWithinTwelveMonths,
  type LeasePaymentPoint,
  type LesseeCarrying,
  type LesseeLeg,
  type LesseeLegAccount,
  type LesseeScheduleLine,
  leaseMonthsAt,
  lesseeCarryingAt,
  lesseeCommencementLegs,
  lesseeOpeningBalanceLegs,
  lesseePurchaseLegs,
  lesseeRemeasurementLegs,
  lesseeScheduleSpan,
  lesseeTerminationLegs,
  measureLesseeAsset,
  normalizeLesseeLegs,
  openEndedLeaseHorizon,
  paymentMonthIndex,
  remeasureLease
} from "@carbon/utils/lease-math";
import { groupBy, pick } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { addDays } from "@carbon/utils/revenue-schedule";
import { getCompletionAfterQuantityChange } from "@carbon/utils/short-close";
import { SIGNATURES_BUCKET } from "@carbon/utils/signature";
import {
  getPurchaseOrderStatus,
  getPurchaseReturnOrderStatus
} from "@carbon/utils/status";
import { searchFilter } from "@carbon/utils/supabase";
import { taxableBase } from "@carbon/utils/tax";
import { escapeHTMLChars } from "@carbon/utils/tiptap";
import { parseDate } from "@internationalized/date";
import {
  PostgrestError,
  type PostgrestResponse,
  type PostgrestSingleResponse,
  type SupabaseClient
} from "@supabase/supabase-js";
import { type Insertable, sql, type Transaction } from "kysely";
import { jsonArrayFrom, jsonObjectFrom } from "kysely/helpers/postgres";
import { nanoid } from "nanoid";
import { render } from "react-email";
import { z } from "zod";
import { getPaymentTermsList } from "~/modules/accounting/accounting.service";
import {
  getCurrencyByCode,
  getExchangeRate,
  getTaxCodeInputs,
  resolveLineTaxes
} from "~/modules/accounting/accounting.service";
import {
  chargedRateOr,
  decidePurchaseTaxAmount,
  decideWrittenLineTax,
  type LineTaxDecision,
  newPurchaseLineTax
} from "~/modules/accounting/accounting.utils";
import {
  createDocumentUploadUrl,
  upsertDocument
} from "~/modules/documents/documents.service";
import {
  assertNoRejectedUntrackedLot,
  removeUnpickedPutAways
} from "~/modules/inventory/inventory.service";
import { shippableEntityStatuses } from "~/modules/inventory/inventory.utils";
import type { PurchaseInvoice } from "~/modules/invoicing/types";
import { EACH_UNIT_OF_MEASURE_CODE } from "~/modules/items/items.models";
import { getUnreleasedChangeOrderIssue } from "~/modules/items/items.service";
import { getEmployeeJob } from "~/modules/people/people.service";
import {
  claimPlanningActions,
  releasePlanningActionClaims
} from "~/modules/production/production.service";
import { planningSegmentFilter } from "~/modules/production/ui/Planning/planning-action-scope";
import { isItemTaxable } from "~/modules/sales/sales.service";
import {
  getCompany,
  getCompanySettings
} from "~/modules/settings/settings.service";
import * as sharedPostings from "~/modules/shared/shared.service";
import {
  allocateJournalLineIds,
  attributesContain,
  type BookAdjustmentArgs,
  bookAdjustment,
  createAdjustmentJournal,
  currencyDecimals,
  cutLeasePaymentRows,
  insertOutsideProcessingPurchaseOrder,
  getCurrentAccountingPeriod,
  getSupplierPartPriceConverter,
  inChunks,
  insertNegatedJournal,
  invokePosting,
  invokePostingOrThrow,
  isContactEmailRequired,
  designatedApproverId,
  loadMigrationMappingsByExternalIds,
  lockCompanyForMigrationBatch,
  MigrationBatchInvalid,
  MigrationCrosswalkConflict,
  MigrationDependencyMissing,
  type MigrationMappingWriteEntry,
  MigrationPayloadConflict,
  recordMigrationBatchCheckpoint,
  resolveAccountingPeriod,
  resolveInventoryAccount,
  resolveMigrationExternalIds,
  StaleConfirmation,
  upsertExternalLink,
  updateSortOrder,
  withItemDescription,
  withMigrationSyncSuppression,
  writeMigrationMappings
} from "~/modules/shared/shared.service";
import { getUser } from "~/modules/users/users.service";
import {
  type Clearable,
  CONTACT_NAME_OR_EMAIL_REQUIRED,
  contactNameOrEmailMessage,
  hasContactEmail,
  hasContactNameOrEmail
} from "~/types/validators";
import { path } from "~/utils/path";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import { listCount, setGenericQueryFilters } from "~/utils/query";
import { searchTerms, withSearchLines } from "~/utils/search";
import { ruleError, sanitize } from "~/utils/supabase";
import type {
  ImportOpeningPurchaseReceiptsInput,
  leasePaymentValidator,
  leaseValidator,
  OpeningPurchaseReceiptLineInput,
  OpeningPurchaseReceiptRowInput,
  purchaseOrderDeliveryValidator,
  purchaseOrderLineValidator,
  purchaseOrderPaymentValidator,
  purchaseOrderStatusType,
  purchaseOrderTypeType,
  purchaseReturnOrderLineValidator,
  purchaseReturnOrderStatusType,
  purchasingRfqStatusType,
  RequestQuoteLine,
  selectedLinesValidator,
  supplierBankAccountValidator,
  supplierContactValidator,
  supplierPaymentValidator,
  supplierProcessValidator,
  supplierQuoteLineValidator,
  supplierQuoteStatusType,
  supplierShippingValidator,
  supplierTaxValidator,
  supplierTypeValidator,
  supplierValidator
} from "./purchasing.models";
import {
  exceedsApprovedAmount,
  isPurchaseOrderAmendable,
  outsideProcessingTargetRefusal,
  purchaseOrderLineMoveRefusal,
  purchaseOrderMoveSourceRefusal,
  linesMissingPromisedDate,
  missingPromisedDateRefusal,
  leaseDetailFields,
  leaseLineColumns,
  leaseLinePaymentFields,
  type leaseLineValidator,
  leasePaymentTermFields,
  leaseTermColumns,
  MIGRATION_OPENING_PO_RECEIPTS_MAX_ROWS,
  orderItemSupplierFiles,
  PLANNING_EDITABLE_PURCHASE_ORDER_STATUSES,
  PURCHASE_ORDER_AMENDABLE_STATUSES,
  PURCHASE_ORDER_DELIVERY_VERSION_COLUMNS,
  PURCHASE_ORDER_LINE_VERSION_COLUMNS,
  PURCHASE_ORDER_LOCKED_STATUSES,
  PURCHASE_ORDER_RELEASED_STATUSES,
  type PURCHASE_ORDER_REOPEN_STATUSES,
  type PurchaseOrderDateField,
  type PurchaseOrderForceDeleteBlockers,
  type PurchaseOrderFundsIntent,
  type PurchaseOrderLineDateField,
  type PurchaseOrderLineIdentity,
  type PurchaseOrderLineReceivingIntent,
  type PurchaseOrderSupplierParty,
  type PurchaseOrderVersion,
  planningLineCurrencyCode,
  readDefaultPurchaseOrderSupplierParties,
  planningQuantityChange,
  planPurchaseOrderRestore,
  planReceiptReversal,
  purchaseOrderEditRefusal,
  purchaseOrderForceDeleteNotificationId,
  purchaseOrderForceDeletePendingReceiptMessage,
  purchaseOrderForceDeleteUnsupportedReceiptMessage,
  purchaseOrderForceDeleteUsedStockMessage,
  purchaseOrderFundsRefusal,
  purchaseOrderLineAmendRefusal,
  purchaseOrderLineDateOfOrderDate,
  purchaseOrderLineDateRefusal,
  purchaseOrderLineDeleteRefusal,
  purchaseOrderPartNumberRefusal,
  purchaseOrderPromisedDateRefusal,
  purchaseOrderLineTypeForItem,
  purchaseOrderStatusAfterReversal,
  type RequisitionSupplierPart,
  type ReceiptReceivedStock,
  type ReceiptStockRemoval,
  receivedAfterReceiptReversal,
  SUPPLIER_CONTACT_EMAIL_REQUIRED,
  shortClosePurchaseOrderLineRefusal,
  splitRfqFileAttachments,
  supplierPartPriceInOrder,
  taxPairForQuantity,
  toPurchaseQuantity,
  withDefaultSupplierPrintFields
} from "./purchasing.models";
import { renderPurchaseOrderPdf } from "./purchasing.pdf";
import { priceOutsideProcessingLines } from "./purchasing.utils";
import type {
  PurchaseOrder,
  PurchaseOrderStatus,
  PurchasingRFQ,
  SupplierQuote
} from "./types";

// The supplier list's columns: its table, filters, custom field columns and
// cursor (the contact columns come from the list's rows loader, by id). Leaving
// out orderCount and partCount (grouped counts), externalId (a subquery) and
// embedding lets Postgres skip them.
const SUPPLIERS_LIST_COLUMNS =
  "id,readableId,name,supplierTypeId,status,type,supplierStageId,stage,accountManagerId,tags,website,currencyCode,phone,fax,customFields,companyId,createdAt,createdBy,updatedAt,updatedBy" as const;

const PURCHASE_ORDERS_LIST_COLUMNS =
  "id,purchaseOrderId,revisionId,status,orderDate,supplierId,supplierReference,assignee,companyId,customFields,createdAt,createdBy,updatedAt,updatedBy,thumbnailPath,itemType,orderTotal,receivableQuantity,receivedQuantity,shippingMethodId,receiptRequestedDate,receiptPromisedDate,deliveryDate,shippedDate,expectedReceiptDate,dropShipment,paymentTermId,createdByFullName,assigneeFullName" as const;

const logger = getLogger("erp", "purchasing");

export async function convertSupplierQuoteToOrder(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  payload: {
    id: string;
    selectedLines: z.infer<typeof selectedLinesValidator>;
    companyId: string;
    userId: string;
  }
) {
  const { companyId, userId, ...input } = payload;
  return invokePosting(
    { client, db, companyId, userId },
    "convert",
    // The type last: a loose payload must not pick another conversion.
    { ...input, type: "supplierQuoteToPurchaseOrder" },
    sharedPostings.convertDocument,
    { as: sharedPostings.convertDocumentPermission }
  );
}

/** Not published: `purchasing_deletePurchaseOrders` deletes, with the status and approval checks this skips. */
export async function deletePurchaseOrder(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return requireAffected(
    client.from("purchaseOrder").delete().eq("id", purchaseOrderId).select("id")
  );
}

/**
 * A purchase order raised by the planning pages skips the approval rule
 * (`purchaseOrder.createdFromPlanning`, with the company's
 * `skipApprovalForPlanningPurchaseOrders`). Any manual change to its lines
 * forfeits that, so an MRP order cannot be padded to dodge approval: the line
 * writers below clear the flag BEFORE they write — a failed clear stops the
 * write, so a line never changes while the PO still skips approval. Planning
 * restores the flag after its own line writes (`planning.update.tsx`).
 */
async function clearPlanningOrigin(
  client: SupabaseClient<Database>,
  where: { purchaseOrderId: string } | { purchaseOrderLineId: string }
) {
  let purchaseOrderId: string | null;
  if ("purchaseOrderId" in where) {
    purchaseOrderId = where.purchaseOrderId;
  } else {
    const line = await client
      .from("purchaseOrderLine")
      .select("purchaseOrderId")
      .eq("id", where.purchaseOrderLineId)
      .maybeSingle();
    if (line.error) return { error: line.error };
    purchaseOrderId = line.data?.purchaseOrderId ?? null;
  }
  if (!purchaseOrderId) return { error: null };
  const cleared = await client
    .from("purchaseOrder")
    .update({ createdFromPlanning: false })
    .eq("id", purchaseOrderId)
    .eq("createdFromPlanning", true);
  return { error: cleared.error };
}

/** Raises `purchasing.requisitionReceived` for each requisition, after the commit that received it. */
export async function raisePurchaseRequisitionsReceived(
  ctx: ServiceContext,
  requisitions: { id: string; purchaseOrderId: string }[]
): Promise<void> {
  await Promise.all(
    requisitions.map((requisition) =>
      raiseMoment("purchasing.requisitionReceived", {
        outputs: {
          purchaseRequisition: { id: requisition.id },
          purchaseOrder: { id: requisition.purchaseOrderId },
          receivedBy: { id: ctx.auditUserId }
        },
        companyId: ctx.company.id,
        actorId: ctx.auditUserId
      })
    )
  );
}

/**
 * Brings the requisitions on PO lines to or from Received once a write that
 * holds no transaction of ours has committed (a line edit, a reopened order),
 * and raises the moment for each newly Received. Idempotent; a failure is
 * logged, since the write it follows stands and the next sync corrects it.
 */
export async function syncPurchaseRequisitionsReceived(
  ctx: ServiceContext,
  lines: { purchaseOrderLineIds: string[] } | { purchaseOrderIds: string[] }
): Promise<void> {
  try {
    const received = await syncReceivedPurchaseRequisitions(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      at: datetime.timestamp(),
      ...lines
    });
    await raisePurchaseRequisitionsReceived(ctx, received);
  } catch (error) {
    logger.error(
      "Failed to bring purchase requisitions in step with their lines",
      {
        companyId: ctx.company.id,
        ...lines,
        error
      }
    );
  }
}

/** Deletes a PO line, releasing the requisition on it in the same transaction. */
export async function deletePurchaseOrderLine(
  ctx: ServiceContext,
  purchaseOrderLineId: string
): Promise<{ id: string }[] | ServiceError> {
  const cleared = await clearPlanningOrigin(ctx.asCaller.supabase, {
    purchaseOrderLineId
  });
  if (cleared.error) return refusal(cleared.error);
  const companyId = ctx.company.id;
  const deleted = await ctx.transaction(async (tx) => {
    // The line before its requisition, as a receipt posting to it locks them.
    const line = await tx.asSystem.pg
      .selectFrom("purchaseOrderLine")
      .select("id")
      .where("id", "=", purchaseOrderLineId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!line) return undefined;
    await releasePurchaseRequisitions(tx.asSystem.pg, {
      companyId,
      userId: ctx.auditUserId,
      at: datetime.timestamp(),
      purchaseOrderLineIds: [purchaseOrderLineId]
    });
    return tx.asSystem.pg
      .deleteFrom("purchaseOrderLine")
      .where("id", "=", purchaseOrderLineId)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirst();
  });
  if (deleted.isErr()) return deleted.error;
  if (!deleted.value) {
    return new NotFoundError({ message: "Purchase order line not found" });
  }
  return [deleted.value];
}

/**
 * Creates a new Draft PO header + delivery + payment via insertPurchaseOrder
 * and copies the source PO's lines into it. Receipt/invoice progress is
 * reset; only the order/line definition is duplicated.
 */
export async function duplicatePurchaseOrder(
  client: SupabaseClient<Database>,
  {
    sourcePurchaseOrderId,
    companyId,
    companyGroupId,
    userId
  }: {
    sourcePurchaseOrderId: string;
    companyId: string;
    companyGroupId: string;
    userId: string;
  }
): Promise<{
  data: { id: string; purchaseOrderId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const [source, sourceDelivery, sourceLines] = await Promise.all([
    client
      .from("purchaseOrder")
      .select(
        "id, supplierId, supplierContactId, supplierLocationId, supplierReference, currencyCode, purchaseOrderType, internalNotes, externalNotes"
      )
      .eq("id", sourcePurchaseOrderId)
      .eq("companyId", companyId)
      .single(),
    client
      .from("purchaseOrderDelivery")
      .select("locationId, receiptRequestedDate")
      .eq("id", sourcePurchaseOrderId)
      .maybeSingle(),
    client
      .from("purchaseOrderLine")
      .select(
        "purchaseOrderLineType, itemId, assetId, description, purchaseQuantity, supplierUnitPrice, inventoryUnitOfMeasureCode, purchaseUnitOfMeasureCode, locationId, storageUnitId, setupPrice, customFields, conversionFactor, tags, internalNotes, externalNotes, exchangeRate, supplierShippingCost, modelUploadId, supplierTaxAmount, taxCodeId, taxPercent, jobId, jobOperationId, promisedDate, requiredDate, accountId, costCenterId, ownerId, sortOrder, supplierPartId, partNumberDisplay"
      )
      .eq("purchaseOrderId", sourcePurchaseOrderId)
      .eq("companyId", companyId)
  ]);

  if (source.error || !source.data) {
    return { data: null, error: source.error };
  }
  if (sourceLines.error) {
    return { data: null, error: sourceLines.error };
  }

  const insertResult = await insertPurchaseOrder(client, {
    supplierId: source.data.supplierId,
    supplierContactId: source.data.supplierContactId ?? undefined,
    supplierLocationId: source.data.supplierLocationId ?? undefined,
    supplierReference: source.data.supplierReference ?? undefined,
    currencyCode: source.data.currencyCode ?? undefined,
    purchaseOrderType: source.data.purchaseOrderType ?? undefined,
    notes: source.data.internalNotes ?? undefined,
    externalNotes: source.data.externalNotes ?? undefined,
    locationId: sourceDelivery.data?.locationId ?? undefined,
    receiptRequestedDate:
      sourceDelivery.data?.receiptRequestedDate ?? undefined,
    status: "Draft",
    companyId,
    companyGroupId,
    createdBy: userId
  });

  if (insertResult.error || !insertResult.data) {
    return insertResult;
  }

  const newId = insertResult.data.id;

  if (sourceLines.data && sourceLines.data.length > 0) {
    const lineRows = sourceLines.data.map((line) => ({
      ...line,
      purchaseOrderId: newId,
      companyId,
      createdBy: userId
    }));
    const lineInsert = await client.from("purchaseOrderLine").insert(lineRows);
    if (lineInsert.error) {
      // Best-effort rollback so we don't leave an orphan header.
      await deletePurchaseOrder(client, newId);
      return { data: null, error: lineInsert.error };
    }
  }

  return insertResult;
}

export async function deleteSupplier(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return requireAffected(
    client.from("supplier").delete().eq("id", supplierId).select("id")
  );
}

export async function deleteSupplierContact(
  client: SupabaseClient<Database>,
  supplierId: string,
  supplierContactId: string
) {
  const supplierContact = await client
    .from("supplierContact")
    .select("contactId")
    .eq("supplierId", supplierId)
    .eq("id", supplierContactId)
    .single();
  if (supplierContact.data) {
    const contactDelete = await requireAffected(
      client
        .from("contact")
        .delete()
        .eq("id", supplierContact.data.contactId)
        .select("id")
    );

    if (contactDelete.error) {
      return contactDelete;
    }
  }
  return supplierContact;
}

export async function deleteSupplierLocation(
  client: SupabaseClient<Database>,
  supplierId: string,
  supplierLocationId: string
) {
  const { data: supplierLocation } = await client
    .from("supplierLocation")
    .select("addressId")
    .eq("supplierId", supplierId)
    .eq("id", supplierLocationId)
    .single();

  if (supplierLocation?.addressId) {
    return requireAffected(
      client
        .from("address")
        .delete()
        .eq("id", supplierLocation.addressId)
        .select("id")
    );
  } else {
    // The supplierLocation should always have an addressId, but just in case
    return requireAffected(
      client
        .from("supplierLocation")
        .delete()
        .eq("supplierId", supplierId)
        .eq("id", supplierLocationId)
        .select("id")
    );
  }
}

export async function deleteSupplierBankAccount(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("supplierBankAccount").delete().eq("id", id).select("id")
  );
}

/**
 * Lists a supplier's bank accounts.
 *
 * Gated on accounting, as the table's RLS and every bank-account screen are:
 * a changed payee account is how payment fraud starts.
 */
export async function getSupplierBankAccounts(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierBankAccount")
    .select("*")
    .eq("supplierId", supplierId)
    .order("name");
}

export async function upsertSupplierBankAccount(
  db: Kysely<KyselyDatabase>,
  bankAccount:
    | (Omit<z.infer<typeof supplierBankAccountValidator>, "id" | "bankCode"> & {
        bankCode?: string | null;
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof supplierBankAccountValidator>, "id" | "bankCode"> & {
        bankCode?: string | null;
        id: string;
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  const { supplierId, companyId } = bankAccount;
  // Named columns only: an API body can carry any other (isPrimary, active,
  // createdAt), and this write bypasses row-level security.
  const fields = {
    name: bankAccount.name,
    accountHolderName: bankAccount.accountHolderName,
    bankName: bankAccount.bankName,
    bankAddress: bankAccount.bankAddress,
    countryCode: bankAccount.countryCode,
    currencyCode: bankAccount.currencyCode,
    accountNumber: bankAccount.accountNumber,
    bankCode: bankAccount.bankCode,
    swiftBic: bankAccount.swiftBic,
    notes: bankAccount.notes,
    customFields: bankAccount.customFields
  };

  if ("createdBy" in bankAccount) {
    return await db
      .insertInto("supplierBankAccount")
      .values({
        ...fields,
        supplierId,
        companyId,
        createdBy: bankAccount.createdBy
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  }

  // supplierId and companyId are scoping columns, not editable fields. They are
  // re-asserted in the WHERE clause so a forged form value cannot move this
  // row to another supplier.
  return await db
    .updateTable("supplierBankAccount")
    .set({
      ...fields,
      updatedBy: bankAccount.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .where("id", "=", bankAccount.id)
    .where("supplierId", "=", supplierId)
    .where("companyId", "=", companyId)
    .returning("id")
    .executeTakeFirstOrThrow();
}

export async function deleteSupplierProcess(
  client: SupabaseClient<Database>,
  supplierProcessId: string
) {
  return requireAffected(
    client
      .from("supplierProcess")
      .delete()
      .eq("id", supplierProcessId)
      .select("id")
  );
}

export async function deleteSupplierQuote(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
) {
  return requireAffected(
    client.from("supplierQuote").delete().eq("id", supplierQuoteId).select("id")
  );
}

export async function deleteSupplierQuoteLine(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("supplierQuoteLine").delete().eq("id", id).select("id")
  );
}

export async function deleteSupplierType(
  client: SupabaseClient<Database>,
  supplierTypeId: string
) {
  return requireAffected(
    client.from("supplierType").delete().eq("id", supplierTypeId).select("id")
  );
}

export async function getPurchaseOrder(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return client
    .from("purchaseOrders")
    .select("*")
    .eq("id", purchaseOrderId)
    .single();
}

export const PURCHASE_ORDERS_PAGING: Paging = {
  defaultSorts: [{ column: "purchaseOrderId", ascending: false }]
};

export async function getPurchaseOrders(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    status?: (typeof purchaseOrderStatusType)[number] | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("purchaseOrders")
    // Later pages (`cursor`) skip the count: the first page already has it.
    .select(withSearchLines(PURCHASE_ORDERS_LIST_COLUMNS, args), {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  // Every word must occur in the order or one of its lines. `searchPurchaseOrders`
  // returns the view's rows, so the filters below apply as they are.
  const terms = searchTerms(args.search);
  if (terms.length > 0) {
    query = client
      .rpc(
        "searchPurchaseOrders",
        { company_id: companyId, terms },
        { count: listCount(args), get: true }
      )
      .select(
        withSearchLines(PURCHASE_ORDERS_LIST_COLUMNS, args)
      ) as unknown as typeof query;
  }

  if (args.supplierId) {
    query = query.eq("supplierId", args.supplierId);
  }

  if (args.status) {
    query = query.eq("status", args.status);
  }

  query = setGenericQueryFilters(query, args, PURCHASE_ORDERS_PAGING);

  return query;
}

export async function getPurchaseOrderDelivery(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return client
    .from("purchaseOrderDelivery")
    .select("*")
    .eq("id", purchaseOrderId)
    .single();
}

export async function getPurchaseOrderLocations(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return client
    .from("purchaseOrderLocations")
    .select("*")
    .eq("id", purchaseOrderId)
    .single();
}

/**
 * Who approved a purchase order and on which day in the company's timezone:
 * the PDF's `order.approved*` merge fields, the order's properties panel and
 * `purchasing.getPurchaseOrderApproval`. Null when it was not approved.
 * `withSignature` also reads the approver's signature recorded at approval,
 * as a data URL for the PDF; a missing file prints the name and date only.
 */
export async function getPurchaseOrderApproval(
  serviceRole: SupabaseClient<Database>,
  {
    companyId,
    purchaseOrderId,
    timezone,
    withSignature = false
  }: {
    companyId: string;
    purchaseOrderId: string;
    timezone: string;
    withSignature?: boolean;
  }
): Promise<(PurchaseOrderApproval & { approvedById: string | null }) | null> {
  const [approval, order] = await Promise.all([
    getDocumentApproval(
      serviceRole,
      "purchaseOrder",
      purchaseOrderId,
      companyId
    ),
    serviceRole
      .from("purchaseOrder")
      .select("status")
      .eq("id", purchaseOrderId)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);
  // A Rejected order (a first approval refused, or an edit's rejection that
  // could not restore it) runs under no approval, whatever came before.
  if (!approval || order.data?.status === "Rejected") return null;
  return {
    approvedBy: approval.approvedBy,
    approvedById: approval.approvedById,
    approvedDate: datetime
      .businessDay(approval.approvedAt, timezone)
      .toString(),
    signature:
      withSignature && approval.signaturePath
        ? await getSignatureDataUrl(serviceRole, approval.signaturePath)
        : null
  };
}

async function getSignatureDataUrl(
  serviceRole: SupabaseClient<Database>,
  path: string
) {
  const { data, error } = await serviceRole.storage
    .from(SIGNATURES_BUCKET)
    .download(path);
  if (!data) {
    logger.warning("Failed to read an approval signature", { path, error });
    return null;
  }
  // The owner can write any bytes under a PNG or JPEG name, and an image
  // react-pdf cannot decode fails the whole PDF. Trust the bytes, not the name.
  const bytes = Buffer.from(await data.arrayBuffer());
  const type = imageTypeOf(bytes);
  if (!type) {
    logger.warning("An approval signature is not a PNG or JPEG", { path });
    return null;
  }
  return `data:${type};base64,${bytes.toString("base64")}`;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

function imageTypeOf(bytes: Buffer): "image/png" | "image/jpeg" | null {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "image/png";
  if (bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) return "image/jpeg";
  return null;
}

export async function getPurchaseOrderPayment(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return client
    .from("purchaseOrderPayment")
    .select("*")
    .eq("id", purchaseOrderId)
    .single();
}

export async function getPurchaseOrderLines(
  client: SupabaseClient<Database>,
  purchaseOrderId: string
) {
  return client
    .from("purchaseOrderLines")
    .select("*")
    .eq("purchaseOrderId", purchaseOrderId)
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });
}

export async function getPurchaseOrderLine(
  client: SupabaseClient<Database>,
  purchaseOrderLineId: string
) {
  return client
    .from("purchaseOrderLines")
    .select("*")
    .eq("id", purchaseOrderLineId)
    .single();
}

export async function getPurchaseOrderSuppliers(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("purchaseOrderSuppliers")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

/** What the company's open purchase orders add up to, in its base currency. */
export async function getOpenPurchaseOrderTotal(
  db: Kysely<KyselyDatabase>,
  companyId: string
) {
  // The purchaseOrders view converts supplier shipping to the base currency;
  // one SUM keeps it the same number the order list shows.
  const { rows } = await sql<{ total: number }>`
    SELECT COALESCE(SUM("orderTotal"), 0) AS total
    FROM "purchaseOrders"
    WHERE "companyId" = ${companyId}
      AND status = ANY(${[...purchaseOrderStatus.sets.open]})
  `.execute(db);
  return round(rows[0]?.total ?? 0);
}

export async function getPurchasingDocumentsAssignedToMe(
  client: SupabaseClient<Database>,
  userId: string,
  companyId: string
) {
  const [purchaseOrders, supplierQuotes, purchaseInvoices] = await Promise.all([
    client
      .from("purchaseOrder")
      .select("*")
      .eq("assignee", userId)
      .eq("companyId", companyId),
    client
      .from("supplierQuote")
      .select("*")
      .eq("assignee", userId)
      .eq("companyId", companyId),
    client
      .from("purchaseInvoice")
      .select("*")
      .eq("assignee", userId)
      .eq("companyId", companyId)
  ]);

  const merged = [
    ...(purchaseOrders.data?.map((doc) => ({
      ...doc,
      type: "purchaseOrder"
    })) ?? []),
    ...(supplierQuotes.data?.map((doc) => ({
      ...doc,
      type: "supplierQuote"
    })) ?? []),
    ...(purchaseInvoices.data?.map((doc) => ({
      ...doc,
      type: "purchaseInvoice"
    })) ?? [])
  ].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));

  return merged;
}

/**
 * What the row's Order / Make button offers (the grid RPC's orderQuantity,
 * from MRP's open new-supply actions), then the part number so a page is
 * stable when many rows have nothing to order. An item has one row per
 * netting segment ('' is common, then each project with project stock), so
 * the segment breaks the tie between its rows before the id does.
 */
export const PURCHASING_PLANNING_PAGING: Paging = {
  defaultSorts: [
    { column: "orderQuantity", ascending: false },
    { column: "readableIdWithRevision", ascending: true },
    { column: "planningSegmentId", ascending: true }
  ]
};

export async function getPurchasingPlanning(
  client: SupabaseClient<Database>,
  locationId: string,
  companyId: string,
  periods: string[],
  args: GenericQueryFilters & {
    search?: string | null;
    /** Today on the location's calendar (ISO date): the day each item's
     *  planning horizon is counted from. */
    asOf: string;
    /** Keep only items with an OPEN planning action of one of these types
     *  inside the item's planning horizon (the grid's Actions filter). */
    actionTypes?: string[];
    /** Keep only items with such an action assigned to this user ("Assigned
     *  to me"). Combined with `actionTypes` on the SAME action. */
    actionAssignees?: string[];
    /** Keep only the rows of these netting segments ('' is common; the
     *  grid's Segment filter). */
    segments?: string[];
  }
) {
  // The grid RPC wraps get_purchasing_planning: same rows and projection, plus the
  // item group, the planning horizon / time fence date, the first week the
  // projection goes negative and the latest order date — and it evaluates the
  // action filter in the database, so it is complete at any volume and paging
  // stays correct.
  let query = client.rpc(
    "get_purchasing_planning_grid",
    {
      location_id: locationId,
      company_id: companyId,
      periods,
      as_of: args.asOf,
      action_types: args.actionTypes,
      action_assignees: args.actionAssignees
    },
    {
      // Later pages (`cursor`) skip the count: the first page already has it.
      count: listCount(args)
    }
  );

  if (args?.search) {
    query = query.or(
      searchFilter(["name", "readableIdWithRevision"], args.search)
    );
  }

  if (args.segments && args.segments.length > 0) {
    query = query.or(planningSegmentFilter(args.segments));
  }

  query = setGenericQueryFilters(query, args, PURCHASING_PLANNING_PAGING);

  return query;
}

/** The default suppliers (`defaultSupplierId`) of the items the purchasing
 *  plan lists, each once: the options of the grid's Supplier filter. Read over
 *  the whole plan, not the loaded page, and before the grid's filters. */
export async function getPurchasingPlanningSuppliers(
  client: SupabaseClient<Database>,
  locationId: string,
  companyId: string,
  periods: string[]
) {
  return client.rpc("get_purchasing_planning_suppliers", {
    location_id: locationId,
    company_id: companyId,
    periods
  });
}

export async function getPurchasingTerms(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("terms")
    .select("purchasingTerms")
    .eq("id", companyId)
    .single();
}

export async function getSupplier(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client.from("suppliers").select("*").eq("id", supplierId).single();
}

export async function getSupplierContact(
  client: SupabaseClient<Database>,
  supplierContactId: string,
  companyId?: string
) {
  let query = client
    .from("supplierContact")
    .select(
      "*, contact(id, firstName, lastName, email, mobilePhone, homePhone, workPhone, fax, title, notes)"
    )
    .eq("id", supplierContactId);
  if (companyId) query = query.eq("companyId", companyId);
  return query.single();
}

/** Whether a supplier contact can be emailed. A failed read counts as no. */
export async function supplierContactHasEmail(
  client: SupabaseClient<Database>,
  supplierContactId: string,
  companyId: string
) {
  const row = await getSupplierContact(client, supplierContactId, companyId);
  return !!row.data?.contact && isEmailableContact(row.data.contact);
}

export async function getSupplierContacts(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierContact")
    .select(
      "*, contact(id, fullName, firstName, lastName, email, mobilePhone, homePhone, workPhone, fax, title, notes), user(id, active)"
    )
    .eq("supplierId", supplierId);
}

export async function getSupplierInteraction(
  client: SupabaseClient<Database>,
  opportunityId: string | null
): Promise<
  PostgrestSingleResponse<{
    id: string;
    companyId: string;
    purchasingRfq: PurchasingRFQ | null;
    supplierQuotes: SupplierQuote[];
    purchaseOrders: PurchaseOrder[];
    purchaseInvoices: PurchaseInvoice[];
  } | null>
> {
  if (!opportunityId) {
    // @ts-expect-error
    return {
      data: null,
      error: null
    };
  }

  const response = await client.rpc(
    "get_supplier_interaction_with_related_records",
    {
      supplier_interaction_id: opportunityId
    }
  );

  return {
    data: response.data?.[0],
    error: response.error
  } as unknown as PostgrestSingleResponse<{
    id: string;
    companyId: string;
    purchasingRfq: PurchasingRFQ;
    supplierQuotes: SupplierQuote[];
    purchaseOrders: PurchaseOrder[];
    purchaseInvoices: PurchaseInvoice[];
  }>;
}

export async function getSupplierInteractionDocuments(
  client: SupabaseClient<Database>,
  companyId: string,
  interactionId: string
) {
  const result = await storage(client)
    .company(companyId)
    .list(`${companyId}/supplier-interaction/${interactionId}`);

  if (result.error) {
    logger.error("Failed to list supplier interaction documents", {
      error: result.error
    });
    return [];
  }

  return result.data.map((f) => ({
    ...f,
    bucket: "supplier-interaction"
  }));
}

export async function getSupplierInteractionLineDocuments(
  client: SupabaseClient<Database>,
  companyId: string,
  lineId: string
) {
  const result = await storage(client)
    .company(companyId)
    .list(`${companyId}/supplier-interaction-line/${lineId}`);

  if (result.error) {
    logger.error("Failed to list supplier interaction line documents", {
      error: result.error
    });
    return [];
  }

  return result.data.map((f) => ({
    ...f,
    bucket: "supplier-interaction-line"
  }));
}

/**
 * Signed links to every document attached to the given lines, for an email's
 * attachments. Lines are listed and signed together, in the lines' order.
 */
export async function getSupplierInteractionLineAttachments(
  client: SupabaseClient<Database>,
  companyId: string,
  lineIds: string[]
): Promise<{ filename: string; path: string; size?: number }[]> {
  const perLine = await async.map(lineIds, async (lineId) => {
    const docs = await getSupplierInteractionLineDocuments(
      client,
      companyId,
      lineId
    );
    return async.map(docs, async (doc) => {
      const storagePath = `${companyId}/supplier-interaction-line/${lineId}/${doc.name}`;
      const { data, error } = await storage(client)
        .company(companyId)
        .createSignedUrl(storagePath, EMAIL_ATTACHMENT_URL_SECONDS);
      if (!data) {
        logger.error("Failed to create signed URL for attachment", {
          storagePath,
          error
        });
        return null;
      }
      return {
        filename: doc.name,
        path: data.signedUrl,
        size: doc.metadata?.size as number | undefined
      };
    });
  });
  return perLine
    .flat()
    .flatMap((attachment) => (attachment ? [attachment] : []));
}

export async function getSupplierLocations(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierLocation")
    .select(
      "*, address(id, addressLine1, addressLine2, city, stateProvince, country(alpha2, name), postalCode)"
    )
    .eq("supplierId", supplierId);
}

export async function getSupplierLocation(
  client: SupabaseClient<Database>,
  supplierContactId: string
) {
  return client
    .from("supplierLocation")
    .select(
      "*, address(id, addressLine1, addressLine2, city, stateProvince, country(alpha2, name), postalCode)"
    )
    .eq("id", supplierContactId)
    .single();
}

export async function getSupplierPayment(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierPayment")
    .select("*")
    .eq("supplierId", supplierId)
    .single();
}

export async function getSupplierProcessById(
  client: SupabaseClient<Database>,
  supplierProcessId: string
) {
  return client
    .from("supplierProcesses")
    .select("*")
    .eq("id", supplierProcessId)
    .single();
}

export async function getSupplierProcessesByProcess(
  client: SupabaseClient<Database>,
  processId: string
) {
  return client
    .from("supplierProcesses")
    .select("*")
    .eq("processId", processId);
}

export async function getSupplierProcessesBySupplier(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierProcesses")
    .select("*")
    .eq("supplierId", supplierId);
}

export async function getSupplierQuote(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
) {
  return client
    .from("supplierQuotes")
    .select("*")
    .eq("id", supplierQuoteId)
    .single();
}

export async function getSupplierQuoteByInteractionId(
  client: SupabaseClient<Database>,
  interactionId: string
) {
  return client
    .from("supplierQuotes")
    .select("*")
    .eq("supplierInteractionId", interactionId)
    .single();
}

export async function getSupplierQuoteByExternalLinkId(
  client: SupabaseClient<Database>,
  externalLinkId: string
) {
  return client
    .from("supplierQuote")
    .select("*")
    .eq("externalLinkId", externalLinkId)
    .single();
}

export const SUPPLIER_QUOTES_PAGING: Paging = {
  defaultSorts: [{ column: "supplierQuoteId", ascending: false }]
};

export async function getSupplierQuotes(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("supplierQuotes")
    .select(withSearchLines("*", args), { count: listCount(args) })
    .eq("companyId", companyId);

  // Every word must occur in the quote or one of its lines. `searchSupplierQuotes`
  // returns the view's rows, so the filters below apply as they are.
  const terms = searchTerms(args.search);
  if (terms.length > 0) {
    query = client
      .rpc(
        "searchSupplierQuotes",
        { company_id: companyId, terms },
        { count: listCount(args), get: true }
      )
      .select(withSearchLines("*", args)) as unknown as typeof query;
  }

  query = setGenericQueryFilters(query, args, SUPPLIER_QUOTES_PAGING);
  return query;
}

export async function getSupplierQuoteLine(
  client: SupabaseClient<Database>,
  supplierQuoteLineId: string
) {
  return client
    .from("supplierQuoteLines")
    .select("*")
    .eq("id", supplierQuoteLineId)
    .single();
}

export async function getSupplierQuoteLines(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
) {
  return client
    .from("supplierQuoteLines")
    .select("*")
    .eq("supplierQuoteId", supplierQuoteId)
    .order("sortOrder", { ascending: true });
}

export async function getSupplierQuoteLinePrices(
  client: SupabaseClient<Database>,
  supplierQuoteLineId: string
) {
  return client
    .from("supplierQuoteLinePrice")
    .select("*")
    .eq("supplierQuoteLineId", supplierQuoteLineId);
}

export async function getSupplierQuoteLinePricesByQuoteId(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
) {
  return client
    .from("supplierQuoteLinePrice")
    .select("*")
    .eq("supplierQuoteId", supplierQuoteId)
    .order("supplierQuoteLineId", { ascending: true });
}

export async function getSupplierQuotesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    supplierQuoteId: string;
  }>(client, "supplierQuote", "id, supplierQuoteId", (query) =>
    query.eq("companyId", companyId).order("createdAt", { ascending: false })
  );
}

export async function getSupplierShipping(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierShipping")
    .select("*")
    .eq("supplierId", supplierId)
    .single();
}

// Every location of each supplier, paged: a dropped row would make a supplier look single-location.
function supplierPartyReads(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierIds: string[]
) {
  return {
    suppliers: fetchAllByIds(supplierIds, (batch) =>
      client
        .from("supplier")
        .select("id, purchasingContactId")
        .eq("companyId", companyId)
        .in("id", batch)
        .order("id", { ascending: true })
    ),
    locations: fetchAllByIds(supplierIds, (batch) =>
      client
        .from("supplierLocation")
        .select("id, supplierId")
        .eq("companyId", companyId)
        .in("supplierId", batch)
        .order("id", { ascending: true })
    )
  };
}

/** Each supplier's default purchase order contact and location (`defaultPurchaseOrderSupplierParty`); none when the read fails. */
export async function getDefaultPurchaseOrderSupplierParties(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierIds: string[]
): Promise<Map<string, PurchaseOrderSupplierParty>> {
  const ids = [...new Set(supplierIds)];
  if (ids.length === 0) return new Map();
  return readDefaultPurchaseOrderSupplierParties(
    {
      ...supplierPartyReads(client, companyId, ids),
      shippings: fetchAllByIds(ids, (batch) =>
        client
          .from("supplierShipping")
          .select("supplierId, shippingSupplierLocationId")
          .eq("companyId", companyId)
          .in("supplierId", batch)
          .order("supplierId", { ascending: true })
      )
    },
    { companyId, supplierIds: ids }
  );
}

/**
 * The PO PDF's supplier address and contact, else the supplier's defaults; display only.
 */
export async function withSupplierPartyFallback<
  T extends Parameters<typeof withDefaultSupplierPrintFields>[0]
>(
  client: SupabaseClient<Database>,
  {
    companyId,
    order,
    locations
  }: {
    companyId: string;
    order: {
      supplierId: string | null;
      supplierContactId: string | null;
      supplierLocationId: string | null;
    };
    locations: T;
  }
): Promise<T> {
  const { supplierId } = order;
  if (!supplierId || (order.supplierContactId && order.supplierLocationId)) {
    return locations;
  }
  const party = (
    await getDefaultPurchaseOrderSupplierParties(client, companyId, [
      supplierId
    ])
  ).get(supplierId);
  const locationId = order.supplierLocationId
    ? null
    : party?.supplierLocationId;
  const contactId = order.supplierContactId ? null : party?.supplierContactId;
  if (!locationId && !contactId) return locations;

  const [location, contact] = await Promise.all([
    locationId ? getSupplierLocation(client, locationId) : null,
    contactId ? getSupplierContact(client, contactId, companyId) : null
  ]);
  if (location?.error || contact?.error) {
    logger.warning("Failed to load supplier default address for PO PDF", {
      supplierId,
      locationError: location?.error,
      contactError: contact?.error
    });
  }
  const address = location?.data?.address;
  const person = contact?.data?.contact;
  return withDefaultSupplierPrintFields(locations, order, {
    address: address
      ? {
          addressLine1: address.addressLine1,
          addressLine2: address.addressLine2,
          city: address.city,
          stateProvince: address.stateProvince,
          postalCode: address.postalCode,
          countryCode: address.country?.alpha2 ?? null,
          countryName: address.country?.name ?? null
        }
      : null,
    contact: person
      ? {
          fullName:
            [person.firstName, person.lastName].filter(Boolean).join(" ") ||
            null,
          email: person.email
        }
      : null
  });
}

/**
 * Batched report data for the Suppliers CSV export: the Purchasing/Invoice/Shipping
 * contact + address, one query per role. Queries supplierPayment/supplierShipping as
 * the FROM table (forward FK to supplierContact/supplierLocation) rather than
 * embedding them into `suppliers` — their FK back to supplier is composite
 * (supplierId, companyId), which supabase-js's type generator marks `isOneToOne:
 * false` even though supplierId alone is the real PK, so a reverse embed would type
 * (and risk behaving) as an array instead of a single object.
 */
export async function getSupplierReportContacts(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierIds: string[]
) {
  return Promise.all([
    fetchAllByIds(supplierIds, (batch) =>
      client
        .from("supplier")
        .select(
          `id, purchasingContact:supplierContact!supplier_purchasingContactId_fkey(contact(fullName, email, workPhone))`
        )
        .eq("companyId", companyId)
        .in("id", batch)
        .order("id", { ascending: true })
    ),
    fetchAllByIds(supplierIds, (batch) =>
      client
        .from("supplierPayment")
        .select(
          `supplierId,
         invoiceContact:supplierContact!supplierPayment_invoiceSupplierContactId_fkey(contact(fullName, email, workPhone)),
         invoiceLocation:supplierLocation!supplierPayment_invoiceSupplierLocationId_fkey(address(addressLine1, addressLine2, city, stateProvince, postalCode, country(name)))`
        )
        .eq("companyId", companyId)
        .in("supplierId", batch)
        .order("supplierId", { ascending: true })
    ),
    fetchAllByIds(supplierIds, (batch) =>
      client
        .from("supplierShipping")
        .select(
          `supplierId,
         shippingContact:supplierContact!supplierShipping_shippingSupplierContactId_fkey(contact(fullName, email, workPhone)),
         shippingLocation:supplierLocation!supplierShipping_shippingSupplierLocationId_fkey(address(addressLine1, addressLine2, city, stateProvince, postalCode, country(name)))`
        )
        .eq("companyId", companyId)
        .in("supplierId", batch)
        .order("supplierId", { ascending: true })
    )
  ]);
}

export const SUPPLIERS_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getSuppliers(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    type?: string | null;
    status?: string | null;
  }
) {
  let query = client
    .from("suppliers")
    .select(SUPPLIERS_LIST_COLUMNS, {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args.type) {
    query = query.eq("supplierTypeId", args.type);
  }

  if (args.status) {
    query = query.eq(
      "status",
      args.status as "Active" | "Inactive" | "Pending" | "Rejected"
    );
  }

  query = setGenericQueryFilters(query, args, SUPPLIERS_PAGING);
  return query;
}

export async function getSuppliersList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return fetchAllFromTable<{
    id: string;
    name: string;
  }>(client, "supplier", "id, name", (query) =>
    query.eq("companyId", companyId).order("name")
  );
}

export async function getSupplierType(
  client: SupabaseClient<Database>,
  supplierTypeId: string
) {
  return client
    .from("supplierType")
    .select("*")
    .eq("id", supplierTypeId)
    .single();
}

export async function getSupplierStage(
  client: SupabaseClient<Database>,
  supplierStageId: string,
  companyId: string
) {
  return client
    .from("supplierStage")
    .select("*")
    .eq("id", supplierStageId)
    .eq("companyId", companyId)
    .single();
}

export const SUPPLIER_STAGES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getSupplierStages(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("supplierStage")
    .select("id, name, color", {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, SUPPLIER_STAGES_PAGING);
  }

  return query;
}

export async function getSupplierStagesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("supplierStage")
    .select("id, name, color")
    .eq("companyId", companyId)
    .order("name");
}

export async function deleteSupplierStage(
  client: SupabaseClient<Database>,
  supplierStageId: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("supplierStage")
      .delete()
      .eq("id", supplierStageId)
      .eq("companyId", companyId)
      .select("id")
  );
}

export async function insertSupplierStage(
  client: SupabaseClient<Database>,
  supplierStage: {
    name: string;
    color: string | null;
    companyId: string;
    createdBy: string;
  }
) {
  return client.from("supplierStage").insert([supplierStage]).select("id");
}

export async function updateSupplierStage(
  client: SupabaseClient<Database>,
  supplierStage: {
    id: string;
    name: string;
    /** Left out, the stage keeps its color; null clears it. */
    color?: string | null;
    companyId: string;
    updatedBy: string;
  }
) {
  const { id, companyId, name, color, updatedBy } = supplierStage;
  return requireAffected(
    client
      .from("supplierStage")
      .update({
        name,
        ...(color !== undefined && { color }),
        updatedBy,
        updatedAt: datetime.timestamp()
      })
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

export const SUPPLIER_TYPES_PAGING: Paging = {
  defaultSorts: [{ column: "name", ascending: true }]
};

export async function getSupplierTypes(
  client: SupabaseClient<Database>,
  companyId: string,
  args?: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("supplierType")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args?.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  if (args) {
    query = setGenericQueryFilters(query, args, SUPPLIER_TYPES_PAGING);
  }

  return query;
}

export async function getSupplierTypesList(
  client: SupabaseClient<Database>,
  companyId: string
) {
  return client
    .from("supplierType")
    .select("id, name")
    .eq("companyId", companyId)
    .order("name");
}

export async function insertSupplier(
  client: SupabaseClient<Database>,
  supplier: Omit<z.infer<typeof supplierValidator>, "id"> & {
    companyId: string;
    createdBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client.from("supplier").insert([supplier]).select("*").single();
}

export async function insertSupplierContact(
  db: Kysely<KyselyDatabase>,
  supplierContact: {
    supplierId: string;
    companyId: string;
    contact: Omit<z.infer<typeof supplierContactValidator>, "email"> & {
      email?: string | null;
    };
    supplierLocationId?: string;
    customFields?: NonNullable<Json>;
  }
) {
  const { supplierId, companyId, supplierLocationId, contact } =
    supplierContact;
  if (
    !hasContactNameOrEmail({ ...contact, email: contact.email ?? undefined })
  ) {
    return { data: null, error: ruleError(contactNameOrEmailMessage.message) };
  }
  try {
    // One transaction: a contact with no supplier link is invisible in the app.
    const id = await withTransaction(db, async (trx) => {
      const owner = await trx
        .selectFrom("supplier")
        .select("id")
        .where("id", "=", supplierId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!owner) return "Supplier not found";
      if (
        !contact.email?.trim() &&
        (await isContactEmailRequired(trx, companyId, "supplier"))
      ) {
        return SUPPLIER_CONTACT_EMAIL_REQUIRED;
      }
      if (supplierLocationId) {
        const location = await trx
          .selectFrom("supplierLocation")
          .select("id")
          .where("id", "=", supplierLocationId)
          .where("supplierId", "=", supplierId)
          .executeTakeFirst();
        if (!location) return "Location not found";
      }

      const inserted = await trx
        .insertInto("contact")
        .values({
          companyId,
          isCustomer: false,
          firstName: contact.firstName,
          lastName: contact.lastName,
          title: contact.title,
          email: contact.email,
          mobilePhone: contact.mobilePhone,
          homePhone: contact.homePhone,
          workPhone: contact.workPhone,
          notes: contact.notes
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      const link = await trx
        .insertInto("supplierContact")
        .values({
          supplierId,
          contactId: inserted.id,
          supplierLocationId,
          companyId,
          customFields: toJson(supplierContact.customFields)
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return { id: link.id };
    });
    return typeof id === "string"
      ? { data: null, error: ruleError(id) }
      : { data: id, error: null };
  } catch (error) {
    logger.error("Failed to create supplier contact", {
      companyId,
      supplierId,
      error
    });
    return { data: null, error: error as Error };
  }
}

export async function insertSupplierInteraction(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierId: string
) {
  return client
    .from("supplierInteraction")
    .insert([{ companyId, supplierId }])
    .select("id")
    .single();
}

export async function insertSupplierLocation(
  client: SupabaseClient<Database>,
  supplierLocation: {
    supplierId: string;
    companyId: string;
    name: string;
    address: {
      addressLine1?: string;
      addressLine2?: string;
      city?: string;
      stateProvince?: string;
      postalCode?: string;
      countryCode?: string;
    };
    customFields?: NonNullable<Json>;
  }
) {
  const insertAddress = await client
    .from("address")
    .insert([
      { ...supplierLocation.address, companyId: supplierLocation.companyId }
    ])
    .select("id")
    .single();
  if (insertAddress.error) {
    return insertAddress;
  }

  const addressId = insertAddress.data?.id;
  if (!addressId) {
    return { data: null, error: new Error("Address ID not found") };
  }

  return client
    .from("supplierLocation")
    .insert([
      {
        supplierId: supplierLocation.supplierId,
        addressId,
        name: supplierLocation.name,
        companyId: supplierLocation.companyId,
        customFields: supplierLocation.customFields
      }
    ])
    .select("id")
    .single();
}

/** Not published: `purchasing_finalizePurchaseOrderAndNotify` finalizes, and runs the approval rule this skips. */
export async function finalizePurchaseOrder(
  client: SupabaseClient<Database>,
  purchaseOrderId: string,
  userId: string
) {
  const [purchaseOrder, lines] = await Promise.all([
    getPurchaseOrder(client, purchaseOrderId),
    getPurchaseOrderLines(client, purchaseOrderId)
  ]);
  const { status } = getPurchaseOrderStatus(lines.data || []);

  const updateData: Database["public"]["Tables"]["purchaseOrder"]["Update"] = {
    status,
    updatedAt: datetime.timestamp(),
    updatedBy: userId
  };

  // Only set orderDate if it's not already set
  if (!purchaseOrder.data?.orderDate) {
    const companyTz = await getCompanyTimeZone(
      client,
      purchaseOrder.data?.companyId ?? ""
    );
    updateData.orderDate = datetime.today(companyTz).toString();
  }

  const updated = await client
    .from("purchaseOrder")
    .update(updateData)
    .eq("id", purchaseOrderId)
    .in("status", purchaseOrderStatus.from(status))
    .select("id");
  if (updated.error || updated.data.length > 0) return updated;
  return {
    data: null,
    error: new ValidationError({
      message: purchaseOrderStatus.refusal(
        purchaseOrder.data?.status ?? null,
        status
      )
    })
  };
}

/** Not published: `purchasing_sendSupplierQuoteToSupplier` sends a quote, with its share link and email. */
export async function sendSupplierQuote(
  client: SupabaseClient<Database>,
  supplierQuoteId: string,
  userId: string,
  sharedFilePaths?: string[]
) {
  // Send keeps status as Draft, just updates timestamp
  const quoteUpdate = await requireAffected(
    client
      .from("supplierQuote")
      .update({
        ...(sharedFilePaths ? { sharedFilePaths } : {}),
        updatedAt: datetime.timestamp(),
        updatedBy: userId
      })
      .eq("id", supplierQuoteId)
      .select("id")
  );

  if (quoteUpdate.error) {
    return quoteUpdate;
  }

  return { data: null, error: null };
}

export async function updatePurchaseOrderExchangeRate(
  client: SupabaseClient<Database>,
  data: {
    id: string;
    exchangeRate: number;
  }
) {
  const update = {
    id: data.id,
    exchangeRate: data.exchangeRate,
    exchangeRateUpdatedAt: new Date().toISOString()
  };

  return requireAffected(
    client.from("purchaseOrder").update(update).eq("id", update.id).select("id")
  );
}

export async function updatePurchaseOrderFavorite(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    favorite: boolean;
    userId: string;
  }
) {
  const { id, favorite, userId } = args;
  if (!favorite) {
    return client
      .from("purchaseOrderFavorite")
      .delete()
      .eq("purchaseOrderId", id)
      .eq("userId", userId);
  } else {
    return client
      .from("purchaseOrderFavorite")
      .insert({ purchaseOrderId: id, userId: userId });
  }
}

/** Not published: a bare status write skips approval. Use `purchasing_finalizePurchaseOrderAndNotify`, `_reopen` or `_close`. */
export async function updatePurchaseOrderStatus(
  client: SupabaseClient<Database>,
  update: {
    id: string;
    status: (typeof purchaseOrderStatusType)[number];
    assignee: null | undefined;
    updatedBy: string;
  }
) {
  return requireAffected(
    client.from("purchaseOrder").update(update).eq("id", update.id).select("id")
  );
}

/** `updatePurchaseOrderStatus` on a Kysely handle, for a status change that
 *  must share a transaction with other writes. Returns the rows updated. */
export async function setPurchaseOrderStatus(
  db: Kysely<KyselyDatabase>,
  {
    id,
    companyId,
    status,
    assignee,
    updatedBy
  }: {
    id: string;
    companyId: string;
    status: (typeof purchaseOrderStatusType)[number];
    assignee: null | undefined;
    updatedBy: string;
  }
) {
  const result = await db
    .updateTable("purchaseOrder")
    .set({ status, assignee, updatedBy, updatedAt: datetime.timestamp() })
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .where("status", "in", purchaseOrderStatus.from(status))
    .executeTakeFirst();
  return Number(result.numUpdatedRows ?? 0);
}

/**
 * Sends a purchase order to Needs Approval and opens its approval request,
 * unless one is already pending. Call it inside a transaction, so an order
 * never waits for an approval that was not requested. The status update
 * locks the order first, which serialises two finalizes of one order.
 * Returns whether a request was opened; throws when the order is not found.
 */
export async function submitPurchaseOrderForApproval(
  db: Kysely<KyselyDatabase>,
  {
    id,
    companyId,
    userId,
    amount,
    orderDate,
    fromStatuses,
    priorVersion
  }: {
    id: string;
    companyId: string;
    userId: string;
    amount: number;
    /** Today in the company's timezone: set only when the order has none. */
    orderDate: string;
    /**
     * Move the order only from these statuses. An order in another status is
     * left alone and the call returns false (it changed since it was read).
     */
    fromStatuses?: readonly (typeof purchaseOrderStatusType)[number][];
    /** The order as it was before the edit this request is for. */
    priorVersion?: PurchaseOrderVersion;
  }
) {
  const updated = await db
    .updateTable("purchaseOrder")
    .set({
      status: "Needs Approval",
      orderDate: sql<string>`COALESCE("orderDate", ${orderDate})`,
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    })
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      purchaseOrderStatus.from("Needs Approval", fromStatuses)
    )
    .executeTakeFirst();
  if (Number(updated.numUpdatedRows ?? 0) !== 1) {
    if (fromStatuses) return false;
    const current = await db
      .selectFrom("purchaseOrder")
      .select("status")
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!current)
      throw new NotFoundError({ message: "Purchase order not found" });
    throw new ValidationError({
      message: purchaseOrderStatus.refusal(current.status, "Needs Approval")
    });
  }

  const pending = await db
    .selectFrom("approvalRequest")
    .select("id")
    .where("documentType", "=", "purchaseOrder")
    .where("documentId", "=", id)
    .where("companyId", "=", companyId)
    .where("status", "=", "Pending")
    .executeTakeFirst();
  if (pending) return false;

  const request = await db
    .insertInto("approvalRequest")
    .values({
      documentType: "purchaseOrder",
      documentId: id,
      requestedBy: userId,
      amount,
      hasPriorVersion: priorVersion !== undefined,
      companyId,
      createdBy: userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (priorVersion) {
    await insertPurchaseOrderVersion(db, {
      companyId,
      userId,
      approvalRequestId: request.id,
      purchaseOrderId: id,
      version: priorVersion
    });
  }
  return true;
}

/**
 * Keeps an order's version with its approval request, as rows of
 * `purchaseOrderVersion` (the exchange rate and the delivery) and
 * `purchaseOrderLineVersion` (one per line, naming the live line). The rows
 * carry the same foreign keys as the live rows, so a row they name that is
 * deleted later is nulled here too, and a company restore renumbers the line
 * references with the lines.
 */
async function insertPurchaseOrderVersion(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    userId,
    approvalRequestId,
    purchaseOrderId,
    version
  }: {
    companyId: string;
    userId: string;
    approvalRequestId: string;
    purchaseOrderId: string;
    version: PurchaseOrderVersion;
  }
) {
  const delivery: Record<string, unknown> = {};
  for (const column of PURCHASE_ORDER_DELIVERY_VERSION_COLUMNS) {
    if (version.delivery && column in version.delivery) {
      delivery[column] = version.delivery[column];
    }
  }
  if ("customFields" in delivery) {
    delivery.customFields = toJson(delivery.customFields);
  }
  // The delivery and line columns come from the version column lists, which
  // are typed against the live tables; the version tables repeat them.
  const header = await db
    .insertInto("purchaseOrderVersion")
    .values({
      companyId,
      approvalRequestId,
      purchaseOrderId,
      exchangeRate: version.exchangeRate,
      hasDelivery: version.delivery !== null,
      ...delivery,
      createdBy: userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if (version.lines.length === 0) return;
  await db
    .insertInto("purchaseOrderLineVersion")
    .values(
      version.lines.map(({ id, ...line }) => {
        const columns: Record<string, unknown> = {};
        for (const column of PURCHASE_ORDER_LINE_VERSION_COLUMNS) {
          if (column in line) columns[column] = line[column];
        }
        for (const json of ["customFields", "externalNotes", "internalNotes"]) {
          if (json in columns) columns[json] = toJson(columns[json]);
        }
        return {
          companyId,
          purchaseOrderVersionId: header.id,
          purchaseOrderLineId: id,
          ...columns,
          purchaseOrderLineType: z
            .enum(Constants.public.Enums.purchaseOrderLineType)
            .parse(line.purchaseOrderLineType),
          createdBy: userId
        };
      })
    )
    .execute();
}

/**
 * The version an approval request kept, read back from its rows into the
 * shape `restorePurchaseOrderVersion` takes, or null when it kept none. A
 * line whose live line is gone (`purchaseOrderLineId` nulled by its delete)
 * gets an id no line has, so the restore plan finds the version no longer
 * fits the order.
 */
export async function getKeptPurchaseOrderVersion(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  approvalRequestId: string
): Promise<PurchaseOrderVersion | null> {
  const header = await db
    .selectFrom("purchaseOrderVersion")
    .select([
      "id",
      "exchangeRate",
      "hasDelivery",
      ...PURCHASE_ORDER_DELIVERY_VERSION_COLUMNS
    ])
    .where("approvalRequestId", "=", approvalRequestId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!header) return null;
  const lines = await db
    .selectFrom("purchaseOrderLineVersion")
    .select(["purchaseOrderLineId", ...PURCHASE_ORDER_LINE_VERSION_COLUMNS])
    .where("purchaseOrderVersionId", "=", header.id)
    .where("companyId", "=", companyId)
    .execute();
  const { id: _id, exchangeRate, hasDelivery, ...delivery } = header;
  return {
    exchangeRate: exchangeRate === null ? null : Number(exchangeRate),
    delivery: hasDelivery ? delivery : null,
    lines: lines.map(({ purchaseOrderLineId, ...line }) => ({
      id: purchaseOrderLineId ?? "",
      ...line
    }))
  };
}

/**
 * Each released order as it is now, to keep with an approval request its
 * edit raises (`priorVersion`): the header's exchange rate, the delivery and
 * the lines, in three queries.
 */
export async function getPurchaseOrderVersions(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  purchaseOrderIds: string[]
): Promise<Map<string, PurchaseOrderVersion>> {
  const ids = [...new Set(purchaseOrderIds)];
  const versions = new Map<string, PurchaseOrderVersion>();
  if (ids.length === 0) return versions;
  const [orders, deliveries, lines] = await Promise.all([
    db
      .selectFrom("purchaseOrder")
      .select(["id", "exchangeRate"])
      .where("id", "in", ids)
      .where("companyId", "=", companyId)
      .execute(),
    db
      .selectFrom("purchaseOrderDelivery")
      .select(["id", ...PURCHASE_ORDER_DELIVERY_VERSION_COLUMNS])
      .where("id", "in", ids)
      .where("companyId", "=", companyId)
      .execute(),
    db
      .selectFrom("purchaseOrderLine")
      .select(["id", "purchaseOrderId", ...PURCHASE_ORDER_LINE_VERSION_COLUMNS])
      .where("purchaseOrderId", "in", ids)
      .where("companyId", "=", companyId)
      .execute()
  ]);
  for (const order of orders) {
    const delivery = deliveries.find((row) => row.id === order.id);
    versions.set(order.id, {
      exchangeRate:
        order.exchangeRate === null ? null : Number(order.exchangeRate),
      delivery: delivery ? omitKey(delivery, "id") : null,
      lines: lines
        .filter((line) => line.purchaseOrderId === order.id)
        .map((line) => omitKey(line, "purchaseOrderId"))
    });
  }
  return versions;
}

function omitKey<T extends Record<string, unknown>, K extends keyof T>(
  row: T,
  key: K
): Omit<T, K> {
  const { [key]: _omitted, ...rest } = row;
  return rest;
}

/**
 * Puts a rejected order back to the version its request kept, inside the
 * rejection's transaction: the lines (`planPurchaseOrderRestore`), the
 * delivery and the exchange rate, then the status its lines give, as at
 * release. Returns false, changing nothing, when the order is not Rejected or
 * the version no longer fits its lines.
 */
export async function restorePurchaseOrderVersion(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    userId,
    purchaseOrderId,
    version
  }: {
    companyId: string;
    userId: string;
    purchaseOrderId: string;
    version: PurchaseOrderVersion;
  }
): Promise<boolean> {
  return withTransaction(db, async (trx) => {
    const order = await trx
      .selectFrom("purchaseOrder")
      .select("status")
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (order?.status !== "Rejected") return false;

    const current = await trx
      .selectFrom("purchaseOrderLine")
      .select([
        "id",
        "purchaseQuantity",
        "quantityReceived",
        "quantityInvoiced",
        "receivedComplete"
      ])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .execute();
    const plan = planPurchaseOrderRestore(version, current);
    if (!plan.restorable) return false;

    const stamp = { updatedBy: userId, updatedAt: datetime.timestamp() };
    if (plan.deleteIds.length > 0) {
      await releasePurchaseRequisitions(trx, {
        companyId,
        userId,
        at: stamp.updatedAt,
        purchaseOrderLineIds: plan.deleteIds
      });
      await trx
        .deleteFrom("purchaseOrderLine")
        .where("id", "in", plan.deleteIds)
        .where("purchaseOrderId", "=", purchaseOrderId)
        .where("companyId", "=", companyId)
        .execute();
    }
    await updateRowsById(
      trx,
      "purchaseOrderLine",
      companyId,
      plan.updates.map(({ id, data }) => ({
        id,
        data: { ...data, ...stamp }
      }))
    );
    if (version.delivery) {
      const delivery: Record<string, unknown> = {};
      for (const column of PURCHASE_ORDER_DELIVERY_VERSION_COLUMNS) {
        if (column in version.delivery) {
          delivery[column] = version.delivery[column];
        }
      }
      await updateRowsById(trx, "purchaseOrderDelivery", companyId, [
        { id: purchaseOrderId, data: { ...delivery, ...stamp } }
      ]);
    }

    const lines = await trx
      .selectFrom("purchaseOrderLine")
      .select(["purchaseOrderLineType", "invoicedComplete", "receivedComplete"])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .execute();
    const { status } = getPurchaseOrderStatus(lines);
    await trx
      .updateTable("purchaseOrder")
      .set({ status, exchangeRate: version.exchangeRate, ...stamp })
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .where("status", "in", purchaseOrderStatus.from(status, ["Rejected"]))
      .execute();
    return true;
  });
}

/**
 * Rejects a purchase order's pending request. When the request is for an
 * edit of a released order (it kept a `priorVersion`), the order goes back
 * to that version and to the status its lines give, in the same transaction:
 * the version that was approved stays live. A first approval, or a version
 * that no longer fits, leaves the order Rejected.
 *
 * `restored` says whether the order went back to its approved version;
 * `versionKept` whether the request had one to go back to. A request with a
 * version that was not restored leaves the order Rejected with the edit's
 * values, which the caller tells the approver.
 */
export async function rejectPurchaseOrderApproval(
  db: Kysely<KyselyDatabase>,
  {
    approvalRequestId,
    purchaseOrderId,
    companyId,
    userId
  }: {
    approvalRequestId: string;
    purchaseOrderId: string;
    companyId: string;
    userId: string;
  }
): Promise<
  | { data: { restored: boolean; versionKept: boolean }; error: null }
  | { data: null; error: { message: string } }
> {
  class RejectionRefused extends Error {
    constructor(readonly refusal: { message: string }) {
      super(refusal.message);
    }
  }
  try {
    return await withTransaction(db, async (trx) => {
      const rejected = await rejectRequest(trx, approvalRequestId, userId);
      // Roll back whatever the rejection wrote before it failed.
      if (rejected.error) throw new RejectionRefused(rejected.error);

      const request = await trx
        .selectFrom("approvalRequest")
        .select("hasPriorVersion")
        .where("id", "=", approvalRequestId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!request?.hasPriorVersion) {
        return { data: { restored: false, versionKept: false }, error: null };
      }
      const version = await getKeptPurchaseOrderVersion(
        trx,
        companyId,
        approvalRequestId
      );
      if (!version) {
        logger.warning("A rejected approval kept no version rows", {
          companyId,
          purchaseOrderId,
          approvalRequestId
        });
        return { data: { restored: false, versionKept: true }, error: null };
      }
      // The version's references are kept by the database (a deleted row is
      // nulled, never dangling), so the restore fails only on a rule the live
      // row refuses: a constraint, or a trigger. Such a version can never be
      // written back; without the savepoint the failure would roll the
      // rejection back too, and the order could never leave Needs Approval.
      // With it, the rejection stands and the order stays Rejected, as for
      // any version that no longer fits. Any other failure (a lock timeout, a
      // lost connection) fails the rejection, so the approver can try again
      // and the order is restored.
      await sql`SAVEPOINT restore_purchase_order_version`.execute(trx);
      let restored: boolean;
      try {
        restored = await restorePurchaseOrderVersion(trx, {
          companyId,
          userId,
          purchaseOrderId,
          version
        });
        await sql`RELEASE SAVEPOINT restore_purchase_order_version`.execute(
          trx
        );
      } catch (error) {
        if (!isUnrestorableVersionError(error)) throw error;
        await sql`ROLLBACK TO SAVEPOINT restore_purchase_order_version`.execute(
          trx
        );
        logger.warning(
          "A rejected edit's version was refused by the live row",
          {
            companyId,
            purchaseOrderId,
            approvalRequestId,
            error
          }
        );
        restored = false;
      }
      if (!restored) {
        logger.warning(
          "A rejected edit could not be undone; the order stays Rejected",
          {
            companyId,
            purchaseOrderId,
            approvalRequestId
          }
        );
      }
      return { data: { restored, versionKept: true }, error: null };
    });
  } catch (error) {
    if (error instanceof RejectionRefused) {
      return { data: null, error: error.refusal };
    }
    throw error;
  }
}

/**
 * A failure that means a stored version can never be written back: an
 * integrity constraint (SQLSTATE class 23: a check, a not-null, a unique, a
 * foreign key) or a rule a trigger raised (P0001). Not a lock timeout, a
 * deadlock or a lost connection, which a retry gets past.
 */
function isUnrestorableVersionError(error: unknown): boolean {
  const kind = classify(error)?.kind;
  return (
    kind === "raised" ||
    kind === "duplicate" ||
    kind === "stillUsed" ||
    kind === "noMatch" ||
    kind === "required" ||
    kind === "breaksRule"
  );
}

export type PurchaseOrderApprovalState = {
  id: string;
  readableId: string | null;
  status: (typeof purchaseOrderStatusType)[number] | null;
  /** The `purchaseOrders` view's total: base currency, tax and shipping in. */
  total: number;
  /** The amount of the latest Approved request, or null when none exists. */
  approvedAmount: number | null;
  /** The `purchaseOrders` view's received quantity over the lines. */
  receivedQuantity: number;
};

/**
 * Each order's status, total and approved amount, in two queries. Pass the
 * service role: `approvalRequest` has no API read policy.
 */
export async function getPurchaseOrderApprovalStates(
  system: SupabaseClient<Database>,
  companyId: string,
  purchaseOrderIds: string[]
): Promise<
  | { data: Map<string, PurchaseOrderApprovalState>; error: null }
  | { data: null; error: PostgrestError }
> {
  const ids = [...new Set(purchaseOrderIds.filter(Boolean))];
  const states = new Map<string, PurchaseOrderApprovalState>();
  if (ids.length === 0) return { data: states, error: null };

  const [orders, approved] = await Promise.all([
    system
      .from("purchaseOrders")
      .select("id, purchaseOrderId, status, orderTotal, receivedQuantity")
      .eq("companyId", companyId)
      .in("id", ids),
    // Paged: many orders at once (an invoice's) can hold more approved
    // requests than one response returns, and a cut tail would read as
    // "no approved amount".
    fetchAllRecords(() =>
      system
        .from("approvalRequest")
        .select("id, documentId, amount, decisionAt")
        .eq("companyId", companyId)
        .eq("documentType", "purchaseOrder")
        .eq("status", "Approved")
        .in("documentId", ids)
        .order("decisionAt", { ascending: false })
        .order("id")
    )
  ]);
  if (orders.error) return { data: null, error: orders.error };
  if (approved.error) return { data: null, error: approved.error };

  const approvedAmountById = new Map<string, number | null>();
  for (const request of approved.data ?? []) {
    // Newest first: the first row per order is its latest approval. A latest
    // approval with no amount approved no amount to hold the order to: null,
    // never $0 (which would hold every such order) and never an older
    // approval's amount.
    if (approvedAmountById.has(request.documentId)) continue;
    approvedAmountById.set(
      request.documentId,
      request.amount === null ? null : Number(request.amount)
    );
  }

  for (const order of orders.data ?? []) {
    if (!order.id) continue;
    states.set(order.id, {
      id: order.id,
      readableId: order.purchaseOrderId ?? null,
      status: order.status ?? null,
      total: Number(order.orderTotal ?? 0),
      approvedAmount: approvedAmountById.get(order.id) ?? null,
      receivedQuantity: Number(order.receivedQuantity ?? 0)
    });
  }
  return { data: states, error: null };
}

/**
 * Why goods may not be received or invoiced against these orders, or null
 * when every one is released (for an invoice, released or Closed) and within
 * its approved amount. An id with no order is left to the caller's own
 * not-found check.
 */
export async function getPurchaseOrderFundsRefusal(
  system: SupabaseClient<Database>,
  companyId: string,
  purchaseOrderIds: string[],
  intent: PurchaseOrderFundsIntent
): Promise<
  { data: string | null; error: null } | { data: null; error: PostgrestError }
> {
  const states = await getPurchaseOrderApprovalStates(
    system,
    companyId,
    purchaseOrderIds
  );
  if (states.error) return states;
  for (const order of states.data.values()) {
    // An order above its approved amount with no rule covering the new
    // total is not waiting for anyone (`settlePurchaseOrderAmendment` raised
    // no request), so nothing holds it.
    const held =
      exceedsApprovedAmount(order.total, order.approvedAmount) &&
      (await isApprovalRequired(
        system,
        "purchaseOrder",
        companyId,
        order.total
      ));
    const refusal = purchaseOrderFundsRefusal(
      held ? order : { ...order, approvedAmount: null },
      intent
    );
    if (refusal) return { data: refusal, error: null };
  }
  return { data: null, error: null };
}

/**
 * The funds gate as a service-function refusal: a `rule` error when goods may
 * not be received or invoiced against these orders, else null. Every caller
 * that moves goods or money against a purchase order runs it (receipts,
 * invoices from an order, invoice posting), so the API and MCP get the same
 * answer as the page.
 */
export async function purchaseOrderFundsGate(
  ctx: ServiceContext,
  purchaseOrderIds: string | null | undefined | (string | null | undefined)[],
  {
    intent,
    purchaseOrderLineIds = []
  }: {
    intent: PurchaseOrderFundsIntent;
    purchaseOrderLineIds?: (string | null | undefined)[];
  }
): Promise<ServiceError | null> {
  const ids = (
    Array.isArray(purchaseOrderIds) ? purchaseOrderIds : [purchaseOrderIds]
  ).filter((id): id is string => Boolean(id));
  const lineIds = purchaseOrderLineIds.filter((id): id is string =>
    Boolean(id)
  );
  if (lineIds.length > 0) {
    const lines = await ctx.asSystem.supabase
      .from("purchaseOrderLine")
      .select("purchaseOrderId")
      .eq("companyId", ctx.company.id)
      .in("id", lineIds);
    if (lines.error) {
      return new InternalError({
        message: "Failed to read the purchase order lines",
        cause: lines.error
      });
    }
    for (const line of lines.data ?? []) ids.push(line.purchaseOrderId);
  }
  if (ids.length === 0) return null;
  const funds = await getPurchaseOrderFundsRefusal(
    ctx.asSystem.supabase,
    ctx.company.id,
    ids,
    intent
  );
  if (funds.error) {
    return new InternalError({
      message: "Failed to read the purchase order",
      cause: funds.error
    });
  }
  return funds.data ? new RuleError({ message: funds.data }) : null;
}

/**
 * Read before an edit: the order's status, its total before the edit (the
 * baseline `settlePurchaseOrderAmendment` compares against when the order has
 * no approved request), and why the edit is refused, or null.
 * `supplierId` / `currencyCode`: the values the edit would write, if any.
 */
export async function getPurchaseOrderEditRefusal(
  client: SupabaseClient<Database>,
  companyId: string,
  purchaseOrderId: string,
  edit: { supplierId?: string | null; currencyCode?: string | null } = {}
): Promise<
  | {
      data: {
        status: (typeof purchaseOrderStatusType)[number] | null;
        total: number;
        refusal: string | null;
      } | null;
      error: null;
    }
  | { data: null; error: PostgrestError }
> {
  const order = await client
    .from("purchaseOrders")
    .select("status, orderTotal, supplierId, currencyCode")
    .eq("id", purchaseOrderId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (order.error) return { data: null, error: order.error };
  if (!order.data) return { data: null, error: null };
  const changesSupplierOrCurrency =
    (edit.supplierId !== undefined &&
      edit.supplierId !== order.data.supplierId) ||
    (edit.currencyCode !== undefined &&
      edit.currencyCode !== order.data.currencyCode);
  return {
    data: {
      status: order.data.status,
      total: Number(order.data.orderTotal ?? 0),
      refusal: purchaseOrderEditRefusal(order.data.status, {
        changesSupplierOrCurrency
      })
    },
    error: null
  };
}

/**
 * Runs `run` while holding each order's edit lock, so two edits of one order
 * run one after the other: the second reads the status the first left, and
 * is refused if the first sent the order back to approval. Without it, an
 * edit could pass the status check, then land on an order another edit had
 * just sent to approval, and the pending request would not include it.
 *
 * The lock is a transaction-scoped advisory lock on a connection of its own.
 * It holds no row locks, so the reads and writes `run` makes on other
 * connections never wait on it. A caller that waits more than 5 seconds for
 * the lock is refused as a conflict: shorter than the pool's 10-second
 * connection timeout, so callers waiting for one order's lock give their
 * connections back before the edit holding it runs out of time for one.
 */
export async function withPurchaseOrderEditLock<T>(
  ctx: ServiceContext,
  purchaseOrderIds: string[],
  run: () => Promise<T>
): Promise<T | ServiceError> {
  class EditLockBusy extends Error {}
  const keys = [...new Set(purchaseOrderIds)].map(
    (id) => `purchase-order-edit:${ctx.company.id}:${id}`
  );
  const edited = await Result.tryPromise({
    try: () =>
      withTransaction(ctx.asSystem.pg, async (trx) => {
        await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
        // Sorted by key, so two edits of the same orders cannot deadlock.
        const locked = await Result.tryPromise({
          try: () =>
            sql`SELECT pg_advisory_xact_lock(k) FROM (SELECT DISTINCT hashtextextended(key, 0) AS k FROM unnest(${keys}::text[]) AS key ORDER BY k) AS locks`.execute(
              trx
            ),
          catch: (error) => error
        });
        if (locked.isErr()) {
          throw classify(locked.error)?.kind === "contention"
            ? new EditLockBusy()
            : locked.error;
        }
        return run();
      }),
    catch: (error) => error
  });
  if (edited.isOk()) return edited.value;
  if (edited.error instanceof EditLockBusy) {
    return new ConflictError({
      message:
        "Another change to this purchase order is being saved. Try again in a moment."
    });
  }
  // Anything else is the edit's own failure, for the operation to report.
  throw edited.error;
}

type AmendPurchaseOrderOptions = {
  supplierId?: string | null;
  currencyCode?: string | null;
  line?: {
    quantityReceived: number | null;
    quantityInvoiced: number | null;
    purchaseQuantity: number | null | undefined;
    receivedComplete?: boolean;
    /** The line's own identity fields, compared with `edit`'s. */
    purchaseOrderLineType?: string | null;
    itemId?: string | null;
    assetId?: string | null;
    purchaseUnitOfMeasureCode?: string | null;
    conversionFactor?: number | null;
    /** The line's own dates, compared with `dates`. */
    requiredDate?: string | null;
    promisedDate?: string | null;
    receivedDate?: string | null;
    /** The identity fields the edit writes. */
    edit?: Partial<PurchaseOrderLineIdentity>;
    /** The dates the edit writes, each under its own rule. */
    dates?: Partial<Record<PurchaseOrderLineDateField, string | null>>;
  };
  /** False for an edit that cannot change the total. */
  settle?: boolean;
  restatesStatus?: boolean;
  /** The edit sets a line's part number choice. */
  setsPartNumberDisplay?: boolean;
};

/**
 * Runs one edit of a purchase order for a service function: refuses it as
 * `purchaseOrderEditRefusal` says, runs `write`, then settles the approval
 * (`settlePurchaseOrderAmendment`) when the order is released. A failed
 * settle is logged, not returned: the edit is saved. When the order has an
 * approved request, the funds gate then refuses to receive or invoice it
 * above that amount; an order released with no request has no amount to hold
 * it to, so it stays released until an edit settles again.
 *
 * `line`: the line the edit changes, with the quantity it writes (null for a
 * delete), checked against what was received and invoiced. A released order
 * never deletes a line (`purchaseOrderLineDeleteRefusal`).
 * `restatesStatus`: the edit adds, changes or deletes a line, so a released
 * order's status is derived from its lines again (`restatePurchaseOrderStatus`)
 * before the approval is settled.
 */
export async function amendPurchaseOrder<T>(
  ctx: ServiceContext,
  purchaseOrderId: string,
  write: () => Promise<T>,
  options: AmendPurchaseOrderOptions = {}
): Promise<T | ServiceError> {
  const result = await withPurchaseOrderEditLock(ctx, [purchaseOrderId], () =>
    amendLockedPurchaseOrder(ctx, purchaseOrderId, write, options)
  );
  // A line's quantity edit can make it received, or no longer received. Out
  // of the lock: the lock holds a connection of its own until it is released.
  if (!isServiceError(result) && (options.line || options.restatesStatus)) {
    await syncPurchaseRequisitionsReceived(ctx, {
      purchaseOrderIds: [purchaseOrderId]
    });
  }
  return result;
}

/** `amendPurchaseOrder`'s body, run under the order's edit lock. */
async function amendLockedPurchaseOrder<T>(
  ctx: ServiceContext,
  purchaseOrderId: string,
  write: () => Promise<T>,
  {
    supplierId,
    currencyCode,
    line,
    settle = true,
    restatesStatus = false,
    setsPartNumberDisplay = false
  }: AmendPurchaseOrderOptions = {}
): Promise<T | ServiceError> {
  const gate = await getPurchaseOrderEditRefusal(
    ctx.asCaller.supabase,
    ctx.company.id,
    purchaseOrderId,
    { supplierId, currencyCode }
  );
  if (gate.error) {
    return new InternalError({
      message: "Failed to read the purchase order",
      cause: gate.error
    });
  }
  if (!gate.data)
    return new NotFoundError({ message: "Purchase order not found" });
  if (gate.data.refusal) return new RuleError({ message: gate.data.refusal });
  if (setsPartNumberDisplay) {
    const refusal = purchaseOrderPartNumberRefusal(gate.data.status);
    if (refusal) return new RuleError({ message: refusal });
  }
  if (line) {
    const lineRefusal =
      (line.purchaseQuantity === null
        ? purchaseOrderLineDeleteRefusal(gate.data.status)
        : null) ??
      purchaseOrderLineAmendRefusal(line, line.purchaseQuantity, line.edit);
    if (lineRefusal) return new RuleError({ message: lineRefusal });
    // A date the edit changes follows the same rule as the date routes. A
    // date the edit leaves out is not a change.
    for (const [field, value] of Object.entries(line.dates ?? {})) {
      const dateField = field as PurchaseOrderLineDateField;
      if (value === undefined) continue;
      if ((value ?? null) === (line[dateField] ?? null)) continue;
      const dateRefusal = purchaseOrderLineDateRefusal(dateField, {
        status: gate.data.status,
        receivedComplete: line.receivedComplete ?? false
      });
      if (dateRefusal) return new RuleError({ message: dateRefusal });
    }
  }

  // The order before the edit: if the edit sends it back to approval, a
  // rejection restores this version.
  const settles = settle && isPurchaseOrderAmendable(gate.data.status);
  let priorVersion: PurchaseOrderVersion | undefined;
  if (settles) {
    try {
      priorVersion = (
        await getPurchaseOrderVersions(ctx.asSystem.pg, ctx.company.id, [
          purchaseOrderId
        ])
      ).get(purchaseOrderId);
    } catch (error) {
      return new InternalError({
        message: "Failed to read the purchase order",
        cause: error
      });
    }
  }

  const result = await write();
  if (isServiceError(result)) return result;

  if (settles) {
    try {
      await settlePurchaseOrderAmendment(
        ctx.asSystem.pg,
        ctx.asSystem.supabase,
        {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          purchaseOrderId,
          previousTotal: gate.data.total,
          priorVersion
        }
      );
    } catch (error) {
      logger.error(
        "Failed to settle the approval of an edited purchase order",
        {
          companyId: ctx.company.id,
          purchaseOrderId,
          error
        }
      );
    }
  }
  // After the settle: an edit that completes every line while taking the
  // total above the approved amount would otherwise read as Completed, which
  // the settle leaves alone. A restate is a no-op on an order sent back.
  if (restatesStatus && isPurchaseOrderAmendable(gate.data.status)) {
    try {
      await restatePurchaseOrderStatus(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        purchaseOrderId
      });
    } catch (error) {
      logger.error("Failed to restate the status of an edited purchase order", {
        companyId: ctx.company.id,
        purchaseOrderId,
        error
      });
    }
  }

  return result;
}

/**
 * Why `itemId` may not go on a purchase order line, or null: an item a
 * change notice is still holding is a draft revision the supplier has never
 * been shown. Read as the system, as the line routes did; nothing when the
 * edit names no item.
 */
export async function unreleasedChangeOrderRefusal(
  ctx: ServiceContext,
  itemId: string | null | undefined
): Promise<ServiceError | null> {
  if (!itemId) return null;
  const issue = await getUnreleasedChangeOrderIssue(ctx.asSystem.supabase, {
    itemId,
    companyId: ctx.company.id
  });
  return issue
    ? new RuleError({ message: `${issue} It cannot be purchased.` })
    : null;
}

/**
 * The job of a line that names a job operation: the operation's. A receipt's
 * cost stays the job's through the line's own `jobId` once the operation is
 * deleted (SQL `job_receipt_line_references`), so a line sent with only the
 * operation gets its job, and a job that is not the operation's is refused.
 * Read with the service role, since a buyer may not hold production view.
 */
export async function lineOperationJob(
  ctx: ServiceContext,
  line: { jobId?: string | null; jobOperationId?: string | null }
): Promise<string | null | ServiceError> {
  if (!line.jobOperationId) return line.jobId ?? null;
  const operation = await ctx.asSystem.supabase
    .from("jobOperation")
    .select("jobId")
    .eq("id", line.jobOperationId)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  if (operation.error) {
    return new InternalError({
      message: "Failed to read the job operation",
      cause: operation.error
    });
  }
  if (!operation.data)
    return new NotFoundError({ message: "Job operation not found" });
  if (line.jobId && line.jobId !== operation.data.jobId) {
    return new ValidationError({
      message: "The operation is not an operation of the line's job"
    });
  }
  return operation.data.jobId;
}

/** The line an edit names, with what was received and invoiced on it. */
export async function getPurchaseOrderLineForAmendment(
  ctx: ServiceContext,
  purchaseOrderLineId: string
) {
  return ctx.asCaller.supabase
    .from("purchaseOrderLine")
    .select(
      "id, purchaseOrderId, quantityReceived, quantityInvoiced, receivedComplete, purchaseOrderLineType, itemId, assetId, purchaseUnitOfMeasureCode, conversionFactor, jobId, jobOperationId, requiredDate, promisedDate, receivedDate, partNumberDisplay"
    )
    .eq("id", purchaseOrderLineId)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
}

/**
 * After a line is added, changed or deleted on a released order, sets the
 * order's status from its lines again (`getPurchaseOrderStatus`), as receipt
 * and invoice posting do. Only an order still in an amendable status moves,
 * and an order with no line to receive or invoice is left alone: with no
 * lines the rule would call it Completed. Returns the status written, or null.
 */
export async function restatePurchaseOrderStatus(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    userId,
    purchaseOrderId
  }: { companyId: string; userId: string; purchaseOrderId: string }
) {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom("purchaseOrder")
      .select("status")
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!order || !isPurchaseOrderAmendable(order.status)) return null;

    const lines = await trx
      .selectFrom("purchaseOrderLine")
      .select(["purchaseOrderLineType", "invoicedComplete", "receivedComplete"])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .execute();
    if (!lines.some((line) => line.purchaseOrderLineType !== "Comment")) {
      return null;
    }

    const { status } = getPurchaseOrderStatus(lines);
    if (status === order.status) return null;
    await trx
      .updateTable("purchaseOrder")
      .set({ status, updatedBy: userId, updatedAt: datetime.timestamp() })
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .where(
        "status",
        "in",
        purchaseOrderStatus.from(status, PURCHASE_ORDER_AMENDABLE_STATUSES)
      )
      .execute();
    return status;
  });
}

/**
 * After an edit of a released order: when its new total is above what was
 * approved (with no approved request, above its total before the edit) and an
 * approval rule applies to the new total, send it back to Needs Approval with a request for the new total, and
 * notify the rule's approvers. Returns whether it was sent back.
 *
 * The edit has already been written. If this fails, the order stays released
 * above its approved amount. With an approved request,
 * `getPurchaseOrderFundsRefusal` refuses to receive or invoice it until it is
 * approved again; with none, nothing holds it back.
 */
export async function settlePurchaseOrderAmendment(
  db: Kysely<KyselyDatabase>,
  system: SupabaseClient<Database>,
  {
    companyId,
    userId,
    purchaseOrderId,
    previousTotal,
    priorVersion
  }: {
    companyId: string;
    userId: string;
    purchaseOrderId: string;
    /** The total before the edit, from `getPurchaseOrderEditRefusal`. */
    previousTotal: number;
    /** The order before the edit (`getPurchaseOrderVersions`), kept on the request. */
    priorVersion?: PurchaseOrderVersion;
  }
): Promise<{ resubmitted: boolean; amount: number }> {
  const states = await getPurchaseOrderApprovalStates(system, companyId, [
    purchaseOrderId
  ]);
  if (states.error) throw states.error;
  const order = states.data.get(purchaseOrderId);
  if (!order || !isPurchaseOrderAmendable(order.status)) {
    return { resubmitted: false, amount: order?.total ?? 0 };
  }
  const amount = order.total;
  // The approved amount, or, for an order released with no request, what it
  // totalled before this edit: only an increase can need an approval.
  if (!exceedsApprovedAmount(amount, order.approvedAmount ?? previousTotal)) {
    return { resubmitted: false, amount };
  }

  // No planning bypass here: every caller is an edit by hand, and planning's
  // own writes never come through it. The bypass covers only the order as
  // planning sized it, at finalize.
  if (!(await isApprovalRequired(system, "purchaseOrder", companyId, amount))) {
    return { resubmitted: false, amount };
  }

  const orderDate = datetime
    .today(await getCompanyTimeZone(system, companyId))
    .toString();
  const resubmitted = await db.transaction().execute((tx) =>
    submitPurchaseOrderForApproval(tx, {
      id: purchaseOrderId,
      companyId,
      userId,
      amount,
      orderDate,
      fromStatuses: PURCHASE_ORDER_AMENDABLE_STATUSES,
      priorVersion
    })
  );
  if (!resubmitted) return { resubmitted: false, amount };

  const rule = await getApprovalRuleByAmount(
    system,
    "purchaseOrder",
    companyId,
    amount
  );
  const approverIds = rule.data
    ? await getApproverUserIdsForRule(system, rule.data)
    : [];
  if (approverIds.length > 0) {
    await trigger("notify", {
      event: NotificationEvent.ApprovalRequested,
      companyId,
      documentId: purchaseOrderId,
      documentType: "purchaseOrder",
      recipient: { type: "users", userIds: approverIds },
      from: userId
    }).catch((error) =>
      logger.error("Failed to trigger approval notification", {
        companyId,
        purchaseOrderId,
        error
      })
    );
  }
  return { resubmitted: true, amount };
}

/**
 * Reopens a released purchase order as its next revision — to Draft from the
 * PO page, or to Planned from planning (see `PURCHASE_ORDER_REOPEN_STATUSES`).
 *
 * Compare-and-swap: the increment and the eligibility conditions are both in
 * SQL, so concurrent requests can't share a revision number and an ineligible
 * order matches no rows. Returns rows updated — 0 means it was not eligible.
 *
 * Not published: `purchasing_reopenPurchaseOrder` with `createRevision` does it, with the permission and approval checks.
 */
export async function reopenPurchaseOrderAsRevision(
  db: Kysely<KyselyDatabase>,
  {
    id,
    companyId,
    updatedBy,
    status = "Draft"
  }: {
    id: string;
    companyId: string;
    updatedBy: string;
    status?: (typeof PURCHASE_ORDER_REOPEN_STATUSES)[number];
  }
) {
  const result = await db
    .updateTable("purchaseOrder")
    .set((eb) => ({
      status,
      assignee: null,
      revisionId: eb("revisionId", "+", 1),
      updatedBy,
      updatedAt: datetime.timestamp()
    }))
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      purchaseOrderStatus.from(status, PURCHASE_ORDER_LOCKED_STATUSES)
    )
    .where("orderDate", "is not", null)
    .executeTakeFirst();

  return Number(result.numUpdatedRows ?? 0);
}

/** A contact's person fields: left out keeps the stored value, blank or null
 *  clears it. */
type ContactPerson = {
  firstName?: string | null;
  lastName?: string | null;
  title?: string | null;
  email?: string | null;
  mobilePhone?: string | null;
  homePhone?: string | null;
  workPhone?: string | null;
  notes?: string | null;
};

/**
 * Saves a supplier contact: the person, then its link's location and custom
 * fields. Only a contact linked to a supplier of `companyId` is written; any
 * other contact id returns null and writes nothing. Refuses a contact left
 * with neither a name nor an email, or with no email while the company requires
 * one, and a location that is not the supplier's. Run it in a transaction: the
 * lock and the writes go together.
 */
export async function updateSupplierContact(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  supplierContact: {
    contactId: string;
    /** The link to write, for a contact with several. Left out, a location
     *  picks the link of its own supplier, and custom fields alone go to all. */
    supplierContactId?: string;
    contact: ContactPerson;
    supplierLocationId?: string;
    customFields?: NonNullable<Json>;
  }
) {
  const {
    contactId,
    supplierContactId,
    contact,
    supplierLocationId,
    customFields
  } = supplierContact;
  // Locked, so an update that clears another field at the same time is seen
  // by the name and email check.
  const stored = await db
    .selectFrom("contact")
    .select(["firstName", "lastName", "email"])
    .where("id", "=", contactId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  let links = await db
    .selectFrom("supplierContact")
    .select(["id", "supplierId", "supplierLocationId"])
    .where("contactId", "=", contactId)
    .where("companyId", "=", companyId)
    .execute();
  if (!stored || links.length === 0) return null;
  if (supplierContactId !== undefined) {
    links = links.filter((link) => link.id === supplierContactId);
    if (links.length === 0) {
      throw new NotFoundError({ message: "Supplier contact not found" });
    }
  }

  // Only the person's own columns. A form sends a blank field as undefined.
  const person = sanitize(
    pick(contact, [
      "firstName",
      "lastName",
      "title",
      "email",
      "mobilePhone",
      "homePhone",
      "workPhone",
      "notes"
    ])
  );
  const merged = { ...stored, ...person };
  if (!hasContactNameOrEmail(merged)) {
    throw new RuleError({ message: CONTACT_NAME_OR_EMAIL_REQUIRED });
  }
  if (
    !hasContactEmail(merged) &&
    (await isContactEmailRequired(db, companyId, "supplier"))
  ) {
    throw new RuleError({ message: SUPPLIER_CONTACT_EMAIL_REQUIRED });
  }

  // The link named can already hold another supplier's location, which the edit
  // form sends back with the rest: kept, so the edit still saves.
  const keepsLocation =
    supplierContactId !== undefined &&
    links[0]?.supplierLocationId === supplierLocationId;
  if (supplierLocationId !== undefined && !keepsLocation) {
    const location = await db
      .selectFrom("supplierLocation")
      .select("supplierId")
      .where("id", "=", supplierLocationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    // One of the supplier's own locations, as on insert.
    links = links.filter((link) => link.supplierId === location?.supplierId);
    if (links.length === 0) {
      throw new RuleError({ message: "Location not found" });
    }
  }

  if (Object.keys(person).length > 0) {
    await db
      .updateTable("contact")
      .set(person)
      .where("id", "=", contactId)
      .where("companyId", "=", companyId)
      .execute();
  }
  // Left out, the location and custom fields keep their values.
  const linkFields = {
    ...(customFields ? { customFields } : {}),
    ...(supplierLocationId !== undefined ? { supplierLocationId } : {})
  };
  if (Object.keys(linkFields).length > 0) {
    await db
      .updateTable("supplierContact")
      .set(linkFields)
      .where(
        "id",
        "in",
        links.map((link) => link.id)
      )
      .where("companyId", "=", companyId)
      .execute();
  }
  return { id: contactId };
}

/**
 * Saves a supplier location's name and custom fields, then its address. Only
 * the address of a supplier location of `companyId` is written; any other
 * address id returns null and writes nothing. Run it in a transaction: the
 * writes go together.
 */
export async function updateSupplierLocation(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  supplierLocation: {
    addressId: string;
    name: string;
    address: {
      addressLine1?: string | null;
      addressLine2?: string | null;
      city?: string | null;
      stateProvince?: string | null;
      countryCode?: string | null;
      postalCode?: string | null;
    };
    customFields?: NonNullable<Json>;
  }
) {
  const { addressId, name, address, customFields } = supplierLocation;
  const location = await db
    .updateTable("supplierLocation")
    .set({ name, ...(customFields ? { customFields } : {}) })
    .where("addressId", "=", addressId)
    .where("companyId", "=", companyId)
    .returning("id")
    .executeTakeFirst();
  if (!location) return null;

  const fields = sanitize(
    pick(address, [
      "addressLine1",
      "addressLine2",
      "city",
      "stateProvince",
      "countryCode",
      "postalCode"
    ])
  );
  if (Object.keys(fields).length > 0) {
    await db
      .updateTable("address")
      .set(fields)
      .where("id", "=", addressId)
      .where("companyId", "=", companyId)
      .execute();
  }
  return { id: addressId };
}

export async function updateSupplierPayment(
  client: SupabaseClient<Database>,
  supplierPayment: Clearable<z.infer<typeof supplierPaymentValidator>> & {
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("supplierPayment")
    .update(sanitize(supplierPayment))
    .eq("supplierId", supplierPayment.supplierId);
}

export async function updateSupplierQuoteExchangeRate(
  client: SupabaseClient<Database>,
  data: {
    id: string;
    exchangeRate: number;
  }
) {
  const update = {
    id: data.id,
    exchangeRate: data.exchangeRate,
    exchangeRateUpdatedAt: new Date().toISOString()
  };

  return requireAffected(
    client.from("supplierQuote").update(update).eq("id", update.id).select("id")
  );
}

export async function updateSupplierQuoteFavorite(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    favorite: boolean;
    userId: string;
  }
) {
  const { id, favorite, userId } = args;
  if (!favorite) {
    return client
      .from("supplierQuoteFavorite")
      .delete()
      .eq("supplierQuoteId", id)
      .eq("userId", userId);
  } else {
    return client
      .from("supplierQuoteFavorite")
      .insert({ supplierQuoteId: id, userId: userId });
  }
}

export async function updateSupplierQuoteStatus(
  client: SupabaseClient<Database>,
  update: {
    id: string;
    status: (typeof supplierQuoteStatusType)[number];
    assignee?: null;
    updatedBy: string;
  }
) {
  return requireAffected(
    client.from("supplierQuote").update(update).eq("id", update.id).select("id")
  );
}

export async function updateSupplierShipping(
  client: SupabaseClient<Database>,
  supplierShipping: Clearable<z.infer<typeof supplierShippingValidator>> & {
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("supplierShipping")
    .update(sanitize(supplierShipping))
    .eq("supplierId", supplierShipping.supplierId);
}

export async function getSupplierTax(
  client: SupabaseClient<Database>,
  supplierId: string
) {
  return client
    .from("supplierTax")
    .select("*")
    .eq("supplierId", supplierId)
    .maybeSingle();
}

export async function updateSupplierTax(
  client: SupabaseClient<Database>,
  supplierTax: Clearable<
    Omit<z.infer<typeof supplierTaxValidator>, "taxExempt">
  > & {
    taxExempt?: boolean;
    companyId: string;
    updatedBy: string;
    taxExemptionCertificatePath?: string | null;
  }
) {
  return client
    .from("supplierTax")
    .update(sanitize({ ...supplierTax, updatedAt: new Date().toISOString() }))
    .eq("supplierId", supplierTax.supplierId)
    .eq("companyId", supplierTax.companyId);
}

/**
 * Give suppliers one tax code (`supplierTax.taxCodeId`). The supplier insert
 * interceptor creates the supplierTax row, so this normally updates; it
 * upserts to cover a missing row, which needs the service role: supplierTax
 * has no INSERT policy. The caller checks every id against the company first,
 * so the conflict update only reaches that company's rows.
 */
export async function upsertSupplierTaxCodes(
  serviceRole: SupabaseClient<Database>,
  args: {
    supplierIds: string[];
    taxCodeId: string;
    companyId: string;
    userId: string;
  }
) {
  return serviceRole.from("supplierTax").upsert(
    args.supplierIds.map((supplierId) => ({
      supplierId,
      companyId: args.companyId,
      taxCodeId: args.taxCodeId,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })),
    { onConflict: "supplierId" }
  );
}

// Left out takes the supplier's default; sent as null means "leave it empty".
const isLeftOut = (value: unknown): value is undefined => value === undefined;

export async function insertPurchaseOrder(
  client: SupabaseClient<Database>,
  input: {
    supplierId: string;
    companyId: string;
    companyGroupId: string;
    createdBy: string;
    purchaseOrderId?: string;
    purchaseOrderType?: "Purchase" | "Return" | "Outside Processing";
    locationId?: string;
    status?: (typeof purchaseOrderStatusType)[number];
    currencyCode?: string;
    orderDate?: string;
    supplierContactId?: string | null;
    supplierLocationId?: string | null;
    /** Fill a contact or location left out (not sent as null) from the supplier's defaults. */
    defaultSupplierParty?: boolean;
    supplierQuoteId?: string;
    receiptRequestedDate?: string;
    supplierReference?: string;
    notes?: Json;
    externalNotes?: Json;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; purchaseOrderId: string; exchangeRate: number } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let purchaseOrderId: string;
  if (input.purchaseOrderId) {
    purchaseOrderId = input.purchaseOrderId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "purchaseOrder",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate PO sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    purchaseOrderId = seq.data;
  }

  // Resolve the rate BEFORE inserting the supplier interaction — a resolver
  // failure must not leave an orphaned interaction row behind.
  let exchangeRate = 1;
  let exchangeRateUpdatedAt = new Date().toISOString();
  if (input.currencyCode) {
    const rate = await getExchangeRate(
      client,
      input.companyId,
      input.currencyCode
    );
    if (rate.error) return { data: null, error: rate.error };
    exchangeRate = rate.data;
    exchangeRateUpdatedAt = new Date().toISOString();
  }

  const needsParty =
    input.defaultSupplierParty &&
    (isLeftOut(input.supplierContactId) || isLeftOut(input.supplierLocationId));
  const shippingRead = getSupplierShipping(client, input.supplierId);
  const [supplierPayment, supplierShipping, purchaser, parties] =
    await Promise.all([
      getSupplierPayment(client, input.supplierId),
      shippingRead,
      getEmployeeJob(client, input.createdBy, input.companyId),
      needsParty
        ? readDefaultPurchaseOrderSupplierParties(
            {
              ...supplierPartyReads(client, input.companyId, [
                input.supplierId
              ]),
              shippings: shippingRead.then(({ data, error }) => ({
                data: data ? [data] : null,
                error
              }))
            },
            { companyId: input.companyId, supplierId: input.supplierId }
          )
        : null
    ]);

  if (supplierPayment.error)
    return { data: null, error: supplierPayment.error };
  if (supplierShipping.error)
    return { data: null, error: supplierShipping.error };
  const party = parties?.get(input.supplierId);
  const orderDate =
    input.orderDate ??
    datetime
      .today(await getCompanyTimeZone(client, input.companyId))
      .toString();

  // Inserted only after every read, so a failed read leaves no orphan row.
  const supplierInteraction = await insertSupplierInteraction(
    client,
    input.companyId,
    input.supplierId
  );
  if (supplierInteraction.error)
    return { data: null, error: supplierInteraction.error };

  const {
    paymentTermId,
    invoiceSupplierId,
    invoiceSupplierContactId,
    invoiceSupplierLocationId
  } = supplierPayment.data;

  const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
    supplierShipping.data;

  const locationId = input.locationId ?? purchaser?.data?.locationId ?? null;

  const order = await client
    .from("purchaseOrder")
    .insert({
      purchaseOrderId,
      purchaseOrderType: input.purchaseOrderType,
      supplierId: input.supplierId,
      supplierContactId: isLeftOut(input.supplierContactId)
        ? (party?.supplierContactId ?? undefined)
        : input.supplierContactId,
      supplierLocationId: isLeftOut(input.supplierLocationId)
        ? (party?.supplierLocationId ?? undefined)
        : input.supplierLocationId,
      supplierInteractionId: supplierInteraction.data?.id,
      status: input.status ?? "Draft",
      orderDate,
      currencyCode: input.currencyCode,
      exchangeRate,
      exchangeRateUpdatedAt,
      supplierReference: input.supplierReference ?? null,
      internalNotes: input.notes ?? null,
      externalNotes: input.externalNotes ?? null,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, purchaseOrderId")
    .single();

  if (order.error) return { data: null, error: order.error };

  const orderId = order.data.id;

  const [delivery, payment] = await Promise.all([
    client.from("purchaseOrderDelivery").insert({
      id: orderId,
      locationId,
      receiptRequestedDate: input.receiptRequestedDate ?? null,
      shippingMethodId,
      shippingTermId,
      incoterm,
      incotermLocation,
      companyId: input.companyId
    }),
    client.from("purchaseOrderPayment").insert({
      id: orderId,
      paymentTermId,
      invoiceSupplierId: invoiceSupplierId ?? input.supplierId,
      invoiceSupplierContactId,
      invoiceSupplierLocationId,
      companyId: input.companyId
    })
  ]);

  if (delivery.error || payment.error) {
    await deletePurchaseOrder(client, orderId);
    return { data: null, error: delivery.error ?? payment.error };
  }

  return { data: { id: orderId, purchaseOrderId, exchangeRate }, error: null };
}

const PURCHASE_ORDER_HEADER_COLUMNS = [
  "currencyCode",
  "orderDate",
  "supplierId",
  "supplierContactId",
  "supplierLocationId",
  "supplierReference",
  "purchaseOrderType",
  "customFields"
] as const;

export async function updatePurchaseOrder(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    currencyCode?: string;
    orderDate?: string;
    supplierId?: string;
    supplierContactId?: string | null;
    supplierLocationId?: string | null;
    supplierReference?: string;
    purchaseOrderType?: (typeof purchaseOrderTypeType)[number];
    notes?: string | null;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const { id, updatedBy, notes } = input;
  // Only these columns, and only the ones sent: the status changes through
  // finalize, reopen and close, never through a header edit.
  const updates = Object.fromEntries(
    PURCHASE_ORDER_HEADER_COLUMNS.filter((column) => column in input).map(
      (column) => [column, input[column]]
    )
  ) as Partial<
    Pick<typeof input, (typeof PURCHASE_ORDER_HEADER_COLUMNS)[number]>
  >;

  let exchangeRate: number | undefined;
  let exchangeRateUpdatedAt: string | undefined;
  if (updates.currencyCode) {
    const existing = await client
      .from("purchaseOrder")
      .select("companyId")
      .eq("id", id)
      .single();
    if (existing.error) return { data: null, error: existing.error };

    const rate = await getExchangeRate(
      client,
      existing.data.companyId,
      updates.currencyCode
    );
    if (rate.error) return { data: null, error: rate.error };
    exchangeRate = rate.data;
    exchangeRateUpdatedAt = new Date().toISOString();
  }

  return client
    .from("purchaseOrder")
    .update({
      ...sanitize(updates),
      ...(exchangeRate !== undefined && { exchangeRate }),
      ...(exchangeRateUpdatedAt && { exchangeRateUpdatedAt }),
      ...(notes !== undefined && { internalNotes: notes }),
      updatedBy,
      updatedAt: new Date().toISOString()
    })
    .eq("id", id)
    .select("id")
    .single();
}

export async function upsertPurchaseOrderDelivery(
  client: SupabaseClient<Database>,
  purchaseOrderDelivery:
    | (Omit<z.infer<typeof purchaseOrderDeliveryValidator>, "dropShipment"> & {
        dropShipment?: boolean;
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof purchaseOrderDeliveryValidator>, "dropShipment"> & {
        dropShipment?: boolean;
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("id" in purchaseOrderDelivery) {
    return client
      .from("purchaseOrderDelivery")
      .update(sanitize(purchaseOrderDelivery))
      .eq("id", purchaseOrderDelivery.id)
      .select("id")
      .single();
  }
  return client
    .from("purchaseOrderDelivery")
    .insert([purchaseOrderDelivery])
    .select("id")
    .single();
}

const PURCHASE_ORDER_LINE_ITEM_TYPES = [
  "Part",
  "Material",
  "Tool",
  "Service",
  "Consumable",
  "Fixture"
];

/**
 * Force the mutually-exclusive reference columns (`itemId`, `accountId`,
 * `assetId`) to match the line's `purchaseOrderLineType`, nulling the ones that
 * don't apply. `purchaseOrderLineType_check` requires exactly one of these set
 * per type, but the form only submits the active tab's field and `sanitize()`
 * turns *absent* keys into nothing (not null), so switching a G/L Account or
 * Fixed Asset line to an item type would otherwise leave a stale `accountId`/
 * `assetId` on the row and violate the check (23514). Setting the inapplicable
 * ids to explicit `null` clears them on update and hardens every caller (form,
 * public API, MCP) at once.
 */
function normalizePurchaseOrderLineReferences<
  T extends {
    purchaseOrderLineType: string;
    itemId?: string | null;
    accountId?: string | null;
    assetId?: string | null;
  }
>(line: T): T {
  if (PURCHASE_ORDER_LINE_ITEM_TYPES.includes(line.purchaseOrderLineType)) {
    return { ...line, accountId: null, assetId: null };
  }
  if (line.purchaseOrderLineType === "G/L Account") {
    return { ...line, itemId: null, assetId: null };
  }
  if (line.purchaseOrderLineType === "Fixed Asset") {
    return { ...line, itemId: null, accountId: null };
  }
  // Comment (and any other non-reference type) carries no reference id.
  return { ...line, itemId: null, accountId: null, assetId: null };
}

/** The columns a quantity edit's completion flags are derived from. */
const COMPLETION_SOURCE_COLUMNS = [
  "purchaseQuantity",
  "quantityReceived",
  "quantityInvoiced",
  "receivedComplete"
] as const;

/** A quantity edit retries this many times when a receipt or invoice lands. */
const COMPLETION_CAS_ATTEMPTS = 3;

/**
 * Update an existing line, restating its completion flags when the edit
 * changes `purchaseQuantity` (`getCompletionAfterQuantityChange`). The flags
 * are derived from a read, so the UPDATE is a compare-and-swap on the columns
 * they came from: a receipt or invoice posted in between matches no row, and
 * the edit re-reads and tries again rather than overwriting what it posted.
 */
async function updatePurchaseOrderLineRestatingCompletion(
  client: SupabaseClient<Database>,
  companyId: string,
  line: { id: string; purchaseQuantity?: number }
) {
  for (let attempt = 0; attempt < COMPLETION_CAS_ATTEMPTS; attempt++) {
    const current = await client
      .from("purchaseOrderLine")
      .select(COMPLETION_SOURCE_COLUMNS.join(", "))
      .eq("id", line.id)
      .eq("companyId", companyId)
      .single<
        Pick<
          Database["public"]["Tables"]["purchaseOrderLine"]["Row"],
          (typeof COMPLETION_SOURCE_COLUMNS)[number]
        >
      >();
    if (current.error) return { data: null, error: current.error };

    const quantityChanged =
      line.purchaseQuantity !== undefined &&
      !equals(
        Number(current.data.purchaseQuantity ?? 0),
        line.purchaseQuantity
      );
    // The floor again, on this read: a receipt or invoice posted since the
    // service function checked it can have raised it past the new quantity.
    if (quantityChanged) {
      const refusal = purchaseOrderLineAmendRefusal(
        current.data,
        line.purchaseQuantity
      );
      if (refusal) {
        return {
          data: null,
          error: new ValidationError({ message: refusal })
        };
      }
    }

    let update = client
      .from("purchaseOrderLine")
      .update(
        sanitize({
          ...line,
          ...(quantityChanged
            ? getCompletionAfterQuantityChange(
                current.data,
                line.purchaseQuantity!
              )
            : {})
        })
      )
      .eq("id", line.id)
      .eq("companyId", companyId);
    if (quantityChanged) {
      for (const column of COMPLETION_SOURCE_COLUMNS) {
        const value = current.data[column];
        update =
          value === null ? update.is(column, null) : update.eq(column, value);
      }
    }

    const updated = await update.select("id").maybeSingle();
    if (updated.error) return { data: null, error: updated.error };
    if (updated.data) return { data: updated.data, error: null };
  }
  return {
    data: null,
    error: new Error(
      "The line was received or invoiced while saving. Try again."
    )
  };
}

/** A null `taxCodeId` clears the line's tax code. */
type PurchaseOrderLineWrite = Omit<
  z.infer<typeof purchaseOrderLineValidator>,
  "id" | "taxCodeId" | "taxPercent"
> & {
  taxCodeId?: string | null;
  taxPercent?: number;
};

export async function upsertPurchaseOrderLine(
  client: SupabaseClient<Database>,
  purchaseOrderLine:
    | (PurchaseOrderLineWrite & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
        /** Projects Phase 3: a line bought for a planning group (no project). */
        planningGroupId?: string;
      })
    | (PurchaseOrderLineWrite & {
        id: string;
        companyId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  const normalized = normalizePurchaseOrderLineReferences(purchaseOrderLine);

  // a manual line change forfeits the planning approval bypass
  const cleared = await clearPlanningOrigin(client, {
    purchaseOrderId: normalized.purchaseOrderId
  });
  if (cleared.error) return { data: null, error: cleared.error };

  if ("id" in normalized) {
    // An edit never makes a line legacy again: one that leaves the part
    // number choice out or empty keeps it, where `sanitize` would write null.
    const { companyId, partNumberDisplay, ...line } = normalized;
    const update = partNumberDisplay ? { ...line, partNumberDisplay } : line;
    return updatePurchaseOrderLineRestatingCompletion(
      client,
      companyId,
      update
    );
  }

  const [existing, delivery, described] = await Promise.all([
    client
      .from("purchaseOrderLine")
      .select("sortOrder")
      .eq("purchaseOrderId", normalized.purchaseOrderId),
    client
      .from("purchaseOrderDelivery")
      .select("receiptRequestedDate, receiptPromisedDate")
      .eq("id", normalized.purchaseOrderId)
      .eq("companyId", normalized.companyId)
      .maybeSingle(),
    withItemDescription(client, normalized.companyId, normalized)
  ]);
  if (delivery.error) return { data: null, error: delivery.error };
  if (described.error) return { data: null, error: described.error };

  const maxSortOrder = (existing.data ?? []).reduce(
    (max, row) => Math.max(max, row.sortOrder ?? 0),
    0
  );

  return client
    .from("purchaseOrderLine")
    .insert([
      {
        ...described.data,
        requiredDate:
          normalized.requiredDate ??
          delivery.data?.receiptRequestedDate ??
          undefined,
        promisedDate:
          normalized.promisedDate ??
          delivery.data?.receiptPromisedDate ??
          undefined,
        sortOrder: maxSortOrder + 1
      }
    ])
    .select("id")
    .single();
}

export type PurchaseLineTax = {
  taxCodeId?: string | null;
  taxPercent?: number;
  supplierTaxAmount?: number;
};

/**
 * The tax a purchase order or purchase invoice line write stores. Every PO
 * and PI line create and update goes through it; a key left out of the
 * result keeps the stored value.
 *
 * - The rate: `decideWrittenLineTax` — a non-taxable item takes none, a sent
 *   code its charged rate on the document's tax point (the order date; the
 *   invoice's issue date, else its posting date), an empty code is a cleared
 *   one, and a create that sends no code takes the supplier's. An update
 *   that leaves the code, percent and amount as stored keeps them, even
 *   when the code has no rate in force on the tax point.
 * - The amount: `decidePurchaseTaxAmount` — a Reverse Charge code (sent or
 *   stored) refuses a supplier tax amount, as posting does.
 *
 * `sent` holds the request's values: undefined is "not sent". A read failure
 * of the supplier's code keeps what was sent.
 */
export async function resolvePurchaseLineTax(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    companyGroupId: string;
    document: "purchaseOrder" | "purchaseInvoice";
    documentId: string;
    /** The line an update writes; null for a create. */
    lineId: string | null;
    sent: {
      itemId?: string | null;
      unitPrice?: number;
      quantity?: number;
      shippingCost?: number;
      taxCodeId?: string;
      taxPercent?: number;
      supplierTaxAmount?: number;
    };
  }
): Promise<
  { data: PurchaseLineTax; error: null } | { data: null; error: string }
> {
  const { companyId, sent } = args;
  const [header, stored] = await Promise.all([
    readPurchaseTaxDocument(client, companyId, args.document, args.documentId),
    args.lineId
      ? readPurchaseTaxLine(client, companyId, args.document, args.lineId)
      : null
  ]);
  if (header.error !== null) return { data: null, error: header.error };
  if (stored && stored.error !== null)
    return { data: null, error: stored.error };
  const line = stored?.data ?? null;

  const itemId = sent.itemId !== undefined ? sent.itemId : line?.itemId;
  // An update that sends a percent but no code is checked against the
  // stored code: a coded line's rate is always its code's.
  const taxCodeId =
    sent.taxCodeId ??
    (sent.taxPercent !== undefined
      ? (line?.taxCodeId ?? undefined)
      : undefined);
  const sentCodeId = taxCodeId || null;
  const storedCodeId =
    taxCodeId === undefined ? (line?.taxCodeId ?? null) : null;
  const [itemTaxable, date, codes] = await Promise.all([
    isItemTaxable(client, companyId, itemId),
    header.data.date ??
      getCompanyTimeZone(client, companyId).then((tz) =>
        datetime.today(tz).toString()
      ),
    getTaxCodeInputs(client, companyId, [sentCodeId, storedCodeId])
  ]);
  if (codes.error) return { data: null, error: codes.error };

  let partyDecision: LineTaxDecision | null = null;
  if (
    !args.lineId &&
    taxCodeId === undefined &&
    itemTaxable &&
    header.data.supplierId
  ) {
    // The item is taxable (or there is none): no second read of it.
    const resolved = await resolveLineTaxes(client, companyId, {
      source: "purchase",
      supplierId: header.data.supplierId,
      date
    });
    if (resolved.error) {
      logger.error("Failed to resolve purchase line tax", {
        companyId,
        supplierId: header.data.supplierId,
        error: resolved.error
      });
    }
    partyDecision = resolved.data;
  }

  const tax = decideWrittenLineTax({
    source: "purchase",
    itemTaxable,
    sentTaxCodeId: taxCodeId,
    sentTaxPercent: sent.taxPercent,
    sentCode: sentCodeId ? (codes.data.get(sentCodeId) ?? null) : null,
    partyDecision,
    date,
    // A changed supplier amount touches tax as much as the code does.
    stored:
      line &&
      (sent.supplierTaxAmount === undefined ||
        equals(sent.supplierTaxAmount, Number(line.supplierTaxAmount ?? 0)))
        ? line
        : null
  });
  if (tax.error !== null) return { data: null, error: tax.error };

  // The line's code after the write. A supplier's code is applied at its
  // charged rate, 0 for Reverse Charge, so restating its amount zeroes it.
  const knownCodeId = sentCodeId ?? storedCodeId;
  let code = knownCodeId ? (codes.data.get(knownCodeId) ?? null) : null;
  // A supplier's code was not among the codes read: read it, so a Reverse
  // Charge code still refuses a typed supplier tax amount.
  if (!code && tax.data.taxCodeId) {
    const partyCodes = await getTaxCodeInputs(client, companyId, [
      tax.data.taxCodeId
    ]);
    if (partyCodes.error) return { data: null, error: partyCodes.error };
    code = partyCodes.data.get(tax.data.taxCodeId) ?? null;
  }
  const base = taxableBase(
    sent.unitPrice ?? Number(line?.unitPrice ?? 0),
    sent.quantity ?? Number(line?.quantity ?? 0),
    sent.shippingCost ?? Number(line?.shippingCost ?? 0)
  );
  const restates =
    !!tax.data.taxCodeId &&
    (!sentCodeId || sent.supplierTaxAmount === undefined);
  const currencyDecimals = restates
    ? await settlementDecimals(client, {
        companyId,
        companyGroupId: args.companyGroupId,
        currencyCode: header.data.currencyCode
      })
    : null;
  const amount = decidePurchaseTaxAmount({
    itemTaxable,
    tax: tax.data,
    code,
    codeWasSent: !!sentCodeId,
    sentTaxAmount: sent.supplierTaxAmount,
    base,
    currencyDecimals
  });
  if (amount.error !== null) return { data: null, error: amount.error };
  return {
    data: {
      ...tax.data,
      ...(amount.data !== undefined ? { supplierTaxAmount: amount.data } : {})
    },
    error: null
  };
}

/**
 * The tax of purchase order lines a server path creates with no code sent
 * (a replacement order, an outside-operation order), the way a create of
 * `resolvePurchaseLineTax` decides it: the supplier's code at its rate on
 * the order date (today while the order has none), none for a non-taxable
 * item, and the supplier tax amount restated from the rate. A supplier code
 * with no rate in force on that date is refused. One entry per line.
 */
export async function newPurchaseOrderLineTaxes(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    companyGroupId: string;
    purchaseOrderId: string;
    lines: ReadonlyArray<{ itemId: string | null; base: number }>;
  }
): Promise<
  { data: PurchaseLineTax[]; error: null } | { data: null; error: string }
> {
  const { companyId } = args;
  const header = await readPurchaseTaxDocument(
    client,
    companyId,
    "purchaseOrder",
    args.purchaseOrderId
  );
  if (header.error !== null) return { data: null, error: header.error };
  const supplierId = header.data.supplierId;
  if (!supplierId) return { data: args.lines.map(() => ({})), error: null };

  const itemIds = [
    ...new Set(args.lines.map((line) => line.itemId).filter(Boolean))
  ] as string[];
  const [date, items, currencyDecimals] = await Promise.all([
    header.data.date ??
      getCompanyTimeZone(client, companyId).then((tz) =>
        datetime.today(tz).toString()
      ),
    itemIds.length > 0
      ? client
          .from("item")
          .select("id, taxable")
          .in("id", itemIds)
          .eq("companyId", companyId)
      : null,
    settlementDecimals(client, {
      companyId,
      companyGroupId: args.companyGroupId,
      currencyCode: header.data.currencyCode
    })
  ]);
  if (items?.error) return { data: null, error: items.error.message };
  const resolved = await resolveLineTaxes(client, companyId, {
    source: "purchase",
    supplierId,
    date
  });
  if (resolved.error || !resolved.data) {
    return { data: null, error: resolved.error ?? "Tax was not resolved" };
  }
  const taxable = new Map(
    (items?.data ?? []).map((item) => [item.id, item.taxable !== false])
  );

  const taxes: PurchaseLineTax[] = [];
  for (const line of args.lines) {
    const tax = newPurchaseLineTax(resolved.data, {
      itemTaxable: line.itemId ? (taxable.get(line.itemId) ?? true) : true,
      date,
      base: line.base,
      currencyDecimals
    });
    if (tax.error !== null) return tax;
    taxes.push(tax.data);
  }
  return { data: taxes, error: null };
}

/**
 * The tax of the prices a supplier submits from a quote's share page, one per
 * price. A stored price keeps its code and a new one takes the supplier's,
 * at the code's rate on `date` (`decideWrittenLineTax`); with no code the
 * rate is the one the amounts give. The supplier's amount stands, but a
 * Reverse Charge code refuses one (`decidePurchaseTaxAmount`). A
 * non-taxable item carries no tax.
 */
export async function supplierQuotePriceTaxes(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    supplierId: string | null;
    date: string;
    prices: ReadonlyArray<{
      itemId: string | null;
      /** undefined: a new price. */
      storedTaxCodeId: string | null | undefined;
      supplierTaxAmount: number;
      base: number;
    }>;
  }
): Promise<
  | {
      data: {
        taxCodeId: string | null;
        taxPercent: number;
        supplierTaxAmount: number;
      }[];
      error: null;
    }
  | { data: null; error: string }
> {
  const { companyId } = args;
  const itemIds = [
    ...new Set(args.prices.map((price) => price.itemId).filter(Boolean))
  ] as string[];
  const [items, supplier] = await Promise.all([
    itemIds.length > 0
      ? client
          .from("item")
          .select("id, taxable")
          .in("id", itemIds)
          .eq("companyId", companyId)
      : null,
    args.prices.some((price) => price.storedTaxCodeId === undefined) &&
    args.supplierId
      ? resolveLineTaxes(client, companyId, {
          source: "purchase",
          supplierId: args.supplierId,
          date: args.date
        })
      : null
  ]);
  if (items?.error) return { data: null, error: items.error.message };
  if (supplier?.error) return { data: null, error: supplier.error };
  const supplierCodeId = supplier?.data?.taxCodeId ?? null;
  const codeIdOf = (price: (typeof args.prices)[number]) =>
    price.storedTaxCodeId === undefined
      ? supplierCodeId
      : price.storedTaxCodeId;
  const codes = await getTaxCodeInputs(
    client,
    companyId,
    args.prices.map(codeIdOf)
  );
  if (codes.error) return { data: null, error: codes.error };
  const taxable = new Map(
    (items?.data ?? []).map((item) => [item.id, item.taxable !== false])
  );

  const taxes: {
    taxCodeId: string | null;
    taxPercent: number;
    supplierTaxAmount: number;
  }[] = [];
  for (const price of args.prices) {
    const itemTaxable = price.itemId
      ? (taxable.get(price.itemId) ?? true)
      : true;
    const codeId = codeIdOf(price);
    const code = codeId ? (codes.data.get(codeId) ?? null) : null;
    const tax = decideWrittenLineTax({
      source: "purchase",
      itemTaxable,
      sentTaxCodeId: codeId ?? "",
      sentTaxPercent: deriveRate(price.supplierTaxAmount, price.base),
      sentCode: code,
      partyDecision: null,
      date: args.date
    });
    if (tax.error !== null) return tax;
    const amount = decidePurchaseTaxAmount({
      itemTaxable,
      tax: tax.data,
      code,
      codeWasSent: true,
      sentTaxAmount: price.supplierTaxAmount,
      base: price.base,
      currencyDecimals: null
    });
    if (amount.error !== null) return amount;
    taxes.push({
      taxCodeId: tax.data.taxCodeId ?? null,
      taxPercent: tax.data.taxPercent ?? 0,
      supplierTaxAmount: amount.data ?? 0
    });
  }
  return { data: taxes, error: null };
}

async function readPurchaseTaxDocument(
  client: SupabaseClient<Database>,
  companyId: string,
  document: "purchaseOrder" | "purchaseInvoice",
  documentId: string
): Promise<
  | {
      data: {
        supplierId: string | null;
        date: string | null;
        currencyCode: string | null;
      };
      error: null;
    }
  | { data: null; error: string }
> {
  if (document === "purchaseOrder") {
    const order = await client
      .from("purchaseOrder")
      .select("supplierId, orderDate, currencyCode")
      .eq("id", documentId)
      .eq("companyId", companyId)
      .single();
    if (order.error) return { data: null, error: order.error.message };
    return {
      data: {
        supplierId: order.data.supplierId,
        date: order.data.orderDate,
        currencyCode: order.data.currencyCode
      },
      error: null
    };
  }
  const invoice = await client
    .from("purchaseInvoice")
    .select("supplierId, dateIssued, postingDate, currencyCode")
    .eq("id", documentId)
    .eq("companyId", companyId)
    .single();
  if (invoice.error) return { data: null, error: invoice.error.message };
  return {
    data: {
      supplierId: invoice.data.supplierId,
      // The invoice's tax point.
      date: invoice.data.dateIssued ?? invoice.data.postingDate ?? null,
      currencyCode: invoice.data.currencyCode
    },
    error: null
  };
}

async function readPurchaseTaxLine(
  client: SupabaseClient<Database>,
  companyId: string,
  document: "purchaseOrder" | "purchaseInvoice",
  lineId: string
): Promise<
  | {
      data: {
        itemId: string | null;
        taxCodeId: string | null;
        taxPercent: number | null;
        supplierTaxAmount: number | null;
        unitPrice: number | null;
        quantity: number | null;
        shippingCost: number | null;
      };
      error: null;
    }
  | { data: null; error: string }
> {
  if (document === "purchaseOrder") {
    const line = await client
      .from("purchaseOrderLine")
      .select(
        "itemId, taxCodeId, taxPercent, supplierTaxAmount, supplierUnitPrice, purchaseQuantity, supplierShippingCost"
      )
      .eq("id", lineId)
      .eq("companyId", companyId)
      .single();
    if (line.error) return { data: null, error: line.error.message };
    return {
      data: {
        itemId: line.data.itemId,
        taxCodeId: line.data.taxCodeId,
        taxPercent: line.data.taxPercent,
        supplierTaxAmount: line.data.supplierTaxAmount,
        unitPrice: line.data.supplierUnitPrice,
        quantity: line.data.purchaseQuantity,
        shippingCost: line.data.supplierShippingCost
      },
      error: null
    };
  }
  const line = await client
    .from("purchaseInvoiceLine")
    .select(
      "itemId, taxCodeId, taxPercent, supplierTaxAmount, supplierUnitPrice, quantity, supplierShippingCost"
    )
    .eq("id", lineId)
    .eq("companyId", companyId)
    .single();
  if (line.error) return { data: null, error: line.error.message };
  return {
    data: {
      itemId: line.data.itemId,
      taxCodeId: line.data.taxCodeId,
      taxPercent: line.data.taxPercent,
      supplierTaxAmount: line.data.supplierTaxAmount,
      unitPrice: line.data.supplierUnitPrice,
      quantity: line.data.quantity,
      shippingCost: line.data.supplierShippingCost
    },
    error: null
  };
}

/** The decimals a purchase tax amount settles at: the document currency's,
 *  else the company base currency's. Null when neither is set up. */
async function settlementDecimals(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    companyGroupId: string;
    currencyCode: string | null;
  }
): Promise<number | null> {
  let currencyCode = args.currencyCode;
  if (!currencyCode) {
    const company = await client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", args.companyId)
      .single();
    if (company.error) throw company.error;
    currencyCode = company.data.baseCurrencyCode;
  }
  if (!currencyCode) return null;
  const currency = await getCurrencyByCode(
    client,
    args.companyGroupId,
    currencyCode
  );
  if (currency.error) throw currency.error;
  return currency.data?.decimalPlaces ?? null;
}

export async function updatePurchaseOrderLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  purchaseOrderId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "purchaseOrderLine",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "purchaseOrderId", id: purchaseOrderId },
    updates
  });
}

/**
 * Short-close ("stop receiving") or reopen a purchase order line whose
 * remaining quantity will never arrive. Sets `receivedComplete` without
 * touching quantities or pricing, then recomputes the header status from the
 * line completeness flags. Open-PO supply queries (get_inventory_quantities,
 * openPurchaseOrderLines) exclude `receivedComplete` lines, so the undelivered
 * remainder stops counting as incoming stock.
 *
 * Closing also caps the billable quantity at what was received (the convert
 * and post-purchase-invoice functions apply the same rule), so a line whose
 * received quantity is already fully invoiced gets `invoicedComplete` too —
 * otherwise the order could never reach Completed. Reopening restores the
 * natural rule (fully invoiced = ordered quantity).
 *
 * The rule (`shortClosePurchaseOrderLineRefusal`) is checked in the same
 * transaction as the write, on the line's row and its order's status: the
 * header recompute would otherwise release an unreleased order — a Draft
 * with every line closed reads as Completed — with no approval. Every
 * caller shares it; the page has no check of its own.
 */
export async function shortClosePurchaseOrderLine(
  db: Kysely<KyselyDatabase>,
  {
    lineId,
    purchaseOrderId,
    companyId,
    userId,
    intent
  }: {
    lineId: string;
    purchaseOrderId: string;
    companyId: string;
    userId: string;
    intent: PurchaseOrderLineReceivingIntent;
  }
): Promise<
  | { found: false; refusal: null; status: null }
  | { found: true; refusal: string; status: null }
  | {
      found: true;
      refusal: null;
      status: PurchaseOrderStatus;
      /** Requisitions the close made Received. */
      requisitionsReceived: { id: string; purchaseOrderId: string }[];
    }
> {
  return db.transaction().execute(async (trx) => {
    // The order before the line, as every writer of the line's counters
    // takes them (`lockOrderLines`); the join below would lock them in
    // either order.
    await trx
      .selectFrom("purchaseOrder")
      .select("id")
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .execute();
    const line = await trx
      .selectFrom("purchaseOrderLine")
      .innerJoin("purchaseOrder", (join) =>
        join
          .onRef("purchaseOrder.id", "=", "purchaseOrderLine.purchaseOrderId")
          .onRef("purchaseOrder.companyId", "=", "purchaseOrderLine.companyId")
      )
      .select([
        "purchaseOrderLine.purchaseOrderLineType",
        "purchaseOrderLine.purchaseQuantity",
        "purchaseOrderLine.quantityReceived",
        "purchaseOrderLine.quantityInvoiced",
        "purchaseOrderLine.quantityToReceive",
        "purchaseOrderLine.receivedComplete",
        "purchaseOrder.status"
      ])
      .where("purchaseOrderLine.id", "=", lineId)
      .where("purchaseOrderLine.purchaseOrderId", "=", purchaseOrderId)
      .where("purchaseOrderLine.companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();

    // No line was found for the ID
    if (!line) return { found: false, refusal: null, status: null };

    const refusal = shortClosePurchaseOrderLineRefusal(intent, {
      status: line.status,
      purchaseOrderLineType: line.purchaseOrderLineType,
      quantityToReceive: line.quantityToReceive ?? 0,
      receivedComplete: line.receivedComplete
    });

    // The close was refused
    if (refusal) return { found: true, refusal, status: null };

    const ordered = line.purchaseQuantity ?? 0;
    const received = line.quantityReceived ?? 0;
    const invoiced = line.quantityInvoiced ?? 0;

    const invoicedComplete =
      intent === "close" ? invoiced >= received : invoiced >= ordered;

    await trx
      .updateTable("purchaseOrderLine")
      .set({
        receivedComplete: intent === "close",
        invoicedComplete,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", lineId)
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .execute();
    const requisitionsReceived = await syncReceivedPurchaseRequisitions(trx, {
      companyId,
      userId,
      at: datetime.timestamp(),
      purchaseOrderLineIds: [lineId]
    });

    const lines = await trx
      .selectFrom("purchaseOrderLine")
      .select(["purchaseOrderLineType", "invoicedComplete", "receivedComplete"])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .execute();

    const { status } = getPurchaseOrderStatus(lines);

    await trx
      .updateTable("purchaseOrder")
      .set({
        status,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .where("status", "in", purchaseOrderStatus.from(status))
      .execute();

    return { found: true, refusal: null, status, requisitionsReceived };
  });
}

// ── Planning actions: Apply, set-based ──────────────────────────────────────

export type PurchasingPlanningApplyAction = {
  planningActionId: string;
  type: "Expedite" | "Defer" | "Increase" | "Decrease" | "Cancel";
  lineId: string;
  purchaseOrderId: string;
  /** Expedite / Defer: the new required date */
  suggestedDate: string | null;
  /** Increase / Decrease: the new quantity, in INVENTORY units */
  suggestedQuantity: number | null;
};

export type PurchasingPlanningApplyResult = {
  /** changed and marked Actioned */
  applied: string[];
  /** marked Actioned by another apply since the page loaded; nothing changed */
  alreadyApplied: string[];
  /** the write was refused (PO sent or in approval, line received or invoiced
   *  since it was read): the action stays Open for review on the PO */
  refused: { id: string; purchaseOrderId: string }[];
  /** could not be computed (a currency with no precision): the action stays Open */
  failed: { id: string; message: string }[];
};

/**
 * Apply a batch of planning actions to their purchase order lines in ONE
 * transaction, set-based: every date change is one statement, every quantity
 * change one, every cancel one, and the claim one — about five round trips
 * for any batch size. It used to be one claim and one to three round trips
 * per action, in sequence, which made a large batch run into the request's
 * time limit with the rest of it still unapplied.
 *
 * Order inside the transaction:
 *   1. claim: every Open action flips to Actioned; one that does not flip was
 *      applied by someone else since the page loaded, and its line is left
 *      alone — a stale page never overwrites a later manual edit.
 *   2. write: each claimed action's change, with the same guards as the
 *      single-line writers (a Draft / Planned PO; nothing received or invoiced
 *      on a line to cancel). A refused write un-claims its action.
 *   3. un-claim: back to Open — or deleted when an MRP run has meanwhile written
 *      a fresh Open row for the same need (the natural-key index), as
 *      `releasePlanningActionClaim` does.
 * A failure anywhere rolls the whole batch back: nothing is half-applied.
 *
 * A quantity change restates the line's tax pair (`taxPairForQuantity`): the
 * extended price is generated from the quantity, the tax amount is stored.
 * `suggestedQuantity` is in INVENTORY units; the line stores PURCHASE units,
 * converted by the line's own `conversionFactor` and rounded up to a whole
 * purchase unit, as the drawer shows it. It is what the line should still
 * BRING — MRP reads a line's `quantityToReceive` — so what was already
 * received is added back: a PO reopened from planning after a partial receipt
 * would otherwise lose it (an Increase to 16 on a line with 5 received left
 * only 11 to come).
 */
export async function applyPurchasingPlanningActions(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    userId: string;
    actions: PurchasingPlanningApplyAction[];
  }
): Promise<PurchasingPlanningApplyResult> {
  const { companyId, companyGroupId, userId, actions } = args;
  const result: PurchasingPlanningApplyResult = {
    applied: [],
    alreadyApplied: [],
    refused: [],
    failed: []
  };
  if (actions.length === 0) return result;

  const now = datetime.timestamp();
  const editableStatuses = [...PLANNING_EDITABLE_PURCHASE_ORDER_STATUSES];

  await db.transaction().execute(async (trx) => {
    // 1. claim
    const claimed = await claimPlanningActions(trx, {
      ids: actions.map((a) => a.planningActionId),
      companyId,
      userId,
      now
    });
    // The quantity and date come from the claim, not from the page's read
    // (see claimPlanningActions); the page's values are only the fallback.
    const held = actions.flatMap((a) => {
      const claim = claimed.get(a.planningActionId);
      if (!claim) return [];
      return [
        {
          ...a,
          suggestedDate: claim.suggestedDate ?? a.suggestedDate,
          suggestedQuantity: claim.suggestedQuantity ?? a.suggestedQuantity
        }
      ];
    });
    for (const action of actions) {
      if (!claimed.has(action.planningActionId)) {
        result.alreadyApplied.push(action.planningActionId);
      }
    }

    const editablePurchaseOrders = trx
      .selectFrom("purchaseOrder")
      .select("id")
      .where("companyId", "=", companyId)
      .where("status", "in", editableStatuses);

    const changedLines = new Set<string>();

    // 2a. dates
    const dates = held.filter(
      (a) => (a.type === "Expedite" || a.type === "Defer") && a.suggestedDate
    );
    if (dates.length > 0) {
      const rows = await sql<{ id: string }>`
        UPDATE "purchaseOrderLine" AS l
        SET "requiredDate" = v."requiredDate"::date,
            "updatedBy" = ${userId},
            "updatedAt" = ${now}
        FROM (VALUES ${sql.join(
          dates.map((a) => sql`(${a.lineId}, ${a.suggestedDate})`)
        )}) AS v("id", "requiredDate")
        WHERE l."id" = v."id"
          AND l."companyId" = ${companyId}
          AND l."purchaseOrderId" IN (${editablePurchaseOrders})
        RETURNING l."id"
      `.execute(trx);
      for (const row of rows.rows) changedLines.add(row.id);
    }

    // 2b. quantities — the tax pair is computed here, in TypeScript, from one
    //     read of the lines' pricing and one of their currencies
    const quantities = held.filter(
      (a) =>
        (a.type === "Increase" || a.type === "Decrease") &&
        a.suggestedQuantity !== null
    );
    if (quantities.length > 0) {
      const lineIds = [...new Set(quantities.map((a) => a.lineId))];
      const lines = await trx
        .selectFrom("purchaseOrderLine as pol")
        .innerJoin("purchaseOrder as po", "po.id", "pol.purchaseOrderId")
        .innerJoin("company as c", "c.id", "po.companyId")
        .select([
          "pol.id",
          "pol.supplierUnitPrice",
          "pol.supplierShippingCost",
          "pol.purchaseQuantity",
          "pol.quantityReceived",
          "pol.quantityInvoiced",
          "pol.receivedComplete",
          "pol.taxPercent",
          "pol.supplierTaxAmount",
          "pol.conversionFactor",
          "po.currencyCode",
          "c.baseCurrencyCode"
        ])
        .where("pol.id", "in", lineIds)
        .where("pol.companyId", "=", companyId)
        // the completion flags below are derived from these rows
        .forUpdate("pol")
        .execute();
      const lineById = new Map(lines.map((line) => [line.id, line]));
      const codes = [
        ...new Set(
          lines.flatMap((l) => {
            const code = planningLineCurrencyCode(l);
            return code ? [code] : [];
          })
        )
      ];
      const currencies =
        codes.length > 0
          ? await trx
              .selectFrom("currencies")
              .select(["code", "decimalPlaces"])
              .where("companyGroupId", "=", companyGroupId)
              .where("code", "in", codes)
              .execute()
          : [];
      const decimalsByCode = new Map(
        currencies.flatMap((c) =>
          c.code && c.decimalPlaces != null ? [[c.code, c.decimalPlaces]] : []
        )
      );

      const values: {
        lineId: string;
        quantity: number;
        percent: number;
        amount: number;
        receivedComplete: boolean;
        invoicedComplete: boolean;
      }[] = [];
      const unheld: string[] = [];
      for (const action of quantities) {
        const change = planningQuantityChange(
          lineById.get(action.lineId),
          decimalsByCode,
          Number(action.suggestedQuantity)
        );
        if (!change.ok) {
          result.failed.push({
            id: action.planningActionId,
            message: change.message
          });
          unheld.push(action.planningActionId);
          continue;
        }
        const { ok: _, ...value } = change;
        values.push({ lineId: action.lineId, ...value });
      }
      // a failed computation never holds its claim
      for (const id of unheld) claimed.delete(id);

      if (values.length > 0) {
        const rows = await sql<{ id: string }>`
          UPDATE "purchaseOrderLine" AS l
          SET "purchaseQuantity" = v."purchaseQuantity"::numeric,
              "taxPercent" = v."taxPercent"::numeric,
              "supplierTaxAmount" = v."supplierTaxAmount"::numeric,
              "receivedComplete" = v."receivedComplete"::boolean,
              "invoicedComplete" = v."invoicedComplete"::boolean,
              "updatedBy" = ${userId},
              "updatedAt" = ${now}
          FROM (VALUES ${sql.join(
            values.map(
              (v) =>
                sql`(${v.lineId}, ${v.quantity}, ${v.percent}, ${v.amount}, ${v.receivedComplete}, ${v.invoicedComplete})`
            )
          )}) AS v("id", "purchaseQuantity", "taxPercent", "supplierTaxAmount", "receivedComplete", "invoicedComplete")
          WHERE l."id" = v."id"
            AND l."companyId" = ${companyId}
            AND l."purchaseOrderId" IN (${editablePurchaseOrders})
          RETURNING l."id"
        `.execute(trx);
        for (const row of rows.rows) changedLines.add(row.id);
      }
    }

    // 2c. cancels — a Draft / Planned PO and nothing received or invoiced on
    //     the line, in the one DELETE, so a finalize or a receipt that lands
    //     after the caller read the PO cannot slip in between. Not
    //     shortClosePurchaseOrderLine: that recomputes the header status from
    //     the lines and turned an unsent one-line Draft into "Completed". The
    //     delete cascades to the action rows themselves, so these need no
    //     claim to keep and nothing to un-claim.
    const cancels = held.filter((a) => a.type === "Cancel");
    if (cancels.length > 0) {
      // Locked, then reopened and deleted by id: a requisition is reopened
      // only for a line that is really deleted.
      const deletable = await trx
        .selectFrom("purchaseOrderLine")
        .select("id")
        .where(
          "id",
          "in",
          cancels.map((a) => a.lineId)
        )
        .where("companyId", "=", companyId)
        .where((eb) =>
          eb.and([
            eb(eb.fn.coalesce("quantityReceived", eb.val(0)), "=", 0),
            eb(eb.fn.coalesce("quantityInvoiced", eb.val(0)), "=", 0)
          ])
        )
        .where("purchaseOrderId", "in", editablePurchaseOrders)
        // A draft invoice line holds an ON DELETE RESTRICT reference: deleting
        // under it threw and rolled the whole batch back. Left alone, the
        // action goes to review like any other refused Cancel.
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom("purchaseInvoiceLine")
                .select("purchaseInvoiceLine.id")
                .whereRef(
                  "purchaseInvoiceLine.purchaseOrderLineId",
                  "=",
                  "purchaseOrderLine.id"
                )
            )
          )
        )
        .orderBy("id")
        .forUpdate()
        .execute();
      const deletedIds = deletable.map((row) => row.id);
      if (deletedIds.length > 0) {
        await releasePurchaseRequisitions(trx, {
          companyId,
          userId,
          at: datetime.timestamp(),
          purchaseOrderLineIds: deletedIds
        });
        await trx
          .deleteFrom("purchaseOrderLine")
          .where("id", "in", deletedIds)
          .where("companyId", "=", companyId)
          .execute();
      }
      for (const id of deletedIds) changedLines.add(id);
    }

    // 3. settle: applied, or refused and un-claimed
    const refusedIds: string[] = [];
    for (const action of held) {
      if (result.failed.some((f) => f.id === action.planningActionId)) continue;
      if (changedLines.has(action.lineId)) {
        result.applied.push(action.planningActionId);
      } else {
        refusedIds.push(action.planningActionId);
        result.refused.push({
          id: action.planningActionId,
          purchaseOrderId: action.purchaseOrderId
        });
      }
    }
    await releasePlanningActionClaims(trx, {
      ids: [...refusedIds, ...result.failed.map((f) => f.id)],
      companyId,
      userId,
      now
    });
  });

  return result;
}

export async function upsertPurchaseOrderPayment(
  client: SupabaseClient<Database>,
  purchaseOrderPayment:
    | (z.infer<typeof purchaseOrderPaymentValidator> & {
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (z.infer<typeof purchaseOrderPaymentValidator> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("id" in purchaseOrderPayment) {
    return client
      .from("purchaseOrderPayment")
      .update(sanitize(purchaseOrderPayment))
      .eq("id", purchaseOrderPayment.id)
      .select("id")
      .single();
  }
  return client
    .from("purchaseOrderPayment")
    .insert([purchaseOrderPayment])
    .select("id")
    .single();
}

/** A null `partNumberDisplay` falls back to the company default. */
type SupplierWrite = Omit<
  z.infer<typeof supplierValidator>,
  "id" | "partNumberDisplay"
> & {
  partNumberDisplay?:
    | z.infer<typeof supplierValidator>["partNumberDisplay"]
    | null;
};

export async function upsertSupplier(
  client: SupabaseClient<Database>,
  supplier:
    | (SupplierWrite & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Clearable<SupplierWrite, "readableId"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in supplier) {
    return client
      .from("supplier")
      .insert([supplier])
      .select("id, name, website, supplierStatus, readableId")
      .single();
  }
  return client
    .from("supplier")
    .update({
      ...sanitize(supplier),
      updatedAt: datetime.timestamp()
    })
    .eq("id", supplier.id)
    .select("id")
    .single();
}

export async function upsertSupplierProcess(
  client: SupabaseClient<Database>,
  supplierProcess:
    | (Omit<z.infer<typeof supplierProcessValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof supplierProcessValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in supplierProcess) {
    return client
      .from("supplierProcess")
      .insert([supplierProcess])
      .select("id")
      .single();
  }
  return client
    .from("supplierProcess")
    .update(sanitize(supplierProcess))
    .eq("id", supplierProcess.id)
    .select("id")
    .single();
}

export async function insertSupplierQuote(
  client: SupabaseClient<Database>,
  input: {
    supplierId: string;
    companyId: string;
    companyGroupId: string;
    createdBy: string;
    supplierQuoteId?: string;
    locationId?: string;
    status?: (typeof supplierQuoteStatusType)[number];
    currencyCode?: string;
    expirationDate?: string;
    supplierContactId?: string;
    supplierLocationId?: string;
    notes?: string;
    customFields?: NonNullable<Json>;
    quotedDate?: string;
    supplierReference?: string;
    supplierQuoteType?: (typeof purchaseOrderTypeType)[number];
  }
): Promise<{
  data: { id: string; supplierQuoteId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let supplierQuoteId: string;
  if (input.supplierQuoteId) {
    supplierQuoteId = input.supplierQuoteId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "supplierQuote",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate supplier quote sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    supplierQuoteId = seq.data;
  }

  let exchangeRate = 1;
  let exchangeRateUpdatedAt = new Date().toISOString();
  if (input.currencyCode) {
    const rate = await getExchangeRate(
      client,
      input.companyId,
      input.currencyCode
    );
    if (rate.error) return { data: null, error: rate.error };
    exchangeRate = rate.data;
    exchangeRateUpdatedAt = new Date().toISOString();
  }

  const supplierInteraction = await insertSupplierInteraction(
    client,
    input.companyId,
    input.supplierId
  );

  if (supplierInteraction.error)
    return { data: null, error: supplierInteraction.error };

  const quote = await client
    .from("supplierQuote")
    .insert({
      supplierQuoteId,
      supplierId: input.supplierId,
      supplierContactId: input.supplierContactId,
      supplierLocationId: input.supplierLocationId,
      supplierInteractionId: supplierInteraction.data?.id,
      status: input.status ?? "Draft",
      expirationDate: input.expirationDate,
      currencyCode: input.currencyCode,
      exchangeRate,
      exchangeRateUpdatedAt,
      internalNotes: input.notes,
      customFields: input.customFields,
      quotedDate: input.quotedDate ?? new Date().toISOString(),
      supplierReference: input.supplierReference ?? null,
      supplierQuoteType: input.supplierQuoteType ?? "Purchase",
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, supplierQuoteId, externalLinkId")
    .single();

  if (quote.error) return { data: null, error: quote.error };

  const createdQuoteId = quote.data.id;

  if (!quote.data.externalLinkId) {
    const externalLink = await upsertExternalLink(client, {
      documentType: "SupplierQuote",
      documentId: createdQuoteId,
      supplierId: input.supplierId,
      expiresAt: input.expirationDate,
      companyId: input.companyId
    });

    if (externalLink.data) {
      await client
        .from("supplierQuote")
        .update({ externalLinkId: externalLink.data.id })
        .eq("id", createdQuoteId);
    }
  }

  return { data: { id: createdQuoteId, supplierQuoteId }, error: null };
}

export async function updateSupplierQuote(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    status?: (typeof supplierQuoteStatusType)[number];
    currencyCode?: string;
    expirationDate?: string | null;
    supplierContactId?: string | null;
    supplierLocationId?: string | null;
    notes?: string | null;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const { id, updatedBy, notes, ...updates } = input;

  let exchangeRate: number | undefined;
  let exchangeRateUpdatedAt: string | undefined;

  const existing = await client
    .from("supplierQuote")
    .select("currencyCode, companyId")
    .eq("id", id)
    .single();

  if (existing.error) return { data: null, error: existing.error };

  if (
    updates.currencyCode &&
    existing.data.currencyCode !== updates.currencyCode
  ) {
    const rate = await getExchangeRate(
      client,
      existing.data.companyId,
      updates.currencyCode
    );
    if (rate.error) return { data: null, error: rate.error };
    exchangeRate = rate.data;
    exchangeRateUpdatedAt = new Date().toISOString();
  }

  return client
    .from("supplierQuote")
    .update({
      ...sanitize(updates),
      ...(exchangeRate !== undefined && { exchangeRate }),
      ...(exchangeRateUpdatedAt && { exchangeRateUpdatedAt }),
      ...(notes !== undefined && { internalNotes: notes }),
      updatedBy,
      updatedAt: new Date().toISOString()
    })
    .eq("id", id)
    .select("id")
    .single();
}

export function updateSupplierQuoteLine(
  client: SupabaseClient<Database>,
  supplierQuoteLine: Omit<z.infer<typeof supplierQuoteLineValidator>, "id"> & {
    id: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("supplierQuoteLine")
    .update(sanitize(supplierQuoteLine))
    .eq("id", supplierQuoteLine.id)
    .select("id")
    .single();
}

export async function insertSupplierQuoteLine(
  client: SupabaseClient<Database>,
  supplierQuoteLine: Omit<z.infer<typeof supplierQuoteLineValidator>, "id"> & {
    companyId: string;
    createdBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const [existing, described] = await Promise.all([
    client
      .from("supplierQuoteLine")
      .select("sortOrder")
      .eq("supplierQuoteId", supplierQuoteLine.supplierQuoteId),
    withItemDescription(client, supplierQuoteLine.companyId, supplierQuoteLine)
  ]);
  if (described.error) return { data: null, error: described.error };

  const maxSortOrder = (existing.data ?? []).reduce(
    (max, row) => Math.max(max, row.sortOrder ?? 0),
    0
  );

  return client
    .from("supplierQuoteLine")
    .insert([
      {
        ...described.data,
        description: described.data.description ?? "",
        sortOrder: maxSortOrder + 1
      }
    ])
    .select("id")
    .single();
}

export async function updateSupplierQuoteLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  supplierQuoteId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "supplierQuoteLine",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "supplierQuoteId", id: supplierQuoteId },
    updates
  });
}

export async function upsertSupplierType(
  client: SupabaseClient<Database>,
  supplierType:
    | (Omit<z.infer<typeof supplierTypeValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof supplierTypeValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in supplierType) {
    return client
      .from("supplierType")
      .insert([supplierType])
      .select("id")
      .single();
  } else {
    return requireAffected(
      client
        .from("supplierType")
        .update(sanitize(supplierType))
        .eq("id", supplierType.id)
        .select("id")
    );
  }
}

// ============================================================
// PURCHASING RFQ FUNCTIONS
// ============================================================

export async function deletePurchasingRFQ(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
) {
  return requireAffected(
    client.from("purchasingRfq").delete().eq("id", purchasingRfqId).select("id")
  );
}

export async function deletePurchasingRFQLine(
  client: SupabaseClient<Database>,
  purchasingRfqLineId: string
) {
  return requireAffected(
    client
      .from("purchasingRfqLine")
      .delete()
      .eq("id", purchasingRfqLineId)
      .select("id")
  );
}

export async function getPurchasingRFQ(
  client: SupabaseClient<Database>,
  id: string
) {
  return client.from("purchasingRfqs").select("*").eq("id", id).single();
}

export const PURCHASING_RFQS_PAGING: Paging = {
  defaultSorts: [{ column: "rfqId", ascending: false }]
};

export async function getPurchasingRFQs(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
  }
) {
  let query = client
    .from("purchasingRfqs")
    .select(withSearchLines("*", args), { count: listCount(args) })
    .eq("companyId", companyId);

  // Every word must occur in the RFQ or one of its lines. `searchPurchasingRfqs`
  // returns the view's rows, so the filters below apply as they are.
  const terms = searchTerms(args.search);
  if (terms.length > 0) {
    query = client
      .rpc(
        "searchPurchasingRfqs",
        { company_id: companyId, terms },
        { count: listCount(args), get: true }
      )
      .select(withSearchLines("*", args)) as unknown as typeof query;
  }

  query = setGenericQueryFilters(query, args, PURCHASING_RFQS_PAGING);
  return query;
}

export async function getPurchasingRFQLine(
  client: SupabaseClient<Database>,
  lineId: string
) {
  return client
    .from("purchasingRfqLines")
    .select("*")
    .eq("id", lineId)
    .single();
}

export async function getPurchasingRFQLines(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
) {
  return client
    .from("purchasingRfqLines")
    .select("*")
    .eq("purchasingRfqId", purchasingRfqId)
    .order("order", { ascending: true });
}

type PurchasingRfqSupplierWithSupplier =
  Database["public"]["Tables"]["purchasingRfqSupplier"]["Row"] & {
    supplier: { id: string; name: string };
  };

type LinkedSupplierQuote = {
  supplierQuoteId: string;
  supplierQuote:
    | (Database["public"]["Tables"]["supplierQuote"]["Row"] & {
        supplier: Database["public"]["Tables"]["supplier"]["Row"] | null;
      })
    | null;
};

export async function getPurchasingRFQSuppliers(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
): Promise<PostgrestResponse<PurchasingRfqSupplierWithSupplier>> {
  // TypeScript's limit; the cliff shifts as unrelated modules join the
  // program. ts-ignore, not ts-expect-error, since the error comes and goes.
  return client
    .from("purchasingRfqSupplier")
    .select("*, supplier(id, name)")
    .eq("purchasingRfqId", purchasingRfqId);
}

/** Not published: `purchasing_createPurchasingRfq` creates an RFQ with its suppliers. */
export async function insertPurchasingRFQ(
  client: SupabaseClient<Database>,
  input: {
    companyId: string;
    createdBy: string;
    rfqId?: string;
    rfqDate?: string;
    expirationDate?: string;
    locationId?: string;
    employeeId?: string;
    status?: (typeof purchasingRfqStatusType)[number];
    notes?: string;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; rfqId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let rfqId: string;
  if (input.rfqId) {
    rfqId = input.rfqId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "purchasingRfq",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate purchasingRfq sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    rfqId = seq.data;
  }

  const rfq = await client
    .from("purchasingRfq")
    .insert({
      rfqId,
      rfqDate:
        input.rfqDate ??
        datetime
          .today(await getCompanyTimeZone(client, input.companyId))
          .toString(),
      expirationDate: input.expirationDate,
      locationId: input.locationId,
      employeeId: input.employeeId,
      status: input.status ?? "Draft",
      notes: input.notes,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, rfqId")
    .single();

  if (rfq.error) return { data: null, error: rfq.error };

  return { data: { id: rfq.data.id, rfqId: rfq.data.rfqId }, error: null };
}

export async function updatePurchasingRFQ(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    rfqDate?: string;
    expirationDate?: string | null;
    locationId?: string;
    employeeId?: string | null;
    status?: (typeof purchasingRfqStatusType)[number];
    notes?: string | null;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const { id, updatedBy, ...updates } = input;

  return client
    .from("purchasingRfq")
    .update({
      ...sanitize(updates),
      updatedBy,
      updatedAt: new Date().toISOString()
    })
    .eq("id", id)
    .select("id")
    .single();
}

/**
 * @deprecated Use insertPurchasingRFQ for new RFQs, updatePurchasingRFQ for existing RFQs
 */
export async function upsertPurchasingRFQ(
  client: SupabaseClient<Database>,
  purchasingRfq: {
    id?: string;
    rfqId: string;
    rfqDate: string;
    expirationDate?: string;
    locationId?: string;
    employeeId?: string;
    status?: (typeof purchasingRfqStatusType)[number];
    companyId: string;
    createdBy?: string;
    updatedBy?: string;
    customFields?: NonNullable<Json>;
  }
) {
  if (purchasingRfq.id) {
    return client
      .from("purchasingRfq")
      .update(sanitize(purchasingRfq))
      .eq("id", purchasingRfq.id)
      .select("id")
      .single();
  }
  return client
    .from("purchasingRfq")
    .insert([purchasingRfq])
    .select("id")
    .single();
}

type PurchasingRfqLineWrite = {
  purchasingRfqId: string;
  itemId: string;
  description?: string;
  quantity: number[];
  purchaseUnitOfMeasureCode: string;
  inventoryUnitOfMeasureCode: string;
  conversionFactor?: number;
  order: number;
  companyId: string;
  customFields?: NonNullable<Json>;
};

export function updatePurchasingRFQLine(
  client: SupabaseClient<Database>,
  purchasingRfqLine: PurchasingRfqLineWrite & { id: string; updatedBy: string }
) {
  return client
    .from("purchasingRfqLine")
    .update(sanitize(purchasingRfqLine))
    .eq("id", purchasingRfqLine.id)
    .select("id")
    .single();
}

export async function insertPurchasingRFQLine(
  client: SupabaseClient<Database>,
  purchasingRfqLine: PurchasingRfqLineWrite & { createdBy: string }
) {
  const described = await withItemDescription(
    client,
    purchasingRfqLine.companyId,
    purchasingRfqLine
  );
  if (described.error) return { data: null, error: described.error };
  return client
    .from("purchasingRfqLine")
    .insert([described.data])
    .select("id")
    .single();
}

export async function updatePurchasingRFQLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  purchasingRfqId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "purchasingRfqLine",
    column: "order",
    companyId,
    userId,
    parent: { column: "purchasingRfqId", id: purchasingRfqId },
    updates
  });
}

export async function upsertPurchasingRFQSuppliers(
  client: SupabaseClient<Database>,
  purchasingRfqId: string,
  supplierIds: string[],
  companyId: string,
  createdBy: string
) {
  // Delete existing suppliers for this RFQ
  await client
    .from("purchasingRfqSupplier")
    .delete()
    .eq("purchasingRfqId", purchasingRfqId);

  // Insert new suppliers
  if (supplierIds.length === 0) {
    return { data: [], error: null };
  }

  const suppliersToInsert = supplierIds.map((supplierId) => ({
    purchasingRfqId,
    supplierId,
    companyId,
    createdBy
  }));

  return client
    .from("purchasingRfqSupplier")
    .insert(suppliersToInsert)
    .select("id");
}

/**
 * Why the company's promised date rule refuses this order, or null when the
 * rule is off or the order passes.
 */
export async function requiredPromisedDateRefusal(
  ctx: ServiceContext,
  purchaseOrderId: string,
  action: "finalize" | "approve" = "finalize"
): Promise<string | null> {
  const companyId = ctx.company.id;
  const settings = await getCompanySettings(ctx.asSystem.supabase, companyId);
  // Fails closed, as the planning approval bypass does: an unread setting may be on.
  if (settings.error) {
    logger.error("Failed to read the promised date rule", {
      companyId,
      purchaseOrderId,
      error: settings.error
    });
    return "The promised date rule could not be checked. Try again.";
  }
  if (!settings.data?.requirePromisedDateToFinalizePurchaseOrder) return null;

  const [lines, delivery] = await Promise.all([
    ctx.asSystem.pg
      .selectFrom("purchaseOrderLine")
      .leftJoin("item", "item.id", "purchaseOrderLine.itemId")
      .select([
        "purchaseOrderLine.purchaseOrderLineType",
        "purchaseOrderLine.promisedDate",
        "purchaseOrderLine.description",
        "item.readableIdWithRevision as itemReadableId"
      ])
      .where("purchaseOrderLine.companyId", "=", companyId)
      .where("purchaseOrderLine.purchaseOrderId", "=", purchaseOrderId)
      // The order the lines show in (`getPurchaseOrderLines`).
      .orderBy("purchaseOrderLine.sortOrder")
      .orderBy("purchaseOrderLine.createdAt")
      .execute(),
    ctx.asSystem.pg
      .selectFrom("purchaseOrderDelivery")
      .select("receiptPromisedDate")
      .where("companyId", "=", companyId)
      .where("id", "=", purchaseOrderId)
      .executeTakeFirst()
  ]);
  return missingPromisedDateRefusal(
    linesMissingPromisedDate(lines, delivery?.receiptPromisedDate),
    action
  );
}

/**
 * Creates Draft RFQs for `groups`, each with its suppliers and lines. A line's
 * quantity comes in the inventory unit and goes out in the purchase unit: a
 * single supplier's supplier part sets that unit, else the item's own unit. A
 * service is always EA, 1:1. This runs without RLS, and the RFQ's item and
 * location foreign keys do not include the company, so it checks them here.
 */
export async function insertRequestQuoteRfqs(
  db: Kysely<KyselyDatabase>,
  input: {
    companyId: string;
    userId: string;
    rfqDate: string;
    locationId?: string;
    groups: { supplierIds: string[]; lines: RequestQuoteLine[] }[];
  }
) {
  const { companyId, userId, rfqDate, locationId, groups } = input;
  return withTransaction(db, async (trx) => {
    const itemIds = [
      ...new Set(groups.flatMap((g) => g.lines.map((l) => l.itemId)))
    ];
    const supplierIds = [...new Set(groups.flatMap((g) => g.supplierIds))];

    const items = await trx
      .selectFrom("item")
      .select(["id", "name", "type", "unitOfMeasureCode"])
      .where("companyId", "=", companyId)
      .where("id", "in", itemIds)
      .execute();
    const suppliers = await trx
      .selectFrom("supplier")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "in", supplierIds)
      .execute();
    const location = locationId
      ? await trx
          .selectFrom("location")
          .select("id")
          .where("companyId", "=", companyId)
          .where("id", "=", locationId)
          .executeTakeFirst()
      : null;
    if (
      items.length !== itemIds.length ||
      suppliers.length !== supplierIds.length ||
      (locationId && !location)
    ) {
      throw new ValidationError({
        message: "Item, supplier or location not found"
      });
    }

    const supplierParts = await trx
      .selectFrom("supplierPart")
      .select([
        "itemId",
        "supplierId",
        "supplierUnitOfMeasureCode",
        "conversionFactor"
      ])
      .where("companyId", "=", companyId)
      .where("itemId", "in", itemIds)
      .where("supplierId", "in", supplierIds)
      .execute();

    const itemById = new Map(items.map((item) => [item.id, item]));
    const partByItemAndSupplier = new Map(
      supplierParts.map((part) => [`${part.itemId}|${part.supplierId}`, part])
    );

    const rfqIds = await getNextSequences(
      trx,
      "purchasingRfq",
      companyId,
      groups.length
    );
    const created = await trx
      .insertInto("purchasingRfq")
      .values(
        rfqIds.map((rfqId) => ({
          rfqId,
          rfqDate,
          locationId,
          employeeId: userId,
          status: "Draft" as const,
          companyId,
          createdBy: userId,
          updatedBy: userId
        }))
      )
      .returning(["id", "rfqId"])
      .execute();
    const idByRfqId = new Map(created.map((rfq) => [rfq.rfqId, rfq.id]));
    const rfqOf = groups.map((_, index) => {
      const id = idByRfqId.get(rfqIds[index]!);
      if (!id) throw new Error("RFQ not created");
      return id;
    });

    await trx
      .insertInto("purchasingRfqSupplier")
      .values(
        groups.flatMap((group, index) =>
          group.supplierIds.map((supplierId) => ({
            purchasingRfqId: rfqOf[index]!,
            supplierId,
            companyId,
            createdBy: userId
          }))
        )
      )
      .execute();

    await trx
      .insertInto("purchasingRfqLine")
      .values(
        groups.flatMap((group, groupIndex) =>
          group.lines.map((line, index) => {
            const item = itemById.get(line.itemId);
            const isService = item?.type === "Service";
            const inventoryUnit = isService
              ? EACH_UNIT_OF_MEASURE_CODE
              : (item?.unitOfMeasureCode ?? EACH_UNIT_OF_MEASURE_CODE);
            const part =
              !isService && group.supplierIds.length === 1
                ? partByItemAndSupplier.get(
                    `${line.itemId}|${group.supplierIds[0]}`
                  )
                : undefined;
            const factor = Number(part?.conversionFactor) || 1;
            return {
              purchasingRfqId: rfqOf[groupIndex]!,
              itemId: line.itemId,
              description: item?.name,
              quantity: [toPurchaseQuantity(line.quantity, factor)],
              purchaseUnitOfMeasureCode:
                part?.supplierUnitOfMeasureCode ?? inventoryUnit,
              inventoryUnitOfMeasureCode: inventoryUnit,
              conversionFactor: factor,
              order: index + 1,
              companyId,
              createdBy: userId,
              updatedBy: userId
            };
          })
        )
      )
      .execute();

    return rfqOf.map((id, index) => ({ id, rfqId: rfqIds[index]! }));
  });
}

export async function updatePurchasingRFQStatus(
  client: SupabaseClient<Database>,
  args: {
    id: string;
    status: (typeof purchasingRfqStatusType)[number];
    assignee?: string | null;
    updatedBy: string;
  }
) {
  const updated = await client
    .from("purchasingRfq")
    .update({
      status: args.status,
      assignee: args.assignee,
      updatedBy: args.updatedBy,
      updatedAt: new Date().toISOString()
    })
    .eq("id", args.id)
    .in("status", purchasingRfqStatus.from(args.status))
    .select("id")
    .maybeSingle();
  if (updated.error || updated.data) return updated;
  return {
    data: null,
    error: ruleError(purchasingRfqStatus.refusal(null, args.status))
  };
}

export async function getLinkedSupplierQuotes(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
): Promise<PostgrestResponse<LinkedSupplierQuote>> {
  return client
    .from("purchasingRfqToSupplierQuote")
    .select(
      `
      supplierQuoteId,
      supplierQuote:supplierQuoteId (*, supplier(*))
    `
    )
    .eq("purchasingRfqId", purchasingRfqId);
}

export async function getLinkedPurchasingRfqs(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
) {
  return client
    .from("purchasingRfqToSupplierQuote")
    .select(
      `
      purchasingRfqId,
      purchasingRfq:purchasingRfqId (*)
    `
    )
    .eq("supplierQuoteId", supplierQuoteId);
}

/** Sibling quotes: the quotes that share any RFQ with the current quote. */
export async function getSiblingQuotesForQuote(
  client: SupabaseClient<Database>,
  supplierQuoteId: string
): Promise<PostgrestResponse<LinkedSupplierQuote>> {
  // First get all RFQ IDs linked to this quote
  const { data: linkedRfqs, error: rfqError } = await client
    .from("purchasingRfqToSupplierQuote")
    .select("purchasingRfqId")
    .eq("supplierQuoteId", supplierQuoteId);

  if (rfqError || !linkedRfqs || linkedRfqs.length === 0) {
    return {
      data: [],
      error: rfqError
    } as unknown as PostgrestResponse<LinkedSupplierQuote>;
  }

  const rfqIds = linkedRfqs.map((r) => r.purchasingRfqId);

  // Get all quotes linked to any of these RFQs (excluding current quote)
  return client
    .from("purchasingRfqToSupplierQuote")
    .select(
      `
      supplierQuoteId,
      supplierQuote:supplierQuoteId (*, supplier(*))
    `
    )
    .in("purchasingRfqId", rfqIds)
    .neq("supplierQuoteId", supplierQuoteId);
}

export async function getSupplierQuotesForComparison(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
) {
  // 1. Get all supplier quote IDs linked to this RFQ with supplier info
  const linksResult: PostgrestResponse<LinkedSupplierQuote> = await client
    .from("purchasingRfqToSupplierQuote")
    .select(
      `
      supplierQuoteId,
      supplierQuote:supplierQuoteId (*, supplier(*))
    `
    )
    .eq("purchasingRfqId", purchasingRfqId);
  const { data: links, error: linksError } = linksResult;

  if (linksError || !links?.length) {
    return { data: { quotes: [], lines: [], prices: [] }, error: linksError };
  }

  // Extract all quotes (for comparison header count)
  const allQuotes = links
    .map((l) => l.supplierQuote)
    .filter((q): q is NonNullable<typeof q> => q !== null);

  if (allQuotes.length === 0) {
    return { data: { quotes: [], lines: [], prices: [] }, error: null };
  }

  // Get IDs of Active quotes only (for fetching lines/prices)
  const activeQuoteIds = allQuotes
    .filter((q) => q.status === "Active")
    .map((q) => q.id)
    .filter((id): id is string => !!id);

  // 2. Fetch lines and pricing for active quotes only (if any)
  if (activeQuoteIds.length === 0) {
    return {
      data: { quotes: allQuotes, lines: [], prices: [] },
      error: null
    };
  }

  const lines = await client
    .from("supplierQuoteLines")
    .select("*")
    .in("supplierQuoteId", activeQuoteIds);

  const prices = await client
    .from("supplierQuoteLinePrice")
    .select("*")
    .in("supplierQuoteId", activeQuoteIds);

  return {
    data: {
      quotes: allQuotes,
      lines: lines.data ?? [],
      prices: prices.data ?? []
    },
    error: lines.error || prices.error
  };
}

export async function getPurchasingRFQSuppliersWithLinks(
  client: SupabaseClient<Database>,
  purchasingRfqId: string
): Promise<PostgrestResponse<PurchasingRfqSupplierWithSupplier>> {
  return client
    .from("purchasingRfqSupplier")
    .select("*, supplier(id, name)")
    .eq("purchasingRfqId", purchasingRfqId);
}

export type PoDefaultAttachment = {
  source: "company" | "supplier" | "item";
  name: string;
  size: number | null;
  path: string;
};

export async function getDefaultAttachmentsForPO(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    supplierId: string | null;
    itemIds: string[];
  }
): Promise<PoDefaultAttachment[]> {
  const { companyId, itemIds } = args;
  const bucket = storage(client).company(companyId);
  const itemFolders =
    itemIds.length === 0
      ? null
      : await bucket.list(`${companyId}/default-attachments/item`);
  const prefixes = defaultAttachmentFolders(args, itemFolders);
  const listings = await Promise.all(
    prefixes.map(({ path }) => bucket.list(path))
  );
  return defaultAttachmentsIn(prefixes, listings);
}

type DefaultAttachmentFolder = {
  source: PoDefaultAttachment["source"];
  path: string;
};

/**
 * The folders a PO's default attachments are in: the company's, the
 * supplier's, and each item's that has any. One listing of the item folder
 * (`itemFolders`, a folder's entry has no id) says which items have default
 * attachments at all, so only those are listed: a listing per PO line item,
 * almost always empty, was most of the storage calls a PO page made. A failed
 * listing falls back to every item.
 */
export function defaultAttachmentFolders(
  {
    companyId,
    supplierId,
    itemIds
  }: { companyId: string; supplierId: string | null; itemIds: string[] },
  itemFolders: {
    data: { id: string | null; name: string }[] | null;
    error: unknown;
  } | null
): DefaultAttachmentFolder[] {
  const folders: DefaultAttachmentFolder[] = [
    { source: "company", path: `${companyId}/default-attachments/company` }
  ];
  if (supplierId) {
    folders.push({
      source: "supplier",
      path: `${companyId}/default-attachments/supplier/${supplierId}`
    });
  }
  const withAttachments = itemFolders?.error
    ? null
    : new Set(
        (itemFolders?.data ?? [])
          .filter((entry) => entry.id === null)
          .map((entry) => entry.name)
      );
  for (const id of itemIds) {
    if (withAttachments && !withAttachments.has(id)) continue;
    folders.push({
      source: "item",
      path: `${companyId}/default-attachments/item/${id}`
    });
  }
  return folders;
}

/** The files each folder's listing holds, sized in KB. */
export function defaultAttachmentsIn(
  folders: DefaultAttachmentFolder[],
  listings: { data: { name: string; metadata?: unknown }[] | null }[]
): PoDefaultAttachment[] {
  return listings.flatMap((listing, idx) => {
    const { source, path: prefix } = folders[idx];
    return (listing.data ?? []).map((file) => {
      const size = (file.metadata as { size?: number } | null | undefined)
        ?.size;
      return {
        source,
        name: file.name,
        size: size != null ? round(size / 1024, 0) : null,
        path: `${prefix}/${file.name}`
      };
    });
  });
}

/**
 * Copies a changed order date to the lines that have no date or the order's
 * current one. Run it before the delivery row changes, in the same
 * transaction. The delivery date (when goods arrived) goes only to lines that
 * received something; received-complete lines keep the other two.
 *
 * It locks the delivery rows first, so a concurrent save of the same order
 * waits and then compares against the date this one commits.
 */
export async function cascadePurchaseOrderDateToLines(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    purchaseOrderIds: string[];
    field: PurchaseOrderDateField;
    value: string | null;
  }
) {
  const { companyId, userId, purchaseOrderIds, field, value } = args;
  if (!value || purchaseOrderIds.length === 0) return;
  const lineField = purchaseOrderLineDateOfOrderDate[field];

  await db
    .selectFrom("purchaseOrderDelivery")
    .select("id")
    .where("companyId", "=", companyId)
    .where("id", "in", purchaseOrderIds)
    .orderBy("id")
    .forUpdate()
    .execute();

  let update = db
    .updateTable("purchaseOrderLine")
    .set({
      [lineField]: value,
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    })
    .where("purchaseOrderLine.companyId", "=", companyId)
    .where("purchaseOrderLine.purchaseOrderId", "in", purchaseOrderIds)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("purchaseOrderDelivery")
          .select(sql.lit(1).as("one"))
          .whereRef(
            "purchaseOrderDelivery.id",
            "=",
            "purchaseOrderLine.purchaseOrderId"
          )
          .whereRef(
            "purchaseOrderDelivery.companyId",
            "=",
            "purchaseOrderLine.companyId"
          )
          .where(`purchaseOrderDelivery.${field}`, "is distinct from", value)
          .where((delivery) =>
            delivery.or([
              delivery(`purchaseOrderLine.${lineField}`, "is", null),
              delivery(
                `purchaseOrderLine.${lineField}`,
                "=",
                delivery.ref(`purchaseOrderDelivery.${field}`)
              )
            ])
          )
      )
    );
  update =
    field === "deliveryDate"
      ? update.where("purchaseOrderLine.quantityReceived", ">", 0)
      : update.where("purchaseOrderLine.receivedComplete", "=", false);
  await update.execute();
}

/**
 * Apply a planning schedule/quantity change to a PO line.
 * `purchaseQuantity` is in PURCHASE units — the caller converts from inventory
 * units via the line's conversionFactor.
 *
 * A quantity change also restates the line's tax pair (`taxPairForQuantity`):
 * the extended price is generated from the quantity, the tax amount is stored,
 * so writing the quantity alone left the old amount against a new base.
 *
 * The Draft / Planned condition (`PLANNING_EDITABLE_PURCHASE_ORDER_STATUSES`)
 * is part of the UPDATE, so a PO sent or put in approval after the caller read
 * it is left alone: `updated` is false, and the caller sends the planner to
 * the PO instead.
 */
export async function updatePurchaseOrderLineSchedule(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    lineId: string;
    companyId: string;
    companyGroupId: string;
    userId: string;
    requiredDate?: string;
    purchaseQuantity?: number;
  }
): Promise<{ updated: boolean; error: { message: string } | null }> {
  let tax: { taxPercent: number; supplierTaxAmount: number } | undefined;

  if (args.purchaseQuantity !== undefined) {
    const line = await client
      .from("purchaseOrderLine")
      .select(
        "supplierUnitPrice, supplierShippingCost, purchaseQuantity, taxPercent, supplierTaxAmount, purchaseOrder!purchaseOrderLine_purchaseOrderId_fkey!inner(currencyCode)"
      )
      .eq("id", args.lineId)
      .eq("companyId", args.companyId)
      .single();
    if (line.error) return { updated: false, error: line.error };

    // A PO with no currency is in the company's base currency, as the PO
    // line form reads it.
    let currencyCode = line.data.purchaseOrder?.currencyCode ?? null;
    if (!currencyCode) {
      const company = await client
        .from("company")
        .select("baseCurrencyCode")
        .eq("id", args.companyId)
        .single();
      if (company.error) return { updated: false, error: company.error };
      currencyCode = company.data.baseCurrencyCode;
    }
    if (!currencyCode) {
      return {
        updated: false,
        error: { message: "Purchase order has no currency" }
      };
    }
    const currency = await getCurrencyByCode(
      client,
      args.companyGroupId,
      currencyCode
    );
    if (currency.error) return { updated: false, error: currency.error };
    if (currency.data?.decimalPlaces == null) {
      return {
        updated: false,
        error: { message: `Currency ${currencyCode} has no precision` }
      };
    }

    const pair = taxPairForQuantity(
      line.data,
      args.purchaseQuantity,
      currency.data.decimalPlaces
    );
    tax = { taxPercent: pair.percent, supplierTaxAmount: pair.amount };
  }

  try {
    const updated = await db.transaction().execute(async (trx) => {
      // The completion flags are derived from the row locked here, so a
      // receipt or invoice posted meanwhile is not overwritten.
      const current =
        args.purchaseQuantity !== undefined
          ? await trx
              .selectFrom("purchaseOrderLine")
              .select([...COMPLETION_SOURCE_COLUMNS])
              .where("id", "=", args.lineId)
              .where("companyId", "=", args.companyId)
              .forUpdate()
              .executeTakeFirst()
          : undefined;
      const completion =
        current &&
        args.purchaseQuantity !== undefined &&
        !equals(Number(current.purchaseQuantity ?? 0), args.purchaseQuantity)
          ? getCompletionAfterQuantityChange(current, args.purchaseQuantity)
          : {};

      return trx
        .updateTable("purchaseOrderLine")
        .set({
          ...(args.requiredDate !== undefined
            ? { requiredDate: args.requiredDate }
            : {}),
          ...(args.purchaseQuantity !== undefined
            ? { purchaseQuantity: args.purchaseQuantity }
            : {}),
          ...(tax ?? {}),
          ...completion,
          updatedBy: args.userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", args.lineId)
        .where("companyId", "=", args.companyId)
        .where("purchaseOrderId", "in", (eb) =>
          eb
            .selectFrom("purchaseOrder")
            .select("id")
            .where("companyId", "=", args.companyId)
            .where("status", "in", [
              ...PLANNING_EDITABLE_PURCHASE_ORDER_STATUSES
            ])
        )
        .returning("id")
        .execute();
    });
    return { updated: updated.length > 0, error: null };
  } catch (err) {
    return {
      updated: false,
      error: {
        message: err instanceof Error ? err.message : "Failed to update line"
      }
    };
  }
}

// ─── Purchase Return Orders (Supplier Returns) ───

export const PURCHASE_RETURN_ORDERS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getPurchaseReturnOrders(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    status?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("purchaseReturnOrders")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(
      searchFilter(["purchaseReturnOrderId", "supplierReference"], args.search)
    );
  }

  if (args.status) {
    query = query.eq(
      "status",
      args.status as (typeof purchaseReturnOrderStatusType)[number]
    );
  }

  if (args.supplierId) {
    query = query.eq("supplierId", args.supplierId);
  }

  query = setGenericQueryFilters(query, args, PURCHASE_RETURN_ORDERS_PAGING);
  return query;
}

export async function getPurchaseReturnOrder(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string
) {
  return client
    .from("purchaseReturnOrders")
    .select("*")
    .eq("id", purchaseReturnOrderId)
    .single();
}

export async function getPurchaseReturnOrderLines(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string,
  companyId: string
) {
  return client
    .from("purchaseReturnOrderLine")
    .select(
      "*, returnReason(name), item(name, readableIdWithRevision, itemTrackingType, thumbnailPath)"
    )
    .eq("purchaseReturnOrderId", purchaseReturnOrderId)
    .eq("companyId", companyId)
    .order("lineNumber");
}

export async function getPurchaseReturnOrderLine(
  client: SupabaseClient<Database>,
  lineId: string
) {
  return client
    .from("purchaseReturnOrderLine")
    .select("*")
    .eq("id", lineId)
    .single();
}

export async function getPurchaseReturnOrderLineTrackedEntities(
  client: SupabaseClient<Database>,
  lineIds: string[]
) {
  return client
    .from("purchaseReturnOrderLineTrackedEntity")
    .select("*, trackedEntity(id, readableId, status, quantity)")
    .in("purchaseReturnOrderLineId", lineIds);
}

export async function insertPurchaseReturnOrder(
  client: SupabaseClient<Database>,
  input: {
    supplierId: string;
    companyId: string;
    companyGroupId: string;
    createdBy: string;
    purchaseReturnOrderId?: string;
    orderDate: string;
    supplierLocationId?: string;
    supplierContactId?: string;
    supplierReference?: string;
    locationId?: string;
    purchaseOrderId?: string;
    currencyCode?: string;
    expirationDate?: string;
    assignee?: string;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; purchaseReturnOrderId: string } | null;
  error: PostgrestError | null;
}> {
  let purchaseReturnOrderId: string;
  if (input.purchaseReturnOrderId) {
    purchaseReturnOrderId = input.purchaseReturnOrderId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "purchaseReturnOrder",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate return order sequence"
          } as PostgrestError)
      };
    }
    purchaseReturnOrderId = seq.data;
  }

  let currencyCode = input.currencyCode;
  if (!currencyCode) {
    const [supplier, company] = await Promise.all([
      client
        .from("supplier")
        .select("currencyCode")
        .eq("id", input.supplierId)
        .single(),
      client
        .from("company")
        .select("baseCurrencyCode")
        .eq("id", input.companyId)
        .single()
    ]);
    currencyCode =
      supplier.data?.currencyCode ?? company.data?.baseCurrencyCode ?? "USD";
  }

  let exchangeRate = 1;
  if (currencyCode) {
    // Main's currency refactor: rates come from the get_exchange_rate RPC
    // (base=1, per-company override, else global market store) — the old
    // currency.exchangeRate column was dropped.
    const exchangeRateResult = await getExchangeRate(
      client,
      input.companyId,
      currencyCode
    );
    if (exchangeRateResult.error) {
      return { data: null, error: exchangeRateResult.error };
    }
    exchangeRate = exchangeRateResult.data;
  }

  const order = await client
    .from("purchaseReturnOrder")
    .insert({
      purchaseReturnOrderId,
      supplierId: input.supplierId,
      supplierLocationId: input.supplierLocationId,
      supplierContactId: input.supplierContactId,
      supplierReference: input.supplierReference ?? null,
      locationId: input.locationId,
      purchaseOrderId: input.purchaseOrderId,
      currencyCode,
      exchangeRate,
      orderDate: input.orderDate,
      expirationDate: input.expirationDate,
      assignee: input.assignee,
      companyId: input.companyId,
      createdBy: input.createdBy,
      customFields: input.customFields
    })
    .select("id, purchaseReturnOrderId")
    .single();

  return order;
}

/** Not published: `purchasing_addReturnOrderLine` / `_updateLine` write a line, with the Draft and post-confirm checks this skips. */
export async function upsertPurchaseReturnOrderLine(
  client: SupabaseClient<Database>,
  line:
    | (Omit<
        z.infer<typeof purchaseReturnOrderLineValidator>,
        "id" | "trackedEntityIds"
      > & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<
        z.infer<typeof purchaseReturnOrderLineValidator>,
        "id" | "trackedEntityIds"
      > & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in line) {
    const existing = await client
      .from("purchaseReturnOrderLine")
      .select("lineNumber")
      .eq("purchaseReturnOrderId", line.purchaseReturnOrderId)
      .eq("companyId", line.companyId)
      .order("lineNumber", { ascending: false })
      .limit(1)
      .maybeSingle();

    return client
      .from("purchaseReturnOrderLine")
      .insert([
        {
          ...line,
          lineNumber: (existing.data?.lineNumber ?? 0) + 1
        }
      ])
      .select("id")
      .single();
  }
  const { id, ...update } = line;
  return client
    .from("purchaseReturnOrderLine")
    .update({ ...sanitize(update), updatedAt: datetime.timestamp() })
    .eq("id", id)
    .select("id")
    .single();
}

export async function deletePurchaseReturnOrder(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string
) {
  return requireAffected(
    client
      .from("purchaseReturnOrder")
      .delete()
      .eq("id", purchaseReturnOrderId)
      .select("id")
  );
}

export async function deletePurchaseReturnOrderLine(
  client: SupabaseClient<Database>,
  lineId: string
) {
  return requireAffected(
    client
      .from("purchaseReturnOrderLine")
      .delete()
      .eq("id", lineId)
      .select("id")
  );
}

/** Not published: `purchasing_updateReturnOrderLine` sets a line's entities, with its lock check. */
export async function setPurchaseReturnOrderLineTrackedEntities(
  client: SupabaseClient<Database>,
  lineId: string,
  companyId: string,
  entityIds: string[],
  userId: string
) {
  const deleteExisting = await client
    .from("purchaseReturnOrderLineTrackedEntity")
    .delete()
    .eq("purchaseReturnOrderLineId", lineId)
    .eq("companyId", companyId);
  if (deleteExisting.error) return deleteExisting;
  if (entityIds.length === 0) return deleteExisting;

  return client.from("purchaseReturnOrderLineTrackedEntity").insert(
    entityIds.map((trackedEntityId) => ({
      purchaseReturnOrderLineId: lineId,
      trackedEntityId,
      quantity: 1,
      companyId,
      createdBy: userId
    }))
  );
}

export async function getPurchaseReturnOrderShipments(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string,
  companyId: string
) {
  return client
    .from("shipment")
    .select("id, shipmentId, status, postingDate, createdAt")
    .eq("sourceDocumentId", purchaseReturnOrderId)
    .eq("sourceDocument", "Purchase Return Order")
    .eq("companyId", companyId)
    .order("createdAt", { ascending: false });
}

export async function getPurchaseReturnOrderCredits(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string,
  companyId: string
) {
  return client
    .from("memo")
    .select("id, memoId, status, amount, currencyCode, memoDate, postingDate")
    .eq("purchaseReturnOrderId", purchaseReturnOrderId)
    .eq("companyId", companyId)
    .order("createdAt", { ascending: false });
}

export async function getPurchaseReturnOrderIssues(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string,
  companyId: string
) {
  return client
    .from("nonConformancePurchaseReturnOrderLine")
    .select(
      "id, purchaseReturnOrderLineId, nonConformance(id, nonConformanceId, name, status)"
    )
    .eq("purchaseReturnOrderId", purchaseReturnOrderId)
    .eq("companyId", companyId);
}

/**
 * Confirm a supplier return. The reversible-quantity cap is a transactional
 * invariant: the governing SOURCE rows (receipt/PO/invoice lines) are
 * row-locked so two concurrent confirms against the same source line
 * serialize, and the aggregates are re-read under that lock
 * (replaceInvoiceSettlements pattern).
 *
 * Not published: `purchasing_confirmReturnOrder` confirms, and stores the PDF.
 */
export async function confirmPurchaseReturnOrder(
  db: Kysely<KyselyDatabase>,
  { id, companyId }: { id: string; companyId: string },
  userId: string
) {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom("purchaseReturnOrder")
      .select(["id", "status"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();

    if (!order) throw new Error("Return order not found");
    if (order.status !== "Draft") {
      throw new Error(
        `Cannot confirm a return order in ${order.status} status`
      );
    }

    const lines = await trx
      .selectFrom("purchaseReturnOrderLine")
      .select([
        "id",
        "lineNumber",
        "quantity",
        "purchaseOrderLineId",
        "receiptLineId",
        "purchaseInvoiceLineId"
      ])
      .where("purchaseReturnOrderId", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .execute();

    if (lines.length === 0) {
      throw new Error("Cannot confirm a return order with no lines");
    }

    // Reversible caps, checked per source-line link under a row lock on the
    // governing source row. Blind lines (no links) skip the check.
    const checks: {
      lineNumbers: number[];
      requested: number;
      linkColumn:
        | "receiptLineId"
        | "purchaseOrderLineId"
        | "purchaseInvoiceLineId";
      linkId: string;
    }[] = [];

    const byLink = new Map<string, (typeof checks)[number]>();
    for (const line of lines) {
      const linkColumn = line.receiptLineId
        ? ("receiptLineId" as const)
        : line.purchaseOrderLineId
          ? ("purchaseOrderLineId" as const)
          : line.purchaseInvoiceLineId
            ? ("purchaseInvoiceLineId" as const)
            : null;
      if (!linkColumn) continue;
      const linkId = line[linkColumn]!;
      const key = `${linkColumn}:${linkId}`;
      const existing = byLink.get(key);
      if (existing) {
        existing.requested += Number(line.quantity);
        existing.lineNumbers.push(line.lineNumber);
      } else {
        const check = {
          lineNumbers: [line.lineNumber],
          requested: Number(line.quantity),
          linkColumn,
          linkId
        };
        byLink.set(key, check);
        checks.push(check);
      }
    }

    for (const check of checks) {
      // Lock the governing source row, then read its received base. Receipt
      // line quantities are already inventory units; PO/invoice lines are in
      // purchase units and convert via conversionFactor.
      let base = 0;
      if (check.linkColumn === "receiptLineId") {
        const src = await trx
          .selectFrom("receiptLine")
          .select(["receivedQuantity"])
          .where("id", "=", check.linkId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        base = Number(src?.receivedQuantity ?? 0);
      } else if (check.linkColumn === "purchaseOrderLineId") {
        const src = await trx
          .selectFrom("purchaseOrderLine")
          .select(["quantityReceived", "conversionFactor"])
          .where("id", "=", check.linkId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        base =
          Number(src?.quantityReceived ?? 0) *
          Number(src?.conversionFactor ?? 1);
      } else {
        const src = await trx
          .selectFrom("purchaseInvoiceLine")
          .select(["quantity", "conversionFactor"])
          .where("id", "=", check.linkId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        base = Number(src?.quantity ?? 0) * Number(src?.conversionFactor ?? 1);
      }

      // Everything already authorized against this source line by OTHER
      // non-cancelled return orders (re-read under the source-row lock).
      // A PO-line check must ALSO count returns linked via a receipt line OF
      // that PO line: receipt-linked and PO-linked returns draw on the same
      // received base, and per-column counting let the two link types jointly
      // over-authorize the same goods. (A line carrying both links matches
      // the OR once — rows are counted, not columns.) The receipt-line check
      // deliberately does NOT count PO-linked returns the other way: they
      // cannot be attributed to one receipt line of a multi-receipt PO line,
      // and blocking on them would refuse legitimate returns.
      let siblingReceiptLineIds: string[] = [];
      if (check.linkColumn === "purchaseOrderLineId") {
        const receiptLinesOfPoLine = await trx
          .selectFrom("receiptLine")
          .select(["id"])
          .where("lineId", "=", check.linkId)
          .where("companyId", "=", companyId)
          .execute();
        siblingReceiptLineIds = receiptLinesOfPoLine.map((r) => r.id);
      }

      const others = await trx
        .selectFrom("purchaseReturnOrderLine")
        .innerJoin(
          "purchaseReturnOrder",
          "purchaseReturnOrder.id",
          "purchaseReturnOrderLine.purchaseReturnOrderId"
        )
        .select(({ fn }) => [
          fn
            .coalesce(
              fn.sum("purchaseReturnOrderLine.quantity"),
              sql<number>`0`
            )
            .as("authorized")
        ])
        .where((eb) =>
          siblingReceiptLineIds.length > 0
            ? eb.or([
                eb(
                  `purchaseReturnOrderLine.${check.linkColumn}`,
                  "=",
                  check.linkId
                ),
                eb(
                  "purchaseReturnOrderLine.receiptLineId",
                  "in",
                  siblingReceiptLineIds
                )
              ])
            : eb(
                `purchaseReturnOrderLine.${check.linkColumn}`,
                "=",
                check.linkId
              )
        )
        .where("purchaseReturnOrderLine.companyId", "=", companyId)
        .where("purchaseReturnOrder.status", "!=", "Cancelled")
        .where("purchaseReturnOrder.id", "!=", id)
        .executeTakeFirst();

      const alreadyAuthorized = Number(others?.authorized ?? 0);
      const cap = base - alreadyAuthorized;
      if (check.requested > cap + EPSILON) {
        throw new Error(
          `Line ${check.lineNumbers.join(", ")}: cannot authorize ${
            check.requested
          } — only ${Math.max(0, cap)} of ${base} remains returnable for the linked document line`
        );
      }
    }

    // Confirm releases the return for shipping. Status is derived, not fixed —
    // a fresh confirm from Draft has nothing shipped, so it lands on "To Ship",
    // but deriving keeps this consistent with the shipment/short-close paths.
    const { status } = getPurchaseReturnOrderStatus(
      lines.map((line) => ({
        quantity: line.quantity,
        quantityShipped: 0,
        closedComplete: false
      }))
    );

    await trx
      .updateTable("purchaseReturnOrder")
      .set({
        status,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .where("status", "in", purchaseReturnOrderStatus.from(status, ["Draft"]))
      .execute();
  });
}

/**
 * Reopen a supplier return back to Draft so its lines can be edited. THROWS.
 * Row-locked so a shipment posting racing this reopen serializes: only a
 * "To Ship" return with NOTHING shipped yet (or a "Cancelled" one) may reopen —
 * once any quantity has shipped, or the return is terminal ("Completed"),
 * reopening would strand shipped stock. "To Ship" no longer implies nothing
 * shipped (it also covers partially shipped), so the nothing-shipped invariant
 * is enforced on the line quantities directly.
 *
 * No cap is released: a Draft return still counts as authorized against its
 * source lines (the confirm check excludes only "Cancelled"), so the
 * authorization it holds is unchanged — only its editability.
 *
 * Not published: `purchasing_reopenReturnOrder` runs it.
 */
export async function reopenPurchaseReturnOrder(
  db: Kysely<KyselyDatabase>,
  { id, companyId, userId }: { id: string; companyId: string; userId: string }
) {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom("purchaseReturnOrder")
      .select(["id", "status"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();

    if (!order) throw new Error("Return order not found");
    // To Ship → Draft (un-confirm) and Cancelled → Draft (revive). A Cancelled
    // return has no shipments and nothing shipped (the cancel guard enforces
    // that), so reviving it to Draft is safe.
    if (!["To Ship", "Cancelled"].includes(order.status)) {
      throw new Error(
        `Only a to-ship or cancelled return can be reopened — this one is ${order.status}`
      );
    }

    // "To Ship" can be partially shipped; reopening one that has shipped stock
    // would strand it. Refuse unless nothing has shipped yet.
    if (order.status === "To Ship") {
      const shippedLines = await trx
        .selectFrom("purchaseReturnOrderLine")
        .select(["quantityShipped"])
        .where("purchaseReturnOrderId", "=", id)
        .where("companyId", "=", companyId)
        .execute();
      if (shippedLines.some((l) => Number(l.quantityShipped) > EPSILON)) {
        throw new Error(
          "Cannot reopen: quantity has already shipped. Void the shipment first."
        );
      }
    }

    await trx
      .updateTable("purchaseReturnOrder")
      .set({
        status: "Draft",
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .where(
        "status",
        "in",
        purchaseReturnOrderStatus.from("Draft", ["To Ship", "Cancelled"])
      )
      .execute();
  });
}

/**
 * Cancel a supplier return. THROWS. A Kysely transaction that locks the order
 * row first — post-shipment re-checks the order status under the same lock, so
 * a shipment posting racing this cancel serializes: whichever commits first
 * wins, and the loser sees the new state instead of producing a Cancelled
 * order with shipped stock (whose caps and Issue coverage then vanish).
 *
 * Not published: `purchasing_cancelReturnOrder` runs it.
 */
export async function cancelPurchaseReturnOrder(
  db: Kysely<KyselyDatabase>,
  { id, companyId, userId }: { id: string; companyId: string; userId: string }
) {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom("purchaseReturnOrder")
      .select(["status"])
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw new Error("Return order not found");
    if (["Completed", "Cancelled"].includes(order.status)) {
      throw new Error(`Cannot cancel a return order in ${order.status} status`);
    }

    const [shipments, lines] = await Promise.all([
      trx
        .selectFrom("shipment")
        .select(["id"])
        .where("sourceDocumentId", "=", id)
        .where("sourceDocument", "=", "Purchase Return Order")
        .where("companyId", "=", companyId)
        .where("status", "!=", "Voided")
        .execute(),
      trx
        .selectFrom("purchaseReturnOrderLine")
        .select(["quantityShipped"])
        .where("purchaseReturnOrderId", "=", id)
        .where("companyId", "=", companyId)
        .execute()
    ]);

    if (shipments.length > 0) {
      throw new Error(
        "Cannot cancel: a shipment exists for this return order. Delete or void it first."
      );
    }
    if (lines.some((l) => Number(l.quantityShipped) > 0)) {
      throw new Error("Cannot cancel: quantity has already been shipped");
    }

    await trx
      .updateTable("purchaseReturnOrder")
      .set({
        status: "Cancelled",
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .where("status", "in", purchaseReturnOrderStatus.from("Cancelled"))
      .execute();

    return { id };
  });
}

/**
 * Short-close ("stop expecting") a supplier return line — the
 * shortClosePurchaseOrderLine mechanic. The header status is derived from the
 * lines afterwards, so short-closing the last open line completes the return
 * (there is no separate manual Complete action, mirroring the Purchase Order).
 */
export async function shortClosePurchaseReturnOrderLine(
  db: Kysely<KyselyDatabase>,
  {
    lineId,
    purchaseReturnOrderId,
    companyId,
    userId,
    intent
  }: {
    lineId: string;
    purchaseReturnOrderId: string;
    companyId: string;
    userId: string;
    intent: "close" | "reopen";
  }
) {
  return db.transaction().execute(async (trx) => {
    const line = await trx
      .selectFrom("purchaseReturnOrderLine")
      .select(["id"])
      .where("id", "=", lineId)
      .where("purchaseReturnOrderId", "=", purchaseReturnOrderId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();

    if (!line) throw new Error("Return order line not found");

    await trx
      .updateTable("purchaseReturnOrderLine")
      .set({
        closedComplete: intent === "close",
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", lineId)
      .where("companyId", "=", companyId)
      .execute();

    const [order, lines] = await Promise.all([
      trx
        .selectFrom("purchaseReturnOrder")
        .select(["status"])
        .where("id", "=", purchaseReturnOrderId)
        .where("companyId", "=", companyId)
        .executeTakeFirst(),
      trx
        .selectFrom("purchaseReturnOrderLine")
        .select(["quantity", "quantityShipped", "closedComplete"])
        .where("purchaseReturnOrderId", "=", purchaseReturnOrderId)
        .where("companyId", "=", companyId)
        .execute()
    ]);

    // Recompute in both the To Ship and Completed working states: short-closing
    // the last open line completes the return, and reopening a line on a
    // completed return drops it back to To Ship.
    if (!order || !["To Ship", "Completed"].includes(order.status)) {
      return;
    }

    const { status } = getPurchaseReturnOrderStatus(lines);

    if (status !== order.status) {
      await trx
        .updateTable("purchaseReturnOrder")
        .set({
          status,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", purchaseReturnOrderId)
        .where("companyId", "=", companyId)
        .where("status", "in", purchaseReturnOrderStatus.from(status))
        .execute();
    }
  });
}

/**
 * "From document" picker source: posted receipt lines for the supplier with
 * their reversible remainders (received − already authorized on non-cancelled
 * supplier returns). BC's "Show Reversible Lines Only".
 */
/**
 * Returnable receipt lines for a supplier, searched + paginated in the database
 * via the get_returnable_receipt_lines RPC. The `received − already-authorized
 * > 0` filter, the text search (receipt #, PO #, item readable id, item name),
 * the recency ordering, and pagination all run in SQL so the "Add lines from
 * receipt" modal stays responsive when a supplier has thousands of receipt
 * lines. Each row carries `totalCount` — the size of the full returnable set
 * before limit/offset — so the UI can page through the rest.
 */
export async function getReturnableLinesForSupplier(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierId: string,
  args?: {
    purchaseOrderId?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }
) {
  return client.rpc("get_returnable_receipt_lines", {
    company_id: companyId,
    supplier_id: supplierId,
    purchase_order_id: args?.purchaseOrderId || undefined,
    search: args?.search?.trim() || undefined,
    limit_count: args?.limit ?? 5,
    offset_count: args?.offset ?? 0
  });
}

/** The statuses a supplier return ships (`shippableEntityStatuses`). */
const RETURNABLE_ENTITY_STATUSES = shippableEntityStatuses(
  "Purchase Return Order"
);

/**
 * Entity picker source for supplier return lines: serials/batches on hand
 * that were received from this supplier, Available or Rejected (by an
 * inspection or an issue — the units most worth sending back). Provenance is
 * the Receipt attribute (written by the receipt tracking route) resolved to
 * the receipt's supplier — no code writes a Supplier attribute onto tracked
 * entities.
 */
export async function getReturnableEntitiesForSupplier(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierId: string,
  itemId: string
) {
  const receipts = await client
    .from("receipt")
    .select("id")
    .eq("companyId", companyId)
    .eq("supplierId", supplierId)
    .eq("status", "Posted");
  if (receipts.error) {
    return { data: null, error: receipts.error };
  }
  const receiptIds = (receipts.data ?? []).map((r) => r.id);
  if (receiptIds.length === 0) {
    return { data: [], error: null };
  }
  return client
    .from("trackedEntity")
    .select("id, readableId, quantity, status, attributes")
    .eq("companyId", companyId)
    .eq("itemId", itemId)
    .in("status", RETURNABLE_ENTITY_STATUSES)
    .in("attributes ->> Receipt", receiptIds);
}

/**
 * The Available or Rejected tracked entities that came in on ONE receipt line, for the item.
 * Used to pre-select the batch/serial when a return line is added from a specific
 * receipt — provenance is the `Receipt Line` attribute stamped at receipt.
 */
export async function getReturnableEntitiesForReceiptLine(
  client: SupabaseClient<Database>,
  companyId: string,
  itemId: string,
  receiptLineId: string
) {
  return client
    .from("trackedEntity")
    .select("id, readableId, quantity, status")
    .eq("companyId", companyId)
    .eq("itemId", itemId)
    .in("status", RETURNABLE_ENTITY_STATUSES)
    .eq("attributes ->> Receipt Line", receiptLineId);
}

/**
 * Per-line creditable pool = shipped − already credited. Draft memos count
 * against the pool (two Drafts must not double-credit); the VIEW's displayed
 * quantityCredited still derives from Posted memos only.
 */
export async function getCreditableQuantitiesForPurchaseReturn(
  client: SupabaseClient<Database>,
  purchaseReturnOrderId: string,
  companyId: string
) {
  const lines = await client
    .from("purchaseReturnOrderLine")
    .select("id, lineNumber, quantityShipped, unitPrice, restockFeePercent")
    .eq("purchaseReturnOrderId", purchaseReturnOrderId)
    .eq("companyId", companyId)
    .order("lineNumber");
  if (lines.error) return { data: null, error: lines.error };
  const lineIds = (lines.data ?? []).map((l) => l.id);
  if (lineIds.length === 0) return { data: [], error: null };

  const credits = await client
    .from("purchaseReturnOrderCreditLine")
    .select("purchaseReturnOrderLineId, quantity, memo!inner(status)")
    .in("purchaseReturnOrderLineId", lineIds)
    .eq("companyId", companyId)
    .neq("memo.status", "Voided");
  if (credits.error) return { data: null, error: credits.error };

  const creditedByLine = new Map<string, number>();
  for (const row of credits.data ?? []) {
    creditedByLine.set(
      row.purchaseReturnOrderLineId,
      (creditedByLine.get(row.purchaseReturnOrderLineId) ?? 0) +
        Number(row.quantity)
    );
  }

  return {
    data: (lines.data ?? []).map((line) => {
      const shipped = Number(line.quantityShipped);
      const credited = creditedByLine.get(line.id) ?? 0;
      return {
        purchaseReturnOrderLineId: line.id,
        lineNumber: line.lineNumber,
        quantityShipped: shipped,
        quantityCredited: credited,
        creditableQuantity: Math.max(0, shipped - credited),
        unitPrice: Number(line.unitPrice),
        restockFeePercent: Number(line.restockFeePercent)
      };
    }),
    error: null
  };
}

/**
 * Issue supplier credit: AP memos + per-line purchaseReturnOrderCreditLine
 * breakdown. One memo per tax rate (a memo has one code and
 * one rate): each return line takes the code and rate of the purchase invoice
 * line it returns, else of its purchase order line. A memo's net is rounded
 * once at the currency's decimals, its tax computed forward from the net, and
 * its `amount` is the gross the supplier credits. Cap = shipped − already
 * credited over NON-VOIDED memos, validated under a row lock. Returns the
 * first memo's id; the others share its purchaseReturnOrderId.
 *
 * The memo is a **Debit** memo (the `debitMemo` DR- sequence), NOT a Credit
 * memo. `direction` alone decides the control side for both AR and AP
 * (`buildMemoJournal`): a Credit memo CREDITS the control account, which on
 * AP — a liability — would INCREASE what we owe the supplier. Returning goods
 * must reduce it, so the control leg has to be a debit. That also makes the
 * reason leg CREDIT GRNI, clearing the debit the return shipment posted
 * (DR GRNI / CR Inventory) so the suspense account nets to zero over the
 * cycle. Net effect: DR AP / CR Inventory, which is the SAP/NetSuite/D365
 * vendor-return pattern. The sales side is the mirror image and correctly
 * stays `Credit` (crediting AR, an asset, reduces it).
 *
 * The rest of invoicing already assumes this: `getAvailableCredits` and
 * `getCompanyHasOpenCredits` select supplier memos with
 * `direction = "Debit"`, so a Credit-direction memo here is also invisible to
 * "Apply Credit" on a supplier invoice.
 */
export async function createPurchaseReturnOrderCredit(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  {
    purchaseReturnOrderId,
    companyId,
    companyGroupId,
    userId,
    memoDate,
    lines
  }: {
    purchaseReturnOrderId: string;
    companyId: string;
    companyGroupId: string;
    userId: string;
    memoDate: string;
    lines: { purchaseReturnOrderLineId: string; quantity: number }[];
  }
) {
  const order = await client
    .from("purchaseReturnOrder")
    .select(
      "id, status, supplierId, currencyCode, exchangeRate, purchaseReturnOrderId"
    )
    .eq("id", purchaseReturnOrderId)
    .eq("companyId", companyId)
    .single();
  if (order.error) throw new Error("Return order not found");
  if (["Draft", "Cancelled"].includes(order.data.status)) {
    throw new Error(
      `Cannot issue credit for a return order in ${order.data.status} status`
    );
  }

  const currency = await getCurrencyByCode(
    client,
    companyGroupId,
    order.data.currencyCode
  );
  const decimalPlaces = currency.data?.decimalPlaces ?? 2;

  const requested = new Map(
    lines
      .filter((l) => l.quantity > 0)
      .map((l) => [l.purchaseReturnOrderLineId, l.quantity])
  );
  if (requested.size === 0) {
    throw new Error("Nothing to credit");
  }

  return db.transaction().execute(async (trx) => {
    const orderLines = await trx
      .selectFrom("purchaseReturnOrderLine")
      .select([
        "id",
        "lineNumber",
        "quantityShipped",
        "unitPrice",
        "restockFeePercent",
        "purchaseInvoiceLineId",
        "purchaseOrderLineId"
      ])
      .where("purchaseReturnOrderId", "=", purchaseReturnOrderId)
      .where("companyId", "=", companyId)
      .where("id", "in", [...requested.keys()])
      .forUpdate()
      .execute();

    if (orderLines.length !== requested.size) {
      throw new Error(
        "One or more credit lines do not belong to this return order"
      );
    }

    const credited = await trx
      .selectFrom("purchaseReturnOrderCreditLine")
      .innerJoin("memo", "memo.id", "purchaseReturnOrderCreditLine.memoId")
      .select(({ fn }) => [
        "purchaseReturnOrderCreditLine.purchaseReturnOrderLineId",
        fn
          .coalesce(
            fn.sum("purchaseReturnOrderCreditLine.quantity"),
            sql<number>`0`
          )
          .as("credited")
      ])
      .where("purchaseReturnOrderCreditLine.purchaseReturnOrderLineId", "in", [
        ...requested.keys()
      ])
      .where("purchaseReturnOrderCreditLine.companyId", "=", companyId)
      .where("memo.status", "!=", "Voided")
      .groupBy("purchaseReturnOrderCreditLine.purchaseReturnOrderLineId")
      .execute();
    const creditedByLine = new Map(
      credited.map((row) => [
        row.purchaseReturnOrderLineId,
        Number(row.credited)
      ])
    );

    // The tax the supplier charged on each line: the invoice line it returns,
    // else its purchase order line. A line with neither is untaxed.
    const invoiceLineIds = orderLines
      .map((line) => line.purchaseInvoiceLineId)
      .filter((id): id is string => !!id);
    const orderLineIds = orderLines
      .map((line) => line.purchaseOrderLineId)
      .filter((id): id is string => !!id);
    const [invoiceLineTax, orderLineTax] = await Promise.all([
      invoiceLineIds.length > 0
        ? trx
            .selectFrom("purchaseInvoiceLine")
            .select(["id", "taxCodeId", "taxPercent"])
            .where("companyId", "=", companyId)
            .where("id", "in", invoiceLineIds)
            .execute()
        : [],
      orderLineIds.length > 0
        ? trx
            .selectFrom("purchaseOrderLine")
            .select(["id", "taxCodeId", "taxPercent"])
            .where("companyId", "=", companyId)
            .where("id", "in", orderLineIds)
            .execute()
        : []
    ]);
    const sourceTax = new Map(
      [...orderLineTax, ...invoiceLineTax].map((row) => [
        row.id,
        { taxCodeId: row.taxCodeId, taxPercent: Number(row.taxPercent ?? 0) }
      ])
    );
    const lineTax = (line: (typeof orderLines)[number]) =>
      (line.purchaseInvoiceLineId &&
        sourceTax.get(line.purchaseInvoiceLineId)) ||
      (line.purchaseOrderLineId && sourceTax.get(line.purchaseOrderLineId)) || {
        taxCodeId: null,
        taxPercent: 0
      };

    const credits: {
      net: number;
      tax: { taxCodeId: string | null; taxPercent: number };
      values: {
        purchaseReturnOrderLineId: string;
        quantity: number;
        unitPrice: number;
        restockFee: number;
      };
    }[] = [];

    for (const line of orderLines) {
      const quantity = requested.get(line.id)!;
      const shipped = Number(line.quantityShipped ?? 0);
      const alreadyCredited = creditedByLine.get(line.id) ?? 0;
      const creditable = shipped - alreadyCredited;
      if (quantity > creditable + EPSILON) {
        throw new Error(
          `Line ${line.lineNumber}: cannot credit ${quantity} — only ${Math.max(
            0,
            creditable
          )} of ${shipped} shipped remains creditable`
        );
      }
      const unitPrice = Number(line.unitPrice ?? 0);
      const feePercent = Number(line.restockFeePercent ?? 0);
      const gross = quantity * unitPrice;
      const restockFee = gross * feePercent;
      credits.push({
        net: gross - restockFee,
        tax: lineTax(line),
        values: {
          purchaseReturnOrderLineId: line.id,
          quantity,
          unitPrice,
          restockFee
        }
      });
    }

    // One memo per tax rate. A rate whose lines credit nothing (zero-priced
    // returns) gets no memo of its own; its credit lines join the first memo
    // so the quantity still counts against the creditable cap.
    const groups = groupByTaxRate(credits, (credit) => credit.tax).map(
      (group) => ({
        ...group,
        ...memoAmounts(
          group.rows.reduce((sum, credit) => sum + credit.net, 0),
          group.taxPercent,
          decimalPlaces
        )
      })
    );
    const memoGroups = groups.filter((group) => group.netAmount > 0);
    if (memoGroups.length === 0) {
      throw new Error("Credit amount must be positive");
    }

    // Allocated in this transaction, so a rollback leaves no gap.
    const memoIds = await getNextSequences(
      trx,
      "debitMemo",
      companyId,
      memoGroups.length
    );
    const memos = await trx
      .insertInto("memo")
      .values(
        memoGroups.map((group, index) => ({
          memoId: memoIds[index]!,
          direction: "Debit" as const,
          status: "Draft" as const,
          supplierId: order.data.supplierId,
          memoDate,
          currencyCode: order.data.currencyCode,
          exchangeRate: order.data.exchangeRate ?? 1,
          amount: group.amount,
          taxAmount: group.taxAmount,
          taxCodeId: group.taxCodeId,
          reference: order.data.purchaseReturnOrderId,
          purchaseReturnOrderId,
          companyId,
          createdBy: userId
        }))
      )
      .returning(["id", "memoId"])
      .execute();
    const idByMemoId = new Map(memos.map((memo) => [memo.memoId, memo.id]));
    const memoIdOf = (index: number) => idByMemoId.get(memoIds[index]!)!;

    await trx
      .insertInto("purchaseReturnOrderCreditLine")
      .values(
        groups.flatMap((group) => {
          const index = memoGroups.indexOf(group);
          const memoId = memoIdOf(index === -1 ? 0 : index);
          return group.rows.map((credit) => ({
            ...credit.values,
            memoId,
            companyId,
            createdBy: userId
          }));
        })
      )
      .execute();

    return memoIdOf(0);
  });
}

/**
 * Create Replacement Purchase Order: a draft PO from the return lines,
 * priced from the linked PO line (purchase-UOM price + conversion factor
 * copied) else the supplierPart default. One replacement per return.
 */
export async function createReplacementPurchaseOrder(
  client: SupabaseClient<Database>,
  {
    purchaseReturnOrderId,
    companyId,
    companyGroupId,
    userId
  }: {
    purchaseReturnOrderId: string;
    companyId: string;
    companyGroupId: string;
    userId: string;
  },
  // Purchasing → Returns owns the return order: pass the system client once
  // the caller's purchase order permission has passed, so the link is written.
  system: SupabaseClient<Database> = client
): Promise<{
  data: { id: string } | null;
  error: PostgrestError | null;
}> {
  const order = await client
    .from("purchaseReturnOrder")
    .select("*")
    .eq("id", purchaseReturnOrderId)
    .eq("companyId", companyId)
    .single();
  if (order.error) return { data: null, error: order.error };
  if (["Draft", "Cancelled"].includes(order.data.status)) {
    return {
      data: null,
      error: {
        message: `Cannot create a replacement for a ${order.data.status} return order`
      } as PostgrestError
    };
  }
  if (order.data.replacementPurchaseOrderId) {
    return {
      data: { id: order.data.replacementPurchaseOrderId },
      error: null
    };
  }

  const lines = await client
    .from("purchaseReturnOrderLine")
    .select("*, item(type)")
    .eq("purchaseReturnOrderId", purchaseReturnOrderId)
    .eq("companyId", companyId);
  if (lines.error) return { data: null, error: lines.error };
  if ((lines.data ?? []).length === 0) {
    return {
      data: null,
      error: { message: "Return order has no lines" } as PostgrestError
    };
  }

  const linkedPoLineIds = (lines.data ?? [])
    .map((l) => l.purchaseOrderLineId)
    .filter(Boolean) as string[];
  const poLines =
    linkedPoLineIds.length > 0
      ? await client
          .from("purchaseOrderLine")
          .select(
            "id, supplierUnitPrice, conversionFactor, purchaseUnitOfMeasureCode, inventoryUnitOfMeasureCode"
          )
          .in("id", linkedPoLineIds)
          .eq("companyId", companyId)
      : { data: [], error: null };
  if (poLines.error) return { data: null, error: poLines.error };
  const poLineById = new Map((poLines.data ?? []).map((l) => [l.id, l]));

  const supplierParts = await client
    .from("supplierPart")
    .select(
      "itemId, currencyCode, supplierUnitPrice, conversionFactor, supplierUnitOfMeasureCode"
    )
    .eq("supplierId", order.data.supplierId)
    .eq("companyId", companyId)
    .in(
      "itemId",
      (lines.data ?? []).map((l) => l.itemId)
    );
  if (supplierParts.error) {
    return { data: null, error: supplierParts.error };
  }
  const supplierPartByItem = new Map(
    (supplierParts.data ?? []).map((sp) => [sp.itemId, sp])
  );

  const purchaseOrder = await insertPurchaseOrder(client, {
    supplierId: order.data.supplierId,
    companyId,
    companyGroupId,
    createdBy: userId,
    currencyCode: order.data.currencyCode,
    locationId: order.data.locationId ?? undefined,
    supplierContactId: order.data.supplierContactId ?? undefined,
    supplierLocationId: order.data.supplierLocationId ?? undefined,
    defaultSupplierParty: true,
    supplierReference: order.data.purchaseReturnOrderId
  });
  if (purchaseOrder.error || !purchaseOrder.data) {
    return { data: null, error: purchaseOrder.error };
  }
  const purchaseOrderId = purchaseOrder.data.id;

  // A supplier part's price is in its own currency; the replacement order is
  // in the return's, so it converts at today's rate.
  const [company, exchangeRates] = await Promise.all([
    client
      .from("company")
      .select("baseCurrencyCode")
      .eq("id", companyId)
      .single(),
    client.rpc("get_exchange_rates", { p_company_id: companyId })
  ]);
  if (company.error || exchangeRates.error) {
    await deletePurchaseOrder(client, purchaseOrderId);
    return { data: null, error: company.error ?? exchangeRates.error };
  }
  const baseCurrencyCode = company.data.baseCurrencyCode;
  const exchangeRateByCurrency = new Map(
    exchangeRates.data.map((rate) => [rate.currencyCode, rate.rate])
  );
  const orderCurrency = {
    currencyCode: order.data.currencyCode ?? baseCurrencyCode,
    exchangeRate: purchaseOrder.data.exchangeRate
  };
  const supplierPartPrice = (
    supplierPart:
      | { currencyCode: string | null; supplierUnitPrice: number | null }
      | undefined
  ) =>
    supplierPartPriceInOrder(supplierPart, {
      baseCurrencyCode,
      exchangeRateByCurrency,
      order: orderCurrency
    });

  const replacementLines = (lines.data ?? []).map((line) => {
    const poLine = line.purchaseOrderLineId
      ? poLineById.get(line.purchaseOrderLineId)
      : null;
    const supplierPart = supplierPartByItem.get(line.itemId);
    const conversionFactor = Number(
      poLine?.conversionFactor ?? supplierPart?.conversionFactor ?? 1
    );
    // supplierUnitPrice is the supplier-currency figure; the PO line's
    // unitPrice generated column is base currency and would double-convert
    const unitPrice = Number(
      poLine?.supplierUnitPrice ??
        supplierPartPrice(supplierPart) ??
        Number(line.unitPrice) * conversionFactor
    );
    const purchaseQuantity =
      conversionFactor > 0
        ? Number(line.quantity) / conversionFactor
        : Number(line.quantity);

    return {
      purchaseOrderId,
      purchaseOrderLineType: purchaseOrderLineTypeForItem(line.item?.type),
      itemId: line.itemId,
      purchaseQuantity,
      supplierUnitPrice: unitPrice,
      exchangeRate: orderCurrency.exchangeRate,
      conversionFactor,
      purchaseUnitOfMeasureCode:
        poLine?.purchaseUnitOfMeasureCode ??
        supplierPart?.supplierUnitOfMeasureCode ??
        line.unitOfMeasureCode,
      inventoryUnitOfMeasureCode:
        poLine?.inventoryUnitOfMeasureCode ?? line.unitOfMeasureCode,
      companyId,
      createdBy: userId
    };
  });

  // Each line takes the supplier's tax, as a line added on the order does.
  const taxes = await newPurchaseOrderLineTaxes(client, {
    companyId,
    companyGroupId,
    purchaseOrderId,
    lines: replacementLines.map((line) => ({
      itemId: line.itemId,
      base: taxableBase(line.supplierUnitPrice, line.purchaseQuantity, 0)
    }))
  });
  if (taxes.error !== null) {
    await deletePurchaseOrder(client, purchaseOrderId);
    return { data: null, error: { message: taxes.error } as PostgrestError };
  }

  const insertLines = await client
    .from("purchaseOrderLine")
    .insert(
      replacementLines.map((line, index) => ({ ...line, ...taxes.data[index] }))
    );
  if (insertLines.error) {
    await deletePurchaseOrder(client, purchaseOrderId);
    return { data: null, error: insertLines.error };
  }

  const link = await requireAffected(
    system
      .from("purchaseReturnOrder")
      .update({
        replacementPurchaseOrderId: purchaseOrderId,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", purchaseReturnOrderId)
      .eq("companyId", companyId)
      .select("id")
  );
  if (link.error) return { data: null, error: link.error };

  return { data: { id: purchaseOrderId }, error: null };
}

/**
 * Create a presigned upload URL for a supplier interaction (purchase order/supplier
 * quote/RFQ) document. First step of the two-step upload flow: PUT the file bytes to
 * the returned `signedUrl`, then call `documents_insertUploadedDocument` with the
 * returned `path`, the document type as `sourceDocument`, and the document id as
 * `sourceDocumentId`. The storage folder is scoped by `interactionId`.
 *       (packages/files/AGENTS.md): a non-browser caller mints a staged
 *       upload URL, then insertUploadedDocument converts and lands it.
 */
export async function createSupplierInteractionDocumentUploadUrl(
  client: SupabaseClient<Database>,
  args: { companyId: string; interactionId: string; name: string }
) {
  return createDocumentUploadUrl(client, {
    companyId: args.companyId,
    folder: "supplier-interaction",
    entityId: args.interactionId,
    name: args.name
  });
}

/**
 * Create a presigned upload URL for a supplier interaction LINE document. First step
 * of the two-step upload flow: PUT the file bytes to the returned `signedUrl`, then
 * call `documents_insertUploadedDocument` with the returned `path`, the line's
 * document type as `sourceDocument`, and the line id as `sourceDocumentId`.
 *       (packages/files/AGENTS.md): a non-browser caller mints a staged
 *       upload URL, then insertUploadedDocument converts and lands it.
 */
export async function createSupplierInteractionLineDocumentUploadUrl(
  client: SupabaseClient<Database>,
  args: { companyId: string; lineId: string; name: string }
) {
  return createDocumentUploadUrl(client, {
    companyId: args.companyId,
    folder: "supplier-interaction-line",
    entityId: args.lineId,
    name: args.name
  });
}

// ----------------------------------------------------------------------
// Leases (lessee, ASC 842).
// Lifecycle changes — activate, modify, terminate, purchase, cancel — go
// through the `post-lease` server function; invoices are drafted by
// `create-lease-invoices`. These are the plain reads and the Draft writes.
// ----------------------------------------------------------------------

/** A refusal shaped like a PostgREST error, so every caller's existing
 *  `result.error` handling (routes, MCP dispatch) reports it unchanged. */
function leaseRefusal(code: string, message: string) {
  return {
    data: null,
    error: new PostgrestError({ message, details: "", hint: "", code })
  };
}

export const LEASES_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getLeases(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & { search?: string | null }
) {
  let query = client
    .from("leases")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(
      searchFilter(["leaseId", "name", "supplierName"], args.search)
    );
  }

  query = setGenericQueryFilters(query, args, LEASES_PAGING);
  return query;
}

export async function getLease(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  return client
    .from("leases")
    .select("*")
    .eq("id", leaseId)
    .eq("companyId", companyId)
    .single();
}

/** `leaseId` (the readable LSE number) comes from the caller — the route
 *  draws it from the sequence. The leased assets are added, and their
 *  payment rows cut, by `saveDraftLeaseLine` (`purchasing.server.ts`).
 */
export async function insertLease(
  client: SupabaseClient<Database>,
  lease: Omit<z.infer<typeof leaseValidator>, "id"> & {
    leaseId: string;
    companyId: string;
    createdBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  return client
    .from("lease")
    .insert([
      {
        ...leaseTermColumns(lease),
        leaseId: lease.leaseId,
        companyId: lease.companyId,
        createdBy: lease.createdBy,
        customFields: lease.customFields
      }
    ])
    .select("id, leaseId")
    .single();
}

/** A lease's details — its name, notes, owner and notice date
 *  (`leaseDetailFields`) — which stay editable in every status: nothing was
 *  measured from them. A Draft's terms are saved with `updateDraftLease`
 *  (`purchasing.server.ts`), which cuts the payment rows again in the same
 *  transaction; an active lease's terms change only with Modify.
 */
export async function updateLeaseDetails(
  client: SupabaseClient<Database>,
  lease: {
    id: string;
    companyId: string;
    updatedBy: string;
    name?: string | null;
    description?: string | null;
    assignee?: string | null;
    /** `YYYY-MM-DD`; on or before the end date. */
    noticeDate?: string | null;
  }
) {
  const details = Object.fromEntries(
    leaseDetailFields
      .filter((field) => lease[field] !== undefined)
      .map((field) => [field, lease[field] || null])
  );
  if (Object.keys(details).length === 0) {
    return leaseRefusal("LEASE_NO_DETAILS", "Nothing to update");
  }
  const updated = await client
    .from("lease")
    .update({
      ...details,
      updatedBy: lease.updatedBy,
      updatedAt: datetime.timestamp()
    })
    .eq("id", lease.id)
    .eq("companyId", lease.companyId)
    .select("id")
    .maybeSingle();
  if (updated.error) return updated;
  if (!updated.data) return leaseRefusal("LEASE_NOT_FOUND", "Lease not found");
  return updated;
}

/** Only a Draft lease can be deleted; cancel an active one. */
export async function deleteLease(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  const deleted = await client
    .from("lease")
    .delete()
    .eq("id", leaseId)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .select("id");
  if (deleted.error) return deleted;
  if (deleted.data.length === 0) {
    return leaseRefusal(
      "LEASE_NOT_DRAFT",
      "No Draft lease was found to delete. Cancel or terminate an active lease instead."
    );
  }
  return deleted;
}

/** The lease's assets in their order. */
export async function getLeaseLines(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  return fetchAllRecords(() =>
    client
      .from("leaseLine")
      .select("*, fixedAsset(item(thumbnailPath))")
      .eq("leaseId", leaseId)
      .eq("companyId", companyId)
      .order("sortOrder")
      .order("createdAt")
      .order("id")
  );
}

/** Every payment row of every asset: a long lease of many assets runs past
 *  PostgREST's 1,000-row page. */
export async function getLeasePayments(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  return fetchAllRecords(() =>
    client
      .from("leasePayment")
      .select("*")
      .eq("leaseId", leaseId)
      .eq("companyId", companyId)
      .order("dueDate")
      .order("paymentType")
      .order("leaseLineId")
      .order("id")
  );
}

/** The lease when it is a Draft, else why it cannot change. */
async function requireDraftLease(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string,
  what = "A payment row"
) {
  const lease = await client
    .from("lease")
    .select("status, invoiceFromDate")
    .eq("id", leaseId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (lease.error) return { lease: null, refusal: lease.error.message };
  if (!lease.data) return { lease: null, refusal: "Lease not found" };
  if (lease.data.status !== "Draft") {
    return {
      lease: null,
      refusal: `${what} changes only while the lease is Draft; modify an active lease instead`
    };
  }
  return { lease: lease.data, refusal: null };
}

/** Removes an asset, and its payment rows with it, from a Draft lease. */
export async function deleteLeaseLine(
  client: SupabaseClient<Database>,
  args: { leaseId: string; leaseLineId: string; companyId: string }
) {
  const { refusal } = await requireDraftLease(
    client,
    args.leaseId,
    args.companyId,
    "An asset"
  );
  if (refusal) return leaseRefusal("LEASE_NOT_DRAFT", refusal);
  const deleted = await client
    .from("leaseLine")
    .delete()
    .eq("id", args.leaseLineId)
    .eq("leaseId", args.leaseId)
    .eq("companyId", args.companyId)
    .select("id");
  if (deleted.error) return deleted;
  if (deleted.data.length === 0) {
    return leaseRefusal("LEASE_LINE_NOT_FOUND", "Asset not found");
  }
  return deleted;
}

/** Add or change one payment row of a Draft lease's asset (a rent holiday,
 *  an irregular step). A row due before the lease's invoice-from date was
 *  paid outside Carbon and is Skipped. */
export async function upsertLeasePayment(
  client: SupabaseClient<Database>,
  payment: Omit<z.infer<typeof leasePaymentValidator>, "paymentType"> & {
    paymentType?: z.infer<typeof leasePaymentValidator>["paymentType"];
    companyId: string;
    userId: string;
  }
) {
  const { lease, refusal } = await requireDraftLease(
    client,
    payment.leaseId,
    payment.companyId
  );
  if (refusal || !lease) {
    return leaseRefusal("LEASE_NOT_DRAFT", refusal ?? "Lease not found");
  }
  const line = await client
    .from("leaseLine")
    .select("id")
    .eq("id", payment.leaseLineId)
    .eq("leaseId", payment.leaseId)
    .eq("companyId", payment.companyId)
    .maybeSingle();
  if (line.error) return line;
  if (!line.data) {
    return leaseRefusal("LEASE_LINE_NOT_FOUND", "Asset not found");
  }

  const row = {
    leaseId: payment.leaseId,
    leaseLineId: payment.leaseLineId,
    paymentType: payment.paymentType,
    periodStart: payment.periodStart,
    periodEnd: payment.periodEnd,
    dueDate: payment.dueDate,
    amount: payment.amount,
    status:
      payment.dueDate < lease.invoiceFromDate
        ? ("Skipped" as const)
        : ("Pending" as const)
  };
  if (payment.id) {
    return client
      .from("leasePayment")
      .update({
        ...row,
        updatedBy: payment.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", payment.id)
      .eq("leaseId", payment.leaseId)
      .eq("companyId", payment.companyId)
      .select("id")
      .single();
  }
  return client
    .from("leasePayment")
    .insert([
      { ...row, companyId: payment.companyId, createdBy: payment.userId }
    ])
    .select("id")
    .single();
}

export async function deleteLeasePayment(
  client: SupabaseClient<Database>,
  args: { leaseId: string; paymentId: string; companyId: string }
) {
  const { refusal } = await requireDraftLease(
    client,
    args.leaseId,
    args.companyId
  );
  if (refusal) return leaseRefusal("LEASE_NOT_DRAFT", refusal);
  const deleted = await client
    .from("leasePayment")
    .delete()
    .eq("id", args.paymentId)
    .eq("leaseId", args.leaseId)
    .eq("companyId", args.companyId)
    .select("id");
  if (deleted.error) return deleted;
  if (deleted.data.length === 0) {
    return leaseRefusal("LEASE_PAYMENT_NOT_FOUND", "Payment not found");
  }
  return deleted;
}

/** The monthly schedule of every asset, each line with whether its lease run
 *  rows have posted: a long lease of many assets runs past PostgREST's
 *  1,000-row page. */
export async function getLeaseSchedule(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  return fetchAllRecords(() =>
    client
      .from("leaseScheduleLine")
      .select(
        "*, rows:revenueRecognitionSchedule!revenueRecognitionSchedule_leaseScheduleLine_fkey(id, type, status, journalId)"
      )
      .eq("leaseId", leaseId)
      .eq("companyId", companyId)
      .order("periodDate")
      .order("id")
  );
}

export async function getLeaseEvents(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  return fetchAllRecords(() =>
    client
      .from("leaseEvent")
      .select("*")
      .eq("leaseId", leaseId)
      .eq("companyId", companyId)
      .order("effectiveDate", { ascending: false })
      .order("id")
  );
}

/** The purchase invoices that bill the lease, and the journals that name it. */
export async function getLeaseRelatedDocuments(
  client: SupabaseClient<Database>,
  leaseId: string,
  companyId: string
) {
  // Plain id reads, then one read per document table: the embedded selects
  // trip TS2589 on these busy tables.
  // Paged: every lease run month adds journal lines.
  const [invoiceLines, journalLines] = await Promise.all([
    fetchAllRecords(() =>
      client
        .from("purchaseInvoiceLine")
        .select("id, invoiceId")
        .eq("leaseId", leaseId)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllRecords(() =>
      client
        .from("journalLine")
        .select("id, journalId")
        .eq("documentType", "Lease")
        .eq("documentId", leaseId)
        .eq("companyId", companyId)
        .order("id")
    )
  ]);
  if (invoiceLines.error) return { data: null, error: invoiceLines.error };
  if (journalLines.error) return { data: null, error: journalLines.error };

  const invoiceIds = [
    ...new Set((invoiceLines.data ?? []).map((line) => line.invoiceId))
  ];
  const journalIds = [
    ...new Set((journalLines.data ?? []).map((line) => line.journalId))
  ];
  // In groups of ids, so each `.in()` fits in the request URL.
  const [invoices, journals] = await Promise.all([
    fetchAllByIds(invoiceIds, (batch) =>
      // The view, not the table: Paid and Overdue exist only in the view.
      client
        .from("purchaseInvoices")
        .select("id, invoiceId, status, dateIssued")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    ),
    fetchAllByIds(journalIds, (batch) =>
      client
        .from("journal")
        .select("id, journalEntryId, postingDate, status, sourceType")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    )
  ]);
  if (invoices.error) return { data: null, error: invoices.error };
  if (journals.error) return { data: null, error: journals.error };

  return {
    data: {
      // Newest first. ISO dates sort as strings.
      purchaseInvoices: (
        invoices.data as Pick<
          Database["public"]["Tables"]["purchaseInvoice"]["Row"],
          "id" | "invoiceId" | "status" | "dateIssued"
        >[]
      ).sort((a, b) => (b.dateIssued ?? "").localeCompare(a.dateIssued ?? "")),
      journals: journals.data.sort((a, b) =>
        b.postingDate.localeCompare(a.postingDate)
      )
    },
    error: null
  };
}
/**
 * Server-only purchasing helpers: the lease writes that need a Kysely
 * transaction. Lives in a `.server.ts`, not the barrel-exported
 * `purchasing.service.ts`, because the module barrel is bundled for the
 * browser.
 */

export type Trx = Transaction<KyselyDatabase>;

/** A Draft lease, locked for the rest of the transaction. Throws when it is
 *  missing or no longer a Draft: its rows were cut and measured at
 *  activation, and change only with Modify. */
async function lockDraftLease(
  trx: Trx,
  args: { leaseId: string; companyId: string; what: string }
) {
  const lease = await trx
    .selectFrom("lease")
    .select([
      "status",
      "currencyCode",
      "paymentFrequency",
      "paymentTiming",
      "annualEscalationPercent",
      sql<string>`"commencementDate"::text`.as("commencementDate"),
      sql<string | null>`"endDate"::text`.as("endDate"),
      sql<string>`"invoiceFromDate"::text`.as("invoiceFromDate")
    ])
    .where("id", "=", args.leaseId)
    .where("companyId", "=", args.companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!lease) throw new Error("Lease not found");
  if (lease.status !== "Draft") {
    throw new Error(
      `${args.what} changes only while the lease is Draft; modify an active lease instead`
    );
  }
  return lease;
}

/** Replaces the payment rows of a locked Draft lease's assets (one asset with
 *  `leaseLineId`) with the ones its terms cut (`cutLeasePaymentRows`). An
 *  asset with no payment has no rows. An open-ended lease is cut through one
 *  period past today (`openEndedLeaseHorizon`); the daily job rolls it
 *  forward from there. */
async function cutDraftLeasePayments(
  trx: Trx,
  args: {
    lease: Awaited<ReturnType<typeof lockDraftLease>>;
    leaseId: string;
    leaseLineId?: string;
    companyId: string;
    userId: string;
  }
): Promise<number> {
  const { lease, leaseId, companyId, userId } = args;
  let linesQuery = trx
    .selectFrom("leaseLine")
    .select([
      "id",
      "paymentAmount",
      "purchaseOptionAmount",
      "purchaseOptionReasonablyCertain"
    ])
    .where("leaseId", "=", leaseId)
    .where("companyId", "=", companyId);
  if (args.leaseLineId) {
    linesQuery = linesQuery.where("id", "=", args.leaseLineId);
  }
  const lines = await linesQuery.execute();
  if (args.leaseLineId && lines.length === 0) {
    throw new Error("Asset not found");
  }
  if (lines.length === 0) return 0;

  const currency = await trx
    .selectFrom("currency")
    .innerJoin("company", "company.companyGroupId", "currency.companyGroupId")
    .select("currency.decimalPlaces")
    .where("company.id", "=", companyId)
    .where("currency.code", "=", lease.currencyCode)
    .executeTakeFirst();
  if (!currency) {
    throw new Error(`Currency ${lease.currencyCode} is not set up`);
  }
  const through = lease.endDate
    ? undefined
    : openEndedLeaseHorizon(
        lease.commencementDate,
        datetime.today(await getCompanyTimeZone(trx, companyId)).toString(),
        lease.paymentFrequency
      );

  const rows = lines
    .filter((line) => line.paymentAmount > 0)
    .flatMap(
      (line) =>
        cutLeasePaymentRows({
          lease,
          asset: line,
          decimals: currency.decimalPlaces,
          through
        }).rows
    );

  await trx
    .deleteFrom("leasePayment")
    .where("leaseId", "=", leaseId)
    .where("companyId", "=", companyId)
    .where(
      "leaseLineId",
      "in",
      lines.map((line) => line.id)
    )
    .execute();
  if (rows.length > 0) {
    await trx
      .insertInto("leasePayment")
      .values(
        rows.map((row) => ({ ...row, leaseId, companyId, createdBy: userId }))
      )
      .execute();
  }
  return rows.length;
}

/** Whether any of `fields` differs between a saved row and its new values. */
function changed(
  saved: Record<string, unknown>,
  next: Record<string, unknown>,
  fields: readonly string[]
): boolean {
  return fields.some(
    (field) =>
      next[field] !== undefined &&
      String(saved[field] ?? "") !== String(next[field] ?? "")
  );
}

/**
 * Cuts a Draft lease's payment rows again from its terms, one set per asset
 * at the asset's payment amount, replacing the rows (and any edits to them)
 * in one transaction. Pass `leaseLineId` to cut one asset's rows only. A row
 * due before the lease's `invoiceFromDate` was paid outside Carbon and is
 * created `Skipped`, so the daily job never invoices it. A purchase option row
 * is added only when it is reasonably certain (it is then part of the lease
 * liability).
 */
export async function regenerateLeasePayments(
  db: Kysely<KyselyDatabase>,
  args: {
    leaseId: string;
    leaseLineId?: string;
    companyId: string;
    userId: string;
  }
): Promise<{ count: number }> {
  return db.transaction().execute(async (trx) => {
    const lease = await lockDraftLease(trx, {
      leaseId: args.leaseId,
      companyId: args.companyId,
      what: "A payment row"
    });
    return { count: await cutDraftLeasePayments(trx, { ...args, lease }) };
  });
}

/**
 * Saves a Draft lease's terms and, when a term the payment rows are cut from
 * changed (`leasePaymentTermFields`), cuts every asset's rows again — one
 * transaction, so the rows never describe terms the lease no longer has. An
 * invoice-from date that still equals the commencement follows a new one
 * (`resolveLeaseDates`). `customFields` replaces the stored set; leave it out
 * to keep it.
 */
export async function updateDraftLease(
  db: Kysely<KyselyDatabase>,
  args: {
    leaseId: string;
    companyId: string;
    userId: string;
    terms: Omit<z.infer<typeof leaseValidator>, "id" | "leaseId">;
    customFields?: NonNullable<Json>;
  }
): Promise<{ paymentsCut: boolean }> {
  const { leaseId, companyId, userId } = args;
  return db.transaction().execute(async (trx) => {
    const saved = await lockDraftLease(trx, {
      leaseId,
      companyId,
      what: "A lease's terms"
    });
    const columns = leaseTermColumns(args.terms, saved);
    await trx
      .updateTable("lease")
      .set({
        ...columns,
        ...(args.customFields !== undefined
          ? { customFields: JSON.stringify(args.customFields) }
          : {}),
        updatedBy: userId,
        updatedAt: sql`now()`
      })
      .where("id", "=", leaseId)
      .where("companyId", "=", companyId)
      .execute();

    if (!changed(saved, columns, leasePaymentTermFields)) {
      return { paymentsCut: false };
    }
    await cutDraftLeasePayments(trx, {
      lease: { ...saved, ...columns },
      leaseId,
      companyId,
      userId
    });
    return { paymentsCut: true };
  });
}

/**
 * Adds an asset to a Draft lease (no `leaseLineId`) or changes one, and cuts
 * its payment rows again when it is new or a field they are cut from changed
 * (`leaseLinePaymentFields`) — one transaction. Only the asset's own fields
 * are written (`leaseLineColumns`), never its status, classification or
 * measurement.
 */
export async function saveDraftLeaseLine(
  db: Kysely<KyselyDatabase>,
  args: {
    leaseId: string;
    leaseLineId?: string;
    companyId: string;
    userId: string;
    line: Omit<z.infer<typeof leaseLineValidator>, "id" | "leaseId">;
  }
): Promise<{ id: string; paymentsCut: boolean }> {
  const { leaseId, companyId, userId } = args;
  return db.transaction().execute(async (trx) => {
    const lease = await lockDraftLease(trx, {
      leaseId,
      companyId,
      what: "A leased asset"
    });
    const columns = leaseLineColumns(args.line);

    let id: string;
    let recut: boolean;
    if (args.leaseLineId) {
      const saved = await trx
        .selectFrom("leaseLine")
        .select([...leaseLinePaymentFields])
        .where("id", "=", args.leaseLineId)
        .where("leaseId", "=", leaseId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!saved) throw new Error("Asset not found");
      await trx
        .updateTable("leaseLine")
        .set({ ...columns, updatedBy: userId, updatedAt: sql`now()` })
        .where("id", "=", args.leaseLineId)
        .where("leaseId", "=", leaseId)
        .where("companyId", "=", companyId)
        .execute();
      id = args.leaseLineId;
      recut = changed(saved, columns, leaseLinePaymentFields);
    } else {
      const last = await trx
        .selectFrom("leaseLine")
        .select((eb) => eb.fn.max("sortOrder").as("sortOrder"))
        .where("leaseId", "=", leaseId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      const inserted = await trx
        .insertInto("leaseLine")
        .values({
          ...columns,
          leaseId,
          sortOrder: Number(last?.sortOrder ?? 0) + 1,
          companyId,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      id = inserted.id;
      recut = true;
    }

    if (recut) {
      await cutDraftLeasePayments(trx, {
        lease,
        leaseId,
        leaseLineId: id,
        companyId,
        userId
      });
    }
    return { id, paymentsCut: recut };
  });
}

/** Returns the lease payment rows billed by these purchase invoice lines to
 *  Pending, so the next invoice run bills them again, stamped with who did
 *  it. The `purchaseInvoiceLine_release_lease_payment` trigger releases a
 *  row on ANY delete of its line (it cannot know the user); this runs first,
 *  so the trigger then finds nothing left to release. */
async function releaseLeasePayments(
  trx: Trx,
  args: { companyId: string; purchaseInvoiceLineIds: string[]; userId: string }
): Promise<void> {
  const { companyId, purchaseInvoiceLineIds, userId } = args;
  if (purchaseInvoiceLineIds.length === 0) return;
  await trx
    .updateTable("leasePayment")
    .set({
      status: "Pending",
      purchaseInvoiceLineId: null,
      updatedBy: userId,
      updatedAt: sql`now()`
    })
    .where("companyId", "=", companyId)
    .where("purchaseInvoiceLineId", "in", purchaseInvoiceLineIds)
    .where("status", "in", leasePaymentStatus.from("Pending"))
    .execute();
}

/**
 * Deletes a Draft purchase invoice and, in the same transaction, returns the
 * lease payment rows it billed to Pending (see `releaseLeasePayments`).
 * Checked here under a row lock, because releasing a POSTED invoice's rows
 * would bill them twice. Throws on a missing or non-Draft invoice.
 *
 * `voided` is the Admin force delete: it also deletes a Voided invoice (the
 * void already returned its lease rows), inside the caller's transaction,
 * which has set `app.force_delete` so the database's Draft-only guard steps
 * aside.
 */
export async function deletePurchaseInvoiceReleasingLeases(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    invoiceId: string;
    userId: string;
    voided?: boolean;
  }
): Promise<void> {
  const { companyId, invoiceId, userId } = args;
  await withTransaction(db, async (trx) => {
    const invoice = await trx
      .selectFrom("purchaseInvoice")
      .select(["id", "status"])
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!invoice) throw new Error("Purchase invoice not found");
    if (
      invoice.status !== "Draft" &&
      !(args.voided && invoice.status === "Voided")
    ) {
      throw new Error(
        `Cannot delete purchase invoice with status "${invoice.status}". Only Draft invoices can be deleted.`
      );
    }

    const lines = await trx
      .selectFrom("purchaseInvoiceLine")
      .select("id")
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", companyId)
      .where("leasePaymentId", "is not", null)
      .execute();
    await releaseLeasePayments(trx, {
      companyId,
      purchaseInvoiceLineIds: lines.map((line) => line.id),
      userId
    });

    await trx
      .deleteFrom("purchaseInvoice")
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .execute();
  });
}

/** One line of a Draft purchase invoice, returning the lease payment row it
 *  billed to Pending (see `deletePurchaseInvoiceReleasingLeases`). The line
 *  must belong to `invoiceId` and that invoice must be Draft — checked here,
 *  under a row lock. Throws otherwise. */
export async function deletePurchaseInvoiceLineReleasingLeases(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    invoiceId: string;
    purchaseInvoiceLineId: string;
    userId: string;
  }
): Promise<void> {
  const { companyId, invoiceId, purchaseInvoiceLineId, userId } = args;
  await db.transaction().execute(async (trx) => {
    const line = await trx
      .selectFrom("purchaseInvoiceLine")
      .innerJoin("purchaseInvoice", (join) =>
        join
          .onRef("purchaseInvoice.id", "=", "purchaseInvoiceLine.invoiceId")
          .onRef(
            "purchaseInvoice.companyId",
            "=",
            "purchaseInvoiceLine.companyId"
          )
      )
      .select([
        "purchaseInvoiceLine.invoiceId as invoiceId",
        "purchaseInvoice.status as status"
      ])
      .where("purchaseInvoiceLine.id", "=", purchaseInvoiceLineId)
      .where("purchaseInvoiceLine.companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!line || line.invoiceId !== invoiceId) {
      throw new Error("Purchase invoice line not found on this invoice");
    }
    if (line.status !== "Draft") {
      throw new Error(
        `Cannot delete a line of a purchase invoice with status "${line.status}". Only Draft invoices can be edited.`
      );
    }

    await releaseLeasePayments(trx, {
      companyId,
      purchaseInvoiceLineIds: [purchaseInvoiceLineId],
      userId
    });
    await trx
      .deleteFrom("purchaseInvoiceLine")
      .where("id", "=", purchaseInvoiceLineId)
      .where("companyId", "=", companyId)
      .execute();
  });
}

/** The date a lease that commenced before the accounting cutover opens on, as
 *  `post-lease` activate resolves it (`resolveAccountingPeriod`,
 *  "historical-with-shift"): the cutover, or the first day of the first open
 *  period after it when the cutover's period is locked or closed. Read only —
 *  activation is what locks or opens the period — so the Draft's Skipped
 *  payment check (`skippedPaymentBlockers`) matches activation. */
export async function leaseOpeningAsOf(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; cutoverDate: string }
): Promise<string> {
  const { companyId, cutoverDate } = args;
  const period = await db
    .selectFrom("accountingPeriod")
    .select(["closeStatus", "closedAt"])
    .where("companyId", "=", companyId)
    .where("startDate", "<=", cutoverDate)
    .where("endDate", ">=", cutoverDate)
    .orderBy("startDate")
    .orderBy("id")
    .executeTakeFirst();
  const closed =
    period &&
    (period.closeStatus === "Locked" ||
      period.closeStatus === "Closed" ||
      period.closedAt !== null);
  if (!closed) return cutoverDate;
  const next = await db
    .selectFrom("accountingPeriod")
    .select(sql<string>`"startDate"::text`.as("startDate"))
    .where("companyId", "=", companyId)
    .where("startDate", ">", cutoverDate)
    .where("closeStatus", "=", "Open")
    .where("closedAt", "is", null)
    .orderBy("startDate")
    .orderBy("id")
    .executeTakeFirst();
  // With no open period after it, activation refuses; the cutover stands.
  return next?.startDate ?? cutoverDate;
}

/** The lease page's "Invoice": drafts the purchase invoices the lease has
 *  due, exactly as the daily job would — the `create-lease-invoices` server
 *  function. */
export async function generateLeaseInvoicesNow(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    /** `YYYY-MM-DD` in the company's timezone. */
    asOf: string;
    leaseId: string;
  }
): Promise<{ invoices: DraftedLeaseInvoice[]; invoiceIds: string[] }> {
  const { companyId, userId, asOf, leaseId } = args;
  const { invoices, invoiceIds, failures } = await invokePostingOrThrow(
    { db, companyId, userId },
    "create-lease-invoices",
    { asOf, leaseId },
    createLeaseInvoices
  );
  // One lease is billed here, so its failure is the action's failure.
  if (failures.length > 0) {
    throw new Error(failures.map((f) => f.error).join("; "));
  }
  return { invoices, invoiceIds };
}

/** Where a Draft lease is worked on: its setup wizard, for someone who can
 *  edit it. Null for any other lease, or a viewer, who sees the lease page —
 *  as `draftRentalAgreementSetupPath`. */
export async function draftLeaseSetupPath(
  client: SupabaseClient<Database>,
  args: { companyId: string; permissions: ExpandedClaims; id: string }
): Promise<string | null> {
  const { companyId, permissions, id } = args;
  const lease = await client
    .from("lease")
    .select("status")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  if (lease.error || lease.data?.status !== "Draft") return null;
  if (!holdsGate(permissions, Permissions.Purchasing.Leases.Edit, companyId)) {
    return null;
  }
  return path.to.leaseSetup(id, "assets");
}

/**
 * A supplier interaction's files without the PDFs finalize stored for its
 * purchase orders. Every order converted from one supplier quote shares the
 * interaction's folder, so attaching the whole listing sent a supplier the
 * other orders' PDFs and every earlier copy of the order's own. Throws when
 * the orders cannot be read, rather than let those PDFs through.
 */
export async function withoutStoredPurchaseOrderPdfs<
  T extends { name: string }
>(
  client: SupabaseClient<Database>,
  companyId: string,
  interactionId: string,
  docs: T[]
): Promise<T[]> {
  if (docs.length === 0) return docs;
  // Paged: a page missing would let that order's PDF through.
  const orders = await fetchAllFromTable<{
    id: string;
    purchaseOrderId: string;
  }>(client, "purchaseOrder", "id, purchaseOrderId", (query) =>
    query
      .eq("companyId", companyId)
      .eq("supplierInteractionId", interactionId)
      .order("id")
  );
  if (orders.error) {
    logger.error("Failed to read the supplier interaction's purchase orders", {
      companyId,
      interactionId,
      error: orders.error
    });
    throw new Error(
      "Failed to read the supplier interaction's purchase orders"
    );
  }
  const purchaseOrderIds = orders.data.flatMap((order) =>
    order.purchaseOrderId ? [order.purchaseOrderId] : []
  );
  return docs.filter((doc) => !isStoredDocumentPdf(doc.name, purchaseOrderIds));
}

/** Signed links to a supplier interaction's documents, for an email. A file
 *  that cannot be signed is logged and left out. With
 *  `withoutPurchaseOrderPdfs`, the PDFs finalize stored for the interaction's
 *  purchase orders are left out too (`withoutStoredPurchaseOrderPdfs`). */
export async function interactionAttachments(
  client: SupabaseClient<Database>,
  companyId: string,
  interactionId: string,
  {
    withoutPurchaseOrderPdfs = false
  }: { withoutPurchaseOrderPdfs?: boolean } = {}
): Promise<{ filename: string; path: string; size?: number }[]> {
  const listed = await getSupplierInteractionDocuments(
    client,
    companyId,
    interactionId
  );
  const docs = withoutPurchaseOrderPdfs
    ? await withoutStoredPurchaseOrderPdfs(
        client,
        companyId,
        interactionId,
        listed
      )
    : listed;
  return signedAttachments(
    client,
    companyId,
    docs.map((doc) => ({
      filename: doc.name,
      path: `${companyId}/supplier-interaction/${interactionId}/${doc.name}`,
      size: doc.metadata?.size as number | undefined
    }))
  );
}

export async function signedAttachments(
  client: SupabaseClient<Database>,
  companyId: string,
  files: { filename: string; path: string; size?: number }[]
): Promise<{ filename: string; path: string; size?: number }[]> {
  const signed = await async.map(files, async (file) => {
    const { data, error } = await storage(client)
      .company(companyId)
      .createSignedUrl(file.path, EMAIL_ATTACHMENT_URL_SECONDS);
    if (!data) {
      logger.error("Failed to create signed URL for attachment", {
        storagePath: file.path,
        error
      });
      return null;
    }
    return { filename: file.filename, path: data.signedUrl, size: file.size };
  });
  return signed.flatMap((file) => (file ? [file] : []));
}

/** A file a supplier gets with an item: its model, or a file on its Files tab. */
export type ItemSupplierFile = {
  itemId: string;
  filename: string;
  bucket: string;
  path: string;
  size: number;
};

/**
 * The original CAD file of each item's model, found where the model's Download button
 * finds it: `originalPath`, else a `modelPath` that is still the uploaded file,
 * in the company bucket or in temp-staging before compaction settles. A model
 * with no original, or only a compressed `.zst` raw no CAD tool opens, is left
 * out.
 */
export async function getItemModelFiles(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string,
  itemIds: string[]
): Promise<ItemSupplierFile[]> {
  if (itemIds.length === 0) return [];
  const items = await client
    .from("item")
    .select("id, modelUploadId")
    .in("id", itemIds)
    .eq("companyId", companyId);
  const modelByItem = new Map(
    (items.data ?? []).map((item) => [item.id, item.modelUploadId])
  );
  const modelIds = [
    ...new Set(
      itemIds.flatMap((id) => {
        const modelId = modelByItem.get(id);
        return modelId ? [modelId] : [];
      })
    )
  ];
  if (items.error || modelIds.length === 0) {
    if (items.error) {
      logger.error("Failed to read items for model attachments", {
        companyId,
        error: items.error
      });
    }
    return [];
  }
  const models = await client
    .from("modelUpload")
    .select("id, name, size, modelPath, originalPath")
    .in("id", modelIds)
    .eq("companyId", companyId);
  if (models.error) {
    logger.error("Failed to read models for attachments", {
      companyId,
      error: models.error
    });
    return [];
  }

  const candidates = models.data.flatMap((model) => {
    const path =
      model.originalPath ??
      (model.modelPath && isModelRawDownloadable(model.modelPath)
        ? model.modelPath
        : null);
    if (!path || getFileExtension(path) === "zst") return [];
    return [{ model, path }];
  });
  const buckets = await findStorageObjectBuckets(db, {
    names: candidates.map((candidate) => candidate.path),
    buckets: [getCompanyPrivateBucket(companyId), TEMP_STAGING_BUCKET]
  });

  const byId = new Map(
    candidates.flatMap(({ model, path }) => {
      const bucket = buckets.get(path);
      if (!bucket) return [];
      const extension = getFileExtension(path);
      const name = model.name || model.id;
      const filename = name.toLowerCase().endsWith(`.${extension}`)
        ? name
        : `${name}.${extension}`;
      return [
        [
          model.id,
          {
            filename,
            bucket,
            path,
            size: model.size ?? Number.POSITIVE_INFINITY
          }
        ]
      ] as const;
    })
  );
  return itemIds.flatMap((itemId) => {
    const modelId = modelByItem.get(itemId);
    const file = modelId ? byId.get(modelId) : undefined;
    return file ? [{ itemId, ...file }] : [];
  });
}

/**
 * Every file a supplier gets with each item, in item order: the model's
 * original CAD file (`getItemModelFiles`), then each file on the item's Files
 * tab (`${companyId}/parts/${itemId}`: drawings, other models, specs). With
 * `onlyPaths`, just those of them (`orderItemSupplierFiles`).
 */
export async function getItemSupplierFiles(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  companyId: string,
  itemIds: string[],
  onlyPaths?: string[]
): Promise<ItemSupplierFile[]> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return [];
  const bucket = getCompanyPrivateBucket(companyId);
  const folderOf = (itemId: string) => `${companyId}/parts/${itemId}`;
  const [models, partFiles] = await Promise.all([
    getItemModelFiles(client, db, companyId, ids),
    listStorageObjects(db, { bucket, folders: ids.map(folderOf) })
  ]);
  const itemByFolder = new Map(ids.map((id) => [folderOf(id), id]));
  return orderItemSupplierFiles(
    ids,
    [
      ...models,
      ...partFiles.flatMap((file) => {
        const itemId = itemByFolder.get(file.folder);
        return itemId
          ? [
              {
                itemId,
                filename: file.name,
                bucket,
                path: file.path,
                // Unknown size: sent as a link, never attached blind.
                size: file.size ?? Number.POSITIVE_INFINITY
              }
            ]
          : [];
      })
    ],
    onlyPaths
  );
}

/**
 * The item files of a supplier email: attached in order while the email stays
 * under the attachment limit (`documentBytes` already used by its documents),
 * the rest as links in the body. Each file is signed once for 7 days, so an
 * attachment still opens when the send job runs late or retries. A file that
 * cannot be signed is named, so the supplier knows to ask for it. A file two
 * lines share is sent once.
 */
export async function supplierFileEmailParts(
  client: SupabaseClient<Database>,
  companyId: string,
  files: ItemSupplierFile[],
  documentBytes: number
): Promise<{
  attachments: { filename: string; path: string }[];
  html: string;
  text: string;
}> {
  const unique = [
    ...new Map(
      files.map((file) => [`${file.bucket}/${file.path}`, file])
    ).values()
  ];
  const signed = await async.map(unique, async (file) => ({
    ...file,
    url: await signItemFile(
      client,
      companyId,
      file,
      EMAIL_ATTACHMENT_URL_SECONDS
    )
  }));
  const missing = signed.flatMap((file) => (file.url ? [] : [file.filename]));
  const split = splitRfqFileAttachments(
    signed.flatMap((file) => (file.url ? [{ ...file, url: file.url }] : [])),
    PO_EMAIL_ATTACHMENT_LIMIT_MB * 1024 * 1024 - documentBytes
  );
  const links = split.link;

  const linksHtml = links.length
    ? `<br><br>Files too large to attach (links valid for 7 days):<br>${links
        .map(
          (link) =>
            `<a href="${escapeHTMLChars(link.url)}">${escapeHTMLChars(link.filename)}</a>`
        )
        .join("<br>")}`
    : "";
  const linksText = links.length
    ? `\n\nFiles too large to attach (links valid for 7 days):\n${links
        .map((link) => `${link.filename}: ${link.url}`)
        .join("\n")}`
    : "";
  const missingHtml = missing.length
    ? `<br><br>These files could not be included; reply to ask for them: ${missing
        .map(escapeHTMLChars)
        .join(", ")}`
    : "";
  const missingText = missing.length
    ? `\n\nThese files could not be included; reply to ask for them: ${missing.join(", ")}`
    : "";

  return {
    attachments: split.attach.map((file) => ({
      filename: file.filename,
      path: file.url
    })),
    html: linksHtml + missingHtml,
    text: linksText + missingText
  };
}

/** A signed link to a file `getItemSupplierFiles` found, valid `seconds`. */
export async function signItemFile(
  client: SupabaseClient<Database>,
  companyId: string,
  file: { bucket: string; path: string },
  seconds: number,
  // A file name: the link downloads under it instead of opening inline (a
  // cross-origin <a download> is ignored).
  download?: string
): Promise<string | null> {
  const bucket =
    file.bucket === TEMP_STAGING_BUCKET
      ? storage(client).from(TEMP_STAGING_BUCKET)
      : storage(client).company(companyId);
  const { data, error } = await bucket.createSignedUrl(file.path, seconds);
  if (!data) {
    logger.error("Failed to sign an item file", {
      companyId,
      storagePath: file.path,
      error
    });
    return null;
  }
  if (!download) return data.signedUrl;
  // Set here, not through createSignedUrl's `download` option: that encodes
  // the name twice, so `A+B.pdf` would download as `A%2BB.pdf`.
  const url = new URL(data.signedUrl);
  url.searchParams.set("download", download);
  return url.toString();
}

/** The statuses of records an edit is about to touch, for a lock check. */
export async function statusesOf(
  ctx: ServiceContext,
  table:
    | "purchaseOrder"
    | "purchaseReturnOrder"
    | "purchasingRfq"
    | "supplierQuote",
  ids: string[]
): Promise<(string | null)[] | ServiceError> {
  const rows = await ctx.asCaller.supabase
    .from(table as "purchaseOrder")
    .select("status")
    .in("id", ids)
    .eq("companyId", ctx.company.id);
  if (rows.error) {
    return new InternalError({
      message: "Failed to read the records",
      cause: rows.error
    });
  }
  return rows.data.map((row) => row.status);
}

/**
 * Why a delivery write may not change the order's promised date, or null.
 * A changed promised date follows the properties panel's rule: fixed once
 * the order is fully received. A write that leaves the date out, or re-sends
 * the stored one, changes nothing.
 */
export async function purchaseOrderPromisedDateChangeRefusal(
  ctx: ServiceContext,
  purchaseOrderId: string,
  receiptPromisedDate: string | undefined
): Promise<ServiceError | null> {
  if (receiptPromisedDate === undefined) return null;
  const [statuses, stored] = await Promise.all([
    statusesOf(ctx, "purchaseOrder", [purchaseOrderId]),
    ctx.asCaller.supabase
      .from("purchaseOrderDelivery")
      .select("receiptPromisedDate")
      .eq("id", purchaseOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle()
  ]);
  if (isServiceError(statuses)) return statuses;
  if (stored.error) {
    return new InternalError({
      message: "Failed to read the purchase order delivery",
      cause: stored.error
    });
  }
  if (
    (stored.data?.receiptPromisedDate ?? null) === (receiptPromisedDate || null)
  ) {
    return null;
  }
  const refusal = statuses
    .map(purchaseOrderPromisedDateRefusal)
    .find((message) => message !== null);
  return refusal ? new RuleError({ message: refusal }) : null;
}

/**
 * The quote's share link: the existing one, or a new one, saved on the quote.
 * The link expires with the quote.
 */
export async function supplierQuoteLink(
  ctx: ServiceContext,
  quote: {
    id: string;
    externalLinkId: string | null;
    supplierId: string | null;
    expirationDate: string | null;
  }
): Promise<string | ServiceError> {
  const client = ctx.asSystem.supabase;
  const link = await upsertExternalLink(client, {
    id: quote.externalLinkId ?? undefined,
    documentType: "SupplierQuote",
    documentId: quote.id,
    supplierId: quote.supplierId,
    expiresAt: quote.expirationDate,
    companyId: ctx.company.id
  });
  if (link.error || !link.data) {
    return new InternalError({
      message: "Failed to create the share link",
      cause: link.error
    });
  }
  if (quote.externalLinkId !== link.data.id) {
    await client
      .from("supplierQuote")
      .update({ externalLinkId: link.data.id })
      .eq("id", quote.id)
      .eq("companyId", ctx.company.id);
  }
  return link.data.id;
}

// ── Supplier quote share link ────────────────────────────────────────────────
// The supplier answers through the quote's share link, which is the only
// credential: these run as the system, in the quote's company, on behalf of
// the quote's creator (`shareLinkContext`).

/** The supplier quote a share link answers, read with the service role. */
export async function sharedSupplierQuote(
  ctx: ServiceContext,
  supplierQuoteId: string
) {
  const quote = await ctx.asSystem.supabase
    .from("supplierQuote")
    .select(
      "id, createdBy, exchangeRate, externalLinkId, externalNotes, status, supplierId, quotedDate"
    )
    .eq("id", supplierQuoteId)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  if (quote.error) {
    return new InternalError({
      message: "Failed to read the quote",
      cause: quote.error
    });
  }
  if (!quote.data) return new NotFoundError({ message: "Quote not found" });
  return quote.data;
}

/** A refusal thrown by a Kysely write that guards its own rule ("Cannot
 *  cancel a return order in Completed status"): its message is for the
 *  person, unless it came from the data layer. */
export function refusedBy(
  ctx: ServiceContext,
  err: unknown,
  fallback: string
): ServiceError {
  return err instanceof Error && !isDataLayerError(err)
    ? new RuleError({ message: err.message, cause: err })
    : new InternalError({ message: fallback, cause: err });
}

// ── Leases (lessee) ─────────────────────────────────────────────────────────

/** A refusal unless the lease is the caller's company's (readable as the
 *  caller). */
async function leaseNotFound(
  ctx: ServiceContext,
  leaseId: string
): Promise<ServiceError | null> {
  const lease = await getLease(ctx.asCaller.supabase, leaseId, ctx.company.id);
  return lease.error || lease.data?.companyId !== ctx.company.id
    ? new NotFoundError({ message: "Lease not found", cause: lease.error })
    : null;
}

/** Runs one `post-lease` lifecycle action, which locks the lease and checks
 *  its own rules in one transaction. */
export async function postLease(
  ctx: ServiceContext,
  input: z.input<typeof postLeaseInput>,
  fallback: string
): Promise<ServiceError | null> {
  const missing = await leaseNotFound(ctx, input.leaseId);
  if (missing) return missing;
  const result = await invokePosting(
    {
      db: ctx.asSystem.pg,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId
    },
    "post-lease",
    input,
    postLeaseAction
  );
  return result.error ? withFailureMessage(result.error, fallback) : null;
}

/**
 * Write (or clear) a Draft lease asset's classification override, audit
 * logged. An accounting decision, so it runs as the system on the caller's
 * Edit on Accounting Leases: an accountant need not hold the purchasing write the
 * lease's own policies ask for.
 */
export async function writeClassificationOverride(
  ctx: ServiceContext,
  {
    leaseId,
    leaseLineId,
    override
  }: {
    leaseId: string;
    leaseLineId: string;
    override: {
      classification: "Operating" | "Finance";
      reason: string;
    } | null;
  }
): Promise<ServiceError | null> {
  const client = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const [lease, line] = await Promise.all([
    client
      .from("lease")
      .select("id, status")
      .eq("id", leaseId)
      .eq("companyId", companyId)
      .maybeSingle(),
    client
      .from("leaseLine")
      .select("id, classificationOverride, classificationOverrideReason")
      .eq("id", leaseLineId)
      .eq("leaseId", leaseId)
      .eq("companyId", companyId)
      .maybeSingle()
  ]);
  if (lease.error || line.error) {
    return new InternalError({
      message: "Leased asset not found",
      cause: lease.error ?? line.error
    });
  }
  if (!lease.data || !line.data) {
    return new NotFoundError({ message: "Leased asset not found" });
  }
  const fixed = () =>
    new RuleError({
      message: "The classification is fixed once the lease is activated"
    });
  if (lease.data.status !== "Draft") return fixed();

  // Activation stamps `lesseeClassification`, so an unstamped asset is one
  // still to be classified: an asset activated since the read above matches
  // no row, and its commenced treatment is never overwritten.
  const update = await client
    .from("leaseLine")
    .update({
      classificationOverride: override?.classification ?? null,
      classificationOverrideReason: override?.reason ?? null,
      updatedBy: ctx.auditUserId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", leaseLineId)
    .eq("leaseId", leaseId)
    .eq("companyId", companyId)
    .is("lesseeClassification", null)
    .select("id")
    .maybeSingle();
  if (update.error) {
    return new InternalError({
      message: override
        ? "Failed to override the classification"
        : "Failed to remove the classification override",
      cause: update.error
    });
  }
  if (!update.data) return fixed();

  // Best-effort: a failed audit write never undoes the change.
  try {
    await insertAuditLogEntries(client, companyId, [
      {
        tableName: "leaseLine",
        entityType: "lease",
        entityId: leaseId,
        recordId: leaseLineId,
        operation: "UPDATE",
        actorId: ctx.auditUserId,
        diff: {
          classificationOverride: {
            old: line.data.classificationOverride,
            new: override?.classification ?? null
          },
          classificationOverrideReason: {
            old: line.data.classificationOverrideReason,
            new: override?.reason ?? null
          }
        }
      }
    ]);
  } catch (err) {
    logger.error("audit write skipped for a lease classification override", {
      error: err
    });
  }
  return null;
}

/** Cancels the orders' pending approval requests. Approved and Rejected ones
 *  stay: they are the audit trail. Run it in the transaction that changes the
 *  orders, so a failed change leaves the requests pending. */
export async function cancelPendingApprovals(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    userId,
    purchaseOrderIds
  }: { companyId: string; userId: string; purchaseOrderIds: string[] }
) {
  if (purchaseOrderIds.length === 0) return [];
  return db
    .updateTable("approvalRequest")
    .set({
      status: "Cancelled",
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    })
    .where("documentType", "=", "purchaseOrder")
    .where("documentId", "in", purchaseOrderIds)
    .where("companyId", "=", companyId)
    .where("status", "in", approvalRequestStatus.from("Cancelled", ["Pending"]))
    .returning("id")
    .execute();
}

/**
 * The documents that still name the order and keep a force delete from
 * running (`purchaseOrderForceDeleteBlockerMessage`). Its receipts are not
 * among them: the force delete reverses those
 * (`planPurchaseOrderReceiptReversal`). Runs on the caller's connection, so
 * the delete re-reads them inside its own transaction.
 */
export async function getPurchaseOrderForceDeleteBlockers(
  db: Kysely<KyselyDatabase>,
  { companyId, purchaseOrderId }: { companyId: string; purchaseOrderId: string }
): Promise<PurchaseOrderForceDeleteBlockers> {
  const [shipments, invoices, payments] = await Promise.all([
    db
      .selectFrom("shipment")
      .select(["shipmentId as readableId", "status"])
      .where("companyId", "=", companyId)
      .where("sourceDocument", "=", "Purchase Order")
      .where("sourceDocumentId", "=", purchaseOrderId)
      .where("status", "<>", "Voided")
      .orderBy("shipmentId")
      .execute(),
    db
      .selectFrom("purchaseInvoice")
      .select([
        "purchaseInvoice.invoiceId as readableId",
        "purchaseInvoice.status"
      ])
      .where("purchaseInvoice.companyId", "=", companyId)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("purchaseInvoiceLine")
            .select("purchaseInvoiceLine.id")
            .whereRef(
              "purchaseInvoiceLine.invoiceId",
              "=",
              "purchaseInvoice.id"
            )
            .where((line) =>
              line.or([
                line(
                  "purchaseInvoiceLine.purchaseOrderId",
                  "=",
                  purchaseOrderId
                ),
                line(
                  "purchaseInvoiceLine.purchaseOrderLineId",
                  "in",
                  line
                    .selectFrom("purchaseOrderLine")
                    .select("purchaseOrderLine.id")
                    .where(
                      "purchaseOrderLine.purchaseOrderId",
                      "=",
                      purchaseOrderId
                    )
                )
              ])
            )
        )
      )
      .orderBy("purchaseInvoice.invoiceId")
      .execute(),
    db
      .selectFrom("payment")
      .select(["paymentId as readableId", "status"])
      .where("companyId", "=", companyId)
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("status", "<>", "Voided")
      .orderBy("paymentId")
      .execute()
  ]);
  return {
    shipments: shipments.map((s) => ({ ...s, readableId: s.readableId ?? "" })),
    invoices: invoices.map((i) => ({ ...i, readableId: i.readableId ?? "" })),
    payments: payments.map((p) => ({ ...p, readableId: p.readableId ?? "" }))
  };
}

/** A receipt of the order that a force delete reverses (or deletes). */
export type PurchaseOrderForceDeleteReceipt = {
  id: string;
  readableId: string;
  status: Database["public"]["Enums"]["receiptStatus"];
  postingDate: string | null;
};

/**
 * The order's receipts that are not Voided, by number. `lock` takes them FOR
 * UPDATE, so a receipt cannot be posted or voided under the force delete.
 */
export async function getPurchaseOrderForceDeleteReceipts(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    purchaseOrderId,
    lock = false
  }: { companyId: string; purchaseOrderId: string; lock?: boolean }
): Promise<PurchaseOrderForceDeleteReceipt[]> {
  const query = db
    .selectFrom("receipt")
    .select(["id", "receiptId", "status", "postingDate"])
    .where("companyId", "=", companyId)
    .where("sourceDocument", "=", "Purchase Order")
    .where("sourceDocumentId", "=", purchaseOrderId)
    .where("status", "<>", "Voided")
    .orderBy("receiptId");
  const rows = await (lock ? query.forUpdate() : query).execute();
  return rows.map((row) => ({
    id: row.id,
    readableId: row.receiptId ?? row.id,
    status: row.status,
    postingDate: row.postingDate ? String(row.postingDate) : null
  }));
}

/**
 * Plans taking back what the posted receipts put on hand, from the stock
 * there is now (`planReceiptReversal`). Read-only: the request runs it to
 * refuse early, the approval again inside its transaction before it books.
 *
 * `unsupported` names receipts it cannot reverse: one that issued its stock
 * straight to a project, or received a fixed asset. Those reverse only
 * through their own void.
 */
export async function planPurchaseOrderReceiptReversal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    receipts
  }: { companyId: string; receipts: PurchaseOrderForceDeleteReceipt[] }
): Promise<{
  removals: ReceiptStockRemoval[];
  short: string[];
  unsupported: string[];
}> {
  const posted = receipts.filter((receipt) => receipt.status === "Posted");
  if (posted.length === 0) return { removals: [], short: [], unsupported: [] };
  const receiptIds = posted.map((receipt) => receipt.id);

  const [ledgerRows, assetLines] = await Promise.all([
    db
      .selectFrom("itemLedger")
      .select([
        "documentId",
        "documentType",
        "itemId",
        "locationId",
        "storageUnitId",
        "trackedEntityId",
        "projectId",
        "quantity"
      ])
      .where("companyId", "=", companyId)
      .where("documentId", "in", receiptIds)
      .where("documentType", "in", ["Purchase Receipt", "Project Issue"])
      .execute(),
    db
      .selectFrom("receiptFixedAssetLine")
      .select("receiptId")
      .where("companyId", "=", companyId)
      .where("receiptId", "in", receiptIds)
      .where("received", "=", true)
      .execute()
  ]);

  const unsupportedIds = new Set([
    ...assetLines.map((line) => line.receiptId),
    ...ledgerRows
      .filter((row) => row.documentType === "Project Issue")
      .map((row) => row.documentId as string)
  ]);

  // What each receipt put on hand, net, per position.
  const received = new Map<string, ReceiptReceivedStock>();
  for (const receipt of posted) {
    if (unsupportedIds.has(receipt.id)) continue;
    for (const row of ledgerRows) {
      if (row.documentId !== receipt.id) continue;
      const position = {
        itemId: row.itemId,
        locationId: row.locationId ?? null,
        storageUnitId: row.storageUnitId ?? null,
        trackedEntityId: row.trackedEntityId ?? null,
        projectId: row.projectId ?? null
      };
      const key = [receipt.id, ...Object.values(position)].join("|");
      const entry = received.get(key) ?? {
        ...position,
        receiptId: receipt.id,
        receiptReadableId: receipt.readableId,
        quantity: 0
      };
      entry.quantity += Number(row.quantity);
      received.set(key, entry);
    }
  }

  const receivedRows = [...received.values()];
  const itemIds = [...new Set(receivedRows.map((row) => row.itemId))];
  const locationIds = [
    ...new Set(receivedRows.flatMap((row) => row.locationId ?? []))
  ];
  const withoutLocation = receivedRows.some((row) => row.locationId === null);
  const onHand =
    itemIds.length === 0
      ? []
      : await db
          .selectFrom("itemLedger")
          .select([
            "itemId",
            "locationId",
            "storageUnitId",
            "trackedEntityId",
            "projectId",
            (eb) => eb.fn.sum<number>("quantity").as("quantity")
          ])
          .where("companyId", "=", companyId)
          .where("itemId", "in", itemIds)
          .where((eb) =>
            eb.or([
              ...(locationIds.length > 0
                ? [eb("locationId", "in", locationIds)]
                : []),
              ...(withoutLocation ? [eb("locationId", "is", null)] : [])
            ])
          )
          .groupBy([
            "itemId",
            "locationId",
            "storageUnitId",
            "trackedEntityId",
            "projectId"
          ])
          .execute();

  const plan = planReceiptReversal(
    receivedRows,
    onHand.map((row) => ({
      itemId: row.itemId,
      locationId: row.locationId ?? null,
      storageUnitId: row.storageUnitId ?? null,
      trackedEntityId: row.trackedEntityId ?? null,
      projectId: row.projectId ?? null,
      quantity: Number(row.quantity ?? 0)
    }))
  );
  return {
    ...plan,
    unsupported: posted
      .filter((receipt) => unsupportedIds.has(receipt.id))
      .map((receipt) => receipt.readableId)
  };
}

/**
 * Why the order's receipts keep a force delete from going ahead (`refusal`),
 * else the plan that reverses them. Refused for one
 * still being posted, or one whose stock was since used or moved to another
 * location (`planPurchaseOrderReceiptReversal`). After step 1's voids
 * (`afterVoid`), a posted receipt left that an adjustment cannot stand in for
 * is refused too.
 */
export async function forceDeleteReceiptRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    receipts,
    afterVoid = false
  }: {
    companyId: string;
    receipts: PurchaseOrderForceDeleteReceipt[];
    afterVoid?: boolean;
  }
): Promise<
  | { refusal: string; plan: null }
  | {
      refusal: null;
      plan: Awaited<ReturnType<typeof planPurchaseOrderReceiptReversal>>;
    }
> {
  const pending = receipts.filter((receipt) => receipt.status === "Pending");
  if (pending.length > 0) {
    return {
      refusal: purchaseOrderForceDeletePendingReceiptMessage(
        pending.map((receipt) => receipt.readableId)
      ),
      plan: null
    };
  }
  const plan = await planPurchaseOrderReceiptReversal(db, {
    companyId,
    receipts
  });
  if (plan.short.length > 0) {
    return {
      refusal: purchaseOrderForceDeleteUsedStockMessage(plan.short),
      plan: null
    };
  }
  if (afterVoid && plan.unsupported.length > 0) {
    return {
      refusal: purchaseOrderForceDeleteUnsupportedReceiptMessage(
        plan.unsupported
      ),
      plan: null
    };
  }
  return { refusal: null, plan };
}

/**
 * Gives back to the order what a receipt reversed by adjustment had received,
 * as the receipt's void does: each line's `quantityReceived` drops by what
 * the receipt received (in the purchase unit, never below 0) and
 * `receivedComplete` follows. The order's status is set again from its lines
 * while it is released. For a receipt force deleted on its own; a purchase
 * order force delete deletes the order instead.
 */
export async function restorePurchaseOrderReceived(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    receiptId,
    purchaseOrderId
  }: {
    companyId: string;
    userId: string;
    receiptId: string;
    purchaseOrderId: string;
  }
): Promise<void> {
  await withTransaction(db, async (trx) => {
    // The order, then its lines in id order: the order every writer of the
    // lines' counters takes them in (`lockOrderLines`).
    await trx
      .selectFrom("purchaseOrder")
      .select("id")
      .where("companyId", "=", companyId)
      .where("id", "=", purchaseOrderId)
      .forUpdate()
      .execute();
    const [receiptLines, orderLines] = await Promise.all([
      trx
        .selectFrom("receiptLine")
        .select(["lineId", "receivedQuantity", "conversionFactor"])
        .where("companyId", "=", companyId)
        .where("receiptId", "=", receiptId)
        .execute(),
      trx
        .selectFrom("purchaseOrderLine")
        .select([
          "id",
          "purchaseOrderLineType",
          "purchaseQuantity",
          "quantityReceived",
          "quantityInvoiced"
        ])
        .where("companyId", "=", companyId)
        .where("purchaseOrderId", "=", purchaseOrderId)
        .orderBy("id")
        .forUpdate()
        .execute()
    ]);
    const updates = receivedAfterReceiptReversal(
      orderLines.map((line) => ({
        ...line,
        purchaseQuantity: Number(line.purchaseQuantity ?? 0),
        quantityReceived: Number(line.quantityReceived ?? 0)
      })),
      receiptLines.map((line) => ({
        ...line,
        receivedQuantity: Number(line.receivedQuantity ?? 0),
        conversionFactor: Number(line.conversionFactor ?? 1)
      }))
    );
    const ids = Object.keys(updates);
    if (ids.length === 0) return;
    const now = datetime.timestamp();
    await updateRowsById(
      trx,
      "purchaseOrderLine",
      companyId,
      ids.map((id) => ({
        id,
        data: { ...updates[id], updatedBy: userId, updatedAt: now }
      }))
    );

    const status = purchaseOrderStatusAfterReversal(
      orderLines.map((line) => ({
        purchaseOrderLineType: line.purchaseOrderLineType,
        purchaseQuantity: Number(line.purchaseQuantity ?? 0),
        quantityInvoiced: Number(line.quantityInvoiced ?? 0),
        quantityReceived:
          updates[line.id]?.quantityReceived ??
          Number(line.quantityReceived ?? 0)
      }))
    );
    await trx
      .updateTable("purchaseOrder")
      .set({ status, updatedBy: userId, updatedAt: now })
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .where(
        "status",
        "in",
        purchaseOrderStatus.from(status, PURCHASE_ORDER_RELEASED_STATUSES)
      )
      .execute();
  });
}

/**
 * The accounting an adjust-out reversal posts with, resolved before the
 * transaction opens (`getCurrentAccountingPeriod` commits its own short
 * transaction), as `postInventoryAdjustment` does.
 */
export type ForceDeleteReversalAccounting = {
  today: string;
  cutoverDate: string | null;
  goodsReceivedNotInvoicedAccount: string;
  accounting: Omit<
    NonNullable<BookAdjustmentArgs["accounting"]>,
    "description"
  >;
};

export async function resolveForceDeleteReversalAccounting(
  db: Kysely<KyselyDatabase>,
  { companyId, userId }: { companyId: string; userId: string }
): Promise<ForceDeleteReversalAccounting> {
  const { timeZone, cutoverDate, postingStatus, accountDefaults, dimensions } =
    await readPostingContext(db, companyId, [
      "Item",
      "ItemPostingGroup",
      "Location"
    ]);
  const today = datetime.today(timeZone).toString();
  const dimensionMap: Record<string, string> = {};
  for (const dim of dimensions) dimensionMap[dim.entityType] = dim.id;
  const accountingPeriodId =
    postingStatus === "Posted"
      ? await getCurrentAccountingPeriod(companyId, db, today)
      : null;
  return {
    today,
    cutoverDate: cutoverDate ? String(cutoverDate) : null,
    goodsReceivedNotInvoicedAccount:
      accountDefaults.goodsReceivedNotInvoicedAccount,
    accounting: {
      postingStatus,
      accountingPeriodId,
      accountDefaults: {
        rawMaterialsAccount: accountDefaults.rawMaterialsAccount,
        finishedGoodsAccount: accountDefaults.finishedGoodsAccount,
        inventoryAdjustmentVarianceAccount:
          accountDefaults.inventoryAdjustmentVarianceAccount
      },
      userId,
      dimensions: dimensionMap
    }
  };
}

/**
 * Reverses receipts the void refused by adjusting their stock out
 * (`planPurchaseOrderReceiptReversal`'s removals), inside the force delete's
 * transaction, and marks them Voided.
 *
 * The offset is the account the receipt credited: Goods Received Not
 * Invoiced, so the accrual it opened closes. A receipt from before the
 * accounting cutover posted no ledger journal, and its stock came in through
 * the opening balance, so its removal is a write-down to the inventory
 * adjustment variance account. The receipt's serials and batches go to zero,
 * as its void sets them.
 */
export async function reverseReceiptsByAdjustment(
  db: Kysely<KyselyDatabase> | KyselyTx,
  args: {
    companyId: string;
    userId: string;
    purchaseOrderId: string;
    purchaseOrderReadableId: string;
    receipts: PurchaseOrderForceDeleteReceipt[];
    removals: ReceiptStockRemoval[];
    reversal: ForceDeleteReversalAccounting;
  }
): Promise<void> {
  const { companyId, userId, receipts, removals, reversal } = args;
  if (receipts.length === 0) return;
  await withTransaction(db, async (trx) => {
    const itemIds = [...new Set(removals.map((removal) => removal.itemId))];
    const [items, itemCosts] =
      itemIds.length === 0
        ? [[], []]
        : await Promise.all([
            trx
              .selectFrom("item")
              .select(["id", "itemTrackingType", "replenishmentSystem"])
              .where("companyId", "=", companyId)
              .where("id", "in", itemIds)
              .execute(),
            trx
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
              .execute()
          ]);

    // What the void does before it moves stock, for every receipt first: their
    // Put Aways go (refused when one has picked stock), a rejected lot refuses,
    // and their open inspections are cancelled. Stock held for any of their
    // inspections cannot move, so no receipt's stock moves until all of them
    // have released theirs.
    for (const receipt of receipts) {
      await removeUnpickedPutAways(trx, companyId, receipt.id);
      await assertNoRejectedUntrackedLot(trx, companyId, receipt.id);
      await withInspectionRelease(trx, () =>
        trx
          .updateTable("inspection")
          .set({
            status: "Cancelled",
            updatedBy: userId,
            updatedAt: datetime.timestamp()
          })
          .where("companyId", "=", companyId)
          .where("sourceDocument", "=", "Receipt")
          .where("sourceDocumentId", "=", receipt.id)
          .where(
            "status",
            "in",
            inspectionStatus.from("Cancelled", ["Pending", "In Progress"])
          )
          .execute()
      );
    }

    for (const receipt of receipts) {
      const beforeCutover = isBeforeCutover(
        receipt.postingDate ?? reversal.today,
        reversal.cutoverDate
      );
      const description = `Force delete of ${args.purchaseOrderReadableId}: reverses ${receipt.readableId}`;
      for (const removal of removals) {
        if (removal.receiptId !== receipt.id) continue;
        const item = items.find((row) => row.id === removal.itemId);
        const itemCost = itemCosts.find((row) => row.itemId === removal.itemId);
        if (!item || !itemCost) {
          throw new Error(`Item ${removal.itemId} has no item or cost record`);
        }
        await bookAdjustment(trx, {
          ledger: {
            postingDate: reversal.today,
            itemId: removal.itemId,
            quantity: -removal.quantity,
            locationId: removal.locationId,
            storageUnitId: removal.storageUnitId,
            trackedEntityId: removal.trackedEntityId,
            entryType: "Negative Adjmt.",
            documentId: receipt.id,
            comment: description,
            projectId: removal.projectId,
            companyId,
            createdBy: userId
          },
          item: {
            itemTrackingType: item.itemTrackingType,
            replenishmentSystem: item.replenishmentSystem,
            itemPostingGroupId: itemCost.itemPostingGroupId
          },
          itemCost: {
            costingMethod: itemCost.costingMethod,
            unitCost:
              itemCost.unitCost === null ? null : Number(itemCost.unitCost),
            standardCost:
              itemCost.standardCost === null
                ? null
                : Number(itemCost.standardCost)
          },
          accounting: {
            ...reversal.accounting,
            offsetAccount: beforeCutover
              ? null
              : reversal.goodsReceivedNotInvoicedAccount,
            // GR/IR is a liability: the reversal debits it, closing the
            // accrual the receipt opened.
            offsetAccountType: beforeCutover ? "expense" : "liability",
            offsetDescription: beforeCutover
              ? "Inventory Adjustment Variance Account"
              : "Goods Received Not Invoiced Account",
            description
          }
        });
      }

      // Stock leaves at its carrying value, which can differ from what the
      // receipt booked (other layers, an average cost that moved). GR/IR is
      // cleared at exactly the receipt's amount; the difference is a cost
      // variance.
      if (!beforeCutover) {
        await trueUpGoodsReceivedNotInvoiced(trx, {
          companyId,
          receiptId: receipt.id,
          reversal,
          description
        });
      }

      // The receipt's serials and batches, as its void leaves them.
      const entities = await trx
        .selectFrom("trackedEntity")
        .select(["id", "quantity", "status"])
        .where("companyId", "=", companyId)
        .where(attributesContain({ Receipt: receipt.id }))
        .execute();
      if (entities.length > 0) {
        const activity = await trx
          .insertInto("trackedActivity")
          .values({
            type: "Void Receipt",
            sourceDocument: "Receipt",
            sourceDocumentId: receipt.id,
            sourceDocumentReadableId: receipt.readableId,
            attributes: {
              "Purchase Order": args.purchaseOrderId,
              Receipt: receipt.id,
              Employee: userId
            },
            companyId,
            createdBy: userId,
            createdAt: reversal.today
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        for (const entity of entities) {
          const status =
            entity.status === "Scrapped" || entity.status === "Rejected"
              ? entity.status
              : "Consumed";
          await trx
            .updateTable("trackedEntity")
            .set({ quantity: 0, status })
            .where("id", "=", entity.id)
            .where("companyId", "=", companyId)
            .where("status", "in", trackedEntityStatus.from(status))
            .execute();
          await trx
            .insertInto("trackedActivityInput")
            .values({
              trackedActivityId: activity.id,
              trackedEntityId: entity.id,
              quantity: Number(entity.quantity ?? 0),
              companyId,
              createdBy: userId,
              createdAt: reversal.today
            })
            .execute();
        }
      }

      await trx
        .updateTable("receipt")
        .set({
          status: "Voided",
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", receipt.id)
        .where("companyId", "=", companyId)
        .where("status", "in", receiptStatus.from("Voided"))
        .execute();
      await sql`SELECT public.refresh_receipt_inspection_status(${receipt.id})`.execute(
        trx
      );
    }
  });
}

/**
 * Clears what a reversed receipt left on Goods Received Not Invoiced: its own
 * GR/IR lines and the reversal's net to zero, the difference against the
 * inventory adjustment variance account. Signed by each account's type
 * (GR/IR a liability, the variance an expense) and checked as balanced.
 */
async function trueUpGoodsReceivedNotInvoiced(
  trx: KyselyTx,
  args: {
    companyId: string;
    receiptId: string;
    reversal: ForceDeleteReversalAccounting;
    description: string;
  }
): Promise<void> {
  const { companyId, receiptId, reversal } = args;
  const grir = reversal.goodsReceivedNotInvoicedAccount;
  const net = await trx
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("amount"))
    .where("companyId", "=", companyId)
    .where("documentId", "=", receiptId)
    .where("accountId", "=", grir)
    .executeTakeFirst();
  // Stored by natural sign: a liability's credit is positive.
  const grirNet = round(Number(net?.amount ?? 0));
  if (Math.abs(grirNet) < EPSILON) return;

  const lines = [
    {
      accountId: grir,
      description: "Goods Received Not Invoiced Account",
      amount: round(-grirNet)
    },
    {
      accountId:
        reversal.accounting.accountDefaults.inventoryAdjustmentVarianceAccount,
      description: "Inventory Adjustment Variance Account",
      amount: round(-grirNet)
    }
  ];
  // Debits = credits: each stored amount times its account's debit sign.
  assertBalanced(
    round(
      lines[0]!.amount * debit("liability", 1) +
        lines[1]!.amount * debit("expense", 1)
    ),
    0,
    EPSILON,
    "Force delete GR/IR true-up"
  );

  const journalId = await createAdjustmentJournal(trx, {
    companyId,
    accountingPeriodId: reversal.accounting.accountingPeriodId,
    status: reversal.accounting.postingStatus,
    description: args.description,
    postingDate: reversal.today,
    userId: reversal.accounting.userId
  });
  const journalLineReference = nanoid();
  await trx
    .insertInto("journalLine")
    .values(
      lines.map((line) => ({
        ...line,
        journalId,
        quantity: 0,
        documentType: "Receipt" as const,
        documentId: receiptId,
        journalLineReference,
        companyId
      }))
    )
    .execute();
}

export type PurchaseOrderForceDeleteRequest = {
  id: string;
  /** Pending, or Approving while an Admin's approval runs. */
  status: string;
  /** An Approving claim older than ten minutes: it may be approved again. */
  claimExpired: boolean;
  reason: string;
  requestedBy: string;
  approverId: string | null;
  requestedAt: string;
  purchaseOrderStatus: string;
};

/** The order's Pending force delete request, or null. */
/**
 * Claims a Pending purchase order force delete for `userId`'s approval
 * (Approving), as `claimForceDeleteRequest` does for documents: its receipt
 * voids commit on their own, so a cancel or reject cannot run meanwhile.
 */
export async function claimPurchaseOrderForceDeleteRequest(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    requestId,
    userId
  }: { companyId: string; requestId: string; userId: string }
): Promise<boolean> {
  const claimed = await db
    .updateTable("purchaseOrderForceDeleteRequest")
    .set({
      status: "Approving",
      decidedBy: userId,
      decidedAt: sql`now()`,
      updatedBy: userId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      purchaseOrderForceDeleteRequestStatus.from("Approving", [
        "Pending",
        "Approving"
      ])
    )
    .where((eb) =>
      eb.or([
        eb("status", "=", "Pending"),
        eb.and([
          eb("status", "=", "Approving"),
          eb.or([
            eb("decidedBy", "=", userId),
            eb("decidedAt", "<", sql<string>`now() - interval '10 minutes'`)
          ])
        ])
      ])
    )
    .returning("id")
    .executeTakeFirst();
  return !!claimed;
}

/** Gives back a purchase order force delete claim left for ten minutes. */
export async function releaseExpiredPurchaseOrderForceDeleteClaim(
  db: Kysely<KyselyDatabase>,
  { companyId, requestId }: { companyId: string; requestId: string }
): Promise<void> {
  await db
    .updateTable("purchaseOrderForceDeleteRequest")
    .set({ status: "Pending", decidedBy: null, decidedAt: null })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      purchaseOrderForceDeleteRequestStatus.from("Pending", ["Approving"])
    )
    .where("decidedAt", "<", sql<string>`now() - interval '10 minutes'`)
    .execute();
}

/** Gives a purchase order force delete claim back (Pending). */
export async function releasePurchaseOrderForceDeleteClaim(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    requestId,
    userId
  }: { companyId: string; requestId: string; userId: string }
): Promise<void> {
  await db
    .updateTable("purchaseOrderForceDeleteRequest")
    .set({
      status: "Pending",
      decidedBy: null,
      decidedAt: null,
      updatedBy: userId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      purchaseOrderForceDeleteRequestStatus.from("Pending", ["Approving"])
    )
    .where("decidedBy", "=", userId)
    .execute();
}

export async function getPendingPurchaseOrderForceDeleteRequest(
  db: Kysely<KyselyDatabase>,
  { companyId, purchaseOrderId }: { companyId: string; purchaseOrderId: string }
): Promise<PurchaseOrderForceDeleteRequest | null> {
  const request = await db
    .selectFrom("purchaseOrderForceDeleteRequest")
    .select([
      "id",
      "status",
      "reason",
      "requestedBy",
      "requestedAt",
      "purchaseOrderStatus",
      designatedApproverId(
        "purchaseOrderForceDelete",
        "purchaseOrderForceDeleteRequest.id"
      ),
      sql<boolean>`coalesce("decidedAt" < now() - interval '10 minutes', false)`.as(
        "claimExpired"
      )
    ])
    .where("companyId", "=", companyId)
    .where("purchaseOrderId", "=", purchaseOrderId)
    .where("status", "in", ["Pending", "Approving"])
    .executeTakeFirst();
  return request
    ? { ...request, requestedAt: String(request.requestedAt) }
    : null;
}

/**
 * Tells about a force delete: `Requested` goes to every Admin but the one who
 * asked; `Approved` / `Rejected` go to the one who asked. The notice names
 * the order and the request (`purchaseOrderForceDeleteNotificationId`), so its
 * content and link still work once the order is deleted. Never throws.
 */
export async function notifyForceDelete(
  ctx: ServiceContext,
  {
    event,
    purchaseOrderId,
    requestId,
    requestedBy,
    approverIds
  }: {
    event: "Requested" | "Approved" | "Rejected";
    purchaseOrderId: string;
    requestId: string;
    requestedBy: string;
    approverIds?: string[];
  }
) {
  const companyId = ctx.company.id;
  try {
    const userIds =
      event === "Requested"
        ? adminApprovalApproverIds(approverIds ?? [], requestedBy).filter(
            (id) => id !== requestedBy
          )
        : requestedBy === ctx.auditUserId
          ? []
          : [requestedBy];
    if (userIds.length === 0) return;
    await trigger("notify", {
      event:
        event === "Requested"
          ? NotificationEvent.ApprovalRequested
          : event === "Approved"
            ? NotificationEvent.ApprovalApproved
            : NotificationEvent.ApprovalRejected,
      companyId,
      documentId: purchaseOrderForceDeleteNotificationId(
        purchaseOrderId,
        requestId
      ),
      documentType: "purchaseOrderForceDelete",
      recipient: { type: "users", userIds },
      from: ctx.auditUserId
    });
  } catch (e) {
    logger.error("Failed to notify about a purchase order force delete", {
      error: e
    });
  }
}

/** Best-effort: a failed audit write never undoes the override. */
export async function auditForceDelete(
  ctx: ServiceContext,
  entry: {
    purchaseOrderId: string;
    requestId: string;
    operation: "INSERT" | "UPDATE" | "DELETE";
    diff: Record<string, { old: unknown; new: unknown }>;
  }
) {
  try {
    await insertAuditLogEntries(ctx.asSystem.supabase, ctx.company.id, [
      {
        tableName: "purchaseOrderForceDeleteRequest",
        entityType: "purchaseOrder",
        entityId: entry.purchaseOrderId,
        recordId: entry.requestId,
        operation: entry.operation,
        actorId: ctx.auditUserId,
        diff: entry.diff
      }
    ]);
  } catch (err) {
    logger.error("audit write skipped for a purchase order force delete", {
      error: err
    });
  }
}

/** A file's size as the documents table stores it: whole kilobytes. */
export function kilobytes(file: Buffer): number {
  return Math.round(file.byteLength / 1024);
}

type PurchaseOrderRow = NonNullable<
  Awaited<ReturnType<typeof getPurchaseOrder>>["data"]
>;

/**
 * Renders the order's PDF, stores it with the supplier interaction's files
 * and adds it as a document. The step that fails is the message.
 */
export async function attachPurchaseOrderPdf(
  ctx: ServiceContext,
  purchaseOrder: PurchaseOrderRow
): Promise<{ fileName: string; path: string; size: number } | ServiceError> {
  const companyId = ctx.company.id;
  const purchaseOrderId = purchaseOrder.id!;
  let pdf: Awaited<ReturnType<typeof renderPurchaseOrderPdf>>;
  try {
    pdf = await renderPurchaseOrderPdf(ctx.asCaller.supabase, {
      companyId,
      companyGroupId: ctx.company.groupId,
      purchaseOrderId
    });
  } catch (err) {
    return new InternalError({
      message: "Failed to generate PDF",
      cause: err
    });
  }

  const fileName = storedDocumentPdfName(
    getPurchaseOrderDisplayId(purchaseOrder),
    datetime.timestamp()
  );
  const path = `${companyId}/supplier-interaction/${purchaseOrder.supplierInteractionId}/${fileName}`;
  const upload = await storage(ctx.asSystem.supabase)
    .company(companyId)
    .upload(path, pdf.body, {
      cacheControl: `${12 * 60 * 60}`,
      contentType: "application/pdf",
      upsert: true
    });
  if (upload.error) {
    return new InternalError({
      message: "Failed to upload file",
      cause: upload.error
    });
  }

  const size = kilobytes(pdf.body);
  const document = await upsertDocument(ctx.asSystem.supabase, {
    path,
    name: fileName,
    size,
    sourceDocument: "Purchase Order",
    sourceDocumentId: purchaseOrderId,
    readGroups: [ctx.auditUserId],
    writeGroups: [ctx.auditUserId],
    createdBy: ctx.auditUserId,
    companyId
  });
  if (document.error) {
    return new InternalError({
      message: "Failed to create document",
      cause: document.error
    });
  }
  return { fileName, path, size };
}

/**
 * The purchase order email to the supplier contact, copied to the buyer:
 * null when the contact has no email address.
 */
export async function purchaseOrderEmail(
  ctx: ServiceContext,
  {
    purchaseOrderId,
    supplierContactId
  }: { purchaseOrderId: string; supplierContactId: string }
) {
  const client = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const [
    company,
    contact,
    purchaseOrder,
    lines,
    locations,
    paymentTerms,
    buyer,
    { formats }
  ] = await Promise.all([
    getCompany(client, companyId),
    getSupplierContact(client, supplierContactId, companyId),
    getPurchaseOrder(client, purchaseOrderId),
    getPurchaseOrderLines(client, purchaseOrderId),
    getPurchaseOrderLocations(client, purchaseOrderId),
    getPaymentTermsList(client, companyId),
    getUser(client, ctx.auditUserId),
    getPrintedDocument(client, {
      companyId,
      documentType: "purchaseOrder",
      documentId: purchaseOrderId
    })
  ]);
  if (!contact.data?.contact) throw new Error("Failed to get supplier contact");
  if (!company.data) throw new Error("Failed to get company");
  if (!buyer.data) throw new Error("Failed to get user");
  if (!purchaseOrder.data) throw new Error("Failed to get purchase order");
  if (!locations.data)
    throw new Error("Failed to get purchase order locations");
  if (!paymentTerms.data) throw new Error("Failed to get payment terms");
  const supplierEmail = contact.data.contact.email;
  if (!supplierEmail) return null;
  // Never send one supplier's order to another supplier's contact.
  if (contact.data.supplierId !== purchaseOrder.data.supplierId) return null;

  // Same decimals the PDF of this order uses.
  const currency = purchaseOrder.data.currencyCode
    ? await getCurrencyByCode(
        client,
        ctx.company.groupId,
        purchaseOrder.data.currencyCode
      )
    : null;
  const template = PurchaseOrderEmail({
    company: company.data as Parameters<
      typeof PurchaseOrderEmail
    >[0]["company"],
    currencyDecimals: currency?.data?.decimalPlaces ?? null,
    formats,
    purchaseOrder: purchaseOrder.data,
    purchaseOrderLines: lines.data ?? [],
    purchaseOrderLocations: locations.data,
    recipient: {
      email: supplierEmail,
      firstName: contact.data.contact.firstName ?? undefined,
      lastName: contact.data.contact.lastName ?? undefined
    },
    sender: {
      email: buyer.data.email,
      firstName: buyer.data.firstName,
      lastName: buyer.data.lastName
    },
    paymentTerms: paymentTerms.data
  });
  return {
    to: [buyer.data.email, supplierEmail],
    from: buyer.data.email,
    subject: `Purchase Order ${getPurchaseOrderDisplayId(purchaseOrder.data)} from ${company.data.name}`,
    html: await render(template),
    text: await render(template, { plainText: true }),
    purchaseOrder: purchaseOrder.data,
    lines: lines.data ?? []
  };
}

/** Updates the supplier prices from the order when the company updates them
 *  on finalize. A failure is logged: the order stands. */
export async function updatePricesOnFinalize(
  ctx: ServiceContext,
  purchaseOrderId: string
) {
  const settings = await getCompanySettings(
    ctx.asSystem.supabase,
    ctx.company.id
  );
  if (settings.data?.purchasePriceUpdateTiming !== "Purchase Order Finalize") {
    return;
  }
  const update = await invokePosting(
    {
      db: ctx.asSystem.pg,
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      userId: ctx.auditUserId
    },
    "update-purchased-prices",
    {
      purchaseOrderId,
      source: "purchaseOrder",
      updatePrices: true,
      updateLeadTimes: false
    },
    updatePurchasedPrices
  );
  if (update.error) {
    logger.error("Failed to update purchased prices", { error: update.error });
  }
}

/** After an approval: the PDF, the email and the prices, each logged when it
 *  fails. */
export async function releaseApprovedPurchaseOrder(
  ctx: ServiceContext,
  {
    purchaseOrderId,
    notification,
    supplierContact,
    cc,
    bcc
  }: {
    purchaseOrderId: string;
    notification?: "Email" | "None";
    supplierContact?: string;
    cc?: string[];
    bcc?: string[];
  }
) {
  const purchaseOrder = await getPurchaseOrder(
    ctx.asSystem.supabase,
    purchaseOrderId
  );
  if (!purchaseOrder.data) return;

  const pdf = await attachPurchaseOrderPdf(ctx, purchaseOrder.data);
  if (isServiceError(pdf)) {
    logger.error("Failed to generate PDF after approval", { error: pdf.cause });
  } else if (notification === "Email" && supplierContact) {
    try {
      const email = await purchaseOrderEmail(ctx, {
        purchaseOrderId,
        supplierContactId: supplierContact
      });
      if (email) {
        const [attachment] = await signedAttachments(
          ctx.asSystem.supabase,
          ctx.company.id,
          [{ filename: pdf.fileName, path: pdf.path }]
        );
        await trigger("send-email", {
          document: true,
          to: email.to,
          cc: cc?.length ? cc : undefined,
          bcc: bcc?.length ? bcc : undefined,
          from: email.from,
          subject: email.subject,
          html: email.html,
          text: email.text,
          attachments: attachment ? [attachment] : undefined,
          companyId: ctx.company.id
        });
      } else {
        logger.warning(
          "Purchase order not emailed after approval: the supplier contact has no email",
          { purchaseOrderId, supplierContactId: supplierContact }
        );
      }
    } catch (err) {
      logger.error("Failed to send email after approval", { error: err });
    }
  }

  await updatePricesOnFinalize(ctx, purchaseOrderId);
}

export type PendingPurchaseOrderRequest = {
  id: string;
  amount: number | null;
  requestedBy: string | null;
};

/** Decides `request`, the order's pending approval request (read by the
 *  caller for this company), with the follow-ups `decidePurchaseOrderApproval`
 *  documents. */
export async function decidePendingPurchaseOrderRequest(
  ctx: ServiceContext,
  request: PendingPurchaseOrderRequest,
  input: {
    purchaseOrderId: string;
    decision: "Approved" | "Rejected";
    notification?: "Email" | "None";
    supplierContact?: string;
    cc?: string[];
    bcc?: string[];
  }
) {
  const { purchaseOrderId, decision } = input;
  const approvalRequestId = request.id;
  const system = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const canApprove = await canApproveRequest(
    system,
    { amount: request.amount, documentType: "purchaseOrder", companyId },
    userId
  );
  if (!canApprove) {
    return new ForbiddenError({
      message: "You do not have permission to approve this request"
    });
  }

  // The date can be cleared while the order waits for approval.
  if (decision === "Approved") {
    const promisedDateRule = await requiredPromisedDateRefusal(
      ctx,
      purchaseOrderId,
      "approve"
    );
    if (promisedDateRule) {
      return new RuleError({ message: promisedDateRule });
    }
  }

  if (
    decision === "Approved" &&
    input.notification === "Email" &&
    !input.supplierContact
  ) {
    return new ValidationError({
      message: "Supplier contact is required for email"
    });
  }

  if (
    decision === "Approved" &&
    input.notification === "Email" &&
    input.supplierContact &&
    !(await supplierContactHasEmail(system, input.supplierContact, companyId))
  ) {
    return new ValidationError({
      message:
        "The supplier contact has no email address. Pick another contact, or send without email."
    });
  }

  // An edit's rejection puts back the version that was approved.
  const rejected =
    decision === "Rejected"
      ? await rejectPurchaseOrderApproval(ctx.asSystem.pg, {
          approvalRequestId,
          purchaseOrderId,
          companyId,
          userId
        })
      : null;
  if (rejected?.data?.restored) {
    // The approved version's quantities are back on the lines.
    await syncPurchaseRequisitionsReceived(ctx, {
      purchaseOrderIds: [purchaseOrderId]
    });
  }
  const decided =
    rejected ??
    (await approveRequest(ctx.asSystem.pg, approvalRequestId, userId));
  if (decided.error && "code" in decided.error) {
    return new ValidationError({ message: decided.error.message });
  }
  if (decided.error) {
    return new InternalError({
      message: decided.error.message ?? "Failed to process approval decision",
      cause: decided.error
    });
  }

  const event =
    decision === "Approved"
      ? NotificationEvent.ApprovalApproved
      : NotificationEvent.ApprovalRejected;
  const requestedBy = request.requestedBy;
  if (requestedBy && requestedBy !== userId) {
    const notified = await Result.tryPromise({
      try: () =>
        trigger("notify", {
          event,
          companyId,
          documentId: purchaseOrderId,
          documentType: "purchaseOrder",
          recipient: { type: "user", userId: requestedBy },
          from: userId
        }),
      catch: (error) => error
    });
    if (notified.isErr()) {
      logger.error("Failed to trigger approval decision notification", {
        error: notified.error
      });
    }
  }
  // The approvers of every lower tier see spend that bypassed their tier.
  const lowerTierNotified = await Result.tryPromise({
    try: async () => {
      const lowerTier = await getLowerTierApproverUserIds(
        system,
        "purchaseOrder",
        companyId,
        request.amount ?? undefined
      );
      const recipients = lowerTier.filter(
        (id) => id !== requestedBy && id !== userId
      );
      if (recipients.length > 0) {
        await trigger("notify", {
          event,
          companyId,
          documentId: purchaseOrderId,
          documentType: "purchaseOrder",
          recipient: { type: "users", userIds: recipients },
          from: userId
        });
      }
    },
    catch: (error) => error
  });
  if (lowerTierNotified.isErr()) {
    logger.error(
      "Failed to trigger lower-tier spend notification for purchase order",
      { error: lowerTierNotified.error }
    );
  }

  // The decision is committed: a failed follow-up is logged, never reported
  // as a failed decision (a retry would skip the order and never release it).
  if (decision === "Approved") {
    const released = await Result.tryPromise({
      try: () => releaseApprovedPurchaseOrder(ctx, input),
      catch: (error) => error
    });
    if (released.isErr()) {
      logger.error("Failed to release a purchase order after approval", {
        purchaseOrderId,
        error: released.error
      });
    }
  }
  // The rejection stands; the order is Rejected with the edit's values, and
  // someone has to correct the lines or reopen it.
  const warning =
    rejected?.data?.versionKept && !rejected.data.restored
      ? "Rejected, but the approved version could not be put back, so the order is Rejected with the edited values. Correct the lines, or reopen it."
      : null;
  return { purchaseOrderId, decision, warning };
}
/** Whether approval request `id` of the context's company is still pending.
 *  A failed read answers true, so the caller reports a failure rather than a
 *  skip. */
export async function isPendingApprovalRequest(
  ctx: ServiceContext,
  id: string
): Promise<boolean> {
  const request = await ctx.asSystem.supabase
    .from("approvalRequest")
    .select("status")
    .eq("id", id)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  return request.error ? true : request.data?.status === "Pending";
}

// ── Purchasing planning ─────────────────────────────────────────────────────

/** Sums forecasts that land on the same (item, location, period). */
export function deduplicateForecasts<
  T extends {
    itemId: string;
    locationId: string;
    periodId: string;
    planningSegmentId: string;
    forecastQuantity: number;
  }
>(forecasts: T[]): T[] {
  const map = new Map<string, T>();
  for (const forecast of forecasts) {
    const key = [
      forecast.itemId,
      forecast.locationId,
      forecast.periodId,
      forecast.planningSegmentId
    ].join("\u001f");
    const existing = map.get(key);
    if (existing) {
      existing.forecastQuantity += forecast.forecastQuantity;
    } else {
      map.set(key, { ...forecast });
    }
  }
  return Array.from(map.values());
}

/** How many of `requested` worklist rows a dismiss, reopen or assign changed,
 *  as the message; a refusal when none did. */
export function worklistChange(
  ctx: ServiceContext,
  verb: "Dismissed" | "Reopened" | "Assigned",
  changed: number,
  requested: number
) {
  if (changed === 0) {
    const what = {
      Dismissed: "dismiss",
      Reopened: "reopen",
      Assigned: "assign"
    }[verb];
    return new ConflictError({
      message: `Nothing to ${what} — these actions changed since the page loaded`
    });
  }
  return {
    changed,
    message: `${verb} ${changed} planning action${changed === 1 ? "" : "s"}${
      changed < requested
        ? `; ${requested - changed} changed since the page loaded`
        : ""
    }`
  };
}
export const finalizeSupplierQuoteInput = z.object({
  supplierQuoteId: z.string()
});

/**
 * Marks a supplier quote Active and copies its prices into the supplier's
 * price list, in one transaction: a supplier part per quoted item (created
 * when the supplier has none), one price break per quoted quantity, and the
 * lowest quoted price as the part's own.
 *
 * Prices are recorded as quoted — per purchase unit, in the quote's currency.
 * A part created here takes the quote's currency; an existing part in another
 * currency gets the price converted into its own.
 */
export async function finalizeSupplierQuote(
  ctx: ServiceContext,
  raw: z.input<typeof finalizeSupplierQuoteInput>
) {
  const { supplierQuoteId } = finalizeSupplierQuoteInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  await db.transaction().execute(async (trx) => {
    const quote = await trx
      .selectFrom("supplierQuote")
      .select(["id", "status", "supplierId", "currencyCode", "exchangeRate"])
      .where("id", "=", supplierQuoteId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!quote)
      throw new NotFoundError({ message: "Supplier quote not found" });
    if (!quote.supplierId) {
      throw new ValidationError({
        message: "Supplier quote has no supplier"
      });
    }
    const supplierId = quote.supplierId;

    const lines = await selectRows(
      trx,
      "supplierQuoteLine",
      { supplierQuoteId, companyId },
      {
        columns: [
          "id",
          "itemId",
          "supplierPartId",
          "purchaseUnitOfMeasureCode",
          "conversionFactor"
        ],
        orderBy: ["sortOrder", "id"]
      }
    );
    const prices = await many(trx, "supplierQuoteLinePrice", {
      supplierQuoteId,
      companyId
    });
    const pricesByLine = groupBy(
      prices.data,
      (price) => price.supplierQuoteLineId
    );

    // Every line needs one quantity with a price and a lead time: a price
    // list entry without either is worse than none.
    const unpriced = lines.find(
      (line) =>
        !(pricesByLine[line.id] ?? []).some(
          (price) => price.supplierUnitPrice && price.leadTime
        )
    );
    if (unpriced) {
      const item = unpriced.itemId
        ? await trx
            .selectFrom("item")
            .select("readableIdWithRevision")
            .where("id", "=", unpriced.itemId)
            .where("companyId", "=", companyId)
            .executeTakeFirst()
        : undefined;
      throw new ValidationError({
        message: `Line ${item?.readableIdWithRevision ?? unpriced.id} must have at least one quantity with price and lead time`
      });
    }

    const activated = await trx
      .updateTable("supplierQuote")
      .set({
        status: "Active",
        updatedAt: datetime.timestamp(),
        updatedBy: userId
      })
      .where("id", "=", supplierQuoteId)
      .where("companyId", "=", companyId)
      .where("status", "in", supplierQuoteStatus.from("Active"))
      .returning("id")
      .executeTakeFirst();
    if (!activated) {
      throw new ValidationError({
        message: supplierQuoteStatus.refusal(quote.status, "Active")
      });
    }

    const pricedLines = lines.flatMap((line) => {
      const linePrices = pricesByLine[line.id] ?? [];
      return line.itemId && linePrices.length > 0
        ? [{ ...line, itemId: line.itemId, prices: linePrices }]
        : [];
    });
    if (pricedLines.length === 0) return;

    // An item the supplier already has a part for keeps that part as it is.
    await trx
      .insertInto("supplierPart")
      .values(
        pricedLines.map((line) => ({
          itemId: line.itemId,
          supplierId,
          supplierPartId: line.supplierPartId ?? undefined,
          supplierUnitOfMeasureCode:
            line.purchaseUnitOfMeasureCode ?? undefined,
          conversionFactor: line.conversionFactor ?? 1,
          currencyCode: quote.currencyCode,
          companyId,
          createdBy: userId
        }))
      )
      .onConflict((oc) =>
        oc.columns(["itemId", "supplierId", "companyId"]).doNothing()
      )
      .execute();

    const supplierParts = await trx
      .selectFrom("supplierPart")
      .select(["id", "itemId", "currencyCode"])
      .where("supplierId", "=", supplierId)
      .where("companyId", "=", companyId)
      .where("itemId", "in", [
        ...new Set(pricedLines.map((line) => line.itemId))
      ])
      .execute();
    const supplierPartByItem = new Map(
      supplierParts.map((part) => [part.itemId, part])
    );
    const converter = await getSupplierPartPriceConverter(
      trx,
      companyId,
      {
        currencyCode: quote.currencyCode,
        exchangeRate: quote.exchangeRate ?? 1
      },
      supplierParts.map((part) => part.currencyCode)
    );

    // Keyed by (part, quantity): when two lines quote one item at one
    // quantity the later line wins, as it did when these were written in turn.
    const priceBreaks = new Map<
      string,
      {
        supplierPartId: string;
        quantity: number;
        supplierUnitPrice: number;
        leadTime: number;
      }
    >();
    const updatedAt = datetime.timestamp();

    const supplierPartUpdates: {
      id: string;
      data: Database["public"]["Tables"]["supplierPart"]["Update"];
    }[] = [];
    for (const line of pricedLines) {
      const supplierPart = supplierPartByItem.get(line.itemId);
      if (!supplierPart) {
        throw new InternalError({
          message: "Failed to create supplier part"
        });
      }
      const supplierPartId = supplierPart.id;
      // Quote prices are per purchase unit, the basis a supplier part keeps.
      const toPartCurrency = (price: number) =>
        converter.toPartCurrency(price, supplierPart.currencyCode);

      for (const price of line.prices) {
        if (!price.supplierUnitPrice) continue;
        const quantity = price.quantity ?? 1;
        priceBreaks.set(`${supplierPartId}:${quantity}`, {
          supplierPartId,
          quantity,
          supplierUnitPrice: toPartCurrency(price.supplierUnitPrice),
          leadTime: price.leadTime ?? 0
        });
      }

      const bestPrice = line.prices
        .filter((price) => !!price.supplierUnitPrice)
        .sort((a, b) => a.supplierUnitPrice - b.supplierUnitPrice)[0];
      if (bestPrice) {
        supplierPartUpdates.push({
          id: supplierPartId,
          data: {
            supplierUnitPrice: toPartCurrency(bestPrice.supplierUnitPrice),
            minimumOrderQuantity: bestPrice.quantity ?? 1
          }
        });
      }
    }
    await updateRowsById(trx, "supplierPart", companyId, supplierPartUpdates);

    if (priceBreaks.size > 0) {
      await trx
        .insertInto("supplierPartPrice")
        .values(
          [...priceBreaks.values()].map((priceBreak) => ({
            ...priceBreak,
            sourceType: "Quote" as const,
            sourceDocumentId: supplierQuoteId,
            companyId,
            createdBy: userId,
            updatedBy: userId,
            updatedAt
          }))
        )
        .onConflict((oc) =>
          oc.columns(["supplierPartId", "quantity"]).doUpdateSet((eb) => ({
            supplierUnitPrice: eb.ref("excluded.supplierUnitPrice"),
            leadTime: eb.ref("excluded.leadTime"),
            sourceType: eb.ref("excluded.sourceType"),
            sourceDocumentId: eb.ref("excluded.sourceDocumentId"),
            companyId: eb.ref("excluded.companyId"),
            createdBy: eb.ref("excluded.createdBy"),
            updatedBy: eb.ref("excluded.updatedBy"),
            updatedAt: eb.ref("excluded.updatedAt")
          }))
        )
        .execute();
    }
  });

  return { success: true };
}
export const finalizePurchasingRfqInput = z.object({
  rfqId: z.string(),
  // The part files each new supplier quote is shared with.
  sharedFilePaths: z.array(z.string()).default([])
});

const ITEM_TYPES = [
  "Part",
  "Material",
  "Tool",
  "Consumable",
  "Service"
] as const;

export type FinalizedSupplierQuote = {
  id: string;
  supplierQuoteId: string;
  supplierId: string;
  externalLinkId: string;
};

/**
 * Sends a purchasing RFQ out: one Draft supplier quote per RFQ supplier, each
 * with its share link and a line per RFQ line that names an item, then the RFQ
 * is marked Requested. One transaction — a failure leaves no quotes behind,
 * and only a Draft RFQ is finalized, so a repeated request creates nothing.
 */
export async function finalizePurchasingRfq(
  ctx: ServiceContext,
  raw: z.input<typeof finalizePurchasingRfqInput>
) {
  const { rfqId, sharedFilePaths } = finalizePurchasingRfqInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const quotes = await db.transaction().execute(async (trx) => {
    // Locked: a second submit waits here, then finds the RFQ Requested.
    const rfq = await trx
      .selectFrom("purchasingRfq")
      .select(["id", "status"])
      .where("id", "=", rfqId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!rfq) throw new NotFoundError({ message: "RFQ not found" });
    if (rfq.status !== "Draft") {
      throw new ValidationError({
        message: `Only a draft RFQ can be finalized; this one is ${rfq.status}`
      });
    }

    const suppliers = await trx
      .selectFrom("purchasingRfqSupplier")
      .select("supplierId")
      .where("purchasingRfqId", "=", rfqId)
      .where("companyId", "=", companyId)
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
    if (suppliers.length === 0) {
      throw new ValidationError({
        message: "No suppliers found for this RFQ"
      });
    }

    const lines = await selectRows(
      trx,
      "purchasingRfqLines",
      { purchasingRfqId: rfqId, companyId },
      { orderBy: ["order"] }
    );
    if (lines.length === 0) {
      throw new ValidationError({
        message: "No line items found for this RFQ"
      });
    }
    // supplierQuoteLine.itemId is NOT NULL
    const quotableLines = lines.flatMap((line) =>
      line.itemId ? [{ ...line, itemId: line.itemId }] : []
    );

    const created: FinalizedSupplierQuote[] = [];
    for (const { supplierId } of suppliers) {
      const supplierQuoteId = await getNextSequence(
        trx,
        "supplierQuote",
        companyId
      );
      const interaction = await trx
        .insertInto("supplierInteraction")
        .values({ companyId, supplierId })
        .returning("id")
        .executeTakeFirstOrThrow();
      const now = datetime.timestamp();
      const quote = await trx
        .insertInto("supplierQuote")
        .values({
          supplierQuoteId,
          supplierId,
          supplierInteractionId: interaction.id,
          status: "Draft",
          exchangeRate: 1,
          exchangeRateUpdatedAt: now,
          quotedDate: now,
          supplierQuoteType: "Purchase",
          sharedFilePaths,
          companyId,
          createdBy: userId,
          updatedBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      const externalLink = await trx
        .insertInto("externalLink")
        .values({
          documentType: "SupplierQuote",
          documentId: quote.id,
          supplierId,
          companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .updateTable("supplierQuote")
        .set({ externalLinkId: externalLink.id })
        .where("id", "=", quote.id)
        .where("companyId", "=", companyId)
        .execute();

      if (quotableLines.length > 0) {
        await trx
          .insertInto("supplierQuoteLine")
          .values(
            quotableLines.map((line, index) => ({
              supplierQuoteId: quote.id,
              supplierQuoteLineType: ITEM_TYPES.some(
                (type) => type === line.itemType
              )
                ? (line.itemType as string)
                : "Part",
              itemId: line.itemId,
              description: line.description ?? "",
              quantity: line.quantity ?? [1],
              inventoryUnitOfMeasureCode:
                line.inventoryUnitOfMeasureCode ?? "EA",
              purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode ?? "EA",
              conversionFactor: line.conversionFactor ?? 1,
              sortOrder: index + 1,
              companyId,
              createdBy: userId
            }))
          )
          .execute();
      }

      await trx
        .insertInto("purchasingRfqToSupplierQuote")
        .values({
          purchasingRfqId: rfqId,
          supplierQuoteId: quote.id,
          companyId
        })
        .execute();

      created.push({
        id: quote.id,
        supplierQuoteId,
        supplierId,
        externalLinkId: externalLink.id
      });
    }

    await trx
      .updateTable("purchasingRfq")
      .set({
        status: "Requested",
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", rfqId)
      .where("companyId", "=", companyId)
      .where("status", "in", purchasingRfqStatus.from("Requested", ["Draft"]))
      .execute();

    return created;
  });

  return { quotes };
}
const updatePurchasedPricesLogger = getLogger(
  "erp",
  "purchasing",
  "update-purchased-prices"
);

export const updatePurchasedPricesInput = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("purchaseOrder"),
    purchaseOrderId: z.string(),
    updatePrices: z.boolean().optional(),
    updateLeadTimes: z.boolean().optional()
  }),
  z.object({
    source: z.literal("purchaseInvoice"),
    invoiceId: z.string(),
    updatePrices: z.boolean().optional(),
    updateLeadTimes: z.boolean().optional()
  })
]);

interface PurchaseLineData {
  itemId: string | null;
  jobOperationId: string | null;
  /** Base currency, per purchase unit. */
  unitPrice: number;
  /** The document's currency, per purchase unit — what the supplier charged. */
  supplierUnitPrice: number;
  quantity: number;
  conversionFactor: number | null;
  purchaseUnitOfMeasureCode: string | null;
}

/** Whole days from order to delivery (`YYYY-MM-DD` each); 0 when either is unparseable. */
const calculateLeadTimeInDays = (
  orderDate: string,
  deliveryDate: string
): number => {
  try {
    return Math.max(0, parseDate(deliveryDate).compare(parseDate(orderDate)));
  } catch {
    return 0;
  }
};

export const updatePurchasedPricesPermission = Permissions.Purchasing
  .PurchaseOrders.Edit satisfies PermissionRule<
  z.output<typeof updatePurchasedPricesInput>
>;

export async function updatePurchasedPrices(
  ctx: ServiceContext,
  raw: z.input<typeof updatePurchasedPricesInput>
) {
  const parsedPayload = updatePurchasedPricesInput.parse(raw);

  const { source } = parsedPayload;
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const shouldUpdatePrices = parsedPayload.updatePrices ?? true;
  const shouldUpdateLeadTimes = parsedPayload.updateLeadTimes ?? false;

  updatePurchasedPricesLogger.info("update-purchased-prices", {
    source,
    companyId,
    shouldUpdatePrices,
    shouldUpdateLeadTimes
  });

  let supplierId: string;
  let lines: PurchaseLineData[];
  let documentCurrency: { currencyCode: string | null; exchangeRate: number };

  switch (source) {
    case "purchaseOrder": {
      const { purchaseOrderId } = parsedPayload;

      updatePurchasedPricesLogger.info("update-purchased-prices", {
        source,
        purchaseOrderId,
        companyId
      });

      const [purchaseOrder, purchaseOrderLines] = await inOrder([
        () =>
          maybeSingle(db, "purchaseOrder", {
            id: purchaseOrderId,
            companyId
          }),
        () => many(db, "purchaseOrderLine", { purchaseOrderId, companyId })
      ]);

      if (purchaseOrder.error) throw new Error("Failed to fetch purchaseOrder");
      if (!purchaseOrder.data)
        throw new NotFoundError({ message: "Purchase order not found" });
      if (purchaseOrderLines.error)
        throw new Error("Failed to fetch purchase order lines");
      if (!purchaseOrder.data.supplierId)
        throw new Error("Purchase order has no supplier");

      supplierId = purchaseOrder.data.supplierId;
      documentCurrency = {
        currencyCode: purchaseOrder.data.currencyCode,
        exchangeRate: purchaseOrder.data.exchangeRate ?? 1
      };
      lines = purchaseOrderLines.data
        .map((line) => ({
          itemId: line.itemId,
          jobOperationId: null,
          unitPrice: line.unitPrice ?? 0,
          supplierUnitPrice: line.supplierUnitPrice ?? 0,
          quantity: (line.purchaseQuantity ?? 0) * (line.conversionFactor ?? 1),
          conversionFactor: line.conversionFactor,
          purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode
        }))
        .filter((line) => line.quantity > 0);

      if (shouldUpdatePrices) {
        const today = datetime
          .today(await getCompanyTimeZone(db, companyId))
          .toString();

        // Delete any existing cost ledger entries for this PO (handles re-finalization)
        await db
          .deleteFrom("costLedger")
          .where("documentType", "=", "Purchase Order")
          .where("documentId", "=", purchaseOrderId)
          .where("companyId", "=", companyId)
          .execute();

        // Create new cost ledger entries for each line item. These are
        // planning/cost-history rows, NOT inventory layers — real layers
        // are created at receipt posting. remainingQuantity stays 0 so
        // FIFO/LIFO consumption can never eat unreceived stock.
        const costLedgerInserts = lines
          .filter((line) => line.itemId && line.unitPrice !== 0)
          .map((line) => ({
            itemLedgerType: "Purchase" as const,
            costLedgerType: "Direct Cost" as const,
            adjustment: false,
            documentType: "Purchase Order" as const,
            documentId: purchaseOrderId,
            itemId: line.itemId!,
            quantity: line.quantity,
            cost:
              (line.quantity / (line.conversionFactor ?? 1)) * line.unitPrice,
            remainingQuantity: 0,
            postingDate: today,
            supplierId,
            companyId
          }));

        if (costLedgerInserts.length > 0) {
          await db.insertInto("costLedger").values(costLedgerInserts).execute();
        }
      }

      break;
    }

    case "purchaseInvoice": {
      const { invoiceId } = parsedPayload;

      updatePurchasedPricesLogger.info("update-purchased-prices", {
        source,
        invoiceId,
        companyId
      });

      const [purchaseInvoice, purchaseInvoiceLines] = await inOrder([
        () => maybeSingle(db, "purchaseInvoice", { id: invoiceId, companyId }),
        () => many(db, "purchaseInvoiceLine", { invoiceId, companyId })
      ]);

      if (purchaseInvoice.error)
        throw new Error("Failed to fetch purchaseInvoice");
      if (!purchaseInvoice.data)
        throw new NotFoundError({ message: "Purchase invoice not found" });
      if (purchaseInvoiceLines.error)
        throw new Error("Failed to fetch invoice lines");
      if (!purchaseInvoice.data.supplierId)
        throw new Error("Purchase invoice has no supplier");

      supplierId = purchaseInvoice.data.supplierId;
      documentCurrency = {
        currencyCode: purchaseInvoice.data.currencyCode,
        exchangeRate: purchaseInvoice.data.exchangeRate ?? 1
      };
      lines = purchaseInvoiceLines.data
        .map((line) => ({
          itemId: line.itemId,
          jobOperationId: line.jobOperationId,
          unitPrice: line.unitPrice ?? 0,
          supplierUnitPrice: line.supplierUnitPrice ?? 0,
          quantity: (line.quantity ?? 0) * (line.conversionFactor ?? 1),
          conversionFactor: line.conversionFactor,
          purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode
        }))
        .filter((line) => line.quantity > 0);
      break;
    }
  }

  const itemIds = Array.from(
    new Set(
      lines
        .filter((line) => Boolean(line.itemId))
        .map((line) => line.itemId as string)
    )
  );

  // Rolling one-year window over postingDate, anchored on the company's
  // calendar day (postingDate itself is company-tz derived).
  const dateOneYearAgo = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .subtract({ years: 1 })
    .toString();

  const itemCostUpdates: Database["public"]["Tables"]["itemCost"]["Update"][] =
    [];
  const itemReplenishmentUpdates: Database["public"]["Tables"]["itemReplenishment"]["Update"][] =
    [];
  const supplierPartInserts: Database["public"]["Tables"]["supplierPart"]["Insert"][] =
    [];
  const supplierPartUpdates: Database["public"]["Tables"]["supplierPart"]["Update"][] =
    [];

  const jobOperationUpdates: Database["public"]["Tables"]["jobOperation"]["Update"][] =
    [];

  const historicalPartCosts: Record<
    string,
    { quantity: number; cost: number }
  > = {};
  const historicalPartLeadTimes: Record<
    string,
    { quantity: number; weightedLeadTime: number }
  > = {};

  let supplierPartRows: Database["public"]["Tables"]["supplierPart"]["Row"][] =
    [];

  if (shouldUpdatePrices && itemIds.length > 0) {
    // Aggregate in SQL: fetching raw rows through PostgREST silently caps
    // at 1000, which skewed the weighted average for high-volume items.
    const [costLedgerTotals, supplierParts] = await inOrder([
      () =>
        db
          .selectFrom("costLedger")
          .select(({ fn }) => [
            "itemId",
            // Adjustment child rows (invoice-vs-receipt price corrections)
            // carry cost but no additional physical quantity, so they count
            // toward cost but not quantity.
            sql<number>`sum(case when "adjustment" then 0 else "quantity" end)`.as(
              "quantity"
            ),
            fn.sum<number>("cost").as("cost")
          ])
          .where("itemId", "in", itemIds)
          .where("companyId", "=", companyId)
          .where("postingDate", ">=", dateOneYearAgo)
          .groupBy("itemId")
          .execute(),
      () => many(db, "supplierPart", { supplierId, itemId: itemIds, companyId })
    ]);

    if (supplierParts.error) {
      throw new Error("Failed to fetch supplier parts");
    }

    supplierPartRows = supplierParts.data ?? [];

    costLedgerTotals.forEach((row) => {
      if (row.itemId) {
        historicalPartCosts[row.itemId] = {
          quantity: Number(row.quantity ?? 0),
          cost: Number(row.cost ?? 0)
        };
      }
    });
  }

  if (shouldUpdateLeadTimes && itemIds.length > 0) {
    const receipts = await many(
      db,
      "receipt",
      {
        companyId,
        sourceDocument: "Purchase Order",
        postingDate: gte(dateOneYearAgo)
      },
      { columns: ["id", "postingDate", "sourceDocumentId"] }
    );

    if (receipts.error) {
      throw new Error("Failed to fetch historical receipts");
    }

    const receiptIds = receipts.data?.map((receipt) => receipt.id) ?? [];
    const purchaseOrderIds = Array.from(
      new Set(
        (receipts.data ?? [])
          .map((receipt) => receipt.sourceDocumentId)
          .filter((id): id is string => Boolean(id))
      )
    );

    if (receiptIds.length > 0 && purchaseOrderIds.length > 0) {
      const [receiptLines, purchaseOrders] = await inOrder([
        () =>
          many(
            db,
            "receiptLine",
            { receiptId: receiptIds, itemId: itemIds, companyId },
            {
              columns: [
                "receiptId",
                "itemId",
                "receivedQuantity",
                "conversionFactor"
              ]
            }
          ),
        () =>
          many(
            db,
            "purchaseOrder",
            { id: purchaseOrderIds, companyId },
            { columns: ["id", "orderDate"] }
          )
      ]);

      if (receiptLines.error) {
        throw new Error("Failed to fetch historical receipt lines");
      }
      if (purchaseOrders.error) {
        throw new Error("Failed to fetch historical purchase orders");
      }

      const receiptsById = (receipts.data ?? []).reduce<
        Record<string, { postingDate: string; sourceDocumentId: string | null }>
      >((acc, receipt) => {
        if (receipt.postingDate) {
          acc[receipt.id] = {
            postingDate: receipt.postingDate,
            sourceDocumentId: receipt.sourceDocumentId
          };
        }
        return acc;
      }, {});

      const purchaseOrdersById = purchaseOrders.data.reduce<
        Record<string, { orderDate: string | null }>
      >((acc, row) => {
        acc[row.id] = { orderDate: row.orderDate };
        return acc;
      }, {});

      receiptLines.data.forEach((line) => {
        if (!line.itemId) return;

        const receipt = receiptsById[line.receiptId];
        if (!receipt?.sourceDocumentId) return;

        const orderDate =
          purchaseOrdersById[receipt.sourceDocumentId]?.orderDate;
        if (!orderDate || !receipt.postingDate) return;

        const safeConversionFactor =
          line.conversionFactor && line.conversionFactor > 0
            ? line.conversionFactor
            : 1;
        const quantity = Math.abs(
          (line.receivedQuantity ?? 0) / safeConversionFactor
        );
        if (quantity <= 0) return;

        const leadTimeInDays = calculateLeadTimeInDays(
          orderDate,
          receipt.postingDate
        );

        historicalPartLeadTimes[line.itemId] ??= {
          quantity: 0,
          weightedLeadTime: 0
        };
        const history = historicalPartLeadTimes[line.itemId]!;
        history.quantity += quantity;
        history.weightedLeadTime += leadTimeInDays * quantity;
      });
    }
  }

  // The supplier part records what the supplier charged, in its own
  // currency: copied exactly when it matches the document's, converted at
  // today's rate when it does not.
  const priceConverter =
    shouldUpdatePrices && itemIds.length > 0
      ? await getSupplierPartPriceConverter(
          db,
          companyId,
          documentCurrency,
          supplierPartRows
            .filter((sp) => sp.supplierId === supplierId)
            .map((sp) => sp.currencyCode)
        )
      : null;

  lines.forEach((line) => {
    if (line.itemId && !line.jobOperationId) {
      const costHistory = historicalPartCosts[line.itemId];
      const hasLeadTimeHistory =
        (historicalPartLeadTimes[line.itemId]?.quantity ?? 0) > 0;

      if (
        shouldUpdatePrices &&
        line.unitPrice !== 0 &&
        costHistory &&
        costHistory.quantity > 0
      ) {
        itemCostUpdates.push({
          itemId: line.itemId,
          unitCost: costHistory.cost / costHistory.quantity,
          updatedBy: "system"
        });

        const supplierPart = supplierPartRows.find(
          (sp) => sp.itemId === line.itemId && sp.supplierId === supplierId
        );

        if (supplierPart && supplierPart.id) {
          supplierPartUpdates.push({
            id: supplierPart.id,
            supplierUnitPrice: priceConverter!.toPartCurrency(
              line.supplierUnitPrice,
              supplierPart.currencyCode
            ),
            conversionFactor: line.conversionFactor ?? 1,
            supplierUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
            updatedBy: "system"
          });
        } else {
          supplierPartInserts.push({
            itemId: line.itemId,
            supplierId: supplierId,
            supplierUnitPrice: line.supplierUnitPrice,
            currencyCode: documentCurrency.currencyCode,
            conversionFactor: line.conversionFactor ?? 1,
            supplierUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
            createdBy: "system",
            companyId
          });
        }
      }

      if (shouldUpdatePrices || (shouldUpdateLeadTimes && hasLeadTimeHistory)) {
        const itemReplenishmentUpdate: Database["public"]["Tables"]["itemReplenishment"]["Update"] =
          {
            itemId: line.itemId,
            updatedBy: "system"
          };

        if (shouldUpdatePrices) {
          itemReplenishmentUpdate.preferredSupplierId = supplierId;
          itemReplenishmentUpdate.purchasingUnitOfMeasureCode =
            line.purchaseUnitOfMeasureCode;
          itemReplenishmentUpdate.conversionFactor = line.conversionFactor ?? 1;
        }

        const history = historicalPartLeadTimes[line.itemId];
        if (shouldUpdateLeadTimes && hasLeadTimeHistory && history) {
          itemReplenishmentUpdate.leadTime = Math.round(
            history.weightedLeadTime / history.quantity
          );
        }

        itemReplenishmentUpdates.push(itemReplenishmentUpdate);
      }
    }

    if (shouldUpdatePrices && line.jobOperationId && line.unitPrice !== 0) {
      jobOperationUpdates.push({
        id: line.jobOperationId,
        operationMinimumCost: 0,
        operationUnitCost: line.unitPrice ?? 0,
        updatedBy: "system"
      });
    }
  });

  await db.transaction().execute(async (trx) => {
    if (itemCostUpdates.length > 0) {
      for await (const itemCostUpdate of itemCostUpdates) {
        await trx
          .updateTable("itemCost")
          .set(itemCostUpdate)
          .where("itemId", "=", itemCostUpdate.itemId!)
          .where("companyId", "=", companyId)
          // An Average item's unit cost is its moving average, kept by the
          // receipts and invoices that move its value; a year of purchase
          // history is not what is on hand.
          .where("costingMethod", "!=", "Average")
          .execute();
      }
    }

    if (jobOperationUpdates.length > 0) {
      await updateRowsById(
        trx,
        "jobOperation",
        companyId,
        jobOperationUpdates.map((update) => ({ id: update.id!, data: update }))
      );
    }

    if (supplierPartInserts.length > 0) {
      await trx
        .insertInto("supplierPart")
        .values(supplierPartInserts)
        .onConflict((oc) =>
          oc.columns(["itemId", "supplierId", "companyId"]).doUpdateSet({
            supplierUnitPrice: (eb) => eb.ref("excluded.supplierUnitPrice"),
            currencyCode: (eb) => eb.ref("excluded.currencyCode"),
            conversionFactor: (eb) => eb.ref("excluded.conversionFactor"),
            supplierUnitOfMeasureCode: (eb) =>
              eb.ref("excluded.supplierUnitOfMeasureCode"),
            updatedBy: "system"
          })
        )
        .execute();
    }

    if (supplierPartUpdates.length > 0) {
      await updateRowsById(
        trx,
        "supplierPart",
        companyId,
        supplierPartUpdates.map((update) => ({ id: update.id!, data: update }))
      );
    }

    if (itemReplenishmentUpdates.length > 0) {
      for await (const itemReplenishmentUpdate of itemReplenishmentUpdates) {
        await trx
          .updateTable("itemReplenishment")
          .set(itemReplenishmentUpdate)
          .where("itemId", "=", itemReplenishmentUpdate.itemId!)
          .where("companyId", "=", companyId)
          .execute();
      }
    }
  });

  return { success: true };
}
export type Db = Kysely<KyselyDatabase>;
type Enums = Database["public"]["Enums"];

/** The lease header: the term and the payment terms every asset shares. */
export type LeaseRow = {
  id: string;
  leaseId: string;
  status: Enums["leaseStatus"];
  name: string | null;
  supplierId: string;
  locationId: string | null;
  commencementDate: string;
  /** Null is open-ended: every asset is short-term. */
  endDate: string | null;
  invoiceFromDate: string;
  paymentFrequency: Enums["leasePaymentFrequency"];
  paymentTiming: Enums["rentalBillingTiming"];
  annualEscalationPercent: number;
  discountRate: number;
  currencyCode: string;
  commencementJournalId: string | null;
};

/** One leased asset: a separate lease component (ASC 842-10-15-28), with its
 *  own payment, classification inputs, classification and measurement. */
export type LeaseLineRow = {
  id: string;
  description: string;
  serialNumber: string | null;
  locationId: string | null;
  paymentAmount: number;
  fairValue: number | null;
  economicLifeMonths: number | null;
  ownershipTransfers: boolean;
  specializedAsset: boolean;
  purchaseOptionAmount: number | null;
  purchaseOptionReasonablyCertain: boolean;
  status: Enums["leaseLineStatus"];
  lesseeClassification: Enums["lesseeClassification"] | null;
  classificationOverride: Enums["lesseeClassification"] | null;
  initialLiability: number | null;
  rouAssetCost: number | null;
};

const num = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

/**
 * Re-read under the caller's company and lock: the id comes from the payload,
 * and the permission check proves nothing about it. The lock serializes two
 * actions on one lease (a double-clicked Activate, a Modify racing a
 * Terminate of one asset). DATE columns are selected as text — the lease
 * math works on `YYYY-MM-DD` strings.
 */
export async function lockLease(
  trx: Trx,
  companyId: string,
  id: string
): Promise<LeaseRow> {
  const lease = await trx
    .selectFrom("lease")
    .select([
      "id",
      "leaseId",
      "status",
      "name",
      "supplierId",
      "locationId",
      sql<string>`"commencementDate"::text`.as("commencementDate"),
      sql<string | null>`"endDate"::text`.as("endDate"),
      sql<string>`"invoiceFromDate"::text`.as("invoiceFromDate"),
      "paymentFrequency",
      "paymentTiming",
      "annualEscalationPercent",
      "discountRate",
      "currencyCode",
      "commencementJournalId"
    ])
    .where("id", "=", id)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirst();
  if (!lease) throw new NotFoundError({ message: "Lease not found" });
  return {
    ...lease,
    annualEscalationPercent: Number(lease.annualEscalationPercent),
    discountRate: Number(lease.discountRate)
  };
}

/** The lease's assets in their order. The lease row's lock covers them:
 *  every writer of a line locks the lease first. */
export async function readLines(
  trx: Trx,
  companyId: string,
  leaseId: string
): Promise<LeaseLineRow[]> {
  const rows = await trx
    .selectFrom("leaseLine")
    .select([
      "id",
      "description",
      "serialNumber",
      "locationId",
      "paymentAmount",
      "fairValue",
      "economicLifeMonths",
      "ownershipTransfers",
      "specializedAsset",
      "purchaseOptionAmount",
      "purchaseOptionReasonablyCertain",
      "status",
      "lesseeClassification",
      "classificationOverride",
      "initialLiability",
      "rouAssetCost"
    ])
    .where("leaseId", "=", leaseId)
    .where("companyId", "=", companyId)
    .orderBy("sortOrder")
    .orderBy("createdAt")
    .execute();
  return rows.map((row) => ({
    ...row,
    paymentAmount: Number(row.paymentAmount),
    fairValue: num(row.fairValue),
    economicLifeMonths: num(row.economicLifeMonths),
    purchaseOptionAmount: num(row.purchaseOptionAmount),
    initialLiability: num(row.initialLiability),
    rouAssetCost: num(row.rouAssetCost)
  }));
}

/** The one asset of the lease the payload names, or a 404. */
export function findLine(lines: LeaseLineRow[], id: string): LeaseLineRow {
  const line = lines.find((row) => row.id === id);
  if (!line) throw new NotFoundError({ message: "Leased asset not found" });
  return line;
}

/** The classification of an asset past Draft. Activation stores one for
 *  every asset, so a missing one is a broken row, not a default. */
export function classificationOf(
  line: Pick<LeaseLineRow, "description" | "lesseeClassification">
): Enums["lesseeClassification"] {
  if (!line.lesseeClassification) {
    throw new Error(`${line.description} has no lessee classification`);
  }
  return line.lesseeClassification;
}

export type LeasePaymentRow = {
  id: string;
  leaseLineId: string;
  paymentType: Enums["leasePaymentType"];
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  amount: number;
  status: Enums["leasePaymentStatus"];
};

export async function readPayments(
  trx: Trx,
  companyId: string,
  leaseId: string
): Promise<LeasePaymentRow[]> {
  const rows = await trx
    .selectFrom("leasePayment")
    .select([
      "id",
      "leaseLineId",
      "paymentType",
      sql<string>`"periodStart"::text`.as("periodStart"),
      sql<string>`"periodEnd"::text`.as("periodEnd"),
      sql<string>`"dueDate"::text`.as("dueDate"),
      "amount",
      "status"
    ])
    .where("leaseId", "=", leaseId)
    .where("companyId", "=", companyId)
    .orderBy("dueDate")
    .execute();
  return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
}

export type LesseeAccounting = {
  // Provisional before the company's accounting cutover, Posted after it.
  postingStatus: AutomaticJournalStatus;
  accounts: LesseeAccounts;
  // active dimensions for the company group, entityType → dimension id
  dimensionMap: Map<string, string>;
};

export const LESSEE_ACCOUNTS_REQUIRED =
  "Set the lease (lessee) accounts in Accounting → Default Accounts before activating a lease";

const LESSEE_DEFAULT_COLUMNS = [
  "rightOfUseAssetAccount",
  "accumulatedRightOfUseAmortizationAccount",
  "leaseLiabilityAccount",
  "operatingLeaseExpenseAccount",
  "rightOfUseAmortizationExpenseAccount",
  "leaseInterestExpenseAccount",
  "assetGainOnDisposalAccount",
  "assetLossOnDisposalAccount"
] as const;

/** The lessee lease accounts with their classes, and the dimensions. Every
 *  account is required — the migration seeds and maps them for every
 *  company — because the schedule rows name them and are never re-pointed. */
export async function loadLesseeAccounting(
  trx: Trx,
  args: { companyId: string; companyGroupId: string | null }
): Promise<LesseeAccounting> {
  const { companyId } = args;
  const postingStatus = await journalPostingStatus(trx, companyId);
  const defaults = await trx
    .selectFrom("accountDefault")
    .select([...LESSEE_DEFAULT_COLUMNS])
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!defaults) throw new Error("Error getting account defaults");
  const ids = LESSEE_DEFAULT_COLUMNS.map((column) => defaults[column]);
  if (ids.some((id) => !id)) {
    throw new ValidationError({ message: LESSEE_ACCOUNTS_REQUIRED });
  }

  // `account` is group-scoped; the ids came from this company's defaults.
  const accounts = await trx
    .selectFrom("account")
    .select(["id", "class"])
    .where("id", "in", ids as string[])
    .execute();
  const classOf = (id: string): AccountClass => {
    const account = accounts.find((row) => row.id === id);
    if (!account?.class) {
      throw new ValidationError({
        message: `Account ${id} in the lease account defaults has no class. Set its class in Accounting → Chart of Accounts.`
      });
    }
    return account.class;
  };
  const account = (column: (typeof LESSEE_DEFAULT_COLUMNS)[number]) => {
    const id = defaults[column] as string;
    return { id, class: classOf(id) };
  };

  // Dimensions are configured per company group; a company outside one
  // tags nothing.
  const dimensions =
    args.companyGroupId === null
      ? []
      : await trx
          .selectFrom("dimension")
          .select(["id", "entityType"])
          .where("companyGroupId", "=", args.companyGroupId)
          .where("active", "=", true)
          .where("entityType", "in", ["Supplier", "Location"])
          .execute();

  return {
    postingStatus,
    accounts: {
      rightOfUseAsset: account("rightOfUseAssetAccount"),
      accumulatedRightOfUseAmortization: account(
        "accumulatedRightOfUseAmortizationAccount"
      ),
      leaseLiability: account("leaseLiabilityAccount"),
      operatingLeaseExpense: account("operatingLeaseExpenseAccount"),
      rightOfUseAmortizationExpense: account(
        "rightOfUseAmortizationExpenseAccount"
      ),
      leaseInterestExpense: account("leaseInterestExpenseAccount"),
      gain: account("assetGainOnDisposalAccount"),
      loss: account("assetLossOnDisposalAccount")
    },
    dimensionMap: new Map(
      dimensions.map((dimension) => [dimension.entityType, dimension.id])
    )
  };
}

/** One asset's balanced journal lines. */
export type AssetLines = {
  leaseLineId: string;
  /** The asset's location, else the lease's: the Location dimension. */
  locationId: string | null;
  lines: PostingLine[];
};

/** One 'Lease' journal from each asset's balanced lines: Provisional before
 *  the accounting cutover (no period), Posted after it in the period of its
 *  date (the next open period when that one is Locked or Closed). Every line
 *  carries the lease as its document and its asset line as the document
 *  line, tagged with Supplier and the asset's Location. Null when no asset
 *  has a line to post. */
export async function postLesseeJournal(
  trx: Trx,
  args: {
    accounting: LesseeAccounting;
    companyId: string;
    userId: string;
    postingDate: string;
    description: string;
    assets: AssetLines[];
    lease: Pick<LeaseRow, "id" | "supplierId">;
  }
): Promise<string | null> {
  const { accounting, companyId, userId } = args;
  const lines = args.assets.flatMap((asset) =>
    asset.lines.map((line) => ({ ...line, asset }))
  );
  if (lines.length === 0) return null;

  const period =
    accounting.postingStatus === "Posted"
      ? await resolveAccountingPeriod(
          trx,
          companyId,
          args.postingDate,
          "historical-with-shift"
        )
      : null;
  const journalId = await createAdjustmentJournal(trx, {
    companyId,
    accountingPeriodId: period?.id ?? null,
    status: accounting.postingStatus,
    description: args.description,
    postingDate: period?.postingDate ?? args.postingDate,
    userId,
    sourceType: "Lease"
  });

  const journalLineReference = nanoid();
  const journalLineIds = await allocateJournalLineIds(trx, lines.length);
  await trx
    .insertInto("journalLine")
    .values(
      lines.map((line, index) => ({
        id: journalLineIds[index],
        journalId,
        accountId: line.accountId,
        description: line.description,
        amount: round(line.amount),
        quantity: 1,
        documentType: "Lease" as const,
        documentId: args.lease.id,
        documentLineReference: line.asset.leaseLineId,
        journalLineReference,
        companyId
      }))
    )
    .execute();

  const dimensionInserts = buildJournalLineDimensionInserts({
    journalLineIds: journalLineIds as string[],
    meta: lines.map((line) => ({
      supplierId: args.lease.supplierId,
      locationId: line.asset.locationId
    })),
    dimensionMap: accounting.dimensionMap,
    companyId
  });
  if (dimensionInserts.length > 0) {
    await trx
      .insertInto("journalLineDimension")
      .values(dimensionInserts)
      .execute();
  }

  return journalId;
}

/** One asset's schedule from lease month `fromMonth` on: line `i` is lease
 *  month `fromMonth + i` of the lease that commenced on `commencementDate`. */
export type AssetSchedule = {
  leaseLineId: string;
  commencementDate: string;
  fromMonth: number;
  lines: LesseeScheduleLine[];
  classification: "Operating" | "Finance";
};

/**
 * Writes each asset's schedule lines, and two `revenueRecognitionSchedule`
 * rows per line (Interest and Amortization, each on its own accounts)
 * that the lease run posts. A row with no amount is not written. Rows
 * dated before `postedBefore` are written Posted with no journal, and their
 * lines with `postedAt`: their entries are in an opening balance, as the
 * enable's step 5 does for rows before the cutover.
 */
export async function writeSchedules(
  trx: Trx,
  args: {
    leaseId: string;
    schedules: AssetSchedule[];
    accounts: LesseeAccounts;
    companyId: string;
    userId: string;
    postedBefore?: string;
  }
): Promise<void> {
  const { leaseId, companyId, userId } = args;
  const lines = args.schedules.flatMap((schedule) =>
    schedule.lines.map((line, index) => ({ schedule, line, index }))
  );
  if (lines.length === 0) return;
  const postedAt = datetime.timestamp();

  const inserted = await trx
    .insertInto("leaseScheduleLine")
    .values(
      lines.map(({ schedule, line }) => ({
        leaseId,
        leaseLineId: schedule.leaseLineId,
        periodDate: line.periodDate,
        openingLiability: line.openingLiability,
        paymentAmount: line.paymentAmount,
        interestAmount: line.interestAmount,
        principalAmount: line.principalAmount,
        closingLiability: line.closingLiability,
        leaseCost: line.leaseCost,
        rouAmortization: line.rouAmortization,
        closingRouAsset: line.closingRouAsset,
        // An opening-balance month is on the books like a run-posted one;
        // the `leases` view and the lease page read posted state from here.
        postedAt:
          args.postedBefore !== undefined && line.periodDate < args.postedBefore
            ? postedAt
            : null,
        companyId,
        createdBy: userId
      }))
    )
    .returning([
      "id",
      "leaseLineId",
      sql<string>`"periodDate"::text`.as("periodDate")
    ])
    .execute();
  const key = (leaseLineId: string, periodDate: string) =>
    `${leaseLineId}|${periodDate}`;
  const idByKey = new Map(
    inserted.map((row) => [key(row.leaseLineId, row.periodDate), row.id])
  );

  const rows = lines.flatMap(({ schedule, line, index }) => {
    const leaseScheduleLineId = idByKey.get(
      key(schedule.leaseLineId, line.periodDate)
    );
    if (!leaseScheduleLineId) {
      throw new Error(`Schedule line ${line.periodDate} was not written`);
    }
    const accounts = scheduleRowAccounts(
      schedule.classification,
      args.accounts
    );
    const posted =
      args.postedBefore !== undefined && line.periodDate < args.postedBefore;
    const base = {
      status: posted ? ("Posted" as const) : ("Planned" as const),
      leaseId,
      leaseScheduleLineId,
      periodStart: addMonths(
        schedule.commencementDate,
        schedule.fromMonth + index
      ),
      periodEnd: line.periodDate,
      scheduledDate: line.periodDate,
      companyId,
      createdBy: userId
    };
    return [
      {
        ...base,
        type: "Interest" as const,
        amount: line.interestAmount,
        ...accounts.interest
      },
      {
        ...base,
        type: "Amortization" as const,
        amount: line.rouAmortization,
        ...accounts.amortization
      }
    ].filter((row) => row.amount !== 0);
  });
  if (rows.length > 0) {
    await trx.insertInto("revenueRecognitionSchedule").values(rows).execute();
  }
}

/** Deletes the schedule lines of `leaseLineIds` dated on or after
 *  `startDate`; their Planned run rows cascade with them. */
export async function deleteSchedulesFrom(
  trx: Trx,
  args: { companyId: string; leaseLineIds: string[]; startDate: string }
): Promise<void> {
  if (args.leaseLineIds.length === 0) return;
  await trx
    .deleteFrom("leaseScheduleLine")
    .where("leaseLineId", "in", args.leaseLineIds)
    .where("companyId", "=", args.companyId)
    .where("periodDate", ">=", args.startDate)
    .execute();
}

/** The run holding a schedule row of the lease from `fromDate` on, or null.
 *  A row a run holds cannot be rewritten until the run is recalculated or
 *  deleted. */
export async function heldByRun(
  trx: Trx,
  args: {
    companyId: string;
    leaseId: string;
    fromDate?: string;
    /** Only the rows of these assets; every asset when absent. */
    leaseLineIds?: string[];
  }
): Promise<string | null> {
  let query = trx
    .selectFrom("revenueRecognitionSchedule as s")
    .innerJoin("revenueRecognitionRunLine as l", (join) =>
      join
        .onRef("l.id", "=", "s.runLineId")
        .onRef("l.companyId", "=", "s.companyId")
    )
    .innerJoin("revenueRecognitionRun as r", (join) =>
      join
        .onRef("r.id", "=", "l.runId")
        .onRef("r.companyId", "=", "l.companyId")
    )
    .select("r.runId")
    .where("s.companyId", "=", args.companyId)
    .where("s.leaseId", "=", args.leaseId)
    .where("s.status", "=", "Planned");
  if (args.fromDate) {
    query = query.where("s.scheduledDate", ">=", args.fromDate);
  }
  if (args.leaseLineIds) {
    const ids = args.leaseLineIds;
    if (ids.length === 0) return null;
    query = query.where("s.leaseScheduleLineId", "in", (eb) =>
      eb
        .selectFrom("leaseScheduleLine")
        .select("id")
        .where("leaseLineId", "in", ids)
        .where("companyId", "=", args.companyId)
    );
  }
  const row = await query.executeTakeFirst();
  return row?.runId ?? null;
}

/** Voids a lease journal with a negated copy dated today (the next open
 *  period when today's is Locked or Closed), keeping its documents and
 *  dimensions. */
export async function voidLeaseJournal(
  trx: Trx,
  args: {
    journalId: string;
    postingStatus: AutomaticJournalStatus;
    companyId: string;
    userId: string;
    today: string;
  }
): Promise<string> {
  const { companyId } = args;
  const original = await trx
    .selectFrom("journal")
    .select(["id", "sourceType", "description"])
    .where("id", "=", args.journalId)
    .where("companyId", "=", companyId)
    .forShare()
    .executeTakeFirst();
  if (!original || original.sourceType !== "Lease") {
    throw new Error("The lease journal has invalid provenance");
  }
  const originalLines = await trx
    .selectFrom("journalLine")
    .selectAll()
    .where("journalId", "=", original.id)
    .where("companyId", "=", companyId)
    .orderBy("id")
    .execute();
  return insertNegatedJournal(trx, {
    companyId,
    userId: args.userId,
    originalLines,
    description: `VOID ${original.description ?? "Lease"}`,
    sourceType: "Lease",
    postingStatus: args.postingStatus,
    date: args.today,
    periodMode: "historical-with-shift",
    postedAt: datetime.timestamp()
  });
}

export type Scope = { db: Db; companyId: string; userId: string };

/** The payments' whole-month points from lease month `fromMonth` (0 at
 *  commencement). Counted from the commencement, never from a later date: a
 *  lease from the 29th–31st has clamped months that a later start would
 *  not line up with. */
export function paymentPoints(
  payments: Pick<
    LeasePaymentRow,
    "periodStart" | "periodEnd" | "dueDate" | "paymentType" | "amount"
  >[],
  commencementDate: string,
  timing: LeaseRow["paymentTiming"],
  fromMonth = 0
): LeasePaymentPoint[] {
  return payments.map((payment) => ({
    monthIndex:
      paymentMonthIndex(payment, commencementDate, timing) - fromMonth,
    amount: payment.amount
  }));
}

/** Straight-line ROU amortization runs over what is left of the useful life
 *  when the lessee will own the asset, else over the `months` the schedule
 *  covers. `elapsedMonths` are the lease months before the schedule starts
 *  (0 at commencement). */
export function amortizationMonths(
  line: Pick<
    LeaseLineRow,
    | "ownershipTransfers"
    | "purchaseOptionReasonablyCertain"
    | "economicLifeMonths"
  >,
  months: number,
  elapsedMonths = 0
): number {
  const remainingLife = (line.economicLifeMonths ?? 0) - elapsedMonths;
  return (line.ownershipTransfers || line.purchaseOptionReasonablyCertain) &&
    remainingLife > months
    ? remainingLife
    : months;
}

type Thresholds = { majorPartPercent: number; substantiallyAllPercent: number };

export type MeasuredAsset = {
  line: LeaseLineRow;
  liability: number;
  classification: "Operating" | "Finance" | "Short-Term";
  classificationInputs: Json;
};

/** One asset's liability (the PV of its payment rows) and classification
 *  over the term from lease month `fromMonth` (0 at commencement) to
 *  `endDate`. An override wins. */
export function measureAsset(args: {
  line: LeaseLineRow;
  payments: Pick<
    LeasePaymentRow,
    "periodStart" | "periodEnd" | "dueDate" | "paymentType" | "amount"
  >[];
  fromMonth?: number;
  endDate: string;
  lease: Pick<LeaseRow, "commencementDate" | "paymentTiming" | "discountRate">;
  thresholds: Thresholds;
  shortTermExpedient: boolean;
}): MeasuredAsset {
  const { line, lease, thresholds } = args;
  const { liability, termMonths, ...result } = measureLesseeAsset({
    commencementDate: lease.commencementDate,
    endDate: args.endDate,
    timing: lease.paymentTiming,
    discountRate: lease.discountRate,
    payments: args.payments,
    fromMonth: args.fromMonth,
    inputs: line,
    shortTermExpedient: args.shortTermExpedient,
    thresholds
  });
  return {
    line,
    liability,
    classification: line.classificationOverride ?? result.classification,
    classificationInputs: {
      ...result,
      termMonths,
      pvPayments: liability,
      discountRate: lease.discountRate,
      thresholds,
      override: line.classificationOverride
    }
  };
}

export async function readThresholds(
  trx: Trx,
  companyId: string
): Promise<Thresholds & { shortTermExpedient: boolean }> {
  const settings = await trx
    .selectFrom("companySettings")
    .select([
      "leaseMajorPartThresholdPercent",
      "leaseSubstantiallyAllThresholdPercent",
      "leaseShortTermExpedient"
    ])
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  return {
    majorPartPercent: Number(settings.leaseMajorPartThresholdPercent),
    substantiallyAllPercent: Number(
      settings.leaseSubstantiallyAllThresholdPercent
    ),
    shortTermExpedient: settings.leaseShortTermExpedient
  };
}

/** Writes each asset's measurement in one statement. Columns left out of a
 *  row keep their value. */
export async function updateLineMeasurements(
  trx: Trx,
  args: {
    companyId: string;
    userId: string;
    rows: {
      id: string;
      lesseeClassification: "Operating" | "Finance" | "Short-Term";
      classificationInputs?: Json;
      initialLiability?: number | null;
      rouAssetCost?: number | null;
      paymentAmount?: number;
    }[];
  }
): Promise<void> {
  if (args.rows.length === 0) return;
  const values = sql.join(
    args.rows.map(
      (row) =>
        sql`(${row.id}, ${row.lesseeClassification}, ${
          row.classificationInputs === undefined
            ? null
            : JSON.stringify(row.classificationInputs)
        }, ${row.classificationInputs !== undefined}, ${
          row.initialLiability ?? null
        }, ${row.initialLiability !== undefined}, ${row.rouAssetCost ?? null}, ${
          row.rouAssetCost !== undefined
        }, ${row.paymentAmount ?? null}, ${row.paymentAmount !== undefined})`
    )
  );
  await sql`
    UPDATE "leaseLine" AS l SET
      "lesseeClassification" = v.classification::"lesseeClassification",
      "classificationInputs" = CASE WHEN v."setInputs"::boolean
        THEN v.inputs::jsonb ELSE l."classificationInputs" END,
      "initialLiability" = CASE WHEN v."setInitial"::boolean
        THEN v.initial::numeric ELSE l."initialLiability" END,
      "initialRouAsset" = CASE WHEN v."setInitial"::boolean
        THEN v.initial::numeric ELSE l."initialRouAsset" END,
      "rouAssetCost" = CASE WHEN v."setCost"::boolean
        THEN v.cost::numeric ELSE l."rouAssetCost" END,
      "paymentAmount" = CASE WHEN v."setPayment"::boolean
        THEN v.payment::numeric ELSE l."paymentAmount" END,
      "updatedBy" = ${args.userId},
      "updatedAt" = ${datetime.timestamp()}
    FROM (VALUES ${values}) AS v(
      id, classification, inputs, "setInputs", initial, "setInitial",
      cost, "setCost", payment, "setPayment"
    )
    WHERE l."id" = v.id AND l."companyId" = ${args.companyId}
  `.execute(trx);
}
export type LeaseAccount = { id: string; class: AccountClass };

export type LesseeAccounts = {
  rightOfUseAsset: LeaseAccount;
  accumulatedRightOfUseAmortization: LeaseAccount;
  leaseLiability: LeaseAccount;
  operatingLeaseExpense: LeaseAccount;
  rightOfUseAmortizationExpense: LeaseAccount;
  leaseInterestExpense: LeaseAccount;
  gain: LeaseAccount;
  loss: LeaseAccount;
};

/** A journal line with its amount in the account's natural balance. */
export type PostingLine = {
  accountId: string;
  description: string;
  amount: number;
};

type Leg = {
  side: "debit" | "credit";
  account: LeaseAccount;
  description: string;
  amount: number;
};

/** Legs → natural-balance-signed journal lines, dropping zero legs and
 *  refusing an unbalanced set. A negative leg amount flips its side. */
export function toPostingLines(legs: Leg[], label: string): PostingLine[] {
  let debits = 0;
  let credits = 0;
  const lines: PostingLine[] = [];
  for (const leg of legs) {
    const amount = round(leg.amount);
    if (amount === 0) continue;
    const side =
      amount > 0 ? leg.side : leg.side === "debit" ? "credit" : "debit";
    const value = Math.abs(amount);
    if (side === "debit") debits += value;
    else credits += value;
    lines.push({
      accountId: leg.account.id,
      description: leg.description,
      amount:
        side === "debit"
          ? toStoredAmount(value, 0, leg.account.class)
          : toStoredAmount(0, value, leg.account.class)
    });
  }
  assertBalanced(round(debits), round(credits), EPSILON, label);
  return lines;
}

/** The accounts of the roles a leg names. `fixedAsset` and
 *  `retainedEarnings` are not lease defaults: a purchase passes the asset
 *  class's account and an opening balance the retained earnings default. */
type LegAccounts = Partial<Record<LesseeLegAccount, LeaseAccount>>;

/** The shared legs posted to the company's accounts. A role with no account
 *  is a programming error, never a user's. */
function postLegs(
  legs: LesseeLeg[],
  accounts: LesseeAccounts,
  extra: LegAccounts,
  label: string
): PostingLine[] {
  const resolved: LegAccounts = { ...accounts, ...extra };
  return toPostingLines(
    normalizeLesseeLegs(legs).map((leg) => {
      const account = resolved[leg.account];
      if (!account) {
        throw new Error(`${label}: no account for ${leg.account}`);
      }
      return { ...leg, account };
    }),
    label
  );
}

/** Commencement: Dr ROU asset / Cr Lease liability, both at the PV. */
export function commencementLines(args: {
  liability: number;
  accounts: LesseeAccounts;
}): PostingLine[] {
  return postLegs(
    lesseeCommencementLegs({ liability: args.liability }),
    args.accounts,
    {},
    "Lease commencement journal"
  );
}

/** Opening balance of a lease that commenced before the accounting cutover:
 *  the balances its schedule reaches on the as-of date, with the
 *  difference — the lease cost of the months before it, already in the
 *  opening equity — to retained earnings.
 *
 *   Dr ROU asset                       cost
 *       Cr Accumulated ROU amortization        amortization before the date
 *       Cr Lease liability                     carrying liability on the date
 *       Cr / Dr Retained earnings              the difference
 */
export function openingBalanceLines(args: {
  rouAssetCost: number;
  accumulated: number;
  carryingLiability: number;
  retainedEarnings: LeaseAccount;
  accounts: LesseeAccounts;
}): PostingLine[] {
  return postLegs(
    lesseeOpeningBalanceLegs(args),
    args.accounts,
    { retainedEarnings: args.retainedEarnings },
    "Lease opening balance journal"
  );
}

/** Remeasurement (Modify): the ROU asset moves by the liability change; a
 *  decrease larger than the ROU asset leaves it at zero and the rest is a
 *  gain. `adjustment` = new liability − carrying liability. */
export function remeasurementLines(args: {
  adjustment: number;
  gain: number;
  accounts: LesseeAccounts;
}): PostingLine[] {
  return postLegs(
    lesseeRemeasurementLegs(args),
    args.accounts,
    {},
    "Lease remeasurement journal"
  );
}

/** Early termination (ASC 842-20-40-1): the liability and the ROU asset
 *  leave the books, and the difference is a gain or loss. A penalty stays in
 *  the liability as a payment row the next invoice settles.
 *
 *   Dr Lease liability                 carrying − penalty
 *   Dr Accumulated ROU amortization    accumulated
 *       Cr ROU asset                           cost
 *       Cr / Dr gain or loss                   the difference
 */
export function terminationLines(args: {
  carryingLiability: number;
  penalty: number;
  rouAssetCost: number;
  accumulated: number;
  accounts: LesseeAccounts;
}): { lines: PostingLine[]; gainLoss: number } {
  const { legs, gainLoss } = lesseeTerminationLegs(args);
  return {
    lines: postLegs(legs, args.accounts, {}, "Lease termination journal"),
    gainLoss
  };
}

/** Purchase option exercise (ASC 842-20-40-2): not a termination. The ROU
 *  asset moves into PP&E at its net book value, adjusted by the price less
 *  the carrying liability; the price stays in the liability as a payment row
 *  the next invoice settles. A price that leaves the asset a negative cost
 *  is refused as a 400.
 *
 *   Dr Fixed asset class asset account  net ROU + price − carrying liability
 *   Dr Accumulated ROU amortization     accumulated
 *   Dr Lease liability                  carrying liability
 *       Cr ROU asset                            cost
 *       Cr Lease liability                      price
 */
export function purchaseLines(args: {
  carryingLiability: number;
  price: number;
  rouAssetCost: number;
  accumulated: number;
  assetAccount: LeaseAccount;
  accounts: LesseeAccounts;
}): { lines: PostingLine[]; assetCost: number } {
  const { legs, assetCost } = lesseePurchaseLegs(args);
  if (assetCost < 0) {
    throw new ValidationError({
      message:
        "The purchased asset would have a negative cost; check the purchase price"
    });
  }
  return {
    lines: postLegs(
      legs,
      args.accounts,
      { fixedAsset: args.assetAccount },
      "Lease purchase journal"
    ),
    assetCost
  };
}

/** The accounts of one month's two schedule rows: an operating
 *  lease books both to the lease cost; a finance lease books interest and
 *  amortization separately. */
export function scheduleRowAccounts(
  classification: "Operating" | "Finance",
  accounts: LesseeAccounts
): {
  interest: { debitAccountId: string; creditAccountId: string };
  amortization: { debitAccountId: string; creditAccountId: string };
} {
  return {
    interest: {
      debitAccountId:
        classification === "Operating"
          ? accounts.operatingLeaseExpense.id
          : accounts.leaseInterestExpense.id,
      creditAccountId: accounts.leaseLiability.id
    },
    amortization: {
      debitAccountId:
        classification === "Operating"
          ? accounts.operatingLeaseExpense.id
          : accounts.rightOfUseAmortizationExpense.id,
      creditAccountId: accounts.accumulatedRightOfUseAmortization.id
    }
  };
}
type Classification = "Operating" | "Finance" | "Short-Term";

/** The lease month that starts on `startDate`, or null when `startDate` is
 *  not a lease-month boundary (the commencement day of a month). */
export function leaseMonthStarting(
  commencementDate: string,
  startDate: string
): number | null {
  if (startDate < commencementDate) return null;
  const month = leaseMonthsAt(commencementDate, startDate);
  return addMonths(commencementDate, month) === startDate ? month : null;
}

/** The payment period `startDate` falls inside (after its first day), or
 *  null. A change takes effect where a payment period starts: the period
 *  before it is paid in full and the one after it is cut from the new terms. */
export function straddledPeriod(
  rows: { paymentType: string; periodStart: string; periodEnd: string }[],
  startDate: string
): { periodStart: string; periodEnd: string } | null {
  return (
    rows.find(
      (row) =>
        row.paymentType === "Rent" &&
        row.periodStart < startDate &&
        row.periodEnd >= startDate
    ) ?? null
  );
}

/**
 * The checks every lifecycle action shares, and each asset's carrying
 * amounts at `startDate` (the first day after the change takes effect).
 * Refuses a date that is not a lease-month boundary or falls inside a
 * payment period, a month before it whose run rows are not Posted, a month
 * on or after it that is already Posted, a later row a run holds, and an
 * Invoiced payment due on or after `startDate`.
 */
async function prepare(
  trx: Trx,
  args: {
    companyId: string;
    lease: LeaseRow;
    lines: LeaseLineRow[];
    startDate: string;
    label: string;
  }
): Promise<Map<string, LesseeCarrying>> {
  const { companyId, lease, lines, startDate, label } = args;
  if (lease.status !== "Active") {
    throw new ValidationError({
      message: `The lease is ${lease.status}; only an Active lease can be ${label}`
    });
  }
  const ended = lines.find((line) => line.status !== "Active");
  if (ended) {
    throw new ValidationError({
      message: `${ended.description} is ${ended.status}; only an active asset can be ${label}`
    });
  }
  if (leaseMonthStarting(lease.commencementDate, startDate) === null) {
    throw new ValidationError({
      message: `The date must fall on a lease-month boundary: the month starts on day ${lease.commencementDate.slice(8)} of a month`
    });
  }
  if (lease.endDate && startDate > addDays(lease.endDate, 1)) {
    throw new ValidationError({
      message: "The date is after the end of the lease"
    });
  }

  const lineIds = lines.map((line) => line.id);
  const payments = (await readPayments(trx, companyId, lease.id)).filter(
    (payment) => lineIds.includes(payment.leaseLineId)
  );
  const straddled = straddledPeriod(payments, startDate);
  if (straddled) {
    throw new ValidationError({
      message: `The date falls inside the payment period ${straddled.periodStart} to ${straddled.periodEnd}; choose a date where a payment period starts or ends`
    });
  }
  const invoiced = payments.find(
    (payment) => payment.status === "Invoiced" && payment.dueDate >= startDate
  );
  if (invoiced) {
    throw new ValidationError({
      message: `The payment due ${invoiced.dueDate} is already invoiced; choose a later date or delete the invoice`
    });
  }
  // A Skipped row was paid outside Carbon. One on or after the date would
  // outlive the change: it is neither cut again nor ever invoiced. Checked
  // after the posted months, whose message names the date to choose.
  const refuseSkipped = () => {
    const skipped = payments.find(
      (payment) => payment.status === "Skipped" && payment.dueDate >= startDate
    );
    if (skipped) {
      throw new ValidationError({
        message: `The payment due ${skipped.dueDate} is Skipped (paid outside Carbon); choose a date after it`
      });
    }
  };

  const carrying = new Map<string, LesseeCarrying>(
    lines.map((line) => [
      line.id,
      { liability: 0, accumulated: 0, rouAsset: 0 }
    ])
  );
  const recognized = lines.filter(
    (line) => line.lesseeClassification !== "Short-Term"
  );
  if (recognized.length === 0) {
    refuseSkipped();
    return carrying;
  }
  const recognizedIds = recognized.map((line) => line.id);

  const unposted = await trx
    .selectFrom("revenueRecognitionSchedule as s")
    .innerJoin("leaseScheduleLine as l", (join) =>
      join
        .onRef("l.id", "=", "s.leaseScheduleLineId")
        .onRef("l.companyId", "=", "s.companyId")
    )
    .select(sql<string>`s."scheduledDate"::text`.as("scheduledDate"))
    .where("s.companyId", "=", companyId)
    .where("l.leaseLineId", "in", recognizedIds)
    .where("s.status", "=", "Planned")
    .where("s.scheduledDate", "<", startDate)
    .orderBy("s.scheduledDate")
    .executeTakeFirst();
  if (unposted) {
    throw new ValidationError({
      message: `Post the lease run for ${unposted.scheduledDate} first: the months before the change must be on the books`
    });
  }
  // A month already posted — by a lease run or in an opening balance — is in
  // the GL. Rewriting it from an earlier date would post it twice, or leave
  // its amortization out of the carrying amounts below.
  const postedLater = await trx
    .selectFrom("revenueRecognitionSchedule as s")
    .innerJoin("leaseScheduleLine as l", (join) =>
      join
        .onRef("l.id", "=", "s.leaseScheduleLineId")
        .onRef("l.companyId", "=", "s.companyId")
    )
    .select(sql<string>`s."scheduledDate"::text`.as("scheduledDate"))
    .where("s.companyId", "=", companyId)
    .where("l.leaseLineId", "in", recognizedIds)
    .where("s.status", "=", "Posted")
    .where("s.scheduledDate", ">=", startDate)
    .orderBy("s.scheduledDate", "desc")
    .executeTakeFirst();
  if (postedLater) {
    throw new ValidationError({
      message: `The month ending ${postedLater.scheduledDate} is already posted; choose a date after it`
    });
  }
  const run = await heldByRun(trx, {
    companyId,
    leaseId: lease.id,
    fromDate: startDate,
    leaseLineIds: recognizedIds
  });
  if (run) {
    throw new ValidationError({
      message: `${run} holds this lease's entries from ${startDate}; delete or recalculate it first`
    });
  }
  refuseSkipped();

  const before = await trx
    .selectFrom("leaseScheduleLine")
    .select([
      "leaseLineId",
      "closingLiability",
      "rouAmortization",
      sql<string>`"periodDate"::text`.as("periodDate")
    ])
    .where("leaseLineId", "in", recognizedIds)
    .where("companyId", "=", companyId)
    .where("periodDate", "<", startDate)
    .orderBy("periodDate")
    .execute();
  for (const line of recognized) {
    carrying.set(
      line.id,
      lesseeCarryingAt({
        schedule: before.filter((row) => row.leaseLineId === line.id),
        startDate,
        initialLiability: line.initialLiability,
        rouAssetCost: line.rouAssetCost
      })
    );
  }
  return carrying;
}

/**
 * Deletes the Pending payment rows a change ends, for each asset: rows due
 * after `lastDay`, and its Purchase Option row. Returns, per asset, what the
 * deleted rows due on or before `lastDay` add back to the carrying
 * liability: the schedule already counted them as paid, and now they never
 * will be.
 */
async function deleteEndedPayments(
  trx: Trx,
  args: { companyId: string; leaseLineIds: string[]; lastDay: string }
): Promise<Map<string, number>> {
  const addBack = new Map(args.leaseLineIds.map((id) => [id, 0]));
  if (args.leaseLineIds.length === 0) return addBack;
  const deleted = await trx
    .deleteFrom("leasePayment")
    .where("leaseLineId", "in", args.leaseLineIds)
    .where("companyId", "=", args.companyId)
    .where("status", "=", "Pending")
    .where((eb) =>
      eb.or([
        eb("dueDate", ">", args.lastDay),
        eb("paymentType", "=", "Purchase Option")
      ])
    )
    .returning([
      "leaseLineId",
      "amount",
      sql<string>`"dueDate"::text`.as("dueDate")
    ])
    .execute();
  for (const row of deleted) {
    if (row.dueDate > args.lastDay) continue;
    addBack.set(
      row.leaseLineId,
      round((addBack.get(row.leaseLineId) ?? 0) + Number(row.amount))
    );
  }
  return addBack;
}

type EventRow = {
  leaseLineId: string;
  eventType: "Modification" | "Termination" | "Purchase";
  effectiveDate: string;
  liabilityBefore: number;
  liabilityAfter: number;
  rouAssetBefore: number;
  rouAssetAfter: number;
  gainLoss: number;
  classificationBefore: Classification;
  classificationAfter: Classification;
  fixedAssetId?: string | null;
  journalId: string | null;
  notes?: string | null;
};

async function insertEvents(
  trx: Trx,
  args: { companyId: string; userId: string; leaseId: string; rows: EventRow[] }
) {
  if (args.rows.length === 0) return;
  await trx
    .insertInto("leaseEvent")
    .values(
      args.rows.map((row) => ({
        ...row,
        leaseId: args.leaseId,
        fixedAssetId: row.fixedAssetId ?? null,
        notes: row.notes ?? null,
        companyId: args.companyId,
        createdBy: args.userId
      }))
    )
    .execute();
}

/** Ends one asset and, when it was the last active one, the lease: the lease
 *  takes the last asset's status and end date. */
async function endAsset(
  trx: Trx,
  args: {
    companyId: string;
    userId: string;
    lease: LeaseRow;
    lines: LeaseLineRow[];
    leaseLineId: string;
    status: "Terminated" | "Purchased";
    endDate: string;
    fixedAssetId?: string;
  }
): Promise<void> {
  const { companyId, userId } = args;
  const current =
    args.lines.find((line) => line.id === args.leaseLineId)?.status ?? null;
  if (!current || !leaseLineStatus.can(current, args.status)) {
    throw new ValidationError({
      message: leaseLineStatus.refusal(current, args.status)
    });
  }
  const now = datetime.timestamp();
  await trx
    .updateTable("leaseLine")
    .set({
      status: args.status,
      ...(args.fixedAssetId ? { fixedAssetId: args.fixedAssetId } : {}),
      updatedBy: userId,
      updatedAt: now
    })
    .where("id", "=", args.leaseLineId)
    .where("companyId", "=", companyId)
    .execute();
  const stillActive = args.lines.some(
    (line) => line.id !== args.leaseLineId && line.status === "Active"
  );
  if (stillActive) return;
  if (!leaseStatus.can(args.lease.status, args.status)) {
    throw new ValidationError({
      message: leaseStatus.refusal(args.lease.status, args.status)
    });
  }
  await trx
    .updateTable("lease")
    .set({
      status: args.status,
      endDate: args.endDate,
      closedAt: now,
      updatedBy: userId,
      updatedAt: now
    })
    .where("id", "=", args.lease.id)
    .where("companyId", "=", companyId)
    .execute();
}

async function companyAccounting(trx: Trx, companyId: string) {
  const company = await trx
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  return loadLesseeAccounting(trx, {
    companyId,
    companyGroupId: company.companyGroupId
  });
}

export async function modify(
  scope: Scope,
  payload: Extract<LeasePayload, { type: "modify" }>
): Promise<{ id: string }> {
  const { db, companyId, userId } = scope;
  return db.transaction().execute(async (trx) => {
    const lease = await lockLease(trx, companyId, payload.leaseId);
    const lines = (await readLines(trx, companyId, lease.id)).filter(
      (line) => line.status === "Active"
    );
    if (lines.length === 0) {
      throw new ValidationError({
        message: "The lease has no active asset to modify"
      });
    }
    if (!lease.endDate) {
      throw new ValidationError({
        message:
          "An open-ended lease has no term to modify; terminate it and enter the new terms as a new lease"
      });
    }
    for (const entry of payload.lines) findLine(lines, entry.leaseLineId);
    const startDate = payload.effectiveDate;
    const carrying = await prepare(trx, {
      companyId,
      lease,
      lines,
      startDate,
      label: "modified"
    });
    if (
      lines.some((line) => line.lesseeClassification === "Short-Term") &&
      !isTermWithinTwelveMonths(lease.commencementDate, payload.endDate)
    ) {
      throw new ValidationError({
        message:
          "A short-term lease cannot run past 12 months; end it and enter the extension as a new lease"
      });
    }
    // `prepare` accepted the date as a lease-month boundary.
    const fromMonth = leaseMonthsAt(lease.commencementDate, startDate);

    // The remaining payments, cut again from the new terms. A Pending
    // purchase option the schedule paid before the date is never paid now:
    // it goes back into the carrying liability.
    const addBack = await deleteEndedPayments(trx, {
      companyId,
      leaseLineIds: lines.map((line) => line.id),
      lastDay: addDays(startDate, -1)
    });
    const decimals = await currencyDecimals(trx, companyId, lease.currencyCode);
    // The payment entered is the one at the effective date; an asset the
    // payload does not name keeps the rate it pays then.
    const paymentAtStart = (line: LeaseLineRow) =>
      payload.lines.find((entry) => entry.leaseLineId === line.id)
        ?.paymentAmount ??
      escalatedLeasePayment(
        line.paymentAmount,
        lease.annualEscalationPercent,
        fromMonth
      );
    const cut = new Map(
      lines.map((line) => [
        line.id,
        cutLeasePaymentRows({
          lease: {
            commencementDate: lease.commencementDate,
            endDate: payload.endDate,
            invoiceFromDate: lease.invoiceFromDate,
            paymentFrequency: payload.paymentFrequency,
            paymentTiming: lease.paymentTiming,
            annualEscalationPercent: payload.annualEscalationPercent
          },
          asset: line,
          decimals,
          from: { month: fromMonth, paymentAtStart: paymentAtStart(line) }
        })
      ])
    );
    const rowsOf = (line: LeaseLineRow) => cut.get(line.id)?.rows ?? [];
    const newRows = lines.flatMap((line) =>
      rowsOf(line).map((row) => ({
        ...row,
        leaseId: lease.id,
        companyId,
        createdBy: userId
      }))
    );
    if (newRows.length > 0) {
      await trx.insertInto("leasePayment").values(newRows).execute();
    }

    const now = datetime.timestamp();
    await trx
      .updateTable("lease")
      .set({
        endDate: payload.endDate,
        discountRate: payload.discountRate,
        paymentFrequency: payload.paymentFrequency,
        annualEscalationPercent: payload.annualEscalationPercent,
        updatedBy: userId,
        updatedAt: now
      })
      .where("id", "=", lease.id)
      .where("companyId", "=", companyId)
      .execute();

    // Remeasure each recognized asset over what is left of the lease, and
    // reassess its classification (a Short-Term asset stays Short-Term).
    const { shortTermExpedient: _, ...thresholds } = await readThresholds(
      trx,
      companyId
    );
    const modified = { ...lease, discountRate: payload.discountRate };
    const span = lesseeScheduleSpan(
      lease.commencementDate,
      payload.endDate,
      fromMonth
    );
    const remeasured = lines
      .filter((line) => classificationOf(line) !== "Short-Term")
      .map((line) => {
        const rows = rowsOf(line);
        const points = paymentPoints(
          rows,
          lease.commencementDate,
          lease.paymentTiming,
          fromMonth
        );
        const carried = carrying.get(line.id)!;
        const before = {
          ...carried,
          liability: round(carried.liability + (addBack.get(line.id) ?? 0))
        };
        const result = remeasureLease({
          carryingLiability: before.liability,
          carryingRouAsset: before.rouAsset,
          remainingPayments: points,
          annualRate: payload.discountRate
        });
        const measured = measureAsset({
          line,
          payments: rows,
          fromMonth,
          endDate: payload.endDate,
          lease: modified,
          thresholds,
          shortTermExpedient: false
        });
        const after: "Operating" | "Finance" =
          line.classificationOverride === "Operating" ||
          line.classificationOverride === "Finance"
            ? line.classificationOverride
            : measured.classification === "Finance"
              ? "Finance"
              : "Operating";
        return { line, points, before, result, after, measured };
      });

    let journalId: string | null = null;
    if (remeasured.length > 0) {
      const accounting = await companyAccounting(trx, companyId);
      journalId = await postLesseeJournal(trx, {
        accounting,
        companyId,
        userId,
        postingDate: startDate,
        description: `Lease Modification ${lease.leaseId}`,
        assets: remeasured.map((asset): AssetLines => ({
          leaseLineId: asset.line.id,
          locationId: asset.line.locationId ?? lease.locationId,
          lines:
            asset.result.adjustment === 0 && asset.result.gain === 0
              ? []
              : remeasurementLines({
                  adjustment: asset.result.adjustment,
                  gain: asset.result.gain,
                  accounts: accounting.accounts
                })
        })),
        lease
      });

      await deleteSchedulesFrom(trx, {
        companyId,
        leaseLineIds: remeasured.map((asset) => asset.line.id),
        startDate
      });
      await writeSchedules(trx, {
        leaseId: lease.id,
        schedules: remeasured.map((asset): AssetSchedule => ({
          // The months after the change are still the commencement's.
          leaseLineId: asset.line.id,
          commencementDate: lease.commencementDate,
          fromMonth,
          classification: asset.after,
          lines: buildLesseeSchedule({
            openingLiability: asset.result.liability,
            openingRouAsset: asset.result.rouAsset,
            payments: asset.points,
            months: span.months,
            annualRate: payload.discountRate,
            timing: lease.paymentTiming,
            classification: asset.after,
            amortizationMonths: amortizationMonths(
              asset.line,
              span.months,
              fromMonth
            ),
            periodDates: span.periodDates,
            lastMonthShare: span.lastMonthShare
          })
        })),
        accounts: accounting.accounts,
        companyId,
        userId
      });
    }

    await updateLineMeasurements(trx, {
      companyId,
      userId,
      rows: lines.map((line) => {
        const asset = remeasured.find((row) => row.line.id === line.id);
        return {
          id: line.id,
          paymentAmount: cut.get(line.id)!.commencementPayment,
          lesseeClassification: asset?.after ?? "Short-Term",
          ...(asset
            ? {
                classificationInputs: asset.measured.classificationInputs,
                rouAssetCost: round(
                  Number(line.rouAssetCost ?? 0) +
                    asset.result.rouAsset -
                    asset.before.rouAsset
                )
              }
            : {})
        };
      })
    });
    await insertEvents(trx, {
      companyId,
      userId,
      leaseId: lease.id,
      rows: lines.map((line) => {
        const asset = remeasured.find((row) => row.line.id === line.id);
        const before = classificationOf(line);
        return {
          leaseLineId: line.id,
          eventType: "Modification",
          effectiveDate: startDate,
          liabilityBefore: asset?.before.liability ?? 0,
          liabilityAfter: asset?.result.liability ?? 0,
          rouAssetBefore: asset?.before.rouAsset ?? 0,
          rouAssetAfter: asset?.result.rouAsset ?? 0,
          gainLoss: asset?.result.gain ?? 0,
          classificationBefore: before,
          classificationAfter: asset?.after ?? before,
          journalId: asset ? journalId : null,
          notes: payload.notes
        };
      })
    });
    return { id: lease.id };
  });
}

export async function terminate(
  scope: Scope,
  payload: Extract<LeasePayload, { type: "terminate" }>
): Promise<{ id: string }> {
  const { db, companyId, userId } = scope;
  return db.transaction().execute(async (trx) => {
    const lease = await lockLease(trx, companyId, payload.leaseId);
    const lines = await readLines(trx, companyId, lease.id);
    const line = findLine(lines, payload.leaseLineId);
    const endOfLease = payload.terminationDate;
    if (endOfLease < lease.commencementDate) {
      throw new ValidationError({
        message: `The termination date cannot be before the commencement date, ${lease.commencementDate}`
      });
    }
    const startDate = addDays(endOfLease, 1);
    const carrying = (
      await prepare(trx, {
        companyId,
        lease,
        lines: [line],
        startDate,
        label: "terminated"
      })
    ).get(line.id)!;
    const before = classificationOf(line);

    // Payments after the date are never owed, nor is the purchase option; a
    // penalty is a final row.
    const addBack =
      (
        await deleteEndedPayments(trx, {
          companyId,
          leaseLineIds: [line.id],
          lastDay: endOfLease
        })
      ).get(line.id) ?? 0;
    if (payload.penaltyAmount > 0) {
      await trx
        .insertInto("leasePayment")
        .values({
          leaseId: lease.id,
          leaseLineId: line.id,
          paymentType: "Termination Penalty",
          periodStart: endOfLease,
          periodEnd: endOfLease,
          dueDate: endOfLease,
          amount: payload.penaltyAmount,
          status: "Pending",
          companyId,
          createdBy: userId
        })
        .execute();
    }

    let journalId: string | null = null;
    let gainLoss = 0;
    const carryingLiability = round(carrying.liability + addBack);
    if (before !== "Short-Term") {
      const accounting = await companyAccounting(trx, companyId);
      const termination = terminationLines({
        carryingLiability,
        penalty: payload.penaltyAmount,
        rouAssetCost: Number(line.rouAssetCost ?? 0),
        accumulated: carrying.accumulated,
        accounts: accounting.accounts
      });
      gainLoss = termination.gainLoss;
      journalId = await postLesseeJournal(trx, {
        accounting,
        companyId,
        userId,
        postingDate: endOfLease,
        description: `Lease Termination ${lease.leaseId} ${line.description}`,
        assets: [
          {
            leaseLineId: line.id,
            locationId: line.locationId ?? lease.locationId,
            lines: termination.lines
          }
        ],
        lease
      });
      await deleteSchedulesFrom(trx, {
        companyId,
        leaseLineIds: [line.id],
        startDate
      });
    }

    await endAsset(trx, {
      companyId,
      userId,
      lease,
      lines,
      leaseLineId: line.id,
      status: "Terminated",
      endDate: endOfLease
    });
    await insertEvents(trx, {
      companyId,
      userId,
      leaseId: lease.id,
      rows: [
        {
          leaseLineId: line.id,
          eventType: "Termination",
          effectiveDate: endOfLease,
          liabilityBefore: carryingLiability,
          liabilityAfter: payload.penaltyAmount,
          rouAssetBefore: carrying.rouAsset,
          rouAssetAfter: 0,
          gainLoss,
          classificationBefore: before,
          classificationAfter: before,
          journalId,
          notes: payload.notes
        }
      ]
    });
    return { id: lease.id };
  });
}

export async function purchase(
  scope: Scope,
  payload: Extract<LeasePayload, { type: "purchase" }>
): Promise<{ id: string }> {
  const { db, companyId, userId } = scope;
  return db.transaction().execute(async (trx) => {
    const lease = await lockLease(trx, companyId, payload.leaseId);
    const lines = await readLines(trx, companyId, lease.id);
    const line = findLine(lines, payload.leaseLineId);
    if (line.lesseeClassification === "Short-Term") {
      throw new ValidationError({
        message:
          "A short-term asset has no right-of-use asset to purchase; end it and buy the asset on a purchase order"
      });
    }
    if (!lease.endDate) {
      throw new ValidationError({
        message:
          "An open-ended lease is short-term and has no right-of-use asset to purchase; end it and buy the asset on a purchase order"
      });
    }
    const exerciseDate = payload.exerciseDate;
    if (exerciseDate < lease.commencementDate) {
      throw new ValidationError({
        message: `The exercise date cannot be before the commencement date, ${lease.commencementDate}`
      });
    }
    // An asset whose ownership transfers is the lessee's at the end of the
    // lease with no option to exercise: it is "purchased" then, for nothing.
    const hasOption = (line.purchaseOptionAmount ?? 0) > 0;
    if (!hasOption) {
      if (!line.ownershipTransfers) {
        throw new ValidationError({
          message: `${line.description} has no purchase option`
        });
      }
      if (exerciseDate !== lease.endDate) {
        throw new ValidationError({
          message: `Ownership of ${line.description} passes at the end of the lease; take it on ${lease.endDate}`
        });
      }
      if (!equals(payload.purchasePrice, 0)) {
        throw new ValidationError({
          message: `${line.description} has no purchase option: ownership passes at the end of the lease for nothing, so the price is 0`
        });
      }
    }
    const startDate = addDays(exerciseDate, 1);
    const carrying = (
      await prepare(trx, {
        companyId,
        lease,
        lines: [line],
        startDate,
        label: "purchased"
      })
    ).get(line.id)!;

    const assetClass = await trx
      .selectFrom("fixedAssetClass")
      .select([
        "id",
        "assetAccountId",
        "depreciationMethod",
        "usefulLifeMonths",
        "residualValuePercent",
        "isConstructionInProgress"
      ])
      .where("id", "=", payload.fixedAssetClassId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!assetClass || assetClass.isConstructionInProgress) {
      throw new ValidationError({
        message: "Choose an in-service fixed asset class"
      });
    }
    // `account` is group-scoped; the id came from this company's class.
    const assetAccount = await trx
      .selectFrom("account")
      .select(["id", "class"])
      .where("id", "=", assetClass.assetAccountId)
      .executeTakeFirst();
    if (!assetAccount?.class) {
      throw new ValidationError({
        message: "The fixed asset class's asset account has no class"
      });
    }
    const assetAccountWithClass = {
      id: assetAccount.id,
      class: assetAccount.class
    };

    // An option row already invoiced on or before the exercise date is the
    // price: its invoice settles the liability, so nothing more is payable.
    const invoicedOption = await trx
      .selectFrom("leasePayment")
      .select(["amount"])
      .where("leaseLineId", "=", line.id)
      .where("companyId", "=", companyId)
      .where("paymentType", "=", "Purchase Option")
      .where("status", "=", "Invoiced")
      .where("dueDate", "<=", exerciseDate)
      .executeTakeFirst();
    if (
      invoicedOption &&
      round(Number(invoicedOption.amount)) !== round(payload.purchasePrice)
    ) {
      throw new ValidationError({
        message: `The purchase option is already invoiced at ${Number(invoicedOption.amount)}; exercise it at that price or delete the invoice`
      });
    }

    // Otherwise the option is paid once, on the exercise date; nothing after
    // it. A Pending option row the schedule already counted as paid goes back
    // into the carrying liability before the price replaces it.
    const addBack =
      (
        await deleteEndedPayments(trx, {
          companyId,
          leaseLineIds: [line.id],
          lastDay: exerciseDate
        })
      ).get(line.id) ?? 0;
    if (!invoicedOption && payload.purchasePrice > 0) {
      await trx
        .insertInto("leasePayment")
        .values({
          leaseId: lease.id,
          leaseLineId: line.id,
          paymentType: "Purchase Option",
          periodStart: exerciseDate,
          periodEnd: exerciseDate,
          dueDate: exerciseDate,
          amount: payload.purchasePrice,
          status: "Pending",
          companyId,
          createdBy: userId
        })
        .execute();
    }

    const carryingLiability = round(carrying.liability + addBack);
    const accounting = await companyAccounting(trx, companyId);
    const purchased = purchaseLines({
      carryingLiability,
      price: invoicedOption ? 0 : payload.purchasePrice,
      rouAssetCost: Number(line.rouAssetCost ?? 0),
      accumulated: carrying.accumulated,
      assetAccount: assetAccountWithClass,
      accounts: accounting.accounts
    });
    const journalId = await postLesseeJournal(trx, {
      accounting,
      companyId,
      userId,
      postingDate: exerciseDate,
      description: `Lease Purchase ${lease.leaseId} ${line.description}`,
      assets: [
        {
          leaseLineId: line.id,
          locationId: line.locationId ?? lease.locationId,
          lines: purchased.lines
        }
      ],
      lease
    });

    const asset = await trx
      .insertInto("fixedAsset")
      .values({
        fixedAssetId: await getNextSequence(trx, "fixedAsset", companyId),
        fixedAssetClassId: assetClass.id,
        name: payload.name,
        serialNumber: line.serialNumber,
        locationId: line.locationId ?? lease.locationId,
        quantity: 1,
        acquisitionCost: purchased.assetCost,
        acquisitionDate: exerciseDate,
        depreciationStartDate: exerciseDate,
        depreciationMethod: assetClass.depreciationMethod,
        usefulLifeMonths: assetClass.usefulLifeMonths,
        residualValuePercent: assetClass.residualValuePercent,
        status: "Active",
        companyId,
        createdBy: userId
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    await deleteSchedulesFrom(trx, {
      companyId,
      leaseLineIds: [line.id],
      startDate
    });
    await endAsset(trx, {
      companyId,
      userId,
      lease,
      lines,
      leaseLineId: line.id,
      status: "Purchased",
      endDate: exerciseDate,
      fixedAssetId: asset.id
    });
    const classification = classificationOf(line);
    await insertEvents(trx, {
      companyId,
      userId,
      leaseId: lease.id,
      rows: [
        {
          leaseLineId: line.id,
          eventType: "Purchase",
          effectiveDate: exerciseDate,
          liabilityBefore: carryingLiability,
          liabilityAfter: invoicedOption ? 0 : payload.purchasePrice,
          rouAssetBefore: carrying.rouAsset,
          rouAssetAfter: 0,
          gainLoss: 0,
          classificationBefore: classification,
          classificationAfter: classification,
          fixedAssetId: asset.id,
          journalId,
          notes: payload.notes
        }
      ]
    });
    return { id: lease.id };
  });
}
/**
 * Payload contract and pure blockers for `post-lease` (a lessee lease).
 * No I/O, so the server function's decisions can be pinned without a database.
 */

// Calendar dates travel as `YYYY-MM-DD` text end to end: a JavaScript Date
// would shift the day by the runtime timezone.
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a YYYY-MM-DD date");

// companyId and userId come from the server function's context, not the input.
const scope = { leaseId: z.string().min(1) };

// Terminate and Purchase act on one leased asset (one lease component).
const asset = { leaseLineId: z.string().min(1) };

/** Draft → Active: classify, measure, post the commencement journal and
 *  write the monthly schedule. */
export const activateValidator = z.object({
  type: z.literal("activate"),
  ...scope
});

/** Draft (delete), or Active with nothing invoiced or posted (void the
 *  commencement journal) → Cancelled. */
export const cancelValidator = z.object({
  type: z.literal("cancel"),
  ...scope
});

/** Remeasure every active asset from an effective date: the remaining
 *  payments are cut again from these terms. An active asset the payload does
 *  not name keeps its payment amount. */
export const modifyValidator = z
  .object({
    type: z.literal("modify"),
    ...scope,
    effectiveDate: calendarDate,
    endDate: calendarDate,
    discountRate: z.number().min(0),
    paymentFrequency: z.enum(["Monthly", "Quarterly", "Annual"]),
    annualEscalationPercent: z.number().min(0).default(0),
    lines: z
      .array(
        z.object({
          leaseLineId: z.string().min(1),
          paymentAmount: z.number().min(0)
        })
      )
      .default([]),
    notes: z.string().optional().nullable()
  })
  .refine((value) => value.endDate >= value.effectiveDate, {
    message: "The end date cannot be before the effective date",
    path: ["endDate"]
  });

/** End one asset early: derecognize its ROU asset and its liability. */
export const terminateValidator = z.object({
  type: z.literal("terminate"),
  ...scope,
  ...asset,
  terminationDate: calendarDate,
  penaltyAmount: z.number().min(0).default(0),
  notes: z.string().optional().nullable()
});

/** Exercise one asset's purchase option: its ROU asset becomes a fixed
 *  asset. */
export const purchaseValidator = z.object({
  type: z.literal("purchase"),
  ...scope,
  ...asset,
  exerciseDate: calendarDate,
  purchasePrice: z.number().min(0),
  fixedAssetClassId: z.string().min(1),
  name: z.string().trim().min(1),
  notes: z.string().optional().nullable()
});

export const payloadValidator = z.discriminatedUnion("type", [
  activateValidator,
  cancelValidator,
  modifyValidator,
  terminateValidator,
  purchaseValidator
]);

export type LeasePayload = z.infer<typeof payloadValidator>;

/** Why an open-ended lease cannot activate without the short-term expedient,
 *  and the two ways to fix it. An open-ended lease can be ended on notice, so
 *  its term is short (ASC 842-10-30-1) and carrying it on the balance sheet
 *  one notice period at a time is not supported. */
export const OPEN_ENDED_NEEDS_EXPEDIENT =
  "An open-ended lease is a short-term lease, and this company has the short-term lease expedient turned off. Turn on Short-Term Lease Expedient in Settings → Accounting, or give the lease a fixed duration on its Details step.";

/** Why a Draft lease cannot activate, or null. */
export function activateBlocker(args: {
  status: string;
  assetCount: number;
  /** The descriptions of the assets that have no payment row. */
  assetsWithoutPayments: string[];
  currencyCode: string;
  baseCurrencyCode: string | null;
}): string | null {
  if (args.status !== "Draft") {
    return `The lease is ${args.status}; only a Draft lease can be activated`;
  }
  if (args.assetCount === 0) {
    return "A lease needs at least one asset to activate";
  }
  if (args.assetsWithoutPayments.length > 0) {
    return `Every asset needs a payment row to activate: ${args.assetsWithoutPayments.join(", ")}`;
  }
  if (args.baseCurrencyCode && args.currencyCode !== args.baseCurrencyCode) {
    return "Leases in a foreign currency are not supported yet";
  }
  return null;
}
// The lifecycle of a lessee lease.
// A lease holds one or more assets (`leaseLine`); each asset is a separate
// lease component (ASC 842-10-15-28) with its own classification,
// measurement, payment rows and schedule. Each action is ONE transaction that
// locks the lease row first:
//
//   activate   Draft → Active: classify each asset (ASC 842-10-25-2 or the
//              short-term election), measure its liability at the PV of its
//              payment rows, post ONE commencement journal with lines per
//              asset and write each asset's monthly schedule with its lease
//              run rows. A Short-Term asset posts nothing: its invoices go to
//              lease expense. A lease that started before the accounting
//              cutover posts an opening balance instead.
//   cancel     Active with nothing invoiced, posted by a run, modified or
//              ended → Cancelled, the commencement journal voided. A Draft
//              is deleted instead (the app's delete route).
//   modify     remeasure every active asset from an effective date
//              (lifecycle.ts).
//   terminate  end one asset early, derecognize it, gain or loss
//              (lifecycle.ts).
//   purchase   exercise one asset's purchase option into a fixed asset
//              (lifecycle.ts).
//
// Business-validation failures are 400s (ValidationError) with the message
// the app shows; a record the caller's company does not own is a 404.

/** The carrying liability and the accumulated ROU amortization a schedule
 *  reaches before `asOf`: the last line's closing liability (the initial
 *  liability when no line falls before it) and every earlier line's
 *  amortization. */
export function balancesBefore(
  lines: LesseeScheduleLine[],
  asOf: string,
  initialLiability: number
): { carryingLiability: number; accumulated: number } {
  const before = lines.filter((line) => line.periodDate < asOf);
  return {
    carryingLiability: before.at(-1)?.closingLiability ?? initialLiability,
    accumulated: round(
      before.reduce((sum, line) => sum + line.rouAmortization, 0)
    )
  };
}

/** Why a Skipped payment of a capitalized asset cannot activate, or null.
 *  Skipped means paid outside Carbon (before Invoice From): its invoice will
 *  never relieve the lease liability, so it must be one the opening balance
 *  holds. A payment due before the commencement is not in the schedule's
 *  months and is left alone. */
export function skippedPaymentBlocker(
  payment: Pick<
    LeasePaymentRow,
    "periodStart" | "periodEnd" | "dueDate" | "paymentType" | "status"
  >,
  args: {
    description: string;
    lease: Pick<LeaseRow, "commencementDate" | "paymentTiming">;
    periodDates: string[];
    /** The opening balance's as-of date; null when there is none. */
    openingAsOf: string | null;
  }
): string | null {
  if (payment.status !== "Skipped") return null;
  if (payment.dueDate < args.lease.commencementDate) return null;
  if (
    args.openingAsOf &&
    isPaidBeforeOpening(payment, {
      commencementDate: args.lease.commencementDate,
      timing: args.lease.paymentTiming,
      periodDates: args.periodDates,
      asOf: args.openingAsOf
    })
  ) {
    return null;
  }
  const settledBy = args.openingAsOf
    ? `the opening balance on ${args.openingAsOf} still owes it`
    : "only its invoice settles the lease liability";
  return `${args.description}: the payment due ${payment.dueDate} is Skipped (paid outside Carbon), but ${settledBy}. Set Invoice From on or before ${payment.dueDate} so it is invoiced.`;
}

/** The retained earnings account default, with its class: an opening
 *  balance's difference goes there. */
async function retainedEarningsAccount(
  trx: Trx,
  companyId: string
): Promise<LeaseAccount> {
  const row = await trx
    .selectFrom("accountDefault")
    .innerJoin(
      "account",
      "account.id",
      "accountDefault.retainedEarningsAccount"
    )
    .select(["account.id", "account.class"])
    .where("accountDefault.companyId", "=", companyId)
    .executeTakeFirst();
  if (!row?.class) {
    throw new ValidationError({
      message:
        "Set the retained earnings account in Accounting → Default Accounts before activating a lease that started before accounting was set up"
    });
  }
  return { id: row.id, class: row.class };
}

async function activate(
  scope: Scope,
  payload: Extract<LeasePayload, { type: "activate" }>
): Promise<{ id: string }> {
  const { db, companyId, userId } = scope;
  return db.transaction().execute(async (trx) => {
    const lease = await lockLease(trx, companyId, payload.leaseId);
    const lines = await readLines(trx, companyId, lease.id);
    const payments = await readPayments(trx, companyId, lease.id);
    const paymentsOf = (line: LeaseLineRow) =>
      payments.filter((payment) => payment.leaseLineId === line.id);

    const company = await trx
      .selectFrom("company")
      .select(["baseCurrencyCode", "companyGroupId"])
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow();
    const blocker = activateBlocker({
      status: lease.status,
      assetCount: lines.length,
      assetsWithoutPayments: lines
        .filter((line) => paymentsOf(line).length === 0)
        .map((line) => line.description),
      currencyCode: lease.currencyCode,
      baseCurrencyCode: company.baseCurrencyCode
    });
    if (blocker) throw new ValidationError({ message: blocker });

    const { shortTermExpedient, ...thresholds } = await readThresholds(
      trx,
      companyId
    );
    // An open-ended lease can be ended on notice, so every asset is
    // short-term; it needs the expedient.
    const endDate = lease.endDate;
    if (!endDate && !shortTermExpedient) {
      throw new ValidationError({ message: OPEN_ENDED_NEEDS_EXPEDIENT });
    }
    const measured: MeasuredAsset[] = lines.map((line) =>
      endDate
        ? measureAsset({
            line,
            payments: paymentsOf(line),
            endDate,
            lease,
            thresholds,
            shortTermExpedient
          })
        : {
            line,
            liability: 0,
            classification: "Short-Term",
            classificationInputs: { openEnded: true }
          }
    );
    const recognized = measured.filter(
      (
        asset
      ): asset is MeasuredAsset & {
        classification: "Operating" | "Finance";
      } => asset.classification !== "Short-Term"
    );
    const now = datetime.timestamp();

    let commencementJournalId: string | null = null;
    if (endDate && recognized.length > 0) {
      const span = lesseeScheduleSpan(lease.commencementDate, endDate);

      // A lease that started before the accounting cutover opens with the
      // balances its schedules reach on the as-of date — the
      // cutover, or the first open period after it — and the months before
      // that are already in the opening equity: written Posted with no
      // journal. The payments those months pay are in that balance too, so
      // they are not invoiced.
      const cutoverDate = await readAccountingCutoverDate(trx, companyId);
      const openingAsOf =
        cutoverDate && lease.commencementDate < cutoverDate
          ? (
              await resolveAccountingPeriod(
                trx,
                companyId,
                cutoverDate,
                "historical-with-shift"
              )
            ).postingDate
          : null;
      for (const asset of recognized) {
        for (const payment of paymentsOf(asset.line)) {
          const skipped = skippedPaymentBlocker(payment, {
            description: asset.line.description,
            lease,
            periodDates: span.periodDates,
            openingAsOf
          });
          if (skipped) throw new ValidationError({ message: skipped });
        }
      }

      const accounting = await loadLesseeAccounting(trx, {
        companyId,
        companyGroupId: company.companyGroupId
      });
      const schedules: AssetSchedule[] = recognized.map((asset) => ({
        leaseLineId: asset.line.id,
        commencementDate: lease.commencementDate,
        fromMonth: 0,
        classification: asset.classification,
        lines: buildLesseeSchedule({
          openingLiability: asset.liability,
          openingRouAsset: asset.liability,
          payments: paymentPoints(
            paymentsOf(asset.line),
            lease.commencementDate,
            lease.paymentTiming
          ),
          months: span.months,
          annualRate: lease.discountRate,
          timing: lease.paymentTiming,
          classification: asset.classification,
          amortizationMonths: amortizationMonths(asset.line, span.months),
          periodDates: span.periodDates,
          lastMonthShare: span.lastMonthShare
        })
      }));

      const retainedEarnings = openingAsOf
        ? await retainedEarningsAccount(trx, companyId)
        : null;
      const assets: AssetLines[] = recognized.map((asset, index) => ({
        leaseLineId: asset.line.id,
        locationId: asset.line.locationId ?? lease.locationId,
        lines:
          openingAsOf && retainedEarnings
            ? openingBalanceLines({
                ...balancesBefore(
                  schedules[index]!.lines,
                  openingAsOf,
                  asset.liability
                ),
                rouAssetCost: asset.liability,
                retainedEarnings,
                accounts: accounting.accounts
              })
            : commencementLines({
                liability: asset.liability,
                accounts: accounting.accounts
              })
      }));
      commencementJournalId = await postLesseeJournal(trx, {
        accounting,
        companyId,
        userId,
        postingDate: openingAsOf ?? lease.commencementDate,
        description: `${openingAsOf ? "Lease Opening Balance" : "Lease Commencement"} ${lease.leaseId}`,
        assets,
        lease
      });

      await writeSchedules(trx, {
        leaseId: lease.id,
        schedules,
        accounts: accounting.accounts,
        companyId,
        userId,
        postedBefore: openingAsOf ?? undefined
      });

      const inOpening = openingAsOf
        ? recognized.flatMap((asset) =>
            paymentsOf(asset.line)
              .filter(
                (payment) =>
                  payment.status === "Pending" &&
                  isPaidBeforeOpening(payment, {
                    commencementDate: lease.commencementDate,
                    timing: lease.paymentTiming,
                    periodDates: span.periodDates,
                    asOf: openingAsOf
                  })
              )
              .map((payment) => payment.id)
          )
        : [];
      if (inOpening.length > 0) {
        await trx
          .updateTable("leasePayment")
          .set({ status: "Skipped", updatedBy: userId, updatedAt: now })
          .where("id", "in", inOpening)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            leasePaymentStatus.from("Skipped", ["Pending"])
          )
          .execute();
      }
    }

    await updateLineMeasurements(trx, {
      companyId,
      userId,
      rows: measured.map((asset) => {
        const isRecognized = asset.classification !== "Short-Term";
        return {
          id: asset.line.id,
          lesseeClassification: asset.classification,
          classificationInputs: asset.classificationInputs,
          initialLiability: isRecognized ? asset.liability : null,
          rouAssetCost: isRecognized ? asset.liability : null
        };
      })
    });
    await trx
      .updateTable("lease")
      .set({
        status: "Active",
        commencementJournalId,
        activatedAt: now,
        updatedBy: userId,
        updatedAt: now
      })
      .where("id", "=", lease.id)
      .where("companyId", "=", companyId)
      .where("status", "in", leaseStatus.from("Active", ["Draft"]))
      .execute();
    return { id: lease.id };
  });
}

async function cancel(
  scope: Scope,
  payload: Extract<LeasePayload, { type: "cancel" }>
): Promise<{ id: string }> {
  const { db, companyId, userId } = scope;
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();
  return db.transaction().execute(async (trx: Trx) => {
    const lease = await lockLease(trx, companyId, payload.leaseId);
    if (lease.status === "Draft") {
      throw new ValidationError({
        message: "A Draft lease is deleted, not cancelled; delete it instead"
      });
    }
    if (lease.status !== "Active") {
      throw new ValidationError({
        message: `The lease is ${lease.status}; only an Active lease with nothing invoiced or posted can be cancelled`
      });
    }

    // Cancel undoes the activation and nothing else: once an asset has
    // ended or the lease has changed, its journals and its fixed asset are
    // history that a void would leave half undone.
    const ended = (await readLines(trx, companyId, lease.id)).find(
      (line) => line.status !== "Active"
    );
    if (ended) {
      throw new ValidationError({
        message: `${ended.description} is ${ended.status}; a lease with an ended asset cannot be cancelled. Terminate its other assets instead.`
      });
    }
    const event = await trx
      .selectFrom("leaseEvent")
      .select("eventType")
      .where("leaseId", "=", lease.id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (event) {
      throw new ValidationError({
        message: `The lease has a ${event.eventType} since it commenced; terminate it instead`
      });
    }
    const invoiced = await trx
      .selectFrom("leasePayment")
      .select("id")
      .where("leaseId", "=", lease.id)
      .where("companyId", "=", companyId)
      .where("status", "=", "Invoiced")
      .executeTakeFirst();
    if (invoiced) {
      throw new ValidationError({
        message:
          "A payment of this lease is already invoiced; terminate the lease instead"
      });
    }
    const run = await heldByRun(trx, { companyId, leaseId: lease.id });
    if (run) {
      throw new ValidationError({
        message: `${run} holds this lease's entries; delete or recalculate it first`
      });
    }
    // Rows an opening balance wrote Posted carry no run line; voiding the
    // opening journal takes them back out with the rest.
    const posted = await trx
      .selectFrom("revenueRecognitionSchedule")
      .select("id")
      .where("leaseId", "=", lease.id)
      .where("companyId", "=", companyId)
      .where("status", "=", "Posted")
      .where("runLineId", "is not", null)
      .executeTakeFirst();
    if (posted) {
      throw new ValidationError({
        message:
          "A lease run has posted entries of this lease; terminate the lease instead"
      });
    }

    // The only journal an unchanged lease has: its commencement (or opening
    // balance). A Short-Term lease has none.
    if (lease.commencementJournalId) {
      const journal = await trx
        .selectFrom("journal")
        .select(sql<string>`"postingDate"::text`.as("postingDate"))
        .where("id", "=", lease.commencementJournalId)
        .where("companyId", "=", companyId)
        .executeTakeFirstOrThrow();
      const cutoverDate = await readAccountingCutoverDate(trx, companyId);
      if (isBeforeCutover(journal.postingDate, cutoverDate)) {
        throw new ValidationError({
          message:
            "This lease commenced before accounting was set up; its balances came from the opening journal. Terminate it instead."
        });
      }
      await voidLeaseJournal(trx, {
        journalId: lease.commencementJournalId,
        postingStatus: await journalPostingStatus(trx, companyId),
        companyId,
        userId,
        today
      });
    }

    // The Planned run rows cascade with their schedule lines.
    await trx
      .deleteFrom("leaseScheduleLine")
      .where("leaseId", "=", lease.id)
      .where("companyId", "=", companyId)
      .execute();
    const now = datetime.timestamp();
    await trx
      .updateTable("lease")
      .set({
        status: "Cancelled",
        closedAt: now,
        updatedBy: userId,
        updatedAt: now
      })
      .where("id", "=", lease.id)
      .where("companyId", "=", companyId)
      .where("status", "in", leaseStatus.from("Cancelled"))
      .execute();
    return { id: lease.id };
  });
}

export const postLeaseInput = payloadValidator;

export type PostLeaseInput = LeasePayload;

export async function postLeaseAction(
  ctx: ServiceContext,
  raw: z.input<typeof postLeaseInput>
) {
  const payload = postLeaseInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const scope = { db, companyId, userId };
  switch (payload.type) {
    case "activate":
      return activate(scope, payload);
    case "cancel":
      return cancel(scope, payload);
    case "modify":
      return modify(scope, payload);
    case "terminate":
      return terminate(scope, payload);
    case "purchase":
      return purchase(scope, payload);
  }
}
export type LeaseInvoiceGenerationArgs = {
  companyId: string;
  /** `YYYY-MM-DD` in the company's timezone: rows due on or before it are
   *  billed. */
  asOf: string;
  /** Bill one lease only (the lease page's action). */
  leaseId?: string;
  userId: string;
};

/** One invoice the generator drafted. */
export type DraftedLeaseInvoice = {
  invoiceId: string;
  leaseId: string;
};

export type LeaseInvoiceGenerationFailure = {
  leaseId: string;
  error: string;
};

export type LeaseInvoiceGenerationResult = {
  invoices: DraftedLeaseInvoice[];
  /** `invoices.map(i => i.invoiceId)`. */
  invoiceIds: string[];
  /** Leases whose transaction rolled back; their rows stay Pending. */
  failures: LeaseInvoiceGenerationFailure[];
};

/**
 * Drafts the purchase invoices of every lease with a Pending payment row due
 * on or before `asOf`: one Draft invoice per lease and due date, one Lease
 * line per row (a lease with several assets has a row per asset). Each
 * lease is its own transaction, so one lease's failure never rolls back another's invoice. The billed rows are stamped Invoiced
 * with their invoice line, which is what makes a second call for the same
 * day a no-op; deleting the Draft invoice or voiding a posted one returns
 * them to Pending.
 */
async function createLeaseInvoicesForDuePayments(
  db: Kysely<KyselyDatabase>,
  args: LeaseInvoiceGenerationArgs
): Promise<LeaseInvoiceGenerationResult> {
  const { companyId, asOf, leaseId } = args;

  let dueQuery = db
    .selectFrom("lease")
    .select("lease.id")
    .where("lease.companyId", "=", companyId)
    // An ended lease can still owe a termination penalty, a purchase
    // price, or a row a voided invoice returned to Pending.
    .where("lease.status", "in", BILLABLE_LEASE_STATUSES)
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom("leasePayment as p")
            .select("p.id")
            .whereRef("p.leaseId", "=", "lease.id")
            .whereRef("p.companyId", "=", "lease.companyId")
            .where("p.status", "=", "Pending")
            .where("p.dueDate", "<=", asOf)
        ),
        // An Active open-ended lease's next rows are cut by this run.
        eb.and([
          eb("lease.status", "=", "Active"),
          eb("lease.endDate", "is", null)
        ])
      ])
    )
    .orderBy("lease.leaseId");
  if (leaseId) dueQuery = dueQuery.where("lease.id", "=", leaseId);
  const leases = await dueQuery.execute();

  const invoices: DraftedLeaseInvoice[] = [];
  const failures: LeaseInvoiceGenerationFailure[] = [];
  for (const lease of leases) {
    try {
      const drafted = await db
        .transaction()
        .execute((trx) => draftLeaseInvoices(trx, args, lease.id));
      invoices.push(...drafted);
    } catch (error) {
      failures.push({
        leaseId: lease.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return {
    invoices,
    invoiceIds: invoices.map((i) => i.invoiceId),
    failures
  };
}

async function draftLeaseInvoices(
  trx: KyselyTx,
  args: LeaseInvoiceGenerationArgs,
  leaseId: string
): Promise<DraftedLeaseInvoice[]> {
  const { companyId, asOf, userId } = args;

  const lease = await trx
    .selectFrom("lease")
    .select([
      "id",
      "status",
      "endDate",
      "supplierId",
      "supplierContactId",
      "supplierLocationId",
      "locationId",
      "currencyCode"
    ])
    .where("id", "=", leaseId)
    .where("companyId", "=", companyId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  if (!isBillableLeaseStatus(lease.status)) return [];
  if (lease.status === "Active" && lease.endDate === null) {
    await rollOpenEndedLeasePayments(trx, { companyId, userId, leaseId, asOf });
  }

  const rows = await trx
    .selectFrom("leasePayment as p")
    .innerJoin("leaseLine as l", (join) =>
      join
        .onRef("l.id", "=", "p.leaseLineId")
        .onRef("l.companyId", "=", "p.companyId")
    )
    .select([
      "p.id",
      "p.paymentType",
      "p.amount",
      sql<string>`p."periodStart"::text`.as("periodStart"),
      sql<string>`p."periodEnd"::text`.as("periodEnd"),
      sql<string>`p."dueDate"::text`.as("dueDate"),
      "l.description",
      "l.locationId"
    ])
    .where("p.leaseId", "=", leaseId)
    .where("p.companyId", "=", companyId)
    .where("p.status", "=", "Pending")
    .where("p.dueDate", "<=", asOf)
    .orderBy("p.dueDate")
    .orderBy("l.sortOrder")
    .orderBy("p.paymentType")
    .forUpdate("p")
    .execute();
  if (rows.length === 0) return [];

  const payment = await trx
    .selectFrom("supplierPayment")
    .select([
      "invoiceSupplierId",
      "invoiceSupplierContactId",
      "invoiceSupplierLocationId",
      "paymentTermId"
    ])
    .where("supplierId", "=", lease.supplierId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();

  // The supplier's tax code taxes each line at the rate in force on its due
  // date. A supplier with no code bills no tax, as before tax codes, and nor
  // does a Reverse Charge code: the supplier charges none, and posting
  // self-assesses it from the code's components.
  const taxCode = await readSupplierTaxCode(trx, companyId, lease.supplierId);
  const decimals = taxCode
    ? await currencyDecimals(trx, companyId, lease.currencyCode)
    : null;

  const byDueDate = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = byDueDate.get(row.dueDate) ?? [];
    group.push(row);
    byDueDate.set(row.dueDate, group);
  }

  const drafted: DraftedLeaseInvoice[] = [];
  for (const [dueDate, group] of byDueDate) {
    const subtotal = round(
      group.reduce((sum, row) => sum + Number(row.amount), 0)
    );
    // The invoice is dated its due date: the tax point.
    const taxPercent = chargedRateOr(taxCode, 0, dueDate);
    const lineTax = (amount: number) =>
      decimals === null ? 0 : applyRate(amount, taxPercent, decimals);
    const totalTax = round(
      group.reduce((sum, row) => sum + lineTax(Number(row.amount)), 0)
    );
    const invoiceId = await getNextSequence(trx, "purchaseInvoice", companyId);
    // Every purchase invoice hangs off a supplier interaction, as the ERP's
    // `insertPurchaseInvoice` creates one.
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ companyId, supplierId: lease.supplierId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const invoice = await trx
      .insertInto("purchaseInvoice")
      .values({
        invoiceId,
        status: "Draft",
        supplierId: lease.supplierId,
        invoiceSupplierId: payment?.invoiceSupplierId ?? lease.supplierId,
        invoiceSupplierContactId:
          payment?.invoiceSupplierContactId ?? lease.supplierContactId,
        invoiceSupplierLocationId:
          payment?.invoiceSupplierLocationId ?? lease.supplierLocationId,
        supplierInteractionId: interaction.id,
        locationId: lease.locationId,
        paymentTermId: payment?.paymentTermId ?? null,
        // v1 leases are base currency only.
        currencyCode: lease.currencyCode,
        exchangeRate: 1,
        dateIssued: dueDate,
        subtotal,
        totalDiscount: 0,
        totalAmount: round(subtotal + totalTax),
        totalTax,
        companyId,
        createdBy: userId
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({
        id: invoice.id,
        locationId: lease.locationId,
        supplierShippingCost: 0,
        companyId,
        updatedBy: userId
      })
      .execute();

    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        group.map((row, index) => ({
          invoiceId: invoice.id,
          invoiceLineType: "Lease" as const,
          leaseId,
          leasePaymentId: row.id,
          locationId: row.locationId ?? lease.locationId,
          description: leasePaymentDescription(row.description, row),
          quantity: 1,
          supplierUnitPrice: Number(row.amount),
          supplierShippingCost: 0,
          supplierTaxAmount: lineTax(Number(row.amount)),
          taxPercent,
          taxCodeId: taxCode?.id ?? null,
          exchangeRate: 1,
          sortOrder: index + 1,
          companyId,
          createdBy: userId
        }))
      )
      .execute();

    await trx
      .updateTable("leasePayment")
      .set((eb) => ({
        status: "Invoiced",
        purchaseInvoiceLineId: eb
          .selectFrom("purchaseInvoiceLine")
          .select("purchaseInvoiceLine.id")
          .whereRef(
            "purchaseInvoiceLine.leasePaymentId",
            "=",
            "leasePayment.id"
          )
          .where("purchaseInvoiceLine.invoiceId", "=", invoice.id)
          .where("purchaseInvoiceLine.companyId", "=", companyId),
        updatedBy: userId,
        updatedAt: sql`now()`
      }))
      .where("companyId", "=", companyId)
      .where("status", "in", leasePaymentStatus.from("Invoiced", ["Pending"]))
      .where(
        "id",
        "in",
        group.map((row) => row.id)
      )
      .execute();

    drafted.push({ invoiceId: invoice.id, leaseId });
  }
  return drafted;
}

/**
 * The lease supplier's tax code (`supplierTax.taxCodeId`) with every
 * component (`loadTaxCodes`); null when the supplier has none. A retired
 * code the supplier still names keeps billing, as on every other document.
 */
async function readSupplierTaxCode(
  trx: KyselyTx,
  companyId: string,
  supplierId: string
): Promise<TaxCodeInput | null> {
  const supplierTax = await trx
    .selectFrom("supplierTax")
    .select("taxCodeId")
    .where("supplierId", "=", supplierId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!supplierTax?.taxCodeId) return null;
  const codes = await sharedPostings.loadTaxCodes(
    trx,
    companyId,
    [supplierTax.taxCodeId],
    null
  );
  return codes.get(supplierTax.taxCodeId) ?? null;
}

/**
 * Cuts an open-ended lease's payment rows forward to one period past `asOf`
 * (`openEndedLeaseHorizon`), for each active asset with a payment: only the
 * periods after its last Rent row, so an edited or deleted row is never cut
 * again (`cutLeasePaymentRows`, as at setup). The lease row is locked by the
 * caller.
 */
export async function rollOpenEndedLeasePayments(
  trx: KyselyTx,
  args: { companyId: string; userId: string; leaseId: string; asOf: string }
): Promise<number> {
  const { companyId, userId, leaseId, asOf } = args;
  const lease = await trx
    .selectFrom("lease")
    .select([
      sql<string>`"commencementDate"::text`.as("commencementDate"),
      sql<string>`"invoiceFromDate"::text`.as("invoiceFromDate"),
      "paymentFrequency",
      "paymentTiming",
      "annualEscalationPercent",
      "currencyCode"
    ])
    .where("id", "=", leaseId)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const lines = await trx
    .selectFrom("leaseLine as l")
    .leftJoin("leasePayment as p", (join) =>
      join
        .onRef("p.leaseLineId", "=", "l.id")
        .onRef("p.companyId", "=", "l.companyId")
        .on("p.paymentType", "=", "Rent")
    )
    .select([
      "l.id",
      "l.paymentAmount",
      "l.purchaseOptionAmount",
      "l.purchaseOptionReasonablyCertain",
      sql<string | null>`max(p."periodStart")::text`.as("lastPeriodStart")
    ])
    .where("l.leaseId", "=", leaseId)
    .where("l.companyId", "=", companyId)
    .where("l.status", "=", "Active")
    .where("l.paymentAmount", ">", 0)
    .groupBy([
      "l.id",
      "l.paymentAmount",
      "l.purchaseOptionAmount",
      "l.purchaseOptionReasonablyCertain"
    ])
    .execute();
  if (lines.length === 0) return 0;

  const decimals = await currencyDecimals(trx, companyId, lease.currencyCode);
  const through = openEndedLeaseHorizon(
    lease.commencementDate,
    asOf,
    lease.paymentFrequency
  );
  const rows = lines.flatMap(
    (line) =>
      cutLeasePaymentRows({
        lease: { ...lease, endDate: null },
        asset: line,
        decimals,
        through,
        after: line.lastPeriodStart
      }).rows
  );
  if (rows.length > 0) {
    await trx
      .insertInto("leasePayment")
      .values(
        rows.map((row) => ({ ...row, leaseId, companyId, createdBy: userId }))
      )
      .execute();
  }
  return rows.length;
}

/** "Forklift FL-12 — 2027-01-01 to 2027-01-31", or for a one-off payment
 *  "Forklift FL-12 — Purchase Option": the leased asset and what is paid. */
export function leasePaymentDescription(
  assetDescription: string,
  row: {
    paymentType: Database["public"]["Enums"]["leasePaymentType"];
    periodStart: string;
    periodEnd: string;
  }
): string {
  if (row.paymentType !== "Rent") {
    return `${assetDescription} — ${row.paymentType}`;
  }
  return `${assetDescription} — ${row.periodStart} to ${row.periodEnd}`;
}

export const createLeaseInvoicesInput = z.object({
  /** `YYYY-MM-DD` in the company's timezone. */
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Bill one lease only. */
  leaseId: z.string().optional()
});

export const createLeaseInvoicesPermission = Permissions.all(
  Permissions.Purchasing.Leases.Edit,
  Permissions.Invoicing.PurchaseInvoices.Create
) satisfies PermissionRule<z.output<typeof createLeaseInvoicesInput>>;

/** Drafts the lease invoices due on or before `asOf` (see
 *  `createLeaseInvoicesForDuePayments`). A lease that fails is reported in
 *  `failures`, never thrown, so the others still draft. */
export async function createLeaseInvoices(
  ctx: ServiceContext,
  raw: z.input<typeof createLeaseInvoicesInput>
) {
  const { asOf, leaseId } = createLeaseInvoicesInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  return createLeaseInvoicesForDuePayments(db, {
    companyId,
    userId,
    asOf,
    leaseId
  });
}

// ── Purchase requisitions ───────────────────────────────────────────────────
// A requisition is Ordered exactly while it points at a PO line. Deleting the
// line reopens it first (`releasePurchaseRequisitions`), so it is back in
// the queue.

/** The PO statuses whose unreceived lines count as already on order. */
const ON_ORDER_STATUSES = [
  "Planned",
  "Needs Approval",
  "To Review",
  "To Receive",
  "To Receive and Invoice"
] as const satisfies ReadonlyArray<
  Database["public"]["Enums"]["purchaseOrderStatus"]
>;

/**
 * Inserts a requisition with the item's preferred supplier, read in the same
 * statement. Nothing is inserted unless the location, item and job (when
 * given) are the company's. An id the caller already used returns that
 * requisition, so a resubmit never adds a second; null when the references
 * are not the company's or the id is someone else's.
 */
export async function insertPurchaseRequisition(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    requisition: {
      id?: string;
      itemId: string;
      locationId: string;
      quantity: number;
      neededBy: string;
      jobId?: string;
      note?: string;
    };
  }
): Promise<{ id: string } | null> {
  const { companyId, userId, requisition } = args;
  const jobId = requisition.jobId ?? null;
  const inserted = await db
    .insertInto("purchaseRequisition")
    .columns([
      "id",
      "companyId",
      "locationId",
      "itemId",
      "quantity",
      "neededBy",
      "jobId",
      "note",
      "supplierId",
      "createdBy"
    ])
    .expression((eb) =>
      eb
        .selectFrom("location as l")
        .innerJoin("item as i", (join) =>
          join
            .on("i.id", "=", requisition.itemId)
            .onRef("i.companyId", "=", "l.companyId")
        )
        .leftJoin("itemReplenishment as ir", (join) =>
          join
            .onRef("ir.itemId", "=", "i.id")
            .onRef("ir.companyId", "=", "l.companyId")
        )
        .select((s) => [
          requisition.id
            ? s.val(requisition.id).as("id")
            : s.fn<string>("id", [s.val("preq")]).as("id"),
          "l.companyId",
          "l.id as locationId",
          "i.id as itemId",
          s.cast(s.val(requisition.quantity), "numeric").as("quantity"),
          s.cast(s.val(requisition.neededBy), "date").as("neededBy"),
          s.val(jobId).as("jobId"),
          s.val(requisition.note ?? null).as("note"),
          "ir.preferredSupplierId",
          s.val(userId).as("createdBy")
        ])
        .where("l.id", "=", requisition.locationId)
        .where("l.companyId", "=", companyId)
        .$if(jobId !== null, (qb) =>
          qb.where(({ exists, selectFrom }) =>
            exists(
              selectFrom("job")
                .select("job.id")
                .where("job.id", "=", jobId!)
                .where("job.companyId", "=", companyId)
            )
          )
        )
    )
    .onConflict((oc) => oc.columns(["id", "companyId"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (inserted) return inserted;
  if (!requisition.id) return null;
  // the id was taken: a resubmit of this user's requisition, or not ours to return
  const existing = await db
    .selectFrom("purchaseRequisition")
    .select("id")
    .where("id", "=", requisition.id)
    .where("companyId", "=", companyId)
    .where("createdBy", "=", userId)
    .executeTakeFirst();
  return existing ?? null;
}

export type PurchaseRequisitionState =
  Database["public"]["Enums"]["purchaseRequisitionStatus"];

/** A purchase requisition, as every read returns it. */
export type PurchaseRequisition = {
  id: string;
  itemId: string;
  itemReadableId: string;
  itemName: string;
  unitOfMeasureCode: string | null;
  quantity: number;
  neededBy: string;
  locationId: string;
  locationName: string;
  jobId: string | null;
  jobReadableId: string | null;
  note: string | null;
  supplierId: string | null;
  supplierName: string | null;
  status: PurchaseRequisitionState;
  dismissedReason: string | null;
  purchaseOrderId: string | null;
  purchaseOrderReadableId: string | null;
  requestedBy: string;
  requestedByName: string | null;
  createdAt: string;
};

/** The company's requisitions with every column the resource returns. */
function selectPurchaseRequisitions(
  db: Kysely<KyselyDatabase>,
  companyId: string
) {
  return db
    .selectFrom("purchaseRequisition as pr")
    .innerJoin("item as i", "i.id", "pr.itemId")
    .innerJoin("location as l", (join) =>
      join
        .onRef("l.id", "=", "pr.locationId")
        .onRef("l.companyId", "=", "pr.companyId")
    )
    .innerJoin("user as u", "u.id", "pr.createdBy")
    .leftJoin("job as jb", "jb.id", "pr.jobId")
    .leftJoin("supplier as s", "s.id", "pr.supplierId")
    .leftJoin("purchaseOrderLine as pol", "pol.id", "pr.purchaseOrderLineId")
    .leftJoin("purchaseOrder as po", "po.id", "pol.purchaseOrderId")
    .select((eb) => [
      "pr.id",
      "pr.itemId",
      eb.fn
        .coalesce("i.readableIdWithRevision", "i.readableId")
        .as("itemReadableId"),
      "i.name as itemName",
      "i.unitOfMeasureCode",
      "pr.quantity",
      "pr.neededBy",
      "pr.locationId",
      "l.name as locationName",
      "pr.jobId",
      "jb.jobId as jobReadableId",
      "pr.note",
      "pr.supplierId",
      "s.name as supplierName",
      "pr.status",
      "pr.dismissedReason",
      "po.id as purchaseOrderId",
      "po.purchaseOrderId as purchaseOrderReadableId",
      "pr.createdBy as requestedBy",
      "u.fullName as requestedByName",
      eb.cast<string>("pr.createdAt", "text").as("createdAt")
    ])
    .where("pr.companyId", "=", companyId);
}

/** One requisition of the company, or undefined. */
export async function getPurchaseRequisition(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; id: string }
): Promise<PurchaseRequisition | undefined> {
  const row = await selectPurchaseRequisitions(db, args.companyId)
    .where("pr.id", "=", args.id)
    .executeTakeFirst();
  return row;
}

/** One user's requisitions, newest first. */
export async function getMyPurchaseRequisitions(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    status?: PurchaseRequisitionState;
    limit: number;
  }
): Promise<PurchaseRequisition[]> {
  const rows = await selectPurchaseRequisitions(db, args.companyId)
    .where("pr.createdBy", "=", args.userId)
    .$if(!!args.status, (q) => q.where("pr.status", "=", args.status!))
    .orderBy("pr.createdAt", "desc")
    .limit(args.limit)
    .execute();
  return rows;
}

export type PurchaseRequisitionSupplierOption = {
  supplierId: string;
  name: string;
  preferred: boolean;
  unitPrice: number | null;
  currencyCode: string | null;
  supplierUnitOfMeasureCode: string | null;
  conversionFactor: number;
  minimumOrderQuantity: number | null;
};

export type PurchaseRequisitionQueueRow = PurchaseRequisition & {
  quantityOnHand: number;
  quantityOnOrder: number;
  /** The item's active suppliers, the preferred one first. */
  suppliers: PurchaseRequisitionSupplierOption[];
  /** The chosen supplier's oldest Draft PO at the requisition's location. */
  draftPurchaseOrder: { id: string; purchaseOrderId: string } | null;
};

/**
 * The buyer queue: requisitions not yet ordered, soonest needed first, each
 * with what the buyer decides on in one read — stock on hand and on order at
 * its location, the item's active suppliers with their prices, and the chosen
 * supplier's Draft PO there. Paged by (neededBy, id) after a cursor.
 */
export async function getPurchaseRequisitionQueue(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    locationId?: string | null;
    after?: { neededBy: string; id: string } | null;
    limit: number;
  }
): Promise<PurchaseRequisitionQueueRow[]> {
  const { after, locationId } = args;
  const rows = await selectPurchaseRequisitions(db, args.companyId)
    .leftJoin("itemReplenishment as ir", (join) =>
      join
        .onRef("ir.itemId", "=", "pr.itemId")
        .onRef("ir.companyId", "=", "pr.companyId")
    )
    .select((eb) => [
      eb.fn
        .coalesce(
          eb
            .selectFrom("itemStockQuantities as q")
            .select((q) => q.fn.sum<number>("q.quantityOnHand").as("quantity"))
            .whereRef("q.companyId", "=", "pr.companyId")
            .whereRef("q.itemId", "=", "pr.itemId")
            .whereRef("q.locationId", "=", "pr.locationId"),
          eb.lit(0)
        )
        .as("quantityOnHand"),
      eb.fn
        .coalesce(
          eb
            .selectFrom("purchaseOrderLine as ool")
            .innerJoin("purchaseOrder as oo", "oo.id", "ool.purchaseOrderId")
            .select((o) =>
              o.fn
                .sum<number>(
                  o(
                    "ool.quantityToReceive",
                    "*",
                    o.fn.coalesce("ool.conversionFactor", o.lit(1))
                  )
                )
                .as("quantity")
            )
            .whereRef("ool.companyId", "=", "pr.companyId")
            .whereRef("ool.itemId", "=", "pr.itemId")
            .whereRef("ool.locationId", "=", "pr.locationId")
            .where("oo.status", "in", ON_ORDER_STATUSES),
          eb.lit(0)
        )
        .as("quantityOnOrder"),
      jsonArrayFrom(
        eb
          .selectFrom("supplierPart as sp")
          .innerJoin("supplier as sup", "sup.id", "sp.supplierId")
          .select((o) => [
            "sp.supplierId",
            "sup.name",
            o(
              "sp.supplierId",
              "is not distinct from",
              o.ref("ir.preferredSupplierId")
            ).as("preferred"),
            "sp.supplierUnitPrice as unitPrice",
            o.fn
              .coalesce("sp.currencyCode", "sup.currencyCode")
              .as("currencyCode"),
            "sp.supplierUnitOfMeasureCode",
            "sp.conversionFactor",
            "sp.minimumOrderQuantity"
          ])
          .whereRef("sp.companyId", "=", "pr.companyId")
          .whereRef("sp.itemId", "=", "pr.itemId")
          .where("sp.active", "=", true)
          .where((o) =>
            o(
              o.fn.coalesce("sup.supplierStatus", o.val("Active")),
              "=",
              "Active"
            )
          )
          .orderBy(
            (o) =>
              o(
                "sp.supplierId",
                "is not distinct from",
                o.ref("ir.preferredSupplierId")
              ),
            "desc"
          )
          .orderBy("sup.name")
      ).as("suppliers"),
      jsonObjectFrom(
        eb
          .selectFrom("purchaseOrder as dpo")
          .innerJoin("purchaseOrderDelivery as d", "d.id", "dpo.id")
          .select(["dpo.id", "dpo.purchaseOrderId"])
          .whereRef("dpo.companyId", "=", "pr.companyId")
          .whereRef("dpo.supplierId", "=", "pr.supplierId")
          .whereRef("d.locationId", "=", "pr.locationId")
          .where("dpo.status", "=", "Draft")
          .where("dpo.purchaseOrderType", "=", "Purchase")
          .orderBy("dpo.createdAt")
          .limit(1)
      ).as("draftPurchaseOrder")
    ])
    .where("pr.status", "=", "Open")
    .$if(!!locationId, (qb) => qb.where("pr.locationId", "=", locationId!))
    .$if(!!after, (qb) =>
      qb.where((eb) =>
        eb(
          eb.refTuple("pr.neededBy", "pr.id"),
          ">",
          eb.tuple(after!.neededBy, after!.id)
        )
      )
    )
    .orderBy("pr.neededBy")
    .orderBy("pr.id")
    .limit(args.limit)
    .execute();
  return rows as PurchaseRequisitionQueueRow[];
}

/** Points open requisitions at a supplier of the company; the ids changed. */
export async function setPurchaseRequisitionSupplier(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; userId: string; ids: string[]; supplierId: string }
): Promise<string[]> {
  const rows = await db
    .updateTable("purchaseRequisition")
    .set({
      supplierId: args.supplierId,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .where("id", "in", args.ids)
    .where("companyId", "=", args.companyId)
    .where("status", "=", "Open")
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom("supplier")
          .select("supplier.id")
          .where("supplier.id", "=", args.supplierId)
          .where("supplier.companyId", "=", args.companyId)
      )
    )
    .returning("id")
    .execute();
  return rows.map((row) => row.id);
}

/**
 * Changes the quantity, date or note of a requester's own requisition while it
 * is open and not yet ordered; false when there is no such requisition.
 */
export async function updatePurchaseRequisition(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    id: string;
    quantity?: number;
    neededBy?: string;
    note?: string | null;
  }
): Promise<boolean> {
  const row = await db
    .updateTable("purchaseRequisition")
    .set({
      ...(args.quantity !== undefined && { quantity: args.quantity }),
      ...(args.neededBy !== undefined && { neededBy: args.neededBy }),
      ...(args.note !== undefined && { note: args.note }),
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .where("id", "=", args.id)
    .where("companyId", "=", args.companyId)
    .where("createdBy", "=", args.userId)
    .where("status", "=", "Open")
    .returning("id")
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Moves open requisitions to Dismissed or Cancelled; the ids changed.
 * `createdBy` limits it to one requester's own (a cancel).
 */
export async function closePurchaseRequisitions(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    ids: string[];
    status: "Dismissed" | "Cancelled";
    dismissedReason?: string;
    createdBy?: string;
  }
): Promise<string[]> {
  let query = db
    .updateTable("purchaseRequisition")
    .set({
      status: args.status,
      dismissedReason:
        args.status === "Dismissed" ? (args.dismissedReason ?? null) : null,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .where("id", "in", args.ids)
    .where("companyId", "=", args.companyId)
    .where("status", "in", purchaseRequisitionStatus.from(args.status));
  if (args.createdBy) query = query.where("createdBy", "=", args.createdBy);
  const rows = await query.returning("id").execute();
  return rows.map((row) => row.id);
}

/** Which of the requisitions asked for changed, and which someone had already handled. */
export function purchaseRequisitionChange(ids: string[], changed: string[]) {
  const done = new Set(changed);
  return {
    changed,
    alreadyHandled: ids.filter((id) => !done.has(id))
  };
}

export type PurchaseRequisitionToOrder = {
  id: string;
  itemId: string;
  itemReadableId: string;
  itemName: string;
  itemType: string | null;
  unitOfMeasureCode: string | null;
  purchasingBlocked: boolean;
  quantity: number;
  neededBy: string;
  locationId: string;
  jobId: string | null;
  supplierId: string | null;
  supplierCurrencyCode: string | null;
  /** Per inventory unit, in the base currency: the price when the supplier part has none. */
  itemUnitCost: number | null;
  supplierPart:
    | (RequisitionSupplierPart & {
        supplierPartId: string | null;
        supplierUnitOfMeasureCode: string | null;
      })
    | null;
};

/** The open requisitions among `ids`, with what their PO lines are priced from. */
export async function getPurchaseRequisitionsToOrder(
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; ids: string[] }
): Promise<PurchaseRequisitionToOrder[]> {
  const rows = await db
    .selectFrom("purchaseRequisition as pr")
    .innerJoin("item as i", "i.id", "pr.itemId")
    .leftJoin("itemReplenishment as ir", (join) =>
      join
        .onRef("ir.itemId", "=", "pr.itemId")
        .onRef("ir.companyId", "=", "pr.companyId")
    )
    .leftJoin("supplier as s", "s.id", "pr.supplierId")
    .leftJoin("itemCost as ic", (join) =>
      join
        .onRef("ic.itemId", "=", "pr.itemId")
        .onRef("ic.companyId", "=", "pr.companyId")
    )
    // the supplier's oldest active part for the item
    .leftJoinLateral(
      (eb) =>
        eb
          .selectFrom("supplierPart as sp")
          .select((o) => [
            "sp.id",
            "sp.supplierPartId",
            "sp.supplierUnitPrice",
            "sp.currencyCode",
            "sp.conversionFactor",
            "sp.minimumOrderQuantity",
            "sp.orderMultiple",
            "sp.supplierUnitOfMeasureCode",
            jsonArrayFrom(
              o
                .selectFrom("supplierPartPrice as spp")
                .select(["spp.quantity", "spp.supplierUnitPrice"])
                .whereRef("spp.supplierPartId", "=", "sp.id")
                .orderBy("spp.quantity")
            ).as("priceBreaks")
          ])
          .whereRef("sp.companyId", "=", "pr.companyId")
          .whereRef("sp.itemId", "=", "pr.itemId")
          .whereRef("sp.supplierId", "=", "pr.supplierId")
          .where("sp.active", "=", true)
          .orderBy("sp.createdAt")
          .limit(1)
          .as("sp"),
      (join) => join.onTrue()
    )
    .select((eb) => [
      "pr.id",
      "pr.itemId",
      eb.fn
        .coalesce("i.readableIdWithRevision", "i.readableId")
        .as("itemReadableId"),
      "i.name as itemName",
      "i.type as itemType",
      "i.unitOfMeasureCode",
      eb.fn
        .coalesce("ir.purchasingBlocked", eb.lit(false))
        .as("purchasingBlocked"),
      "pr.quantity",
      "pr.neededBy",
      "pr.locationId",
      "pr.jobId",
      "pr.supplierId",
      "s.currencyCode as supplierCurrencyCode",
      "ic.unitCost as itemUnitCost",
      "sp.id as supplierPartRowId",
      "sp.supplierPartId",
      "sp.supplierUnitPrice",
      "sp.currencyCode",
      "sp.conversionFactor",
      "sp.minimumOrderQuantity",
      "sp.orderMultiple",
      "sp.supplierUnitOfMeasureCode",
      "sp.priceBreaks"
    ])
    .where("pr.companyId", "=", args.companyId)
    .where("pr.id", "in", args.ids)
    .where("pr.status", "=", "Open")
    .orderBy("pr.neededBy")
    .orderBy("pr.id")
    .execute();
  return rows.map(
    ({
      supplierPartRowId,
      supplierPartId,
      supplierUnitPrice,
      currencyCode,
      conversionFactor,
      minimumOrderQuantity,
      orderMultiple,
      supplierUnitOfMeasureCode,
      priceBreaks,
      ...row
    }) => ({
      ...row,
      supplierPart: supplierPartRowId
        ? {
            supplierPartId,
            supplierUnitPrice,
            currencyCode,
            conversionFactor,
            minimumOrderQuantity,
            orderMultiple,
            supplierUnitOfMeasureCode,
            priceBreaks: priceBreaks ?? []
          }
        : null
    })
  );
}

/** Each (supplier, location)'s oldest Draft purchase order, keyed `supplierId:locationId`. */
export async function getDraftPurchaseOrdersFor(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    pairs: ReadonlyArray<{ supplierId: string; locationId: string }>;
  }
): Promise<
  Map<
    string,
    {
      id: string;
      purchaseOrderId: string;
      currencyCode: string | null;
      exchangeRate: number;
    }
  >
> {
  if (args.pairs.length === 0) return new Map();
  const rows = await db
    .selectFrom("purchaseOrder as po")
    .innerJoin("purchaseOrderDelivery as d", "d.id", "po.id")
    .distinctOn(["po.supplierId", "d.locationId"])
    .select([
      "po.id",
      "po.purchaseOrderId",
      "po.supplierId",
      "d.locationId",
      "po.currencyCode",
      "po.exchangeRate"
    ])
    .where("po.companyId", "=", args.companyId)
    .where("po.status", "=", "Draft")
    .where("po.purchaseOrderType", "=", "Purchase")
    .where((eb) =>
      eb(
        eb.refTuple("po.supplierId", "d.locationId"),
        "in",
        args.pairs.map((p) => eb.tuple(p.supplierId, p.locationId))
      )
    )
    .orderBy("po.supplierId")
    .orderBy("d.locationId")
    .orderBy("po.createdAt")
    .execute();
  return new Map(
    rows.map((row) => [
      `${row.supplierId}:${row.locationId}`,
      {
        id: row.id,
        purchaseOrderId: row.purchaseOrderId,
        currencyCode: row.currencyCode,
        exchangeRate: row.exchangeRate ?? 1
      }
    ])
  );
}

export type PurchaseRequisitionLine = {
  requisitionId: string;
  supplierId: string;
  purchaseOrderId: string;
  purchaseOrderLineType: Database["public"]["Enums"]["purchaseOrderLineType"];
  itemId: string;
  description: string;
  purchaseQuantity: number;
  purchaseUnitOfMeasureCode: string | null;
  inventoryUnitOfMeasureCode: string | null;
  conversionFactor: number;
  supplierUnitPrice: number;
  exchangeRate: number;
  supplierPartId: string | null;
  taxCodeId: string | null;
  taxPercent: number;
  supplierTaxAmount: number;
  requiredDate: string;
  locationId: string;
  jobId: string | null;
};

/**
 * Orders requisitions onto Draft POs; call it in a transaction. The target POs
 * are locked in id order (two buyers adding to one PO wait, never deadlock)
 * and must still be Draft. Then the requisitions are locked, also in id order,
 * and each one still Open and for the supplier it was priced for is Ordered
 * onto its PO line. One someone else ordered, dismissed or re-pointed
 * meanwhile is skipped. Returns the requisitions ordered, with their PO line.
 */
export async function orderPurchaseRequisitionLines(
  tx: Kysely<KyselyDatabase>,
  args: { companyId: string; userId: string; lines: PurchaseRequisitionLine[] }
): Promise<
  {
    requisitionId: string;
    purchaseOrderId: string;
    purchaseOrderLineId: string;
  }[]
> {
  const { companyId, userId } = args;
  if (args.lines.length === 0) return [];
  const drafts = await tx
    .selectFrom("purchaseOrder")
    .select("id")
    .where("id", "in", [...new Set(args.lines.map((l) => l.purchaseOrderId))])
    .where("companyId", "=", companyId)
    .where("status", "=", "Draft")
    .orderBy("id")
    .forUpdate()
    .execute();
  const lockedOrders = new Set(drafts.map((po) => po.id));

  const claimed = await tx
    .selectFrom("purchaseRequisition")
    .select(["id", "supplierId"])
    .where(
      "id",
      "in",
      args.lines.map((l) => l.requisitionId)
    )
    .where("companyId", "=", companyId)
    .where("status", "=", "Open")
    .orderBy("id")
    .forUpdate()
    .execute();
  const supplierOf = new Map(claimed.map((r) => [r.id, r.supplierId]));
  const lines = args.lines.filter(
    (l) =>
      lockedOrders.has(l.purchaseOrderId) &&
      supplierOf.get(l.requisitionId) === l.supplierId
  );
  if (lines.length === 0) return [];
  const orderIds = [...new Set(lines.map((l) => l.purchaseOrderId))];

  // A line added by hand forfeits a planning PO's approval bypass; so does this one.
  await tx
    .updateTable("purchaseOrder")
    .set({ createdFromPlanning: false })
    .where("id", "in", orderIds)
    .where("companyId", "=", companyId)
    .where("createdFromPlanning", "=", true)
    .execute();

  const lastSortOrders = await tx
    .selectFrom("purchaseOrderLine")
    .select((eb) => ["purchaseOrderId", eb.fn.max("sortOrder").as("sortOrder")])
    .where("purchaseOrderId", "in", orderIds)
    .where("companyId", "=", companyId)
    .groupBy("purchaseOrderId")
    .execute();
  const nextSortOrder = new Map(
    lastSortOrders.map((row) => [
      row.purchaseOrderId,
      Number(row.sortOrder ?? 0)
    ])
  );
  // Each line's sort order is unique on its PO, so it pairs the inserted row
  // back with its requisition.
  const placed = new Map<string, PurchaseRequisitionLine>();
  const values = lines
    .toSorted(
      (a, b) =>
        a.requiredDate.localeCompare(b.requiredDate) ||
        a.requisitionId.localeCompare(b.requisitionId)
    )
    .map((line) => {
      const sortOrder = (nextSortOrder.get(line.purchaseOrderId) ?? 0) + 1;
      nextSortOrder.set(line.purchaseOrderId, sortOrder);
      placed.set(`${line.purchaseOrderId}:${sortOrder}`, line);
      return {
        purchaseOrderId: line.purchaseOrderId,
        companyId,
        purchaseOrderLineType: line.purchaseOrderLineType,
        itemId: line.itemId,
        description: line.description,
        purchaseQuantity: line.purchaseQuantity,
        purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
        inventoryUnitOfMeasureCode: line.inventoryUnitOfMeasureCode,
        conversionFactor: line.conversionFactor,
        supplierUnitPrice: line.supplierUnitPrice,
        exchangeRate: line.exchangeRate,
        supplierShippingCost: 0,
        supplierPartId: line.supplierPartId,
        taxCodeId: line.taxCodeId,
        taxPercent: line.taxPercent,
        supplierTaxAmount: line.supplierTaxAmount,
        requiredDate: line.requiredDate,
        locationId: line.locationId,
        jobId: line.jobId,
        sortOrder,
        createdBy: userId
      };
    });
  const inserted = await tx
    .insertInto("purchaseOrderLine")
    .values(values)
    .returning(["id", "purchaseOrderId", "sortOrder"])
    .execute();
  const ordered = inserted.map((row) => {
    const line = placed.get(`${row.purchaseOrderId}:${row.sortOrder}`)!;
    return { requisitionId: line.requisitionId, lineId: row.id, line };
  });

  const [first, ...rest] = ordered;
  await tx
    .updateTable("purchaseRequisition")
    .set((eb) => {
      let lineOf = eb
        .case()
        .when("id", "=", first!.requisitionId)
        .then(first!.lineId);
      for (const row of rest) {
        lineOf = lineOf.when("id", "=", row.requisitionId).then(row.lineId);
      }
      return {
        status: "Ordered" as const,
        purchaseOrderLineId: lineOf.end(),
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      };
    })
    .where(
      "id",
      "in",
      ordered.map((row) => row.requisitionId)
    )
    .where("companyId", "=", companyId)
    .execute();
  return ordered.map((row) => ({
    requisitionId: row.requisitionId,
    purchaseOrderId: row.line.purchaseOrderId,
    purchaseOrderLineId: row.lineId
  }));
}

/** One outside processing line as Reprice prices it, in the order's currency. */
export type OutsideProcessingRepricingLine = {
  id: string;
  jobReadableId: string | null;
  purchaseQuantity: number;
  currentUnitPrice: number;
  newUnitPrice: number;
};

/** The outside processing lines of one process on an order, priced together. */
export type OutsideProcessingRepricingGroup = {
  processId: string;
  processName: string;
  baseTotal: number;
  minimum: number;
  total: number;
  lines: OutsideProcessingRepricingLine[];
};

/** What Reprice would write on an order. */
export type OutsideProcessingRepricing = {
  id: string;
  purchaseOrderId: string;
  status: string;
  currencyCode: string | null;
  groups: OutsideProcessingRepricingGroup[];
};

type RepricedLine = OutsideProcessingRepricingLine & {
  itemId: string | null;
  taxCodeId: string | null;
  taxPercent: number | null;
  supplierTaxAmount: number | null;
  supplierShippingCost: number | null;
};

/** The company's base currency: an order with no currency is in it. */
const baseCurrencyOf = async (db: Kysely<KyselyDatabase>, companyId: string) =>
  (
    await db
      .selectFrom("company")
      .select("baseCurrencyCode")
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow()
  ).baseCurrencyCode;

async function priceOrderOutsideProcessing(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  purchaseOrderId: string,
  { lock = false }: { lock?: boolean } = {}
): Promise<{
  repricing: OutsideProcessingRepricing;
  lines: RepricedLine[];
  /** The rate the new prices are in. */
  exchangeRate: number;
} | null> {
  const order = await db
    .selectFrom("purchaseOrder")
    .select(["id", "purchaseOrderId", "status", "currencyCode", "exchangeRate"])
    .where("id", "=", purchaseOrderId)
    .where("companyId", "=", companyId)
    // Finalize takes no edit lock: the row lock makes it wait for the write.
    .$if(lock, (query) => query.forNoKeyUpdate())
    .executeTakeFirst();
  if (!order) return null;
  const rows = await db
    .selectFrom("purchaseOrderLine as pol")
    .innerJoin("jobOperation as jo", (join) =>
      join
        .onRef("jo.id", "=", "pol.jobOperationId")
        .onRef("jo.companyId", "=", "pol.companyId")
    )
    .innerJoin("process as p", (join) =>
      join
        .onRef("p.id", "=", "jo.processId")
        .onRef("p.companyId", "=", "jo.companyId")
    )
    .leftJoin("job as j", (join) =>
      join
        .onRef("j.id", "=", "pol.jobId")
        .onRef("j.companyId", "=", "pol.companyId")
    )
    .select([
      "pol.id",
      "pol.itemId",
      "pol.purchaseQuantity",
      "pol.supplierUnitPrice",
      "pol.supplierShippingCost",
      "pol.supplierTaxAmount",
      "pol.taxCodeId",
      "pol.taxPercent",
      "jo.processId",
      "jo.operationUnitCost",
      "jo.operationMinimumCost",
      "p.name as processName",
      "j.jobId as jobReadableId"
    ])
    .where("pol.purchaseOrderId", "=", purchaseOrderId)
    .where("pol.companyId", "=", companyId)
    .orderBy("pol.sortOrder")
    .orderBy("pol.id")
    .execute();

  const byProcess = Map.groupBy(rows, (row) => row.processId!);
  const groups: OutsideProcessingRepricingGroup[] = [];
  const lines: RepricedLine[] = [];
  for (const [processId, group] of byProcess) {
    const price = priceOutsideProcessingLines(
      group.map((row) => ({
        quantity: row.purchaseQuantity ?? 0,
        unitCost: row.operationUnitCost ?? 0,
        minimumCost: row.operationMinimumCost ?? 0
      })),
      order.exchangeRate ?? 1
    );
    const priced = group.map((row, index) => ({
      id: row.id,
      jobReadableId: row.jobReadableId,
      purchaseQuantity: row.purchaseQuantity ?? 0,
      currentUnitPrice: row.supplierUnitPrice ?? 0,
      newUnitPrice: price.lines[index]!.supplierUnitPrice
    }));
    groups.push({
      processId,
      processName: group[0]!.processName,
      baseTotal: price.baseTotal,
      minimum: price.minimum,
      total: price.total,
      lines: priced
    });
    group.forEach((row, index) => {
      lines.push({
        ...priced[index]!,
        itemId: row.itemId,
        taxCodeId: row.taxCodeId,
        taxPercent: row.taxPercent,
        supplierTaxAmount: row.supplierTaxAmount,
        supplierShippingCost: row.supplierShippingCost
      });
    });
  }
  return {
    repricing: {
      id: order.id,
      purchaseOrderId: order.purchaseOrderId,
      status: order.status,
      currencyCode: order.currencyCode,
      groups
    },
    lines,
    exchangeRate: order.exchangeRate ?? 1
  };
}

/**
 * What Reprice would write on an order: its outside processing lines priced
 * together for each process, with one minimum for each process. Null when
 * the order is not the company's.
 */
export async function readOutsideProcessingRepricing(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  purchaseOrderId: string
): Promise<OutsideProcessingRepricing | null> {
  return (
    (await priceOrderOutsideProcessing(db, companyId, purchaseOrderId))
      ?.repricing ?? null
  );
}

/**
 * Writes Reprice's prices on a Draft or Planned order, under the order's
 * edit lock. The caller sends the prices the preview showed: when a job
 * operation's cost changed since, the prices differ and nothing is written.
 * A coded line's tax amount follows the new price, as a price edit's does.
 * Like every manual line edit, it ends the order's planning origin.
 */
export async function repriceOutsideProcessingLines(
  ctx: ServiceContext,
  input: {
    purchaseOrderId: string;
    lines: { id: string; supplierUnitPrice: number }[];
  }
): Promise<{ updated: number } | ServiceError> {
  const companyId = ctx.company.id;
  return amendPurchaseOrder(ctx, input.purchaseOrderId, async () => {
    const settled = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg as KyselyTx;
      const priced = await priceOrderOutsideProcessing(
        db,
        companyId,
        input.purchaseOrderId,
        { lock: true }
      );
      if (!priced)
        return new NotFoundError({ message: "Purchase order not found" });
      const { repricing, lines, exchangeRate } = priced;
      if (!purchaseOrderStatus.is("staging", repricing.status)) {
        return new RuleError({
          message: `${repricing.purchaseOrderId} is ${repricing.status}. Reprice works only on a Draft or Planned purchase order.`
        });
      }
      if (lines.length === 0) {
        return new RuleError({
          message: `${repricing.purchaseOrderId} has no outside processing lines`
        });
      }
      const sent = new Map(
        input.lines.map((line) => [line.id, line.supplierUnitPrice])
      );
      const unchanged =
        sent.size === lines.length &&
        lines.every(
          (line) =>
            sent.has(line.id) && equals(sent.get(line.id)!, line.newUnitPrice)
        );
      if (!unchanged) {
        return new ConflictError({
          message: "Prices changed since the preview. Open Reprice again."
        });
      }

      const itemIds = [
        ...new Set(lines.flatMap((line) => (line.itemId ? [line.itemId] : [])))
      ];
      const codeIds = [
        ...new Set(
          lines.flatMap((line) => (line.taxCodeId ? [line.taxCodeId] : []))
        )
      ];
      const restatesTax = lines.some(
        (line) => line.taxCodeId || line.taxPercent
      );
      const currencyCode =
        repricing.currencyCode ?? (await baseCurrencyOf(db, companyId));
      const [items, codes, decimals] = await Promise.all([
        itemIds.length > 0
          ? db
              .selectFrom("item")
              .select(["id", "taxable"])
              .where("companyId", "=", companyId)
              .where("id", "in", itemIds)
              .execute()
          : [],
        codeIds.length > 0
          ? db
              .selectFrom("taxCode")
              .select(["id", "calculationType"])
              .where("companyId", "=", companyId)
              .where("id", "in", codeIds)
              .execute()
          : [],
        // A line's tax follows its new price, in the order's currency (the
        // company's when the order has none): a currency not set up refuses
        // rather than keep a stale amount.
        restatesTax ? currencyDecimals(db, companyId, currencyCode) : null
      ]);
      const taxable = new Map(items.map((item) => [item.id, item.taxable]));
      const codeById = new Map(codes.map((code) => [code.id, code]));

      const values: { id: string; price: number; tax: number | null }[] = [];
      for (const line of lines) {
        const base = taxableBase(
          line.newUnitPrice,
          line.purchaseQuantity,
          line.supplierShippingCost ?? 0
        );
        const amount = decidePurchaseTaxAmount({
          itemTaxable: line.itemId ? taxable.get(line.itemId) !== false : true,
          tax: {
            taxCodeId: line.taxCodeId,
            taxPercent: line.taxPercent ?? undefined
          },
          code: line.taxCodeId ? (codeById.get(line.taxCodeId) ?? null) : null,
          codeWasSent: false,
          sentTaxAmount: undefined,
          base,
          currencyDecimals: decimals
        });
        if (amount.error !== null)
          return new RuleError({ message: amount.error });
        values.push({
          id: line.id,
          price: line.newUnitPrice,
          // An uncoded line's amount follows its percent, as the line form
          // restates it when the price changes (`useTaxPair`).
          tax:
            amount.data ??
            (line.taxPercent && decimals !== null
              ? applyRate(base, line.taxPercent, decimals)
              : line.supplierTaxAmount)
        });
      }

      // An order planning made is no longer only planning's once a person
      // changes its lines (`clearPlanningOrigin`).
      await db
        .updateTable("purchaseOrder")
        .set({ createdFromPlanning: false })
        .where("companyId", "=", companyId)
        .where("id", "=", input.purchaseOrderId)
        .where("createdFromPlanning", "=", true)
        .execute();

      const rows = sql.join(
        values.map(
          (value) =>
            sql`(${value.id}::text, ${value.price}::numeric, ${value.tax}::numeric)`
        )
      );
      // The prices are at the order's rate: a line added on another day's
      // rate takes the order's, so its company-currency price is the cost.
      const updated = await sql<{
        id: string;
      }>`UPDATE "purchaseOrderLine" AS t SET "supplierUnitPrice" = v."price", "supplierTaxAmount" = v."tax", "exchangeRate" = ${exchangeRate}::numeric, "updatedBy" = ${ctx.auditUserId}, "updatedAt" = ${datetime.timestamp()} FROM (VALUES ${rows}) AS v("id", "price", "tax") WHERE t."id" = v."id" AND t."companyId" = ${companyId} AND t."purchaseOrderId" = ${input.purchaseOrderId} RETURNING t."id"`.execute(
        db
      );
      if (updated.rows.length !== values.length) {
        return new ConflictError({
          message: "Prices changed since the preview. Open Reprice again."
        });
      }
      return { updated: updated.rows.length };
    });
    return settled.isErr() ? settled.error : settled.value;
  });
}

/** An order that can take another order's outside processing lines. */
export type OutsideProcessingMoveTarget = {
  id: string;
  purchaseOrderId: string;
  status: string;
};

/**
 * What Move lines can do with an order: the orders it can take the order's
 * outside processing lines to, and those lines with their jobs.
 */
export type OutsideProcessingMoveTargets = {
  orders: OutsideProcessingMoveTarget[];
  lines: { id: string; jobReadableId: string | null }[];
};

/**
 * The orders Move lines can take this order's outside processing lines to:
 * the supplier's other Draft or Planned Outside Processing orders in the
 * same currency (`outsideProcessingTargetRefusal`). Each line comes with its
 * job: lines of several jobs for one part look the same otherwise. Null when
 * the order is not the company's.
 */
export async function getOutsideProcessingMoveTargets(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  purchaseOrderId: string
): Promise<OutsideProcessingMoveTargets | null> {
  const source = await db
    .selectFrom("purchaseOrder")
    .select(["id", "supplierId", "currencyCode"])
    .where("id", "=", purchaseOrderId)
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!source) return null;
  const [lines, orders, baseCurrencyCode] = await Promise.all([
    db
      .selectFrom("purchaseOrderLine as pol")
      .leftJoin("job as j", (join) =>
        join
          .onRef("j.id", "=", "pol.jobId")
          .onRef("j.companyId", "=", "pol.companyId")
      )
      .select(["pol.id", "j.jobId as jobReadableId"])
      .where("pol.purchaseOrderId", "=", source.id)
      .where("pol.companyId", "=", companyId)
      .where("pol.jobOperationId", "is not", null)
      .orderBy("pol.sortOrder")
      .orderBy("pol.id")
      .execute(),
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
      .where("supplierId", "=", source.supplierId)
      .where("id", "!=", source.id)
      .where("purchaseOrderType", "=", "Outside Processing")
      .where("status", "in", [...purchaseOrderStatus.sets.staging])
      .orderBy("purchaseOrderId")
      .execute(),
    baseCurrencyOf(db, companyId)
  ]);
  const targets = orders
    .filter(
      (order) =>
        outsideProcessingTargetRefusal(
          { ...order, currencyCode: order.currencyCode ?? baseCurrencyCode },
          {
            supplierId: source.supplierId,
            currencyCode: source.currencyCode ?? baseCurrencyCode
          }
        ) === null
    )
    .map(({ id, purchaseOrderId, status }) => ({
      id,
      purchaseOrderId,
      status
    }));
  return { orders: targets, lines };
}

const countByLine = async (
  query: Promise<{ lineId: string | null; count: string | number | bigint }[]>
) => new Map((await query).map((row) => [row.lineId, Number(row.count)]));

/**
 * Moves outside processing lines from a Draft or Planned order to another
 * one of the same supplier and currency, or to a new Draft order made from
 * the first. Each line keeps its job, price and tax; Reprice on the target
 * shares the minimum. Both orders stay under their edit locks and row locks
 * for the whole move, so an edit or a second move of either waits for it.
 */
export async function movePurchaseOrderLines(
  ctx: ServiceContext,
  input: {
    purchaseOrderId: string;
    lineIds: string[];
    targetPurchaseOrderId?: string;
  }
): Promise<
  { purchaseOrderId: string; readableId: string; moved: number } | ServiceError
> {
  const companyId = ctx.company.id;
  const targetId = input.targetPurchaseOrderId;
  if (targetId === input.purchaseOrderId) {
    return new ValidationError({
      message: "The lines are already on this purchase order"
    });
  }
  return withPurchaseOrderEditLock(
    ctx,
    targetId ? [input.purchaseOrderId, targetId] : [input.purchaseOrderId],
    async () => {
      const settled = await ctx.transaction(async (tx) => {
        const db = tx.asSystem.pg as KyselyTx;
        // Row locks in id order: a status change of either order waits.
        const orders = await db
          .selectFrom("purchaseOrder")
          .select([
            "id",
            "purchaseOrderId",
            "status",
            "supplierId",
            "supplierContactId",
            "supplierLocationId",
            "currencyCode",
            "exchangeRate",
            "exchangeRateUpdatedAt",
            "purchaseOrderType"
          ])
          .where("companyId", "=", companyId)
          .where(
            "id",
            "in",
            targetId
              ? [input.purchaseOrderId, targetId]
              : [input.purchaseOrderId]
          )
          .orderBy("id")
          .forNoKeyUpdate()
          .execute();
        const source = orders.find(
          (order) => order.id === input.purchaseOrderId
        );
        if (!source)
          return new NotFoundError({ message: "Purchase order not found" });
        const baseCurrencyCode = await baseCurrencyOf(db, companyId);
        const currencyCode = source.currencyCode ?? baseCurrencyCode;

        const sourceRefusal = purchaseOrderMoveSourceRefusal({
          purchaseOrderId: source.purchaseOrderId,
          status: source.status
        });
        if (sourceRefusal) return new RuleError({ message: sourceRefusal });

        const target = targetId
          ? orders.find((order) => order.id === targetId)
          : undefined;
        if (targetId) {
          const targetRefusal = outsideProcessingTargetRefusal(
            target && {
              ...target,
              currencyCode: target.currencyCode ?? baseCurrencyCode
            },
            { supplierId: source.supplierId, currencyCode }
          );
          if (targetRefusal) return new RuleError({ message: targetRefusal });
        }

        const lines = await db
          .selectFrom("purchaseOrderLine as pol")
          .leftJoin("job as j", (join) =>
            join
              .onRef("j.id", "=", "pol.jobId")
              .onRef("j.companyId", "=", "pol.companyId")
          )
          .select([
            "pol.id",
            "pol.jobId",
            "pol.jobOperationId",
            "pol.quantityShipped",
            "pol.quantityReceived",
            "pol.quantityInvoiced",
            "j.jobId as jobReadableId"
          ])
          .where("pol.companyId", "=", companyId)
          .where("pol.purchaseOrderId", "=", source.id)
          .where("pol.id", "in", input.lineIds)
          .orderBy("pol.sortOrder")
          .orderBy("pol.id")
          // The job is read alongside: lock only the lines.
          .modifyEnd(sql`FOR NO KEY UPDATE OF pol`)
          .execute();
        if (lines.length !== input.lineIds.length) {
          return new NotFoundError({
            message: "Purchase order line not found on this purchase order"
          });
        }

        const ids = lines.map((line) => line.id);
        const [
          shipments,
          receipts,
          assetReceipts,
          invoices,
          nonConformances,
          returns
        ] = await Promise.all([
          countByLine(
            db
              .selectFrom("shipmentLine")
              .select((eb) => ["lineId", eb.fn.countAll().as("count")])
              .where("companyId", "=", companyId)
              .where("lineId", "in", ids)
              .groupBy("lineId")
              .execute()
          ),
          countByLine(
            db
              .selectFrom("receiptLine")
              .select((eb) => ["lineId", eb.fn.countAll().as("count")])
              .where("companyId", "=", companyId)
              .where("lineId", "in", ids)
              .groupBy("lineId")
              .execute()
          ),
          countByLine(
            db
              .selectFrom("receiptFixedAssetLine")
              .select((eb) => [
                "purchaseOrderLineId as lineId",
                eb.fn.countAll().as("count")
              ])
              .where("companyId", "=", companyId)
              .where("purchaseOrderLineId", "in", ids)
              .groupBy("purchaseOrderLineId")
              .execute()
          ),
          countByLine(
            db
              .selectFrom("purchaseInvoiceLine")
              .select((eb) => [
                "purchaseOrderLineId as lineId",
                eb.fn.countAll().as("count")
              ])
              .where("companyId", "=", companyId)
              .where("purchaseOrderLineId", "in", ids)
              .groupBy("purchaseOrderLineId")
              .execute()
          ),
          countByLine(
            db
              .selectFrom("nonConformancePurchaseOrderLine")
              .select((eb) => [
                "purchaseOrderLineId as lineId",
                eb.fn.countAll().as("count")
              ])
              .where("companyId", "=", companyId)
              .where("purchaseOrderLineId", "in", ids)
              .groupBy("purchaseOrderLineId")
              .execute()
          ),
          countByLine(
            db
              .selectFrom("purchaseReturnOrderLine")
              .select((eb) => [
                "purchaseOrderLineId as lineId",
                eb.fn.countAll().as("count")
              ])
              .where("companyId", "=", companyId)
              .where("purchaseOrderLineId", "in", ids)
              .groupBy("purchaseOrderLineId")
              .execute()
          )
        ]);
        for (const line of lines) {
          const refusal = purchaseOrderLineMoveRefusal({
            jobReadableId: line.jobReadableId,
            jobOperationId: line.jobOperationId,
            quantityShipped: line.quantityShipped,
            quantityReceived: line.quantityReceived,
            quantityInvoiced: line.quantityInvoiced,
            shipmentOrReceiptLines:
              (shipments.get(line.id) ?? 0) +
              (receipts.get(line.id) ?? 0) +
              (assetReceipts.get(line.id) ?? 0),
            purchaseInvoiceLines: invoices.get(line.id) ?? 0,
            nonConformanceLines: nonConformances.get(line.id) ?? 0,
            purchaseReturnLines: returns.get(line.id) ?? 0
          });
          if (refusal) return new RuleError({ message: refusal });
        }

        let destination: {
          id: string;
          purchaseOrderId: string;
          exchangeRate: number;
        };
        if (target) {
          destination = {
            id: target.id,
            purchaseOrderId: target.purchaseOrderId,
            exchangeRate: target.exchangeRate ?? 1
          };
        } else {
          const [delivery, payment] = await Promise.all([
            db
              .selectFrom("purchaseOrderDelivery")
              .select(["locationId", "shippingMethodId", "shippingTermId"])
              .where("id", "=", source.id)
              .where("companyId", "=", companyId)
              .executeTakeFirst(),
            db
              .selectFrom("purchaseOrderPayment")
              .select([
                "paymentTermId",
                "invoiceSupplierId",
                "invoiceSupplierContactId",
                "invoiceSupplierLocationId"
              ])
              .where("id", "=", source.id)
              .where("companyId", "=", companyId)
              .executeTakeFirst()
          ]);
          const created = await insertOutsideProcessingPurchaseOrder(db, {
            companyId,
            userId: ctx.auditUserId,
            supplierId: source.supplierId,
            supplierContactId: source.supplierContactId,
            supplierLocationId: source.supplierLocationId,
            jobId: lines[0]!.jobId,
            jobReadableId: lines[0]!.jobReadableId,
            currencyCode,
            exchangeRate: source.exchangeRate ?? 1,
            exchangeRateUpdatedAt: source.exchangeRateUpdatedAt,
            delivery: {
              locationId: delivery?.locationId ?? null,
              shippingMethodId: delivery?.shippingMethodId,
              shippingTermId: delivery?.shippingTermId
            },
            payment: {
              paymentTermId: payment?.paymentTermId,
              invoiceSupplierId: payment?.invoiceSupplierId,
              invoiceSupplierContactId: payment?.invoiceSupplierContactId,
              invoiceSupplierLocationId: payment?.invoiceSupplierLocationId
            }
          });
          destination = {
            ...created,
            exchangeRate: source.exchangeRate ?? 1
          };
        }

        const last = await db
          .selectFrom("purchaseOrderLine")
          .select((eb) => eb.fn.max("sortOrder").as("sortOrder"))
          .where("companyId", "=", companyId)
          .where("purchaseOrderId", "=", destination.id)
          .executeTakeFirst();
        const after = Number(last?.sortOrder ?? 0);
        const rows = sql.join(
          lines.map(
            (line, index) =>
              sql`(${line.id}::text, ${after + index + 1}::numeric)`
          )
        );
        const moved = await sql<{
          id: string;
        }>`UPDATE "purchaseOrderLine" AS t SET "purchaseOrderId" = ${destination.id}, "exchangeRate" = ${destination.exchangeRate}, "sortOrder" = v."sortOrder", "updatedBy" = ${ctx.auditUserId}, "updatedAt" = ${datetime.timestamp()} FROM (VALUES ${rows}) AS v("id", "sortOrder") WHERE t."id" = v."id" AND t."companyId" = ${companyId} AND t."purchaseOrderId" = ${source.id} RETURNING t."id"`.execute(
          db
        );
        if (moved.rows.length !== lines.length) {
          return new ConflictError({
            message: "A line changed while it moved. Try again."
          });
        }

        // An order planning made is no longer only planning's once a person
        // changes its lines (`clearPlanningOrigin`).
        await db
          .updateTable("purchaseOrder")
          .set({ createdFromPlanning: false })
          .where("companyId", "=", companyId)
          .where("id", "in", [source.id, destination.id])
          .where("createdFromPlanning", "=", true)
          .execute();

        return {
          purchaseOrderId: destination.id,
          readableId: destination.purchaseOrderId,
          moved: moved.rows.length
        };
      });
      return settled.isErr() ? settled.error : settled.value;
    }
  );
}

// ─── Pre-cutover opening PO receipts (GR/IR) migration loader ──────────────

class AlreadyActivated extends defineServiceError("AlreadyActivated", "rule")<{
  cutoverDate: string;
}> {}

const OPENING_PO_RECEIPT_ENTITY_TYPE = "openingPurchaseReceipt";

type OpeningPoSupplierRow = {
  id: string;
  name: string;
  paymentTermId: string | null;
};

type OpeningPoItemRow = {
  id: string;
  readableId: string;
  name: string;
  type: Database["public"]["Enums"]["itemType"];
  itemTrackingType: string;
  replenishmentSystem:
    | Database["public"]["Enums"]["itemReplenishmentSystem"]
    | null;
  unitOfMeasureCode: string | null;
};

type ResolvedOpeningPoReceiptLine = {
  raw: OpeningPurchaseReceiptLineInput;
  item: OpeningPoItemRow;
  storageUnitId: string | null;
  projectId: string | null;
  purchaseOrderLineType: Database["public"]["Enums"]["purchaseOrderLineType"];
  orderQuantity: number;
  receivedQuantity: number;
  conversionFactor: number;
  inventoryOrderQuantity: number;
  inventoryReceivedQuantity: number;
  inventoryOutstandingQuantity: number;
  unitCost: number;
  unitCostBase: number;
  receivedBaseCost: number;
  uomCode: string;
  description: string;
};

type ResolvedOpeningPoReceiptRow = {
  index: number;
  raw: OpeningPurchaseReceiptRowInput;
  externalId: string;
  sourceObjectType: string;
  sourceRevision: string;
  allowDuplicateExternalId: boolean;
  crosswalkKey: string | null;
  payloadDigest: string;
  suppliedPayloadDigest: string | null;
  supplier: OpeningPoSupplierRow | null;
  locationId: string | null;
  currencyCode: string;
  exchangeRate: number;
  orderDate: string;
  receiptDate: string;
  createInventoryLayers: boolean;
  lines: ResolvedOpeningPoReceiptLine[];
  totalGrniBase: number;
  domainIssue: {
    code: "MigrationBatchInvalid" | "MigrationDependencyMissing";
    reason: string;
  } | null;
  naturalKeyConflict: { existingEntityId: string; reason: string } | null;
};

export type OpeningPoReceiptsPreviewResult = {
  status: "preview";
  integration: string;
  entityType: typeof OPENING_PO_RECEIPT_ENTITY_TYPE;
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
    totalLineCount: number;
    totalGrniBase: number;
  };
  rows: MigrationRowPlan[];
  errors: MigrationRowPlan[];
  skippedExternalIds: string[];
  confirmationToken: string | null;
};

export type OpeningPoReceiptsCommitResult = {
  status: "applied" | "unchanged";
  integration: string;
  entityType: typeof OPENING_PO_RECEIPT_ENTITY_TYPE;
  snapshotId: string;
  batchId: string;
  createdIds: string[];
  receiptIds: string[];
  purchaseOrderLineIdsByExternalId: Record<string, string[]>;
  skippedExternalIds: string[];
  entityIdByExternalId: Record<string, string>;
  summary: MigrationBatchSummary;
  rows: MigrationRowPlan[];
};

export type OpeningPoReceiptsBatchResult =
  | OpeningPoReceiptsPreviewResult
  | OpeningPoReceiptsCommitResult;

async function loadAndPlanOpeningPoReceiptsBatch(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    integration: string;
    today: string;
    cutoverDate: string | null;
    batchRevision: string;
    rows: readonly OpeningPurchaseReceiptRowInput[];
    payloadBytes: number;
  }
) {
  const {
    companyId,
    companyGroupId,
    integration,
    today,
    cutoverDate,
    batchRevision,
    rows,
    payloadBytes
  } = args;

  const [companyRow, defaults, firstLocation, uomRows] = await Promise.all([
    db
      .selectFrom("company")
      .select("baseCurrencyCode")
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("accountDefault")
      .select([
        "goodsReceivedNotInvoicedAccount",
        "rawMaterialsAccount",
        "finishedGoodsAccount",
        "indirectCostAccount"
      ])
      .where("companyId", "=", companyId)
      .executeTakeFirst(),
    db
      .selectFrom("location")
      .select("id")
      .where("companyId", "=", companyId)
      .orderBy("createdAt", "asc")
      .limit(1)
      .executeTakeFirst(),
    db
      .selectFrom("unitOfMeasure")
      .select("code")
      .where("companyId", "=", companyId)
      .execute()
  ]);

  const baseCurrencyCode = companyRow.baseCurrencyCode || "USD";
  const validUomCodes = new Set(uomRows.map((u) => u.code));
  const defaultUomCode = validUomCodes.has("EA")
    ? "EA"
    : (uomRows[0]?.code ?? "EA");

  const supplierExternalIds = rows.flatMap((r) =>
    r.supplierExternalId ? [r.supplierExternalId] : []
  );
  const locationExternalIds = rows.flatMap((r) =>
    r.locationExternalId ? [r.locationExternalId] : []
  );
  const itemExternalIds = rows.flatMap((r) =>
    r.lines.flatMap((l) => (l.itemExternalId ? [l.itemExternalId] : []))
  );
  const storageUnitExternalIds = rows.flatMap((r) =>
    r.lines.flatMap((l) =>
      l.storageUnitExternalId ? [l.storageUnitExternalId] : []
    )
  );

  const [
    supplierIdByExternalId,
    locationIdByExternalId,
    itemIdByExternalId,
    storageUnitIdByExternalId,
    existingByExternalId
  ] = await Promise.all([
    resolveMigrationExternalIds(db, {
      companyId,
      companyGroupId,
      integration,
      entityType: "supplier",
      externalIds: supplierExternalIds
    }),
    resolveMigrationExternalIds(db, {
      companyId,
      companyGroupId,
      integration,
      entityType: "location",
      externalIds: locationExternalIds
    }),
    resolveMigrationExternalIds(db, {
      companyId,
      companyGroupId,
      integration,
      entityType: "item",
      externalIds: itemExternalIds
    }),
    resolveMigrationExternalIds(db, {
      companyId,
      companyGroupId,
      integration,
      entityType: "storageUnit",
      externalIds: storageUnitExternalIds
    }),
    loadMigrationMappingsByExternalIds(db, {
      companyId,
      integration,
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
      externalIds: rows.map((r) => r.externalId),
      checkLiveEntityIds: async (entityIds) => {
        if (entityIds.length === 0) return new Set();
        const live = await inChunks(entityIds, (chunk) =>
          db
            .selectFrom("purchaseOrder")
            .select("id")
            .where("companyId", "=", companyId)
            .where("id", "in", chunk)
            .execute()
        );
        return new Set(live.map((r) => r.id));
      }
    })
  ]);

  const supplierIds = [
    ...new Set(
      rows.flatMap((r) => {
        const id =
          r.supplierId ??
          (r.supplierExternalId
            ? supplierIdByExternalId.get(r.supplierExternalId)
            : null);
        return id ? [id] : [];
      })
    )
  ];
  const locationIds = [
    ...new Set(
      rows.flatMap((r) => {
        const id =
          r.locationId ??
          (r.locationExternalId
            ? locationIdByExternalId.get(r.locationExternalId)
            : null);
        return id ? [id] : [];
      })
    )
  ];
  const itemIds = [
    ...new Set(
      rows.flatMap((r) =>
        r.lines.flatMap((l) => {
          const id =
            l.itemId ??
            (l.itemExternalId
              ? itemIdByExternalId.get(l.itemExternalId)
              : null);
          return id ? [id] : [];
        })
      )
    )
  ];
  const storageUnitIds = [
    ...new Set(
      rows.flatMap((r) =>
        r.lines.flatMap((l) => {
          const id =
            l.storageUnitId ??
            (l.storageUnitExternalId
              ? storageUnitIdByExternalId.get(l.storageUnitExternalId)
              : null);
          return id ? [id] : [];
        })
      )
    )
  ];
  const projectIds = [
    ...new Set(
      rows.flatMap((r) =>
        r.lines.flatMap((l) => (l.projectId ? [l.projectId] : []))
      )
    )
  ];
  const currencyCodes = [
    ...new Set([
      baseCurrencyCode,
      ...rows.map((r) => r.currencyCode ?? baseCurrencyCode)
    ])
  ];
  const accountIds = [
    ...new Set(
      [
        defaults?.goodsReceivedNotInvoicedAccount,
        defaults?.rawMaterialsAccount,
        defaults?.finishedGoodsAccount,
        defaults?.indirectCostAccount
      ].filter((id): id is string => Boolean(id))
    )
  ];
  const poNumbers = [
    ...new Set(
      rows.flatMap((r) =>
        r.purchaseOrderNumber ? [r.purchaseOrderNumber] : []
      )
    )
  ];
  const receiptNumbers = [
    ...new Set(rows.flatMap((r) => (r.receiptNumber ? [r.receiptNumber] : [])))
  ];

  const [
    supplierRows,
    locationRows,
    itemRows,
    storageUnitRows,
    projectRows,
    currencyRows,
    accountRows,
    existingPos,
    existingReceipts
  ] = await Promise.all([
    supplierIds.length > 0
      ? inChunks(supplierIds, (chunk) =>
          db
            .selectFrom("supplier")
            .leftJoin("supplierPayment as sp", (join) =>
              join
                .onRef("sp.supplierId", "=", "supplier.id")
                .onRef("sp.companyId", "=", "supplier.companyId")
            )
            .select(["supplier.id", "supplier.name", "sp.paymentTermId"])
            .where("supplier.companyId", "=", companyId)
            .where("supplier.id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    locationIds.length > 0
      ? inChunks(locationIds, (chunk) =>
          db
            .selectFrom("location")
            .select("id")
            .where("companyId", "=", companyId)
            .where("id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    itemIds.length > 0
      ? inChunks(itemIds, (chunk) =>
          db
            .selectFrom("item")
            .select([
              "id",
              "readableId",
              "name",
              "type",
              "itemTrackingType",
              "replenishmentSystem",
              "unitOfMeasureCode"
            ])
            .where("companyId", "=", companyId)
            .where("id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    storageUnitIds.length > 0
      ? inChunks(storageUnitIds, (chunk) =>
          db
            .selectFrom("storageUnit")
            .select(["id", "locationId"])
            .where("companyId", "=", companyId)
            .where("id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    projectIds.length > 0
      ? inChunks(projectIds, (chunk) =>
          db
            .selectFrom("project")
            .select("id")
            .where("companyId", "=", companyId)
            .where("id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    inChunks(currencyCodes, (chunk) =>
      db
        .selectFrom("currency")
        .select(["code", "decimalPlaces"])
        .where("companyGroupId", "=", companyGroupId)
        .where("code", "in", chunk)
        .execute()
    ),
    accountIds.length > 0
      ? inChunks(accountIds, (chunk) =>
          db
            .selectFrom("account")
            .select(["id", "class", "active", "isGroup"])
            .where("companyGroupId", "=", companyGroupId)
            .where("id", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    poNumbers.length > 0
      ? inChunks(poNumbers, (chunk) =>
          db
            .selectFrom("purchaseOrder")
            .select(["id", "purchaseOrderId"])
            .where("companyId", "=", companyId)
            .where("purchaseOrderId", "in", chunk)
            .execute()
        )
      : Promise.resolve([]),
    receiptNumbers.length > 0
      ? inChunks(receiptNumbers, (chunk) =>
          db
            .selectFrom("receipt")
            .select(["id", "receiptId"])
            .where("companyId", "=", companyId)
            .where("receiptId", "in", chunk)
            .execute()
        )
      : Promise.resolve([])
  ]);

  const supplierById = new Map<string, OpeningPoSupplierRow>(
    supplierRows.map((s) => [s.id, s])
  );
  const validLocationIds = new Set(locationRows.map((l) => l.id));
  const itemById = new Map<string, OpeningPoItemRow>(
    itemRows.map((i) => [i.id, i])
  );
  const storageUnitById = new Map(storageUnitRows.map((s) => [s.id, s]));
  const validProjectIds = new Set(projectRows.map((p) => p.id));
  const validCurrencyCodes = new Set(currencyRows.map((c) => c.code));
  const accountById = new Map(accountRows.map((a) => [a.id, a]));
  const existingPoByNum = new Map(
    existingPos.map((po) => [po.purchaseOrderId, po.id])
  );
  const existingReceiptByNum = new Map(
    existingReceipts.map((r) => [r.receiptId, r.id])
  );

  const grniAccount = defaults?.goodsReceivedNotInvoicedAccount
    ? (accountById.get(defaults.goodsReceivedNotInvoicedAccount) ?? null)
    : null;

  const seenPoNumbers = new Set<string>();
  const seenReceiptNumbers = new Set<string>();
  const resolvedRows: ResolvedOpeningPoReceiptRow[] = [];

  for (let index = 0; index < rows.length; index++) {
    const raw = rows[index]!;
    const sourceRevision = raw.sourceRevision ?? batchRevision;
    const currencyCode = raw.currencyCode ?? baseCurrencyCode;
    const exchangeRate = raw.exchangeRate ?? 1;
    const orderDate = raw.orderDate ?? raw.receiptDate;
    const receiptDate = raw.receiptDate;
    const createInventoryLayers = raw.createInventoryLayers ?? false;

    const payloadDigest = computeMigrationRowDigest({
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
      parentExternalId: raw.parentExternalId ?? null,
      crosswalkKey: raw.crosswalkKey ?? null,
      originalDate: raw.originalDate ?? orderDate,
      postingDate: receiptDate,
      period: raw.period ?? null,
      currencyCode,
      exchangeRate,
      dimensions: raw.dimensions ?? null,
      supportingReferences: raw.supportingReferences ?? null,
      data: {
        purchaseOrderNumber: raw.purchaseOrderNumber ?? null,
        receiptNumber: raw.receiptNumber ?? null,
        supplierId: raw.supplierId ?? null,
        supplierExternalId: raw.supplierExternalId ?? null,
        locationId: raw.locationId ?? null,
        locationExternalId: raw.locationExternalId ?? null,
        supplierReference: raw.supplierReference ?? null,
        orderDate,
        receiptDate,
        createInventoryLayers,
        lines: raw.lines
      }
    });

    let domainIssue: ResolvedOpeningPoReceiptRow["domainIssue"] = null;
    let naturalKeyConflict: ResolvedOpeningPoReceiptRow["naturalKeyConflict"] =
      null;

    if (
      !defaults ||
      !grniAccount ||
      !grniAccount.active ||
      grniAccount.isGroup ||
      grniAccount.class !== "Liability"
    ) {
      domainIssue = {
        code: "MigrationDependencyMissing",
        reason:
          "Account defaults must configure an active Liability goodsReceivedNotInvoicedAccount."
      };
    }

    const resolvedSupplierId =
      raw.supplierId ??
      (raw.supplierExternalId
        ? supplierIdByExternalId.get(raw.supplierExternalId)
        : undefined);
    const supplier = resolvedSupplierId
      ? (supplierById.get(resolvedSupplierId) ?? null)
      : null;
    if (!domainIssue && !supplier) {
      domainIssue = {
        code: "MigrationDependencyMissing",
        reason: `Supplier "${raw.supplierId ?? raw.supplierExternalId ?? "(missing)"}" was not found in this company.`
      };
    }

    let resolvedLocationId: string | null = firstLocation?.id ?? null;
    if (raw.locationId || raw.locationExternalId) {
      const candidate =
        raw.locationId ??
        (raw.locationExternalId
          ? locationIdByExternalId.get(raw.locationExternalId)
          : undefined);
      if (!domainIssue && (!candidate || !validLocationIds.has(candidate))) {
        domainIssue = {
          code: "MigrationDependencyMissing",
          reason: `Location "${raw.locationId ?? raw.locationExternalId}" was not found in this company.`
        };
      }
      resolvedLocationId = candidate ?? null;
    } else if (!domainIssue && !resolvedLocationId) {
      domainIssue = {
        code: "MigrationDependencyMissing",
        reason: "A location is required to import opening purchase receipts."
      };
    }

    if (!domainIssue && !validCurrencyCodes.has(currencyCode)) {
      domainIssue = {
        code: "MigrationDependencyMissing",
        reason: `Currency "${currencyCode}" is not configured for this company.`
      };
    }
    if (
      !domainIssue &&
      currencyCode === baseCurrencyCode &&
      !equals(exchangeRate, 1)
    ) {
      domainIssue = {
        code: "MigrationBatchInvalid",
        reason: `Base-currency (${baseCurrencyCode}) PO receipt "${raw.externalId}" must use exchangeRate 1.`
      };
    }

    if (!domainIssue && receiptDate > today) {
      domainIssue = {
        code: "MigrationBatchInvalid",
        reason: `Receipt date ${receiptDate} cannot be after today (${today}).`
      };
    }
    if (!domainIssue && cutoverDate && receiptDate >= cutoverDate) {
      domainIssue = {
        code: "MigrationBatchInvalid",
        reason: `Receipt date ${receiptDate} must be strictly before cutover date ${cutoverDate}.`
      };
    }

    const resolvedLines: ResolvedOpeningPoReceiptLine[] = [];
    let totalGrniBase = 0;

    if (!domainIssue) {
      for (let lineIdx = 0; lineIdx < raw.lines.length; lineIdx++) {
        const line = raw.lines[lineIdx]!;
        const resolvedItemId =
          line.itemId ??
          (line.itemExternalId
            ? itemIdByExternalId.get(line.itemExternalId)
            : undefined);
        const item = resolvedItemId
          ? (itemById.get(resolvedItemId) ?? null)
          : null;
        if (!item) {
          domainIssue = {
            code: "MigrationDependencyMissing",
            reason: `Line ${lineIdx + 1}: item "${line.itemId ?? line.itemExternalId ?? "(missing)"}" was not found in this company.`
          };
          break;
        }
        if (line.receivedQuantity > line.orderQuantity + EPSILON) {
          domainIssue = {
            code: "MigrationBatchInvalid",
            reason: `Line ${lineIdx + 1}: receivedQuantity (${line.receivedQuantity}) cannot exceed orderQuantity (${line.orderQuantity}).`
          };
          break;
        }
        let resolvedStorageUnitId: string | null = null;
        if (line.storageUnitId || line.storageUnitExternalId) {
          const candidate =
            line.storageUnitId ??
            (line.storageUnitExternalId
              ? storageUnitIdByExternalId.get(line.storageUnitExternalId)
              : undefined);
          const su = candidate ? storageUnitById.get(candidate) : null;
          if (!su) {
            domainIssue = {
              code: "MigrationDependencyMissing",
              reason: `Line ${lineIdx + 1}: storage unit "${line.storageUnitId ?? line.storageUnitExternalId}" was not found in this company.`
            };
            break;
          }
          if (resolvedLocationId && su.locationId !== resolvedLocationId) {
            domainIssue = {
              code: "MigrationBatchInvalid",
              reason: `Line ${lineIdx + 1}: storage unit "${su.id}" does not belong to location "${resolvedLocationId}".`
            };
            break;
          }
          resolvedStorageUnitId = su.id;
        }
        let resolvedProjectId: string | null = null;
        if (line.projectId) {
          if (!validProjectIds.has(line.projectId)) {
            domainIssue = {
              code: "MigrationDependencyMissing",
              reason: `Line ${lineIdx + 1}: project "${line.projectId}" was not found in this company.`
            };
            break;
          }
          resolvedProjectId = line.projectId;
        }
        const uomCode =
          line.unitOfMeasureCode ?? item.unitOfMeasureCode ?? defaultUomCode;
        if (!validUomCodes.has(uomCode)) {
          domainIssue = {
            code: "MigrationDependencyMissing",
            reason: `Line ${lineIdx + 1}: unit of measure "${uomCode}" was not found in this company.`
          };
          break;
        }

        const orderQuantity = round(line.orderQuantity);
        const receivedQuantity = round(line.receivedQuantity);
        const conversionFactor = round(line.conversionFactor ?? 1);
        const inventoryOrderQuantity = round(orderQuantity * conversionFactor);
        const inventoryReceivedQuantity = round(
          receivedQuantity * conversionFactor
        );
        const inventoryOutstandingQuantity = round(
          Math.max(0, orderQuantity - receivedQuantity) * conversionFactor
        );
        const unitCost = round(line.unitCost);
        const unitCostBase = toBaseAmount(unitCost, exchangeRate);
        const receivedBaseCost = toBaseAmount(
          receivedQuantity * unitCost,
          exchangeRate
        );
        totalGrniBase = round(totalGrniBase + receivedBaseCost);

        resolvedLines.push({
          raw: line,
          item,
          storageUnitId: resolvedStorageUnitId,
          projectId: resolvedProjectId,
          purchaseOrderLineType: (line.purchaseOrderLineType ??
            item.type) as Database["public"]["Enums"]["purchaseOrderLineType"],
          orderQuantity,
          receivedQuantity,
          conversionFactor,
          inventoryOrderQuantity,
          inventoryReceivedQuantity,
          inventoryOutstandingQuantity,
          unitCost,
          unitCostBase,
          receivedBaseCost,
          uomCode,
          description: line.description ?? item.name
        });
      }
    }

    if (!domainIssue && raw.purchaseOrderNumber) {
      if (seenPoNumbers.has(raw.purchaseOrderNumber)) {
        domainIssue = {
          code: "MigrationBatchInvalid",
          reason: `Duplicate purchaseOrderNumber "${raw.purchaseOrderNumber}" within batch.`
        };
      } else {
        seenPoNumbers.add(raw.purchaseOrderNumber);
        const existingId = existingPoByNum.get(raw.purchaseOrderNumber);
        const mappedIds = new Set(
          (existingByExternalId.get(raw.externalId) ?? [])
            .filter((m) => m.entityExists)
            .map((m) => m.entityId)
        );
        if (existingId && !mappedIds.has(existingId)) {
          naturalKeyConflict = {
            existingEntityId: existingId,
            reason: `Purchase order "${raw.purchaseOrderNumber}" already exists in this company.`
          };
        }
      }
    }
    if (!domainIssue && raw.receiptNumber) {
      if (seenReceiptNumbers.has(raw.receiptNumber)) {
        domainIssue = {
          code: "MigrationBatchInvalid",
          reason: `Duplicate receiptNumber "${raw.receiptNumber}" within batch.`
        };
      } else {
        seenReceiptNumbers.add(raw.receiptNumber);
        const existingRecId = existingReceiptByNum.get(raw.receiptNumber);
        const isAlreadyMapped = (
          existingByExternalId.get(raw.externalId) ?? []
        ).some((m) => m.entityExists);
        if (existingRecId && !isAlreadyMapped) {
          naturalKeyConflict = {
            existingEntityId: existingRecId,
            reason: `Receipt "${raw.receiptNumber}" already exists in this company.`
          };
        }
      }
    }

    resolvedRows.push({
      index,
      raw,
      externalId: raw.externalId,
      sourceObjectType: raw.sourceObjectType ?? OPENING_PO_RECEIPT_ENTITY_TYPE,
      sourceRevision,
      allowDuplicateExternalId: raw.allowDuplicateExternalId ?? false,
      crosswalkKey: raw.crosswalkKey ?? null,
      payloadDigest,
      suppliedPayloadDigest: raw.payloadDigest ?? null,
      supplier,
      locationId: resolvedLocationId,
      currencyCode,
      exchangeRate,
      orderDate,
      receiptDate,
      createInventoryLayers,
      lines: resolvedLines,
      totalGrniBase,
      domainIssue,
      naturalKeyConflict
    });
  }

  const plannerInputs: MigrationPlannerRowInput[] = resolvedRows.map((r) => ({
    index: r.index,
    externalId: r.externalId,
    sourceRevision: r.sourceRevision,
    payloadDigest: r.payloadDigest,
    suppliedPayloadDigest: r.suppliedPayloadDigest,
    allowDuplicateExternalId: r.allowDuplicateExternalId,
    crosswalkKey: r.crosswalkKey,
    domainIssue: r.domainIssue,
    naturalKeyConflict: r.naturalKeyConflict
  }));

  const plan = planMigrationBatchRows({
    rows: plannerInputs,
    existingByExternalId,
    payloadBytes,
    updateOnNewRevision: false
  });

  const existingMappingsFlat: ExistingMigrationMapping[] = [
    ...existingByExternalId.values()
  ].flat();
  const digests: MigrationConfirmationDigests = {
    before: computeMigrationBeforeDigest({
      existingMappings: existingMappingsFlat,
      dependencies: {
        supplierIds: [...supplierById.keys()].sort(),
        itemIds: [...itemById.keys()].sort(),
        locationIds: [...validLocationIds].sort()
      },
      naturalKeys: {
        purchaseOrders: [...existingPoByNum.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        ),
        receipts: [...existingReceiptByNum.entries()].sort(([a], [b]) =>
          a.localeCompare(b)
        )
      }
    }),
    result: computeMigrationResultDigest(plan.rows),
    plan: computeMigrationPlanDigest(plan.rows)
  };

  return {
    plan,
    digests,
    resolvedRows,
    existingByExternalId,
    defaults
  };
}

/**
 * Preview (`dryRun: true`) or atomically commit (`dryRun: false`) pre-cutover
 * open POs and `Posted` PO Receipts so `getReceivedNotInvoicedItems` lifts open
 * GR/IR into `Opening Balance` and post-cutover supplier invoices clear GR/IR
 * to `$0.00`.
 */
export async function stageOpeningPurchaseReceiptsBatch(
  ctx: ServiceContext,
  input: ImportOpeningPurchaseReceiptsInput
): Promise<OpeningPoReceiptsBatchResult | ServiceError> {
  const payloadBytes = measureMigrationBatchBytes(input);
  const limits = validateMigrationBatchLimits(input.rows.length, payloadBytes, {
    minRows: 1,
    maxRows: MIGRATION_OPENING_PO_RECEIPTS_MAX_ROWS
  });
  if (!limits.ok) {
    return new MigrationBatchInvalid({
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
      message: limits.message
    });
  }

  const integration = migrationIntegrationKey(
    input.sourceSystem,
    input.sourceCompanyId
  );
  const batchRevision = input.sourceRevision ?? "1";
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const companyGroupId = ctx.company.groupId;
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();

  const scope: MigrationConfirmationScope = {
    operation: "purchasing_importOpeningPurchaseReceipts",
    companyId,
    companyGroupId,
    actorType: ctx.actor.type,
    auditUserId: ctx.auditUserId,
    integration,
    entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
    snapshotId: input.snapshotId
  };

  if (input.dryRun) {
    const cutover = await readAccountingCutoverDate(db, companyId);
    if (cutover) {
      return new AlreadyActivated({
        cutoverDate: cutover,
        message: `Accounting cutover is already active (${cutover}); pre-cutover opening PO receipts import is refused.`
      });
    }

    const planned = await loadAndPlanOpeningPoReceiptsBatch(db, {
      companyId,
      companyGroupId,
      integration,
      today,
      cutoverDate: input.cutoverDate ?? null,
      batchRevision,
      rows: input.rows,
      payloadBytes
    });

    const batchId =
      input.batchId ??
      computeDefaultMigrationBatchId({
        snapshotId: input.snapshotId,
        entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
        rows: planned.resolvedRows
      });
    const confirmationToken = planned.plan.canCommit
      ? signMigrationConfirmationToken(
          SESSION_SECRET ?? "",
          scope,
          planned.digests
        )
      : null;

    const totalLineCount = planned.resolvedRows.reduce(
      (sum, r) => sum + r.lines.length,
      0
    );
    const totalGrniBase = round(
      planned.resolvedRows.reduce((sum, r) => sum + r.totalGrniBase, 0)
    );

    return {
      status: "preview",
      integration,
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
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
        errors: planned.plan.summary.errorCount,
        totalLineCount,
        totalGrniBase
      },
      rows: planned.plan.rows,
      errors: [...planned.plan.conflicts, ...planned.plan.errors],
      skippedExternalIds: planned.plan.skippedExternalIds,
      confirmationToken
    };
  }

  const settled = await ctx.transaction(async (tx) => {
    const trx = tx.asSystem.pg;
    const { accountingCutoverDate } = await lockCompanyForMigrationBatch(trx, {
      companyId: tx.company.id,
      companyGroupId: tx.company.groupId,
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE
    });
    if (accountingCutoverDate) {
      return new AlreadyActivated({
        cutoverDate: accountingCutoverDate,
        message: `Accounting cutover is already active (${accountingCutoverDate}); pre-cutover opening PO receipts import is refused.`
      });
    }

    const planned = await loadAndPlanOpeningPoReceiptsBatch(trx, {
      companyId: tx.company.id,
      companyGroupId: tx.company.groupId,
      integration,
      today,
      cutoverDate: input.cutoverDate ?? null,
      batchRevision,
      rows: input.rows,
      payloadBytes
    });

    const batchId =
      input.batchId ??
      computeDefaultMigrationBatchId({
        snapshotId: input.snapshotId,
        entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
        rows: planned.resolvedRows
      });

    if (input.confirmationToken) {
      const verified = verifyMigrationConfirmationToken(
        SESSION_SECRET ?? "",
        input.confirmationToken,
        scope,
        {
          ...planned.digests,
          allRowsAlreadyApplied: planned.plan.allSkipped
        }
      );
      if (!verified.ok) {
        return new StaleConfirmation({
          integration,
          entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
          message: verified.reason
        });
      }
    }

    if (!planned.plan.canCommit) {
      const { plan } = planned;
      switch (plan.blockingCode) {
        case "MigrationCrosswalkConflict":
          return new MigrationCrosswalkConflict({
            integration,
            entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
            conflicts: plan.conflicts,
            summary: plan.summary,
            message:
              plan.conflicts[0]?.reason ??
              `Migration batch has ${plan.conflicts.length} crosswalk conflict(s).`
          });
        case "MigrationPayloadConflict":
          return new MigrationPayloadConflict({
            integration,
            entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
            conflicts: plan.conflicts,
            summary: plan.summary,
            message:
              plan.conflicts[0]?.reason ??
              `Migration batch has ${plan.conflicts.length} payload conflict(s).`
          });
        case "MigrationDependencyMissing":
          return new MigrationDependencyMissing({
            integration,
            entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
            errors: plan.errors,
            summary: plan.summary,
            message:
              plan.errors[0]?.reason ??
              `Migration batch has ${plan.errors.length} missing dependency error(s).`
          });
        default:
          return new MigrationBatchInvalid({
            entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
            errors: plan.errors,
            summary: plan.summary,
            message:
              plan.errors[0]?.reason ??
              `Migration batch failed validation with ${plan.errors.length} error(s).`
          });
      }
    }

    if (planned.plan.allSkipped) {
      const entityIdByExternalId: Record<string, string> = {};
      for (const row of planned.plan.rows) {
        if (row.entityId && !row.allowDuplicateExternalId) {
          entityIdByExternalId[row.externalId] = row.entityId;
        }
      }
      return {
        status: "unchanged" as const,
        integration,
        entityType: OPENING_PO_RECEIPT_ENTITY_TYPE as "openingPurchaseReceipt",
        snapshotId: input.snapshotId,
        batchId,
        createdIds: [] as string[],
        receiptIds: [] as string[],
        purchaseOrderLineIdsByExternalId: {} as Record<string, string[]>,
        skippedExternalIds: planned.plan.skippedExternalIds,
        entityIdByExternalId,
        summary: planned.plan.summary,
        rows: planned.plan.rows
      };
    }

    const defaults = planned.defaults!;
    const now = datetime.timestamp();
    const userId = tx.auditUserId;
    const rowByIndex = new Map(planned.resolvedRows.map((r) => [r.index, r]));
    const creates = planned.plan.rows
      .filter((r) => r.disposition === "create")
      .map((r) => rowByIndex.get(r.index)!);

    const orphanMappingIdsToDelete = planned.plan.rows
      .filter((r) => r.disposition === "create")
      .flatMap((r) =>
        (planned.existingByExternalId.get(r.externalId) ?? [])
          .filter((m) => !m.entityExists)
          .map((m) => m.id)
      );

    const needPoSeq = creates.filter((r) => !r.raw.purchaseOrderNumber).length;
    const needReceiptSeq = creates.filter((r) => !r.raw.receiptNumber).length;

    const {
      writtenEntityIdByIndex,
      receiptIds,
      purchaseOrderLineIdsByExternalId
    } = await withMigrationSyncSuppression(trx, async () => {
      const [poSeqs, receiptSeqs, journalSeqs] = await Promise.all([
        needPoSeq > 0
          ? getNextSequences(trx, "purchaseOrder", tx.company.id, needPoSeq)
          : Promise.resolve([]),
        needReceiptSeq > 0
          ? getNextSequences(trx, "receipt", tx.company.id, needReceiptSeq)
          : Promise.resolve([]),
        getNextSequences(trx, "journalEntry", tx.company.id, creates.length)
      ]);

      let poSeqIdx = 0;
      let recSeqIdx = 0;
      const poNumbers = creates.map(
        (r) => r.raw.purchaseOrderNumber ?? poSeqs[poSeqIdx++]!
      );
      const receiptNumbers = creates.map(
        (r) => r.raw.receiptNumber ?? receiptSeqs[recSeqIdx++]!
      );

      // 1. Supplier interactions (required FK on purchaseOrder)
      const interactions = await trx
        .insertInto("supplierInteraction")
        .values(
          creates.map((r) => ({
            companyId: tx.company.id,
            supplierId: r.supplier!.id
          }))
        )
        .returning("id")
        .execute();

      // 2. Open Purchase Orders (in PURCHASE_ORDER_RELEASED_STATUSES)
      const insertedPos = await trx
        .insertInto("purchaseOrder")
        .values(
          creates.map((r, idx) => {
            const allReceived = r.lines.every(
              (l) => l.receivedQuantity >= l.orderQuantity - EPSILON
            );
            return {
              purchaseOrderId: poNumbers[idx]!,
              purchaseOrderType: "Purchase" as const,
              supplierId: r.supplier!.id,
              supplierInteractionId: interactions[idx]!.id,
              supplierReference: r.raw.supplierReference ?? null,
              orderDate: r.orderDate,
              currencyCode: r.currencyCode,
              exchangeRate: r.exchangeRate,
              exchangeRateUpdatedAt: now,
              status: (allReceived
                ? "To Invoice"
                : "To Receive and Invoice") as
                | "To Invoice"
                | "To Receive and Invoice",
              companyId: tx.company.id,
              createdBy: userId,
              updatedBy: userId
            };
          })
        )
        .returning(["id", "purchaseOrderId"])
        .execute();

      await Promise.all([
        trx
          .insertInto("purchaseOrderDelivery")
          .values(
            creates.map((r, idx) => ({
              id: insertedPos[idx]!.id,
              locationId: r.locationId,
              deliveryDate: r.receiptDate,
              supplierShippingCost: 0,
              companyId: tx.company.id
            }))
          )
          .execute(),
        trx
          .insertInto("purchaseOrderPayment")
          .values(
            creates.map((r, idx) => ({
              id: insertedPos[idx]!.id,
              invoiceSupplierId: r.supplier!.id,
              paymentTermId: r.supplier!.paymentTermId,
              paymentComplete: false,
              companyId: tx.company.id
            }))
          )
          .execute()
      ]);

      // 3. Purchase Order Lines (supplier* columns + exchangeRate only; never generated columns)
      const flatLines: {
        rowIdx: number;
        lineIdx: number;
        poId: string;
        row: ResolvedOpeningPoReceiptRow;
        line: ResolvedOpeningPoReceiptLine;
      }[] = [];
      for (let rowIdx = 0; rowIdx < creates.length; rowIdx++) {
        const r = creates[rowIdx]!;
        const poId = insertedPos[rowIdx]!.id;
        for (let lineIdx = 0; lineIdx < r.lines.length; lineIdx++) {
          flatLines.push({
            rowIdx,
            lineIdx,
            poId,
            row: r,
            line: r.lines[lineIdx]!
          });
        }
      }

      const insertedPoLines: { id: string }[] = [];
      for (const chunk of chunkArray(flatLines, 200)) {
        const inserted = await trx
          .insertInto("purchaseOrderLine")
          .values(
            chunk.map((entry) => ({
              purchaseOrderId: entry.poId,
              purchaseOrderLineType: entry.line.purchaseOrderLineType,
              itemId: entry.line.item.id,
              description: entry.line.description,
              purchaseQuantity: entry.line.orderQuantity,
              quantityReceived: entry.line.receivedQuantity,
              quantityInvoiced: 0,
              receivedComplete:
                entry.line.receivedQuantity >=
                entry.line.orderQuantity - EPSILON,
              invoicedComplete: false,
              receivedDate: entry.row.receiptDate,
              supplierUnitPrice: entry.line.unitCost,
              supplierShippingCost: 0,
              supplierTaxAmount: 0,
              exchangeRate: entry.row.exchangeRate,
              conversionFactor: entry.line.conversionFactor,
              purchaseUnitOfMeasureCode: entry.line.uomCode,
              inventoryUnitOfMeasureCode: entry.line.uomCode,
              locationId: entry.row.locationId,
              storageUnitId: entry.line.storageUnitId,
              projectId: entry.line.projectId,
              sortOrder: entry.lineIdx + 1,
              companyId: tx.company.id,
              createdBy: userId,
              updatedBy: userId
            }))
          )
          .returning("id")
          .execute();
        for (const l of inserted) insertedPoLines.push(l);
      }

      // 4. Posted PO Receipts dated < D (`open-items.ts:getReceivedNotInvoicedItems`)
      const insertedReceipts = await trx
        .insertInto("receipt")
        .values(
          creates.map((r, idx) => ({
            receiptId: receiptNumbers[idx]!,
            status: "Posted" as const,
            sourceDocument: "Purchase Order" as const,
            sourceDocumentId: insertedPos[idx]!.id,
            sourceDocumentReadableId: insertedPos[idx]!.purchaseOrderId,
            supplierId: r.supplier!.id,
            supplierInteractionId: interactions[idx]!.id,
            externalDocumentId: r.raw.supplierReference ?? null,
            locationId: r.locationId,
            postingDate: r.receiptDate,
            postedBy: userId,
            invoiced: false,
            companyId: tx.company.id,
            createdBy: userId,
            updatedBy: userId
          }))
        )
        .returning("id")
        .execute();

      // 5. Receipt Lines linked to PO lines via `lineId`
      const receiptLineInserts: Insertable<KyselyDatabase["receiptLine"]>[] =
        flatLines.map((entry, flatIdx) => ({
          receiptId: insertedReceipts[entry.rowIdx]!.id,
          lineId: insertedPoLines[flatIdx]!.id,
          itemId: entry.line.item.id,
          locationId: entry.row.locationId,
          storageUnitId: entry.line.storageUnitId,
          orderQuantity: entry.line.inventoryOrderQuantity,
          receivedQuantity: entry.line.inventoryReceivedQuantity,
          outstandingQuantity: entry.line.inventoryOutstandingQuantity,
          conversionFactor: entry.line.conversionFactor,
          unitOfMeasure: entry.line.uomCode,
          unitPrice: round(
            entry.line.unitCostBase / entry.line.conversionFactor
          ),
          companyId: tx.company.id,
          createdBy: userId,
          updatedBy: userId
        }));
      for (const chunk of chunkArray(receiptLineInserts, 200)) {
        await trx.insertInto("receiptLine").values(chunk).execute();
      }

      // 6. Provisional Purchase Receipt journals crediting GR/IR under
      //    `receipt:<poLineId>` so `getReceivedNotInvoicedItems` lifts exact GR/IR.
      const insertedJournals = await trx
        .insertInto("journal")
        .values(
          creates.map((r, idx) => ({
            journalEntryId: journalSeqs[idx]!,
            accountingPeriodId: null,
            description: `Opening Purchase Receipt ${receiptNumbers[idx]!}`,
            postingDate: r.receiptDate,
            sourceType: "Purchase Receipt" as const,
            status: "Provisional" as const,
            postedAt: now,
            postedBy: userId,
            companyId: tx.company.id,
            createdBy: userId
          }))
        )
        .returning("id")
        .execute();

      const journalLinesToInsert: Insertable<KyselyDatabase["journalLine"]>[] =
        [];
      const itemLedgerInserts: Insertable<KyselyDatabase["itemLedger"]>[] = [];
      const costLedgerInserts: Insertable<KyselyDatabase["costLedger"]>[] = [];

      for (let flatIdx = 0; flatIdx < flatLines.length; flatIdx++) {
        const entry = flatLines[flatIdx]!;
        const poLineId = insertedPoLines[flatIdx]!.id;
        const receiptId = insertedReceipts[entry.rowIdx]!.id;
        const journalId = insertedJournals[entry.rowIdx]!.id;
        const docLineRef = journalReference.to.receipt(poLineId);
        const lineRef = nanoid();

        const isStocked =
          entry.line.item.itemTrackingType !== "Non-Inventory" &&
          entry.line.purchaseOrderLineType !== "Service";
        const debitSide = isStocked
          ? resolveInventoryAccount(
              entry.line.item.replenishmentSystem,
              defaults
            )
          : {
              account: defaults.indirectCostAccount,
              description: "Indirect Cost Account"
            };
        const debitClassType = isStocked ? "asset" : "expense";

        journalLinesToInsert.push(
          {
            journalId,
            accountId: debitSide.account,
            amount: round(debit(debitClassType, entry.line.receivedBaseCost)),
            description: debitSide.description,
            documentType: "Receipt",
            documentId: receiptId,
            documentLineReference: docLineRef,
            journalLineReference: lineRef,
            quantity: entry.line.inventoryReceivedQuantity,
            companyId: tx.company.id,
            createdBy: userId
          },
          {
            journalId,
            accountId: defaults.goodsReceivedNotInvoicedAccount,
            amount: round(credit("liability", entry.line.receivedBaseCost)),
            description: "Goods Received Not Invoiced",
            documentType: "Receipt",
            documentId: receiptId,
            documentLineReference: docLineRef,
            journalLineReference: lineRef,
            quantity: entry.line.inventoryReceivedQuantity,
            companyId: tx.company.id,
            createdBy: userId
          }
        );

        if (entry.row.createInventoryLayers && isStocked) {
          itemLedgerInserts.push({
            companyId: tx.company.id,
            itemId: entry.line.item.id,
            locationId: entry.row.locationId,
            storageUnitId: entry.line.storageUnitId,
            projectId: entry.line.projectId,
            entryType: "Purchase",
            documentType: "Purchase Receipt",
            documentId: receiptId,
            documentLineId: poLineId,
            externalDocumentId: entry.row.raw.supplierReference ?? null,
            quantity: entry.line.inventoryReceivedQuantity,
            postingDate: entry.row.receiptDate,
            createdBy: userId
          });
          costLedgerInserts.push({
            companyId: tx.company.id,
            itemId: entry.line.item.id,
            projectId: entry.line.projectId,
            supplierId: entry.row.supplier!.id,
            itemLedgerType: "Purchase",
            costLedgerType: "Direct Cost",
            adjustment: false,
            appliesToCostLedgerId: null,
            documentType: "Purchase Receipt",
            documentId: receiptId,
            externalDocumentId: entry.row.raw.supplierReference ?? null,
            quantity: entry.line.inventoryReceivedQuantity,
            remainingQuantity: entry.line.inventoryReceivedQuantity,
            cost: entry.line.receivedBaseCost,
            nominalCost: entry.line.receivedBaseCost,
            postingDate: entry.row.receiptDate
          });
        }
      }

      for (const chunk of chunkArray(journalLinesToInsert, 200)) {
        await trx.insertInto("journalLine").values(chunk).execute();
      }
      if (itemLedgerInserts.length > 0) {
        for (const chunk of chunkArray(itemLedgerInserts, 200)) {
          await trx.insertInto("itemLedger").values(chunk).execute();
        }
      }
      if (costLedgerInserts.length > 0) {
        for (const chunk of chunkArray(costLedgerInserts, 200)) {
          await trx.insertInto("costLedger").values(chunk).execute();
        }
      }

      const writtenIds = new Map<number, string>();
      const poLineIdsByExt: Record<string, string[]> = {};
      const receiptIdByRowIdx = new Map<number, string>();
      for (let rowIdx = 0; rowIdx < creates.length; rowIdx++) {
        const r = creates[rowIdx]!;
        writtenIds.set(r.index, insertedPos[rowIdx]!.id);
        receiptIdByRowIdx.set(rowIdx, insertedReceipts[rowIdx]!.id);
        poLineIdsByExt[r.externalId] = [];
      }
      for (let flatIdx = 0; flatIdx < flatLines.length; flatIdx++) {
        const entry = flatLines[flatIdx]!;
        poLineIdsByExt[entry.row.externalId]!.push(
          insertedPoLines[flatIdx]!.id
        );
      }

      const mappingEntries: MigrationMappingWriteEntry[] = [];
      for (let rowIdx = 0; rowIdx < creates.length; rowIdx++) {
        const norm = creates[rowIdx]!;
        const entityId = insertedPos[rowIdx]!.id;
        mappingEntries.push({
          mode: "create",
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
            parentExternalId: norm.raw.parentExternalId ?? null,
            crosswalkKey: norm.crosswalkKey,
            payloadDigest: norm.payloadDigest,
            importedAt: now,
            importedBy: userId,
            provenance: {
              purchaseOrderId: entityId,
              receiptId: receiptIdByRowIdx.get(rowIdx)!,
              purchaseOrderLineIds: poLineIdsByExt[norm.externalId]!,
              receiptDate: norm.receiptDate,
              totalGrniBase: norm.totalGrniBase
            }
          })
        });
      }

      await writeMigrationMappings(trx, {
        companyId: tx.company.id,
        integration,
        entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
        userId,
        now,
        orphanMappingIdsToDelete,
        entries: mappingEntries
      });

      const finalRows: MigrationRowPlan[] = planned.plan.rows.map((r) => ({
        ...r,
        entityId: writtenIds.get(r.index) ?? r.entityId
      }));

      await recordMigrationBatchCheckpoint(trx, {
        companyId: tx.company.id,
        integration,
        entityType: OPENING_PO_RECEIPT_ENTITY_TYPE,
        snapshotId: input.snapshotId,
        batchId,
        sourceSystem: input.sourceSystem.trim().toLowerCase(),
        sourceCompanyId: input.sourceCompanyId.trim(),
        sourceRevision: batchRevision,
        userId,
        now,
        summary: planned.plan.summary,
        rows: finalRows
      });

      return {
        writtenEntityIdByIndex: writtenIds,
        receiptIds: insertedReceipts.map((r) => r.id),
        purchaseOrderLineIdsByExternalId: poLineIdsByExt
      };
    });

    const finalRows: MigrationRowPlan[] = planned.plan.rows.map((r) => ({
      ...r,
      entityId: writtenEntityIdByIndex.get(r.index) ?? r.entityId
    }));
    const createdIds: string[] = [];
    const entityIdByExternalId: Record<string, string> = {};
    for (const row of finalRows) {
      if (row.disposition === "create" && row.entityId) {
        createdIds.push(row.entityId);
      }
      if (row.entityId && !row.allowDuplicateExternalId) {
        entityIdByExternalId[row.externalId] = row.entityId;
      }
    }

    return {
      status: "applied" as const,
      integration,
      entityType: OPENING_PO_RECEIPT_ENTITY_TYPE as "openingPurchaseReceipt",
      snapshotId: input.snapshotId,
      batchId,
      createdIds,
      receiptIds,
      purchaseOrderLineIdsByExternalId,
      skippedExternalIds: planned.plan.skippedExternalIds,
      entityIdByExternalId,
      summary: planned.plan.summary,
      rows: finalRows
    };
  });

  if (settled.isErr()) return settled.error;
  return settled.value;
}
