// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type PermissionRule } from "@carbon/api/permissions";
import { backdatedPostingDateInput } from "@carbon/api/postings";
import type { ServiceContext } from "@carbon/api/service-fn.server";
import { withStripe, loadProjectStock } from "@carbon/api/stock-stripes";
import type { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database, Json } from "@carbon/database";
import {
  fetchAllByIds,
  fetchAllFromTable,
  fetchAllRecords,
  getCompanyTimeZone,
  journalReference
} from "@carbon/database";
import { Permissions } from "@carbon/database/access";
import {
  assertCurrencyDecimals,
  assertExchangeRate,
  toBaseAmount,
  toDocumentAmount
} from "@carbon/database/accounting-currency";
import { isBeforeCutover } from "@carbon/database/accounting-cutover-dates";
import {
  DOCUMENT_JOURNAL_STATUSES,
  GL_JOURNAL_STATUSES,
  OPEN_ITEM_JOURNAL_STATUSES,
  PRE_CUTOVER_JOURNAL_STATUSES,
  REVERSE_CHARGE_TAX_POSTING_DESCRIPTION,
  TAX_PAID_POSTING_DESCRIPTION,
  CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION,
  CUSTOMER_DEPOSIT_DESCRIPTION,
  DEPOSIT_DESCRIPTIONS,
  depositAppliedDescription,
  depositDescription,
  onAccountCreditDescription,
  PAYABLE_POSTING_DESCRIPTIONS,
  RECEIVABLE_POSTING_DESCRIPTIONS,
  REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION,
  SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION,
  SUPPLIER_PREPAYMENT_DESCRIPTION
} from "@carbon/database/accounting-posting";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction,
  type KyselyDatabase as DB
} from "@carbon/database/client";
import {
  addMovement,
  applyContractMovement,
  type ContractMovement,
  type ContractPosition,
  EMPTY_POSITION,
  movementCredits,
  negatePosition,
  normalizePosition
} from "@carbon/database/contract-position";
import { isCostLayer } from "@carbon/database/cost-relief";
import { classify } from "@carbon/database/database-error";
import {
  loadDepositScope,
  loadPurchaseInvoiceDocumentIds,
  loadSalesInvoiceDocumentIds
} from "@carbon/database/deposit-scope";
import {
  SALES_INVOICE_SEND_FAILED,
  type SalesInvoiceSendVia
} from "@carbon/database/invoice-automation";
import {
  type AutomaticJournalStatus,
  assertPostingStatusUnchanged,
  journalPostingStatus,
  MissingAccountDefaultError,
  type OptionalDefaultRole,
  postingStatusFor,
  readAccountingCutoverDate,
  resolveDefaultAccount
} from "@carbon/database/journal-posting-status";
import type { AccountClass, AccountType } from "@carbon/database/ledger";
import {
  accountTypeFromClass,
  debitSigned,
  isAccountClass
} from "@carbon/database/ledger";
import {
  customerContractInvoiceStatus,
  fixedAssetStatus,
  forceDeleteRequestStatus,
  inspectionStatus,
  leasePaymentStatus,
  memoStatus,
  paymentStatus,
  projectBillableItemStatus,
  purchaseInvoiceStatus,
  purchaseOrderStatus,
  receiptStatus,
  rentalAgreementLineStatus,
  rentalBillingPeriodStatus,
  salesInvoiceStatus,
  salesOrderStatus,
  serviceJobStatus,
  shipmentStatus,
  trackedEntityStatus
} from "@carbon/database/lifecycle";
import { readPaymentProcessorFees } from "@carbon/database/payment-processor-fee";
import {
  createAutomaticPaymentRequest,
  fitPaymentRequestsToBalance,
  PaymentRequestRefusal,
  releasePaymentRequestsOfPayment
} from "@carbon/database/payment-requests";
import { Result } from "@carbon/database/postgrest";
import type { MemoJournalLine } from "@carbon/database/posting";
import {
  type BuildPaymentJournalInput,
  buildMemoJournal,
  buildPaymentJournal,
  type PaymentJournalFeeInput,
  type PaymentJournalLine
} from "@carbon/database/posting";
import {
  applyRate,
  distributeRoundingResidual,
  EPSILON,
  equals,
  round,
  SCALE
} from "@carbon/database/precision";
import { withInspectionRelease } from "@carbon/database/quality";
import type * as rows from "@carbon/database/rows";
import {
  inOrder,
  isNull,
  many,
  maybeSingle,
  selectRows,
  single,
  updateRows,
  updateRowsById
} from "@carbon/database/rows";
import {
  queueSalesInvoiceSend as claimSalesInvoiceSend,
  stampSalesInvoiceSendFailed,
  stampSalesInvoiceSent,
  withSalesInvoiceSendLock
} from "@carbon/database/sales-invoice-send";
import type {
  SalesPostingAccount,
  SalesPostingJournalLine,
  SalesRevenueLeg
} from "@carbon/database/sales-posting-amounts";
import {
  allocateSalesHeaderShipping,
  buildSalesPostingLines,
  calculateSalesIntercompanyAmount,
  roundSalesPostingAmounts,
  type SalesPostingMetadata
} from "@carbon/database/sales-posting-amounts";
import { getNextSequence, getNextSequences } from "@carbon/database/sequence";
import {
  type ComponentTax,
  chargedTaxPercent,
  effectiveTaxPercent,
  purchaseLineTaxParts,
  recoverableTax,
  splitLineTax,
  type TaxCodeInput
} from "@carbon/database/tax-components";
import {
  buildTaxLedgerRows,
  negateTaxLedgerRows,
  type TaxLedgerDocument,
  type TaxLedgerRow
} from "@carbon/database/tax-ledger";
import { createMappingService } from "@carbon/ee/accounting";
import { adminApprovalApproverIds } from "@carbon/ee/approvals";
import { getAdminApprovers } from "@carbon/ee/approvals.server";
import { insertAuditLogEntries } from "@carbon/ee/audit.server";
import {
  dedupeViolations,
  evaluateSalesRuleLines,
  isBlocked
} from "@carbon/ee/rules.server";
import {
  ConflictError,
  defineServiceError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  type ServiceError,
  ValidationError
} from "@carbon/errors";
import { storage, storedDocumentPdfName } from "@carbon/files";
import { type SalesInvoiceSendRequest, trigger } from "@carbon/jobs";
import { isEmailableContact } from "@carbon/lib/party-contact";
import {
  loadSalesInvoiceDocument,
  renderSalesInvoicePdf
} from "@carbon/lib/sales-invoice-document.server";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import type { ConnectCustomerInput } from "@carbon/stripe/connect.server";
import {
  expectedConnectInvoiceTotal,
  findConnectCustomersByEmail,
  retrieveConnectCustomer,
  upsertConnectCustomer
} from "@carbon/stripe/connect.server";
import {
  getStripeConnectAccountId,
  STRIPE_CONNECT_INTEGRATION,
  sendPostedSalesInvoiceViaStripe,
  toStripeInvoiceLines
} from "@carbon/stripe/send-sales-invoice.server";
import { credit, debit } from "@carbon/utils/accounting";
import { chunkArray } from "@carbon/utils/arrays";
import { calculateDueDate } from "@carbon/utils/calculate-due-date";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { getErrorMessage } from "@carbon/utils/errors";
import { classifyIntercompanyPostingLines } from "@carbon/utils/intercompany-capture";
import { isBillableLeaseStatus } from "@carbon/utils/lease-math";
import { patchOf } from "@carbon/utils/object";
import {
  allocateDepositRefund,
  allocatePaymentFunding,
  type FundingConsumptionRow,
  type FundingPaymentRow,
  type FundingRequest,
  type FundingScope,
  type FundingScopeIds,
  type FundingSource,
  fundingScopeOf,
  HistoricalDepositReconciliationError,
  invoiceRemainingAmounts,
  isEffectiveSettlement,
  isPendingSettlement,
  type LegacyDepositRefund,
  reduceInvoiceSettlements,
  remainingFundingSources,
  reserveLegacyDepositRefunds,
  type SettlementBalanceRow
} from "@carbon/utils/payment-funding";
import {
  allocateVarianceAcrossLayers,
  type ReceiptLayerLike,
  type VarianceAllocation
} from "@carbon/utils/purchase-cost-adjustment";
import { requireAffected } from "@carbon/utils/require-affected";
import {
  addDays,
  type ScheduleRow,
  spreadStraightLine
} from "@carbon/utils/revenue-schedule";
import type { Violation } from "@carbon/utils/rules";
import {
  getBillableQuantity,
  getRemainingQuantityToInvoice
} from "@carbon/utils/short-close";
import { searchFilter } from "@carbon/utils/supabase";
import { endOfMonth, parseDate } from "@internationalized/date";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Insertable, Selectable, Transaction, Updateable } from "kysely";
import { sql } from "kysely";
import { nanoid } from "nanoid";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  getCurrencyByCode,
  getDefaultAccounts,
  insertTaxLedgers,
  rebuildSalesInvoiceJournal,
  saveJournalEntryWithLines
} from "~/modules/accounting/accounting.service";
import {
  getExchangeRate,
  getTaxCode
} from "~/modules/accounting/accounting.service";
import { hasAccountingCutover } from "~/modules/accounting/accounting.utils";
import { toTaxCodeInput } from "~/modules/accounting/accounting.utils";
import { upsertDocument } from "~/modules/documents/documents.service";
import {
  postReceipt,
  postedReceiptsOfInvoice,
  RECEIPT_VOID_STOCK_MOVED_ERROR,
  receivedValueOfInvoicedReceipts,
  removeUnpickedPutAways,
  voidInvoicedReceipts
} from "~/modules/inventory/inventory.service";
import { getEmployeeJob } from "~/modules/people/people.service";
import {
  buildProjectCipRow,
  reverseProjectCipRows,
  writeProjectCipRows,
  buildProjectLedgerRow,
  insertProjectLedgerRows,
  reverseProjectLedgerRows,
  assertChargeable,
  isUnallowableCharge,
  loadProjectPostingContexts,
  loadUnallowableAccountIds,
  ProjectChargeError,
  projectPostingKey,
  resolveProjectPostingAccount,
  resolveProjectTreatment
} from "~/modules/projects/projects.service";
import {
  PURCHASE_ORDER_RELEASED_STATUSES,
  purchaseOrderStatusAfterReversal
} from "~/modules/purchasing/purchasing.models";
import { OPEN_PURCHASE_ORDER_STATUSES } from "~/modules/purchasing/purchasing.models";
import {
  deletePurchaseInvoiceReleasingLeases,
  type ForceDeleteReversalAccounting,
  forceDeleteReceiptRefusal,
  getPurchaseOrderFundsRefusal,
  getSupplierPayment,
  getSupplierShipping,
  insertSupplierInteraction,
  type PurchaseOrderForceDeleteReceipt,
  purchaseOrderFundsGate,
  restorePurchaseOrderReceived,
  reverseReceiptsByAdjustment
} from "~/modules/purchasing/purchasing.service";
import { OPEN_SALES_ORDER_STATUSES } from "~/modules/sales/sales.models";
import {
  deleteSalesInvoiceReleasingRentals,
  getCustomer,
  getCustomerContact,
  getCustomerLocation,
  getCustomerTax,
  recordSalesRuleOutcome,
  updateCustomerContact
} from "~/modules/sales/sales.service";
import {
  getCustomerPayment,
  getCustomerShipping
} from "~/modules/sales/sales.service";
import { getCompanySettings } from "~/modules/settings/settings.service";
import {
  type ForceDeleteApproval,
  type ForceDeleteDocumentType,
  forceDeleteApproval,
  forceDeleteNotificationId,
  NO_FORCE_DELETE_APPROVAL
} from "~/modules/shared/shared.models";
import {
  type AverageCostChange,
  allocateJournalLineIds,
  applyAverageCostChanges,
  assertNoMigrationClearing,
  assertPostable,
  backdatedPostingDate,
  bookAdjustment,
  calculateCOGS,
  confirmInvoicePostingPeriod,
  copyJournalLineDimensions,
  currencyDecimals,
  documentJournalLines,
  FixedAssetWrites,
  getCompanyTimeZone as getCachedCompanyTimeZone,
  getCurrentAccountingPeriod,
  getDefaultPostingGroup,
  INVENTORY_VOID_BEFORE_CUTOVER_ERROR,
  type JournalLineDimensionValues,
  journalLineDimensionRows,
  loadContractPositions,
  loadPartyDimensions,
  loadTaxAccountClasses,
  loadTaxCodes,
  loadTaxCodesInForce,
  lockContractPositions,
  lockOrderLines,
  lockOrderLinesAsRead,
  lockPostable,
  negateDocumentTaxLedger,
  PURCHASE_INVOICE_VOID_BEFORE_CUTOVER_ERROR,
  partyDimensionValues,
  partyDimensionValuesFrom,
  pastInvoicePostingDate,
  purchaseTaxLedgerLines,
  refuseClosedPostingPeriod,
  refuseLineRateMismatches,
  refuseUnlessOwned,
  refuseVoidBeforeCutover,
  resolveAccountingPeriod,
  resolveInventoryAccount,
  SALES_INVOICE_VOID_BEFORE_CUTOVER_ERROR,
  salesInvoiceStandIns,
  salesTaxLedgerLines,
  samePosition,
  signedCreditAmount,
  syncDraftRecognitionRuns,
  taxCodesInForceOn,
  voidPostingDate,
  withPurchaseTax,
  designatedApproverId,
  invokeCreate,
  invokePosting,
  takesItemDescription,
  updateSortOrder,
  withItemDescription
} from "~/modules/shared/shared.service";
import * as sharedPostings from "~/modules/shared/shared.service";
import type { GenericQueryFilters, Paging } from "~/utils/query";
import { listCount, setGenericQueryFilters } from "~/utils/query";
import { searchTerms, withSearchLines } from "~/utils/search";
import { ruleError, sanitize } from "~/utils/supabase";
import type {
  ChargeStatusType,
  ChargeType,
  invoiceSettlementValidator,
  memoValidator,
  PaymentStatusType,
  paymentUpdateValidator,
  paymentValidator,
  purchaseInvoiceDeliveryValidator,
  purchaseInvoiceLineValidator,
  purchaseInvoiceValidator,
  ReimbursementStatusType,
  reimbursementLineValidator,
  reimbursementUpdateValidator,
  salesInvoiceLineValidator,
  salesInvoiceShipmentValidator,
  salesInvoiceValidator
} from "./invoicing.models";
import {
  CARD_ACCOUNT_TYPE,
  type DepositDocument,
  isPurchaseInvoiceLocked,
  isSalesInvoiceLocked,
  paymentJournalDifference,
  purchaseInvoiceRoundingAmount,
  purchaseInvoiceSupplierChange,
  purchaseLineAccountClasses,
  salesInvoiceCustomerChange,
  type stripeCustomerActions
} from "./invoicing.models";
import {
  ORDER_LINE_CHARGE_FIELDS,
  resolveMemoTaxAmounts,
  type SalesInvoicePostFacts,
  type StoredMemoTax
} from "./invoicing.utils";

const logger = getLogger("erp", "invoicing");

const PURCHASE_INVOICES_LIST_COLUMNS =
  "id,invoiceId,supplierId,invoiceSupplierId,supplierReference,purchaseOrderIds,purchaseOrderReadableIds,postingDate,dateIssued,dateDue,datePaid,balance,assignee,createdBy,createdAt,updatedBy,updatedAt,customFields,companyId,thumbnailPath,itemType,orderTotal,status,paymentTermName" as const;

const SALES_INVOICES_LIST_COLUMNS =
  "id,invoiceId,status,customerId,customerReference,invoiceCustomerId,postingDate,dateIssued,dateDue,datePaid,balance,assignee,companyId,customFields,createdAt,createdBy,updatedAt,updatedBy,thumbnailPath,itemType,invoiceTotal,paymentTermName,needsReview,automationHoldReason,sendError,sentAt,customerName,invoiceCustomerName,sentTo,automateOn,scheduled,state" as const;

/**
 * Compute an invoice's Due Date from its Issue Date and Payment Term.
 * Returns null only when the issue date is missing or can't be parsed — callers
 * fall back to a plain field update in that case. A missing payment term is NOT
 * a missing due date: an unset paymentTermId, or one whose row genuinely
 * doesn't exist for the company, falls back to `DEFAULT_PAYMENT_TERM` (Net 30).
 * A payment-term *query failure* is different: it throws, so callers abort
 * instead of writing the invoice with a stale dateDue. The read is scoped by
 * companyId for tenant isolation (defense in depth alongside RLS) and uses
 * maybeSingle so an absent row is data: null (not an error) — keeping "missing"
 * distinguishable from "failed".
 *
 * The date arithmetic is `calculateDueDate` (@carbon/utils), the same one
 * invoice posting uses.
 */
export async function computeInvoiceDateDue(
  client: SupabaseClient<Database>,
  args: {
    dateIssued: string | null | undefined;
    paymentTermId: string | null | undefined;
    companyId: string;
  }
): Promise<string | null> {
  const { dateIssued, paymentTermId, companyId } = args;
  if (!dateIssued) return null;

  const paymentTerm = paymentTermId
    ? await client
        .from("paymentTerm")
        .select("daysDue, calculationMethod")
        .eq("id", paymentTermId)
        .eq("companyId", companyId)
        .maybeSingle()
    : null;

  if (paymentTerm?.error) {
    throw new Error(
      `Failed to load payment term ${paymentTermId} while recomputing invoice due date: ${paymentTerm.error.message}`
    );
  }

  return calculateDueDate(dateIssued, paymentTerm?.data);
}

/**
 * Early-payment (cash) discount per invoice, for seeding a payment's
 * applications. A discount only applies when the payment lands within the
 * term's discount window (e.g. "2/10 net 30" → 2% only if paid within 10 days
 * of the issue date). Returns a Map keyed by invoice id; invoices with no term,
 * a zero discount percentage, a missing issue date, or a payment date past the
 * window map to 0.
 *
 * The discount is a settlement amount, so it rounds to the currency's decimals
 * via `applyRate` (`discountPercentage` is stored as points, e.g. 2 → 0.02).
 * The deadline uses the same calculationMethod anchoring as the due date (see
 * computeInvoiceDateDue) but with `daysDiscount` instead of `daysDue`. Terms are
 * batch-loaded in one query — never per invoice (N+1).
 */
export async function computeEarlyPaymentDiscounts(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    asOfDate: string;
    currencyDecimals: number;
    invoices: {
      id: string;
      balance: number;
      dateIssued: string | null;
      paymentTermId: string | null;
    }[];
  }
): Promise<Map<string, number>> {
  const { companyId, asOfDate, currencyDecimals, invoices } = args;
  const result = new Map<string, number>(invoices.map((inv) => [inv.id, 0]));

  const termIds = [
    ...new Set(
      invoices
        .map((inv) => inv.paymentTermId)
        .filter((id): id is string => Boolean(id))
    )
  ];
  if (termIds.length === 0) return result;

  const terms = await client
    .from("paymentTerm")
    .select("id, daysDiscount, discountPercentage, calculationMethod")
    .in("id", termIds)
    .eq("companyId", companyId);
  if (terms.error) {
    throw new Error(
      `Failed to load payment terms while computing early-payment discounts: ${terms.error.message}`
    );
  }
  const termById = new Map((terms.data ?? []).map((term) => [term.id, term]));

  let asOf: ReturnType<typeof parseDate>;
  try {
    asOf = parseDate(asOfDate);
  } catch {
    return result;
  }

  for (const inv of invoices) {
    if (!inv.paymentTermId || !inv.dateIssued) continue;
    const term = termById.get(inv.paymentTermId);
    if (!term) continue;
    const pct = Number(term.discountPercentage ?? 0);
    const days = Number(term.daysDiscount ?? 0);
    if (pct <= 0) continue;

    let issued: ReturnType<typeof parseDate>;
    try {
      issued = parseDate(inv.dateIssued);
    } catch {
      continue;
    }

    let deadline: ReturnType<typeof parseDate>;
    switch (term.calculationMethod) {
      case "End of Month":
        deadline = endOfMonth(issued).add({ days });
        break;
      case "Day of Month": {
        const sameMonth = issued.set({ day: days });
        deadline =
          sameMonth.compare(issued) >= 0
            ? sameMonth
            : issued.add({ months: 1 }).set({ day: days });
        break;
      }
      default:
        deadline = issued.add({ days });
    }

    // Past the discount window → the early-payment discount is no longer offered.
    if (asOf.compare(deadline) > 0) continue;

    result.set(
      inv.id,
      applyRate(Number(inv.balance), pct / 100, currencyDecimals)
    );
  }

  return result;
}

export async function createPurchaseInvoiceFromPurchaseOrder(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  purchaseOrderId: string,
  companyId: string,
  userId: string
) {
  // Invoiced only once approved and released (or since closed), within the
  // approved amount.
  const funds = await getPurchaseOrderFundsRefusal(
    client,
    companyId,
    [purchaseOrderId],
    "invoice"
  );
  if (funds.error) {
    return {
      data: null,
      error: new InternalError({
        message: "Failed to read the purchase order",
        cause: funds.error
      })
    };
  }
  if (funds.data) {
    return {
      data: null,
      error: new ValidationError({ message: funds.data })
    };
  }
  return invokePosting(
    { client, db, companyId, userId },
    "convert",
    {
      type: "purchaseOrderToPurchaseInvoice",
      id: purchaseOrderId
    },
    sharedPostings.convertDocument,
    { as: sharedPostings.convertDocumentPermission }
  );
}

export async function createSalesInvoiceFromSalesOrder(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  salesOrderId: string,
  companyId: string,
  userId: string
) {
  return invokePosting(
    { client, db, companyId, userId },
    "convert",
    {
      type: "salesOrderToSalesInvoice",
      id: salesOrderId
    },
    sharedPostings.convertDocument,
    { as: sharedPostings.convertDocumentPermission }
  );
}

export async function createSalesInvoiceFromShipment(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  shipmentId: string,
  companyId: string,
  userId: string
) {
  return invokePosting(
    { client, db, companyId, userId },
    "convert",
    {
      type: "shipmentToSalesInvoice",
      id: shipmentId
    },
    sharedPostings.convertDocument,
    { as: sharedPostings.convertDocumentPermission }
  );
}

export async function deletePurchaseInvoice(
  client: SupabaseClient<Database>,
  purchaseInvoiceId: string
) {
  // Check if invoice is in Draft status before deleting
  const invoice = await client
    .from("purchaseInvoice")
    .select("id, status")
    .eq("id", purchaseInvoiceId)
    .single();

  if (invoice.error) {
    return invoice;
  }

  if (invoice.data.status !== "Draft") {
    return {
      data: null,
      error: {
        message: `Cannot delete purchase invoice with status "${invoice.data.status}". Only Draft invoices can be deleted.`,
        code: "INVOICE_NOT_DRAFT"
      }
    };
  }

  return requireAffected(
    client
      .from("purchaseInvoice")
      .delete()
      .eq("id", purchaseInvoiceId)
      .select("id")
  );
}

export async function deletePurchaseInvoiceLine(
  client: SupabaseClient<Database>,
  purchaseInvoiceLineId: string
) {
  return requireAffected(
    client
      .from("purchaseInvoiceLine")
      .delete()
      .eq("id", purchaseInvoiceLineId)
      .select("id")
  );
}

export async function deleteSalesInvoice(
  client: SupabaseClient<Database>,
  salesInvoiceId: string
) {
  // Check if invoice is in Draft status before deleting
  const invoice = await client
    .from("salesInvoice")
    .select("id, status")
    .eq("id", salesInvoiceId)
    .single();

  if (invoice.error) {
    return invoice;
  }

  if (invoice.data.status !== "Draft") {
    return {
      data: null,
      error: {
        message: `Cannot delete sales invoice with status "${invoice.data.status}". Only Draft invoices can be deleted.`,
        code: "INVOICE_NOT_DRAFT"
      }
    };
  }

  return requireAffected(
    client.from("salesInvoice").delete().eq("id", salesInvoiceId).select("id")
  );
}

export async function deleteSalesInvoiceLine(
  client: SupabaseClient<Database>,
  salesInvoiceLineId: string
) {
  return requireAffected(
    client
      .from("salesInvoiceLine")
      .delete()
      .eq("id", salesInvoiceLineId)
      .select("id")
  );
}

export async function getPurchaseInvoice(
  client: SupabaseClient<Database>,
  purchaseInvoiceId: string
) {
  return client
    .from("purchaseInvoices")
    .select("*")
    .eq("id", purchaseInvoiceId)
    .single();
}

export const PURCHASE_INVOICES_PAGING: Paging = {
  defaultSorts: [{ column: "invoiceId", ascending: false }]
};

export async function getPurchaseInvoices(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    supplierId?: string | null;
  }
) {
  let query = client
    .from("purchaseInvoices")
    .select(withSearchLines(PURCHASE_INVOICES_LIST_COLUMNS, args), {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  // Every word must occur in the invoice or one of its lines. `searchPurchaseInvoices`
  // returns the view's rows, so the filters below apply as they are.
  const terms = searchTerms(args.search);
  if (terms.length > 0) {
    query = client
      .rpc(
        "searchPurchaseInvoices",
        { company_id: companyId, terms },
        { count: listCount(args), get: true }
      )
      .select(
        withSearchLines(PURCHASE_INVOICES_LIST_COLUMNS, args)
      ) as unknown as typeof query;
  }

  if (args.supplierId) {
    query = query.eq("supplierId", args.supplierId);
  }

  query = setGenericQueryFilters(query, args, PURCHASE_INVOICES_PAGING);
  return query;
}

export async function getPurchaseInvoiceDelivery(
  client: SupabaseClient<Database>,
  purchaseInvoiceId: string
) {
  return client
    .from("purchaseInvoiceDelivery")
    .select("*")
    .eq("id", purchaseInvoiceId)
    .single();
}

export async function getPurchaseInvoiceLines(
  client: SupabaseClient<Database>,
  purchaseInvoiceId: string
) {
  return client
    .from("purchaseInvoiceLines")
    .select("*")
    .eq("invoiceId", purchaseInvoiceId)
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });
}

export async function getPurchaseInvoiceLine(
  client: SupabaseClient<Database>,
  purchaseInvoiceLineId: string
) {
  // The view: the line plus its asset's and lease's readable ids.
  return client
    .from("purchaseInvoiceLines")
    .select("*")
    .eq("id", purchaseInvoiceLineId)
    .single();
}

export async function getSalesInvoice(
  client: SupabaseClient<Database>,
  salesInvoiceId: string
) {
  return client
    .from("salesInvoices")
    .select("*")
    .eq("id", salesInvoiceId)
    .single();
}

export async function getSalesInvoiceCustomerDetails(
  client: SupabaseClient<Database>,
  salesInvoiceId: string
) {
  return client
    .from("salesInvoiceLocations")
    .select("*")
    .eq("id", salesInvoiceId)
    .single();
}

export const SALES_INVOICES_PAGING: Paging = {
  defaultSorts: [{ column: "invoiceId", ascending: false }]
};

export async function getSalesInvoices(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    customerId?: string | null;
  }
) {
  let query = client
    .from("salesInvoices")
    .select(withSearchLines(SALES_INVOICES_LIST_COLUMNS, args), {
      count: listCount(args)
    })
    .eq("companyId", companyId);

  // Every word must occur in the invoice or one of its lines. `searchSalesInvoices`
  // returns the view's rows, so the filters below apply as they are.
  const terms = searchTerms(args.search);
  if (terms.length > 0) {
    query = client
      .rpc(
        "searchSalesInvoices",
        { company_id: companyId, terms },
        { count: listCount(args), get: true }
      )
      .select(
        withSearchLines(SALES_INVOICES_LIST_COLUMNS, args)
      ) as unknown as typeof query;
  }

  if (args.customerId) {
    query = query.eq("customerId", args.customerId);
  }

  query = setGenericQueryFilters(query, args, SALES_INVOICES_PAGING);
  return query;
}

export async function getSalesInvoiceCustomerNames(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceIds: string[]
) {
  return client.rpc("get_sales_invoice_customer_names", {
    company_id: companyId,
    invoice_ids: invoiceIds
  });
}

export async function getInvoiceLineGlCodes(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceType: "sales" | "purchase",
  invoiceIds: string[]
) {
  return client.rpc("get_invoice_line_gl_codes", {
    company_id: companyId,
    invoice_type: invoiceType,
    invoice_ids: invoiceIds
  });
}

export async function getSalesInvoiceShipment(
  client: SupabaseClient<Database>,
  salesInvoiceId: string
) {
  return client
    .from("salesInvoiceShipment")
    .select("*")
    .eq("id", salesInvoiceId)
    .single();
}

export async function getSalesInvoiceLines(
  client: SupabaseClient<Database>,
  salesInvoiceId: string
) {
  return client
    .from("salesInvoiceLines")
    .select("*")
    .eq("invoiceId", salesInvoiceId)
    .order("sortOrder", { ascending: true })
    .order("createdAt", { ascending: true });
}

export async function getSalesInvoiceLine(
  client: SupabaseClient<Database>,
  salesInvoiceLineId: string
) {
  return client
    .from("salesInvoiceLine")
    .select("*")
    .eq("id", salesInvoiceLineId)
    .single();
}

/** Invoice statuses whose quantity `quantityToInvoice` does not count yet. */
const UNPOSTED_INVOICE_STATUSES = new Set(["Draft", "Pending"]);

/**
 * What a draft sales invoice's post checks (`salesInvoicePostChecks`) read
 * beyond the invoice: each order line it bills (ordered, left to invoice,
 * what other unposted invoices bill, whether a contract bills it, and each
 * flat charge with what others already billed of it), each order's shipping
 * no other invoice bills, and today's rate for the invoice's currency.
 * "Other" means every non-voided invoice of the order but this one, drafts
 * included, counted as `billedSalesOrderCharges` counts them when an order
 * is invoiced.
 *
 * The order and contract tables need `sales_view`, which an invoicing user
 * may not hold, so the caller passes the service role rather than tie the
 * checks to a second module's permission; every read is scoped to the
 * company. It reads only the orders, order lines and contract lines of the
 * order lines this invoice's own lines link to, from ids the server loaded,
 * never from the request, and returns only whether a contract bills each
 * one: keep it that way, since whatever it returns reaches the browser.
 */
export async function getSalesInvoicePostFacts(
  client: SupabaseClient<Database>,
  companyId: string,
  invoiceId: string,
  currencyCode: string | null,
  lines: { salesOrderId: string | null; salesOrderLineId: string | null }[]
): Promise<
  | { data: SalesInvoicePostFacts; error: null }
  | { data: null; error: PostgrestError }
> {
  const orderIds = [
    ...new Set(lines.flatMap((line) => line.salesOrderId ?? []))
  ];
  const orderLineIds = [
    ...new Set(lines.flatMap((line) => line.salesOrderLineId ?? []))
  ];
  const none = { data: [], error: null };

  const [rate, orderLines, contractLines, orders, orderShipments, otherLines] =
    await Promise.all([
      currencyCode
        ? getExchangeRate(client, companyId, currencyCode)
        : Promise.resolve({ data: null, error: null }),
      // Every id list is batched (`fetchAllByIds`): one too long for a single
      // `.in()` fails at the gateway, and the checks would silently go.
      orderLineIds.length > 0
        ? fetchAllByIds<{
            id: string;
            unitPrice: number | null;
            saleQuantity: number | null;
            quantityToInvoice: number | null;
            addOnCost: number | null;
            nonTaxableAddOnCost: number | null;
            shippingCost: number | null;
          }>(orderLineIds, (batch) =>
            client
              .from("salesOrderLine")
              .select(
                "id, unitPrice, saleQuantity, quantityToInvoice, addOnCost, nonTaxableAddOnCost, shippingCost"
              )
              .in("id", batch)
              .eq("companyId", companyId)
              .order("id")
          )
        : Promise.resolve(none),
      // The order lines a contract made from the order still bills: one that
      // ended before it billed leaves the line to an invoice.
      orderLineIds.length > 0
        ? fetchAllByIds<{
            salesOrderLineId: string | null;
            customerContract: { status: string };
          }>(orderLineIds, (batch) =>
            client
              .from("customerContractLine")
              .select(
                "salesOrderLineId, customerContract!customerContractLine_contract_fkey!inner(status)"
              )
              .in("salesOrderLineId", batch)
              .in("customerContract.status", ["Draft", "Active"])
              .eq("companyId", companyId)
              .order("id")
          )
        : Promise.resolve(none),
      orderIds.length > 0
        ? fetchAllByIds<{ id: string; salesOrderId: string }>(
            orderIds,
            (batch) =>
              client
                .from("salesOrder")
                .select("id, salesOrderId")
                .in("id", batch)
                .eq("companyId", companyId)
                .order("id")
          )
        : Promise.resolve(none),
      orderIds.length > 0
        ? fetchAllByIds<{ id: string; shippingCost: number | null }>(
            orderIds,
            (batch) =>
              client
                .from("salesOrderShipment")
                .select("id, shippingCost")
                .in("id", batch)
                .eq("companyId", companyId)
                .order("id")
          )
        : Promise.resolve(none),
      // Every line of the orders' other invoices: paged, since a long-running
      // order can pass the 1,000 rows one read returns.
      orderIds.length > 0
        ? fetchAllByIds<{
            invoiceId: string;
            salesOrderId: string | null;
            salesOrderLineId: string | null;
            quantity: number | null;
            addOnCost: number | null;
            nonTaxableAddOnCost: number | null;
            shippingCost: number | null;
            salesInvoice: { status: string };
          }>(orderIds, (batch) =>
            client
              .from("salesInvoiceLine")
              .select(
                "invoiceId, salesOrderId, salesOrderLineId, quantity, addOnCost, nonTaxableAddOnCost, shippingCost, salesInvoice!salesInvoiceLine_invoiceId_fkey!inner(status)"
              )
              .in("salesOrderId", batch)
              .neq("invoiceId", invoiceId)
              .neq("salesInvoice.status", "Voided")
              .eq("companyId", companyId)
              .order("id")
          )
        : Promise.resolve(none)
    ]);
  const failed =
    orderLines.error ??
    contractLines.error ??
    orders.error ??
    orderShipments.error ??
    otherLines.error;
  if (failed) return { data: null, error: failed as PostgrestError };

  const billingLines = otherLines.data ?? [];
  const otherInvoiceIds = [
    ...new Set(billingLines.map((line) => line.invoiceId))
  ];
  const otherShipments =
    otherInvoiceIds.length > 0
      ? await fetchAllByIds<{ id: string; shippingCost: number | null }>(
          otherInvoiceIds,
          (batch) =>
            client
              .from("salesInvoiceShipment")
              .select("id, shippingCost")
              .in("id", batch)
              .eq("companyId", companyId)
              .order("id")
        )
      : none;
  if (otherShipments.error) return { data: null, error: otherShipments.error };

  const billedByLine = new Map<
    string,
    Record<(typeof ORDER_LINE_CHARGE_FIELDS)[number], number> & {
      unpostedQuantity: number;
      invoices: Set<string>;
    }
  >();
  for (const line of billingLines) {
    if (!line.salesOrderLineId) continue;
    const billed = billedByLine.get(line.salesOrderLineId) ?? {
      addOnCost: 0,
      nonTaxableAddOnCost: 0,
      shippingCost: 0,
      unpostedQuantity: 0,
      invoices: new Set<string>()
    };
    billed.invoices.add(line.invoiceId);
    for (const field of ORDER_LINE_CHARGE_FIELDS) {
      billed[field] += line[field] ?? 0;
    }
    // A posted invoice's quantity is in `quantityToInvoice` already; a Draft's
    // and a Pending one's (its post still running) is not.
    if (UNPOSTED_INVOICE_STATUSES.has(line.salesInvoice.status)) {
      billed.unpostedQuantity += line.quantity ?? 0;
    }
    billedByLine.set(line.salesOrderLineId, billed);
  }

  // An invoice's own shipping counts against every order it bills from.
  const shippingByInvoice = new Map(
    (otherShipments.data ?? []).map((row) => [row.id, row.shippingCost ?? 0])
  );
  const billedShippingByOrder = new Map<string, number>();
  const counted = new Set<string>();
  for (const line of billingLines) {
    if (!line.salesOrderId) continue;
    const key = `${line.salesOrderId}:${line.invoiceId}`;
    if (counted.has(key)) continue;
    counted.add(key);
    billedShippingByOrder.set(
      line.salesOrderId,
      (billedShippingByOrder.get(line.salesOrderId) ?? 0) +
        (shippingByInvoice.get(line.invoiceId) ?? 0)
    );
  }

  const contractBilled = new Set(
    (contractLines.data ?? []).flatMap((line) => line.salesOrderLineId ?? [])
  );

  const orderShippingById = new Map(
    (orderShipments.data ?? []).map((row) => [row.id, row.shippingCost ?? 0])
  );

  if (rate.error) {
    logger.warning("Could not read today's exchange rate for the post checks", {
      companyId,
      invoiceId,
      currencyCode,
      error: rate.error
    });
  }

  return {
    data: {
      orderLines: (orderLines.data ?? []).map((line) => {
        const billed = billedByLine.get(line.id);
        return {
          salesOrderLineId: line.id,
          // Null when the order line was never priced: not an agreed $0.
          unitPrice: line.unitPrice,
          orderedQuantity: line.saleQuantity ?? 0,
          remainingQuantity: line.quantityToInvoice ?? 0,
          unpostedQuantity: billed?.unpostedQuantity ?? 0,
          otherInvoices: billed?.invoices.size ?? 0,
          billedByContract: contractBilled.has(line.id),
          charges: {
            addOnCost: {
              charge: line.addOnCost ?? 0,
              billed: billed?.addOnCost ?? 0
            },
            nonTaxableAddOnCost: {
              charge: line.nonTaxableAddOnCost ?? 0,
              billed: billed?.nonTaxableAddOnCost ?? 0
            },
            shippingCost: {
              charge: line.shippingCost ?? 0,
              billed: billed?.shippingCost ?? 0
            }
          }
        };
      }),
      // The invoice's shipping covers the orders in this order: a stable one,
      // so the same invoice always names the same order.
      orders: [...(orders.data ?? [])]
        .sort((a, b) => a.salesOrderId.localeCompare(b.salesOrderId))
        .map((order) => ({
          salesOrderId: order.id,
          readableId: order.salesOrderId,
          unbilledShipping: Math.max(
            0,
            (orderShippingById.get(order.id) ?? 0) -
              (billedShippingByOrder.get(order.id) ?? 0)
          )
        })),
      // A missing rate is an error from `get_exchange_rate`, never 1: the
      // check then decides nothing rather than guess.
      currentExchangeRate: rate.error ? null : rate.data
    },
    error: null
  };
}

/**
 * Updates a purchase invoice's header, only while it is a Draft: the status
 * is in the UPDATE's own WHERE, so a post's claim (Draft to Pending) and this
 * write take the row one after the other, and the later one sees the other.
 * A header that changed no row is refused as posted when the invoice is there.
 */
async function updateDraftPurchaseInvoiceHeader(
  client: SupabaseClient<Database>,
  id: string,
  values: Database["public"]["Tables"]["purchaseInvoice"]["Update"]
) {
  const updated = await requireAffected(
    client
      .from("purchaseInvoice")
      .update(values)
      .eq("id", id)
      .eq("status", "Draft")
      .select("id")
  );
  if (updated.error?.code !== NOT_APPLIED_CODE) return updated;
  const current = await client
    .from("purchaseInvoice")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (current.error) return { data: null, error: current.error };
  return {
    data: null,
    error: current.data
      ? ruleError(POSTED_PURCHASE_INVOICE_ERROR)
      : updated.error
  };
}

export async function updatePurchaseInvoiceExchangeRate(
  client: SupabaseClient<Database>,
  data: {
    id: string;
    exchangeRate: number;
    updatedBy: string;
  }
) {
  return updateDraftPurchaseInvoiceHeader(client, data.id, {
    exchangeRate: data.exchangeRate,
    exchangeRateUpdatedAt: datetime.timestamp(),
    updatedBy: data.updatedBy,
    updatedAt: datetime.timestamp()
  });
}

export async function updateSalesInvoiceExchangeRate(
  client: SupabaseClient<Database>,
  data: {
    id: string;
    exchangeRate: number;
    updatedBy: string;
  }
) {
  const update = {
    id: data.id,
    exchangeRate: data.exchangeRate,
    exchangeRateUpdatedAt: new Date().toISOString(),
    updatedBy: data.updatedBy,
    updatedAt: new Date().toISOString()
  };

  return requireAffected(
    client.from("salesInvoice").update(update).eq("id", update.id).select("id")
  );
}

/** Not published: `invoicing.purchaseInvoice.create` creates the invoice and its extracted lines. */
export async function insertPurchaseInvoice(
  client: SupabaseClient<Database>,
  input: {
    supplierId: string;
    companyId: string;
    companyGroupId: string;
    createdBy: string;
    invoiceId?: string;
    supplierReference?: string;
    paymentTermId?: string;
    currencyCode?: string;
    locationId?: string;
    invoiceSupplierId?: string;
    invoiceSupplierContactId?: string;
    invoiceSupplierLocationId?: string;
    dateIssued?: string;
    dateDue?: string;
    exchangeRate?: number;
    exchangeRateUpdatedAt?: string;
    supplierShippingCost?: number;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string; invoiceId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let invoiceId: string;
  if (input.invoiceId) {
    invoiceId = input.invoiceId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "purchaseInvoice",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate purchaseInvoice sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    invoiceId = seq.data;
  }

  const [supplierInteraction, supplierPayment, supplierShipping, purchaser] =
    await Promise.all([
      insertSupplierInteraction(client, input.companyId, input.supplierId),
      getSupplierPayment(client, input.supplierId),
      getSupplierShipping(client, input.supplierId),
      getEmployeeJob(client, input.createdBy, input.companyId)
    ]);

  if (supplierInteraction.error)
    return { data: null, error: supplierInteraction.error };
  if (supplierPayment.error)
    return { data: null, error: supplierPayment.error };
  if (supplierShipping.error)
    return { data: null, error: supplierShipping.error };

  const { paymentTermId, invoiceSupplierId } = supplierPayment.data;
  const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
    supplierShipping.data;

  let exchangeRate = input.exchangeRate;
  let exchangeRateUpdatedAt =
    input.exchangeRateUpdatedAt ?? new Date().toISOString();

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

  const locationId = input.locationId ?? purchaser?.data?.locationId ?? null;

  const invoice = await client
    .from("purchaseInvoice")
    .insert({
      invoiceId,
      supplierId: input.supplierId,
      supplierReference: input.supplierReference ?? null,
      invoiceSupplierId:
        input.invoiceSupplierId ?? invoiceSupplierId ?? input.supplierId,
      invoiceSupplierContactId: input.invoiceSupplierContactId ?? null,
      invoiceSupplierLocationId: input.invoiceSupplierLocationId ?? null,
      supplierInteractionId: supplierInteraction.data?.id,
      currencyCode: input.currencyCode ?? "USD",
      exchangeRate,
      exchangeRateUpdatedAt,
      paymentTermId: input.paymentTermId ?? paymentTermId,
      dateIssued:
        input.dateIssued ??
        datetime
          .today(await getCompanyTimeZone(client, input.companyId))
          .toString(),
      dateDue: input.dateDue ?? null,
      locationId,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, invoiceId")
    .single();

  if (invoice.error) return { data: null, error: invoice.error };

  const delivery = await client.from("purchaseInvoiceDelivery").insert({
    id: invoice.data.id,
    locationId,
    shippingMethodId,
    shippingTermId,
    incoterm,
    incotermLocation,
    supplierShippingCost: input.supplierShippingCost ?? 0,
    companyId: input.companyId
  });

  if (delivery.error) {
    await client.from("purchaseInvoice").delete().eq("id", invoice.data.id);
    return { data: null, error: delivery.error };
  }

  return {
    data: { id: invoice.data.id, invoiceId: invoice.data.invoiceId },
    error: null
  };
}

export async function updatePurchaseInvoice(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    invoiceId?: string;
    supplierId?: string;
    supplierReference?: string | null;
    paymentTermId?: string | null;
    currencyCode?: string;
    locationId?: string;
    invoiceSupplierId?: string | null;
    invoiceSupplierContactId?: string | null;
    invoiceSupplierLocationId?: string | null;
    dateIssued?: string | null;
    dateDue?: string | null;
    datePaid?: string | null;
    exchangeRate?: number;
    exchangeRateUpdatedAt?: string;
    customFields?: NonNullable<Json>;
  },
  /** Write only while the invoice is still a Draft, else refuse. */
  options: { draftOnly?: boolean } = {}
): Promise<{
  data: { id: string } | null;
  error: { code: string; message: string } | null;
}> {
  const { id, ...rest } = input;
  const values = { ...sanitize(rest), updatedAt: datetime.timestamp() };
  if (options.draftOnly) {
    const result = await updateDraftPurchaseInvoiceHeader(client, id, values);
    if (result.error || !result.data?.[0]) {
      return { data: null, error: result.error };
    }
    return { data: { id: result.data[0].id }, error: null };
  }
  const result = await client
    .from("purchaseInvoice")
    .update(values)
    .eq("id", id)
    .select("id")
    .single();

  if (result.error) return { data: null, error: result.error };
  return { data: { id: result.data.id }, error: null };
}

/** @deprecated Use insertPurchaseInvoice for new invoices, updatePurchaseInvoice for existing invoices */
export async function upsertPurchaseInvoice(
  client: SupabaseClient<Database>,
  purchaseInvoice:
    | (Omit<z.infer<typeof purchaseInvoiceValidator>, "id" | "invoiceId"> & {
        invoiceId: string;
        companyId: string;
        companyGroupId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof purchaseInvoiceValidator>, "id" | "invoiceId"> & {
        id: string;
        invoiceId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  // Shipping cost belongs to purchaseInvoiceDelivery, not the invoice row.
  if ("id" in purchaseInvoice) {
    const { supplierShippingCost: _shipping, ...invoiceUpdate } =
      purchaseInvoice;
    return requireAffected(
      client
        .from("purchaseInvoice")
        .update({
          ...sanitize(invoiceUpdate),
          updatedAt: datetime.timestamp()
        })
        .eq("id", purchaseInvoice.id)
        .select("id, invoiceId")
    );
  }

  const [supplierInteraction, supplierPayment, supplierShipping, purchaser] =
    await Promise.all([
      insertSupplierInteraction(
        client,
        purchaseInvoice.companyId,
        purchaseInvoice.supplierId
      ),
      getSupplierPayment(client, purchaseInvoice.supplierId),
      getSupplierShipping(client, purchaseInvoice.supplierId),
      getEmployeeJob(
        client,
        purchaseInvoice.createdBy,
        purchaseInvoice.companyId
      )
    ]);

  if (supplierInteraction.error) return supplierInteraction;
  if (supplierPayment.error) return supplierPayment;
  if (supplierShipping.error) return supplierShipping;

  const { paymentTermId, invoiceSupplierId } = supplierPayment.data;

  const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
    supplierShipping.data;

  if (purchaseInvoice.currencyCode) {
    const rate = await getExchangeRate(
      client,
      purchaseInvoice.companyId,
      purchaseInvoice.currencyCode
    );
    if (rate.error) return rate;
    purchaseInvoice.exchangeRate = rate.data;
    purchaseInvoice.exchangeRateUpdatedAt = new Date().toISOString();
  } else {
    purchaseInvoice.exchangeRate = 1;
    purchaseInvoice.exchangeRateUpdatedAt = new Date().toISOString();
  }

  const locationId =
    purchaseInvoice.locationId ?? purchaser?.data?.locationId ?? null;

  const {
    companyGroupId: _companyGroupId,
    supplierShippingCost: _shipping,
    ...purchaseInvoiceData
  } = purchaseInvoice;

  const invoice = await client
    .from("purchaseInvoice")
    .insert([
      {
        ...purchaseInvoiceData,
        invoiceSupplierId: invoiceSupplierId ?? purchaseInvoice.supplierId,
        supplierInteractionId: supplierInteraction.data?.id,
        currencyCode: purchaseInvoice.currencyCode ?? "USD",
        paymentTermId: purchaseInvoice.paymentTermId ?? paymentTermId
      }
    ])
    .select("id, invoiceId");

  if (invoice.error) return invoice;

  const invoiceId = invoice.data[0].id;

  const delivery = await client.from("purchaseInvoiceDelivery").insert([
    {
      id: invoiceId,
      locationId: locationId,
      shippingMethodId: shippingMethodId,
      shippingTermId: shippingTermId,
      incoterm: incoterm,
      incotermLocation: incotermLocation,
      companyId: purchaseInvoice.companyId
    }
  ]);

  if (delivery.error) {
    await client.from("purchaseInvoice").delete().eq("id", invoiceId);
    return delivery;
  }

  return invoice;
}

/**
 * Updates an invoice's delivery. The row is created with the invoice and
 * shares its id, so there is nothing to insert here.
 */
export type DraftPurchaseInvoiceDeliveryUpdate = z.infer<
  typeof purchaseInvoiceDeliveryValidator
> & {
  companyId: string;
  updatedBy: string;
  customFields?: NonNullable<Json>;
};

/** Updates a Draft purchase invoice's delivery (its shipping cost is part of
 *  the invoice's amount), under the invoice's lock. */
export function updateDraftPurchaseInvoiceDelivery(
  db: Kysely<KyselyDatabase>,
  purchaseInvoiceDelivery: DraftPurchaseInvoiceDeliveryUpdate
) {
  // The company scopes the row; it is never written to it.
  const { companyId, id, ...delivery } = purchaseInvoiceDelivery;
  return writeDraftPurchaseInvoice(
    db,
    { companyId, invoiceId: id },
    async (trx) => {
      const updated = await trx
        .updateTable("purchaseInvoiceDelivery")
        .set({
          ...sanitize(delivery),
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", id)
        .where("companyId", "=", companyId)
        .returning("id")
        .executeTakeFirst();
      if (!updated) {
        throw new NotFoundError({
          message: "Purchase invoice delivery not found"
        });
      }
      return updated;
    }
  );
}

export async function upsertPurchaseInvoiceLine(
  client: SupabaseClient<Database>,
  purchaseInvoiceLine:
    | (Omit<z.infer<typeof purchaseInvoiceLineValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof purchaseInvoiceLineValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  // Only `create-lease-invoices` links a line to a lease payment row, when
  // it bills the row; a caller cannot claim one (the row would stay Pending
  // and be billed again), and an edit keeps the stored link.
  const { leasePaymentId: _leasePaymentId, ...line } = purchaseInvoiceLine;
  if ("id" in line) {
    return client
      .from("purchaseInvoiceLine")
      .update(sanitize(line))
      .eq("id", line.id)
      .select("id")
      .single();
  }

  const existing = await client
    .from("purchaseInvoiceLine")
    .select("sortOrder")
    .eq("invoiceId", line.invoiceId)
    .eq("companyId", line.companyId);

  const maxSortOrder = (existing.data ?? []).reduce(
    (max, row) => Math.max(max, row.sortOrder ?? 0),
    0
  );

  return client
    .from("purchaseInvoiceLine")
    .insert([{ ...line, sortOrder: maxSortOrder + 1 }])
    .select("id")
    .single();
}

/** The refusal of a write to a purchase invoice that is no longer a Draft:
 *  its journal booked what it said then. The routes say the same before they
 *  call. */
export const POSTED_PURCHASE_INVOICE_ERROR =
  "Cannot modify a confirmed purchase invoice.";

type PurchaseInvoiceLineTable = KyselyDatabase["purchaseInvoiceLine"];

export type DraftPurchaseInvoiceLineInsert =
  Insertable<PurchaseInvoiceLineTable> & {
    invoiceId: string;
    companyId: string;
  };

/** Without the generated columns, which the types let no write name. */
export type DraftPurchaseInvoiceLineUpdate = Omit<
  Updateable<PurchaseInvoiceLineTable>,
  | "extendedPrice"
  | "shippingCost"
  | "supplierExtendedPrice"
  | "taxAmount"
  | "totalAmount"
  | "unitPrice"
> & {
  id: string;
  invoiceId: string;
  companyId: string;
};

/**
 * Runs `write` (to the invoice's lines or delivery) in one transaction that
 * holds the purchase invoice's row FOR SHARE, and only while the invoice is a
 * Draft. A post claims the invoice (Draft to Pending) with an UPDATE, which
 * waits for this lock, and reads the lines after its claim: a row written
 * here is in the post, or the write reads the claim and is refused. A status
 * read outside the write's transaction lets a write land after the post has
 * read the invoice, and the journal never books it. FOR SHARE, not FOR KEY
 * SHARE, which an UPDATE of the status does not wait on; two such writes do
 * not wait on each other.
 */
async function writeDraftPurchaseInvoice<T>(
  db: Kysely<KyselyDatabase>,
  invoice: { companyId: string; invoiceId: string },
  write: (trx: Transaction<KyselyDatabase>) => Promise<T>
): Promise<T> {
  return withTransaction(db, async (trx) => {
    const row = await trx
      .selectFrom("purchaseInvoice")
      .select("status")
      .where("id", "=", invoice.invoiceId)
      .where("companyId", "=", invoice.companyId)
      .forShare()
      .executeTakeFirst();
    if (!row)
      throw new NotFoundError({ message: "Purchase invoice not found" });
    if (isPurchaseInvoiceLocked(row.status)) {
      throw new RuleError({ message: POSTED_PURCHASE_INVOICE_ERROR });
    }
    return write(trx);
  });
}

/** Adds a line to a Draft purchase invoice, after its last line. Only
 *  `create-lease-invoices` links a line to a lease payment row, when it bills
 *  the row: a caller cannot claim one, which would stay Pending and be billed
 *  again. */
export function insertDraftPurchaseInvoiceLine(
  db: Kysely<KyselyDatabase>,
  { leasePaymentId: _leasePaymentId, ...line }: DraftPurchaseInvoiceLineInsert
) {
  return writeDraftPurchaseInvoice(db, line, (trx) =>
    trx
      .insertInto("purchaseInvoiceLine")
      .values((eb) => ({
        ...line,
        description: takesItemDescription(line)
          ? eb
              .selectFrom("item")
              .select("name")
              .where("id", "=", line.itemId!)
              .where("companyId", "=", line.companyId)
          : line.description,
        sortOrder: eb
          .selectFrom("purchaseInvoiceLine")
          .select(sql<number>`coalesce(max("sortOrder"), 0) + 1`.as("next"))
          .where("invoiceId", "=", line.invoiceId)
          .where("companyId", "=", line.companyId)
      }))
      .returning("id")
      .executeTakeFirstOrThrow()
  );
}

/** Updates a line of a Draft purchase invoice. The line must be on the
 *  invoice named: the write is conditional on it, so the invoice it locks is
 *  the line's own. A field sent as undefined is cleared; an edit keeps the
 *  stored lease payment link. */
export function updateDraftPurchaseInvoiceLine(
  db: Kysely<KyselyDatabase>,
  {
    id,
    invoiceId,
    companyId,
    leasePaymentId: _leasePaymentId,
    ...fields
  }: DraftPurchaseInvoiceLineUpdate
) {
  return writeDraftPurchaseInvoice(
    db,
    { companyId, invoiceId },
    async (trx) => {
      const updated = await trx
        .updateTable("purchaseInvoiceLine")
        .set({ ...sanitize(fields), updatedAt: datetime.timestamp() })
        .where("id", "=", id)
        .where("invoiceId", "=", invoiceId)
        .where("companyId", "=", companyId)
        .returning("id")
        .executeTakeFirst();
      if (!updated)
        throw new NotFoundError({
          message: "Purchase invoice line not found"
        });
      return updated;
    }
  );
}

/** Gives Comment lines of a Draft purchase invoice their item, as Part
 *  lines, in one statement. */
export function mapDraftPurchaseInvoiceLines(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    invoiceId: string;
    userId: string;
    itemByLine: Map<string, string>;
  }
) {
  const [first, ...rest] = [...args.itemByLine];
  if (!first) return Promise.resolve();
  return writeDraftPurchaseInvoice(db, args, async (trx) => {
    await trx
      .updateTable("purchaseInvoiceLine")
      .set((eb) => {
        let itemId = eb.case().when("id", "=", first[0]).then(first[1]);
        for (const [lineId, lineItemId] of rest) {
          itemId = itemId.when("id", "=", lineId).then(lineItemId);
        }
        return {
          itemId: itemId.end(),
          invoiceLineType: "Part",
          updatedBy: args.userId,
          updatedAt: datetime.timestamp()
        };
      })
      .where("companyId", "=", args.companyId)
      .where("invoiceId", "=", args.invoiceId)
      .where("id", "in", [...args.itemByLine.keys()])
      .execute();
  });
}

export async function updatePurchaseInvoiceLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  invoiceId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "purchaseInvoiceLine",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "invoiceId", id: invoiceId },
    updates
  });
}

/**
 * Inserts a sales invoice with its opportunity and shipment. Sales owns
 * `opportunity`, so pass the system client as `system` once the caller's
 * invoicing permission has passed: the opportunity is written with it,
 * scoped to `input.companyId`.
 */
export async function insertSalesInvoice(
  client: SupabaseClient<Database>,
  input: {
    customerId: string;
    companyId: string;
    companyGroupId: string;
    createdBy: string;
    invoiceId?: string;
    customerReference?: string;
    paymentTermId?: string;
    currencyCode?: string;
    locationId?: string;
    invoiceCustomerId?: string;
    invoiceCustomerContactId?: string;
    invoiceCustomerLocationId?: string;
    dateIssued?: string;
    dateDue?: string;
    exchangeRate?: number;
    exchangeRateUpdatedAt?: string;
    customFields?: NonNullable<Json>;
  },
  system: SupabaseClient<Database> = client
): Promise<{
  data: { id: string; invoiceId: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  let invoiceId: string;
  if (input.invoiceId) {
    invoiceId = input.invoiceId;
  } else {
    const seq = await client.rpc("get_next_sequence", {
      sequence_name: "salesInvoice",
      company_id: input.companyId
    });
    if (seq.error || !seq.data) {
      return {
        data: null,
        error:
          seq.error ??
          ({
            message: "Failed to generate salesInvoice sequence"
          } as import("@supabase/supabase-js").PostgrestError)
      };
    }
    invoiceId = seq.data;
  }

  const [opportunity, customerPayment, customerShipping, salesPerson] =
    await Promise.all([
      system
        .from("opportunity")
        .insert({
          companyId: input.companyId,
          customerId: input.customerId
        })
        .select("id")
        .single(),
      getCustomerPayment(client, input.customerId),
      getCustomerShipping(client, input.customerId),
      getEmployeeJob(client, input.createdBy, input.companyId)
    ]);

  if (opportunity.error) return { data: null, error: opportunity.error };
  if (customerPayment.error)
    return { data: null, error: customerPayment.error };
  if (customerShipping.error)
    return { data: null, error: customerShipping.error };

  const { paymentTermId, invoiceCustomerId } = customerPayment.data;
  const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
    customerShipping.data;

  let exchangeRate = input.exchangeRate;
  let exchangeRateUpdatedAt =
    input.exchangeRateUpdatedAt ?? new Date().toISOString();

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

  const locationId = input.locationId ?? salesPerson?.data?.locationId ?? null;

  const invoice = await client
    .from("salesInvoice")
    .insert({
      invoiceId,
      customerId: input.customerId,
      customerReference: input.customerReference ?? null,
      invoiceCustomerId:
        input.invoiceCustomerId ?? invoiceCustomerId ?? input.customerId,
      invoiceCustomerContactId: input.invoiceCustomerContactId ?? null,
      invoiceCustomerLocationId: input.invoiceCustomerLocationId ?? null,
      opportunityId: opportunity.data?.id,
      currencyCode: input.currencyCode ?? "USD",
      exchangeRate,
      exchangeRateUpdatedAt,
      paymentTermId: input.paymentTermId ?? paymentTermId,
      dateIssued:
        input.dateIssued ??
        datetime
          .today(await getCompanyTimeZone(client, input.companyId))
          .toString(),
      dateDue: input.dateDue ?? null,
      locationId,
      customFields: input.customFields,
      companyId: input.companyId,
      createdBy: input.createdBy,
      updatedBy: input.createdBy
    })
    .select("id, invoiceId")
    .single();

  if (invoice.error) return { data: null, error: invoice.error };

  const delivery = await client.from("salesInvoiceShipment").insert({
    id: invoice.data.id,
    locationId,
    shippingMethodId,
    shippingTermId,
    incoterm,
    incotermLocation,
    companyId: input.companyId,
    createdBy: input.createdBy
  });

  if (delivery.error) {
    await client.from("salesInvoice").delete().eq("id", invoice.data.id);
    return { data: null, error: delivery.error };
  }

  return {
    data: { id: invoice.data.id, invoiceId: invoice.data.invoiceId },
    error: null
  };
}

export async function updateSalesInvoice(
  client: SupabaseClient<Database>,
  input: {
    id: string;
    updatedBy: string;
    invoiceId?: string;
    customerId?: string;
    customerReference?: string | null;
    paymentTermId?: string | null;
    currencyCode?: string;
    locationId?: string;
    invoiceCustomerId?: string | null;
    invoiceCustomerContactId?: string | null;
    invoiceCustomerLocationId?: string | null;
    dateIssued?: string | null;
    dateDue?: string | null;
    exchangeRate?: number;
    exchangeRateUpdatedAt?: string;
    customFields?: NonNullable<Json>;
  }
): Promise<{
  data: { id: string } | null;
  error: import("@supabase/supabase-js").PostgrestError | null;
}> {
  const { id, ...rest } = input;
  const result = await client
    .from("salesInvoice")
    .update({
      ...sanitize(rest),
      updatedAt: datetime.timestamp()
    })
    .eq("id", id)
    .select("id")
    .single();

  if (result.error) return { data: null, error: result.error };
  return { data: { id: result.data.id }, error: null };
}

/** @deprecated Use insertSalesInvoice for new invoices, updateSalesInvoice for existing invoices */
export async function upsertSalesInvoice(
  client: SupabaseClient<Database>,
  salesInvoice:
    | (Omit<z.infer<typeof salesInvoiceValidator>, "id" | "invoiceId"> & {
        invoiceId: string;
        companyId: string;
        companyGroupId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof salesInvoiceValidator>, "id" | "invoiceId"> & {
        id: string;
        invoiceId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("id" in salesInvoice) {
    const { supplierShippingCost: _shipping, ...invoiceUpdate } = salesInvoice;
    return requireAffected(
      client
        .from("salesInvoice")
        .update({
          ...sanitize(invoiceUpdate),
          updatedAt: datetime.timestamp()
        })
        .eq("id", salesInvoice.id)
        .select("id, invoiceId")
    );
  }

  const [opportunity, customerPayment, customerShipping, salesPerson] =
    await Promise.all([
      client
        .from("opportunity")
        .insert([
          {
            companyId: salesInvoice.companyId,
            customerId: salesInvoice.customerId
          }
        ])
        .select("id")
        .single(),
      getCustomerPayment(client, salesInvoice.customerId),
      getCustomerShipping(client, salesInvoice.customerId),
      getEmployeeJob(client, salesInvoice.createdBy, salesInvoice.companyId)
    ]);

  if (opportunity.error) return opportunity;
  if (customerPayment.error) return customerPayment;
  if (customerShipping.error) return customerShipping;

  const { paymentTermId, invoiceCustomerId } = customerPayment.data;
  const { shippingMethodId, shippingTermId, incoterm, incotermLocation } =
    customerShipping.data;

  if (salesInvoice.currencyCode) {
    const rate = await getExchangeRate(
      client,
      salesInvoice.companyId,
      salesInvoice.currencyCode
    );
    if (rate.error) return rate;
    salesInvoice.exchangeRate = rate.data;
    salesInvoice.exchangeRateUpdatedAt = new Date().toISOString();
  } else {
    salesInvoice.exchangeRate = 1;
    salesInvoice.exchangeRateUpdatedAt = new Date().toISOString();
  }

  const locationId =
    salesInvoice.locationId ?? salesPerson?.data?.locationId ?? null;

  const {
    companyGroupId: _companyGroupId,
    supplierShippingCost: _shipping,
    ...salesInvoiceData
  } = salesInvoice;

  const invoice = await client
    .from("salesInvoice")
    .insert([
      {
        ...salesInvoiceData,
        invoiceCustomerId: invoiceCustomerId ?? salesInvoice.customerId,
        opportunityId: opportunity.data?.id,
        currencyCode: salesInvoice.currencyCode ?? "USD",
        paymentTermId: salesInvoice.paymentTermId ?? paymentTermId
      }
    ])
    .select("id, invoiceId");

  if (invoice.error) return invoice;

  const invoiceId = invoice.data[0].id;

  const delivery = await client.from("salesInvoiceShipment").insert([
    {
      id: invoiceId,
      locationId: locationId,
      shippingMethodId: shippingMethodId,
      shippingTermId: shippingTermId,
      incoterm: incoterm,
      incotermLocation: incotermLocation,
      companyId: salesInvoice.companyId,
      createdBy: salesInvoice.createdBy
    }
  ]);

  if (delivery.error) {
    await client.from("salesInvoice").delete().eq("id", invoiceId);
    return delivery;
  }

  return invoice;
}

/**
 * Updates an invoice's shipment. The row is created with the invoice and
 * shares its id, so there is nothing to insert here.
 */
export async function upsertSalesInvoiceShipment(
  client: SupabaseClient<Database>,
  salesInvoiceShipment: Omit<
    z.infer<typeof salesInvoiceShipmentValidator>,
    "shippingCost"
  > & {
    shippingCost?: number;
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  // The company scopes the row; it is never written to it.
  const { companyId, ...shipment } = salesInvoiceShipment;
  return client
    .from("salesInvoiceShipment")
    .update(sanitize(shipment))
    .eq("id", shipment.id)
    .eq("companyId", companyId)
    .select("id")
    .single();
}

/** Not published: `invoicing.salesInvoice.line.create` / `update` also refuse a posted invoice and run the sales rules. */
export async function upsertSalesInvoiceLine(
  client: SupabaseClient<Database>,
  salesInvoiceLine:
    | (Omit<z.infer<typeof salesInvoiceLineValidator>, "id"> & {
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof salesInvoiceLineValidator>, "id"> & {
        id: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
) {
  // salesInvoiceLine has no purchase order columns.
  const {
    purchaseOrderId: _purchaseOrderId,
    purchaseOrderLineId: _purchaseOrderLineId,
    ...line
  } = salesInvoiceLine;

  // Only a Service line has a service period (a Rental line carries its
  // billing period) — every other item type is a physical good, earned when it
  // ships. A cleared DatePicker posts "", which a DATE column rejects, so both
  // collapse to null.
  const hasServicePeriod =
    line.invoiceLineType === "Service" || line.invoiceLineType === "Rental";
  const servicePeriod = {
    serviceStartDate: (hasServicePeriod && line.serviceStartDate) || null,
    serviceEndDate: (hasServicePeriod && line.serviceEndDate) || null
  };

  if ("id" in line) {
    return client
      .from("salesInvoiceLine")
      .update(
        sanitize({
          ...line,
          ...servicePeriod
        })
      )
      .eq("id", line.id)
      .select("id")
      .single();
  }

  const [existing, described] = await Promise.all([
    client
      .from("salesInvoiceLine")
      .select("sortOrder")
      .eq("invoiceId", line.invoiceId)
      .eq("companyId", line.companyId),
    withItemDescription(client, line.companyId, line)
  ]);
  if (described.error) return { data: null, error: described.error };

  const maxSortOrder = (existing.data ?? []).reduce(
    (max, row) => Math.max(max, row.sortOrder ?? 0),
    0
  );

  return client
    .from("salesInvoiceLine")
    .insert([
      { ...described.data, ...servicePeriod, sortOrder: maxSortOrder + 1 }
    ])
    .select("id")
    .single();
}

export async function updateSalesInvoiceLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  invoiceId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "salesInvoiceLine",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "invoiceId", id: invoiceId },
    updates
  });
}

// ======================================================================
// Payments (AR receipts + AP disbursements + applications)
// ======================================================================

export async function getPayment(
  client: SupabaseClient<Database>,
  id: string,
  companyId?: string
) {
  let query = client.from("payment").select("*").eq("id", id);
  if (companyId) query = query.eq("companyId", companyId);
  return query.single();
}

/**
 * Newest first by the sequential paymentId (PAY-yyyy-mm-NNNNNN), matching the
 * sales/purchase invoice lists (invoiceId desc), so the most recently created
 * payment is at the top (paymentDate ties otherwise).
 */
export const PAYMENTS_PAGING: Paging = {
  defaultSorts: [{ column: "paymentId", ascending: false }]
};

export async function getPayments(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    paymentType?: "Receipt" | "Disbursement" | null;
    status?: PaymentStatusType | null;
    customerId?: string | null;
    supplierId?: string | null;
    // Combined counterparty filter (customer OR supplier ids) from the table's
    // "Counterparty" filter, which sources options from both stores.
    counterpartyIds?: string[] | null;
  }
) {
  let query = client
    .from("payment")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("paymentId", `%${args.search}%`);
  }
  if (args.paymentType) {
    query = query.eq("paymentType", args.paymentType);
  }
  if (args.status) {
    query = query.eq("status", args.status);
  }
  if (args.customerId) {
    query = query.eq("customerId", args.customerId);
  }
  if (args.supplierId) {
    query = query.eq("supplierId", args.supplierId);
  }
  if (args.counterpartyIds && args.counterpartyIds.length > 0) {
    // A payment carries either customerId or supplierId; match the selected
    // ids against both columns (customer/supplier id spaces don't overlap).
    const csv = args.counterpartyIds.join(",");
    query = query.or(`customerId.in.(${csv}),supplierId.in.(${csv})`);
  }

  query = setGenericQueryFilters(query, args, PAYMENTS_PAGING);
  return query;
}

export async function getCharge(
  client: SupabaseClient<Database>,
  companyId: string,
  id: string
) {
  return client
    .from("charge")
    .select("*, chargeLine(*)")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

/**
 * Newest first by the sequential chargeId (CHG-yyyy-mm-NNNNNN), mirroring the
 * payments' paymentId desc default.
 */
export const CHARGES_PAGING: Paging = {
  defaultSorts: [{ column: "chargeId", ascending: false }]
};

export async function getCharges(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    type?: ChargeType | null;
    status?: ChargeStatusType | null;
  }
) {
  let query = client
    .from("charge")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(searchFilter(["chargeId", "merchantName"], args.search));
  }
  if (args.type) {
    query = query.eq("type", args.type);
  }
  if (args.status) {
    query = query.eq("status", args.status);
  }

  query = setGenericQueryFilters(query, args, CHARGES_PAGING);
  return query;
}

export async function getReimbursement(
  client: SupabaseClient<Database>,
  companyId: string,
  id: string
) {
  // Embed the generic dimension rows with the lines — the editor and the
  // read-mode badges both need them, and a per-line query would be an N+1.
  return client
    .from("reimbursement")
    .select("*, reimbursementLine(*, reimbursementLineDimension(*))")
    .eq("id", id)
    .eq("companyId", companyId)
    .single();
}

/**
 * Newest first by the sequential reimbursementId (REIMB-yyyy-mm-NNNNNN),
 * mirroring the charges' chargeId desc default.
 */
export const REIMBURSEMENTS_PAGING: Paging = {
  defaultSorts: [{ column: "reimbursementId", ascending: false }]
};

export async function getReimbursements(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    status?: ReimbursementStatusType | null;
    employeeId?: string | null;
  }
) {
  let query = client
    .from("reimbursement")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.or(
      searchFilter(["reimbursementId", "reference"], args.search)
    );
  }
  if (args.status) {
    query = query.eq("status", args.status);
  }
  if (args.employeeId) {
    query = query.eq("employeeId", args.employeeId);
  }

  query = setGenericQueryFilters(query, args, REIMBURSEMENTS_PAGING);
  return query;
}

/**
 * The payments that settle a reimbursement, for its Documents panel. One read
 * of its settlement rows with the payment embedded — a reimbursement is only
 * ever settled by an employee payment, never by a memo — de-duplicated, since
 * one payment can carry several settlement rows.
 */
export async function getReimbursementRelatedItems(
  client: SupabaseClient<Database>,
  companyId: string,
  reimbursementId: string
) {
  type Payment = Pick<
    Database["public"]["Tables"]["payment"]["Row"],
    "id" | "paymentId" | "status" | "paymentDate"
  >;
  const settlements = await fetchAllFromTable<{ payment: Payment | null }>(
    client,
    "invoiceSettlement",
    "payment:payment!invoiceSettlement_paymentId_fkey(id, paymentId, status, paymentDate)",
    (query) =>
      query
        .eq("companyId", companyId)
        .eq("targetReimbursementId", reimbursementId)
        .not("paymentId", "is", null)
        .order("appliedDate")
        .order("id")
  );
  if (settlements.error) {
    logger.error("Failed to get reimbursement settlements", {
      companyId,
      reimbursementId,
      error: settlements.error
    });
  }

  const payments = new Map<string, Payment>();
  for (const settlement of settlements.data ?? []) {
    const payment = settlement.payment;
    if (payment && !payments.has(payment.id)) payments.set(payment.id, payment);
  }

  return { payments: [...payments.values()] };
}

/**
 * Header edit. `.eq("status", "Draft")` is defence in depth alongside the
 * RLS UPDATE policy and the reimbursement_draft_guard trigger — a Posted
 * document is immutable, and a caller that tries gets zero rows rather than
 * a silent partial write. There is deliberately no insert branch: the Ramp
 * sync is the only thing that creates a reimbursement.
 */
export async function updateReimbursement(
  client: SupabaseClient<Database>,
  reimbursement: z.infer<typeof reimbursementUpdateValidator> & {
    companyId: string;
    updatedBy: string;
    customFields?: NonNullable<Json>;
  }
) {
  const { id, companyId, ...update } = reimbursement;
  return client
    .from("reimbursement")
    .update({
      ...sanitize(update),
      updatedAt: datetime.timestamp()
    })
    .eq("id", id)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .select("id, reimbursementId")
    .single();
}

/**
 * Replace every coding line of a Draft reimbursement, transactionally.
 *
 * Kysely BYPASSES RLS, so the parent is re-read `forUpdate()` and its status
 * re-asserted inside the transaction — exactly as replaceInvoiceSettlements
 * does. The reimbursementLine_draft_guard trigger is the final backstop, but
 * it raises a raw 55000; this throws a message the route can flash.
 *
 * Delete-all-then-reinsert rather than a diff: the editor submits the whole
 * line set as one field, so a diff would be more code for the same result.
 */
export async function upsertReimbursementLines(
  db: Kysely<KyselyDatabase>,
  args: {
    reimbursementId: string;
    companyId: string;
    createdBy: string;
    lines: z.infer<typeof reimbursementLineValidator>[];
  }
) {
  return db.transaction().execute(async (trx) => {
    const reimbursement = await trx
      .selectFrom("reimbursement")
      .select(["id", "status"])
      .where("id", "=", args.reimbursementId)
      .where("companyId", "=", args.companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!reimbursement) throw new Error("Reimbursement not found");
    if (reimbursement.status !== "Draft")
      throw new Error(
        "Coding lines can only be edited while the reimbursement is Draft"
      );

    // The reimbursementLineDimension rows need no explicit delete — the line
    // delete cascades them (ON DELETE CASCADE on the line FK), so the replace
    // is one delete and two inserts.
    await trx
      .deleteFrom("reimbursementLine")
      .where("reimbursementId", "=", args.reimbursementId)
      .where("companyId", "=", args.companyId)
      .execute();

    if (args.lines.length === 0) return 0;

    // RETURNING id, so the dimension rows can be bound to the line they
    // belong to without relying on PostgreSQL's unspecified INSERT row
    // order — the same reason post-charge allocates journal line ids up
    // front. Insert order is preserved by `sequence`, but do NOT zip the
    // returned rows by position; key them by `sequence`.
    const inserted = await trx
      .insertInto("reimbursementLine")
      .values(
        args.lines.map((line, index) => ({
          reimbursementId: args.reimbursementId,
          companyId: args.companyId,
          accountId: line.accountId,
          costCenterId: line.costCenterId ?? null,
          projectId: line.projectId ?? null,
          projectElementId: line.projectElementId ?? null,
          description: line.description ?? null,
          amount: line.amount,
          sequence: index,
          createdBy: args.createdBy
        }))
      )
      .returning(["id", "sequence"])
      .execute();

    const idBySequence = new Map(inserted.map((r) => [r.sequence, r.id]));
    const dimensionRows = args.lines.flatMap((line, index) => {
      const lineId = idBySequence.get(index);
      if (!lineId) throw new Error("Failed to map reimbursement line");
      return (line.dimensions ?? []).map((d) => ({
        reimbursementLineId: lineId,
        companyId: args.companyId,
        dimensionId: d.dimensionId,
        valueId: d.valueId
      }));
    });
    if (dimensionRows.length) {
      await trx
        .insertInto("reimbursementLineDimension")
        .values(dimensionRows)
        .execute();
    }

    return args.lines.length;
  });
}

export async function getInvoiceSettlements(
  client: SupabaseClient<Database>,
  companyId: string,
  paymentId: string
) {
  type Settlement = Database["public"]["Tables"]["invoiceSettlement"]["Row"] & {
    salesInvoice: { invoiceId: string } | null;
    purchaseInvoice: { invoiceId: string } | null;
    targetPayment: { paymentId: string } | null;
    targetMemo: { memoId: string } | null;
    targetReimbursement: { reimbursementId: string } | null;
  };
  return fetchAllFromTable<Settlement>(
    client,
    "invoiceSettlement",
    "*, salesInvoice:targetSalesInvoiceId(invoiceId), purchaseInvoice:targetPurchaseInvoiceId(invoiceId), targetMemo:targetMemoId(memoId), targetReimbursement:reimbursement!invoiceSettlement_targetReimbursementId_fkey(reimbursementId), targetPayment:payment!invoiceSettlement_targetPaymentId_fkey(paymentId)",
    (query) =>
      query
        .eq("companyId", companyId)
        .eq("paymentId", paymentId)
        .order("appliedDate", { ascending: true })
        .order("id")
  );
}

/**
 * A settlement against an invoice can be sourced by either a cash payment or a
 * credit/debit memo — both are invoiceSettlement rows. The panel shows them
 * together, so the source is a tagged union.
 */
export type InvoiceSettlementSource =
  | {
      type: "payment";
      id: string;
      readableId: string;
      status: string | null;
      date: string | null;
      currencyCode: string;
    }
  | {
      type: "memo";
      id: string;
      readableId: string;
      status: string | null;
      date: string | null;
      currencyCode: string;
      direction: string;
    };

export type InvoiceSettlementForInvoice = {
  id: string;
  sourceAmount: number | null;
  appliedAmount: number;
  discountAmount: number;
  writeOffAmount: number;
  fxGainLossAmount: number | null;
  targetExchangeRate: number;
  sourceExchangeRate: number | null;
  appliedDate: string;
  source: InvoiceSettlementSource;
  /** Applied by a Draft payment: it takes effect when the payment posts. */
  pending: boolean;
};

/**
 * Posted settlements, and those pending a Draft payment's post, against a specific invoice — BOTH cash payments and applied
 * credit/debit memos. Used by the "Applied" panel on the sales/purchase invoice
 * detail page. Page the embedded parents with their applications so large histories
 * retain every source without oversized ID lookups.
 */
export async function getInvoiceSettlementsForInvoice(
  client: SupabaseClient<Database>,
  companyId: string,
  side: "sales" | "purchase",
  invoiceId: string
): Promise<{
  data: InvoiceSettlementForInvoice[] | null;
  error: unknown;
}> {
  const column =
    side === "sales" ? "targetSalesInvoiceId" : "targetPurchaseInvoiceId";
  const apps = await fetchAllFromTable<InvoiceSettlementRow>(
    client,
    "invoiceSettlement",
    "id, paymentId, memoId, appliedViaPaymentId, sourceAmount, appliedAmount, discountAmount, writeOffAmount, fxGainLossAmount, targetExchangeRate, sourceExchangeRate, appliedDate, payment:payment!invoiceSettlement_paymentId_fkey(id,paymentId,status,paymentDate,currencyCode), memo:memo!invoiceSettlement_memoId_fkey(id,memoId,status,postingDate,memoDate,currencyCode,direction), appliedViaPayment:payment!invoiceSettlement_appliedViaPaymentId_fkey(status)",
    (query) =>
      query
        .eq("companyId", companyId)
        .eq(column, invoiceId)
        .order("appliedDate", { ascending: false })
        .order("id")
  );
  if (apps.error) return { data: null, error: apps.error };
  return { data: invoiceSettlementsBySource(apps.data ?? []), error: null };
}

/** An invoice's settlement row with its source documents embedded. */
export type InvoiceSettlementRow = Pick<
  Database["public"]["Tables"]["invoiceSettlement"]["Row"],
  | "id"
  | "paymentId"
  | "memoId"
  | "appliedViaPaymentId"
  | "sourceAmount"
  | "appliedAmount"
  | "discountAmount"
  | "writeOffAmount"
  | "fxGainLossAmount"
  | "targetExchangeRate"
  | "sourceExchangeRate"
  | "appliedDate"
> & {
  payment: Pick<
    Database["public"]["Tables"]["payment"]["Row"],
    "id" | "paymentId" | "status" | "paymentDate" | "currencyCode"
  > | null;
  memo: Pick<
    Database["public"]["Tables"]["memo"]["Row"],
    | "id"
    | "memoId"
    | "status"
    | "postingDate"
    | "memoDate"
    | "currencyCode"
    | "direction"
  > | null;
  appliedViaPayment: { status: string | null } | null;
};

/**
 * The settlements that took effect, or wait on a Draft payment's post, one
 * row per source, date and pending state: a source's allocations add up, so
 * the panel shows each payment or memo once.
 */
export function invoiceSettlementsBySource(
  apps: InvoiceSettlementRow[]
): InvoiceSettlementForInvoice[] {
  const merged: InvoiceSettlementForInvoice[] = [];
  for (const a of apps) {
    const effectiveness = {
      paymentId: a.paymentId,
      memoId: a.memoId,
      appliedViaPaymentId: a.appliedViaPaymentId,
      paymentStatus: a.payment?.status ?? null,
      memoStatus: a.memo?.status ?? null,
      viaStatus: a.appliedViaPayment?.status ?? null
    };
    const pending = isPendingSettlement(effectiveness);
    if (!pending && !isEffectiveSettlement(effectiveness)) continue;
    let source: InvoiceSettlementSource | null = null;
    if (a.paymentId && a.payment) {
      const p = a.payment;
      source = {
        type: "payment",
        id: p.id,
        readableId: p.paymentId,
        status: p.status,
        date: p.paymentDate,
        currencyCode: p.currencyCode
      };
    } else if (a.memoId && a.memo) {
      const m = a.memo;
      source = {
        type: "memo",
        id: m.id,
        readableId: m.memoId,
        status: m.status,
        date: m.postingDate ?? m.memoDate,
        currencyCode: m.currencyCode,
        direction: m.direction
      };
    }
    if (!source) continue;
    merged.push({
      id: a.id,
      sourceAmount: a.sourceAmount,
      appliedAmount: Number(a.appliedAmount),
      discountAmount: Number(a.discountAmount),
      writeOffAmount: Number(a.writeOffAmount),
      fxGainLossAmount:
        a.fxGainLossAmount == null ? null : Number(a.fxGainLossAmount),
      targetExchangeRate: Number(a.targetExchangeRate),
      sourceExchangeRate: Number(a.sourceExchangeRate),
      appliedDate: a.appliedDate,
      source,
      pending
    });
  }

  const bySource = new Map<string, InvoiceSettlementForInvoice>();
  for (const row of merged) {
    const key = `${row.source.type}:${row.source.id}:${row.appliedDate}:${row.pending}`;
    const previous = bySource.get(key);
    if (!previous) {
      bySource.set(key, { ...row });
      continue;
    }
    previous.appliedAmount = round(previous.appliedAmount + row.appliedAmount);
    previous.discountAmount = round(
      previous.discountAmount + row.discountAmount
    );
    previous.writeOffAmount = round(
      previous.writeOffAmount + row.writeOffAmount
    );
    previous.sourceAmount =
      previous.sourceAmount == null || row.sourceAmount == null
        ? null
        : round(previous.sourceAmount + row.sourceAmount);
    previous.fxGainLossAmount = round(
      Number(previous.fxGainLossAmount ?? 0) + Number(row.fxGainLossAmount ?? 0)
    );
    if (previous.sourceExchangeRate !== row.sourceExchangeRate)
      previous.sourceExchangeRate = null;
  }
  return [...bySource.values()];
}

/**
 * Where a posted credit/debit memo's balance went — the documents it has been
 * applied to. The reverse of the invoice "Payments" panel: drives the "Applied To"
 * card on the memo detail page so you can see at a glance which invoices a memo
 * settled without opening each one. Target is a tagged union (sales/purchase
 * invoice, another memo when refunding a balance-increasing memo, or a
 * reimbursement — the fourth settlement target column, kept here so the union
 * stays total even though nothing writes a memo-sourced reimbursement
 * settlement today).
 */
export type MemoApplication = {
  id: string;
  appliedAmount: number;
  appliedDate: string;
  target:
    | { type: "salesInvoice"; id: string; readableId: string }
    | { type: "purchaseInvoice"; id: string; readableId: string }
    | { type: "memo"; id: string; readableId: string }
    | { type: "reimbursement"; id: string; readableId: string };
};

export async function getMemoApplications(
  client: SupabaseClient<Database>,
  companyId: string,
  memoId: string
): Promise<{ data: MemoApplication[] | null; error: unknown }> {
  // Embed the target documents' human-readable ids so the card can link out.
  //
  // Read through `fetchAllFromTable` rather than `client.from(...).select(...)`
  // for the same reason `getInvoiceSettlements` does: its `selectColumns` is a
  // plain `string`, so PostgREST's select-string type parser never runs. With
  // four embeds the inline literal form trips TS2589 ("Type instantiation is
  // excessively deep"). Paging is a free bonus — a heavily applied memo can
  // exceed PostgREST's 1000-row cap.
  const settlements = await fetchAllFromTable<MemoSettlementRow>(
    client,
    "invoiceSettlement",
    "id, appliedAmount, appliedDate, appliedViaPaymentId, targetSalesInvoiceId, targetPurchaseInvoiceId, targetMemoId, targetReimbursementId, salesInvoice:targetSalesInvoiceId(invoiceId), purchaseInvoice:targetPurchaseInvoiceId(invoiceId), targetMemo:targetMemoId(memoId), targetReimbursement:reimbursement!invoiceSettlement_targetReimbursementId_fkey(reimbursementId)",
    (query) =>
      query
        // `memoId` is a bare xid from the URL, so the tenant filter is what
        // decides which company's history a caller can read — exactly as
        // getInvoiceSettlements / getInvoiceSettlementsForInvoice do it. RLS is
        // the backstop, not the gate: it admits every company the caller is an
        // employee of, so without this a multi-company user's memo page would
        // happily render another company's applications.
        .eq("companyId", companyId)
        .eq("memoId", memoId)
        .order("appliedDate", { ascending: false })
        .order("id")
  );

  if (settlements.error) return { data: null, error: settlements.error };
  if (!settlements.data || settlements.data.length === 0)
    return { data: [], error: null };

  // A credit applied through a payment only takes effect once that payment is
  // Posted (mirrors getInvoiceSettlementsForInvoice and the balance views).
  const viaPaymentIds = settlements.data
    .map((s) => s.appliedViaPaymentId)
    .filter((id): id is string => Boolean(id));
  const postedViaPayments =
    viaPaymentIds.length > 0
      ? await client
          .from("payment")
          .select("id")
          .eq("companyId", companyId)
          .in("id", viaPaymentIds)
          .eq("status", "Posted")
      : { data: [] as { id: string }[], error: null };
  if (postedViaPayments.error)
    return { data: null, error: postedViaPayments.error };
  const postedViaSet = new Set(
    ((postedViaPayments.data ?? []) as { id: string }[]).map((p) => p.id)
  );
  return {
    data: memoApplicationsFrom(settlements.data, postedViaSet),
    error: null
  };
}

/** A memo's settlement row with its target documents embedded. */
export type MemoSettlementRow = Pick<
  Database["public"]["Tables"]["invoiceSettlement"]["Row"],
  | "id"
  | "appliedAmount"
  | "appliedDate"
  | "appliedViaPaymentId"
  | "targetSalesInvoiceId"
  | "targetPurchaseInvoiceId"
  | "targetMemoId"
  | "targetReimbursementId"
> & {
  salesInvoice: { invoiceId: string } | null;
  purchaseInvoice: { invoiceId: string } | null;
  targetMemo: { memoId: string } | null;
  targetReimbursement: { reimbursementId: string } | null;
};

/** Where a memo's settlements went: what each one settled, by its kind. */
export function memoApplicationsFrom(
  settlements: MemoSettlementRow[],
  postedViaPayments: ReadonlySet<string>
): MemoApplication[] {
  const rows: MemoApplication[] = [];
  for (const s of settlements) {
    // Staged on a Draft payment — not applied yet, so omit it.
    if (s.appliedViaPaymentId && !postedViaPayments.has(s.appliedViaPaymentId))
      continue;

    let target: MemoApplication["target"] | null = null;
    if (s.targetSalesInvoiceId) {
      target = {
        type: "salesInvoice",
        id: s.targetSalesInvoiceId,
        readableId: s.salesInvoice?.invoiceId ?? s.targetSalesInvoiceId
      };
    } else if (s.targetPurchaseInvoiceId) {
      target = {
        type: "purchaseInvoice",
        id: s.targetPurchaseInvoiceId,
        readableId: s.purchaseInvoice?.invoiceId ?? s.targetPurchaseInvoiceId
      };
    } else if (s.targetMemoId) {
      target = {
        type: "memo",
        id: s.targetMemoId,
        readableId: s.targetMemo?.memoId ?? s.targetMemoId
      };
    } else if (s.targetReimbursementId) {
      target = {
        type: "reimbursement",
        id: s.targetReimbursementId,
        readableId:
          s.targetReimbursement?.reimbursementId ?? s.targetReimbursementId
      };
    }
    if (!target) continue;

    rows.push({
      id: s.id,
      appliedAmount: Number(s.appliedAmount),
      appliedDate: s.appliedDate,
      target
    });
  }
  return rows;
}

/**
 * The documents around a payment or memo, for its Documents panel: the
 * statuses of what it settles, the credits a payment draws (memo settlements
 * applied through it) and what those settle, its posting journal, and a
 * memo's return order. One query per table; ids the caller does not pass are
 * not queried.
 */
export async function getSettlementRelatedItems(
  client: SupabaseClient<Database>,
  companyId: string,
  args: {
    journalId: string | null;
    targets: {
      targetPaymentId?: string | null;
      targetSalesInvoiceId: string | null;
      targetPurchaseInvoiceId: string | null;
      targetMemoId: string | null;
      targetReimbursementId: string | null;
    }[];
    appliedViaPaymentId?: string;
    // The payment is still Draft: credits applied through it are only staged,
    // so what they target is not settled yet (as in getMemoApplications).
    appliedViaPaymentStaged?: boolean;
    salesReturnOrderId?: string | null;
    purchaseReturnOrderId?: string | null;
    /** A rental early-return credit memo's agreement. */
    rentalAgreementId?: string | null;
  }
) {
  const viaPayment = args.appliedViaPaymentId
    ? await client
        .from("invoiceSettlement")
        .select(
          "memoId, targetSalesInvoiceId, targetPurchaseInvoiceId, targetMemoId, targetReimbursementId, targetPaymentId"
        )
        .eq("companyId", companyId)
        .eq("appliedViaPaymentId", args.appliedViaPaymentId)
    : null;
  if (viaPayment?.error) {
    logger.error("Failed to get credits applied via payment", {
      companyId,
      paymentId: args.appliedViaPaymentId,
      error: viaPayment.error
    });
  }
  const viaRows = viaPayment?.data ?? [];
  const targets = args.appliedViaPaymentStaged
    ? args.targets
    : [...args.targets, ...viaRows];

  const unique = (ids: (string | null | undefined)[]) => [
    ...new Set(ids.filter((id): id is string => Boolean(id)))
  ];
  const salesInvoiceIds = unique(targets.map((t) => t.targetSalesInvoiceId));
  const purchaseInvoiceIds = unique(
    targets.map((t) => t.targetPurchaseInvoiceId)
  );
  const creditIds = unique(viaRows.map((row) => row.memoId));
  const memoIds = unique([...targets.map((t) => t.targetMemoId), ...creditIds]);
  const paymentIds = unique(targets.map((t) => t.targetPaymentId));
  const reimbursementIds = unique(targets.map((t) => t.targetReimbursementId));

  const [
    journal,
    salesInvoices,
    purchaseInvoices,
    memos,
    reimbursements,
    payments,
    salesReturnOrder,
    purchaseReturnOrder,
    rentalAgreement
  ] = await Promise.all([
    args.journalId
      ? client
          .from("journal")
          .select("id, journalEntryId, status")
          .eq("id", args.journalId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    salesInvoiceIds.length > 0
      ? client
          .from("salesInvoices")
          .select("id, invoiceId, status")
          .in("id", salesInvoiceIds)
          .eq("companyId", companyId)
          .order("invoiceId")
      : null,
    purchaseInvoiceIds.length > 0
      ? client
          .from("purchaseInvoices")
          .select("id, invoiceId, status")
          .in("id", purchaseInvoiceIds)
          .eq("companyId", companyId)
          .order("invoiceId")
      : null,
    memoIds.length > 0
      ? client
          .from("memo")
          .select("id, memoId, status")
          .in("id", memoIds)
          .eq("companyId", companyId)
          .order("memoId")
      : null,
    reimbursementIds.length > 0
      ? client
          .from("reimbursement")
          .select("id, reimbursementId, status")
          .in("id", reimbursementIds)
          .eq("companyId", companyId)
          .order("reimbursementId")
      : null,
    paymentIds.length > 0
      ? client
          .from("payment")
          .select("id, paymentId, status")
          .in("id", paymentIds)
          .eq("companyId", companyId)
          .order("paymentId")
      : null,
    args.salesReturnOrderId
      ? client
          .from("salesReturnOrder")
          .select("id, salesReturnOrderId, status")
          .eq("id", args.salesReturnOrderId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    args.purchaseReturnOrderId
      ? client
          .from("purchaseReturnOrder")
          .select("id, purchaseReturnOrderId, status")
          .eq("id", args.purchaseReturnOrderId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null,
    args.rentalAgreementId
      ? client
          .from("rentalAgreement")
          .select("id, rentalAgreementId, status")
          .eq("id", args.rentalAgreementId)
          .eq("companyId", companyId)
          .maybeSingle()
      : null
  ]);

  const failures = {
    journal,
    salesInvoices,
    purchaseInvoices,
    memos,
    reimbursements,
    payments,
    salesReturnOrder,
    purchaseReturnOrder,
    rentalAgreement
  };
  for (const [read, result] of Object.entries(failures)) {
    if (result?.error) {
      logger.error("Failed to get settlement related {read}", {
        read,
        companyId,
        error: result.error
      });
    }
  }

  const credits = new Set(creditIds);
  const allMemos = memos?.data ?? [];
  return {
    journal: journal?.data ?? null,
    salesInvoices: salesInvoices?.data ?? [],
    purchaseInvoices: purchaseInvoices?.data ?? [],
    memos: allMemos.filter((memo) => !credits.has(memo.id)),
    credits: allMemos.filter((memo) => credits.has(memo.id)),
    reimbursements: reimbursements?.data ?? [],
    payments: payments?.data ?? [],
    salesReturnOrder: salesReturnOrder?.data ?? null,
    purchaseReturnOrder: purchaseReturnOrder?.data ?? null,
    rentalAgreement: rentalAgreement?.data ?? null
  };
}

/**
 * Open sales invoices for a customer (active status and a positive
 * balance). Drives the apply table on the AR payment detail.
 */
export async function getOpenSalesInvoicesForCustomer(
  client: SupabaseClient<Database>,
  companyId: string,
  customerId: string,
  currencyCode?: string
) {
  return getOpenInvoicesForParty(
    client,
    companyId,
    true,
    customerId,
    currencyCode
  );
}
export async function getOpenPurchaseInvoicesForSupplier(
  client: SupabaseClient<Database>,
  companyId: string,
  supplierId: string,
  currencyCode?: string
) {
  return getOpenInvoicesForParty(
    client,
    companyId,
    false,
    supplierId,
    currencyCode
  );
}

async function getOpenInvoicesForParty(
  client: SupabaseClient<Database>,
  companyId: string,
  isAR: boolean,
  partyId: string,
  currencyCode?: string
) {
  type OpenInvoiceRow = Pick<
    Database["public"]["Views"]["salesInvoices" | "purchaseInvoices"]["Row"],
    | "id"
    | "invoiceId"
    // dateIssued + paymentTermId drive the early-payment discount window when a
    // payment is seeded from these invoices.
    | "dateIssued"
    | "dateDue"
    | "paymentTermId"
    | "currencyCode"
    | "exchangeRate"
    | "totalAmount"
    | "balance"
    | "status"
  >;
  type SettlementRow = SettlementBalanceRow & {
    paymentId: string | null;
    memoId: string | null;
    appliedViaPaymentId: string | null;
    payment: { status: string } | null;
    memo: { status: string } | null;
    appliedViaPayment: { status: string } | null;
  };
  type ControlRow = Pick<
    Database["public"]["Tables"]["journalLine"]["Row"],
    "documentId" | "amount"
  >;
  type DocumentLineRow = Pick<
    Database["public"]["Tables"]["salesInvoiceLine"]["Row"],
    "invoiceId" | "rentalAgreementId" | "salesOrderId" | "customerContractId"
  >;
  type PurchaseLineRow = {
    invoiceId: string;
    purchaseOrderId: string | null;
    purchaseOrderLine: { purchaseOrderId: string; companyId: string } | null;
  };
  type ContractInvoiceRow = { id: string; customerContractId: string | null };
  const [invoices, company] = await Promise.all([
    fetchAllFromTable<OpenInvoiceRow>(
      client,
      isAR ? "salesInvoices" : "purchaseInvoices",
      "id, invoiceId, dateIssued, dateDue, paymentTermId, currencyCode, exchangeRate, totalAmount, balance, status",
      (query) => {
        query = query
          .eq("companyId", companyId)
          .in(
            "status",
            isAR
              ? ["Submitted", "Partially Paid", "Overdue"]
              : ["Open", "Partially Paid", "Overdue"]
          )
          .eq(isAR ? "customerId" : "supplierId", partyId);
        if (currencyCode) query = query.eq("currencyCode", currencyCode);
        return query.order("dateDue", { ascending: true }).order("id");
      }
    ),
    client.from("company").select("companyGroupId").eq("id", companyId).single()
  ]);
  if (invoices.error) return { data: null, error: invoices.error };
  if (company.error || !company.data?.companyGroupId)
    return {
      data: null,
      error: { message: "Company currency configuration is missing" }
    };
  const currencies = await client
    .from("currency")
    .select("code, decimalPlaces")
    .eq("companyGroupId", company.data.companyGroupId);
  if (currencies.error) return { data: null, error: currencies.error };
  const ids = invoices.data.map((i) => i.id!);
  const settlements: SettlementRow[] = [];
  const controls: ControlRow[] = [];
  const documentLines: DocumentLineRow[] = [];
  const purchaseLines: PurchaseLineRow[] = [];
  const contractInvoices: ContractInvoiceRow[] = [];
  // Bound filter URLs as well as response pages. A single invoice can itself
  // have more than one response page of control lines or settlements.
  for (const batch of chunkArray(ids, 100)) {
    const [
      batchSettlements,
      batchControls,
      batchDocumentLines,
      batchContractInvoices,
      batchPurchaseLines
    ] = await Promise.all([
      fetchAllFromTable<SettlementRow>(
        client,
        "invoiceSettlement",
        "paymentId, memoId, targetSalesInvoiceId, targetPurchaseInvoiceId, sourceAmount, appliedAmount, discountAmount, writeOffAmount, appliedViaPaymentId, payment:payment!invoiceSettlement_paymentId_fkey(status), memo:memo!invoiceSettlement_memoId_fkey(status), appliedViaPayment:payment!invoiceSettlement_appliedViaPaymentId_fkey(status)",
        (query) =>
          query
            .eq("companyId", companyId)
            .in(
              isAR ? "targetSalesInvoiceId" : "targetPurchaseInvoiceId",
              batch
            )
            .order("id")
      ),
      fetchAllFromTable<ControlRow>(
        client,
        "journalLine",
        "documentId, amount, journal:journalId!inner(status,sourceType,companyId)",
        (query) =>
          query
            .eq("companyId", companyId)
            .eq("journal.companyId", companyId)
            .eq("journal.status", "Posted")
            .eq(
              "journal.sourceType",
              isAR ? "Sales Invoice" : "Purchase Invoice"
            )
            .eq("documentType", "Invoice")
            .in(
              "description",
              isAR
                ? RECEIVABLE_POSTING_DESCRIPTIONS
                : PAYABLE_POSTING_DESCRIPTIONS
            )
            .in("documentId", batch)
            .order("id")
      ),
      // The documents each invoice bills: a customer deposit funds only an
      // invoice of its own rental agreement, sales order or contract.
      isAR
        ? fetchAllFromTable<DocumentLineRow>(
            client,
            "salesInvoiceLine",
            "invoiceId, rentalAgreementId, salesOrderId, customerContractId",
            (query) =>
              query
                .eq("companyId", companyId)
                .in("invoiceId", batch)
                .or(
                  "rentalAgreementId.not.is.null,salesOrderId.not.is.null,customerContractId.not.is.null"
                )
                .order("id")
          )
        : { data: [] as DocumentLineRow[], error: null },
      isAR
        ? fetchAllFromTable<ContractInvoiceRow>(
            client,
            "salesInvoice",
            "id, customerContractId",
            (query) =>
              query
                .eq("companyId", companyId)
                .in("id", batch)
                .or("customerContractId.not.is.null")
                .order("id")
          )
        : { data: [] as ContractInvoiceRow[], error: null },
      // The purchase orders each purchase invoice bills: a supplier prepayment
      // funds only an invoice of its own order.
      isAR
        ? { data: [] as PurchaseLineRow[], error: null }
        : fetchAllFromTable<PurchaseLineRow>(
            client,
            "purchaseInvoiceLine",
            "invoiceId, purchaseOrderId, purchaseOrderLine:purchaseOrderLineId(purchaseOrderId, companyId)",
            (query) =>
              query
                .eq("companyId", companyId)
                .in("invoiceId", batch)
                .or(
                  "purchaseOrderId.not.is.null,purchaseOrderLineId.not.is.null"
                )
                .order("id")
          )
    ]);
    const error =
      batchSettlements.error ??
      batchControls.error ??
      batchDocumentLines.error ??
      batchContractInvoices.error ??
      batchPurchaseLines.error;
    if (error) return { data: null, error };
    settlements.push(...(batchSettlements.data ?? []));
    controls.push(...(batchControls.data ?? []));
    documentLines.push(...(batchDocumentLines.data ?? []));
    contractInvoices.push(...(batchContractInvoices.data ?? []));
    purchaseLines.push(...(batchPurchaseLines.data ?? []));
  }
  // A delivery invoice of a contract's own sales order bills the contract.
  const lineOrderIds = [
    ...new Set(documentLines.map((line) => line.salesOrderId))
  ].filter((id): id is string => Boolean(id));
  const contractsByOrder = new Map<string, string[]>();
  for (const batch of chunkArray(lineOrderIds, 100)) {
    const contracts = await client
      .from("customerContract")
      .select("id, salesOrderId")
      .eq("companyId", companyId)
      .in("salesOrderId", batch);
    if (contracts.error) return { data: null, error: contracts.error };
    for (const contract of contracts.data ?? []) {
      if (!contract.salesOrderId) continue;
      const list = contractsByOrder.get(contract.salesOrderId) ?? [];
      list.push(contract.id);
      contractsByOrder.set(contract.salesOrderId, list);
    }
  }
  const documentsByInvoice = new Map<
    string,
    {
      rentalAgreementIds: string[];
      salesOrderIds: string[];
      customerContractIds: string[];
      purchaseOrderIds: string[];
    }
  >();
  const documentsOf = (invoiceId: string) => {
    const documents = documentsByInvoice.get(invoiceId) ?? {
      rentalAgreementIds: [],
      salesOrderIds: [],
      customerContractIds: [],
      purchaseOrderIds: []
    };
    documentsByInvoice.set(invoiceId, documents);
    return documents;
  };
  for (const line of purchaseLines) {
    const documents = documentsOf(line.invoiceId);
    const purchaseOrderId =
      line.purchaseOrderId ??
      (line.purchaseOrderLine?.companyId === companyId
        ? line.purchaseOrderLine.purchaseOrderId
        : null);
    if (
      purchaseOrderId &&
      !documents.purchaseOrderIds.includes(purchaseOrderId)
    )
      documents.purchaseOrderIds.push(purchaseOrderId);
  }
  const addContract = (invoiceId: string, contractId: string | null) => {
    if (!contractId) return;
    const documents = documentsOf(invoiceId);
    if (!documents.customerContractIds.includes(contractId))
      documents.customerContractIds.push(contractId);
  };
  for (const invoice of contractInvoices)
    addContract(invoice.id, invoice.customerContractId);
  for (const line of documentLines) {
    addContract(line.invoiceId, line.customerContractId);
    for (const contractId of contractsByOrder.get(line.salesOrderId ?? "") ??
      [])
      addContract(line.invoiceId, contractId);
    const documents = documentsOf(line.invoiceId);
    if (
      line.rentalAgreementId &&
      !documents.rentalAgreementIds.includes(line.rentalAgreementId)
    )
      documents.rentalAgreementIds.push(line.rentalAgreementId);
    if (
      line.salesOrderId &&
      !documents.salesOrderIds.includes(line.salesOrderId)
    )
      documents.salesOrderIds.push(line.salesOrderId);
    documentsByInvoice.set(line.invoiceId, documents);
  }
  try {
    const decimals = new Map(
      (currencies.data ?? []).map((c) => [c.code, c.decimalPlaces])
    );
    if (currencyCode) requireCurrencyDecimals(decimals, currencyCode);
    const effective = settlements.filter((s) =>
      isEffectiveSettlement({
        paymentId: s.paymentId,
        memoId: s.memoId,
        appliedViaPaymentId: s.appliedViaPaymentId,
        paymentStatus: s.payment?.status ?? null,
        memoStatus: s.memo?.status ?? null,
        viaStatus: s.appliedViaPayment?.status ?? null
      })
    );
    const controlAmounts = new Map<string, number>();
    for (const line of controls)
      if (line.documentId)
        controlAmounts.set(
          line.documentId,
          (controlAmounts.get(line.documentId) ?? 0) + Number(line.amount)
        );
    return {
      data: (invoices.data ?? [])
        .map((i) => {
          if (!i.id || !i.currencyCode)
            throw new Error("Invoice currency or identity is missing");
          const remaining = invoiceRemainingAmounts(
            i,
            effective,
            controlAmounts,
            requireCurrencyDecimals(decimals, i.currencyCode!),
            isAR
          );
          return {
            ...i,
            id: i.id,
            currencyCode: i.currencyCode,
            balance: remaining.remainingBase,
            remainingDocument: remaining.remainingDocument,
            rentalAgreementIds:
              documentsByInvoice.get(i.id)?.rentalAgreementIds ?? [],
            salesOrderIds: documentsByInvoice.get(i.id)?.salesOrderIds ?? [],
            customerContractIds:
              documentsByInvoice.get(i.id)?.customerContractIds ?? [],
            purchaseOrderIds:
              documentsByInvoice.get(i.id)?.purchaseOrderIds ?? []
          };
        })
        .filter((i) => i.remainingDocument > 0),
      error: null
    };
  } catch (error) {
    return {
      data: null,
      error: {
        message:
          error instanceof Error
            ? error.message
            : "Unable to load invoice balances"
      }
    };
  }
}

/**
 * Posted reimbursements an employee is still owed money on — the apply table's
 * target list when a payment's payee is an employee, and the source of the
 * balance the Pay expense modal defaults to.
 *
 * The supabase-client counterpart of `loadTransactionReimbursements`: same
 * arithmetic (`invoiceRemainingAmounts` with `isReimbursement`), same control
 * lookup, but a read rather than a `FOR UPDATE` lock — the transactional
 * version stays the authority, this one only decides what to offer.
 *
 * `reimbursement.amount` is DOCUMENT currency (there is no base-currency total
 * column), so it is converted once here; `invoiceRemainingAmounts` wants a base
 * total and converts back itself.
 */
export async function getOpenReimbursementsForEmployee(
  client: SupabaseClient<Database>,
  companyId: string,
  employeeId: string,
  currencyCode?: string
): Promise<{
  data:
    | {
        id: string;
        reimbursementId: string;
        reimbursementDate: string;
        currencyCode: string;
        exchangeRate: number;
        totalAmount: number;
        balance: number;
        remainingDocument: number;
      }[]
    | null;
  error: unknown;
}> {
  type ReimbursementRow = Pick<
    Database["public"]["Tables"]["reimbursement"]["Row"],
    | "id"
    | "reimbursementId"
    | "reimbursementDate"
    | "currencyCode"
    | "exchangeRate"
    | "amount"
  >;
  type SettlementRow = SettlementBalanceRow & {
    paymentId: string | null;
    memoId: string | null;
    appliedViaPaymentId: string | null;
    payment: { status: string } | null;
  };
  type ControlRow = Pick<
    Database["public"]["Tables"]["journalLine"]["Row"],
    "documentId" | "amount"
  >;
  const [reimbursements, company] = await Promise.all([
    fetchAllFromTable<ReimbursementRow>(
      client,
      "reimbursement",
      "id, reimbursementId, reimbursementDate, currencyCode, exchangeRate, amount",
      (query) => {
        query = query
          .eq("companyId", companyId)
          .eq("employeeId", employeeId)
          // Only a Posted reimbursement has a booked payable to settle.
          .eq("status", "Posted");
        if (currencyCode) query = query.eq("currencyCode", currencyCode);
        return query
          .order("reimbursementDate", { ascending: true })
          .order("id");
      }
    ),
    client.from("company").select("companyGroupId").eq("id", companyId).single()
  ]);
  if (reimbursements.error) return { data: null, error: reimbursements.error };
  if (company.error || !company.data?.companyGroupId)
    return {
      data: null,
      error: { message: "Company currency configuration is missing" }
    };
  if (!reimbursements.data.length) return { data: [], error: null };
  const currencies = await client
    .from("currency")
    .select("code, decimalPlaces")
    .eq("companyGroupId", company.data.companyGroupId);
  if (currencies.error) return { data: null, error: currencies.error };
  const ids = reimbursements.data.map((r) => r.id);
  const settlements: SettlementRow[] = [];
  const controls: ControlRow[] = [];
  // Bound the filter URL as well as the response pages, exactly as the invoice
  // reader does — one reimbursement can own more than a page of either.
  for (const batch of chunkArray(ids, 100)) {
    const [batchSettlements, batchControls] = await Promise.all([
      fetchAllFromTable<SettlementRow>(
        client,
        "invoiceSettlement",
        "paymentId, memoId, targetSalesInvoiceId, targetPurchaseInvoiceId, targetReimbursementId, sourceAmount, appliedAmount, discountAmount, writeOffAmount, appliedViaPaymentId, payment:payment!invoiceSettlement_paymentId_fkey(status)",
        (query) =>
          query
            .eq("companyId", companyId)
            .in("targetReimbursementId", batch)
            .order("id")
      ),
      fetchAllFromTable<ControlRow>(
        client,
        "journalLine",
        "documentId, amount, journal:journalId!inner(status,sourceType,companyId)",
        (query) =>
          query
            .eq("companyId", companyId)
            .eq("journal.companyId", companyId)
            .eq("journal.status", "Posted")
            .eq("journal.sourceType", "Reimbursement")
            .eq("documentType", "Reimbursement")
            .eq("description", REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION)
            .in("documentId", batch)
            .order("id")
      )
    ]);
    const error = batchSettlements.error ?? batchControls.error;
    if (error) return { data: null, error };
    settlements.push(...(batchSettlements.data ?? []));
    controls.push(...(batchControls.data ?? []));
  }
  try {
    const decimals = new Map(
      (currencies.data ?? []).map((c) => [c.code, c.decimalPlaces])
    );
    // A reimbursement is never settled by a memo, so a Posted payment is the
    // only source that can have taken effect.
    const effective = settlements.filter((s) =>
      isEffectiveSettlement({
        paymentId: s.paymentId,
        memoId: s.memoId,
        appliedViaPaymentId: s.appliedViaPaymentId,
        paymentStatus: s.payment?.status ?? null,
        memoStatus: null,
        viaStatus: null
      })
    );
    const controlAmounts = new Map<string, number>();
    for (const line of controls)
      if (line.documentId)
        controlAmounts.set(
          line.documentId,
          (controlAmounts.get(line.documentId) ?? 0) + Number(line.amount)
        );
    return {
      data: reimbursements.data
        .map((r) => {
          const rate = Number(r.exchangeRate);
          const totalAmount = toBaseAmount(Number(r.amount), rate);
          const remaining = invoiceRemainingAmounts(
            { id: r.id, totalAmount, exchangeRate: rate },
            effective,
            controlAmounts,
            requireCurrencyDecimals(decimals, r.currencyCode),
            false,
            true
          );
          return {
            id: r.id,
            reimbursementId: r.reimbursementId,
            reimbursementDate: r.reimbursementDate,
            currencyCode: r.currencyCode,
            exchangeRate: rate,
            totalAmount,
            balance: remaining.remainingBase,
            remainingDocument: remaining.remainingDocument
          };
        })
        .filter((r) => r.remainingDocument > 0),
      error: null
    };
  } catch (error) {
    return {
      data: null,
      error: {
        message:
          error instanceof Error
            ? error.message
            : "Unable to load reimbursement balances"
      }
    };
  }
}

type PaymentPartyOf =
  | { paymentType: "Receipt"; customerId: string }
  | { paymentType: "Disbursement"; supplierId: string };

function requireCurrencyDecimals(
  decimals: Map<string, number>,
  code: string
): number {
  const value = decimals.get(code);
  if (value == null || !Number.isInteger(value) || value < 0) {
    throw new Error(`Currency ${code} requires configured decimal places`);
  }
  assertCurrencyDecimals(value);
  return value;
}

export async function getPaymentCurrencyConfiguration(
  client: SupabaseClient<Database>,
  companyId: string,
  currencyCode: string
): Promise<{ baseCurrencyCode: string; currencyDecimals: number }> {
  const company = await client
    .from("company")
    .select("companyGroupId, baseCurrencyCode")
    .eq("id", companyId)
    .single();
  if (
    company.error ||
    !company.data?.companyGroupId ||
    !company.data.baseCurrencyCode
  ) {
    throw new Error("Company currency configuration is missing");
  }
  const currencies = await client
    .from("currency")
    .select("code, decimalPlaces")
    .eq("companyGroupId", company.data.companyGroupId)
    .eq("code", currencyCode);
  if (currencies.error) throw new Error(currencies.error.message);
  return {
    baseCurrencyCode: company.data.baseCurrencyCode,
    currencyDecimals: requireCurrencyDecimals(
      new Map((currencies.data ?? []).map((c) => [c.code, c.decimalPlaces])),
      currencyCode
    )
  };
}

export async function validatePaymentCurrency(
  client: SupabaseClient<Database>,
  companyId: string,
  currencyCode: string
) {
  const configured = await Result.tryPromise({
    try: () => getPaymentCurrencyConfiguration(client, companyId, currencyCode),
    catch: (error) => error
  });
  if (configured.isErr()) {
    return new RuleError({
      message: getErrorMessage(
        configured.error,
        "Invalid currency configuration"
      ),
      cause: configured.error
    });
  }
  return configured.value;
}

/**
 * The documents each target invoice bills, by side: a sales invoice's rental
 * agreements, sales orders and contracts; a purchase invoice's purchase
 * orders. Read only when a deposit is in play (`needed`), so an ordinary
 * payment pays no extra query.
 */
async function loadInvoiceDocumentIds(
  trx: Trx,
  companyId: string,
  isAR: boolean,
  invoiceIds: string[],
  needed: boolean
): Promise<Map<string, Partial<FundingScopeIds>>> {
  if (!needed) return new Map();
  return isAR
    ? loadSalesInvoiceDocumentIds(trx, companyId, invoiceIds)
    : loadPurchaseInvoiceDocumentIds(trx, companyId, invoiceIds);
}

type LegacyRefundPayment = Pick<
  PaymentRow,
  | "id"
  | "customerId"
  | "currencyCode"
  | "totalAmount"
  | "exchangeRate"
  | "postingDate"
  | "paymentDate"
  | "salesOrderId"
  | "rentalAgreementId"
  | "customerContractId"
>;
type LegacyRefundSettlement = FundingConsumptionRow & {
  targetPaymentId: string | null;
};
type LegacyRefundLine = {
  documentId: string | null;
  accountId: string | null;
  amount: number;
};

function legacyDepositRefundFacts(
  payments: LegacyRefundPayment[],
  settlements: LegacyRefundSettlement[],
  lines: LegacyRefundLine[],
  decimals: ReadonlyMap<string, number>
) {
  const accounts = new Map<string, string>();
  for (const line of lines) {
    if (!line.documentId || !line.accountId) continue;
    const previous = accounts.get(line.documentId);
    if (previous && previous !== line.accountId)
      throw new HistoricalDepositReconciliationError(
        "Reconcile historical deposit accounts before using remaining deposits"
      );
    accounts.set(line.documentId, line.accountId);
  }
  const refunds: LegacyDepositRefund[] = [];
  for (const payment of payments) {
    const applications = settlements.filter(
      (row) => row.paymentId === payment.id
    );
    if (applications.some((row) => row.targetPaymentId)) continue;
    const currencyDecimals = requireCurrencyDecimals(
      new Map(decimals),
      payment.currencyCode
    );
    const scope = fundingScopeOf(payment);
    if (!scope) continue;
    const principal = toDocumentAmount(
      Number(payment.totalAmount) -
        applications.reduce(
          (sum, row) =>
            sum +
            (row.sourcePaymentId
              ? 0
              : (row.sourceAmount ??
                toDocumentAmount(
                  Number(row.appliedAmount) - Number(row.fxGainLossAmount ?? 0),
                  Number(payment.exchangeRate),
                  currencyDecimals
                ))),
          0
        ),
      1,
      currencyDecimals
    );
    if (principal === 0) continue;
    const carryingBase = round(
      -lines
        .filter((line) => line.documentId === payment.id)
        .reduce((sum, line) => sum + Number(line.amount), 0)
    );
    const accountId = accounts.get(payment.id);
    if (!accountId || principal < 0 || carryingBase < 0)
      throw new HistoricalDepositReconciliationError(
        `Reconcile historical deposit refund ${payment.id} before using this document's remaining deposit`
      );
    refunds.push({
      paymentId: payment.id,
      postingDate: payment.postingDate ?? payment.paymentDate,
      currencyCode: payment.currencyCode,
      scope,
      principal,
      carryingBase,
      accountId
    });
  }
  return { refunds, accounts };
}

// Read only original Payment journals. Their Superseded lines remain the
// historical evidence after cutover; Opening Balance lines would count twice.
async function readLegacyDepositRefunds(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  customerId: string,
  currencyCode: string,
  sourceIds: string[],
  decimals: ReadonlyMap<string, number>,
  scope?: FundingScope
) {
  if (!sourceIds.length)
    return { refunds: [], accounts: new Map<string, string>() };
  let query = db
    .selectFrom("payment")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("customerId", "=", customerId)
    .where("paymentType", "=", "Disbursement")
    .where("status", "=", "Posted")
    .where("currencyCode", "=", currencyCode)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("payment as original")
          .select("original.id")
          .where("original.companyId", "=", companyId)
          .where("original.id", "in", sourceIds)
          .whereRef(
            "original.salesOrderId",
            "is not distinct from",
            "payment.salesOrderId"
          )
          .whereRef(
            "original.rentalAgreementId",
            "is not distinct from",
            "payment.rentalAgreementId"
          )
          .whereRef(
            "original.customerContractId",
            "is not distinct from",
            "payment.customerContractId"
          )
      )
    )
    .where((eb) =>
      eb.or([
        eb("salesOrderId", "is not", null),
        eb("rentalAgreementId", "is not", null),
        eb("customerContractId", "is not", null)
      ])
    );
  if (scope) query = query.where(`${scope.type}Id`, "=", scope.id);
  const payments = await query.execute();
  if (!payments.length)
    return { refunds: [], accounts: new Map<string, string>() };
  const ids = payments.map((payment) => payment.id);
  const [settlements, lines] = await Promise.all([
    db
      .selectFrom("invoiceSettlement")
      .select([
        "paymentId",
        "sourcePaymentId",
        "sourceAmount",
        "appliedAmount",
        "fxGainLossAmount",
        "targetPaymentId"
      ])
      .where("companyId", "=", companyId)
      .where("paymentId", "in", ids)
      .execute(),
    db
      .selectFrom("journalLine as line")
      .innerJoin("journal as j", (join) =>
        join
          .onRef("j.id", "=", "line.journalId")
          .onRef("j.companyId", "=", "line.companyId")
      )
      .select(["line.documentId", "line.accountId", "line.amount"])
      .where("line.companyId", "=", companyId)
      .where("line.documentId", "in", [...ids, ...sourceIds])
      .where("line.documentType", "=", "Payment")
      .where("line.description", "=", CUSTOMER_DEPOSIT_DESCRIPTION)
      .where("j.sourceType", "=", "Payment")
      .where("j.status", "in", [
        ...OPEN_ITEM_JOURNAL_STATUSES,
        ...PRE_CUTOVER_JOURNAL_STATUSES
      ])
      .execute()
  ]);
  return legacyDepositRefundFacts(payments, settlements, lines, decimals);
}

async function readClientLegacyDepositRefunds(
  client: SupabaseClient<Database>,
  companyId: string,
  customerId: string,
  currencyCode: string | undefined,
  sourceIds: string[],
  decimals: ReadonlyMap<string, number>,
  scopes: readonly FundingScope[],
  historyClient: SupabaseClient<Database>
) {
  if (!scopes.length)
    return { refunds: [], accounts: new Map<string, string>() };
  const payments = await fetchAllFromTable<LegacyRefundPayment>(
    client,
    "payment",
    "id, customerId, currencyCode, totalAmount, exchangeRate, postingDate, paymentDate, salesOrderId, rentalAgreementId, customerContractId",
    (query) => {
      query = query
        .eq("companyId", companyId)
        .eq("customerId", customerId)
        .eq("paymentType", "Disbursement")
        .eq("status", "Posted")
        .or(
          "salesOrderId.not.is.null,rentalAgreementId.not.is.null,customerContractId.not.is.null"
        );
      if (currencyCode) query = query.eq("currencyCode", currencyCode);
      return query.order("id");
    }
  );
  if (payments.error) throw new Error(payments.error.message);
  const scopeIds = new Set(scopes.map((scope) => `${scope.type}:${scope.id}`));
  const relevantPayments = (payments.data ?? []).filter((payment) => {
    const scope = fundingScopeOf(payment);
    return scope && scopeIds.has(`${scope.type}:${scope.id}`);
  });
  if (!relevantPayments.length)
    return { refunds: [], accounts: new Map<string, string>() };
  const ids = relevantPayments.map((payment) => payment.id);
  const [settlements, lines] = await Promise.all([
    fetchAllByIds<LegacyRefundSettlement>(ids, (batch) =>
      client
        .from("invoiceSettlement")
        .select(
          "paymentId, sourcePaymentId, sourceAmount, appliedAmount, fxGainLossAmount, targetPaymentId"
        )
        .eq("companyId", companyId)
        .in("paymentId", batch)
        .order("id")
    ),
    fetchAllByIds<LegacyRefundLine>([...ids, ...sourceIds], (batch) =>
      historyClient
        .from("journalLine")
        .select(
          "documentId, accountId, amount, journal:journal!inner(status, sourceType)"
        )
        .eq("companyId", companyId)
        .eq("journal.companyId", companyId)
        .in("documentId", batch)
        .eq("documentType", "Payment")
        .eq("description", CUSTOMER_DEPOSIT_DESCRIPTION)
        .eq("journal.sourceType", "Payment")
        .in("journal.status", [
          ...OPEN_ITEM_JOURNAL_STATUSES,
          ...PRE_CUTOVER_JOURNAL_STATUSES
        ])
        .order("id")
    )
  ]);
  if (settlements.error) throw new Error(settlements.error.message);
  if (lines.error) throw new Error(lines.error.message);
  return legacyDepositRefundFacts(
    relevantPayments,
    settlements.data ?? [],
    lines.data ?? [],
    decimals
  );
}

function reserveLegacyRefundFunding(
  sources: FundingSource[],
  payments: readonly FundingPaymentRow[],
  history: { refunds: LegacyDepositRefund[]; accounts: Map<string, string> },
  decimals: ReadonlyMap<string, number>
) {
  if (!history.refunds.length) return sources;
  return reserveLegacyDepositRefunds({
    sources,
    refunds: history.refunds,
    decimals,
    sourceFacts: new Map(
      payments.map((payment) => [
        payment.id,
        {
          currencyCode: payment.currencyCode,
          accountId: history.accounts.get(payment.id) ?? null
        }
      ])
    )
  });
}

async function loadOnAccountSources(
  client: SupabaseClient<Database>,
  companyId: string,
  party: PaymentPartyOf,
  currencyCode?: string,
  historyClient: SupabaseClient<Database> = client,
  includeDeposits = true
) {
  type OnAccountPaymentRow = FundingPaymentRow & {
    rentalAgreementId: string | null;
    salesOrderId: string | null;
    customerContractId: string | null;
    purchaseOrderId: string | null;
    depositAgreement: { readableId: string } | null;
    depositOrder: { readableId: string } | null;
    depositContract: { readableId: string } | null;
    prepaymentOrder: { readableId: string } | null;
  };
  const [payments, company] = await Promise.all([
    fetchAllFromTable<OnAccountPaymentRow>(
      client,
      "payment",
      // A deposit's document comes along with its readable id so the composer
      // can say which document the deposit is reserved for.
      "id, totalAmount, exchangeRate, postingDate, paymentDate, currencyCode, rentalAgreementId, salesOrderId, customerContractId, purchaseOrderId, depositAgreement:rentalAgreement!payment_rentalAgreementId_fkey(readableId:rentalAgreementId), depositOrder:salesOrder!payment_salesOrderId_fkey(readableId:salesOrderId), depositContract:customerContract!payment_customerContract_fkey(readableId:customerContractId), prepaymentOrder:purchaseOrder!payment_purchaseOrder_fkey(readableId:purchaseOrderId)",
      (query) => {
        query = query
          .eq("companyId", companyId)
          .eq("status", "Posted")
          .eq("paymentType", party.paymentType);
        query =
          party.paymentType === "Receipt"
            ? query.eq("customerId", party.customerId)
            : query.eq("supplierId", party.supplierId);
        if (currencyCode) query = query.eq("currencyCode", currencyCode);
        return query.order("id");
      }
    ),
    client.from("company").select("companyGroupId").eq("id", companyId).single()
  ]);
  if (payments.error) throw new Error(payments.error.message);
  if (company.error || !company.data?.companyGroupId)
    throw new Error("Company currency configuration is missing");
  const currencies = await client
    .from("currency")
    .select("code, decimalPlaces")
    .eq("companyGroupId", company.data.companyGroupId);
  if (currencies.error) throw new Error(currencies.error.message);
  const decimals = new Map(
    (currencies.data ?? []).map((c) => [c.code, c.decimalPlaces])
  );
  if (currencyCode) requireCurrencyDecimals(decimals, currencyCode);
  if (!payments.data.length)
    return { sources: [] as FundingSource[], decimals };
  // Filter through the applying parent instead of sending an unbounded source-ID
  // list in the URL. Every valid use of prior funding has the same party/currency.
  const apps = await fetchAllFromTable<
    FundingConsumptionRow & { payment: { status: string } | null }
  >(
    client,
    "invoiceSettlement",
    "paymentId, sourcePaymentId, sourceAmount, appliedAmount, fxGainLossAmount, payment:payment!invoiceSettlement_paymentId_fkey!inner(status)",
    (query) => {
      query = query
        .eq("companyId", companyId)
        .eq("payment.companyId", companyId)
        .eq("payment.status", "Posted");
      query =
        party.paymentType === "Receipt"
          ? query.eq("payment.customerId", party.customerId)
          : query.eq("payment.supplierId", party.supplierId);
      if (currencyCode) query = query.eq("payment.currencyCode", currencyCode);
      return query.order("id");
    }
  );
  if (apps.error) throw new Error(apps.error.message);
  const effective = (apps.data ?? []).filter(
    (a) => a.payment?.status === "Posted"
  );
  const isAR = party.paymentType === "Receipt";
  const sources = remainingFundingSources(
    (payments.data ?? []).map((payment) => {
      const scope = fundingScopeOf(payment);
      return {
        ...payment,
        scope: scope && {
          ...scope,
          readableId:
            (scope.type === "rentalAgreement"
              ? payment.depositAgreement?.readableId
              : scope.type === "customerContract"
                ? payment.depositContract?.readableId
                : scope.type === "purchaseOrder"
                  ? payment.prepaymentOrder?.readableId
                  : payment.depositOrder?.readableId) ?? null
        }
      };
    }),
    effective,
    decimals,
    isAR
  );
  if (!includeDeposits) return { sources: onAccountOnly(sources), decimals };
  const history = isAR
    ? await readClientLegacyDepositRefunds(
        client,
        companyId,
        party.customerId!,
        currencyCode,
        payments.data.map((payment) => payment.id),
        decimals,
        payments.data
          .map((payment) => fundingScopeOf(payment))
          .filter((scope): scope is FundingScope => scope !== null),
        historyClient
      )
    : { refunds: [], accounts: new Map<string, string>() };
  return {
    sources: reserveLegacyRefundFunding(
      sources,
      payments.data,
      history,
      decimals
    ),
    decimals
  };
}

/** On-account credit funds any invoice; a deposit only its own document's. */
function onAccountOnly(sources: FundingSource[]): FundingSource[] {
  return sources.filter((source) => !source.scope);
}

export async function getAvailableOnAccountCreditSources(
  client: SupabaseClient<Database>,
  companyId: string,
  party: PaymentPartyOf,
  currencyCode: string,
  historyClient: SupabaseClient<Database> = client
): Promise<{
  data: {
    sources: FundingSource[];
    availableDocumentAmount: number;
    availableBaseAmount: number;
  } | null;
  error: { message: string; code?: string } | null;
}> {
  try {
    const { sources, decimals } = await loadOnAccountSources(
      client,
      companyId,
      party,
      currencyCode,
      historyClient
    );
    // `sources` keeps deposits (each carries its `scope`) for the allocator;
    // the totals are on-account credit only, which any invoice can draw on.
    const credit = onAccountOnly(sources);
    return {
      data: {
        sources,
        availableDocumentAmount: toDocumentAmount(
          credit.reduce((sum, p) => sum + p.remainingDocument, 0),
          1,
          requireCurrencyDecimals(decimals, currencyCode)
        ),
        availableBaseAmount: round(
          credit.reduce((sum, p) => sum + p.remainingBase, 0)
        )
      },
      error: null
    };
  } catch (error) {
    if (error instanceof HistoricalDepositReconciliationError)
      return { data: null, error: ruleError(error.message) };
    return {
      data: null,
      error: {
        message:
          error instanceof Error
            ? error.message
            : "Unable to load payment funding"
      }
    };
  }
}

/**
 * Base-total contract for other readers; the composer uses typed document sources.
 */
export async function getAvailableOnAccountCredit(
  client: SupabaseClient<Database>,
  companyId: string,
  party: PaymentPartyOf
): Promise<number> {
  try {
    const { sources } = await loadOnAccountSources(
      client,
      companyId,
      party,
      undefined,
      client,
      false
    );
    return round(
      onAccountOnly(sources).reduce((sum, p) => sum + p.remainingBase, 0)
    );
  } catch {
    return 0;
  }
}

export async function upsertPayment(
  client: SupabaseClient<Database>,
  payment:
    | (Omit<z.infer<typeof paymentValidator>, "id" | "paymentId"> & {
        paymentId: string;
        companyId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof paymentUpdateValidator>, "id"> & {
        id: string;
        companyId: string;
        updatedBy: string;
        expectedCurrencyCode?: string;
        customFields?: NonNullable<Json>;
      })
) {
  if ("createdBy" in payment) {
    return client
      .from("payment")
      .insert([
        {
          ...sanitize(payment),
          customerId: payment.customerId ?? null,
          supplierId: payment.supplierId ?? null,
          salesOrderId: payment.salesOrderId ?? null,
          rentalAgreementId: payment.rentalAgreementId ?? null,
          customerContractId: payment.customerContractId ?? null,
          purchaseOrderId: payment.purchaseOrderId ?? null,
          employeeId: payment.employeeId ?? null
        }
      ])
      .select("id, paymentId")
      .single();
  }
  // Omit a blank rate from sanitize so the database keeps the saved rate.
  // Match the currency we checked so a concurrent switch cannot lend its rate.
  const {
    id,
    companyId,
    exchangeRate,
    expectedCurrencyCode = payment.currencyCode,
    ...update
  } = payment;
  return client
    .from("payment")
    .update({
      ...sanitize(update),
      ...(exchangeRate === undefined ? {} : { exchangeRate }),
      ...("paymentMethod" in update && update.paymentMethod !== "Check"
        ? { checkNumber: null }
        : {}),
      updatedAt: datetime.timestamp(),
      // An edit may fix why the last post failed; the next post says again.
      postError: null,
      customerId: payment.customerId ?? null,
      supplierId: payment.supplierId ?? null,
      salesOrderId: payment.salesOrderId ?? null,
      rentalAgreementId: payment.rentalAgreementId ?? null,
      customerContractId: payment.customerContractId ?? null,
      purchaseOrderId: payment.purchaseOrderId ?? null,
      // Explicit null, like the two trade parties: switching a Draft payment's
      // payee must CLEAR the other two, or the widened one-of-three CHECK
      // rejects the update.
      employeeId: payment.employeeId ?? null
    })
    .eq("id", id)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .eq("currencyCode", expectedCurrencyCode)
    .select("id, paymentId")
    .maybeSingle();
}

/** RLS DELETE policy on payment restricts to status='Draft'. */
export async function deletePayment(
  db: Kysely<KyselyDatabase>,
  id: string,
  companyId: string
) {
  return requireAffected(
    db
      .transaction()
      .execute(async (trx) => {
        // Only a Draft is deleted (as the RLS policy has it); its own
        // settlements cascade.
        const data = await trx
          .deleteFrom("payment")
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .where("status", "=", "Draft")
          .returning("id")
          .execute();
        if (data.length > 0) await releasePaymentMappings(trx, companyId, id);
        return { data, error: null as unknown };
      })
      .catch((error: unknown) => ({ data: null, error }))
  );
}

/**
 * Removes the integration mappings that name a payment being deleted: its
 * provider payment, alone or as `<id>:<settlement key>`, and the Ramp card
 * transactions it claimed (`<id>:<transaction id>`). A mapping left behind
 * blocks the provider from restaging it, and keeps a claimed card
 * transaction from ever being booked.
 */
export async function releasePaymentMappings(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  paymentId: string
): Promise<void> {
  const prefix = `${paymentId.replace(/[\\%_]/g, "\\$&")}:%`;
  await trx
    .deleteFrom("externalIntegrationMapping")
    .where("companyId", "=", companyId)
    .where("entityType", "in", ["payment", "cardBillPayment"])
    .where((eb) =>
      eb.or([eb("entityId", "=", paymentId), eb("entityId", "like", prefix)])
    )
    .execute();
}

export async function upsertInvoiceSettlement(
  client: SupabaseClient<Database>,
  app:
    | (Omit<z.infer<typeof invoiceSettlementValidator>, "id"> & {
        companyId: string;
        createdBy: string;
      })
    | (Omit<z.infer<typeof invoiceSettlementValidator>, "id"> & {
        id: string;
      })
) {
  if ("createdBy" in app) {
    return client
      .from("invoiceSettlement")
      .insert([sanitize(app)])
      .select("id")
      .single();
  }
  return client
    .from("invoiceSettlement")
    .update(sanitize(app))
    .eq("id", app.id)
    .select("id")
    .single();
}

/** RLS DELETE policy requires parent payment.status='Draft'. */
export async function deleteInvoiceSettlement(
  client: SupabaseClient<Database>,
  id: string
) {
  return requireAffected(
    client.from("invoiceSettlement").delete().eq("id", id).select("id")
  );
}

// Replace-all for the apply table. The delete + insert run in a single
// transaction so a failed insert can never leave the payment with its
// applications wiped and nothing in their place. Kysely bypasses RLS, so we
// re-assert the payment is Draft inside the txn — the FOR UPDATE lock also
// serializes this against a concurrent post/void of the same payment.
async function loadTransactionCurrency(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  code: string
) {
  const company = await db
    .selectFrom("company")
    .select(["companyGroupId", "baseCurrencyCode"])
    .where("id", "=", companyId)
    .executeTakeFirst();
  if (!company?.companyGroupId)
    throw new Error("Company currency configuration is missing");
  const currencies = await db
    .selectFrom("currency")
    .select(["code", "decimalPlaces"])
    .where("companyGroupId", "=", company.companyGroupId)
    .execute();
  const decimals = new Map(currencies.map((c) => [c.code, c.decimalPlaces]));
  return {
    decimals,
    currencyDecimals: requireCurrencyDecimals(decimals, code)
  };
}

async function loadTransactionInvoices(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  ids: string[],
  isAR: boolean,
  currencyCode: string,
  partyId: string,
  decimals: number
) {
  const view = isAR ? "salesInvoices" : "purchaseInvoices";
  const targetColumn = isAR
    ? "invoiceSettlement.targetSalesInvoiceId"
    : "invoiceSettlement.targetPurchaseInvoiceId";
  const invoices = isAR
    ? await db
        .selectFrom("salesInvoice")
        .select([
          "id",
          "status",
          "exchangeRate",
          "currencyCode",
          "customerId as partyId"
        ])
        .where("companyId", "=", companyId)
        .where("id", "in", ids)
        .orderBy("id")
        .forUpdate()
        .execute()
    : await db
        .selectFrom("purchaseInvoice")
        .select([
          "id",
          "status",
          "exchangeRate",
          "currencyCode",
          "supplierId as partyId"
        ])
        .where("companyId", "=", companyId)
        .where("id", "in", ids)
        .orderBy("id")
        .forUpdate()
        .execute();
  for (const id of ids) {
    const invoice = invoices.find((i) => i.id === id);
    if (!invoice) throw new Error(`Invoice ${id} not found`);
    if (invoice.partyId !== partyId)
      throw new Error("A payment can only settle invoices for the same party");
    if (invoice.currencyCode !== currencyCode)
      throw new Error("Invoice and payment currency must match");
    if (
      !(
        isAR
          ? ["Submitted", "Partially Paid", "Overdue"]
          : ["Open", "Partially Paid", "Overdue"]
      ).includes(invoice.status)
    )
      throw new Error(`Invoice ${id} is not open`);
    assertExchangeRate(Number(invoice.exchangeRate));
  }
  const [totals, settlements, controls] = await Promise.all([
    db
      .selectFrom(view)
      .select(["id", "totalAmount", "exchangeRate"])
      .where("companyId", "=", companyId)
      .where("id", "in", ids)
      .execute(),
    db
      .selectFrom("invoiceSettlement")
      .leftJoin(
        "payment as applyingPayment",
        "applyingPayment.id",
        "invoiceSettlement.paymentId"
      )
      .leftJoin(
        "memo as sourceMemo",
        "sourceMemo.id",
        "invoiceSettlement.memoId"
      )
      .leftJoin(
        "payment as viaPayment",
        "viaPayment.id",
        "invoiceSettlement.appliedViaPaymentId"
      )
      .select([
        "invoiceSettlement.targetSalesInvoiceId",
        "invoiceSettlement.targetPurchaseInvoiceId",
        "invoiceSettlement.sourceAmount",
        "invoiceSettlement.appliedAmount",
        "invoiceSettlement.discountAmount",
        "invoiceSettlement.writeOffAmount"
      ])
      .where("invoiceSettlement.companyId", "=", companyId)
      .where(targetColumn, "in", ids)
      .where((eb) =>
        eb.or([
          eb.and([
            eb("applyingPayment.companyId", "=", companyId),
            eb("applyingPayment.status", "=", "Posted")
          ]),
          eb.and([
            eb("sourceMemo.companyId", "=", companyId),
            eb("sourceMemo.status", "=", "Posted"),
            eb.or([
              eb("invoiceSettlement.appliedViaPaymentId", "is", null),
              eb.and([
                eb("viaPayment.companyId", "=", companyId),
                eb("viaPayment.status", "=", "Posted")
              ])
            ])
          ])
        ])
      )
      .execute(),
    db
      .selectFrom("journalLine")
      .innerJoin("journal", "journal.id", "journalLine.journalId")
      .select(["journalLine.documentId", "journalLine.amount"])
      .where("journalLine.companyId", "=", companyId)
      .where("journal.companyId", "=", companyId)
      .where("journal.status", "=", "Posted")
      .where(
        "journal.sourceType",
        "=",
        isAR ? "Sales Invoice" : "Purchase Invoice"
      )
      .where("journalLine.documentType", "=", "Invoice")
      .where(
        "journalLine.description",
        "in",
        isAR ? RECEIVABLE_POSTING_DESCRIPTIONS : PAYABLE_POSTING_DESCRIPTIONS
      )
      .where("journalLine.documentId", "in", ids)
      .execute()
  ]);
  const controlAmounts = new Map<string, number>();
  for (const line of controls)
    if (line.documentId)
      controlAmounts.set(
        line.documentId,
        (controlAmounts.get(line.documentId) ?? 0) + Number(line.amount)
      );
  return new Map(
    totals.map((i) => [
      i.id!,
      {
        ...invoiceRemainingAmounts(
          i,
          settlements,
          controlAmounts,
          decimals,
          isAR
        ),
        exchangeRate: Number(i.exchangeRate)
      }
    ])
  );
}

/**
 * The reimbursement counterpart of `loadTransactionInvoices`. A Posted
 * reimbursement is a TARGET exactly like a payable invoice — a liability whose
 * carrying value prior payouts draw down — so the balance arithmetic is the
 * shared `invoiceRemainingAmounts`, with only the target column and the
 * original-control lookup differing.
 *
 * `reimbursement.amount` is DOCUMENT currency (the `reimbursement` table has no
 * base-currency total column, unlike the `salesInvoices`/`purchaseInvoices`
 * views), so it is converted once here — `invoiceRemainingAmounts` expects a
 * base-currency `totalAmount` and converts back to document itself.
 */
async function loadTransactionReimbursements(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  ids: string[],
  currencyCode: string,
  employeeId: string,
  decimals: number
) {
  const reimbursements = await db
    .selectFrom("reimbursement")
    .select([
      "id",
      "status",
      "exchangeRate",
      "currencyCode",
      "amount",
      "employeeId"
    ])
    .where("companyId", "=", companyId)
    .where("id", "in", ids)
    .orderBy("id")
    .forUpdate()
    .execute();
  for (const id of ids) {
    const reimbursement = reimbursements.find((r) => r.id === id);
    if (!reimbursement) throw new Error(`Reimbursement ${id} not found`);
    if (reimbursement.employeeId !== employeeId)
      throw new Error(
        "A payment can only settle reimbursements for the same employee"
      );
    if (reimbursement.currencyCode !== currencyCode)
      throw new Error("Reimbursement and payment currency must match");
    // Only a Posted reimbursement has a booked payable to settle; a Draft has
    // no journal and a Voided one has been reversed.
    if (reimbursement.status !== "Posted")
      throw new Error(`Reimbursement ${id} is not posted`);
    assertExchangeRate(Number(reimbursement.exchangeRate));
  }
  const [settlements, controls] = await Promise.all([
    db
      .selectFrom("invoiceSettlement")
      .innerJoin(
        "payment as applyingPayment",
        "applyingPayment.id",
        "invoiceSettlement.paymentId"
      )
      .select([
        "invoiceSettlement.targetSalesInvoiceId",
        "invoiceSettlement.targetPurchaseInvoiceId",
        "invoiceSettlement.targetReimbursementId",
        "invoiceSettlement.sourceAmount",
        "invoiceSettlement.appliedAmount",
        "invoiceSettlement.discountAmount",
        "invoiceSettlement.writeOffAmount"
      ])
      .where("invoiceSettlement.companyId", "=", companyId)
      .where("invoiceSettlement.targetReimbursementId", "in", ids)
      // A reimbursement is never settled by a memo, so a posted payment is the
      // only source that can have taken effect.
      .where("applyingPayment.companyId", "=", companyId)
      .where("applyingPayment.status", "=", "Posted")
      .execute(),
    db
      .selectFrom("journalLine")
      .innerJoin("journal", "journal.id", "journalLine.journalId")
      .select(["journalLine.documentId", "journalLine.amount"])
      .where("journalLine.companyId", "=", companyId)
      .where("journal.companyId", "=", companyId)
      .where("journal.status", "=", "Posted")
      .where("journal.sourceType", "=", "Reimbursement")
      .where("journalLine.documentType", "=", "Reimbursement")
      .where(
        "journalLine.description",
        "=",
        REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION
      )
      .where("journalLine.documentId", "in", ids)
      .execute()
  ]);
  const controlAmounts = new Map<string, number>();
  for (const line of controls)
    if (line.documentId)
      controlAmounts.set(
        line.documentId,
        (controlAmounts.get(line.documentId) ?? 0) + Number(line.amount)
      );
  return new Map(
    reimbursements.map((r) => [
      r.id,
      {
        ...invoiceRemainingAmounts(
          {
            id: r.id,
            totalAmount: toBaseAmount(Number(r.amount), Number(r.exchangeRate)),
            exchangeRate: Number(r.exchangeRate)
          },
          settlements,
          controlAmounts,
          decimals,
          false,
          true
        ),
        exchangeRate: Number(r.exchangeRate)
      }
    ])
  );
}

/** Reserve both invoice applications and refunds against the same locked memo. */
async function loadTransactionMemoConsumption(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  memoIds: string[],
  excludePaymentId: string
) {
  return trx
    .selectFrom("invoiceSettlement")
    .leftJoin("payment as viaPayment", (join) =>
      join
        .onRef("viaPayment.id", "=", "invoiceSettlement.appliedViaPaymentId")
        .onRef("viaPayment.companyId", "=", "invoiceSettlement.companyId")
    )
    .leftJoin("payment as refund", (join) =>
      join
        .onRef("refund.id", "=", "invoiceSettlement.paymentId")
        .onRef("refund.companyId", "=", "invoiceSettlement.companyId")
    )
    .select([
      "invoiceSettlement.memoId",
      "invoiceSettlement.targetMemoId",
      "invoiceSettlement.sourceAmount",
      "invoiceSettlement.appliedAmount",
      "invoiceSettlement.fxGainLossAmount"
    ])
    .where("invoiceSettlement.companyId", "=", companyId)
    .where((eb) =>
      eb.or([
        eb.and([
          eb("invoiceSettlement.memoId", "in", memoIds),
          eb.or([
            eb("invoiceSettlement.appliedViaPaymentId", "is", null),
            eb.and([
              eb(
                "invoiceSettlement.appliedViaPaymentId",
                "!=",
                excludePaymentId
              ),
              eb("viaPayment.status", "in", ["Draft", "Posted"])
            ])
          ])
        ]),
        eb.and([
          eb("invoiceSettlement.targetMemoId", "in", memoIds),
          eb("invoiceSettlement.paymentId", "!=", excludePaymentId),
          eb("refund.status", "in", ["Draft", "Posted"])
        ])
      ])
    )
    .execute();
}

export async function replaceInvoiceSettlements(
  db: Kysely<KyselyDatabase>,
  args: {
    paymentId: string;
    companyId: string;
    createdBy: string;
    applications: Omit<
      z.infer<typeof invoiceSettlementValidator>,
      "id" | "paymentId"
    >[];
  }
) {
  return db.transaction().execute(async (trx) => {
    const payment = await trx
      .selectFrom("payment")
      .selectAll()
      .where("id", "=", args.paymentId)
      .where("companyId", "=", args.companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!payment) throw new Error("Payment not found");
    if (payment.status !== "Draft")
      throw new Error(
        "Applications can only be edited while the payment is Draft"
      );
    const { decimals, currencyDecimals } = await loadTransactionCurrency(
      trx,
      args.companyId,
      payment.currencyCode
    );
    assertExchangeRate(Number(payment.exchangeRate));
    const isAR = Boolean(payment.customerId);
    const cashIn = payment.paymentType === "Receipt";
    // An employee payee is a reimbursement payout, never a trade settlement:
    // it is always cash OUT against the employee-payable control account, so
    // it is neither AR nor a refund and has no on-account credit history to
    // draw on. Resolve it BEFORE the customer-XOR-supplier check, which a
    // three-way party can no longer satisfy.
    const isReimbursement = Boolean(payment.employeeId);
    const isRefund = !isReimbursement && cashIn !== isAR;
    const partyId = isReimbursement
      ? payment.employeeId
      : isAR
        ? payment.customerId
        : payment.supplierId;
    if (
      !partyId ||
      [payment.customerId, payment.supplierId, payment.employeeId].filter(
        Boolean
      ).length !== 1
    )
      throw new Error(
        "A payment requires exactly one party (customer, supplier, or employee)"
      );
    if (isReimbursement && cashIn)
      throw new Error("An employee payment must be a disbursement");
    for (const app of args.applications) {
      if (
        app.sourceAmount != null &&
        toDocumentAmount(app.sourceAmount, 1, currencyDecimals) !==
          app.sourceAmount
      ) {
        throw new Error("Source amount exceeds document currency precision");
      }
      if ("sourcePaymentId" in app || "fxGainLossAmount" in app || app.memoId)
        throw new Error("Funding source and FX are server-authoritative");
      if (app.sourceExchangeRate !== Number(payment.exchangeRate))
        throw new Error("Source exchange rate does not match the payment");
      // A reimbursement payout takes no trade discount and no write-off —
      // there is no negotiated settlement with an employee, and the AP
      // discount/write-off accounts are supplier-scoped by class.
      if (
        isReimbursement &&
        (!app.targetReimbursementId ||
          app.targetSalesInvoiceId ||
          app.targetPurchaseInvoiceId ||
          app.targetMemoId ||
          app.discountAmount !== 0 ||
          app.writeOffAmount !== 0)
      )
        throw new Error(
          "An employee payment targets reimbursements only, without discounts or write-offs"
        );
      if (
        !isReimbursement &&
        (isRefund
          ? !app.targetMemoId ||
            app.targetSalesInvoiceId ||
            app.targetPurchaseInvoiceId ||
            app.targetReimbursementId ||
            app.discountAmount !== 0 ||
            app.writeOffAmount !== 0
          : app.targetMemoId ||
            app.targetReimbursementId ||
            (isAR
              ? !app.targetSalesInvoiceId || app.targetPurchaseInvoiceId
              : !app.targetPurchaseInvoiceId || app.targetSalesInvoiceId))
      )
        throw new Error(
          "Payments target same-side invoices; refunds target reducing memos without adjustments"
        );
    }
    if (isReimbursement) {
      const ids = [
        ...new Set(args.applications.map((app) => app.targetReimbursementId!))
      ].sort();
      if (!ids.length) {
        await trx
          .deleteFrom("invoiceSettlement")
          .where("paymentId", "=", args.paymentId)
          .where("companyId", "=", args.companyId)
          .execute();
        return;
      }
      const reimbursements = await loadTransactionReimbursements(
        trx,
        args.companyId,
        ids,
        payment.currencyCode,
        partyId,
        currencyDecimals
      );
      const requests = new Map<string, FundingRequest>();
      const dates = new Map<string, string>();
      for (const app of args.applications) {
        const id = app.targetReimbursementId!;
        const target = reimbursements.get(id);
        if (!target) throw new Error(`Reimbursement ${id} balance not found`);
        if (app.targetExchangeRate !== target.exchangeRate)
          throw new Error(
            "Target exchange rate does not match the reimbursement"
          );
        // Paying the balance in full releases the exact document remainder, so
        // a payout never strands a minor unit the base-rounded conversion
        // would leave behind.
        const sourceAmount =
          app.sourceAmount ??
          (app.appliedAmount === target.remainingBase
            ? target.remainingDocument
            : toDocumentAmount(
                app.appliedAmount,
                target.exchangeRate,
                currencyDecimals
              ));
        const request = requests.get(id) ?? {
          targetId: id,
          targetExchangeRate: target.exchangeRate,
          remainingDocument: target.remainingDocument,
          remainingBase: target.remainingBase,
          requestedDocumentPrincipal: 0,
          discountAmount: 0,
          writeOffAmount: 0
        };
        request.requestedDocumentPrincipal = toDocumentAmount(
          request.requestedDocumentPrincipal + sourceAmount,
          1,
          currencyDecimals
        );
        requests.set(id, request);
        dates.set(id, app.appliedDate);
      }
      const allocation = allocatePaymentFunding({
        currentPayment: {
          paymentId: payment.id,
          postingDate: payment.paymentDate,
          exchangeRate: Number(payment.exchangeRate),
          remainingDocument: Number(payment.totalAmount),
          remainingBase: toBaseAmount(
            Number(payment.totalAmount),
            Number(payment.exchangeRate)
          )
        },
        // An employee has no on-account credit history to draw on: a
        // reimbursement payout is always funded by the current disbursement.
        priorSources: [],
        requests: [...requests.values()],
        currencyDecimals,
        isAR: cashIn
      });
      await trx
        .deleteFrom("invoiceSettlement")
        .where("paymentId", "=", payment.id)
        .where("companyId", "=", args.companyId)
        .execute();
      if (allocation.applications.length)
        await trx
          .insertInto("invoiceSettlement")
          .values(
            allocation.applications.map(({ targetId, ...application }) => ({
              ...application,
              paymentId: payment.id,
              targetReimbursementId: targetId,
              targetSalesInvoiceId: null,
              targetPurchaseInvoiceId: null,
              targetMemoId: null,
              appliedDate: dates.get(targetId)!,
              createdBy: args.createdBy,
              companyId: args.companyId
            }))
          )
          .execute();
      return;
    }
    if (isRefund) {
      const ids = [
        ...new Set(args.applications.map((app) => app.targetMemoId!))
      ].sort();
      const memos = ids.length
        ? await trx
            .selectFrom("memo")
            .selectAll()
            .where("companyId", "=", args.companyId)
            .where("id", "in", ids)
            .orderBy("id")
            .forUpdate()
            .execute()
        : [];
      if (memos.length !== ids.length)
        throw new Error("Refund memo not found in this company");
      for (const memo of memos) {
        if (
          memo.status !== "Posted" ||
          memo.direction !== (isAR ? "Credit" : "Debit") ||
          (isAR ? memo.customerId : memo.supplierId) !== partyId ||
          memo.currencyCode !== payment.currencyCode
        ) {
          throw new Error(
            "Refund target must be a posted reducing memo with matching party and currency"
          );
        }
      }
      const consumption = ids.length
        ? await loadTransactionMemoConsumption(
            trx,
            args.companyId,
            ids,
            payment.id
          )
        : [];
      const remaining = new Map(
        remainingFundingSources(
          memos.map((memo) => ({
            ...memo,
            totalAmount: memo.amount,
            paymentDate: memo.memoDate
          })),
          consumption.map((row) => ({
            ...row,
            paymentId: row.memoId ?? row.targetMemoId,
            sourcePaymentId: null,
            fxGainLossAmount: row.targetMemoId ? 0 : row.fxGainLossAmount
          })),
          decimals,
          isAR
        ).map((source) => [source.paymentId, source])
      );
      const requests = new Map<string, FundingRequest>();
      const dates = new Map<string, string>();
      for (const app of args.applications) {
        const memo = remaining.get(app.targetMemoId!);
        if (!memo) throw new Error("Memo has no remaining refund balance");
        if (app.targetExchangeRate !== memo.exchangeRate)
          throw new Error("Target exchange rate does not match the memo");
        const requested =
          app.sourceAmount ??
          (app.appliedAmount === memo.remainingBase
            ? memo.remainingDocument
            : toDocumentAmount(
                app.appliedAmount,
                memo.exchangeRate,
                currencyDecimals
              ));
        const request = requests.get(app.targetMemoId!) ?? {
          targetId: app.targetMemoId!,
          targetExchangeRate: memo.exchangeRate,
          remainingDocument: memo.remainingDocument,
          remainingBase: memo.remainingBase,
          requestedDocumentPrincipal: 0,
          discountAmount: 0,
          writeOffAmount: 0
        };
        request.requestedDocumentPrincipal = toDocumentAmount(
          request.requestedDocumentPrincipal + requested,
          1,
          currencyDecimals
        );
        requests.set(app.targetMemoId!, request);
        dates.set(app.targetMemoId!, app.appliedDate);
      }
      const allocation = allocatePaymentFunding({
        currentPayment: {
          paymentId: payment.id,
          postingDate: payment.paymentDate,
          exchangeRate: Number(payment.exchangeRate),
          remainingDocument: Number(payment.totalAmount),
          remainingBase: toBaseAmount(
            Number(payment.totalAmount),
            Number(payment.exchangeRate)
          )
        },
        priorSources: [],
        requests: [...requests.values()],
        currencyDecimals,
        isAR: cashIn
      });
      await trx
        .deleteFrom("invoiceSettlement")
        .where("paymentId", "=", payment.id)
        .where("companyId", "=", args.companyId)
        .execute();
      if (allocation.applications.length)
        await trx
          .insertInto("invoiceSettlement")
          .values(
            allocation.applications.map(({ targetId, ...application }) => ({
              ...application,
              paymentId: payment.id,
              targetMemoId: targetId,
              targetSalesInvoiceId: null,
              targetPurchaseInvoiceId: null,
              appliedDate: dates.get(targetId)!,
              createdBy: args.createdBy,
              companyId: args.companyId
            }))
          )
          .execute();
      return;
    }
    const ids = [
      ...new Set(
        args.applications.map(
          (a) => (isAR ? a.targetSalesInvoiceId : a.targetPurchaseInvoiceId)!
        )
      )
    ].sort();
    if (!ids.length) {
      await trx
        .deleteFrom("invoiceSettlement")
        .where("paymentId", "=", args.paymentId)
        .where("companyId", "=", args.companyId)
        .execute();
      return;
    }
    const invoices = await loadTransactionInvoices(
      trx,
      args.companyId,
      ids,
      isAR,
      payment.currencyCode,
      partyId,
      currencyDecimals
    );
    // Existing staged memos reserve target capacity while the cash half is edited.
    const staged = await trx
      .selectFrom("invoiceSettlement")
      .selectAll()
      .where("companyId", "=", args.companyId)
      .where("appliedViaPaymentId", "=", args.paymentId)
      .execute();
    const stagedMemoIds = [
      ...new Set(
        staged
          .map((row) => row.memoId)
          .filter((id): id is string => Boolean(id))
      )
    ].sort();
    const stagedMemos = stagedMemoIds.length
      ? await trx
          .selectFrom("memo")
          .select([
            "id",
            "status",
            "direction",
            "customerId",
            "supplierId",
            "currencyCode",
            "exchangeRate"
          ])
          .where("companyId", "=", args.companyId)
          .where("id", "in", stagedMemoIds)
          .orderBy("id")
          .forUpdate()
          .execute()
      : [];
    const stagedMemoById = new Map(stagedMemos.map((memo) => [memo.id, memo]));
    for (const row of staged) {
      const memo = row.memoId ? stagedMemoById.get(row.memoId) : undefined;
      if (
        !memo ||
        memo.status !== "Posted" ||
        memo.direction !== (isAR ? "Credit" : "Debit")
      ) {
        throw new Error("Staged applications must use a posted credit memo");
      }
      if (
        (isAR ? memo.customerId : memo.supplierId) !== partyId ||
        memo.currencyCode !== payment.currencyCode
      ) {
        throw new Error(
          "Staged credit and payment currency and party must match"
        );
      }
      const id = isAR ? row.targetSalesInvoiceId : row.targetPurchaseInvoiceId;
      const invoice = id ? invoices.get(id) : undefined;
      if (!invoice) continue;
      if (Number(memo.exchangeRate) !== invoice.exchangeRate)
        throw new Error("Staged credit and invoice exchange rates must match");
      const reserved = reduceInvoiceSettlements(
        [row],
        invoice.exchangeRate,
        currencyDecimals
      );
      invoice.remainingDocument = toDocumentAmount(
        invoice.remainingDocument - reserved.document,
        1,
        currencyDecimals
      );
      invoice.remainingBase = round(invoice.remainingBase - reserved.base);
    }
    let priorQuery = trx
      .selectFrom("payment")
      .selectAll()
      .where("companyId", "=", args.companyId)
      .where("status", "=", "Posted")
      .where("paymentType", "=", payment.paymentType)
      .where("currencyCode", "=", payment.currencyCode);
    priorQuery = isAR
      ? priorQuery.where("customerId", "=", partyId)
      : priorQuery.where("supplierId", "=", partyId);
    const priorPayments = (
      await priorQuery.orderBy("id").forUpdate().execute()
    ).map((p) => ({
      ...p,
      // A deposit or prepayment funds only invoices of its own document.
      scope: fundingScopeOf(p)
    }));
    const currentScope: FundingScope | null = await loadDepositScope(
      trx,
      args.companyId,
      payment
    );
    // Only read the invoices' documents when a deposit is in play.
    const invoiceDocuments = await loadInvoiceDocumentIds(
      trx,
      args.companyId,
      isAR,
      ids,
      Boolean(currentScope || priorPayments.some((p) => p.scope))
    );
    const sourceIds = priorPayments.map((p) => p.id);
    const consumption = sourceIds.length
      ? await trx
          .selectFrom("invoiceSettlement")
          .innerJoin(
            "payment as applyingPayment",
            "applyingPayment.id",
            "invoiceSettlement.paymentId"
          )
          .select([
            "invoiceSettlement.paymentId",
            "invoiceSettlement.sourcePaymentId",
            "invoiceSettlement.sourceAmount",
            "invoiceSettlement.appliedAmount",
            "invoiceSettlement.fxGainLossAmount"
          ])
          .where("invoiceSettlement.companyId", "=", args.companyId)
          .where("applyingPayment.companyId", "=", args.companyId)
          .where("applyingPayment.status", "=", "Posted")
          .where((eb) =>
            eb.or([
              eb("invoiceSettlement.sourcePaymentId", "in", sourceIds),
              eb("invoiceSettlement.paymentId", "in", sourceIds)
            ])
          )
          .execute()
      : [];
    const requests = new Map<string, FundingRequest>();
    const dates = new Map<string, string>();
    for (const app of args.applications) {
      const id = (
        isAR ? app.targetSalesInvoiceId : app.targetPurchaseInvoiceId
      )!;
      const invoice = invoices.get(id);
      if (!invoice) throw new Error(`Invoice ${id} balance not found`);
      if (app.targetExchangeRate !== invoice.exchangeRate)
        throw new Error("Target exchange rate does not match the invoice");
      const sourceAmount =
        app.sourceAmount ??
        (round(app.appliedAmount + app.discountAmount + app.writeOffAmount) ===
        invoice.remainingBase
          ? toDocumentAmount(
              invoice.remainingDocument -
                toDocumentAmount(
                  app.discountAmount + app.writeOffAmount,
                  invoice.exchangeRate,
                  currencyDecimals
                ),
              1,
              currencyDecimals
            )
          : toDocumentAmount(
              app.appliedAmount,
              invoice.exchangeRate,
              currencyDecimals
            ));
      const request = requests.get(id) ?? {
        targetId: id,
        targetExchangeRate: invoice.exchangeRate,
        remainingDocument: invoice.remainingDocument,
        remainingBase: invoice.remainingBase,
        requestedDocumentPrincipal: 0,
        discountAmount: 0,
        writeOffAmount: 0,
        ...invoiceDocuments.get(id)
      };
      request.requestedDocumentPrincipal = toDocumentAmount(
        request.requestedDocumentPrincipal + sourceAmount,
        1,
        currencyDecimals
      );
      request.discountAmount = round(
        request.discountAmount + app.discountAmount
      );
      request.writeOffAmount = round(
        request.writeOffAmount + app.writeOffAmount
      );
      requests.set(id, request);
      dates.set(id, app.appliedDate);
    }
    const result = allocatePaymentFunding({
      currentPayment: {
        paymentId: payment.id,
        postingDate: payment.paymentDate,
        exchangeRate: Number(payment.exchangeRate),
        remainingDocument: Number(payment.totalAmount),
        remainingBase: toBaseAmount(
          Number(payment.totalAmount),
          Number(payment.exchangeRate)
        ),
        scope: currentScope
      },
      priorSources: reserveLegacyRefundFunding(
        remainingFundingSources(priorPayments, consumption, decimals, isAR),
        priorPayments,
        isAR
          ? await readLegacyDepositRefunds(
              trx,
              args.companyId,
              partyId,
              payment.currencyCode,
              sourceIds,
              decimals
            )
          : { refunds: [], accounts: new Map<string, string>() },
        decimals
      ),
      requests: [...requests.values()],
      currencyDecimals,
      isAR
    });
    await trx
      .deleteFrom("invoiceSettlement")
      .where("paymentId", "=", args.paymentId)
      .where("companyId", "=", args.companyId)
      .execute();
    if (result.applications.length)
      await trx
        .insertInto("invoiceSettlement")
        .values(
          result.applications.map(({ targetId, ...a }) => ({
            ...a,
            paymentId: args.paymentId,
            companyId: args.companyId,
            createdBy: args.createdBy,
            targetSalesInvoiceId: isAR ? targetId : null,
            targetPurchaseInvoiceId: isAR ? null : targetId,
            appliedDate: dates.get(targetId)!
          }))
        )
        .execute();
  });
}

// Memos (credit/debit). A memo is payment-shaped: a party (customer XOR
// supplier), a signed amount against a reason GL account, and a set of
// invoiceSettlement applications (memo as SOURCE) to open invoices of the same
// party. Direction (Credit/Debit) is the discriminator; numbering uses the
// creditMemo / debitMemo sequences. Posting is handled by the post-memo server
// function; the apply table is editable only while the memo is Draft.

export async function getMemo(
  client: SupabaseClient<Database>,
  id: string,
  companyId?: string
) {
  let query = client.from("memo").select("*").eq("id", id);
  if (companyId) query = query.eq("companyId", companyId);
  return query.single();
}

/**
 * Newest first by creation date (not the readable memoId — Credit and Debit
 * share the table but use separate CR-/DR- sequences, so a memoId sort
 * interleaves them oddly).
 */
export const MEMOS_PAGING: Paging = {
  defaultSorts: [{ column: "createdAt", ascending: false }]
};

export async function getMemos(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & {
    search?: string | null;
    direction?: "Credit" | "Debit" | null;
    status?: "Draft" | "Posted" | "Voided" | null;
    counterpartyIds?: string[] | null;
    // Restrict to one party. A memo carries exactly one of customerId /
    // supplierId, so the two invoicing submodules pass "customer" (Credit Memos,
    // AR) or "supplier" (Supplier Credits, AP); null returns both parties.
    party?: "customer" | "supplier" | null;
  }
) {
  let query = client
    .from("memo")
    .select("*", { count: listCount(args) })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("memoId", `%${args.search}%`);
  }
  if (args.party === "customer") {
    query = query.not("customerId", "is", null);
  } else if (args.party === "supplier") {
    query = query.not("supplierId", "is", null);
  }
  if (args.direction) {
    query = query.eq("direction", args.direction);
  }
  if (args.status) {
    query = query.eq("status", args.status);
  }
  if (args.counterpartyIds && args.counterpartyIds.length > 0) {
    // A memo carries either customerId or supplierId; match the selected ids
    // against both columns (customer/supplier id spaces don't overlap).
    const csv = args.counterpartyIds.join(",");
    query = query.or(`customerId.in.(${csv}),supplierId.in.(${csv})`);
  }

  query = setGenericQueryFilters(query, args, MEMOS_PAGING);
  return query;
}

export async function upsertMemo(
  client: SupabaseClient<Database>,
  memo:
    | (Omit<z.infer<typeof memoValidator>, "id" | "memoId"> & {
        memoId: string;
        companyId: string;
        companyGroupId: string;
        createdBy: string;
        customFields?: NonNullable<Json>;
      })
    | (Omit<z.infer<typeof memoValidator>, "id" | "exchangeRate"> & {
        exchangeRate?: number;
        id: string;
        companyId: string;
        companyGroupId: string;
        updatedBy: string;
        customFields?: NonNullable<Json>;
      })
): Promise<{
  data: { id: string; memoId: string } | null;
  error: PostgrestError | RuleError | null;
}> {
  const { companyGroupId, netAmount, taxCodeId, amount, ...rest } = memo;
  const locked = () => ({
    data: null,
    error: new RuleError({ message: "Only draft memos can be edited" })
  });

  // An update keeps the tax the memo already stores unless its code changes;
  // read it before deciding.
  let stored: StoredMemoTax | null = null;
  if (!("createdBy" in memo)) {
    const existing = await client
      .from("memo")
      .select("amount, taxAmount, taxCodeId, status")
      .eq("id", memo.id)
      .eq("companyId", memo.companyId)
      .single();
    if (existing.error) return { data: null, error: existing.error };
    if (existing.data.status !== "Draft") return locked();
    stored = {
      amount: Number(existing.data.amount ?? 0),
      taxAmount: Number(existing.data.taxAmount ?? 0),
      taxCodeId: existing.data.taxCodeId ?? null
    };
  }

  const amounts = await memoTaxAmounts(client, {
    companyId: memo.companyId,
    companyGroupId,
    currencyCode: memo.currencyCode,
    memoDate: memo.memoDate,
    netAmount,
    taxCodeId,
    amount,
    stored
  });
  if ("error" in amounts) {
    return {
      data: null,
      error: {
        message: amounts.error
      } as import("@supabase/supabase-js").PostgrestError
    };
  }
  const values = { ...rest, ...amounts };

  if ("createdBy" in values) {
    return client
      .from("memo")
      .insert([sanitize(values)])
      .select("id, memoId")
      .single();
  }
  const { id, companyId, ...update } = values;
  const updated = await client
    .from("memo")
    .update(sanitize(update))
    .eq("id", id)
    .eq("companyId", companyId)
    .eq("status", "Draft")
    .select("id, memoId")
    .single();
  if (classify(updated.error)?.kind !== "notFound") return updated;

  // A post can win the row while the tax is computed. A deleted memo
  // must still give the caller the original missing-row response.
  const current = await client
    .from("memo")
    .select("status")
    .eq("id", id)
    .eq("companyId", companyId)
    .maybeSingle();
  if (current.error) return { data: null, error: current.error };
  return current.data && current.data.status !== "Draft" ? locked() : updated;
}

/**
 * The stored amounts of a memo. The tax is computed here,
 * forward from the net — a tax sent by a client is never trusted, and tax is
 * never worked out backwards from a gross. `amount` is the gross on AR or AP.
 * Which rate applies, and when a gross-only update is refused, is decided by
 * `resolveMemoTaxAmounts`.
 */
async function memoTaxAmounts(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    companyGroupId: string;
    currencyCode: string;
    memoDate: string;
    netAmount: number | undefined;
    taxCodeId: string | undefined;
    amount: number | undefined;
    stored: StoredMemoTax | null;
  }
): Promise<
  | { amount: number; taxAmount: number; taxCodeId: string | null }
  | { error: string }
> {
  const taxCodeId = args.taxCodeId || null;

  const currency = await getCurrencyByCode(
    client,
    args.companyGroupId,
    args.currencyCode
  );
  if (currency.error || currency.data?.decimalPlaces == null) {
    return {
      error: `Currency ${args.currencyCode} has no decimal places configured`
    };
  }

  let codeRate = 0;
  if (taxCodeId && args.netAmount !== undefined) {
    const taxCode = await getTaxCode(client, taxCodeId);
    if (taxCode.error || taxCode.data?.companyId !== args.companyId) {
      return { error: "Tax code not found" };
    }
    // The charged rate: 0 for a Reverse Charge code, which only posting
    // self-assesses.
    codeRate = chargedTaxPercent(toTaxCodeInput(taxCode.data), args.memoDate);
  }

  const resolved = resolveMemoTaxAmounts({
    stored: args.stored,
    netAmount: args.netAmount,
    amount: args.amount,
    taxCodeId,
    codeRate,
    decimals: currency.data.decimalPlaces
  });
  if ("error" in resolved) return resolved;
  return {
    amount: resolved.amount,
    taxAmount: resolved.taxAmount,
    taxCodeId
  };
}

// RLS DELETE policy on memo restricts to status='Draft'.
/** Not published: `invoicing.memo.delete` also refuses a posted memo and releases a rental credit's periods. */
export async function deleteMemo(
  client: SupabaseClient<Database>,
  id: string,
  companyId: string
) {
  return requireAffected(
    client
      .from("memo")
      .delete()
      .eq("id", id)
      .eq("companyId", companyId)
      .select("id")
  );
}

// The party's available credit to draw on when clearing invoices alongside cash:
// their POSTED, balance-reducing memos with credit remaining. A customer's Credit
// memos reduce AR (apply to sales invoices); a supplier's Debit memos reduce AP
// (apply to purchase invoices). `remaining` = amount − Σ already applied (memo as
// settlement source). Drives the credits section of the invoice "Receive Payment"
// composer.
type AvailableMemoCredit = {
  id: string;
  memoId: string;
  direction: string;
  currencyCode: string;
  exchangeRate: number;
  amount: number;
  remaining: number;
  remainingDocument: number;
};

async function loadAvailableMemoCredits(
  client: SupabaseClient<Database>,
  companyId: string,
  side: "sales" | "purchase",
  partyId?: string,
  excludePaymentId?: string,
  currencyCode?: string
): Promise<AvailableMemoCredit[]> {
  const [memos, company] = await Promise.all([
    fetchAllFromTable<
      Omit<AvailableMemoCredit, "remaining" | "remainingDocument"> & {
        memoDate: string;
        postingDate: string | null;
      }
    >(
      client,
      "memo",
      "id, memoId, direction, currencyCode, exchangeRate, amount, memoDate, postingDate",
      (query) => {
        query = query
          .eq("companyId", companyId)
          .eq("status", "Posted")
          .eq("direction", side === "sales" ? "Credit" : "Debit");
        if (partyId)
          query =
            side === "sales"
              ? query.eq("customerId", partyId)
              : query.eq("supplierId", partyId);
        if (currencyCode) query = query.eq("currencyCode", currencyCode);
        return query.order("id");
      }
    ),
    client.from("company").select("companyGroupId").eq("id", companyId).single()
  ]);
  if (memos.error) throw new Error(memos.error.message);
  if (company.error || !company.data?.companyGroupId)
    throw new Error("Company currency configuration is missing");
  const currencies = await client
    .from("currency")
    .select("code, decimalPlaces")
    .eq("companyGroupId", company.data.companyGroupId);
  if (currencies.error) throw new Error(currencies.error.message);
  const decimals = new Map(
    (currencies.data ?? []).map((c) => [c.code, c.decimalPlaces])
  );
  if (currencyCode) requireCurrencyDecimals(decimals, currencyCode);
  if (!memos.data?.length) return [];
  const apps = await fetchAllFromTable<{
    memoId: string | null;
    sourceAmount: number | null;
    appliedAmount: number;
    fxGainLossAmount: number | null;
    appliedViaPaymentId: string | null;
    appliedViaPayment: { status: string } | null;
  }>(
    client,
    "invoiceSettlement",
    "memoId, sourceAmount, appliedAmount, fxGainLossAmount, appliedViaPaymentId, appliedViaPayment:payment!invoiceSettlement_appliedViaPaymentId_fkey(status), memo:memo!invoiceSettlement_memoId_fkey!inner(status)",
    (query) => {
      query = query
        .eq("companyId", companyId)
        .eq("memo.companyId", companyId)
        .eq("memo.status", "Posted")
        .eq("memo.direction", side === "sales" ? "Credit" : "Debit");
      if (partyId)
        query =
          side === "sales"
            ? query.eq("memo.customerId", partyId)
            : query.eq("memo.supplierId", partyId);
      if (currencyCode) query = query.eq("memo.currencyCode", currencyCode);
      return query.order("id");
    }
  );
  if (apps.error) throw new Error(apps.error.message);
  const refunds = await fetchAllFromTable<{
    targetMemoId: string | null;
    paymentId: string | null;
    sourceAmount: number | null;
    appliedAmount: number;
    payment: { status: string } | null;
  }>(
    client,
    "invoiceSettlement",
    "targetMemoId, paymentId, sourceAmount, appliedAmount, payment:payment!invoiceSettlement_paymentId_fkey(status), targetMemo:memo!invoiceSettlement_targetMemoId_fkey!inner(status)",
    (query) => {
      query = query
        .eq("companyId", companyId)
        .eq("targetMemo.companyId", companyId)
        .eq("targetMemo.status", "Posted")
        .eq("targetMemo.direction", side === "sales" ? "Credit" : "Debit");
      if (partyId)
        query = query.eq(
          side === "sales" ? "targetMemo.customerId" : "targetMemo.supplierId",
          partyId
        );
      if (currencyCode)
        query = query.eq("targetMemo.currencyCode", currencyCode);
      return query.order("id");
    }
  );
  if (refunds.error) throw new Error(refunds.error.message);
  const reservedRefunds = refunds.data.filter(
    (row) =>
      row.targetMemoId &&
      !(excludePaymentId && row.paymentId === excludePaymentId) &&
      ["Draft", "Posted"].includes(row.payment?.status ?? "")
  );
  // Memo availability reserves competing Draft applications as well as Posted
  // ones; sharing the arithmetic must not change this eligibility policy.
  const reserved = apps.data.filter(
    (row) =>
      row.memoId &&
      !(excludePaymentId && row.appliedViaPaymentId === excludePaymentId) &&
      (!row.appliedViaPaymentId ||
        ["Draft", "Posted"].includes(row.appliedViaPayment?.status ?? ""))
  );
  const sources = remainingFundingSources(
    memos.data.map((memo) => ({
      ...memo,
      totalAmount: memo.amount,
      paymentDate: memo.memoDate
    })),
    [
      ...reserved.map((row) => ({
        ...row,
        paymentId: row.memoId,
        sourcePaymentId: null
      })),
      ...reservedRefunds.map((row) => ({
        ...row,
        paymentId: row.targetMemoId,
        sourcePaymentId: null,
        fxGainLossAmount: 0
      }))
    ],
    decimals,
    side === "sales"
  );
  const remaining = new Map(
    sources.map((source) => [source.paymentId, source])
  );
  return memos.data.flatMap((memo) => {
    const source = remaining.get(memo.id);
    return source
      ? [
          {
            id: memo.id,
            memoId: memo.memoId,
            direction: memo.direction,
            currencyCode: memo.currencyCode,
            exchangeRate: memo.exchangeRate,
            amount: toBaseAmount(
              Number(memo.amount),
              Number(memo.exchangeRate)
            ),
            remaining: source.remainingBase,
            remainingDocument: source.remainingDocument
          }
        ]
      : [];
  });
}

export async function getAvailableCreditsForParty(
  client: SupabaseClient<Database>,
  companyId: string,
  party:
    | { side: "sales"; customerId: string }
    | { side: "purchase"; supplierId: string },
  excludePaymentId?: string,
  currencyCode?: string
): Promise<{ data: AvailableMemoCredit[] | null; error: unknown }> {
  try {
    return {
      data: await loadAvailableMemoCredits(
        client,
        companyId,
        party.side,
        party.side === "sales" ? party.customerId : party.supplierId,
        excludePaymentId,
        currencyCode
      ),
      error: null
    };
  } catch (error) {
    return { data: null, error };
  }
}

export async function getCompanyHasOpenCredits(
  client: SupabaseClient<Database>,
  companyId: string,
  side: "sales" | "purchase"
): Promise<boolean> {
  try {
    return (await loadAvailableMemoCredits(client, companyId, side)).length > 0;
  } catch {
    return false;
  }
}

/**
 * The credit applications currently staged on a (Draft) payment — drives the
 * composer's pre-fill so a staged credit stays visible and editable instead of
 * silently vanishing from the available list.
 */
export async function getStagedCreditsForPayment(
  client: SupabaseClient<Database>,
  paymentId: string,
  side: "sales" | "purchase",
  companyId?: string
): Promise<{
  data:
    | {
        memoId: string;
        invoiceId: string;
        amount: number;
        sourceAmount: number | null;
      }[]
    | null;
  error: unknown;
}> {
  let query = client
    .from("invoiceSettlement")
    .select(
      "memoId, targetSalesInvoiceId, targetPurchaseInvoiceId, appliedAmount, sourceAmount"
    )
    .eq("appliedViaPaymentId", paymentId);
  if (companyId) query = query.eq("companyId", companyId);
  const apps = await query;
  if (apps.error) return { data: null, error: apps.error };
  const rows = (apps.data ?? []) as Array<{
    memoId: string | null;
    targetSalesInvoiceId: string | null;
    targetPurchaseInvoiceId: string | null;
    appliedAmount: number;
    sourceAmount: number | null;
  }>;
  const data = rows
    .map((r) => ({
      memoId: r.memoId ?? "",
      invoiceId:
        side === "sales"
          ? (r.targetSalesInvoiceId ?? "")
          : (r.targetPurchaseInvoiceId ?? ""),
      amount: Number(r.appliedAmount),
      sourceAmount: r.sourceAmount
    }))
    .filter((r) => r.memoId && r.invoiceId);
  return { data, error: null };
}

/**
 * Apply posted credits to invoices — additive insert of memo-sourced
 * invoiceSettlement rows (the credits half of the "Receive Payment" composer).
 * GL-neutral (the memos already posted their own journals), so no journal here;
 * caps are validated under FOR UPDATE locks. Each application matches the memo's
 * exchange rate to the invoice's (v1 requires equal rates — no cross-rate FX on
 * credit application).
 */
export async function applyCreditsToInvoices(
  db: Kysely<KyselyDatabase>,
  args: {
    paymentId: string;
    companyId: string;
    createdBy: string;
    appliedDate: string;
    side: "sales" | "purchase";
    applications: {
      memoId: string;
      invoiceId: string;
      amount: number;
      sourceAmount?: number;
    }[];
  }
) {
  return db.transaction().execute(async (trx) => {
    const payment = await trx
      .selectFrom("payment")
      .selectAll()
      .where("id", "=", args.paymentId)
      .where("companyId", "=", args.companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!payment) throw new Error("Payment not found");
    if (payment.status !== "Draft")
      throw new Error(
        "Credit applications can only be edited while the payment is Draft"
      );
    const isAR = args.side === "sales";
    if ((payment.paymentType === "Receipt") !== isAR)
      throw new Error("Payment and invoice side must match");
    const partyId = isAR ? payment.customerId : payment.supplierId;
    if (!partyId) throw new Error("Payment party is required");
    const { currencyDecimals } = await loadTransactionCurrency(
      trx,
      args.companyId,
      payment.currencyCode
    );
    if (!args.applications.length) {
      await trx
        .deleteFrom("invoiceSettlement")
        .where("appliedViaPaymentId", "=", args.paymentId)
        .where("companyId", "=", args.companyId)
        .execute();
      return;
    }
    const ids = [...new Set(args.applications.map((a) => a.invoiceId))].sort();
    const memoIds = [...new Set(args.applications.map((a) => a.memoId))].sort();
    const invoices = await loadTransactionInvoices(
      trx,
      args.companyId,
      ids,
      isAR,
      payment.currencyCode,
      partyId,
      currencyDecimals
    );
    const memos = await trx
      .selectFrom("memo")
      .selectAll()
      .where("companyId", "=", args.companyId)
      .where("id", "in", memoIds)
      .orderBy("id")
      .forUpdate()
      .execute();
    const [prior, cash] = await Promise.all([
      loadTransactionMemoConsumption(
        trx,
        args.companyId,
        memoIds,
        args.paymentId
      ),
      trx
        .selectFrom("invoiceSettlement")
        .selectAll()
        .where("companyId", "=", args.companyId)
        .where("paymentId", "=", args.paymentId)
        .execute()
    ]);
    for (const row of cash) {
      const id = isAR ? row.targetSalesInvoiceId : row.targetPurchaseInvoiceId;
      const invoice = id ? invoices.get(id) : undefined;
      if (!invoice) continue;
      const reserved = reduceInvoiceSettlements(
        [row],
        invoice.exchangeRate,
        currencyDecimals
      );
      invoice.remainingDocument = toDocumentAmount(
        invoice.remainingDocument - reserved.document,
        1,
        currencyDecimals
      );
      invoice.remainingBase = round(invoice.remainingBase - reserved.base);
    }
    for (const id of memoIds) {
      const memo = memos.find((m) => m.id === id);
      if (!memo || memo.status !== "Posted")
        throw new Error("Only posted credits can be applied");
      if (memo.direction !== (isAR ? "Credit" : "Debit"))
        throw new Error("Memo direction does not reduce this invoice balance");
      if ((isAR ? memo.customerId : memo.supplierId) !== partyId)
        throw new Error("Memo and payment party must match");
      if (memo.currencyCode !== payment.currencyCode)
        throw new Error("Memo and payment currency must match");
    }
    const sources = new Map(
      remainingFundingSources(
        memos.map((memo) => ({
          ...memo,
          totalAmount: memo.amount,
          paymentDate: memo.memoDate
        })),
        prior.map((row) => ({
          ...row,
          paymentId: row.memoId ?? row.targetMemoId,
          sourcePaymentId: null,
          fxGainLossAmount: row.targetMemoId ? 0 : row.fxGainLossAmount
        })),
        new Map([[payment.currencyCode, currencyDecimals]]),
        isAR
      ).map((source) => [source.paymentId, source])
    );
    const values: Database["public"]["Tables"]["invoiceSettlement"]["Insert"][] =
      [];
    for (const app of args.applications) {
      const source = sources.get(app.memoId);
      if (!source) throw new Error("Credit has no remaining funding balance");
      const invoice = invoices.get(app.invoiceId);
      if (!invoice)
        throw new Error(`Invoice ${app.invoiceId} balance not found`);
      if (source.exchangeRate !== invoice.exchangeRate)
        throw new Error("Applying a credit requires matching exchange rates");
      if (!Number.isFinite(app.amount) || app.amount < 0)
        throw new Error("Applied amount must be nonnegative and finite");
      const sourceAmount =
        app.sourceAmount ??
        (app.amount === source.remainingBase
          ? source.remainingDocument
          : app.amount === invoice.remainingBase
            ? invoice.remainingDocument
            : toDocumentAmount(
                app.amount,
                invoice.exchangeRate,
                currencyDecimals
              ));
      if (sourceAmount <= 0)
        throw new Error("Applied document amount must be greater than zero");
      const result = allocatePaymentFunding({
        currentPayment: source,
        priorSources: [],
        currencyDecimals,
        isAR,
        requests: [
          {
            targetId: app.invoiceId,
            targetExchangeRate: invoice.exchangeRate,
            remainingDocument: invoice.remainingDocument,
            remainingBase: invoice.remainingBase,
            requestedDocumentPrincipal: sourceAmount,
            discountAmount: 0,
            writeOffAmount: 0
          }
        ]
      });
      const allocated = result.applications[0];
      sources.set(app.memoId, { ...source, ...result.sourceRemainders[0] });
      invoice.remainingDocument = toDocumentAmount(
        invoice.remainingDocument - sourceAmount,
        1,
        currencyDecimals
      );
      invoice.remainingBase = round(
        invoice.remainingBase - allocated.appliedAmount
      );
      values.push({
        memoId: app.memoId,
        appliedViaPaymentId: args.paymentId,
        companyId: args.companyId,
        createdBy: args.createdBy,
        targetSalesInvoiceId: isAR ? app.invoiceId : null,
        targetPurchaseInvoiceId: isAR ? null : app.invoiceId,
        sourceAmount: allocated.sourceAmount,
        appliedAmount: allocated.appliedAmount,
        discountAmount: 0,
        writeOffAmount: 0,
        sourceExchangeRate: source.exchangeRate,
        targetExchangeRate: invoice.exchangeRate,
        // Matching-snapshot memo applications are GL-neutral.
        fxGainLossAmount: 0,
        appliedDate: args.appliedDate
      });
    }
    await trx
      .deleteFrom("invoiceSettlement")
      .where("appliedViaPaymentId", "=", args.paymentId)
      .where("companyId", "=", args.companyId)
      .execute();
    if (values.length)
      await trx.insertInto("invoiceSettlement").values(values).execute();
  });
}

// Tie-out RPCs (migration 20260519140000_ar-ap-tie-out)

export async function getArTieOut(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string
) {
  return client
    .rpc("get_ar_tie_out", {
      _company_id: companyId,
      _as_of_date: asOfDate
    })
    .single();
}

export async function getApTieOut(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string
) {
  return client
    .rpc("get_ap_tie_out", {
      _company_id: companyId,
      _as_of_date: asOfDate
    })
    .single();
}

export function getArOpenByCustomer(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string
) {
  return client.rpc("get_ar_open_by_customer", {
    _company_id: companyId,
    _as_of_date: asOfDate
  });
}

export function getApOpenBySupplier(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string
) {
  return client.rpc("get_ap_open_by_supplier", {
    _company_id: companyId,
    _as_of_date: asOfDate
  });
}

// Aging RPCs (migration 20260519150000_ar-ap-aging)

export type AgingOptions = {
  agingMethod?: "dueDate" | "documentDate";
  bucketDays?: [number, number, number];
};

function parseBuckets(raw: string | null): [number, number, number] {
  const parts = (raw ?? "").split(",").map((n) => Number.parseInt(n, 10));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n > 0)) {
    return [parts[0], parts[1], parts[2]];
  }
  return [30, 60, 90];
}

/** A `YYYY-MM-DD` calendar date, or null for anything else. */
function parseIsoDate(raw: string | null): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  try {
    return parseDate(raw).toString();
  } catch {
    return null;
  }
}

/**
 * The AR/AP aging pages, the receivables/payables workbenches and their CSV
 * downloads all read the same three query params, so they parse them here:
 * `asOfDate` (default: today in the company's time zone), `agingMethod` and
 * `bucketDays` ("30,60,90"). A bad value falls back to the default — a stale
 * bookmark must not 500.
 */
export async function getAgingParams(
  client: SupabaseClient<Database>,
  companyId: string,
  request: Request
) {
  const url = new URL(request.url);
  const asOfDate =
    parseIsoDate(url.searchParams.get("asOfDate")) ??
    datetime.today(await getCompanyTimeZone(client, companyId)).toString();
  const agingMethod: "dueDate" | "documentDate" =
    url.searchParams.get("agingMethod") === "documentDate"
      ? "documentDate"
      : "dueDate";
  const bucketDays = parseBuckets(url.searchParams.get("bucketDays"));
  return { asOfDate, agingMethod, bucketDays };
}

export function getArAging(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string,
  options: AgingOptions = {}
) {
  const [b1, b2, b3] = options.bucketDays ?? [30, 60, 90];
  return client.rpc("get_ar_aging", {
    _company_id: companyId,
    _as_of_date: asOfDate,
    _aging_method: options.agingMethod ?? "dueDate",
    _bucket1: b1,
    _bucket2: b2,
    _bucket3: b3
  });
}

export function getApAging(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string,
  options: AgingOptions = {}
) {
  const [b1, b2, b3] = options.bucketDays ?? [30, 60, 90];
  return client.rpc("get_ap_aging", {
    _company_id: companyId,
    _as_of_date: asOfDate,
    _aging_method: options.agingMethod ?? "dueDate",
    _bucket1: b1,
    _bucket2: b2,
    _bucket3: b3
  });
}

/**
 * What Draft payments apply to each purchase invoice, in base: the invoice is
 * paid by it only once the payment posts. A memo counts when it is Posted and
 * applied through a Draft payment.
 */
export async function getApPendingPayments(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<Map<string, number>> {
  // Driven from the few Draft payments (a partial index), joined to their
  // settlements by each indexed column, so no company-wide settlement scan.
  const settled = [
    "appliedAmount",
    "discountAmount",
    "writeOffAmount",
    "targetPurchaseInvoiceId"
  ] as const;
  const cash = db
    .selectFrom("payment as p")
    .innerJoin("invoiceSettlement as s", (join) =>
      join
        .onRef("s.paymentId", "=", "p.id")
        .onRef("s.companyId", "=", "p.companyId")
    )
    .select(settled.map((column) => `s.${column}` as const))
    .where("p.companyId", "=", companyId)
    .where("p.status", "=", "Draft")
    .where("s.targetPurchaseInvoiceId", "is not", null);
  const memos = db
    .selectFrom("payment as p")
    .innerJoin("invoiceSettlement as s", (join) =>
      join
        .onRef("s.appliedViaPaymentId", "=", "p.id")
        .onRef("s.companyId", "=", "p.companyId")
    )
    .innerJoin("memo as m", (join) =>
      join
        .onRef("m.id", "=", "s.memoId")
        .onRef("m.companyId", "=", "s.companyId")
    )
    .select(settled.map((column) => `s.${column}` as const))
    .where("p.companyId", "=", companyId)
    .where("p.status", "=", "Draft")
    .where("m.status", "=", "Posted")
    .where("s.targetPurchaseInvoiceId", "is not", null);
  const rows = await db
    .selectFrom(cash.unionAll(memos).as("pending"))
    .select([
      "pending.targetPurchaseInvoiceId as invoiceId",
      sql<number>`SUM(pending."appliedAmount" + pending."discountAmount" + pending."writeOffAmount")`.as(
        "pendingInBase"
      )
    ])
    .groupBy("pending.targetPurchaseInvoiceId")
    .execute();
  return new Map(
    rows.map((row) => [row.invoiceId!, Number(row.pendingInBase)])
  );
}

export function getAgingUnappliedPayments(
  client: SupabaseClient<Database>,
  companyId: string,
  asOfDate: string,
  side: "ar" | "ap"
) {
  return client.rpc("get_aging_unapplied_payments", {
    _company_id: companyId,
    _as_of_date: asOfDate,
    _side: side
  });
}

/**
 * Documents a payment can be a deposit for — or a refund of: every open sales
 * order and Draft/Active rental agreement (a new customer deposit), every open
 * purchase order (a new supplier prepayment), plus every document a posted
 * deposit already references (a refund of a Closed agreement's deposit, of a
 * completed order's prepayment) and any ids the caller must keep listed. Loaded
 * company-wide with the party on each row because the form's party can change
 * before the payment is saved; the picker narrows to that party.
 */
export async function getDepositDocuments(
  client: SupabaseClient<Database>,
  companyId: string,
  keepSalesOrderIds: (string | null | undefined)[] = [],
  keepPurchaseOrderIds: (string | null | undefined)[] = []
): Promise<DepositDocument[]> {
  const [
    deposits,
    rentalAgreements,
    openOrders,
    contracts,
    prepayments,
    openPurchaseOrders
  ] = await Promise.all([
    client
      .from("payment")
      .select("salesOrderId")
      .eq("companyId", companyId)
      .eq("paymentType", "Receipt")
      .eq("status", "Posted")
      .not("salesOrderId", "is", null),
    fetchAllFromTable<
      Pick<
        Database["public"]["Tables"]["rentalAgreement"]["Row"],
        "id" | "rentalAgreementId" | "customerId" | "status"
      >
    >(
      client,
      "rentalAgreement",
      "id, rentalAgreementId, customerId, status",
      (query) =>
        query
          .eq("companyId", companyId)
          .order("rentalAgreementId", { ascending: false })
          .order("id")
    ),
    fetchAllFromTable<{
      id: string;
      salesOrderId: string;
      customerId: string;
      status: string;
    }>(client, "salesOrder", "id, salesOrderId, customerId, status", (query) =>
      query
        .eq("companyId", companyId)
        .in("status", [...OPEN_SALES_ORDER_STATUSES])
        .order("salesOrderId", { ascending: false })
    ),
    // A contract deposit receives a progress or performance-based payment.
    fetchAllFromTable<
      Pick<
        Database["public"]["Tables"]["customerContract"]["Row"],
        "id" | "customerContractId" | "customerId" | "status"
      >
    >(
      client,
      "customerContract",
      "id, customerContractId, customerId, status",
      (query) =>
        query
          .eq("companyId", companyId)
          .order("customerContractId", { ascending: false })
          .order("id")
    ),
    fetchAllRecords(() =>
      client
        .rpc("get_supplier_prepayment_refund_currencies", {
          _company_id: companyId
        })
        .order("purchaseOrderId")
    ),
    fetchAllFromTable<{
      id: string;
      purchaseOrderId: string;
      supplierId: string;
      status: string;
    }>(
      client,
      "purchaseOrder",
      "id, purchaseOrderId, supplierId, status",
      (query) =>
        query
          .eq("companyId", companyId)
          .in("status", [...OPEN_PURCHASE_ORDER_STATUSES])
          .order("purchaseOrderId", { ascending: false })
    )
  ]);
  const firstError =
    deposits.error ??
    rentalAgreements.error ??
    openOrders.error ??
    contracts.error ??
    prepayments.error ??
    openPurchaseOrders.error;
  if (firstError) throw new Error(firstError.message);
  const refundableCurrencies = new Map(
    (prepayments.data ?? []).map((order) => [
      order.purchaseOrderId,
      order.refundableCurrencyCodes
    ])
  );
  const listed = new Set((openOrders.data ?? []).map((order) => order.id));
  const missingOrderIds = [
    ...new Set(
      [
        ...(deposits.data ?? []).map((deposit) => deposit.salesOrderId),
        ...keepSalesOrderIds
      ].filter((id): id is string => Boolean(id) && !listed.has(id!))
    )
  ];
  const listedPurchase = new Set(
    (openPurchaseOrders.data ?? []).map((order) => order.id)
  );
  const missingPurchaseOrderIds = [
    ...new Set(
      [
        ...(prepayments.data ?? []).map((p) => p.purchaseOrderId),
        ...keepPurchaseOrderIds
      ].filter((id): id is string => Boolean(id) && !listedPurchase.has(id!))
    )
  ];
  const [closedOrders, closedPurchaseOrders] = await Promise.all([
    missingOrderIds.length
      ? client
          .from("salesOrder")
          .select("id, salesOrderId, customerId, status")
          .eq("companyId", companyId)
          .in("id", missingOrderIds)
      : { data: [], error: null },
    fetchAllByIds<{
      id: string;
      purchaseOrderId: string;
      supplierId: string;
      status: string;
    }>(missingPurchaseOrderIds, (batch) =>
      client
        .from("purchaseOrder")
        .select("id, purchaseOrderId, supplierId, status")
        .eq("companyId", companyId)
        .in("id", batch)
        .order("id")
    )
  ]);
  if (closedOrders.error) throw new Error(closedOrders.error.message);
  if (closedPurchaseOrders.error)
    throw new Error(closedPurchaseOrders.error.message);
  return [
    ...(rentalAgreements.data ?? []).map((agreement) => ({
      id: agreement.id,
      readableId: agreement.rentalAgreementId,
      partyId: agreement.customerId,
      kind: "rentalAgreement" as const,
      status: agreement.status,
      open: agreement.status === "Draft" || agreement.status === "Active"
    })),
    ...(contracts.data ?? []).map((contract) => ({
      id: contract.id,
      readableId: contract.customerContractId,
      partyId: contract.customerId,
      kind: "customerContract" as const,
      status: contract.status,
      open: contract.status === "Draft" || contract.status === "Active"
    })),
    ...[...(openOrders.data ?? []), ...(closedOrders.data ?? [])].map(
      (order) => ({
        id: order.id,
        readableId: order.salesOrderId,
        partyId: order.customerId,
        kind: "salesOrder" as const,
        status: order.status,
        open: listed.has(order.id)
      })
    ),
    ...[
      ...(openPurchaseOrders.data ?? []),
      ...(closedPurchaseOrders.data ?? [])
    ].map((order) => ({
      id: order.id,
      readableId: order.purchaseOrderId,
      partyId: order.supplierId,
      kind: "purchaseOrder" as const,
      status: order.status,
      open: listedPurchase.has(order.id),
      refundableCurrencyCodes: refundableCurrencies.get(order.id) ?? []
    }))
  ];
}

class PaymentExchangeRateRequired extends defineServiceError(
  "PaymentExchangeRateRequired",
  "validation"
) {}

/** A blank rate can keep the saved value only in the same currency. */
export async function validatePaymentDraft(
  client: SupabaseClient<Database>,
  companyId: string,
  payment: z.infer<typeof paymentUpdateValidator>,
  saved?: Tables["payment"]["Row"]
) {
  if (saved && saved.status !== "Draft") {
    return new RuleError({ message: "Only draft payments can be edited" });
  }
  const depositError = await checkDepositDocument(
    client,
    companyId,
    payment,
    // Turning a refund into a deposit creates a new deposit.
    saved?.paymentType === payment.paymentType ? saved : undefined
  );
  if (depositError) return new ValidationError({ message: depositError });
  const currency = await validatePaymentCurrency(
    client,
    companyId,
    payment.currencyCode
  );
  if (isServiceError(currency)) return currency;
  if (saved && saved.currencyCode !== payment.currencyCode) {
    if (payment.currencyCode === currency.baseCurrencyCode)
      return { exchangeRate: 1 };
    if (payment.exchangeRate === undefined) {
      return new PaymentExchangeRateRequired({
        message: "Enter an exchange rate for the new payment currency."
      });
    }
  }
  return { exchangeRate: payment.exchangeRate };
}

/**
 * Checks the document a payment names as its deposit or the deposit it
 * refunds: it must be this company's and the payment's party's, and a NEW
 * deposit can only be taken against an open document — an open sales or
 * purchase order, or a Draft/Active rental agreement or contract. A customer
 * deposit is taken by a Receipt and refunded by a Disbursement; a supplier
 * prepayment is taken by a Disbursement and refunded by a Receipt. The
 * payment's own saved link stays valid after its document closes, as the
 * picker keeps it listed. Returns the error for the picker's field, or null
 * when the reference is fine (or absent).
 */
async function checkDepositDocument(
  client: SupabaseClient<Database>,
  companyId: string,
  payment: z.infer<typeof paymentUpdateValidator>,
  saved?: Tables["payment"]["Row"]
): Promise<string | null> {
  const { salesOrderId, rentalAgreementId, customerContractId, customerId } =
    payment;
  if (payment.purchaseOrderId) {
    // The validator already requires a supplier for a prepayment.
    if (!payment.supplierId)
      return "Only a supplier payment can be a prepayment";
    // Keeping the saved link needs no View permission on the document.
    if (
      saved?.purchaseOrderId === payment.purchaseOrderId &&
      saved.supplierId === payment.supplierId
    )
      return null;
    const order = await client
      .from("purchaseOrder")
      .select("supplierId, status")
      .eq("id", payment.purchaseOrderId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (order.error) throw new Error(order.error.message);
    if (!order.data) return "The purchase order was not found";
    if (order.data.supplierId !== payment.supplierId)
      return "The purchase order belongs to a different supplier";
    if (
      payment.paymentType !== "Disbursement" ||
      (OPEN_PURCHASE_ORDER_STATUSES as readonly string[]).includes(
        order.data.status
      )
    )
      return null;
    return `The purchase order is ${order.data.status} and cannot take a new prepayment`;
  }
  if (!salesOrderId && !rentalAgreementId && !customerContractId) return null;
  // The validator already requires a customer for a deposit.
  if (!customerId) return "Only a customer payment can be a deposit";
  const unchanged = salesOrderId
    ? salesOrderId === saved?.salesOrderId
    : rentalAgreementId
      ? rentalAgreementId === saved?.rentalAgreementId
      : customerContractId === saved?.customerContractId;
  if (unchanged && customerId === saved?.customerId) return null;

  const document = salesOrderId
    ? await client
        .from("salesOrder")
        .select("customerId, status")
        .eq("id", salesOrderId)
        .eq("companyId", companyId)
        .maybeSingle()
    : rentalAgreementId
      ? await client
          .from("rentalAgreement")
          .select("customerId, status")
          .eq("id", rentalAgreementId)
          .eq("companyId", companyId)
          .maybeSingle()
      : await client
          .from("customerContract")
          .select("customerId, status")
          .eq("id", customerContractId!)
          .eq("companyId", companyId)
          .maybeSingle();
  if (document.error) throw new Error(document.error.message);
  if (!document.data) return "The deposit document was not found";
  if (document.data.customerId !== customerId) {
    return "The deposit document belongs to a different customer";
  }

  if (payment.paymentType !== "Receipt") return null;

  const status = document.data.status as string;
  const open = salesOrderId
    ? (OPEN_SALES_ORDER_STATUSES as readonly string[]).includes(status)
    : status === "Draft" || status === "Active";
  if (open) return null;
  return salesOrderId
    ? `The sales order is ${status} and cannot take a new deposit`
    : rentalAgreementId
      ? `The rental agreement is ${status} and cannot take a new deposit`
      : `The contract is ${status} and cannot take a new deposit`;
}

/**
 * One field set on several invoices, as a Properties panel posts it: `ids`
 * repeats in a form, and an empty `value` clears the field.
 */
export function fieldUpdate<const F extends readonly [string, ...string[]]>(
  fields: F
) {
  return z.object({
    ids: zfd.repeatableOfType(z.string().min(1)),
    field: z.enum(fields),
    value: z.string().nullish()
  });
}

/** What a sales-rule check found: the violation modal's payload. */
export type SalesRuleCheck = {
  violations: Violation[];
  ruleNames: Record<string, string>;
};

// --- Sales invoices -----------------------------------------------------------

/** A Draft sales invoice this company owns, or why it cannot be changed. */
export async function unlockedSalesInvoice(
  ctx: ServiceContext,
  invoiceId: string,
  message: string
) {
  const refused = await refuseUnlessOwned(ctx, "salesInvoice", {
    id: invoiceId
  });
  if (refused) return refused;
  const invoice = await getSalesInvoice(ctx.asCaller.supabase, invoiceId);
  if (invoice.error) {
    return new InternalError({
      message: "Failed to load sales invoice",
      cause: invoice.error
    });
  }
  if (isSalesInvoiceLocked(invoice.data.status)) {
    return new RuleError({ message: message });
  }
  return null;
}

// Both tables hold `status`, the party currency and the audit columns; a cast
// to one of them only names a table for supabase-js and Kysely.
type InvoiceTable = "salesInvoice" | "purchaseInvoice";

/** The columns a field write sets, on the kind of invoice that holds them. */
type InvoiceWrite =
  | { table: "salesInvoice"; changes: Tables["salesInvoice"]["Update"] }
  | { table: "purchaseInvoice"; changes: Tables["purchaseInvoice"]["Update"] };

/** The columns both kinds of invoice hold, with one type. */
type SharedInvoiceChanges = Pick<
  Tables["salesInvoice"]["Update"] & Tables["purchaseInvoice"]["Update"],
  "dateIssued" | "paymentTermId" | "dateDue" | "currencyCode" | "exchangeRate"
>;

/** The dates a posted invoice still takes; every other field needs a Draft. */
const POSTED_INVOICE_FIELDS = ["dateIssued", "dateDue", "datePaid"];

/** The refusal of a field a posted invoice no longer takes. */
const LOCKED_INVOICE_MESSAGES: Record<InvoiceTable, string> = {
  salesInvoice: "Cannot modify a locked sales invoice.",
  purchaseInvoice: "Cannot modify a confirmed purchase invoice."
};

/** The text fields of each kind of invoice: an empty value clears one. */
const SALES_INVOICE_TEXT_FIELDS = [
  "invoiceCustomerContactId",
  "invoiceCustomerLocationId",
  "locationId",
  "customerReference",
  "dateDue",
  "datePaid"
] as const;
const PURCHASE_INVOICE_TEXT_FIELDS = [
  "supplierId",
  "invoiceSupplierContactId",
  "invoiceSupplierLocationId",
  "locationId",
  "supplierReference",
  "dateDue",
  "datePaid"
] as const;

function isOneOf<T extends string>(
  list: readonly T[],
  value: string
): value is T {
  return list.some((item) => item === value);
}

/**
 * The id fields an invoice field write takes, and the table each names. Their
 * foreign keys name the id alone, so they accept another company's row.
 */
const INVOICE_FIELD_REFERENCES: Partial<
  Record<string, Parameters<typeof refuseUnlessOwned>[1]>
> = {
  paymentTermId: "paymentTerm",
  locationId: "location",
  invoiceCustomerContactId: "customerContact",
  invoiceCustomerLocationId: "customerLocation",
  invoiceSupplierContactId: "supplierContact",
  invoiceSupplierLocationId: "supplierLocation",
  supplierId: "supplier"
};

/**
 * Set one field on invoices of either kind. The party field (invoice customer
 * or supplier) cannot be cleared, must be the company's and brings its
 * currency; any other field takes the columns `invoiceWrite` gives.
 * The issue, due and paid dates are written on posted invoices too; every
 * other field only on Drafts (`writeDraftInvoices`). A sales invoice's
 * customer is `changeSalesInvoiceCustomer`'s.
 */
export async function updateInvoiceField(
  ctx: ServiceContext,
  table: InvoiceTable,
  { ids, field, value }: { ids: string[]; field: string; value?: string | null }
) {
  const write = await invoiceWrite(ctx, table, ids, field, value);
  if (write instanceof Error) return write;
  if (POSTED_INVOICE_FIELDS.includes(field)) {
    return writeInvoiceDates(ctx, ids, write);
  }
  return writeDraftInvoices(ctx, ids, write);
}

/** The columns one field write sets on `table`'s invoices, or why not. */
async function invoiceWrite(
  ctx: ServiceContext,
  table: InvoiceTable,
  ids: string[],
  field: string,
  value?: string | null
): Promise<InvoiceWrite | ServiceError> {
  if (table === "salesInvoice" && field === "invoiceCustomerId") {
    if (!value) {
      return new ValidationError({ message: "Invoice customer is required" });
    }
    const currency = await partyCurrency(ctx, "customer", value);
    if (currency instanceof Error) return currency;
    return { table, changes: salesInvoiceCustomerChange(value, currency) };
  }
  if (table === "purchaseInvoice" && field === "invoiceSupplierId") {
    if (!value) {
      return new ValidationError({ message: "Invoice supplier is required" });
    }
    const currency = await partyCurrency(ctx, "supplier", value);
    if (currency instanceof Error) return currency;
    return { table, changes: purchaseInvoiceSupplierChange(value, currency) };
  }

  const shared = await invoiceFieldChanges(ctx, table, ids, field, value);
  if (shared instanceof Error) return shared;
  if (shared) return { table, changes: shared };

  const text = value || null;
  if (table === "salesInvoice" && isOneOf(SALES_INVOICE_TEXT_FIELDS, field)) {
    const changes: Tables["salesInvoice"]["Update"] = patchOf(field, text);
    return { table, changes };
  }
  if (
    table === "purchaseInvoice" &&
    isOneOf(PURCHASE_INVOICE_TEXT_FIELDS, field)
  ) {
    const changes: Tables["purchaseInvoice"]["Update"] = patchOf(field, text);
    return { table, changes };
  }
  return new ValidationError({ message: `An invoice has no ${field}` });
}

/**
 * The columns both kinds of invoice hold that one field write sets, null for
 * a field of one kind only, or why it is refused. A new issue date or payment
 * term recomputes the due date, so it takes one invoice; a new currency
 * brings today's exchange rate; the issue date, currency and exchange rate
 * cannot be cleared. An id must name a row of this company.
 */
async function invoiceFieldChanges(
  ctx: ServiceContext,
  table: InvoiceTable,
  ids: string[],
  field: string,
  value?: string | null
): Promise<SharedInvoiceChanges | ServiceError | null> {
  // The panels' issue date is required: a cleared one would keep the due
  // date it set.
  if (field === "dateIssued" && !value) {
    return new ValidationError({ message: "Invoice date is required" });
  }
  // Each invoice's due date follows its own issue date and term.
  const [invoiceId] = ids;
  const setsDueDate = field === "dateIssued" || field === "paymentTermId";
  if (setsDueDate && (ids.length !== 1 || !invoiceId)) {
    return new ValidationError({
      message: "Set the issue date or payment term on one invoice at a time"
    });
  }
  const reference = INVOICE_FIELD_REFERENCES[field];
  if (value && reference) {
    const refused = await refuseUnlessOwned(ctx, reference, { id: value });
    if (refused) return refused;
  }
  if (invoiceId && (field === "dateIssued" || field === "paymentTermId")) {
    return dueDateChanges(ctx, table, invoiceId, field, value);
  }
  if (field === "currencyCode") {
    if (!value) {
      return new ValidationError({ message: "Currency is required" });
    }
    const rate = await getExchangeRate(
      ctx.asCaller.supabase,
      ctx.company.id,
      value
    );
    if (rate.error) {
      return new InternalError({
        message: "Failed to get the exchange rate",
        cause: rate.error
      });
    }
    return { currencyCode: value, exchangeRate: rate.data };
  }
  if (field === "exchangeRate") {
    const exchangeRate = value?.trim() ? Number(value) : Number.NaN;
    if (!Number.isFinite(exchangeRate)) {
      return new ValidationError({
        message: "Exchange rate must be a number"
      });
    }
    return { exchangeRate };
  }
  return null;
}

/** A new issue date or payment term, with the due date they give. */
async function dueDateChanges(
  ctx: ServiceContext,
  table: InvoiceTable,
  invoiceId: string,
  field: "dateIssued" | "paymentTermId",
  value?: string | null
) {
  const companyId = ctx.company.id;
  const invoice = await ctx.asCaller.supabase
    .from(table as "salesInvoice")
    .select("dateIssued, paymentTermId")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (invoice.error) {
    return new InternalError({
      message: "Failed to load the invoice",
      cause: invoice.error
    });
  }
  if (!invoice.data) {
    return new NotFoundError({ message: "None of the invoices was found" });
  }
  const changes: SharedInvoiceChanges = patchOf(field, value || null);
  // Read the term as the system: the write is gated on invoicing, and the
  // term table needs accounting, sales or purchasing view, without which
  // the term would read as missing and the due date fall back to Net 30.
  // The read is scoped by companyId.
  const dateDue = await computeInvoiceDateDue(ctx.asSystem.supabase, {
    dateIssued: field === "dateIssued" ? value : invoice.data.dateIssued,
    paymentTermId:
      field === "paymentTermId" ? value : invoice.data.paymentTermId,
    companyId
  });
  return dateDue ? { ...changes, dateDue } : changes;
}

/**
 * Write a date a posted invoice still takes, with the caller's client. The
 * invoices it reached; none is a refusal: the ids are not the company's, or
 * the caller's RLS hides them.
 */
async function writeInvoiceDates(
  ctx: ServiceContext,
  ids: string[],
  write: InvoiceWrite
) {
  const client = ctx.asCaller.supabase;
  const audit = {
    updatedBy: ctx.auditUserId,
    updatedAt: datetime.timestamp()
  };
  const update = await (
    write.table === "salesInvoice"
      ? client.from("salesInvoice").update({ ...write.changes, ...audit })
      : client.from("purchaseInvoice").update({ ...write.changes, ...audit })
  )
    .in("id", ids)
    .eq("companyId", ctx.company.id)
    .select("id");
  if (update.error) {
    return new InternalError({
      message: "Failed to update the invoices",
      cause: update.error
    });
  }
  if (update.data.length === 0) {
    return new NotFoundError({ message: "None of the invoices was found" });
  }
  return { ids: update.data.map((row) => row.id) };
}

/**
 * Lock the company's invoices among `ids` `FOR UPDATE`, in id order, inside
 * `tx`'s transaction: their ids, or the refusal when none is found or any is
 * no longer a Draft. A post that claimed one first keeps the invoice it
 * posts.
 */
async function lockDraftInvoices(
  tx: ServiceContext,
  table: InvoiceTable,
  ids: string[]
) {
  const invoices = await tx.asSystem.pg
    .selectFrom(table as "salesInvoice")
    .select(["id", "status"])
    .where("id", "in", ids)
    .where("companyId", "=", tx.company.id)
    .orderBy("id")
    .forUpdate()
    .execute();
  if (invoices.length === 0) {
    return new NotFoundError({ message: "None of the invoices was found" });
  }
  if (invoices.some((invoice) => isSalesInvoiceLocked(invoice.status))) {
    return new RuleError({ message: LOCKED_INVOICE_MESSAGES[table] });
  }
  return invoices.map((invoice) => invoice.id);
}

/**
 * Write `changes` on invoices that are still Draft (`lockDraftInvoices`), as
 * the system. One transaction, so a refusal writes none of them.
 */
async function writeDraftInvoices(
  ctx: ServiceContext,
  ids: string[],
  write: InvoiceWrite
) {
  if (ids.length === 0) {
    return new NotFoundError({ message: "None of the invoices was found" });
  }
  const audit = {
    updatedBy: ctx.auditUserId,
    updatedAt: datetime.timestamp()
  };
  const settled = await ctx.transaction(async (tx) => {
    const reached = await lockDraftInvoices(tx, write.table, ids);
    if (reached instanceof Error) return reached;
    const db = tx.asSystem.pg;
    if (write.table === "salesInvoice") {
      await db
        .updateTable("salesInvoice")
        .set({ ...write.changes, ...audit })
        .where("id", "in", reached)
        .where("companyId", "=", ctx.company.id)
        .execute();
    } else {
      await db
        .updateTable("purchaseInvoice")
        .set({ ...write.changes, ...audit })
        .where("id", "in", reached)
        .where("companyId", "=", ctx.company.id)
        .execute();
    }
    return { ids: reached };
  });
  if (settled.isErr()) return settled.error;
  return settled.value;
}

/**
 * Set the customer of sales invoices that are still Draft
 * (`lockDraftInvoices`), and clear the ship-to of each whose customer
 * changes: a ship-to is one of the old customer's locations, which sales
 * rules would otherwise evaluate. One transaction, so a failed write keeps
 * both.
 */
export async function changeSalesInvoiceCustomer(
  ctx: ServiceContext,
  { ids, customerId }: { ids: string[]; customerId: string }
) {
  const companyId = ctx.company.id;
  if (ids.length === 0) {
    return new NotFoundError({ message: "None of the invoices was found" });
  }
  const audit = {
    updatedBy: ctx.auditUserId,
    updatedAt: datetime.timestamp()
  };
  const settled = await ctx.transaction(async (tx) => {
    const reached = await lockDraftInvoices(tx, "salesInvoice", ids);
    if (reached instanceof Error) return reached;
    const db = tx.asSystem.pg;
    // Read under the lock just taken.
    const customers = await db
      .selectFrom("salesInvoice")
      .select(["id", "customerId"])
      .where("id", "in", reached)
      .where("companyId", "=", companyId)
      .execute();
    const changed = customers
      .filter((invoice) => invoice.customerId !== customerId)
      .map((invoice) => invoice.id);
    if (changed.length > 0) {
      await db
        .updateTable("salesInvoiceShipment")
        .set({ customerLocationId: null, ...audit })
        .where("id", "in", changed)
        .where("companyId", "=", companyId)
        .execute();
    }
    await db
      .updateTable("salesInvoice")
      .set({ customerId, ...audit })
      .where("id", "in", reached)
      .where("companyId", "=", companyId)
      .execute();
    return { ids: reached };
  });
  if (settled.isErr()) return settled.error;
  return settled.value;
}

/**
 * A party's currency at today's rate, or null when it has none. Refused when
 * the party is not this company's.
 */
export async function partyCurrency(
  ctx: ServiceContext,
  table: "customer" | "supplier",
  id: string
) {
  const client = ctx.asCaller.supabase;
  // Read as the system: the write is gated on invoicing, and the party tables
  // need sales or purchasing view, which would hide the party.
  const party = await ctx.asSystem.supabase
    .from(table as "customer")
    .select("currencyCode")
    .eq("id", id)
    .eq("companyId", ctx.company.id)
    .maybeSingle();
  if (party.error) {
    return new InternalError({
      message: "Failed to load the invoice party",
      cause: party.error
    });
  }
  if (!party.data)
    return new NotFoundError({ message: `The ${table} was not found` });
  if (!party.data.currencyCode) return null;
  const rate = await getExchangeRate(
    client,
    ctx.company.id,
    party.data.currencyCode
  );
  if (rate.error) {
    return new InternalError({
      message: "Failed to get the exchange rate",
      cause: rate.error
    });
  }
  return { currencyCode: party.data.currencyCode, exchangeRate: rate.data };
}

/** A sales invoice line keeps only the target its type uses. */
function withInvoiceLineTarget<
  L extends {
    invoiceLineType: string;
    accountId?: string;
    assetId?: string;
    itemId?: string;
  }
>(line: L): L {
  if (line.invoiceLineType === "Fixed Asset") {
    return { ...line, accountId: undefined, itemId: undefined };
  }
  return { ...line, accountId: undefined, assetId: undefined };
}

/**
 * Check one sales invoice line's item against the sales rules at `shipTo`.
 * A blocked check is recorded against the line.
 */
export async function salesInvoiceLineGate(
  ctx: ServiceContext,
  args: {
    invoiceId: string;
    lineId: string | null;
    itemId: string;
    quantity: number;
    shipTo: { customerId: string | null; customerLocationId: string | null };
    acknowledged: boolean;
  }
): Promise<{ blocked: SalesRuleCheck | null; check: SalesRuleCheck }> {
  const found = await evaluateSalesRuleLines({
    client: ctx.asSystem.supabase,
    companyId: ctx.company.id,
    userId: ctx.auditUserId,
    surface: "salesInvoiceLine",
    lines: [
      {
        lineId: args.lineId ?? "new",
        itemId: args.itemId,
        quantity: args.quantity
      }
    ],
    customerId: args.shipTo.customerId,
    customerLocationId: args.shipTo.customerLocationId
  });
  const check = {
    violations: dedupeViolations(found.violations),
    ruleNames: found.ruleNames
  };
  if (
    check.violations.length === 0 ||
    !isBlocked(check.violations, args.acknowledged)
  ) {
    return { blocked: null, check };
  }
  await recordSalesInvoiceLineOutcome(ctx, args, "blocked", check);
  return { blocked: check, check };
}

/** Record a line check's outcome against the line it is about. */
export function recordSalesInvoiceLineOutcome(
  ctx: ServiceContext,
  line: { invoiceId: string; lineId: string | null; itemId: string },
  outcome: "blocked" | "acknowledged",
  check: SalesRuleCheck
) {
  return recordSalesRuleOutcome(ctx.asSystem.supabase, {
    companyId: ctx.company.id,
    userId: ctx.auditUserId,
    documentType: "salesInvoice",
    documentId: line.invoiceId,
    documentLineId: line.lineId,
    itemId: line.itemId,
    outcome,
    ...check
  });
}

/** The line as the column stores it: the discount as a 0–1 fraction. */
export function salesInvoiceLineRow<
  L extends { discountPercent?: number; invoiceLineType: string }
>(line: L): L {
  const row = withInvoiceLineTarget(line);
  return row.discountPercent === undefined
    ? row
    : { ...row, discountPercent: round(row.discountPercent / 100) };
}

export type StripeSendContext = {
  stripeAccountId: string;
  /** Resolved and linked by the preflight: it exists on the connected account. */
  stripeCustomerId: string;
};

/**
 * Resolve the Stripe customer the invoice will be billed to, and link it.
 *
 * Runs BEFORE the invoice is posted, so a customer that cannot be resolved
 * stops the post rather than leaving a posted invoice that was never sent.
 * The user's choice is never taken at face value: `linkStripeCustomerForBilling`
 * re-runs the resolution the modal showed and checks the action against the
 * connected account as it is now.
 */
export async function preflightStripeSend(
  ctx: ServiceContext,
  args: {
    invoiceId: string;
    customerContact?: string;
    stripeCustomerAction?: (typeof stripeCustomerActions)[number];
    stripeCustomerId?: string;
    stripeContactEmail?: string;
  }
): Promise<
  { ok: true; context: StripeSendContext } | { ok: false; message: string }
> {
  const serviceRole = ctx.asSystem.supabase;
  const { invoiceId } = args;
  if (!args.customerContact) {
    return { ok: false, message: "a customer contact is required" };
  }
  if (!args.stripeCustomerAction) {
    return { ok: false, message: "the Stripe customer was not confirmed" };
  }

  const [lines, shipment] = await Promise.all([
    getSalesInvoiceLines(serviceRole, invoiceId),
    getSalesInvoiceShipment(serviceRole, invoiceId)
  ]);
  // The same arithmetic the send reconciles against, so an invoice billable
  // only through its surcharges is not refused here as empty.
  const { total } = expectedConnectInvoiceTotal({
    lines: toStripeInvoiceLines(lines.data ?? []),
    shippingCost: shipment.data?.shippingCost ?? undefined
  });
  if (total <= 0) {
    return { ok: false, message: "Stripe cannot send a zero-amount invoice" };
  }

  const billingCustomerId = await getBillingCustomerId(
    serviceRole,
    invoiceId,
    ctx.company.id
  );
  if (!billingCustomerId) {
    return { ok: false, message: "this invoice has no customer to bill" };
  }

  const linked = await linkStripeCustomerForBilling({
    serviceRole,
    db: ctx.asSystem.pg,
    companyId: ctx.company.id,
    userId: ctx.auditUserId,
    billingCustomerId,
    customerContactId: args.customerContact,
    action: args.stripeCustomerAction,
    stripeCustomerId: args.stripeCustomerId,
    contactEmail: args.stripeContactEmail
  });
  if (!linked.ok) return linked;
  return {
    ok: true,
    context: {
      stripeAccountId: linked.stripeAccountId,
      stripeCustomerId: linked.stripeCustomerId
    }
  };
}

/**
 * Refuses to email an invoice to a contact that is not one of its billing
 * customer's, or has no email address.
 */
export async function refuseUnemailableInvoiceContact(
  client: SupabaseClient<Database>,
  args: {
    companyId: string;
    customerContactId: string;
    billingCustomerId: string | null;
  }
): Promise<ServiceError | null> {
  const contact = await client
    .from("customerContact")
    .select("customerId, contact(email)")
    .eq("id", args.customerContactId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (contact.error) {
    return new InternalError({
      message: "Failed to read the customer contact",
      cause: contact.error
    });
  }
  if (!contact.data || contact.data.customerId !== args.billingCustomerId) {
    return new RuleError({
      message: "The contact is not one of the invoice customer's contacts"
    });
  }
  return contact.data.contact && isEmailableContact(contact.data.contact)
    ? null
    : new RuleError({ message: "The contact has no email address" });
}

export const SALES_INVOICE_ALREADY_SENT = "This invoice has already been sent";
export const SALES_INVOICE_BEING_SENT = "This invoice is already being sent";

/**
 * Claims a person's send of a posted invoice and queues the
 * `sales-invoice-send` job that ends it: the invoice reads "Sending…" until
 * the mail server or Stripe answers. A job that cannot be queued ends the
 * claim with why, or the invoice would read "Sending…" until it timed out.
 */
export async function queueSalesInvoiceSend(
  ctx: ServiceContext,
  request: SalesInvoiceSendRequest
): Promise<ServiceError | null> {
  const invoice = {
    companyId: request.companyId,
    invoiceId: request.invoiceId
  };
  const queuedAt = datetime.timestamp();
  const claim = await claimSalesInvoiceSend(ctx.asSystem.pg, invoice, {
    queuedAt,
    sendVia: request.via
  });
  if (!claim.claimed) {
    return new RuleError({
      message:
        claim.reason === "sent"
          ? SALES_INVOICE_ALREADY_SENT
          : SALES_INVOICE_BEING_SENT
    });
  }

  try {
    await trigger("sales-invoice-send", { ...request, queuedAt });
    return null;
  } catch (cause) {
    const sendError = SALES_INVOICE_SEND_FAILED[request.via];
    const ended = await stampSalesInvoiceSendFailed(
      ctx.asSystem.supabase,
      invoice,
      { sendError, owner: { queuedAt } }
    );
    if (ended.error) {
      logger.error("Failed to record a failed sales invoice send", {
        ...invoice,
        error: ended.error
      });
    }
    return new InternalError({ message: sendError, cause });
  }
}

/**
 * File a posted invoice's PDF and send it. Past the post nothing is undone:
 * a failure stamps `sendError` on the invoice (so it shows "Not sent" with a
 * Send retry, as invoice automation does) and is returned as the warning.
 */
type SendPostedSalesInvoiceArgs = {
  invoiceId: string;
  notification: SalesInvoiceSendVia | null;
  customerContact?: string;
  cc?: string[];
  bcc?: string[];
  stripeSend: StripeSendContext | null;
  stripeDueDate?: string;
};

/**
 * Files the posted invoice's PDF and, when asked, emails it or sends it
 * through Stripe. A send through Stripe runs under the invoice's send lock,
 * as the recurring-billing job's and the send jobs' do, so a person's Post
 * and an automatic send never both reach the customer. An email is queued on
 * the `sales-invoice-send` job, which takes the lock itself; the queue
 * refuses an invoice already sent.
 */
export async function sendPostedSalesInvoice(
  ctx: ServiceContext,
  args: SendPostedSalesInvoiceArgs
): Promise<string | null> {
  if (args.notification !== "Stripe") {
    return fileAndSendPostedSalesInvoice(ctx, args);
  }
  const sent = await withSalesInvoiceSendLock(
    ctx.asSystem.pg,
    { companyId: ctx.company.id, invoiceId: args.invoiceId },
    () => fileAndSendPostedSalesInvoice(ctx, args)
  );
  return sent.locked ? sent.result : SALES_INVOICE_BEING_SENT;
}

async function fileAndSendPostedSalesInvoice(
  ctx: ServiceContext,
  args: SendPostedSalesInvoiceArgs
): Promise<string | null> {
  const { invoiceId, notification } = args;
  const serviceRole = ctx.asSystem.supabase;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  // Past the post nothing is undone: a failed send says so on the invoice.
  const fail = async (warning: string, sendError = warning) => {
    if (!notification) return warning;
    const { error } = await stampSalesInvoiceSendFailed(
      serviceRole,
      { companyId, invoiceId },
      { sendError, owner: "automatic", sendVia: notification }
    );
    if (error) {
      logger.error("Failed to stamp sales invoice send error", {
        companyId,
        invoiceId,
        error
      });
    }
    return warning;
  };

  const salesInvoice = await getSalesInvoice(serviceRole, invoiceId);
  if (salesInvoice.error) {
    logger.error("Failed to read the posted sales invoice", {
      companyId,
      invoiceId,
      error: salesInvoice.error
    });
    return "Failed to get sales invoice";
  }
  // Another sender may have finished first: a Stripe send reads this under
  // the send lock, and an email's queue refuses an invoice sent meanwhile.
  if (notification && salesInvoice.data?.sentAt) {
    return SALES_INVOICE_ALREADY_SENT;
  }

  try {
    const document = await loadSalesInvoiceDocument({
      client: serviceRole,
      taxClient: serviceRole,
      companyId,
      companyGroupId: ctx.company.groupId,
      invoiceId
    });
    const file = await renderSalesInvoicePdf(document.pdfProps);
    const fileName = storedDocumentPdfName(
      salesInvoice.data.invoiceId ?? "",
      datetime.timestamp()
    );
    const { opportunityId } = salesInvoice.data;
    const path = `${companyId}/${opportunityId ? `opportunity/${opportunityId}` : `sales-invoice/${invoiceId}`}/${fileName}`;

    const upload = await storage(serviceRole)
      .company(companyId)
      .upload(path, file, {
        cacheControl: `${12 * 60 * 60}`,
        contentType: "application/pdf",
        upsert: true
      });
    if (upload.error) {
      logger.error("Failed to upload the sales invoice PDF", {
        companyId,
        invoiceId,
        error: upload.error
      });
      return await fail(
        "Failed to upload file",
        "Failed to upload the invoice PDF"
      );
    }

    const recorded = await upsertDocument(serviceRole, {
      path,
      name: fileName,
      size: round(file.byteLength / 1024, 0),
      sourceDocument: "Sales Invoice",
      sourceDocumentId: invoiceId,
      readGroups: [userId],
      writeGroups: [userId],
      createdBy: userId,
      companyId
    });
    if (recorded.error) {
      logger.error("Failed to record the sales invoice PDF", {
        companyId,
        invoiceId,
        error: recorded.error
      });
      return await fail(
        "Failed to create document",
        "Failed to record the invoice PDF"
      );
    }
  } catch (err) {
    logger.error("Failed to generate the sales invoice PDF", {
      companyId,
      invoiceId,
      error: err
    });
    return fail("Failed to generate PDF", "Failed to generate the invoice PDF");
  }

  if (notification === "Email") {
    // Post checked the contact before posting; the job reads its email again.
    if (!args.customerContact) {
      return fail("Customer contact is required");
    }
    // The post filed the PDF above, so the job files none.
    const refused = await queueSalesInvoiceSend(ctx, {
      via: "Email",
      companyId,
      invoiceId,
      customerContactId: args.customerContact,
      cc: args.cc ?? null,
      bcc: args.bcc ?? null,
      senderUserId: userId
    });
    if (refused?.category === "internal") {
      logger.error("Failed to queue the sales invoice email", {
        companyId,
        invoiceId,
        error: refused
      });
    }
    return refused?.message ?? null;
  }

  if (notification === "Stripe") {
    if (!args.stripeSend) {
      return fail(
        "Invoice posted, but the Stripe send was not prepared",
        "The Stripe send was not prepared"
      );
    }
    const { stripeAccountId, stripeCustomerId } = args.stripeSend;
    try {
      await sendPostedSalesInvoiceViaStripe({
        serviceRole,
        companyId,
        userId,
        invoiceId,
        stripeAccountId,
        stripeCustomerId,
        dueDateOverride: args.stripeDueDate,
        linkStripeInvoice: (stripeInvoiceId, metadata) =>
          createMappingService(ctx.asSystem.pg, companyId).link(
            "salesInvoice",
            invoiceId,
            STRIPE_CONNECT_INTEGRATION,
            stripeInvoiceId,
            { metadata }
          )
      });
    } catch (err) {
      logger.error("Failed to send sales invoice via Stripe", {
        companyId,
        invoiceId,
        error: err
      });
      const reason = err instanceof Error ? err.message : undefined;
      return fail(
        `Invoice posted, but failed to send via Stripe: ${reason ?? "unknown error"}`,
        reason ?? "Failed to send via Stripe"
      );
    }
    // Stripe emails the invoice itself; the stamp names the channel.
    const { error } = await stampSalesInvoiceSent(
      serviceRole,
      { companyId, invoiceId },
      { sentAt: datetime.timestamp(), sentTo: "Stripe", sendVia: "Stripe" }
    );
    if (error) {
      logger.error("Failed to stamp sales invoice as sent", {
        companyId,
        invoiceId,
        error
      });
    }
  }

  return null;
}

// --- Purchase invoices --------------------------------------------------------

/** A Draft purchase invoice this company owns, or why it cannot be changed. */
export async function unlockedPurchaseInvoice(
  ctx: ServiceContext,
  invoiceId: string,
  message: string
) {
  const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
    id: invoiceId
  });
  if (refused) return refused;
  const invoice = await getPurchaseInvoice(ctx.asCaller.supabase, invoiceId);
  if (invoice.error) {
    return new InternalError({
      message: "Failed to load purchase invoice",
      cause: invoice.error
    });
  }
  if (isPurchaseInvoiceLocked(invoice.data.status)) {
    return new RuleError({ message: message });
  }
  return null;
}

// --- Payments -----------------------------------------------------------------

/**
 * Open invoices a payment can settle, for the payment's party: a receipt's
 * customer, or a disbursement's supplier.
 */
export async function getSeedableOpenInvoices(
  client: SupabaseClient<Database>,
  companyId: string,
  paymentType: "Receipt" | "Disbursement",
  partyId: string
) {
  const res =
    paymentType === "Receipt"
      ? await getOpenSalesInvoicesForCustomer(client, companyId, partyId)
      : await getOpenPurchaseInvoicesForSupplier(client, companyId, partyId);
  if (res.error) throw new Error(res.error.message);
  return res.data ?? [];
}

/**
 * The early-payment discount per invoice as of `asOfDate`, in the invoice's
 * DOCUMENT currency: computed from `remainingDocument` (not the base
 * `balance`), so it lines up with the payment's cash total. All zero when
 * the currency cannot be resolved, so a missing currency never blocks.
 */
export async function getSeededDiscounts(
  client: SupabaseClient<Database>,
  companyId: string,
  companyGroupId: string,
  currencyCode: string,
  asOfDate: string,
  invoices: {
    id?: string | null;
    remainingDocument: number;
    dateIssued?: string | null;
    paymentTermId?: string | null;
  }[]
): Promise<Map<string, number>> {
  const currency = await getCurrencyByCode(
    client,
    companyGroupId,
    currencyCode
  );
  const currencyDecimals = currency.data?.decimalPlaces;
  if (currencyDecimals == null) {
    return new Map(invoices.map((inv) => [inv.id ?? "", 0]));
  }
  return computeEarlyPaymentDiscounts(client, {
    companyId,
    asOfDate,
    currencyDecimals,
    invoices: invoices.map((inv) => ({
      id: inv.id ?? "",
      balance: inv.remainingDocument,
      dateIssued: inv.dateIssued ?? null,
      paymentTermId: inv.paymentTermId ?? null
    }))
  });
}

/**
 * One application per selected invoice for its full open balance. Each
 * balance and rate is read again here, so the seed matches the current books.
 */
export async function seedPaymentApplications(
  ctx: ServiceContext,
  payment: {
    id: string;
    paymentType: "Receipt" | "Disbursement";
    customerId?: string;
    supplierId?: string;
    currencyCode: string;
    exchangeRate: number;
    paymentDate: string;
    seedInvoiceIds: string[];
  }
) {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;
  const isReceipt = payment.paymentType === "Receipt";
  const partyId = isReceipt ? payment.customerId : payment.supplierId;
  if (!partyId) return;

  const open = await getSeedableOpenInvoices(
    client,
    companyId,
    payment.paymentType,
    partyId
  );
  const selected = open.filter(
    (inv) =>
      payment.seedInvoiceIds.includes(inv.id ?? "") &&
      inv.currencyCode === payment.currencyCode
  );
  if (selected.length === 0) return;

  // As of the payment date, which moves the discount window; `applied +
  // discount` still settles the invoice in full.
  const discounts = await getSeededDiscounts(
    client,
    companyId,
    ctx.company.groupId,
    payment.currencyCode,
    payment.paymentDate,
    selected
  );
  await replaceInvoiceSettlements(ctx.asSystem.pg, {
    paymentId: payment.id,
    companyId,
    createdBy: ctx.auditUserId,
    applications: selected.map((inv) => {
      // The discount is a DOCUMENT amount. `sourceAmount` is document
      // principal; `appliedAmount` and `discountAmount` are company base, so
      // the base half is converted at the invoice's own rate.
      const discountDocument = discounts.get(inv.id ?? "") ?? 0;
      const discountBase = discountDocument
        ? toBaseAmount(discountDocument, Number(inv.exchangeRate))
        : 0;
      return {
        targetSalesInvoiceId: isReceipt ? (inv.id ?? undefined) : undefined,
        targetPurchaseInvoiceId: isReceipt ? undefined : (inv.id ?? undefined),
        appliedAmount: round(Number(inv.balance ?? 0) - discountBase),
        sourceAmount: round(inv.remainingDocument - discountDocument),
        discountAmount: discountBase,
        writeOffAmount: 0,
        targetExchangeRate: Number(inv.exchangeRate),
        sourceExchangeRate: Number(payment.exchangeRate),
        appliedDate: payment.paymentDate
      };
    })
  });
}

// --- Receivables and payables ------------------------------------------------

/**
 * The two lines of a tie-out adjustment. A subledger above the GL (variance
 * > 0) means the control account is understated: receivables (an asset) is
 * debited to raise it, payables (a liability) credited. Below the GL, the
 * other way. The rounding account takes the opposite side.
 */
export function tieOutAdjustmentLines(args: {
  side: "receivables" | "payables";
  variance: number;
  controlAccount: string;
  offsetAccount: string;
  description: string;
}) {
  const { side, variance, description } = args;
  const amount = Math.abs(variance);
  const raisesWithDebit = side === "receivables";
  const controlDebit = variance > 0 ? raisesWithDebit : !raisesWithDebit;
  const line = (accountId: string, debit: boolean) => ({
    accountId,
    description,
    debit: debit ? amount : 0,
    credit: debit ? 0 : amount
  });
  return [
    line(args.controlAccount, controlDebit),
    line(args.offsetAccount, !controlDebit)
  ];
}

/**
 * Turn the tie-out variance of one side into a balanced Draft journal entry:
 * the control account against the rounding account. The variance is read
 * again here, never taken from the caller.
 */
export async function adjustTieOut(
  ctx: ServiceContext,
  side: "receivables" | "payables",
  asOfDate: string | undefined
) {
  const client = ctx.asCaller.supabase;
  const companyId = ctx.company.id;

  // Adjusting entries only count once journals do (after the cutover).
  const settings = await getCompanySettings(client, companyId);
  if (!hasAccountingCutover(settings.data)) {
    return new RuleError({ message: "Accounting is not set up" });
  }

  const date =
    asOfDate ??
    datetime
      .today(await getCachedCompanyTimeZone(client, companyId))
      .toString();
  const [tieOut, defaults] = await Promise.all([
    side === "receivables"
      ? getArTieOut(client, companyId, date)
      : getApTieOut(client, companyId, date),
    getDefaultAccounts(client, companyId)
  ]);
  const variance = Number(tieOut.data?.variance ?? 0);
  const controlAccount =
    side === "receivables"
      ? defaults.data?.receivablesAccount
      : defaults.data?.payablesAccount;
  const offsetAccount = defaults.data?.roundingAccount;
  if (!controlAccount || !offsetAccount || variance === 0) {
    return new RuleError({ message: `No ${side} variance to adjust` });
  }

  const journalEntry = await invokeCreate(ctx, {
    type: "journalEntry"
  });
  if (journalEntry.error || !journalEntry.data) {
    return new InternalError({
      message: "Failed to create adjusting entry",
      cause: journalEntry.error
    });
  }
  const journalId = String(journalEntry.data.id);
  const description = `${side === "receivables" ? "AR" : "AP"} tie-out adjustment as of ${date}`;

  const saved = await saveJournalEntryWithLines(client, {
    journalEntryId: journalId,
    postingDate: date,
    description,
    updatedBy: ctx.auditUserId,
    companyId,
    companyGroupId: ctx.company.groupId,
    lines: tieOutAdjustmentLines({
      side,
      variance,
      controlAccount,
      offsetAccount,
      description
    })
  });
  if (saved.error) {
    // The Draft journal exists: the user finishes it by hand.
    logger.error("Failed to seed the adjusting entry", {
      companyId,
      journalId,
      error: saved.error
    });
    return {
      journalId,
      warning: "Entry created, but seeding the lines failed"
    };
  }
  return { journalId, warning: null };
}

// --- Reimbursements -------------------------------------------------------------

/**
 * The line sum must equal the header amount before a reimbursement may post.
 * The threshold is `EPSILON`, as in `post-reimbursement`'s `requireLineSum`
 * and `DocumentLineEditor` — NOT its 0.01 journal tolerance, which governs
 * the journal's debit/credit residual, a different question.
 */
export function linesBalanceHeader(
  headerAmount: number,
  lineAmounts: number[]
): boolean {
  const total = lineAmounts.reduce((sum, amount) => sum + amount, 0);
  return Math.abs(total - headerAmount) <= EPSILON;
}

/** A reimbursement this company owns, with its lines. */
export async function loadReimbursement(
  ctx: ServiceContext,
  reimbursementId: string
) {
  const refused = await refuseUnlessOwned(ctx, "reimbursement", {
    id: reimbursementId
  });
  if (refused) return refused;
  const reimbursement = await getReimbursement(
    ctx.asCaller.supabase,
    ctx.company.id,
    reimbursementId
  );
  if (reimbursement.error || !reimbursement.data) {
    return new InternalError({
      message: "Failed to load reimbursement",
      cause: reimbursement.error
    });
  }
  return reimbursement.data;
}
type ServiceRole = ReturnType<typeof getCarbonServiceRole>;

/**
 * Gather every table a Stripe customer is assembled from.
 *
 * The billing address is NOT "the customer's first location" — Carbon points at
 * it explicitly through `customerPayment.invoiceCustomerLocationId`, which can
 * differ from the shipping location and can even belong to a different customer
 * (bill-to ≠ sold-to). Resolving it any other way bills the wrong address.
 *
 * `customerContactId` is scoped to `customerId = billingCustomerId` (not just
 * `companyId`) — `customerContact` carries no `companyId` column of its own, and
 * `billingCustomerId` is already validated against the invoice's `companyId` by
 * `getBillingCustomerId`. Without this, a caller who knows a contact UUID from
 * another tenant's customer could resolve that contact's email into this Stripe
 * lookup. With no contact (a contract need not name one) the email can only
 * come from the caller's `emailOverride`.
 */
export async function resolveStripeCustomerSources(
  serviceRole: ServiceRole,
  companyId: string,
  billingCustomerId: string,
  customerContactId: string | null
): Promise<StripeCustomerSources | null> {
  const [customer, contact, payment, customerTax] = await Promise.all([
    getCustomer(serviceRole, billingCustomerId, companyId),
    customerContactId
      ? serviceRole
          .from("customerContact")
          .select(
            "*, contact(id, firstName, lastName, email, mobilePhone, homePhone, workPhone, fax, title, notes)"
          )
          .eq("id", customerContactId)
          .eq("customerId", billingCustomerId)
          .eq("companyId", companyId)
          .single()
      : { data: null },
    getCustomerPayment(serviceRole, billingCustomerId, companyId),
    getCustomerTax(serviceRole, billingCustomerId, companyId)
  ]);

  if (!customer.data) return null;

  // `getCustomerLocation` (singular) is the only reader that selects
  // `address.countryCode`; the plural `getCustomerLocations` embeds
  // `country(alpha2, name)` instead and cannot supply Stripe's `address.country`.
  const billingLocationId = payment.data?.invoiceCustomerLocationId;
  const billingLocation = billingLocationId
    ? (await getCustomerLocation(serviceRole, billingLocationId, companyId))
        .data
    : null;

  return {
    customer: customer.data,
    contact: contact.data,
    billingLocation,
    customerTax: customerTax.data
  };
}

/** A Stripe customer, reduced to what the confirmation panel shows. */
export type StripeCustomerSummary = {
  id: string;
  name: string | null;
  email: string | null;
};

/**
 * What posting this invoice through Stripe would do to the connected account.
 *
 * Deliberately a closed union rather than a bag of optional fields: every state
 * demands a different question of the user, and the caller must handle all of
 * them before anything is created on a merchant's live account.
 */
export type StripeCustomerResolution =
  | { state: "unavailable"; message: string }
  | { state: "missing-email"; customerName: string }
  | { state: "linked"; customer: StripeCustomerSummary }
  | { state: "match-found"; matches: StripeCustomerSummary[] }
  | {
      state: "new";
      preview: {
        name: string;
        email: string;
        phone?: string;
        addressLines: string[];
        taxExempt: "none" | "exempt" | "reverse";
      };
    };

function toSummary(customer: {
  id: string;
  name?: string | null;
  email?: string | null;
}): StripeCustomerSummary {
  return {
    id: customer.id,
    name: customer.name ?? null,
    email: customer.email ?? null
  };
}

/**
 * Who gets billed for this invoice.
 *
 * `invoiceCustomerId` is the bill-to and takes precedence — it is set when the
 * customer receiving the goods is not the one paying for them.
 */
export async function getBillingCustomerId(
  serviceRole: ServiceRole,
  invoiceId: string,
  companyId: string
): Promise<string | null> {
  const invoice = await serviceRole
    .from("salesInvoice")
    .select("customerId, invoiceCustomerId")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (!invoice.data) return null;
  return invoice.data.invoiceCustomerId ?? invoice.data.customerId ?? null;
}

/**
 * Decide what would happen to the connected account, without changing anything.
 *
 * Read-only by design: both the modal (to ask the user) and the post action (to
 * check the answer it got back) call this. Running the same resolution on both
 * sides is what stops a client from claiming "just link me to cus_X" for a
 * customer that does not exist, belongs to another account, or was never offered.
 *
 * Starts from an INVOICE: the billed customer is its bill-to. A contract (or
 * anything else that already knows who it bills) uses
 * `resolveStripeCustomerForBilling` directly.
 */
export async function resolveStripeCustomer({
  serviceRole,
  db,
  companyId,
  invoiceId,
  customerContactId,
  emailOverride
}: {
  serviceRole: ServiceRole;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
  customerContactId: string;
  emailOverride?: string;
}): Promise<StripeCustomerResolutionResult> {
  const stripeAccountId = await getStripeConnectAccountId(
    serviceRole,
    companyId
  );
  if (!stripeAccountId) return notConnected();

  const billingCustomerId = await getBillingCustomerId(
    serviceRole,
    invoiceId,
    companyId
  );
  if (!billingCustomerId) {
    return {
      resolution: {
        state: "unavailable",
        message: "this invoice has no customer to bill"
      },
      sources: null
    };
  }

  return resolveForAccount({
    serviceRole,
    db,
    companyId,
    stripeAccountId,
    billingCustomerId,
    customerContactId,
    emailOverride
  });
}

type StripeCustomerResolutionResult =
  | { resolution: StripeCustomerResolution; sources: null }
  | {
      resolution: StripeCustomerResolution;
      sources: StripeCustomerSources;
      stripeAccountId: string;
      billingCustomerId: string;
      input: ConnectCustomerInput | null;
    };

function notConnected(): StripeCustomerResolutionResult {
  return {
    resolution: {
      state: "unavailable",
      message: "Stripe Connect is not connected for this company"
    },
    sources: null
  };
}

/**
 * `resolveStripeCustomer`, starting from the customer who is billed rather
 * than from an invoice. `billingCustomerId` must already be the bill-to (a
 * contract's `invoiceCustomerId ?? customerId`); it is loaded scoped to
 * `companyId`, so a customer of another company resolves to `unavailable`
 * before anything reaches Stripe.
 *
 * `customerContactId` is optional: a contract need not name an invoice
 * contact, and the Stripe customer's email can then come only from
 * `emailOverride`.
 */
export async function resolveStripeCustomerForBilling({
  serviceRole,
  db,
  companyId,
  billingCustomerId,
  customerContactId,
  emailOverride
}: {
  serviceRole: ServiceRole;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  billingCustomerId: string;
  customerContactId?: string | null;
  emailOverride?: string;
}): Promise<StripeCustomerResolutionResult> {
  const stripeAccountId = await getStripeConnectAccountId(
    serviceRole,
    companyId
  );
  if (!stripeAccountId) return notConnected();

  return resolveForAccount({
    serviceRole,
    db,
    companyId,
    stripeAccountId,
    billingCustomerId,
    customerContactId,
    emailOverride
  });
}

async function resolveForAccount({
  serviceRole,
  db,
  companyId,
  stripeAccountId,
  billingCustomerId,
  customerContactId,
  emailOverride
}: {
  serviceRole: ServiceRole;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  stripeAccountId: string;
  billingCustomerId: string;
  customerContactId?: string | null;
  emailOverride?: string;
}): Promise<StripeCustomerResolutionResult> {
  const sources = await resolveStripeCustomerSources(
    serviceRole,
    companyId,
    billingCustomerId,
    customerContactId ?? null
  );
  if (!sources) {
    return {
      resolution: {
        state: "unavailable",
        message: "the customer could not be loaded"
      },
      sources: null
    };
  }

  const found = { stripeAccountId, billingCustomerId, sources };
  const input = buildStripeCustomerInput(sources, emailOverride);

  // No email means no invoice can be sent, so ask for one before looking
  // anything up — an email is also the only key we can match Stripe on.
  if (!input) {
    return {
      ...found,
      input: null,
      resolution: {
        state: "missing-email",
        customerName: sources.customer.name ?? ""
      }
    };
  }

  const mappingService = createMappingService(db, companyId);
  const mapping = await mappingService.getByEntity(
    "customer",
    billingCustomerId,
    STRIPE_CONNECT_INTEGRATION
  );

  if (mapping?.externalId) {
    const existing = await retrieveConnectCustomer(
      stripeAccountId,
      mapping.externalId
    );
    // A mapping whose customer was deleted in the Stripe dashboard falls
    // through to the search below rather than failing the post.
    if (existing) {
      return {
        ...found,
        input,
        resolution: { state: "linked", customer: toSummary(existing) }
      };
    }
  }

  const matches = await findConnectCustomersByEmail(
    stripeAccountId,
    input.email
  );

  if (matches.length) {
    return {
      ...found,
      input,
      resolution: { state: "match-found", matches: matches.map(toSummary) }
    };
  }

  return {
    ...found,
    input,
    resolution: {
      state: "new",
      preview: {
        name: input.name,
        email: input.email,
        phone: input.phone,
        addressLines: [
          input.address?.line1,
          input.address?.line2,
          [
            input.address?.city,
            input.address?.state,
            input.address?.postal_code
          ]
            .filter(Boolean)
            .join(", "),
          input.address?.country
        ].filter((line): line is string => Boolean(line)),
        taxExempt: input.taxExempt ?? "none"
      }
    }
  };
}

/**
 * Act on the user's Stripe customer choice for the customer who is billed,
 * and link the result in `externalIntegrationMapping`.
 *
 * The choice comes from a form (the invoice post modal, the contract confirm
 * modal), so it is never taken at face value: the resolution is re-run here —
 * the same one the modal showed — and the action is checked against what the
 * connected account looks like now. That closes the gap between the dialog
 * being shown and the form being submitted (a customer deleted in the Stripe
 * dashboard, a mapping written by a concurrent post, a hand-rolled form body
 * naming someone else's customer id).
 *
 * `contactEmail` is an address the user typed for a contact that had none; it
 * is saved to that contact before resolving, so the match search runs on it.
 */
export async function linkStripeCustomerForBilling({
  serviceRole,
  db,
  companyId,
  userId,
  billingCustomerId,
  customerContactId,
  action,
  stripeCustomerId,
  contactEmail
}: {
  serviceRole: ServiceRole;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  userId: string;
  billingCustomerId: string;
  customerContactId?: string | null;
  action: (typeof stripeCustomerActions)[number];
  stripeCustomerId?: string;
  contactEmail?: string;
}): Promise<
  | {
      ok: true;
      stripeAccountId: string;
      stripeCustomerId: string;
      customerName: string;
    }
  | { ok: false; message: string }
> {
  if (contactEmail && customerContactId) {
    // customerContactId comes from the form and the service role bypasses RLS:
    // scope it so another company's contact is never read or rewritten.
    const contact = await getCustomerContact(
      serviceRole,
      customerContactId,
      companyId
    );
    if (contact.data && !contact.data.contact?.email) {
      const updated = await updateCustomerContact(db, companyId, {
        contactId: contact.data.contactId,
        contact: {
          firstName: contact.data.contact?.firstName ?? "",
          lastName: contact.data.contact?.lastName ?? "",
          email: contactEmail
        }
      }).catch((error: unknown) => {
        logger.error("Billing contact email not saved", {
          companyId,
          contactId: contact.data.contactId,
          error
        });
        return null;
      });
      if (!updated) {
        return { ok: false, message: "the contact email could not be saved" };
      }
    }
  }

  const resolveNow = () =>
    resolveStripeCustomerForBilling({
      db,
      serviceRole,
      companyId,
      billingCustomerId,
      customerContactId,
      emailOverride: contactEmail
    });

  const resolved = await resolveNow();

  if (!resolved.sources) {
    return {
      ok: false,
      message:
        resolved.resolution.state === "unavailable"
          ? resolved.resolution.message
          : "the Stripe customer could not be resolved"
    };
  }

  const { stripeAccountId, sources, input } = resolved;

  if (!input) {
    return { ok: false, message: "the selected contact has no email address" };
  }

  const customerName = sources.customer.name;
  if (!customerName) {
    return { ok: false, message: "the customer could not be loaded" };
  }

  let resolvedCustomerId: string;

  switch (action) {
    case "use-linked": {
      // The dialog showed a linked customer; it must still be linked and live.
      // Falling through to a create here would put a customer on the merchant's
      // account that the user never agreed to.
      if (resolved.resolution.state !== "linked") {
        return {
          ok: false,
          message:
            "the linked Stripe customer is no longer available — reopen the dialog"
        };
      }
      resolvedCustomerId = resolved.resolution.customer.id;
      break;
    }
    case "link-existing": {
      if (!stripeCustomerId) {
        return {
          ok: false,
          message: "no Stripe customer was selected to link"
        };
      }
      // Confirm the id exists on THIS connected account before writing it into
      // the mapping — an id from another account (or an invented one) would
      // otherwise be linked and every future invoice would fail at send.
      const existing = await retrieveConnectCustomer(
        stripeAccountId,
        stripeCustomerId
      );
      if (!existing) {
        return {
          ok: false,
          message: "that Stripe customer no longer exists on this account"
        };
      }
      resolvedCustomerId = existing.id;
      break;
    }
    case "create": {
      // A concurrent post (or a link made since the dialog opened) means this
      // Carbon customer now HAS a Stripe customer. Creating a second one is
      // exactly what this flow exists to prevent, so stop and let the user
      // confirm the one that now exists.
      if (resolved.resolution.state === "linked") {
        return {
          ok: false,
          message:
            "this customer was just linked to a Stripe customer — reopen the dialog to confirm it"
        };
      }
      try {
        resolvedCustomerId = await upsertConnectCustomer(
          stripeAccountId,
          null,
          input
        );
      } catch (err) {
        // A genuinely concurrent post for the same unlinked customer reuses
        // the same idempotency key (upsertConnectCustomer scopes it by
        // companyId+carbonCustomerId) — Stripe rejects the SECOND request
        // in-flight with an idempotency_error rather than returning the
        // first request's result. The winning request finishes and links
        // its mapping shortly after, so re-resolve once instead of failing
        // outright.
        if ((err as { type?: string }).type !== "idempotency_error") {
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        const retried = await resolveNow();
        if (retried.resolution.state !== "linked") {
          throw err;
        }
        resolvedCustomerId = retried.resolution.customer.id;
      }
      break;
    }
  }

  await createMappingService(db, companyId).link(
    "customer",
    billingCustomerId,
    STRIPE_CONNECT_INTEGRATION,
    resolvedCustomerId,
    { createdBy: userId }
  );

  return {
    ok: true,
    stripeAccountId,
    stripeCustomerId: resolvedCustomerId,
    customerName
  };
}
export type ContractPostingAccounts = {
  deferredRevenue: SalesPostingAccount;
  contractAsset: SalesPostingAccount;
  fxGain: SalesPostingAccount | null;
  fxLoss: SalesPostingAccount | null;
};

/** A journal line beyond the builder's revenue legs, as a signed credit
 *  (negative = debit) on `account`. */
export type ContractReclassLine = {
  account: SalesPostingAccount;
  accountClass: "Asset" | "Liability" | "Revenue" | "Expense";
  description: string;
  credit: number;
};

/**
 * One contract invoice line's revenue side.
 * - `revenueLegs` replace the Sales leg in `buildSalesPostingLines`: the pool
 *   the movement draws first (Contract Assets for a normal line, Deferred
 *   Revenue for a negative one), clipped to the line's revenue so it shares
 *   the line's sign, then the other pool as the remainder.
 * - `reclass` are the lines that bring each pool to exactly its ledger delta
 *   and book the FX difference; they sum to zero, so the entry still
 *   balances. Empty in the base-currency case.
 */
export function planContractInvoiceLine(args: {
  position: ContractPosition;
  /** The line's sales revenue in base, signed (`salesRevenueBase`). */
  revenueBase: number;
  /** The invoice's rate, foreign units per base unit. */
  rate: number;
  accounts: ContractPostingAccounts;
  customerContractId: string;
}): {
  movement: ContractMovement;
  revenueLegs: SalesRevenueLeg[];
  reclass: ContractReclassLine[];
} {
  const { position, revenueBase, rate, accounts, customerContractId } = args;
  // The line's revenue in the contract (document) currency: the base price
  // was derived from it at the invoice's rate.
  const amount = round(revenueBase * rate);
  const movement = applyContractMovement({
    position,
    amount,
    rate,
    counterpart: "receivable"
  });
  const credits = movementCredits(movement, revenueBase);

  const asset = {
    account: accounts.contractAsset,
    accountClass: "Asset" as const,
    description: "Contract Assets",
    target: credits.asset
  };
  const deferred = {
    account: accounts.deferredRevenue,
    accountClass: "Liability" as const,
    description: "Deferred Revenue",
    target: credits.deferred
  };
  const [first, second] =
    revenueBase >= 0 ? [asset, deferred] : [deferred, asset];
  // Clipped into [0, revenueBase] (or [revenueBase, 0]): an explicit leg
  // must carry the line's sign and cannot exceed it.
  const firstLeg =
    revenueBase >= 0
      ? Math.min(Math.max(first.target, 0), revenueBase)
      : Math.max(Math.min(first.target, 0), revenueBase);
  const secondLeg = round(revenueBase - firstLeg);
  const document = {
    documentType: "Contract" as const,
    documentId: customerContractId
  };
  const revenueLegs: SalesRevenueLeg[] = [
    {
      account: first.account,
      accountClass: first.accountClass,
      description: first.description,
      amount: firstLeg,
      ...document
    },
    {
      account: second.account,
      accountClass: second.accountClass,
      description: second.description,
      ...document
    }
  ];

  const reclass: ContractReclassLine[] = [];
  const push = (line: Omit<ContractReclassLine, "credit">, value: number) => {
    const amount = round(value);
    if (amount !== 0) reclass.push({ ...line, credit: amount });
  };
  push(first, first.target - firstLeg);
  push(second, second.target - secondLeg);
  if (credits.fx !== 0) {
    const gain = credits.fx > 0;
    const account = gain ? accounts.fxGain : accounts.fxLoss;
    if (!account) {
      throw new Error(
        `Map the realized exchange ${gain ? "gain" : "loss"} account (an active ${gain ? "Revenue" : "Expense"} leaf) in the accounting defaults; this contract invoice clears a balance carried at another rate`
      );
    }
    push(
      {
        account,
        accountClass: gain ? "Revenue" : "Expense",
        description: gain ? "Realized FX gain" : "Realized FX loss"
      },
      credits.fx
    );
  }
  return { movement, revenueLegs, reclass };
}

export type ServiceJobPostingAccounts = {
  /** Service Revenue, or Sales when the default is empty. */
  serviceRevenue: SalesPostingAccount;
  /** Null when the default is empty; required only to clear an accrual. */
  contractAsset: SalesPostingAccount | null;
};

/** An unbilled Accrual row of a service job (any status). */
export type ServiceJobAccrualFact = { id: string; amount: number };

/** A service job line, with its revenue in base (`salesRevenueBase`). */
export type ServiceJobLineFact = {
  id: string;
  serviceJobId: string;
  sortOrder: number;
  revenueBase: number;
};

export type ServiceJobRevenuePlan = {
  /** The Contract Assets share of each line, by invoice line id. */
  shares: Map<string, number>;
  /** The accrual left after a job's last line, by that line's id. */
  excess: Map<string, number>;
  /** Accrual row id → the invoice line that bills it: the job's first. */
  billedAccruals: Map<string, string>;
};

/**
 * Spreads each job's unbilled accrual over the job's invoice lines in sort
 * order: each line takes min(accrual left, its revenue) off Contract Assets.
 * What is left after the job's last line is its `excess`, which that line
 * reclasses (`planServiceJobLine`). A revenue leg can never be larger than
 * its line (`buildSalesPostingLines`), so one line cannot take it all.
 */
export function planServiceJobRevenue(
  lines: readonly ServiceJobLineFact[],
  accruals: ReadonlyMap<string, readonly ServiceJobAccrualFact[]>
): ServiceJobRevenuePlan {
  const plan: ServiceJobRevenuePlan = {
    shares: new Map(),
    excess: new Map(),
    billedAccruals: new Map()
  };
  const byJob = Map.groupBy(lines, (line) => line.serviceJobId);
  for (const [serviceJobId, jobLines] of byJob) {
    const ordered = [...jobLines].sort(
      (a, b) =>
        a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    const rows = accruals.get(serviceJobId) ?? [];
    let left = round(rows.reduce((sum, row) => sum + row.amount, 0));
    for (const line of ordered) {
      const share =
        left > 0 && line.revenueBase > 0
          ? round(Math.min(left, line.revenueBase))
          : 0;
      plan.shares.set(line.id, share);
      left = round(left - share);
    }
    const last = ordered[ordered.length - 1]!;
    if (left !== 0) plan.excess.set(last.id, left);
    for (const row of rows) plan.billedAccruals.set(row.id, ordered[0]!.id);
  }
  return plan;
}

/**
 * One service job line's revenue side: a Contract Assets leg for its share
 * of the job's accrual, then Service Revenue for the rest of the line. On
 * the job's last line, `excess` (accrual no line could take) becomes reclass
 * lines, Cr Contract Assets / Dr Service Revenue, that sum to zero: the
 * revenue the run accrued beyond what was billed comes back off Service
 * Revenue, and Contract Assets is cleared.
 */
export function planServiceJobLine(args: {
  share: number;
  excess: number;
  accounts: ServiceJobPostingAccounts;
}): { revenueLegs: SalesRevenueLeg[]; reclass: ContractReclassLine[] } {
  const { share, excess, accounts } = args;
  const serviceRevenue = {
    account: accounts.serviceRevenue,
    accountClass: "Revenue" as const,
    description: "Service Revenue"
  };
  if (share === 0 && excess === 0) {
    return { revenueLegs: [serviceRevenue], reclass: [] };
  }
  if (!isLeaf(accounts.contractAsset, "Asset")) {
    throw new ValidationError({
      message:
        "Service job invoices that clear accrued revenue need the Contract Assets account mapped in the accounting defaults"
    });
  }
  const contractAsset = {
    account: accounts.contractAsset,
    accountClass: "Asset" as const,
    description: "Contract Assets"
  };
  return {
    revenueLegs:
      share === 0
        ? [serviceRevenue]
        : [{ ...contractAsset, amount: share }, serviceRevenue],
    reclass:
      excess === 0
        ? []
        : [
            { ...contractAsset, credit: excess },
            { ...serviceRevenue, credit: round(-excess) }
          ]
  };
}
type Tables = Database["public"]["Tables"];

type AccountDefaults = Tables["accountDefault"]["Row"];

/** The defaults the lines need, beyond the receivables, sales, shipping and
 *  tax accounts that every invoice reads. */
export type SalesInvoiceAccountNeeds = {
  /** A line defers to the Deferred Revenue default. */
  deferredRevenue: boolean;
  /** The invoice has rental lines, and one of them exercises a purchase
   *  option. */
  rental: { purchaseOption: boolean } | null;
  /** The invoice has contract lines. */
  contract: boolean;
  /** The invoice has service job lines: they credit Service Revenue and
   *  clear the job's accrued revenue off Contract Assets. */
  serviceJob?: boolean;
  /** Other accounts that a line posts to, read with the defaults. */
  accountIds: (string | null | undefined)[];
};

/**
 * The accounts a sales invoice journal reads. The intercompany receivables
 * default falls back to receivables when empty. An empty optional default
 * becomes a stand-in before the cutover (`salesInvoiceStandIns`). Refuses an
 * empty default that a line needs and can never take a stand-in: the
 * deferral, rental and contract defaults name schedule rows.
 */
export function planSalesInvoiceAccounts(
  defaults: AccountDefaults,
  postingStatus: AutomaticJournalStatus,
  needs: SalesInvoiceAccountNeeds
) {
  const standIns = salesInvoiceStandIns(defaults, postingStatus);
  const ids = new Set<string>();
  const read = (...candidates: (string | null | undefined)[]) => {
    for (const id of candidates) if (id) ids.add(id);
  };

  // An intercompany customer books to Inter-Company Receivables, resolved from
  // accountDefault (a stable id), never by account number.
  const receivables = {
    standard: defaults.receivablesAccount,
    intercompany: resolveDefaultAccount(
      defaults,
      "intercompanyReceivablesAccount",
      postingStatus
    ).accountId
  };
  const shippingAccountId = standIns.defaultId("salesShippingRevenueAccount");
  read(
    receivables.standard,
    receivables.intercompany,
    defaults.salesAccount,
    shippingAccountId,
    defaults.taxReceivedAccount
  );

  // A dated line with no deferral account refuses to post rather than book
  // deferrable revenue straight to Sales.
  const deferredRevenueAccountId = needs.deferredRevenue
    ? defaults.deferredRevenueAccount
    : null;
  if (needs.deferredRevenue && !deferredRevenueAccountId) {
    throw new MissingAccountDefaultError("deferredRevenueAccount");
  }
  read(deferredRevenueAccountId);

  // Rental lines always post through deferred revenue, contract assets and
  // rental income: rent is recognized by schedule, never at billing.
  let rentalAccountIds: Record<
    "deferredRevenue" | "contractAsset" | "rentalIncome",
    string
  > | null = null;
  if (needs.rental) {
    const {
      deferredRevenueAccount,
      contractAssetAccount,
      rentalIncomeAccount
    } = defaults;
    if (
      !deferredRevenueAccount ||
      !contractAssetAccount ||
      !rentalIncomeAccount
    ) {
      throw new ValidationError({
        message:
          "Rental invoices need the Deferred Revenue, Contract Assets and Rental Income accounts mapped in the accounting defaults"
      });
    }
    rentalAccountIds = {
      deferredRevenue: deferredRevenueAccount,
      contractAsset: contractAssetAccount,
      rentalIncome: rentalIncomeAccount
    };
    read(deferredRevenueAccount, contractAssetAccount, rentalIncomeAccount);
    // Read with the others, but only required (and validated) once the
    // agreement lines show a Sale line (`netInvestmentInLeasesAccount`).
    read(standIns.defaultId("netInvestmentInLeasesAccount"));
    // An exercised purchase option settles the rest of the net investment to
    // one of these; each is required only when its settlement leg is.
    if (needs.rental.purchaseOption) {
      read(
        defaults.costOfGoodsSoldAccount,
        standIns.defaultId("leaseRevenueAccount")
      );
    }
  }

  // Contract lines post to Deferred Revenue / Contract Assets, and to
  // realized FX when a pool carried at another rate is cleared.
  if (needs.contract) {
    read(
      defaults.deferredRevenueAccount,
      defaults.contractAssetAccount,
      defaults.realizedExchangeGainAccount,
      defaults.realizedExchangeLossAccount
    );
  }

  // Service job lines credit Service Revenue (Sales when it is empty) and
  // clear the job's accrued revenue off Contract Assets. Contract Assets is
  // required only when a job has accrued revenue to clear.
  const serviceJobAccountIds = needs.serviceJob
    ? {
        serviceRevenue: resolveDefaultAccount(
          defaults,
          "serviceRevenueAccount",
          postingStatus
        ).accountId,
        contractAsset: defaults.contractAssetAccount
      }
    : null;
  if (serviceJobAccountIds) {
    read(
      serviceJobAccountIds.serviceRevenue,
      serviceJobAccountIds.contractAsset
    );
  }
  read(...needs.accountIds);

  return {
    defaults,
    standIns,
    receivables,
    shippingAccountId,
    deferredRevenueAccountId,
    rentalAccountIds,
    serviceJobAccountIds,
    contract: needs.contract,
    /** The ids to read. A stand-in is not an account. */
    accountIds: [...ids].filter((id) => !standIns.isPlaceholder(id))
  };
}

export type SalesInvoiceAccountPlan = ReturnType<
  typeof planSalesInvoiceAccounts
>;

/** An active posting account of the class. */
export const isLeaf = (
  account: SalesPostingAccount | null | undefined,
  accountClass: string
): account is SalesPostingAccount =>
  !!account &&
  account.class === accountClass &&
  account.active &&
  !account.isGroup;

/**
 * The accounts the plan read, with a stand-in for each placeholder. Refuses
 * a deferral, rental or contract account that is not an active leaf of its
 * class: the schedule rows and the recognition run credit them later, even
 * when this posting skips them.
 */
export function resolveSalesInvoiceAccounts(
  plan: SalesInvoiceAccountPlan,
  rows: Iterable<SalesPostingAccount>,
  companyGroupId: string
) {
  const accountsById = new Map<string, SalesPostingAccount>();
  for (const row of rows) accountsById.set(row.id, row);
  // A stand-in resolves to an account of the class its default must have;
  // the journal insert swaps it for Retained Earnings.
  for (const placeholder of plan.standIns.placeholderAccounts(companyGroupId)) {
    accountsById.set(placeholder.id, placeholder);
  }
  const account = (id: string | null | undefined) =>
    id ? accountsById.get(id) : undefined;

  const deferredRevenue = plan.deferredRevenueAccountId
    ? (account(plan.deferredRevenueAccountId) ?? null)
    : null;
  if (plan.deferredRevenueAccountId && !isLeaf(deferredRevenue, "Liability")) {
    throw new Error(
      "Deferred Revenue account is invalid; expected an active Liability leaf in this company group"
    );
  }

  let rental: Record<
    "deferredRevenue" | "contractAsset" | "rentalIncome",
    SalesPostingAccount
  > | null = null;
  if (plan.rentalAccountIds) {
    const resolved = (
      key: keyof NonNullable<SalesInvoiceAccountPlan["rentalAccountIds"]>,
      accountClass: string,
      label: string
    ) => {
      const candidate = account(plan.rentalAccountIds?.[key]);
      if (!isLeaf(candidate, accountClass)) {
        throw new Error(
          `${label} account is invalid; expected an active ${accountClass} leaf in this company group`
        );
      }
      return candidate;
    };
    rental = {
      deferredRevenue: resolved(
        "deferredRevenue",
        "Liability",
        "Deferred Revenue"
      ),
      contractAsset: resolved("contractAsset", "Asset", "Contract Assets"),
      rentalIncome: resolved("rentalIncome", "Revenue", "Rental Income")
    };
  }

  let contract: ContractPostingAccounts | null = null;
  if (plan.contract) {
    const leaf = (
      id: string | null | undefined,
      accountClass: string,
      label: string,
      required: boolean
    ) => {
      const candidate = account(id);
      if (!id && !required) return null;
      // The FX accounts are only needed when a line clears a pool carried at
      // another rate; the planner refuses then.
      if (!required && !isLeaf(candidate, accountClass)) return null;
      if (!isLeaf(candidate, accountClass)) {
        if (!id) {
          throw new ValidationError({
            message: `Contract invoices need the ${label} account mapped in the accounting defaults`
          });
        }
        throw new Error(
          `${label} account is invalid; expected an active ${accountClass} leaf in this company group`
        );
      }
      return candidate;
    };
    const { defaults } = plan;
    contract = {
      deferredRevenue: leaf(
        defaults.deferredRevenueAccount,
        "Liability",
        "Deferred Revenue",
        true
      )!,
      contractAsset: leaf(
        defaults.contractAssetAccount,
        "Asset",
        "Contract Assets",
        true
      )!,
      fxGain: leaf(
        defaults.realizedExchangeGainAccount,
        "Revenue",
        "Realized Exchange Gain",
        false
      ),
      fxLoss: leaf(
        defaults.realizedExchangeLossAccount,
        "Expense",
        "Realized Exchange Loss",
        false
      )
    };
    // The run recognizes from both pools into Sales.
    leaf(defaults.salesAccount, "Revenue", "Sales", true);
  }

  // Contract Assets is checked by the line that clears an accrual
  // (`planServiceJobLine`): a job with nothing accrued never needs it.
  let serviceJob: ServiceJobPostingAccounts | null = null;
  if (plan.serviceJobAccountIds) {
    const serviceRevenue = account(plan.serviceJobAccountIds.serviceRevenue);
    if (!isLeaf(serviceRevenue, "Revenue")) {
      throw new Error(
        "Service Revenue account is invalid; expected an active Revenue leaf in this company group"
      );
    }
    serviceJob = {
      serviceRevenue,
      contractAsset: account(plan.serviceJobAccountIds.contractAsset) ?? null
    };
  }

  const receivablesAccountId = (intercompany: boolean) =>
    intercompany ? plan.receivables.intercompany : plan.receivables.standard;

  return {
    defaults: plan.defaults,
    standIns: plan.standIns,
    shippingAccountId: plan.shippingAccountId,
    account,
    receivablesAccountId,
    /** The accounts of the AR, sales, shipping and tax legs. */
    charges: (intercompany: boolean) => ({
      receivables: account(receivablesAccountId(intercompany)),
      sales: account(plan.defaults.salesAccount),
      shipping: account(plan.shippingAccountId),
      tax: account(plan.defaults.taxReceivedAccount),
      serviceRevenue: serviceJob?.serviceRevenue ?? null
    }),
    deferredRevenue,
    rental,
    contract,
    serviceJob
  };
}

export type SalesInvoiceAccounts = ReturnType<
  typeof resolveSalesInvoiceAccounts
>;

/**
 * The Net Investment in Leases account, which a sales-type line's rent and
 * purchase option collect. Null when no agreement line is a sale: an
 * operating-only invoice never needs the account mapped.
 */
export function netInvestmentInLeasesAccount(
  accounts: SalesInvoiceAccounts,
  agreementLines: Iterable<
    Pick<Tables["rentalAgreementLine"]["Row"], "lessorClassification">
  >
): SalesPostingAccount | null {
  if (
    ![...agreementLines].some((line) => line.lessorClassification === "Sale")
  ) {
    return null;
  }
  const id = accounts.standIns.defaultId("netInvestmentInLeasesAccount");
  const candidate = accounts.account(id);
  if (!id) {
    throw new Error(
      "Rentals treated as a sale need the Net Investment in Leases account mapped in the accounting defaults"
    );
  }
  if (!isLeaf(candidate, "Asset")) {
    throw new Error(
      "Net Investment in Leases account is invalid; expected an active Asset leaf in this company group"
    );
  }
  return candidate;
}
/** A journal line as the posting inserts it, before its journal exists. */
export type SalesInvoiceJournalLine = Omit<
  Tables["journalLine"]["Insert"],
  "journalId"
>;

/** The invoice line fields the journal reads. */
export type SalesInvoiceLine = Pick<
  Tables["salesInvoiceLine"]["Row"],
  | "id"
  | "invoiceLineType"
  | "itemId"
  | "quantity"
  | "unitPrice"
  | "discountPercent"
  | "shippingCost"
  | "addOnCost"
  | "nonTaxableAddOnCost"
  | "taxPercent"
  | "taxCodeId"
  | "salesOrderLineId"
  | "methodType"
  | "locationId"
  | "projectId"
  | "customerContractId"
  | "customerContractLineId"
  | "serviceStartDate"
  | "serviceEndDate"
  | "assetId"
  | "rentalAgreementLineId"
  | "rentalBillingPeriodId"
  | "rentalLineType"
> &
  // Read by the service job book only (`planServiceJobRevenue`).
  Partial<
    Pick<Tables["salesInvoiceLine"]["Row"], "serviceJobId" | "sortOrder">
  > &
  Partial<Pick<Tables["salesInvoiceLine"]["Row"], "taxesShipping">>;

/** The line types that sell an item. */
export const ITEM_LINE_TYPES: ReadonlySet<string> = new Set([
  "Part",
  "Service",
  "Consumable",
  "Fixture",
  "Material",
  "Tool"
]);

/**
 * An item line with no sales order that is not built to order. Its posting
 * ships it: it writes the shipment and the item ledger, and its COGS pair
 * is in the invoice journal. A sales-order or Make-to-Order line keeps the
 * COGS that its shipment posted. A contract line never ships: a project
 * contract line may name a part, but its job already charged the cost to the
 * project, and its delivery moves no stock. A Service line with no item (a
 * service job's labor or fixed price line) ships nothing and has no cost.
 */
export function isDirectItemLine(line: SalesInvoiceLine): boolean {
  return (
    ITEM_LINE_TYPES.has(line.invoiceLineType) &&
    line.itemId !== null &&
    line.salesOrderLineId === null &&
    line.customerContractLineId === null &&
    line.methodType !== "Make to Order"
  );
}

/** An untracked direct invoice line that takes stock out. */
type DirectStockDraw = {
  /** The line's ledger row; its bin is set once the bin is chosen. */
  ledger: Database["public"]["Tables"]["itemLedger"]["Insert"];
  lineId: string;
  itemId: string;
  locationId: string | null;
  storageUnitId: string | null;
  quantity: number;
};

/**
 * The bin each untracked direct invoice line ships from, by line id: the bin
 * the line names, else one that holds its common stock
 * (`shipmentSourceBinChooser`, as a sales order shipment line takes one).
 * Quarantine and lineside units are never guessed, and lines are planned in
 * order, so two lines of one item do not count the same stock. Locks the
 * draws first, so two postings never plan from the same on-hand. Call it
 * inside the posting transaction.
 */
async function directInvoiceSourceBins(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  draws: DirectStockDraw[]
): Promise<Map<string, string | null>> {
  const bins = new Map<string, string | null>();
  if (draws.length === 0) return bins;
  const locationIds = [
    ...new Set(
      draws.map((draw) => draw.locationId).filter((id): id is string => !!id)
    )
  ].sort();
  // One lock per location: an invoice ships from one or two.
  for (const locationId of locationIds) {
    await sharedPostings.lockUntrackedDraws(trx, {
      companyId,
      locationId,
      itemIds: draws
        .filter((draw) => draw.locationId === locationId)
        .map((draw) => draw.itemId)
    });
  }
  // A negative line puts stock back: it keeps the bin it names.
  const outgoing = draws.filter((draw) => draw.quantity > 0);
  const choose = await sharedPostings.shipmentSourceBinChooser(trx, {
    companyId,
    lines: outgoing.filter((draw) => !draw.storageUnitId),
    inspectionHolds: "all"
  });
  for (const draw of outgoing) bins.set(draw.lineId, choose(draw));
  return bins;
}

/**
 * The service range of a line whose revenue the posting defers. Only a
 * Service line is deferred: every other item type is a physical good, earned
 * when it ships, so dates left on one (a line whose type changed, an API
 * write) must not move its revenue. Rental and contract lines defer through
 * their own paths.
 */
export function deferredServicePeriod(
  line: SalesInvoiceLine
): { startDate: string; endDate: string } | null {
  return line.invoiceLineType === "Service" &&
    !line.customerContractLineId &&
    line.serviceStartDate &&
    line.serviceEndDate
    ? { startDate: line.serviceStartDate, endDate: line.serviceEndDate }
    : null;
}

/** Where a line's revenue goes. The legs, AR, tax and shipping follow. */
export type SalesLineRevenue =
  /** The Sales Account, whatever the line's type. */
  | { book: "sales" }
  /** Deferred Revenue now, recognized straight-line over the period. */
  | { book: "deferral"; startDate: string; endDate: string }
  /** These revenue legs. The last leg takes the remainder. */
  | { book: "legs"; legs: SalesRevenueLeg[] }
  /** The contract line's position (`planContractInvoiceLine`). */
  | { book: "contract" }
  /** The rental agreement line (`planRentalLine`). */
  | { book: "rental" }
  /** The service job: Contract Assets for its accrued revenue, then Service
   *  Revenue (`planServiceJobRevenue`). */
  | { book: "service"; serviceJobId: string }
  /** The asset's disposal: proceeds against its carrying value. */
  | { book: "disposal" };

/** Where the posting books a line's revenue. A Comment line posts nothing
 *  and never gets here. */
export function postingLineRevenue(line: SalesInvoiceLine): SalesLineRevenue {
  // "Labor" is the type a service job's item-less lines had before they
  // became Service lines. Old rows post as Service lines.
  const lineType =
    line.invoiceLineType === "Labor" ? "Service" : line.invoiceLineType;
  if (line.serviceJobId && ITEM_LINE_TYPES.has(lineType)) {
    return { book: "service", serviceJobId: line.serviceJobId };
  }
  if (ITEM_LINE_TYPES.has(lineType)) {
    if (line.customerContractLineId) return { book: "contract" };
    const period = deferredServicePeriod(line);
    return period ? { book: "deferral", ...period } : { book: "sales" };
  }
  if (line.invoiceLineType === "Fixed Asset") return { book: "disposal" };
  if (line.invoiceLineType === "Rental") return { book: "rental" };
  throw new Error("Unsupported invoice line type");
}

type FixedAssetClassAccounts = Pick<
  Tables["fixedAssetClass"]["Row"],
  | "assetAccountId"
  | "accumulatedDepreciationAccountId"
  | "writeOffAccountId"
  | "gainOnDisposalAccountId"
  | "lossOnDisposalAccountId"
>;

/** The defaults the posting reads for these lines and the classes of the
 *  assets that they sell. */
export function postingAccountNeeds(
  lines: readonly SalesInvoiceLine[],
  assetClasses: Iterable<FixedAssetClassAccounts | null>
): SalesInvoiceAccountNeeds {
  const rentalLines = lines.filter((line) => line.invoiceLineType === "Rental");
  return {
    deferredRevenue: lines.some((line) => deferredServicePeriod(line) !== null),
    rental:
      rentalLines.length > 0
        ? {
            purchaseOption: rentalLines.some(
              (line) => line.rentalLineType === "Purchase Option"
            )
          }
        : null,
    contract: lines.some(
      (line) =>
        !!line.customerContractLineId && line.invoiceLineType !== "Comment"
    ),
    serviceJob: lines.some(
      (line) => !!line.serviceJobId && line.invoiceLineType !== "Comment"
    ),
    accountIds: [...assetClasses].flatMap((assetClass) => [
      assetClass?.assetAccountId,
      assetClass?.accumulatedDepreciationAccountId,
      assetClass?.writeOffAccountId,
      assetClass?.gainOnDisposalAccountId,
      assetClass?.lossOnDisposalAccountId
    ])
  };
}

export type RentalAgreementLineFacts = Pick<
  Tables["rentalAgreementLine"]["Row"],
  "id" | "rentalAgreementId" | "itemId" | "lessorClassification"
>;

/** A fixed asset sold on a Fixed Asset line, with its class's accounts. */
export type DisposableAsset = Pick<
  Tables["fixedAsset"]["Row"],
  | "id"
  | "status"
  | "acquisitionCost"
  | "accumulatedDepreciation"
  | "locationId"
  | "fixedAssetClassId"
> & {
  fixedAssetClass:
    | (Pick<Tables["fixedAssetClass"]["Row"], "id"> & FixedAssetClassAccounts)
    | null;
};

/** The facts a contract line moves its position with. */
export type SalesInvoiceContractFacts = {
  /** Each contract line's position before this invoice. */
  positions: ReadonlyMap<string, ContractPosition>;
  /** The invoice's rate, foreign units per base unit. */
  rate: number;
};

/** The facts a rental line posts with, by agreement line. */
export type SalesInvoiceRentalFacts = {
  netInvestmentInLeases: SalesPostingAccount | null;
  billingPeriods: ReadonlyMap<
    string,
    { periodStart: string; periodEnd: string }
  >;
  /** Unbilled Accrual rows (Planned or Posted). */
  accruals: ReadonlyMap<string, RentalScheduleFact[]>;
  /** Planned Deferral rows. */
  deferrals: ReadonlyMap<string, RentalScheduleFact[]>;
  /** The lease schedule's closing balance, which a purchase option settles. */
  leaseClosing: ReadonlyMap<
    string,
    { periodDate: string; closingNetInvestment: number }
  >;
};

/** The facts a Fixed Asset line disposes its asset with. */
export type SalesInvoiceDisposalFacts = {
  assets: ReadonlyMap<string, DisposableAsset>;
  /** The latest disposal of each asset, which its shipment wrote. */
  latestDisposal: ReadonlyMap<
    string,
    Pick<Tables["fixedAssetDisposal"]["Row"], "id" | "netBookValueAtDisposal">
  >;
};

export type SalesInvoiceJournalFacts = {
  companyId: string;
  companyGroupId: string;
  invoice: {
    id: string;
    customerId: string | null;
    customerReference: string | null;
  };
  customerTypeId: string | null;
  /** The customer's company in the group; null for an outside customer. */
  intercompanyPartnerId: string | null;
  /** In posting order. */
  lines: readonly SalesInvoiceLine[];
  /** The header shipping of each line (`allocateSalesHeaderShipping`). */
  headerShipping: ReadonlyMap<string, number>;
  /** The lines' tax codes, each with the components in force on the
   *  invoice's tax point (`loadTaxCodesInForce`). A line with no code posts
   *  one tax leg. */
  taxCodes?: ReadonlyMap<string, TaxCodeInput>;
  items: ReadonlyMap<
    string,
    Pick<Tables["item"]["Row"], "itemTrackingType" | "replenishmentSystem">
  >;
  /** Each item's posting group. */
  postingGroups: ReadonlyMap<string, string | null>;
  salesOrderLines: ReadonlyMap<
    string,
    Pick<Tables["salesOrderLine"]["Row"], "locationId" | "sentComplete">
  >;
  assets: ReadonlyMap<
    string,
    Pick<Tables["fixedAsset"]["Row"], "locationId" | "fixedAssetClassId">
  >;
  rentalAgreementLines: ReadonlyMap<string, RentalAgreementLineFacts>;
  accounts: SalesInvoiceAccounts;
  /** Where each line's revenue goes. */
  revenue: (line: SalesInvoiceLine) => SalesLineRevenue;
  /** The cost of a direct inventory line's COGS pair, called once per such
   *  line in order. Null writes no pair. */
  directCost: (line: SalesInvoiceLine) => number | null;
  /** Required by a `contract` line. */
  contract: SalesInvoiceContractFacts | null;
  /** Required by a `rental` line. */
  rental: SalesInvoiceRentalFacts | null;
  /** Required by a `disposal` line. */
  disposal: SalesInvoiceDisposalFacts | null;
  /** A `service` line's job accruals: unbilled Accrual rows (any status),
   *  by service job. None means nothing accrued. */
  serviceJob?: {
    accruals: ReadonlyMap<string, readonly ServiceJobAccrualFact[]>;
  } | null;
};

/** What the posting writes with the journal, from the same lines. */
export type SalesInvoiceJournal = {
  lines: SalesInvoiceJournalLine[];
  /** One per line: the dimensions it carries. */
  metadata: SalesPostingMetadata[];
  /** Deferred service lines, spread into Planned Deferral rows. */
  deferrals: {
    salesInvoiceLineId: string;
    amountBase: number;
    debitAccountId: string;
    creditAccountId: string;
    startDate: string;
    endDate: string;
  }[];
  /** One movement per contract line that moved its position. */
  contractMovements: {
    customerContractId: string;
    customerContractLineId: string;
    salesInvoiceLineId: string;
    movement: ContractMovement;
  }[];
  /** Planned Deferral rows of rent. */
  rentalSchedules: (ScheduleRow & {
    salesInvoiceLineId: string;
    rentalAgreementLineId: string;
    debitAccountId: string;
    creditAccountId: string;
  })[];
  /** Accrual rows this invoice bills, by the invoice line that bills them. */
  billedAccruals: Map<string, string>;
  /** The journalLineReference of each direct line's COGS pair, by invoice
   *  line id: the posting fills that pair once it relieves the cost. */
  directCogsReferences: Map<string, string>;
  /** Assets sold after their shipment wrote the disposal. */
  shippedDisposals: {
    disposalId: string;
    assetId: string;
    saleProceeds: number;
    gainLoss: number;
  }[];
  /** Assets sold on the invoice alone. */
  directDisposals: {
    assetId: string;
    saleProceeds: number;
    netBookValue: number;
    gainLoss: number;
  }[];
};

/** The metadata of a line's legs, by its type. */
function lineMetadata(
  facts: SalesInvoiceJournalFacts,
  line: SalesInvoiceLine
): SalesPostingMetadata {
  const projectId = line.projectId ?? null;
  if (line.invoiceLineType === "Fixed Asset") {
    const asset = line.assetId ? facts.assets.get(line.assetId) : undefined;
    const salesOrderLine = line.salesOrderLineId
      ? facts.salesOrderLines.get(line.salesOrderLineId)
      : undefined;
    return {
      customerTypeId: facts.customerTypeId,
      itemPostingGroupId: null,
      itemId: null,
      locationId:
        line.locationId ??
        salesOrderLine?.locationId ??
        asset?.locationId ??
        null,
      costCenterId: null,
      fixedAssetClassId: asset?.fixedAssetClassId ?? null,
      projectId
    };
  }
  if (line.invoiceLineType === "Rental") {
    const agreementLine = line.rentalAgreementLineId
      ? facts.rentalAgreementLines.get(line.rentalAgreementLineId)
      : undefined;
    return {
      customerTypeId: facts.customerTypeId,
      itemPostingGroupId: null,
      // The rented unit's item, for the Item dimension only.
      itemId: agreementLine?.itemId ?? null,
      locationId: line.locationId ?? null,
      costCenterId: null,
      fixedAssetClassId: null,
      projectId
    };
  }
  return {
    customerTypeId: facts.customerTypeId,
    itemPostingGroupId: line.itemId
      ? (facts.postingGroups.get(line.itemId) ?? null)
      : null,
    itemId: line.itemId ?? null,
    locationId: line.locationId ?? null,
    costCenterId: null,
    fixedAssetClassId: null,
    projectId
  };
}

/** The COGS pair of a direct inventory line, at `cost`: Dr Cost of Goods Sold,
 *  Cr the item's inventory account. */
function directCogsLines(
  facts: SalesInvoiceJournalFacts,
  line: SalesInvoiceLine,
  cost: number
): SalesInvoiceJournalLine[] {
  const { defaults } = facts.accounts;
  const item = line.itemId ? facts.items.get(line.itemId) : undefined;
  const inventoryAccount = resolveInventoryAccount(
    item?.replenishmentSystem ?? null,
    defaults
  );
  const keys = {
    quantity: round(line.quantity),
    documentType: "Invoice" as const,
    documentId: facts.invoice.id,
    externalDocumentId: facts.invoice.customerReference,
    journalLineReference: nanoid(),
    companyId: facts.companyId
  };
  return [
    {
      accountId: defaults.costOfGoodsSoldAccount,
      description: "Cost of Goods Sold",
      amount: round(debit("expense", cost)),
      ...keys
    },
    {
      accountId: inventoryAccount.account,
      description: inventoryAccount.description,
      amount: round(credit("asset", cost)),
      ...keys
    }
  ];
}

/**
 * Sets the cost of a direct line's COGS pair, written at zero before the
 * posting relieved the cost. The pair is found by its journalLineReference
 * (`directCogsReferences`), not by quantity, so two direct lines of one
 * quantity can never take each other's cost. Returns false when there is
 * no such pair.
 */
export function fillDirectCogs(
  lines: SalesInvoiceJournalLine[],
  journalLineReference: string | undefined,
  totalCost: number
): boolean {
  if (!journalLineReference) return false;
  const pair = lines.filter(
    (line) => line.journalLineReference === journalLineReference
  );
  const cogs = pair.find((line) => line.description === "Cost of Goods Sold");
  const inventory = pair.find((line) => line !== cogs);
  if (!cogs || !inventory) return false;
  cogs.amount = round(debit("expense", totalCost));
  inventory.amount = round(credit("asset", totalCost));
  return true;
}

const required = <T>(value: T | null, what: string): T => {
  if (value === null) throw new Error(`A sales invoice line needs ${what}`);
  return value;
};

/**
 * The journal of one sales invoice: for each line, its revenue legs (as
 * `facts.revenue` books them), shipping, tax and receivable through
 * `buildSalesPostingLines`, then the COGS pair of a direct inventory line.
 * Throws on the first line that cannot post.
 */
export function buildSalesInvoiceJournal(
  facts: SalesInvoiceJournalFacts
): SalesInvoiceJournal {
  const { accounts, invoice, companyId } = facts;
  const charges = accounts.charges(facts.intercompanyPartnerId !== null);
  // Each contract line's running position, so two lines of one contract
  // line on this invoice see each other.
  const positions = new Map(facts.contract?.positions ?? []);
  const journal: SalesInvoiceJournal = {
    lines: [],
    metadata: [],
    deferrals: [],
    contractMovements: [],
    rentalSchedules: [],
    billedAccruals: new Map(),
    directCogsReferences: new Map(),
    shippedDisposals: [],
    directDisposals: []
  };
  const push = (
    lines: SalesInvoiceJournalLine[],
    metadata: SalesPostingMetadata | SalesPostingMetadata[]
  ) => {
    lines.forEach((line, index) => {
      journal.lines.push(line);
      journal.metadata.push(
        Array.isArray(metadata) ? metadata[index]! : metadata
      );
    });
  };

  // Each service job's accrual, spread over its lines before any posts.
  const serviceLines: ServiceJobLineFact[] = [];
  for (const line of facts.lines) {
    if (line.invoiceLineType === "Comment") continue;
    const revenue = facts.revenue(line);
    if (revenue.book !== "service") continue;
    serviceLines.push({
      id: line.id,
      serviceJobId: revenue.serviceJobId,
      sortOrder: line.sortOrder ?? 0,
      revenueBase: roundSalesPostingAmounts({
        ...line,
        allocatedHeaderShipping: facts.headerShipping.get(line.id) ?? 0
      }).salesRevenueBase
    });
  }
  const servicePlan = planServiceJobRevenue(
    serviceLines,
    facts.serviceJob?.accruals ?? new Map()
  );
  for (const [accrualId, lineId] of servicePlan.billedAccruals) {
    journal.billedAccruals.set(accrualId, lineId);
  }

  for (const line of facts.lines) {
    if (line.invoiceLineType === "Comment") continue;
    const revenue = facts.revenue(line);
    const metadata = lineMetadata(facts, line);
    const taxCode = line.taxCodeId
      ? facts.taxCodes?.get(line.taxCodeId)
      : undefined;
    const taxComponents = taxCode?.components ?? [];
    const postingLine = {
      ...line,
      allocatedHeaderShipping: facts.headerShipping.get(line.id) ?? 0,
      // The line's snapshot of its code's "taxes shipping", as the
      // salesInvoices view reads it.
      taxesShipping: line.taxesShipping ?? false
    };
    const lineCharges = {
      ...charges,
      componentTax: new Map(
        taxComponents.flatMap((component) => {
          if (!component.taxReceivedAccountId) return [];
          // The accounts were read by the company group, so a named account
          // that is missing belongs to another group. Falling back to the
          // default would split the GL from the tax ledger.
          const account = accounts.account(component.taxReceivedAccountId);
          if (!account) {
            throw new Error(
              `Tax component ${component.name} names a Tax Received account outside this company group`
            );
          }
          return [[component.id, account] as const];
        })
      )
    };
    const context = {
      companyId,
      companyGroupId: facts.companyGroupId,
      documentId: invoice.id,
      externalDocumentId: invoice.customerReference,
      documentLineReference: line.salesOrderLineId
        ? journalReference.to.salesInvoice(line.salesOrderLineId)
        : null,
      journalLineReference: nanoid(),
      intercompanyPartnerId: facts.intercompanyPartnerId
    };

    switch (revenue.book) {
      case "sales":
      case "legs": {
        const built = buildSalesPostingLines({
          line: {
            ...postingLine,
            // Booked as plain revenue, a rental or fixed-asset line needs no
            // rental legs and no disposal.
            invoiceLineType:
              line.invoiceLineType === "Rental" ||
              line.invoiceLineType === "Fixed Asset"
                ? "Part"
                : line.invoiceLineType
          },
          context,
          accounts: lineCharges,
          taxComponents,
          revenueLegs: revenue.book === "legs" ? revenue.legs : undefined,
          metadata
        });
        push(built.lines, built.metadata);
        break;
      }
      case "deferral": {
        // The sales leg is credited to Deferred Revenue now, and a
        // straight-line schedule recognizes it into Sales later.
        const deferredRevenue = required(
          accounts.deferredRevenue,
          "the Deferred Revenue account to defer"
        );
        const built = buildSalesPostingLines({
          line: postingLine,
          context,
          accounts: lineCharges,
          taxComponents,
          deferredRevenueAccount: deferredRevenue,
          metadata
        });
        push(built.lines, built.metadata);
        if (built.amounts.salesRevenueBase !== 0) {
          // The run credits Sales when it recognizes, so the revenue account
          // must be valid even though this posting skipped it.
          const salesAccount = charges.sales;
          if (!isLeaf(salesAccount, "Revenue")) {
            throw new Error(
              "Invalid or missing Sales Account; a deferred line needs an active Revenue leaf to recognize into"
            );
          }
          journal.deferrals.push({
            salesInvoiceLineId: line.id,
            // The builder's sales component IS the deferral leg in base
            // currency (credit("liability", x) === x).
            amountBase: built.amounts.salesRevenueBase,
            debitAccountId: deferredRevenue.id,
            creditAccountId: salesAccount.id,
            startDate: revenue.startDate,
            endDate: revenue.endDate
          });
        }
        break;
      }
      case "contract": {
        // A contract line moves its position: Cr Contract Assets for what the
        // run accrued ahead of billing, the rest Cr Deferred Revenue (a
        // negative line the reverse), and the run recognizes from there. No
        // schedule rows.
        const contract = required(facts.contract, "its contract positions");
        const contractAccounts = required(
          accounts.contract,
          "the contract accounts"
        );
        const contractLineId = required(
          line.customerContractLineId,
          "a contract line"
        );
        const contractDocumentId = line.customerContractId ?? invoice.id;
        const position = positions.get(contractLineId) ?? EMPTY_POSITION;
        const plan = planContractInvoiceLine({
          position,
          revenueBase: roundSalesPostingAmounts(postingLine).salesRevenueBase,
          rate: contract.rate,
          accounts: contractAccounts,
          customerContractId: contractDocumentId
        });
        const built = buildSalesPostingLines({
          line: postingLine,
          context,
          accounts: lineCharges,
          taxComponents,
          revenueLegs: plan.revenueLegs,
          metadata
        });
        push(built.lines, built.metadata);
        // Same journal line reference, so a VOID reverses them with the line.
        push(
          plan.reclass.map((reclass) => ({
            accountId: reclass.account.id,
            description: reclass.description,
            amount: signedCreditAmount(reclass.accountClass, reclass.credit),
            quantity: round(line.quantity),
            documentType: "Contract" as const,
            documentId: contractDocumentId,
            externalDocumentId: context.externalDocumentId,
            documentLineReference: context.documentLineReference,
            journalLineReference: context.journalLineReference,
            companyId
          })),
          metadata
        );
        positions.set(contractLineId, addMovement(position, plan.movement));
        if (
          plan.movement.deferredAmount !== 0 ||
          plan.movement.assetAmount !== 0 ||
          plan.movement.deferredBase !== 0 ||
          plan.movement.assetBase !== 0
        ) {
          journal.contractMovements.push({
            customerContractId: line.customerContractId!,
            customerContractLineId: contractLineId,
            salesInvoiceLineId: line.id,
            movement: plan.movement
          });
        }
        break;
      }
      case "service": {
        // A service job line: Cr Contract Assets for its share of the job's
        // accrued revenue, the rest Cr Service Revenue. The job's last line
        // reclasses the accrual no line could take.
        const plan = planServiceJobLine({
          share: servicePlan.shares.get(line.id) ?? 0,
          excess: servicePlan.excess.get(line.id) ?? 0,
          accounts: required(
            accounts.serviceJob,
            "the service revenue accounts"
          )
        });
        const built = buildSalesPostingLines({
          line: postingLine,
          context,
          accounts: charges,
          revenueLegs: plan.revenueLegs,
          metadata
        });
        push(built.lines, built.metadata);
        // Same journal line reference, so a VOID reverses them with the line.
        push(
          plan.reclass.map((reclass) => ({
            accountId: reclass.account.id,
            description: reclass.description,
            amount: signedCreditAmount(reclass.accountClass, reclass.credit),
            quantity: round(line.quantity),
            documentType: "Invoice" as const,
            documentId: invoice.id,
            externalDocumentId: context.externalDocumentId,
            documentLineReference: context.documentLineReference,
            journalLineReference: context.journalLineReference,
            companyId
          })),
          metadata
        );
        break;
      }
      case "disposal": {
        const disposalFacts = required(facts.disposal, "its asset facts");
        if (!line.assetId)
          throw new Error(
            `Fixed Asset invoice line ${line.id} has no asset selected`
          );
        const asset = disposalFacts.assets.get(line.assetId);
        const assetClass = asset?.fixedAssetClass;
        if (!asset || !assetClass)
          throw new Error(`Failed to fetch fixed asset/class ${line.assetId}`);
        const salesOrderLine = line.salesOrderLineId
          ? facts.salesOrderLines.get(line.salesOrderLineId)
          : undefined;
        const wasShipped =
          salesOrderLine?.sentComplete === true && !!line.salesOrderLineId;
        const disposal = wasShipped
          ? disposalFacts.latestDisposal.get(line.assetId)
          : undefined;
        if (wasShipped && !disposal) {
          throw new Error(
            `No disposal record found for asset ${line.assetId} — shipment must create it before invoice posting`
          );
        }
        const disposalAccounts = {
          gainAccount: accounts.account(assetClass.gainOnDisposalAccountId),
          lossAccount: accounts.account(assetClass.lossOnDisposalAccountId)
        };
        const built = buildSalesPostingLines({
          line: postingLine,
          context,
          accounts: lineCharges,
          taxComponents,
          metadata,
          disposal:
            wasShipped && disposal
              ? {
                  mode: "shipment",
                  netBookValue: Number(disposal.netBookValueAtDisposal),
                  clearingAccount: accounts.account(
                    assetClass.writeOffAccountId
                  ),
                  ...disposalAccounts
                }
              : {
                  mode: "direct",
                  acquisitionCost: Number(asset.acquisitionCost),
                  accumulatedDepreciation: Number(
                    asset.accumulatedDepreciation
                  ),
                  assetAccount: accounts.account(assetClass.assetAccountId),
                  accumulatedDepreciationAccount: accounts.account(
                    assetClass.accumulatedDepreciationAccountId
                  ),
                  ...disposalAccounts
                }
        });
        push(built.lines, built.metadata);
        if (built.netBookValue === null || built.gainLoss === null) {
          throw new Error(
            "Fixed asset disposal posting is missing carrying values"
          );
        }
        if (wasShipped && disposal) {
          journal.shippedDisposals.push({
            disposalId: disposal.id,
            assetId: line.assetId,
            saleProceeds: built.saleProceeds,
            gainLoss: built.gainLoss
          });
        } else {
          journal.directDisposals.push({
            assetId: line.assetId,
            saleProceeds: built.saleProceeds,
            netBookValue: built.netBookValue,
            gainLoss: built.gainLoss
          });
        }
        break;
      }
      case "rental": {
        // A Rental line has no item: nothing ships, nothing leaves stock, and
        // there is no COGS. Only its revenue legs differ from a sale.
        const rental = required(facts.rental, "its rental facts");
        const rentalAccounts = required(accounts.rental, "the rental accounts");
        const agreementLine = line.rentalAgreementLineId
          ? facts.rentalAgreementLines.get(line.rentalAgreementLineId)
          : undefined;
        if (!agreementLine) {
          throw new Error(
            `Rental invoice line ${line.id} has no rental agreement line`
          );
        }
        if (!line.rentalLineType) {
          throw new Error(
            `Rental invoice line ${line.id} has no rental line type`
          );
        }
        const billingPeriod = line.rentalBillingPeriodId
          ? rental.billingPeriods.get(line.rentalBillingPeriodId)
          : undefined;
        if (line.rentalBillingPeriodId && !billingPeriod) {
          throw new Error(
            `Rental billing period ${line.rentalBillingPeriodId} was not found`
          );
        }
        const period = billingPeriod
          ? {
              periodStart: billingPeriod.periodStart,
              periodEnd: billingPeriod.periodEnd
            }
          : line.serviceStartDate && line.serviceEndDate
            ? {
                periodStart: line.serviceStartDate,
                periodEnd: line.serviceEndDate
              }
            : null;
        const plan = planRentalLine({
          lineType: line.rentalLineType,
          classification: agreementLine.lessorClassification,
          revenueBase: roundSalesPostingAmounts(postingLine).salesRevenueBase,
          period,
          unbilledAccruals: (
            rental.accruals.get(agreementLine.id) ?? []
          ).filter((row) => !journal.billedAccruals.has(row.id)),
          plannedDeferrals: rental.deferrals.get(agreementLine.id) ?? [],
          accounts: {
            ...rentalAccounts,
            netInvestmentInLeases: rental.netInvestmentInLeases
          },
          rentalAgreementId: agreementLine.rentalAgreementId
        });
        const built = buildSalesPostingLines({
          line: postingLine,
          context,
          accounts: lineCharges,
          taxComponents,
          revenueLegs: plan.revenueLegs,
          metadata
        });
        push(built.lines, built.metadata);
        // An exercised purchase option derecognizes the whole net
        // investment: the schedule's closing balance less the option just
        // credited goes to COGS (a shortfall) or Lease Revenue (a gain), on
        // the same journal line reference so a VOID reverses it.
        if (
          line.rentalLineType === "Purchase Option" &&
          agreementLine.lessorClassification === "Sale" &&
          rental.netInvestmentInLeases
        ) {
          const closing = rental.leaseClosing.get(agreementLine.id);
          if (!closing) {
            throw new Error(
              `Rental agreement line ${agreementLine.id} has no lease schedule to settle the purchase option against`
            );
          }
          push(
            leaseSettlementJournalLines(
              purchaseOptionSettlement({
                closingTarget: closing.closingNetInvestment,
                // The Net Investment leg is the plan's only revenue leg.
                optionAmount: built.revenueLegAmounts[0] ?? 0,
                accounts: {
                  netInvestmentInLeases: rental.netInvestmentInLeases,
                  costOfGoodsSold: accounts.account(
                    accounts.defaults.costOfGoodsSoldAccount
                  ),
                  leaseRevenue: accounts.account(
                    accounts.standIns.defaultId("leaseRevenueAccount")
                  )
                },
                rentalAgreementId: agreementLine.rentalAgreementId
              }),
              {
                companyId,
                quantity: line.quantity,
                journalLineReference: context.journalLineReference,
                externalDocumentId: context.externalDocumentId,
                documentLineReference: context.documentLineReference
              }
            ),
            // Derecognition (COGS / Lease Revenue) is not the line's revenue
            // side, so it carries no project.
            { ...metadata, projectId: null }
          );
        }
        for (const accrualId of plan.billedAccrualIds) {
          journal.billedAccruals.set(accrualId, line.id);
        }
        // The deferred-revenue leg is always the last revenue leg; its posted
        // base amount is what the Deferral rows must sum to.
        const deferredAmount =
          built.revenueLegAmounts[built.revenueLegAmounts.length - 1] ?? 0;
        for (const row of rentalScheduleRows(plan.schedule, deferredAmount)) {
          journal.rentalSchedules.push({
            periodStart: row.periodStart,
            periodEnd: row.periodEnd,
            scheduledDate: row.scheduledDate,
            amount: row.amount,
            salesInvoiceLineId: line.id,
            rentalAgreementLineId: agreementLine.id,
            debitAccountId: rentalAccounts.deferredRevenue.id,
            creditAccountId: rentalAccounts.rentalIncome.id
          });
        }
        break;
      }
    }

    // A direct line ships here, so its COGS is in this journal.
    if (isDirectItemLine(line)) {
      const item = line.itemId ? facts.items.get(line.itemId) : undefined;
      if ((item?.itemTrackingType ?? "Inventory") === "Inventory") {
        const cost = facts.directCost(line);
        if (cost !== null) {
          const pair = directCogsLines(facts, line, cost);
          journal.directCogsReferences.set(
            line.id,
            pair[0]!.journalLineReference
          );
          push(pair, {
            ...metadata,
            projectId: null
          });
        }
      }
    }
  }
  return journal;
}

/** A line's dimension values by entity type, in write order
 *  (`journalLineDimensionRows`). The project is on the revenue side only
 *  (`buildSalesPostingLines`); the customer is on every line. */
export function salesLineDimensions(
  meta: SalesPostingMetadata,
  customerId: string | null
): JournalLineDimensionValues {
  return {
    CustomerType: meta.customerTypeId,
    ItemPostingGroup: meta.itemPostingGroupId,
    Location: meta.locationId,
    CostCenter: meta.costCenterId,
    FixedAssetClass: meta.fixedAssetClassId,
    Item: meta.itemId,
    Project: meta.projectId ?? null,
    Customer: customerId
  };
}
export type RentalLineType = "Rent" | "Charge" | "Purchase Option";

export type RentalClassification = "Rental" | "Sale" | "Financing";

/** A revenueRecognitionSchedule row of the agreement line, dates `YYYY-MM-DD`. */
export type RentalScheduleFact = {
  id: string;
  periodStart: string;
  periodEnd: string;
  scheduledDate: string;
  amount: number;
};

export type RentalLinePlanInput = {
  lineType: RentalLineType;
  classification: RentalClassification | null;
  /** The line's revenue in base currency (quantity × unit price), signed. */
  revenueBase: number;
  /** The billing period the line bills; null for a charge. */
  period: { periodStart: string; periodEnd: string } | null;
  /** Accrual rows of the agreement line not yet billed by any line, Planned
   *  or Posted: a run's Accrual rows usually post AFTER the arrears invoice
   *  that bills them, and a Planned row posting later debits the contract
   *  asset this invoice credits, so it nets to zero either way. Each row is a
   *  slice inside exactly one billing period. */
  unbilledAccruals: RentalScheduleFact[];
  /** Planned Deferral rows of the agreement line. */
  plannedDeferrals: RentalScheduleFact[];
  accounts: {
    deferredRevenue: SalesPostingAccount;
    contractAsset: SalesPostingAccount;
    rentalIncome: SalesPostingAccount;
    /** Required for a Sale line's rent and purchase option only. */
    netInvestmentInLeases?: SalesPostingAccount | null;
  };
  /** The rental agreement's row id — the revenue legs reference it. */
  rentalAgreementId: string;
};

/** How the deferred-revenue leg (always the LAST revenue leg) turns into
 *  Deferral rows once its posted base amount is known. */
export type RentalSchedulePlan =
  | { kind: "spread"; startDate: string; endDate: string }
  | { kind: "shrink"; buckets: RentalScheduleFact[] }
  | null;

export type RentalLinePlan = {
  revenueLegs: SalesRevenueLeg[];
  /** Accrual rows this line bills (stamp `billedBySalesInvoiceLineId`). */
  billedAccrualIds: string[];
  schedule: RentalSchedulePlan;
};

const overlaps = (
  row: { periodStart: string; periodEnd: string },
  period: { periodStart: string; periodEnd: string }
) => row.periodStart <= period.periodEnd && row.periodEnd >= period.periodStart;

const within = (
  row: { periodStart: string; periodEnd: string },
  period: { periodStart: string; periodEnd: string }
) => row.periodStart >= period.periodStart && row.periodEnd <= period.periodEnd;

export function planRentalLine(input: RentalLinePlanInput): RentalLinePlan {
  const { lineType, classification, revenueBase, period, accounts } = input;
  // A line activated before classification existed carries no value and is
  // operating by definition. Financing has no input in v1.
  if (
    classification !== null &&
    classification !== "Rental" &&
    classification !== "Sale"
  ) {
    throw new Error(`${classification} rental lines cannot be invoiced yet`);
  }
  const document = {
    documentType: "Rental Agreement" as const,
    documentId: input.rentalAgreementId
  };
  const deferredLeg: SalesRevenueLeg = {
    account: accounts.deferredRevenue,
    accountClass: "Liability",
    description: "Deferred Revenue",
    ...document
  };

  if (lineType === "Charge") {
    // Variable lease payments are recognized when billed — never deferred,
    // and never part of a sales-type lease's net investment.
    return {
      revenueLegs: [
        {
          account: accounts.rentalIncome,
          accountClass: "Revenue",
          description: "Rental Income",
          ...document
        }
      ],
      billedAccrualIds: [],
      schedule: null
    };
  }

  if (classification === "Sale") {
    // The lease revenue was recognized at commencement and the receivable
    // booked as the net investment; a rent payment or the exercised purchase
    // option collects part of it. Interest is posted by the recognition run
    // from the lease schedule, so nothing is deferred or accrued here.
    if (revenueBase < 0) {
      throw new Error(
        "Early-return credits do not apply to a rental treated as a sale"
      );
    }
    if (!accounts.netInvestmentInLeases) {
      throw new Error(
        "Rentals treated as a sale need the Net Investment in Leases account mapped in the accounting defaults"
      );
    }
    return {
      revenueLegs: [
        {
          account: accounts.netInvestmentInLeases,
          accountClass: "Asset",
          description: "Net Investment in Leases",
          ...document
        }
      ],
      billedAccrualIds: [],
      schedule: null
    };
  }

  if (lineType === "Purchase Option") {
    throw new Error(
      "Purchase option billing requires a line treated as a sale"
    );
  }

  if (!period) throw new Error("A rent line needs its billing period");
  if (period.periodEnd < period.periodStart) {
    throw new Error("A rent line's billing period ends before it starts");
  }

  if (revenueBase >= 0) {
    // Rent already earned and accrued (Dr contract asset / Cr rental income,
    // posted now or by a later run) is billed by moving it off the contract
    // asset; the rest is unearned and deferred from the day after the last
    // accrued day.
    const billed = input.unbilledAccruals
      .filter((row) => overlaps(row, period))
      .sort((a, b) =>
        a.periodStart < b.periodStart
          ? -1
          : a.periodStart > b.periodStart
            ? 1
            : 0
      );
    const accrued = round(billed.reduce((sum, row) => sum + row.amount, 0));
    const fromContractAsset = round(
      Math.min(Math.max(accrued, 0), revenueBase)
    );
    const coveredThrough = billed.reduce<string | null>(
      (latest, row) =>
        latest === null || row.periodEnd > latest ? row.periodEnd : latest,
      null
    );
    const startDate =
      coveredThrough !== null && coveredThrough >= period.periodStart
        ? coveredThrough < period.periodEnd
          ? addDays(coveredThrough, 1)
          : period.periodEnd
        : period.periodStart;
    return {
      revenueLegs: [
        {
          account: accounts.contractAsset,
          accountClass: "Asset",
          description: "Contract Assets",
          amount: fromContractAsset,
          ...document
        },
        deferredLeg
      ],
      billedAccrualIds: billed.map((row) => row.id),
      schedule: { kind: "spread", startDate, endDate: period.periodEnd }
    };
  }

  // An early-return credit on rent billed in advance: the unearned part still
  // sits in deferred revenue as this period's Planned rows, so the credit
  // comes off deferred revenue and those rows shrink (by negative Deferral
  // rows of this line, so a VOID simply deletes them). Whatever the period
  // already recognized comes off rental income instead.
  const buckets = plannedBuckets(input.plannedDeferrals, period);
  const capacity = round(
    buckets.reduce((sum, bucket) => sum + Math.max(bucket.amount, 0), 0)
  );
  const fromDeferred = round(Math.min(-revenueBase, capacity));
  return {
    revenueLegs: [
      {
        account: accounts.rentalIncome,
        accountClass: "Revenue",
        description: "Rental Income",
        amount: round(revenueBase + fromDeferred),
        ...document
      },
      deferredLeg
    ],
    billedAccrualIds: [],
    schedule: { kind: "shrink", buckets }
  };
}

/** The period's Planned Deferral rows summed per recognition slice, latest
 *  slice first — the unused days of an early return are the last ones. */
function plannedBuckets(
  rows: RentalScheduleFact[],
  period: { periodStart: string; periodEnd: string }
): RentalScheduleFact[] {
  const bySlice = new Map<string, RentalScheduleFact>();
  for (const row of rows) {
    if (!within(row, period)) continue;
    const key = `${row.periodStart}|${row.periodEnd}|${row.scheduledDate}`;
    const bucket = bySlice.get(key);
    if (bucket) bucket.amount = round(bucket.amount + row.amount);
    else bySlice.set(key, { ...row, id: key, amount: row.amount });
  }
  return [...bySlice.values()].sort((a, b) =>
    a.periodEnd > b.periodEnd ? -1 : a.periodEnd < b.periodEnd ? 1 : 0
  );
}

/** The Deferral rows for the deferred-revenue leg's posted base amount. A
 *  spread straight-lines it; a shrink takes it (negative) out of the period's
 *  Planned slices, latest first, never below zero. */
export function rentalScheduleRows(
  schedule: RentalSchedulePlan,
  deferredAmount: number
): ScheduleRow[] {
  if (schedule === null || deferredAmount === 0) return [];
  if (schedule.kind === "spread") {
    if (deferredAmount < 0) {
      throw new Error("A rent line cannot defer a negative amount");
    }
    return spreadStraightLine({
      amount: deferredAmount,
      startDate: schedule.startDate,
      endDate: schedule.endDate
    });
  }
  if (deferredAmount > 0) {
    throw new Error("An early-return credit cannot add deferred revenue");
  }
  let remaining = -deferredAmount;
  const rows: ScheduleRow[] = [];
  for (const bucket of schedule.buckets) {
    if (remaining <= EPSILON) break;
    const take = round(Math.min(remaining, Math.max(bucket.amount, 0)));
    if (take <= 0) continue;
    rows.push({
      periodStart: bucket.periodStart,
      periodEnd: bucket.periodEnd,
      scheduledDate: bucket.scheduledDate,
      amount: -take
    });
    remaining = round(remaining - take);
  }
  if (remaining > EPSILON) {
    throw new Error("The credit exceeds the period's unrecognized rent");
  }
  return rows;
}

/** One leg of the purchase option settlement: a positive base amount on the
 *  given side of `account`. */
export type LeaseSettlementLeg = {
  account: SalesPostingAccount;
  accountClass: "Asset" | "Revenue" | "Expense";
  side: "debit" | "credit";
  amount: number;
  description: string;
  documentType: "Rental Agreement";
  documentId: string;
};

export type PurchaseOptionSettlementInput = {
  /** The line's lease schedule closing balance — the `closingNetInvestment`
   *  of its last `rentalLeaseScheduleLine`: the purchase option when it was
   *  reasonably certain, plus the guaranteed and unguaranteed residuals. */
  closingTarget: number;
  /** The option billed, in base currency — the Net Investment credit the
   *  purchase option line posts. */
  optionAmount: number;
  accounts: {
    netInvestmentInLeases: SalesPostingAccount;
    costOfGoodsSold?: SalesPostingAccount | null;
    leaseRevenue?: SalesPostingAccount | null;
  };
  rentalAgreementId: string;
};

const requireAccount = (
  account: SalesPostingAccount | null | undefined,
  accountClass: "Revenue" | "Expense",
  label: string
): SalesPostingAccount => {
  if (
    !account ||
    account.class !== accountClass ||
    !account.active ||
    account.isGroup
  ) {
    throw new Error(
      `Exercising a purchase option needs the ${label} account mapped in the accounting defaults as an active ${accountClass} leaf`
    );
  }
  return account;
};

/** An exercised purchase option derecognizes the whole net investment of the
 *  line, not only the option billed. Whatever the schedule's closing balance
 *  holds beyond the option is a unit let go below its carrying residual
 *  (Dr Cost of Goods Sold / Cr Net Investment); an option above it is a gain
 *  (Dr Net Investment / Cr Lease Revenue). Balanced by construction. */
export function purchaseOptionSettlement(
  input: PurchaseOptionSettlementInput
): LeaseSettlementLeg[] {
  const { closingTarget, optionAmount, accounts } = input;
  if (!Number.isFinite(closingTarget) || !Number.isFinite(optionAmount)) {
    throw new Error("A purchase option settlement needs finite amounts");
  }
  const remainder = round(closingTarget - optionAmount);
  if (Math.abs(remainder) <= EPSILON) return [];
  const document = {
    documentType: "Rental Agreement" as const,
    documentId: input.rentalAgreementId
  };
  const netInvestment = {
    account: accounts.netInvestmentInLeases,
    accountClass: "Asset" as const,
    description: "Net Investment in Leases",
    ...document
  };
  if (remainder > 0) {
    const amount = remainder;
    return [
      {
        account: requireAccount(
          accounts.costOfGoodsSold,
          "Expense",
          "Cost of Goods Sold"
        ),
        accountClass: "Expense",
        side: "debit",
        amount,
        description: "Cost of Goods Sold - Lease Residual",
        ...document
      },
      { ...netInvestment, side: "credit", amount }
    ];
  }
  const amount = -remainder;
  return [
    { ...netInvestment, side: "debit", amount },
    {
      account: requireAccount(
        accounts.leaseRevenue,
        "Revenue",
        "Lease Revenue"
      ),
      accountClass: "Revenue",
      side: "credit",
      amount,
      description: "Lease Revenue",
      ...document
    }
  ];
}

/** Settlement legs as journal lines, natural-balance signed, sharing the
 *  purchase option line's journal line reference so a VOID finds and
 *  reverses them with the line's other rental legs. */
export function leaseSettlementJournalLines(
  legs: LeaseSettlementLeg[],
  context: {
    companyId: string;
    quantity: number;
    journalLineReference: string;
    externalDocumentId?: string | null;
    documentLineReference?: string | null;
  }
): SalesPostingJournalLine[] {
  return legs.map((leg) => {
    const naturalClass = leg.accountClass.toLowerCase() as
      | "asset"
      | "revenue"
      | "expense";
    return {
      accountId: leg.account.id,
      description: leg.description,
      amount:
        leg.side === "debit"
          ? debit(naturalClass, leg.amount)
          : credit(naturalClass, leg.amount),
      quantity: round(context.quantity),
      documentType: leg.documentType,
      documentId: leg.documentId,
      externalDocumentId: context.externalDocumentId,
      documentLineReference: context.documentLineReference,
      journalLineReference: context.journalLineReference,
      companyId: context.companyId
    };
  });
}
const postSalesInvoiceLogger = getLogger(
  "erp",
  "invoicing",
  "post-sales-invoice"
);

export const postSalesInvoiceInput = z.object({
  type: z.enum(["post", "void"]).default("post"),
  invoiceId: z.string(),
  postingDate: backdatedPostingDateInput,
  expectedDueDate: z.iso.date().optional()
});

/** What a backdated invoice may not do: what it bills, moves or changes holds its own date. */
function refuseBackdatedInvoice(invoice: {
  billsOrderLine: boolean;
  billsLeaseRentalServiceOrProject: boolean;
  schedulesRevenue: boolean;
  movesStock: boolean;
  changesAsset: boolean;
}): void {
  if (invoice.billsOrderLine) {
    throw new ValidationError({
      message: "A backdated post cannot bill an order line."
    });
  }
  if (invoice.billsLeaseRentalServiceOrProject) {
    throw new ValidationError({
      message:
        "A backdated post cannot bill a lease, a rental, a service job or a project."
    });
  }
  if (invoice.schedulesRevenue) {
    throw new ValidationError({
      message:
        "A backdated post cannot defer revenue or bill a customer contract."
    });
  }
  if (invoice.movesStock) {
    throw new ValidationError({
      message:
        "A backdated post cannot move stock. Use a line with no stock effect."
    });
  }
  if (invoice.changesAsset) {
    throw new ValidationError({
      message: "A backdated post cannot acquire or dispose of a fixed asset."
    });
  }
}

/**
 * What an invoice posted on a past date after accounting is enabled may do:
 * bill sales order lines, as revenue on the day it was issued. Stock, assets,
 * schedules and leases keep their own dates, so an invoice that touches them
 * posts today. Its order's shipment books the cost on the shipment's date.
 */
function refusePastDatedSalesInvoice(invoice: {
  billsOrderLine: boolean;
  billsLeaseRentalServiceOrProject: boolean;
  schedulesRevenue: boolean;
  movesStock: boolean;
  changesAsset: boolean;
}): void {
  if (!invoice.billsOrderLine) {
    throw new ValidationError({
      message:
        "Accounting is enabled. Only an invoice that bills a sales order can post on a past date; post this invoice today."
    });
  }
  if (invoice.billsLeaseRentalServiceOrProject) {
    throw new ValidationError({
      message:
        "An invoice that bills a lease, a rental, a service job or a project posts today."
    });
  }
  if (invoice.schedulesRevenue) {
    throw new ValidationError({
      message:
        "An invoice that defers revenue or bills a customer contract posts today."
    });
  }
  if (invoice.movesStock) {
    throw new ValidationError({
      message:
        "An invoice with a line that ships stock posts today. Ship the order on its own date, and invoice the order lines on theirs."
    });
  }
  if (invoice.changesAsset) {
    throw new ValidationError({
      message: "An invoice that sells a fixed asset posts today."
    });
  }
}

/** The due date of the posted invoice. During posting, hold both the
 * invoice's term assignment and the term definition through the write. */
async function salesInvoicePostingDueDate(
  db: Kysely<KyselyDatabase>,
  args: {
    invoiceId: string;
    companyId: string;
    dateIssued: string;
    mode: "preview" | "post" | "opening";
    expectedDueDate?: string;
  }
): Promise<string> {
  const invoice = await db
    .selectFrom("salesInvoice")
    .select(["paymentTermId", "dateDue"])
    .where("companyId", "=", args.companyId)
    .where("id", "=", args.invoiceId)
    .$if(args.mode !== "preview", (q) => q.forUpdate())
    .executeTakeFirst();
  if (!invoice) throw new NotFoundError({ message: "Sales invoice not found" });

  const term = invoice.paymentTermId
    ? await db
        .selectFrom("paymentTerm")
        .select(["daysDue", "calculationMethod"])
        .where("companyId", "=", args.companyId)
        .where("id", "=", invoice.paymentTermId)
        .$if(args.mode !== "preview", (q) => q.forShare())
        .executeTakeFirst()
    : undefined;
  const dateDue =
    (args.mode === "opening" && invoice.dateDue) ||
    calculateDueDate(args.dateIssued, term);
  if (!dateDue)
    throw new ValidationError({
      message: "Cannot calculate the invoice due date."
    });
  if (args.expectedDueDate && args.expectedDueDate !== dateDue) {
    throw new ConflictError({
      message: `The invoice due date changed from ${args.expectedDueDate} to ${dateDue}. Review the updated due date before posting.`
    });
  }
  return dateDue;
}

/**
 * What posting a sales invoice on `postingDate` would be refused for, without
 * posting: the date rules (`pastInvoicePostingDate`), the period, and the lines
 * that keep an invoice on today's date. Posting checks the effects again
 * and holds the selected period open until commit.
 *
 * @throws ValidationError, ForbiddenError as the post would refuse.
 */
export async function previewSalesInvoicePostingDate(
  ctx: ServiceContext,
  args: { invoiceId: string; postingDate: string; expectedDueDate?: string }
) {
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const dates = async () => ({
    postingDate: args.postingDate,
    dateDue: await salesInvoicePostingDueDate(db, {
      invoiceId: args.invoiceId,
      companyId,
      dateIssued: args.postingDate,
      mode: "preview",
      expectedDueDate: args.expectedDueDate
    })
  });
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();
  const postingStatus = await journalPostingStatus(db, companyId);
  if (args.postingDate === today) {
    if (postingStatus === "Posted") {
      await refuseClosedPostingPeriod(db, companyId, today);
    }
    return dates();
  }
  if (postingStatus !== "Posted") {
    throw new ValidationError({
      message:
        "Accounting is not enabled, so an invoice posts on today's date here."
    });
  }
  const postingDate = await pastInvoicePostingDate(ctx, db, {
    requested: args.postingDate,
    today,
    postingStatus
  });
  if (!postingDate) return dates();
  await refuseClosedPostingPeriod(db, companyId, postingDate);

  const lines = await db
    .selectFrom("salesInvoiceLine as line")
    .leftJoin("item", (join) =>
      join
        .onRef("item.companyId", "=", "line.companyId")
        .onRef("item.id", "=", "line.itemId")
    )
    .leftJoin("salesInvoiceShipment as delivery", (join) =>
      join
        .onRef("delivery.companyId", "=", "line.companyId")
        .onRef("delivery.id", "=", "line.invoiceId")
    )
    .selectAll("line")
    .select([
      "item.itemTrackingType",
      "delivery.shippingCost as headerShipping"
    ])
    .where("line.companyId", "=", companyId)
    .where("line.invoiceId", "=", args.invoiceId)
    .execute();
  const projectCharge = await db
    .selectFrom("projectBillableItem as charge")
    .innerJoin("salesInvoiceLine as line", (join) =>
      join
        .onRef("line.id", "=", "charge.salesInvoiceLineId")
        .onRef("line.companyId", "=", "charge.companyId")
    )
    .select("charge.id")
    .where("line.companyId", "=", companyId)
    .where("line.invoiceId", "=", args.invoiceId)
    .limit(1)
    .executeTakeFirst();

  // The journal creates a recognition schedule only for a nonzero deferred
  // sales leg. Use its shipping allocation and rounding for the same answer.
  const deferredLines = lines.filter(deferredServicePeriod);
  const allocations = deferredLines.length
    ? allocateSalesHeaderShipping(lines, lines[0]?.headerShipping ?? 0)
    : new Map<string, number>();
  refusePastDatedSalesInvoice({
    billsOrderLine: lines.some((line) => line.salesOrderLineId !== null),
    billsLeaseRentalServiceOrProject:
      !!projectCharge ||
      lines.some(
        (line) =>
          line.invoiceLineType === "Rental" ||
          line.rentalAgreementLineId !== null ||
          line.serviceJobId !== null
      ),
    schedulesRevenue:
      lines.some((line) => line.customerContractLineId !== null) ||
      deferredLines.some(
        (line) =>
          roundSalesPostingAmounts({
            ...line,
            allocatedHeaderShipping: allocations.get(line.id) ?? 0
          }).salesRevenueBase !== 0
      ),
    movesStock: lines.some(
      (line) =>
        (line.invoiceLineType !== "Service" && isDirectItemLine(line)) ||
        (line.salesOrderLineId === null &&
          line.itemId !== null &&
          (line.itemTrackingType ?? "Inventory") === "Inventory")
    ),
    changesAsset: lines.some((line) => line.invoiceLineType === "Fixed Asset")
  });
  // Issued on the posting date, its tax is that day's: the post refuses a
  // line rated on another day.
  await refuseLineRateMismatches(db, {
    companyId,
    lines,
    taxCodes: await loadTaxCodesInForce(db, {
      companyId,
      taxCodeIds: lines.map((line) => line.taxCodeId),
      taxPointDate: postingDate,
      document: "sales invoice"
    }),
    taxPointDate: postingDate,
    document: "sales invoice"
  });
  return dates();
}

/**
 * The issue date of a backdated invoice: the stored one, unless it is after the
 * date the invoice posts on (creating an invoice defaults it to today).
 */
function backdatedIssueDate(
  dateIssued: string | null,
  postingDate: string
): string {
  return dateIssued &&
    parseDate(dateIssued).compare(parseDate(postingDate)) <= 0
    ? dateIssued
    : postingDate;
}

const RECOGNIZED_REVENUE_VOID_ERROR =
  "Invoice has recognized revenue; reverse the revenue recognition or lease run that posted it first";

export const postSalesInvoicePermission = Permissions.Invoicing.SalesInvoices
  .Edit satisfies PermissionRule<z.output<typeof postSalesInvoiceInput>>;

export const SALES_INVOICE_SETTLED_VOID_ERROR =
  "Cannot void a sales invoice with payments or credits applied. Reverse them first.";
export const PURCHASE_INVOICE_SETTLED_VOID_ERROR =
  "Cannot void a purchase invoice with payments or credits applied. Reverse them first.";

/** Whether a posted payment or memo settles the invoice: a settlement row
 *  whose payment is Posted, or whose memo is Posted (and, applied through a
 *  payment, that payment too) — the rows the invoice views sum. Any such row
 *  counts, whatever its amount and whatever the invoice's status: the views
 *  show Paid or Partially Paid only for a positive sum on an invoice not in
 *  a base status such as Credit Note Issued, so a row netting to zero or a
 *  Credit Note Issued invoice would pass a check on the view. */
export async function invoiceHasPostedSettlement(
  db: Kysely<KyselyDatabase>,
  side: "sales" | "purchase",
  companyId: string,
  invoiceId: string
): Promise<boolean> {
  const settlement = await db
    .selectFrom("invoiceSettlement as s")
    .leftJoin("payment as p", (join) =>
      join
        .onRef("p.id", "=", "s.paymentId")
        .onRef("p.companyId", "=", "s.companyId")
    )
    .leftJoin("memo as m", (join) =>
      join
        .onRef("m.id", "=", "s.memoId")
        .onRef("m.companyId", "=", "s.companyId")
    )
    .leftJoin("payment as vp", (join) =>
      join
        .onRef("vp.id", "=", "s.appliedViaPaymentId")
        .onRef("vp.companyId", "=", "s.companyId")
    )
    .select("s.id")
    .where("s.companyId", "=", companyId)
    .where(
      side === "sales" ? "s.targetSalesInvoiceId" : "s.targetPurchaseInvoiceId",
      "=",
      invoiceId
    )
    .where((eb) =>
      eb.or([
        eb("p.status", "=", "Posted"),
        eb.and([
          eb("m.status", "=", "Posted"),
          eb.or([
            eb("s.appliedViaPaymentId", "is", null),
            eb("vp.status", "=", "Posted")
          ])
        ])
      ])
    )
    .limit(1)
    .executeTakeFirst();
  return settlement !== undefined;
}

/** A stored Paid or Partially Paid status. Payment posting never writes it,
 *  but an accounting sync does (a Xero bill or invoice marked PAID there), so
 *  it refuses a void as a posted settlement does. */
export function isPaidStatus(status: string | null | undefined): boolean {
  return status === "Paid" || status === "Partially Paid";
}

/** Refuses the void of an invoice that a posted payment or memo settles, or
 *  whose stored status is Paid, so no settlement is left against a voided
 *  invoice. Read under the invoice lock, which payment posting also takes. */
async function refuseVoidOfSettledInvoice(
  trx: Kysely<KyselyDatabase>,
  side: "sales" | "purchase",
  invoice: { companyId: string; invoiceId: string; status: string | undefined }
): Promise<void> {
  if (
    isPaidStatus(invoice.status) ||
    (await invoiceHasPostedSettlement(
      trx,
      side,
      invoice.companyId,
      invoice.invoiceId
    ))
  ) {
    throw new ValidationError({
      message:
        side === "sales"
          ? SALES_INVOICE_SETTLED_VOID_ERROR
          : PURCHASE_INVOICE_SETTLED_VOID_ERROR
    });
  }
}

export const SALES_INVOICE_RECEIVABLE_MISMATCH_VOID_ERROR =
  "This invoice is from before your accounting cutover, and its receivable no longer matches its lines. Issue a credit memo instead.";

/**
 * The posting of a sales invoice dated before the cutover, built again for
 * its void. Refused unless the receivable it books is, account by account,
 * exactly what the ledger still holds open for the invoice (its opening
 * line): a tax code or receivables account changed since would otherwise
 * leave a balance on a voided invoice.
 */
async function rebuildPreCutoverSalesInvoice(
  trx: Transaction<KyselyDatabase>,
  args: { companyId: string; invoiceId: string; cutoverDate: string }
) {
  const { companyId, invoiceId } = args;
  const journal = await rebuildSalesInvoiceJournal(trx, args);
  const lines = journal.lines.filter((line) => Number(line.amount) !== 0);
  const isReceivable = (description: string | null | undefined) =>
    (RECEIVABLE_POSTING_DESCRIPTIONS as readonly string[]).includes(
      description ?? ""
    );
  const open = await trx
    .selectFrom("journalLine")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "journalLine.journalId")
        .onRef("journal.companyId", "=", "journalLine.companyId")
    )
    .select(["journalLine.accountId", "journalLine.amount"])
    .where("journalLine.companyId", "=", companyId)
    .where("journalLine.documentType", "=", "Invoice")
    .where("journalLine.documentId", "=", invoiceId)
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .execute();
  const byAccount = (
    rows: {
      accountId?: string | null;
      amount?: number | string | null;
    }[]
  ) => {
    const sums = new Map<string, number>();
    for (const row of rows) {
      const key = row.accountId ?? "";
      sums.set(key, (sums.get(key) ?? 0) + Number(row.amount ?? 0));
    }
    // An account whose lines net to nothing holds nothing open: a reclass
    // moved there and back since the cutover.
    for (const [key, sum] of sums) if (equals(sum, 0)) sums.delete(key);
    return sums;
  };
  const rebuilt = byAccount(
    lines.filter((line) => isReceivable(line.description))
  );
  // Every line the ledger holds for the invoice, whatever its description:
  // the opening line, and a payment voided since that netted its own. A
  // balance left on any other account (a reclass since the cutover) refuses.
  const held = byAccount(open);
  const matches =
    rebuilt.size === held.size &&
    [...rebuilt].every(([accountId, amount]) =>
      equals(amount, held.get(accountId) ?? Number.NaN)
    );
  if (!matches) {
    throw new ValidationError({
      message: SALES_INVOICE_RECEIVABLE_MISMATCH_VOID_ERROR
    });
  }
  const taxRow = await trx
    .selectFrom("taxLedger")
    .select("id")
    .where("companyId", "=", companyId)
    .where("documentType", "=", "Sales Invoice")
    .where("documentId", "=", invoiceId)
    .limit(1)
    .executeTakeFirst();
  return {
    lines,
    taxLedger: journal.taxLedger ?? null,
    hadTaxLedger: taxRow !== undefined
  };
}

/** Posts or voids a sales invoice: its ledger, cost and journal rows, atomically. */
export async function postSalesInvoice(
  ctx: ServiceContext,
  raw: z.input<typeof postSalesInvoiceInput>
) {
  const {
    type,
    invoiceId,
    expectedDueDate,
    postingDate: requestedPostingDate
  } = postSalesInvoiceInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  postSalesInvoiceLogger.info("Posting a sales invoice", {
    type,
    invoiceId,
    userId,
    companyId
  });
  if (type === "post")
    await assertPostable(db, "salesInvoice", invoiceId, companyId);
  try {
    const today = datetime
      .today(await getCompanyTimeZone(db, companyId))
      .toString();

    const companyRecord = await single(
      db,
      "company",
      { id: companyId },
      { columns: ["companyGroupId", "baseCurrencyCode"] }
    );
    if (companyRecord.error) throw new Error("Failed to fetch company");
    const companyGroupId = companyRecord.data.companyGroupId;

    // Every invoice posts a journal: Provisional before the company's
    // accounting cutover, Posted after it. Read here to decide whether to
    // resolve a period, and again inside each transaction, where FOR SHARE
    // holds the status until commit.
    const postingStatus = await journalPostingStatus(db, companyId);

    const [salesInvoice, salesInvoiceLines, salesInvoiceShipment] =
      await inOrder([
        // The client is service-role: authorization proved the caller may
        // act in companyId, not that invoiceId belongs to it.
        () => maybeSingle(db, "salesInvoice", { id: invoiceId, companyId }),
        () => many(db, "salesInvoiceLine", { invoiceId, companyId }),
        () =>
          single(
            db,
            "salesInvoiceShipment",
            { companyId, id: invoiceId },
            { columns: ["shippingCost", "shippingMethodId"] }
          )
      ]);

    if (salesInvoice.error) throw new Error("Failed to fetch salesInvoice");
    if (!salesInvoice.data)
      throw new NotFoundError({ message: "Sales invoice not found" });
    const invoiceHeader = salesInvoice.data;
    if (salesInvoiceLines.error)
      throw new Error("Failed to fetch shipment lines");
    if (salesInvoiceShipment.error)
      throw new Error("Failed to fetch sales invoice shipment");

    const shippingCost = salesInvoiceShipment.data?.shippingCost ?? 0;

    // Fetch sales order lines (needed by both post and void cases)
    const salesOrderLineIds = salesInvoiceLines.data.reduce<string[]>(
      (acc, invoiceLine) => {
        if (
          invoiceLine.salesOrderLineId &&
          !acc.includes(invoiceLine.salesOrderLineId)
        ) {
          acc.push(invoiceLine.salesOrderLineId);
        }
        return acc;
      },
      []
    );

    const { data: salesOrderLines } = await many(db, "salesOrderLine", {
      id: salesOrderLineIds
    });

    if (!salesOrderLines) {
      throw new Error("Failed to fetch sales order lines");
    }

    switch (type) {
      case "post": {
        // Before accounting is enabled a past date loads an opening invoice
        // (`backdatedPostingDate`). After it, a past date is the day an
        // order's invoice was really issued: it books, issues and dates the
        // invoice on that day, in that day's open period.
        const backdatedTo =
          postingStatus === "Posted"
            ? null
            : backdatedPostingDate(ctx, {
                requested: requestedPostingDate,
                today,
                postingStatus
              });
        const pastSalesDate =
          postingStatus === "Posted"
            ? await pastInvoicePostingDate(ctx, db, {
                requested: requestedPostingDate,
                today,
                postingStatus
              })
            : null;
        const postingDate = backdatedTo ?? pastSalesDate ?? today;
        const requestedPeriodDate =
          postingStatus === "Posted" ? requestedPostingDate : undefined;
        if (requestedPeriodDate) {
          await refuseClosedPostingPeriod(db, companyId, requestedPeriodDate);
        }
        const dateIssued = backdatedTo
          ? backdatedIssueDate(invoiceHeader.dateIssued, backdatedTo)
          : postingDate;
        const headerShippingAllocations = allocateSalesHeaderShipping(
          salesInvoiceLines.data,
          shippingCost
        );

        const itemIds = salesInvoiceLines.data.reduce<string[]>(
          (acc, invoiceLine) => {
            if (invoiceLine.itemId && !acc.includes(invoiceLine.itemId)) {
              acc.push(invoiceLine.itemId);
            }
            return acc;
          },
          []
        );

        const [items, itemCosts, customer] = await inOrder([
          () =>
            many(
              db,
              "item",
              { id: itemIds, companyId },
              { columns: ["id", "itemTrackingType", "replenishmentSystem"] }
            ),
          () =>
            many(
              db,
              "itemCost",
              { itemId: itemIds },
              { columns: ["itemId", "itemPostingGroupId", "costingMethod"] }
            ),
          () =>
            single(db, "customer", {
              id: invoiceHeader.customerId ?? "",
              companyId
            })
        ]);
        if (items.error) throw new Error("Failed to fetch items");
        if (itemCosts.error) throw new Error("Failed to fetch item costs");
        if (customer.error) throw new Error("Failed to fetch customer");

        // Detect intercompany transaction
        const isIntercompany = customer.data.intercompanyCompanyId != null;
        const intercompanyPartnerId = isIntercompany
          ? customer.data.intercompanyCompanyId
          : null;

        const salesOrders = await many(db, "salesOrder", {
          salesOrderId: salesOrderLines.reduce<string[]>(
            (acc, salesOrderLine) => {
              if (
                salesOrderLine.salesOrderId &&
                !acc.includes(salesOrderLine.salesOrderId)
              ) {
                acc.push(salesOrderLine.salesOrderId);
              }
              return acc;
            },
            []
          ),
          companyId
        });

        if (salesOrders.error) throw new Error("Failed to fetch sales orders");

        const shipmentLineInserts: Omit<
          Database["public"]["Tables"]["shipmentLine"]["Insert"],
          "shipmentId"
        >[] = [];

        // The untracked lines that take stock out, each with its ledger row:
        // their bins are chosen inside the transaction.
        const directStockDraws: DirectStockDraw[] = [];
        const itemLedgerInserts: Database["public"]["Tables"]["itemLedger"]["Insert"][] =
          [];

        const salesInvoiceLinesBySalesOrderLine = salesInvoiceLines.data.reduce<
          Record<
            string,
            Database["public"]["Tables"]["salesInvoiceLine"]["Row"]
          >
        >((acc, invoiceLine) => {
          if (invoiceLine.salesOrderLineId) {
            acc[invoiceLine.salesOrderLineId] = invoiceLine;
          }
          return acc;
        }, {});

        const salesOrderLineUpdates = salesOrderLines.reduce<
          Record<
            string,
            Database["public"]["Tables"]["salesOrderLine"]["Update"]
          >
        >((acc, salesOrderLine) => {
          const invoiceLine =
            salesInvoiceLinesBySalesOrderLine[salesOrderLine.id];
          if (
            invoiceLine &&
            invoiceLine.quantity &&
            salesOrderLine.saleQuantity &&
            salesOrderLine.saleQuantity > 0
          ) {
            const newQuantityInvoiced =
              (salesOrderLine.quantityInvoiced ?? 0) + invoiceLine.quantity;

            const invoicedComplete =
              newQuantityInvoiced >=
              (salesOrderLine.quantityToInvoice ?? salesOrderLine.saleQuantity);

            return {
              ...acc,
              [salesOrderLine.id]: {
                quantityInvoiced: newQuantityInvoiced,
                invoicedComplete,
                salesOrderId: salesOrderLine.salesOrderId
              }
            };
          }

          return acc;
        }, {});

        // Get account defaults (once for all lines)
        const accountDefaults = await getDefaultPostingGroup(db, companyId);
        if (accountDefaults.error || !accountDefaults.data) {
          throw new Error("Error getting account defaults");
        }
        const defaults = accountDefaults.data;

        const dimensions = await many(
          db,
          "dimension",
          {
            companyGroupId: companyGroupId!,
            active: true,
            entityType: [
              "CustomerType",
              "ItemPostingGroup",
              "Location",
              "CostCenter",
              "FixedAssetClass",
              "Customer",
              "Item",
              "Project"
            ]
          },
          { columns: ["id", "entityType"] }
        );

        const dimensionMap = new Map<string, string>();
        if (dimensions?.data) {
          for (const dim of dimensions.data) {
            if (dim.entityType) dimensionMap.set(dim.entityType, dim.id);
          }
        }

        const invoiceCurrencyCode =
          invoiceHeader.currencyCode ?? companyRecord.data.baseCurrencyCode;
        const invoiceExchangeRate =
          invoiceHeader.exchangeRate ??
          (invoiceCurrencyCode === companyRecord.data.baseCurrencyCode
            ? 1
            : Number.NaN);
        if (!companyGroupId)
          throw new Error("Accounting requires a company group");
        assertExchangeRate(invoiceExchangeRate);
        if (
          invoiceCurrencyCode === companyRecord.data.baseCurrencyCode &&
          invoiceExchangeRate !== 1
        ) {
          throw new Error(
            "Base-currency invoices require an identity exchange rate"
          );
        }

        // Batch the asset/class and disposal facts once. No asset state changes
        // occur until the journal transaction commits.
        type InvoiceLineRecord =
          Database["public"]["Tables"]["salesInvoiceLine"]["Row"];
        const assetIds = [
          ...new Set(
            salesInvoiceLines.data
              .filter(
                (line: InvoiceLineRecord) =>
                  line.invoiceLineType === "Fixed Asset" && line.assetId
              )
              .map((line: InvoiceLineRecord) => line.assetId!)
          )
        ];
        type DisposalRecord = Pick<
          Database["public"]["Tables"]["fixedAssetDisposal"]["Row"],
          "id" | "fixedAssetId" | "netBookValueAtDisposal"
        >;
        const [assetRecords, disposalRecords, currencyConfig] = await inOrder([
          () =>
            assetIds.length > 0
              ? many<"fixedAsset", DisposableAsset>(
                  db,
                  "fixedAsset",
                  { id: assetIds, companyId },
                  {
                    columns: [
                      "id",
                      "status",
                      "acquisitionCost",
                      "accumulatedDepreciation",
                      "locationId",
                      "fixedAssetClassId"
                    ],
                    embed: {
                      fixedAssetClass: {
                        table: "fixedAssetClass",
                        via: "fixedAssetClassId",
                        columns: [
                          "id",
                          "assetAccountId",
                          "accumulatedDepreciationAccountId",
                          "writeOffAccountId",
                          "gainOnDisposalAccountId",
                          "lossOnDisposalAccountId"
                        ]
                      }
                    },
                    orderBy: ["id"]
                  }
                )
              : Promise.resolve({
                  data: [] as DisposableAsset[],
                  error: null
                }),
          () =>
            assetIds.length > 0
              ? many<"fixedAssetDisposal", DisposalRecord>(
                  db,
                  "fixedAssetDisposal",
                  { fixedAssetId: assetIds, companyId },
                  {
                    columns: ["id", "fixedAssetId", "netBookValueAtDisposal"],
                    orderBy: [{ desc: "createdAt" }, { desc: "id" }]
                  }
                )
              : Promise.resolve({
                  data: [] as DisposalRecord[],
                  error: null
                }),
          () =>
            single(
              db,
              "currency",
              {
                companyGroupId: companyGroupId!,
                code: invoiceCurrencyCode
              },
              { columns: ["decimalPlaces"] }
            )
        ]);
        if (assetRecords.error)
          throw new Error("Failed to fetch fixed assets for invoice posting");
        if (disposalRecords.error)
          throw new Error("Failed to fetch fixed-asset disposal records");
        if (currencyConfig.error || !currencyConfig.data) {
          throw new Error("Missing invoice currency precision configuration");
        }
        const invoiceCurrencyDecimals = currencyConfig.data.decimalPlaces;
        assertCurrencyDecimals(invoiceCurrencyDecimals);
        const assetsById = new Map<string, DisposableAsset>(
          (assetRecords.data ?? []).map((asset: DisposableAsset) => [
            asset.id,
            asset
          ])
        );
        const latestDisposalByAsset = new Map<string, DisposalRecord>();
        for (const disposal of disposalRecords.data ?? []) {
          if (!latestDisposalByAsset.has(disposal.fixedAssetId))
            latestDisposalByAsset.set(disposal.fixedAssetId, disposal);
        }

        // The accounts this invoice posts to (posting-lines.ts): stand-ins
        // for an empty optional default before the cutover, and a refusal
        // for a deferral, rental or contract default a line needs.
        const accountPlan = planSalesInvoiceAccounts(
          defaults,
          postingStatus,
          postingAccountNeeds(
            salesInvoiceLines.data,
            (assetRecords.data ?? []).map(
              (asset: DisposableAsset) => asset.fixedAssetClass
            )
          )
        );
        // The lines' tax codes on the invoice's tax point (the date issued,
        // when its rates were taken), and their own Tax Received accounts,
        // which load with the defaults. An invoice posted on a past date is
        // issued on it, so its tax falls under that day's components; a line
        // rated on another day is refused below.
        const taxPointDate =
          backdatedTo || pastSalesDate
            ? dateIssued
            : (invoiceHeader.dateIssued ?? today);
        const taxCodes = await loadTaxCodesInForce(db, {
          companyId,
          taxCodeIds: salesInvoiceLines.data.map(
            (line: InvoiceLineRecord) => line.taxCodeId
          ),
          taxPointDate,
          document: "sales invoice"
        });
        // A line rated on another date (an order's, or before the date
        // issued changed) would file its tax under the wrong components.
        await refuseLineRateMismatches(db, {
          companyId,
          lines: salesInvoiceLines.data,
          taxCodes,
          taxPointDate,
          document: "sales invoice"
        });
        // What the tax ledger snapshots: the customer's exemption and the
        // lines' non-taxable items.
        const invoiceItemIds = [
          ...new Set(
            salesInvoiceLines.data
              .map((line: InvoiceLineRecord) => line.itemId)
              .filter((id: string | null): id is string => !!id)
          )
        ];
        const [customerTaxRecord, nonTaxableItems] = await Promise.all([
          invoiceHeader.customerId
            ? db
                .selectFrom("customerTax")
                .select([
                  "taxExempt",
                  "taxExemptionReason",
                  "taxExemptionCertificateNumber"
                ])
                .where("customerId", "=", invoiceHeader.customerId)
                .where("companyId", "=", companyId)
                .executeTakeFirst()
            : undefined,
          invoiceItemIds.length > 0
            ? db
                .selectFrom("item")
                .select("id")
                .where("companyId", "=", companyId)
                .where("id", "in", invoiceItemIds)
                .where("taxable", "=", false)
                .execute()
            : []
        ]);
        const taxAccountIds = [...taxCodes.values()].flatMap((code) =>
          code.components.flatMap((component) =>
            component.taxReceivedAccountId
              ? [component.taxReceivedAccountId]
              : []
          )
        );
        const postingAccounts = await many(
          db,
          "account",
          {
            id: [...accountPlan.accountIds, ...taxAccountIds],
            companyGroupId: companyGroupId!
          },
          {
            columns: ["id", "class", "active", "isGroup", "companyGroupId"]
          }
        );
        if (postingAccounts.error)
          throw new Error("Failed to validate invoice posting accounts");
        const accounts = resolveSalesInvoiceAccounts(
          accountPlan,
          postingAccounts.data ?? [],
          companyGroupId!
        );
        const receivablesAccountId =
          accounts.receivablesAccountId(isIntercompany);

        // Each involved contract line's position, read once; the journal
        // builder keeps it running. Re-read under the position lock inside
        // the posting transaction, which refuses if it moved meanwhile.
        const contractLineIds = salesInvoiceLines.data
          .filter(
            (line: InvoiceLineRecord) =>
              !!line.customerContractLineId &&
              line.invoiceLineType !== "Comment"
          )
          .map((line: InvoiceLineRecord) => line.customerContractLineId!);
        const contractPositionsRead =
          contractLineIds.length > 0
            ? await loadContractPositions(db, companyId, contractLineIds)
            : new Map<string, ContractPosition>();

        // Rental facts, read once for every Rental line: the agreement lines,
        // the billing periods the lines bill, and each agreement line's
        // unbilled Accrual rows (Planned or Posted) and Planned Deferral rows.
        type RentalBillingPeriodRecord = Pick<
          rows.Tables["rentalBillingPeriod"]["Row"],
          "id" | "periodStart" | "periodEnd"
        >;
        type RentalScheduleRecord = Pick<
          rows.Tables["revenueRecognitionSchedule"]["Row"],
          | "id"
          | "rentalAgreementLineId"
          | "periodStart"
          | "periodEnd"
          | "scheduledDate"
          | "amount"
        >;
        type RentalLeaseScheduleRecord = Pick<
          rows.Tables["rentalLeaseScheduleLine"]["Row"],
          "id" | "rentalAgreementLineId" | "periodDate" | "closingNetInvestment"
        >;
        const rentalInvoiceLines = salesInvoiceLines.data.filter(
          (line: InvoiceLineRecord) => line.invoiceLineType === "Rental"
        );
        const rentalAgreementLineIds = [
          ...new Set(
            rentalInvoiceLines
              .map((line: InvoiceLineRecord) => line.rentalAgreementLineId)
              .filter((id: string | null): id is string => !!id)
          )
        ];
        // Agreement lines whose purchase option this invoice exercises: their
        // lease schedule's closing balance is what the option settles.
        const purchaseOptionAgreementLineIds = [
          ...new Set(
            rentalInvoiceLines
              .filter(
                (line: InvoiceLineRecord) =>
                  line.rentalLineType === "Purchase Option"
              )
              .map((line: InvoiceLineRecord) => line.rentalAgreementLineId)
              .filter((id: string | null): id is string => !!id)
          )
        ];
        const rentalBillingPeriodIds = [
          ...new Set(
            rentalInvoiceLines
              .map((line: InvoiceLineRecord) => line.rentalBillingPeriodId)
              .filter((id: string | null): id is string => !!id)
          )
        ];
        const scheduleColumns = [
          "id",
          "rentalAgreementLineId",
          "periodStart",
          "periodEnd",
          "scheduledDate",
          "amount"
        ] as const;
        const noRows = <T>() =>
          Promise.resolve({ data: [] as T[], error: null as Error | null });
        const [
          rentalAgreementLines,
          rentalBillingPeriods,
          rentalAccruals,
          rentalDeferrals,
          rentalLeaseSchedules
        ] = await inOrder([
          () =>
            rentalAgreementLineIds.length > 0
              ? many(
                  db,
                  "rentalAgreementLine",
                  { id: rentalAgreementLineIds, companyId },
                  {
                    columns: [
                      "id",
                      "rentalAgreementId",
                      "itemId",
                      "lessorClassification"
                    ],
                    orderBy: ["id"]
                  }
                )
              : noRows<RentalAgreementLineFacts>(),
          () =>
            rentalBillingPeriodIds.length > 0
              ? many(
                  db,
                  "rentalBillingPeriod",
                  { id: rentalBillingPeriodIds, companyId },
                  {
                    columns: ["id", "periodStart", "periodEnd"],
                    orderBy: ["id"]
                  }
                )
              : noRows<RentalBillingPeriodRecord>(),
          () =>
            rentalAgreementLineIds.length > 0
              ? many(
                  db,
                  "revenueRecognitionSchedule",
                  {
                    companyId,
                    rentalAgreementLineId: rentalAgreementLineIds,
                    type: "Accrual",
                    billedBySalesInvoiceLineId: isNull
                  },
                  { columns: scheduleColumns, orderBy: ["id"] }
                )
              : noRows<RentalScheduleRecord>(),
          () =>
            rentalAgreementLineIds.length > 0
              ? many(
                  db,
                  "revenueRecognitionSchedule",
                  {
                    companyId,
                    rentalAgreementLineId: rentalAgreementLineIds,
                    type: "Deferral",
                    status: "Planned"
                  },
                  { columns: scheduleColumns, orderBy: ["id"] }
                )
              : noRows<RentalScheduleRecord>(),
          () =>
            purchaseOptionAgreementLineIds.length > 0
              ? many(
                  db,
                  "rentalLeaseScheduleLine",
                  {
                    companyId,
                    rentalAgreementLineId: purchaseOptionAgreementLineIds
                  },
                  {
                    columns: [
                      "id",
                      "rentalAgreementLineId",
                      "periodDate",
                      "closingNetInvestment"
                    ],
                    orderBy: ["id"]
                  }
                )
              : noRows<RentalLeaseScheduleRecord>()
        ]);
        if (rentalAgreementLines.error)
          throw new Error("Failed to fetch rental agreement lines");
        if (rentalBillingPeriods.error)
          throw new Error("Failed to fetch rental billing periods");
        if (rentalAccruals.error || rentalDeferrals.error)
          throw new Error("Failed to fetch rental revenue schedules");
        if (rentalLeaseSchedules.error)
          throw new Error("Failed to fetch rental lease schedules");
        // Each agreement line's lease schedule closing balance: the
        // closingNetInvestment of its last line by period date.
        const leaseClosingTargetByLine = new Map<
          string,
          { periodDate: string; closingNetInvestment: number }
        >();
        for (const row of rentalLeaseSchedules.data ?? []) {
          const latest = leaseClosingTargetByLine.get(
            row.rentalAgreementLineId
          );
          if (!latest || row.periodDate > latest.periodDate) {
            leaseClosingTargetByLine.set(row.rentalAgreementLineId, {
              periodDate: row.periodDate,
              closingNetInvestment: Number(row.closingNetInvestment)
            });
          }
        }
        const scheduleFactsByAgreementLine = (
          rows: RentalScheduleRecord[] | null
        ) => {
          const byLine = new Map<string, RentalScheduleFact[]>();
          for (const row of rows ?? []) {
            if (!row.rentalAgreementLineId) continue;
            const facts = byLine.get(row.rentalAgreementLineId) ?? [];
            facts.push({
              id: row.id,
              periodStart: row.periodStart,
              periodEnd: row.periodEnd,
              scheduledDate: row.scheduledDate,
              amount: Number(row.amount)
            });
            byLine.set(row.rentalAgreementLineId, facts);
          }
          return byLine;
        };

        // Each service job's revenue the run accrued and no invoice billed
        // yet, Planned or Posted: the job's lines bill it off Contract Assets.
        const serviceJobIds = [
          ...new Set(
            salesInvoiceLines.data
              .filter(
                (line: InvoiceLineRecord) =>
                  !!line.serviceJobId && line.invoiceLineType !== "Comment"
              )
              .map((line: InvoiceLineRecord) => line.serviceJobId!)
          )
        ];
        const serviceAccruals = await (serviceJobIds.length > 0
          ? many(
              db,
              "revenueRecognitionSchedule",
              {
                companyId,
                serviceJobId: serviceJobIds,
                type: "Accrual",
                billedBySalesInvoiceLineId: isNull
              },
              { columns: ["id", "serviceJobId", "amount"], orderBy: ["id"] }
            )
          : noRows<
              Pick<
                rows.Tables["revenueRecognitionSchedule"]["Row"],
                "id" | "serviceJobId" | "amount"
              >
            >());
        if (serviceAccruals.error)
          throw new Error("Failed to fetch service job accruals");
        const serviceAccrualsByJob = new Map<string, ServiceJobAccrualFact[]>();
        for (const row of serviceAccruals.data ?? []) {
          if (!row.serviceJobId) continue;
          const facts = serviceAccrualsByJob.get(row.serviceJobId) ?? [];
          facts.push({ id: row.id, amount: Number(row.amount) });
          serviceAccrualsByJob.set(row.serviceJobId, facts);
        }

        // Lines that bill a project's billable items or a service job: a
        // part issued to either already left stock and posted its cost, so
        // these lines post revenue only. One query per invoice.
        const invoiceLineIds = salesInvoiceLines.data.map((line) => line.id);
        const billedServiceLineIds = new Set<string | null>([
          ...salesInvoiceLines.data
            .filter((line) => line.serviceJobId)
            .map((line) => line.id),
          ...(invoiceLineIds.length === 0
            ? []
            : (
                await db
                  .selectFrom("projectBillableItem")
                  .select("salesInvoiceLineId")
                  .where("salesInvoiceLineId", "in", invoiceLineIds)
                  .where("companyId", "=", companyId)
                  .execute()
              ).map((row) => row.salesInvoiceLineId))
        ]);

        const journal = buildSalesInvoiceJournal({
          companyId,
          companyGroupId: companyGroupId!,
          invoice: invoiceHeader,
          customerTypeId: customer.data.customerTypeId ?? null,
          intercompanyPartnerId,
          lines: salesInvoiceLines.data,
          headerShipping: headerShippingAllocations,
          taxCodes,
          items: new Map(items.data.map((item) => [item.id, item])),
          postingGroups: new Map(
            itemCosts.data.map((cost) => [cost.itemId, cost.itemPostingGroupId])
          ),
          salesOrderLines: new Map(
            salesOrderLines.map((line) => [line.id, line])
          ),
          assets: assetsById,
          rentalAgreementLines: new Map(
            (rentalAgreementLines.data ?? []).map(
              (line: RentalAgreementLineFacts) => [line.id, line]
            )
          ),
          accounts,
          revenue: postingLineRevenue,
          // Built at zero; the posting transaction relieves the cost and
          // fills the pair in (fillDirectCogs). A line billing a project's
          // billable items or a service job has no COGS pair.
          directCost: (line) => (billedServiceLineIds.has(line.id) ? null : 0),
          contract: {
            positions: contractPositionsRead,
            rate: invoiceExchangeRate
          },
          rental: {
            netInvestmentInLeases: netInvestmentInLeasesAccount(
              accounts,
              rentalAgreementLines.data ?? []
            ),
            billingPeriods: new Map(
              (rentalBillingPeriods.data ?? []).map(
                (period: RentalBillingPeriodRecord) => [period.id, period]
              )
            ),
            accruals: scheduleFactsByAgreementLine(rentalAccruals.data),
            deferrals: scheduleFactsByAgreementLine(rentalDeferrals.data),
            leaseClosing: leaseClosingTargetByLine
          },
          disposal: {
            assets: assetsById,
            latestDisposal: latestDisposalByAsset
          },
          serviceJob: { accruals: serviceAccrualsByJob }
        });
        const journalLineInserts = journal.lines;

        // A direct item line ships on the invoice: a shipment (never for a
        // service) and, for a stocked item, the item ledger.
        for (const invoiceLine of salesInvoiceLines.data) {
          if (
            !isDirectItemLine(invoiceLine) ||
            billedServiceLineIds.has(invoiceLine.id)
          )
            continue;
          if (invoiceLine.invoiceLineType !== "Service") {
            shipmentLineInserts.push({
              itemId: invoiceLine.itemId!,
              lineId: invoiceLine.id,
              partNumberDisplay: invoiceLine.partNumberDisplay,
              orderQuantity: invoiceLine.quantity,
              outstandingQuantity: invoiceLine.quantity,
              shippedQuantity: invoiceLine.quantity,
              locationId: invoiceLine.locationId,
              storageUnitId: invoiceLine.storageUnitId,
              unitOfMeasure: invoiceLine.unitOfMeasureCode ?? "EA",
              // Net of the line discount: what the line sold for.
              unitPrice: invoiceLine.netUnitPrice ?? 0,
              createdBy: invoiceLine.createdBy,
              companyId
            });
          }
          const itemTrackingType =
            items.data.find((item) => item.id === invoiceLine.itemId)
              ?.itemTrackingType ?? "Inventory";
          if (itemTrackingType === "Inventory") {
            const ledger: Database["public"]["Tables"]["itemLedger"]["Insert"] =
              {
                postingDate,
                itemId: invoiceLine.itemId!,
                quantity: round(-invoiceLine.quantity),
                locationId: invoiceLine.locationId,
                storageUnitId: invoiceLine.storageUnitId,
                entryType: "Negative Adjmt.",
                documentType: "Sales Shipment",
                documentId: invoiceHeader.id ?? undefined,
                externalDocumentId:
                  invoiceHeader.customerReference ?? undefined,
                createdBy: userId,
                companyId
              };
            itemLedgerInserts.push(ledger);
            directStockDraws.push({
              ledger,
              lineId: invoiceLine.id,
              itemId: invoiceLine.itemId!,
              locationId: invoiceLine.locationId,
              storageUnitId: invoiceLine.storageUnitId,
              quantity: invoiceLine.quantity
            });
          }
        }

        // The stocked lines with no sales order: each relieves its cost below.
        const directInvoiceItems = salesInvoiceLines.data.filter(
          (line) =>
            line.salesOrderLineId === null &&
            line.itemId &&
            line.invoiceLineType !== "Rental" &&
            !billedServiceLineIds.has(line.id) &&
            (items.data.find((item) => item.id === line.itemId)
              ?.itemTrackingType ?? "Inventory") === "Inventory"
        );

        const datedEffects = {
          billsOrderLine: salesOrderLineIds.length > 0,
          billsLeaseRentalServiceOrProject:
            rentalInvoiceLines.length > 0 || billedServiceLineIds.size > 0,
          // Their schedule rows and contract movements hold their own dates.
          schedulesRevenue:
            journal.deferrals.length > 0 ||
            journal.contractMovements.length > 0,
          movesStock:
            shipmentLineInserts.length > 0 ||
            itemLedgerInserts.length > 0 ||
            directInvoiceItems.length > 0,
          changesAsset:
            journal.directDisposals.length > 0 ||
            journal.shippedDisposals.length > 0 ||
            salesInvoiceLines.data.some(
              (line) => line.invoiceLineType === "Fixed Asset"
            )
        };
        if (backdatedTo) refuseBackdatedInvoice(datedEffects);
        if (pastSalesDate) {
          refusePastDatedSalesInvoice({
            ...datedEffects,
            billsLeaseRentalServiceOrProject:
              datedEffects.billsLeaseRentalServiceOrProject ||
              salesInvoiceLines.data.some(
                (line) => line.rentalAgreementLineId !== null
              ),
            schedulesRevenue:
              datedEffects.schedulesRevenue ||
              salesInvoiceLines.data.some(
                (line) => line.customerContractLineId !== null
              )
          });
        }

        // An exercised purchase option sells the unit to the lessee. It is a
        // custody fact, so it applies whether or not accounting is on.
        const soldAgreementLineIds = [
          ...new Set<string>(
            salesInvoiceLines.data
              .filter(
                (line: InvoiceLineRecord) =>
                  line.invoiceLineType === "Rental" &&
                  line.rentalLineType === "Purchase Option"
              )
              .map((line: InvoiceLineRecord) => line.rentalAgreementLineId)
              .filter((id: string | null): id is string => !!id)
          )
        ];

        // A Provisional journal has no accounting period.
        // Hold an explicitly chosen date's period open until commit.
        const accountingPeriodId =
          postingStatus === "Posted" && !requestedPeriodDate
            ? await getCurrentAccountingPeriod(companyId, db, postingDate)
            : null;

        await db.transaction().execute(async (trx) => {
          await assertPostingStatusUnchanged(trx, companyId, postingStatus);
          const periodId = requestedPeriodDate
            ? await confirmInvoicePostingPeriod(
                trx,
                companyId,
                requestedPeriodDate
              )
            : accountingPeriodId;
          await lockOrderLinesAsRead(
            trx,
            "salesOrderLine",
            companyId,
            salesOrderLines,
            "A sales order line changed while this invoice was posting. Post the invoice again."
          );
          // The movements above were computed from positions read before
          // this transaction; refuse if another writer moved one since.
          if (contractPositionsRead.size > 0) {
            await lockContractPositions(trx, companyId);
            const current = await loadContractPositions(trx, companyId, [
              ...contractPositionsRead.keys()
            ]);
            for (const [lineId, read] of contractPositionsRead) {
              if (!samePosition(read, current.get(lineId) ?? EMPTY_POSITION)) {
                throw new Error(
                  "A contract line's revenue position changed while this invoice was posting; post it again"
                );
              }
            }
          }

          // A line with no bin ships from a bin that holds its stock, never
          // from "no storage unit" while a bin holds it. Its shipment line
          // and ledger row both name that bin, so the void puts the stock
          // back where it came from (it reverses the ledger rows).
          const sourceBins = await directInvoiceSourceBins(
            trx,
            companyId,
            directStockDraws
          );
          const sourceBinOf = (lineId: string, named: string | null) =>
            sourceBins.has(lineId) ? (sourceBins.get(lineId) ?? null) : named;
          for (const line of shipmentLineInserts) {
            line.storageUnitId = sourceBinOf(
              line.lineId!,
              line.storageUnitId ?? null
            );
          }
          for (const draw of directStockDraws) {
            draw.ledger.storageUnitId = sourceBinOf(
              draw.lineId,
              draw.ledger.storageUnitId ?? null
            );
          }

          if (shipmentLineInserts.length > 0) {
            const shipmentLinesGroupedByLocationId = shipmentLineInserts.reduce<
              Record<string, typeof shipmentLineInserts>
            >((acc, line) => {
              if (line.locationId) {
                if (line.locationId in acc) {
                  acc[line.locationId]!.push(line);
                } else {
                  acc[line.locationId] = [line];
                }
              }

              return acc;
            }, {});

            for await (const [locationId, shipmentLines] of Object.entries(
              shipmentLinesGroupedByLocationId
            )) {
              const readableShipmentId = await getNextSequence(
                trx,
                "shipment",
                companyId
              );
              const shipment = await trx
                .insertInto("shipment")
                .values({
                  shipmentId: readableShipmentId ?? "x",
                  locationId,
                  sourceDocument: "Sales Invoice",
                  sourceDocumentId: invoiceHeader.id,
                  sourceDocumentReadableId: invoiceHeader.invoiceId,
                  shippingMethodId: salesInvoiceShipment.data?.shippingMethodId,
                  customerId: invoiceHeader.customerId,
                  externalDocumentId: invoiceHeader.customerReference,
                  status: "Posted",
                  postingDate,
                  postedBy: userId,
                  invoiced: true,
                  opportunityId: invoiceHeader.opportunityId,
                  companyId,
                  createdBy: invoiceHeader.createdBy
                })
                .returning(["id"])
                .execute();

              const shipmentId = shipment[0]!.id;
              if (!shipmentId) throw new Error("Failed to insert shipment");

              await trx
                .insertInto("shipmentLine")
                .values(
                  shipmentLines.map((r) => ({
                    ...r,
                    shipmentId: shipmentId
                  }))
                )
                .returning(["id"])
                .execute();
            }
          }

          await updateRowsById(
            trx,
            "salesOrderLine",
            companyId,
            Object.entries(salesOrderLineUpdates).map(([id, data]) => ({
              id,
              data
            }))
          );

          const salesOrdersUpdated = Object.values(
            salesOrderLineUpdates
          ).reduce<string[]>((acc, update) => {
            if (update.salesOrderId && !acc.includes(update.salesOrderId)) {
              acc.push(update.salesOrderId);
            }
            return acc;
          }, []);

          for await (const salesOrderId of salesOrdersUpdated) {
            const salesOrderLines = await trx
              .selectFrom("salesOrderLine")
              .selectAll()
              .where("salesOrderId", "=", salesOrderId)
              .execute();

            const areAllLinesInvoiced = salesOrderLines.every(
              (line) =>
                line.salesOrderLineType === "Comment" || line.invoicedComplete
            );

            const areAllLinesShipped = salesOrderLines.every(
              (line) =>
                line.salesOrderLineType === "Comment" ||
                line.salesOrderLineType === "Service" ||
                line.sentComplete
            );

            let status: Database["public"]["Tables"]["salesOrder"]["Row"]["status"] =
              "To Ship and Invoice";

            if (areAllLinesInvoiced && areAllLinesShipped) {
              status = "Completed";
            } else if (areAllLinesInvoiced) {
              status = "To Ship";
            } else if (areAllLinesShipped) {
              status = "To Invoice";
            }

            if (areAllLinesInvoiced) {
              await trx
                .updateTable("shipment")
                .set({
                  invoiced: true
                })
                .where("sourceDocumentId", "=", salesOrderId)
                .where("companyId", "=", companyId)
                .execute();
            }

            await trx
              .updateTable("salesOrder")
              .set({
                status
              })
              .where("id", "=", salesOrderId)
              .where("companyId", "=", companyId)
              .where("status", "in", salesOrderStatus.from(status))
              .execute();
          }

          // Calculate COGS for direct invoice items (no sales order)
          for (const directLine of directInvoiceItems) {
            if (!directLine.itemId) continue;

            // A direct invoice ships common stock only (Projects Phase 2a).
            const cogsResult = await calculateCOGS(trx, {
              itemId: directLine.itemId,
              quantity: directLine.quantity,
              companyId,
              projectId: null
            });

            // The pair the journal builder wrote at zero.
            if (
              fillDirectCogs(
                journalLineInserts,
                journal.directCogsReferences.get(directLine.id),
                cogsResult.totalCost
              )
            ) {
              await trx
                .insertInto("costLedger")
                .values({
                  itemLedgerType: "Sale",
                  costLedgerType: "Direct Cost",
                  adjustment: false,
                  documentType: "Sales Shipment",
                  documentId: invoiceHeader.id ?? "",
                  itemId: directLine.itemId,
                  quantity: round(-directLine.quantity),
                  cost: round(-cogsResult.totalCost),
                  remainingQuantity: 0,
                  projectId: null,
                  companyId,
                  postingDate
                })
                .execute();
            }
          }

          let journalLineResults: { id: string }[] = [];
          // A zero-value invoice has no lines to post; an empty header would
          // still consume a journal entry number.
          if (journalLineInserts.length > 0) {
            const journalEntryId = await getNextSequence(
              trx,
              "journalEntry",
              companyId
            );

            const journalResult = await trx
              .insertInto("journal")
              .values({
                journalEntryId,
                accountingPeriodId: periodId,
                description: `Sales Invoice ${invoiceHeader.invoiceId}`,
                postingDate,
                companyId,
                sourceType: "Sales Invoice",
                status: postingStatus,
                postedAt: datetime.timestamp(),
                postedBy: userId,
                createdBy: userId
              })
              .returning(["id"])
              .executeTakeFirstOrThrow();

            journalLineResults = await trx
              .insertInto("journalLine")
              .values(
                journalLineInserts.map((line) => ({
                  ...accounts.standIns.storedLine(line),
                  journalId: journalResult.id
                }))
              )
              .returning(["id"])
              .execute();

            const taxLedgerRows = buildTaxLedgerRows({
              companyId,
              createdBy: userId,
              source: "Sales",
              documentType: "Sales Invoice",
              documentId: invoiceId,
              journalId: journalResult.id,
              postingDate,
              customerId: invoiceHeader.customerId,
              currencyCode: invoiceCurrencyCode,
              exchangeRate: invoiceExchangeRate,
              currencyDecimals: invoiceCurrencyDecimals,
              sign: 1,
              lines: salesTaxLedgerLines({
                lines: salesInvoiceLines.data,
                headerShipping: headerShippingAllocations,
                taxCodes,
                nonTaxableItemIds: new Set(
                  nonTaxableItems.map((item) => item.id)
                ),
                exemption: customerTaxRecord?.taxExempt
                  ? {
                      reason: customerTaxRecord.taxExemptionReason,
                      certificateNumber:
                        customerTaxRecord.taxExemptionCertificateNumber
                    }
                  : null
              })
            });
            if (taxLedgerRows.length > 0) {
              await trx.insertInto("taxLedger").values(taxLedgerRows).execute();
            }

            const journalLineDimensionInserts = journalLineDimensionRows({
              journalLineIds: journalLineResults.map((line) => line.id),
              lines: journal.metadata.map((meta) => ({
                dimensions: salesLineDimensions(meta, invoiceHeader.customerId)
              })),
              dimensionIdByEntity: dimensionMap,
              companyId
            });
            if (journalLineDimensionInserts.length > 0) {
              await trx
                .insertInto("journalLineDimension")
                .values(journalLineDimensionInserts)
                .execute();
            }

            // Straight-line each deferred line into Planned schedule rows; a
            // recognition run later moves each row from Deferred Revenue to
            // Sales. The rows sum to the deferred leg exactly.
            if (journal.deferrals.length > 0) {
              await trx
                .insertInto("revenueRecognitionSchedule")
                .values(
                  journal.deferrals.flatMap((deferral) =>
                    spreadStraightLine({
                      amount: deferral.amountBase,
                      startDate: deferral.startDate,
                      endDate: deferral.endDate
                    }).map((row) => ({
                      type: "Deferral" as const,
                      status: "Planned" as const,
                      salesInvoiceLineId: deferral.salesInvoiceLineId,
                      periodStart: row.periodStart,
                      periodEnd: row.periodEnd,
                      scheduledDate: row.scheduledDate,
                      amount: row.amount,
                      debitAccountId: deferral.debitAccountId,
                      creditAccountId: deferral.creditAccountId,
                      companyId,
                      createdBy: userId
                    }))
                  )
                )
                .execute();
            }

            // One movement per contract invoice line, on this journal.
            if (journal.contractMovements.length > 0) {
              await trx
                .insertInto("customerContractLedgerEntry")
                .values(
                  journal.contractMovements.map(({ movement, ...entry }) => ({
                    ...entry,
                    entryType: "Invoice" as const,
                    postingDate,
                    deferredAmount: movement.deferredAmount,
                    deferredBase: movement.deferredBase,
                    assetAmount: movement.assetAmount,
                    assetBase: movement.assetBase,
                    companyId,
                    createdBy: userId,
                    journalId: journalResult.id
                  }))
                )
                .execute();
            }

            // Rental rent: the unearned part as Planned Deferral rows (an
            // early-return credit as negative rows shrinking its period).
            if (journal.rentalSchedules.length > 0) {
              await trx
                .insertInto("revenueRecognitionSchedule")
                .values(
                  journal.rentalSchedules.map((row) => ({
                    type: "Deferral" as const,
                    status: "Planned" as const,
                    ...row,
                    companyId,
                    createdBy: userId
                  }))
                )
                .execute();
            }

            // Accrued rent or service revenue this invoice bills moved off
            // the contract asset; stamp each Accrual row with the line that
            // billed it (a service job's rows with the job's first line). A
            // row still Planned debits the contract asset when its run posts,
            // cancelling this credit, so the balance nets to zero whichever
            // posts first. The guard columns make a concurrent bill fail
            // loudly instead of crediting the contract asset twice.
            if (journal.billedAccruals.size > 0) {
              const billed = [...journal.billedAccruals];
              const stamped = await trx
                .updateTable("revenueRecognitionSchedule")
                .set({
                  billedBySalesInvoiceLineId: sql<string>`CASE "id" ${sql.join(
                    billed.map(
                      ([accrualId, invoiceLineId]) =>
                        sql`WHEN ${accrualId} THEN ${invoiceLineId}`
                    ),
                    sql` `
                  )} END`,
                  updatedBy: userId,
                  updatedAt: datetime.timestamp()
                })
                .where("companyId", "=", companyId)
                .where(
                  "id",
                  "in",
                  billed.map(([accrualId]) => accrualId)
                )
                .where("type", "=", "Accrual")
                .where("billedBySalesInvoiceLineId", "is", null)
                .executeTakeFirst();
              if (Number(stamped.numUpdatedRows) !== billed.length) {
                throw new Error(
                  "An accrual changed while this invoice was posting; post it again"
                );
              }
            }
          }

          // The unit is the lessee's now: the line is Sold, which lets the
          // agreement close. Only a sales-type unit still on rent can be sold;
          // a second purchase option on the same line finds it Sold and fails.
          if (soldAgreementLineIds.length > 0) {
            const sold = await trx
              .updateTable("rentalAgreementLine")
              .set({
                status: "Sold",
                updatedBy: userId,
                updatedAt: datetime.timestamp()
              })
              .where("companyId", "=", companyId)
              .where("id", "in", soldAgreementLineIds)
              .where("lessorClassification", "=", "Sale")
              .where(
                "status",
                "in",
                rentalAgreementLineStatus.from("Sold", ["On Rent"])
              )
              .executeTakeFirst();
            if (Number(sold.numUpdatedRows) !== soldAgreementLineIds.length) {
              throw new Error(
                "A purchase option can only be billed on a unit treated as a sale that is on rent"
              );
            }
          }

          if (itemLedgerInserts.length > 0) {
            await trx
              .insertInto("itemLedger")
              // Every row draws common stock.
              .values(withStripe(itemLedgerInserts, null))
              .returning(["id"])
              .execute();
          }

          if (invoiceHeader.shipmentId) {
            await trx
              .updateTable("shipment")
              .set({
                invoiced: true
              })
              .where("id", "=", invoiceHeader.shipmentId)
              .where("companyId", "=", companyId)
              .execute();
          }

          // Create intercompany transaction record if IC
          if (isIntercompany && intercompanyPartnerId) {
            const cogsAccount = defaults.costOfGoodsSoldAccount;
            const classifiedLines = classifyIntercompanyPostingLines(
              journalLineInserts.map((line, index) => ({
                ...line,
                id: journalLineResults[index]?.id ?? ""
              })),
              journal.metadata,
              {
                controlAccountId: receivablesAccountId,
                revenueAccountIds: [
                  defaults.salesAccount,
                  accounts.shippingAccountId,
                  accounts.serviceJob?.serviceRevenue.id
                ].filter((id): id is string => !!id),
                cogsAccountId: cogsAccount
              }
            );
            // Keep the first control as the existing matching anchor, but capture
            // every emitted control line so multiline balances eliminate fully.
            const icJournalLineId = classifiedLines.find(
              (line) => line.role === "Control"
            )?.journalLineId;
            const intercompanyAmount = calculateSalesIntercompanyAmount(
              salesInvoiceLines.data,
              invoiceExchangeRate
            );

            if (icJournalLineId) {
              const icTxn = await trx
                .insertInto("intercompanyTransaction")
                .values({
                  companyGroupId: companyGroupId!,
                  sourceCompanyId: companyId,
                  targetCompanyId: intercompanyPartnerId,
                  sourceJournalLineId: icJournalLineId,
                  amount: intercompanyAmount,
                  currencyCode: invoiceCurrencyCode,
                  description: `Sales Invoice ${invoiceHeader.invoiceId}`,
                  documentType: "Invoice",
                  documentId: invoiceHeader.id,
                  status: "Unmatched"
                })
                .returning(["id"])
                .executeTakeFirstOrThrow();

              const eliminationLineInserts: Database["public"]["Tables"]["intercompanyEliminationLine"]["Insert"][] =
                classifiedLines.map((line) => ({
                  ...line,
                  accountId: accounts.standIns.storedAccountId(line.accountId),
                  companyId,
                  intercompanyTransactionId: icTxn.id,
                  createdBy: userId
                }));

              // Sales-order-based sales post COGS at SHIPMENT (a prior posting),
              // not on this invoice, so it is not in journalLineInserts. Capture
              // those shipment COGS lines via the deterministic invoice ->
              // salesInvoiceLine.salesOrderId -> shipment(sourceDocument = 'Sales
              // Order') link. Done once, here, and stored — never re-derived per
              // elimination run.
              const salesOrderIds = [
                ...new Set(
                  salesInvoiceLines.data
                    .map((line) => line.salesOrderId)
                    .filter((id): id is string => !!id)
                )
              ];
              if (cogsAccount && salesOrderIds.length > 0) {
                const shipmentCogsLines = await trx
                  .selectFrom("journalLine as jl")
                  .innerJoin("journal as j", (join) =>
                    join
                      .onRef("j.id", "=", "jl.journalId")
                      .onRef("j.companyId", "=", "jl.companyId")
                  )
                  .innerJoin("shipment as s", "s.id", "jl.documentId")
                  .select([
                    "jl.id as id",
                    "jl.accountId as accountId",
                    "jl.amount as amount",
                    "jl.quantity as quantity"
                  ])
                  .where("jl.companyId", "=", companyId)
                  .where("jl.accountId", "=", cogsAccount)
                  .where("s.companyId", "=", companyId)
                  .where("s.sourceDocument", "=", "Sales Order")
                  .where("s.sourceDocumentId", "in", salesOrderIds)
                  .where("j.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
                  .execute();
                for (const cogs of shipmentCogsLines) {
                  eliminationLineInserts.push({
                    companyId,
                    intercompanyTransactionId: icTxn.id,
                    role: "COGS",
                    journalLineId: cogs.id,
                    accountId: cogs.accountId!,
                    amount: cogs.amount ?? 0,
                    itemId: null,
                    quantity: cogs.quantity ?? null,
                    createdBy: userId
                  });
                }
              }

              if (eliminationLineInserts.length > 0) {
                await trx
                  .insertInto("intercompanyEliminationLine")
                  .values(eliminationLineInserts)
                  .execute();
              }
            }
          }

          // All disposal state changes share the journal transaction. Batch
          // monetary enrichment separately from direct-disposal lifecycle changes.
          const assetProceeds = new Map([
            ...journal.directDisposals.map(
              (entry) => [entry.assetId, entry.saleProceeds] as const
            ),
            ...journal.shippedDisposals.map(
              (entry) => [entry.assetId, entry.saleProceeds] as const
            )
          ]);
          if (assetProceeds.size > 0) {
            await trx
              .updateTable("fixedAsset")
              .set({
                saleProceeds: sql<number>`CASE "id" ${sql.join(
                  [...assetProceeds].map(
                    ([id, proceeds]) =>
                      sql`WHEN ${id} THEN ${proceeds}::numeric`
                  ),
                  sql` `
                )} ELSE "saleProceeds" END`,
                updatedBy: userId
              })
              .where("id", "in", [...assetProceeds.keys()])
              .where("companyId", "=", companyId)
              .execute();
          }
          if (journal.shippedDisposals.length > 0) {
            const updates = [
              ...new Map(
                journal.shippedDisposals.map((entry) => [
                  entry.disposalId,
                  entry
                ])
              ).values()
            ];
            await trx
              .updateTable("fixedAssetDisposal")
              .set({
                saleProceeds: sql<number>`CASE "id" ${sql.join(
                  updates.map(
                    (entry) =>
                      sql`WHEN ${entry.disposalId} THEN ${entry.saleProceeds}::numeric`
                  ),
                  sql` `
                )} ELSE "saleProceeds" END`,
                gainLoss: sql<number>`CASE "id" ${sql.join(
                  updates.map(
                    (entry) =>
                      sql`WHEN ${entry.disposalId} THEN ${entry.gainLoss}::numeric`
                  ),
                  sql` `
                )} ELSE "gainLoss" END`
              })
              .where(
                "id",
                "in",
                updates.map((entry) => entry.disposalId)
              )
              .where("companyId", "=", companyId)
              .execute();
          }
          if (journal.directDisposals.length > 0) {
            const disposedIds = new Set(
              journal.directDisposals.map((entry) => entry.assetId)
            );
            const disposed = await trx
              .updateTable("fixedAsset")
              .set({
                status: "Disposed",
                disposalDate: postingDate,
                disposalMethod: "Sale",
                updatedBy: userId
              })
              .where("id", "in", [...disposedIds])
              .where("companyId", "=", companyId)
              .where("status", "in", fixedAssetStatus.from("Disposed"))
              .executeTakeFirst();
            if (Number(disposed.numUpdatedRows) !== disposedIds.size) {
              throw new ValidationError({
                message: fixedAssetStatus.refusal(null, "Disposed")
              });
            }
            await trx
              .insertInto("fixedAssetDisposal")
              .values(
                journal.directDisposals.map((entry) => ({
                  fixedAssetId: entry.assetId,
                  disposalMethod: "Sale" as const,
                  disposalDate: postingDate,
                  saleProceeds: entry.saleProceeds,
                  netBookValueAtDisposal: entry.netBookValue,
                  gainLoss: entry.gainLoss,
                  companyId,
                  createdBy: userId
                }))
              )
              .execute();
          }

          const dateDue = await salesInvoicePostingDueDate(trx, {
            invoiceId,
            companyId,
            dateIssued,
            mode: backdatedTo ? "opening" : "post",
            expectedDueDate
          });

          const submitted = await trx
            .updateTable("salesInvoice")
            .set({
              dateIssued,
              dateDue,
              postingDate,
              status: "Submitted"
            })
            .where("id", "=", invoiceId)
            .where("companyId", "=", companyId)
            .where(
              "status",
              "in",
              salesInvoiceStatus.from("Submitted", ["Draft", "Pending"])
            )
            .executeTakeFirst();
          if (!submitted.numUpdatedRows) {
            throw new ValidationError({
              message: salesInvoiceStatus.refusal(null, "Submitted")
            });
          }
        });
        break;
      }

      case "void": {
        // Before the cutover the enable superseded this invoice's journal and
        // opened its receivable in the opening journal. The void builds the
        // invoice's posting again and negates it today, so it nets that
        // line, as the void of a memo dated before the cutover does.
        const cutoverDate = await readAccountingCutoverDate(db, companyId);
        const beforeCutover =
          !!invoiceHeader.postingDate &&
          isBeforeCutover(invoiceHeader.postingDate, cutoverDate);
        const rentalLineIds = salesInvoiceLines.data
          .filter((line) => line.invoiceLineType === "Rental")
          .map((line) => line.id);
        const contractInvoiceLines = salesInvoiceLines.data.filter(
          (line) => !!line.customerContractLineId
        );

        // Get shipments created from this invoice
        const shipments = await many(
          db,
          "shipment",
          {
            sourceDocument: "Sales Invoice",
            sourceDocumentId: invoiceId,
            companyId
          },
          { columns: ["id"] }
        );
        if (shipments.error)
          throw new Error("Failed to fetch invoice shipments");
        const invoiceShipments = shipments.data;

        const salesOrderLinesBySalesOrderLineId = salesOrderLines.reduce<
          Record<string, Database["public"]["Tables"]["salesOrderLine"]["Row"]>
        >((acc, salesOrderLine) => {
          acc[salesOrderLine.id] = salesOrderLine;
          return acc;
        }, {});

        // Reverse sales order line updates
        const salesOrderLineUpdates = salesInvoiceLines.data.reduce<
          Record<
            string,
            Database["public"]["Tables"]["salesOrderLine"]["Update"]
          >
        >((acc, invoiceLine) => {
          const salesOrderLine =
            salesOrderLinesBySalesOrderLineId[
              invoiceLine.salesOrderLineId ?? ""
            ];
          if (
            invoiceLine.salesOrderLineId &&
            salesOrderLine &&
            invoiceLine.quantity &&
            salesOrderLine.saleQuantity &&
            salesOrderLine.saleQuantity > 0
          ) {
            const newQuantityInvoiced = Math.max(
              0,
              (salesOrderLine.quantityInvoiced ?? 0) - invoiceLine.quantity
            );

            const invoicedComplete =
              newQuantityInvoiced >= salesOrderLine.saleQuantity;

            const updates: Database["public"]["Tables"]["salesOrderLine"]["Update"] =
              {
                quantityInvoiced: newQuantityInvoiced,
                invoicedComplete,
                salesOrderId: salesOrderLine.salesOrderId
              };

            return {
              ...acc,
              [invoiceLine.salesOrderLineId]: updates
            };
          }

          return acc;
        }, {});

        // Deferred revenue already recognized cannot be voided by flipping the
        // invoice journal alone — the recognition journal must be reversed
        // first. Planned rows are dropped inside the void transaction below.
        // A contract line has no Deferral rows (it posts to its position),
        // so this never refuses one: its VOID reclasses instead.
        const invoiceLineIds = salesInvoiceLines.data.map((line) => line.id);
        if (invoiceLineIds.length > 0) {
          const recognized = await db
            .selectFrom("revenueRecognitionSchedule")
            .select(["status"])
            .where("companyId", "=", companyId)
            .where("salesInvoiceLineId", "in", invoiceLineIds)
            .where("status", "=", "Posted")
            .executeTakeFirst();
          if (recognized) {
            throw new ValidationError({
              message: RECOGNIZED_REVENUE_VOID_ERROR
            });
          }
        }
        // Whether the void writes schedule rows or contract positions, and so
        // needs the company's position lock: a contract, rental or service
        // line (whose accruals it unbills), or a schedule row of a line. The
        // rows an invoice owns are written when it posts, so this stays true.
        const holdsSchedules =
          contractInvoiceLines.length > 0 ||
          rentalLineIds.length > 0 ||
          salesInvoiceLines.data.some((line) => !!line.serviceJobId) ||
          (invoiceLineIds.length > 0 &&
            (await db
              .selectFrom("revenueRecognitionSchedule")
              .select("id")
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", invoiceLineIds)
              .limit(1)
              .executeTakeFirst()) !== undefined);

        // Create reversing item ledger entries
        const reversingItemLedgerEntries: Database["public"]["Tables"]["itemLedger"]["Insert"][] =
          [];

        const originalItemLedger = await many(db, "itemLedger", {
          documentId: invoiceId,
          documentType: "Sales Shipment",
          companyId
        });
        if (originalItemLedger.error)
          throw new Error("Failed to fetch item ledger entries");
        const originalItemLedgerEntries = originalItemLedger.data;
        // The rebuild books plain revenue, shipping, tax and the receivable,
        // as the enable's legacy journals do. An invoice that posted anything
        // else before the cutover (stock, a rental or service-job line, a
        // schedule, a contract position, an asset disposal, an intercompany
        // receivable, project billing) is refused: its other legs came from
        // rows the enable has moved on.
        if (beforeCutover) {
          const customerId = invoiceHeader.customerId;
          const postedMore =
            invoiceShipments.length > 0 ||
            originalItemLedgerEntries.length > 0 ||
            holdsSchedules ||
            salesInvoiceLines.data.some(
              (line) => line.invoiceLineType === "Fixed Asset" || !!line.assetId
            ) ||
            (!!customerId &&
              (await db
                .selectFrom("customer")
                .select("id")
                .where("companyId", "=", companyId)
                .where("id", "=", customerId)
                .where("intercompanyCompanyId", "is not", null)
                .executeTakeFirst()) !== undefined) ||
            (await db
              .selectFrom("costLedger")
              .select("id")
              .where("companyId", "=", companyId)
              .where("documentType", "=", "Sales Shipment")
              .where("documentId", "=", invoiceId)
              .unionAll(
                db
                  .selectFrom("projectBillableItem")
                  .select("id")
                  .where("companyId", "=", companyId)
                  .where("salesInvoiceLineId", "in", [
                    ...invoiceLineIds,
                    // An id no line has: `in ()` is invalid SQL.
                    ""
                  ])
              )
              .limit(1)
              .executeTakeFirst()) !== undefined;
          if (postedMore) {
            throw new ValidationError({
              message: SALES_INVOICE_VOID_BEFORE_CUTOVER_ERROR
            });
          }
        }
        let voidDate = today;
        // Only standalone open AR is corrected on its own date. Keep a stock
        // or operational invoice's journal and subledgers together on today.
        if (
          postingStatus === "Provisional" &&
          invoiceHeader.postingDate &&
          invoiceHeader.postingDate !== today &&
          !originalItemLedgerEntries.length &&
          invoiceShipments.length === 0 &&
          salesOrderLineIds.length === 0 &&
          rentalLineIds.length === 0 &&
          !salesInvoiceLines.data.some(
            (line) =>
              line.serviceJobId || line.invoiceLineType === "Fixed Asset"
          )
        ) {
          // Costs, billable items and revenue schedules can exist without
          // an item movement. Use what the invoice actually posted.
          const postedLineIds = db
            .selectFrom("salesInvoiceLine")
            .select("id")
            .where("invoiceId", "=", invoiceId)
            .where("companyId", "=", companyId);
          const operationalRow = await db
            .selectFrom("costLedger")
            .select("id")
            .where("documentId", "=", invoiceId)
            .where("documentType", "=", "Sales Shipment")
            .where("companyId", "=", companyId)
            .unionAll(
              db
                .selectFrom("projectBillableItem")
                .select("id")
                .where("companyId", "=", companyId)
                .where("salesInvoiceLineId", "in", postedLineIds)
            )
            .unionAll(
              db
                .selectFrom("revenueRecognitionSchedule")
                .select("id")
                .where("companyId", "=", companyId)
                .where("salesInvoiceLineId", "in", postedLineIds)
            )
            .unionAll(
              db
                .selectFrom("customerContractLedgerEntry")
                .select("id")
                .where("companyId", "=", companyId)
                .where("salesInvoiceLineId", "in", postedLineIds)
            )
            .limit(1)
            .executeTakeFirst();
          if (!operationalRow) voidDate = invoiceHeader.postingDate;
        }

        if (originalItemLedgerEntries) {
          originalItemLedgerEntries.forEach((entry) => {
            reversingItemLedgerEntries.push({
              postingDate: voidDate,
              itemId: entry.itemId,
              quantity: -entry.quantity,
              locationId: entry.locationId,
              storageUnitId: entry.storageUnitId,
              entryType:
                entry.entryType === "Negative Adjmt."
                  ? "Positive Adjmt."
                  : "Negative Adjmt.",
              documentType: "Sales Shipment",
              documentId: invoiceHeader.id ?? undefined,
              externalDocumentId: entry.externalDocumentId,
              // A reversal copies the row it reverses.
              projectId: entry.projectId ?? null,
              createdBy: userId,
              companyId
            });
          });
        }

        // A Provisional journal has no accounting period.
        const accountingPeriodId =
          postingStatus === "Posted"
            ? await getCurrentAccountingPeriod(companyId, db, voidDate)
            : null;

        await db.transaction().execute(async (trx) => {
          await assertPostingStatusUnchanged(trx, companyId, postingStatus);
          // Locked before the journal is read, as a line account change locks
          // it before it adds lines: those are reversed with the rest, never
          // left on a voided invoice.
          const locked = await trx
            .selectFrom("salesInvoice")
            .select("status")
            .where("id", "=", invoiceId)
            .where("companyId", "=", companyId)
            .forUpdate()
            .executeTakeFirst();
          if (locked?.status === "Voided") {
            throw new ValidationError({
              message: "Sales invoice is already voided"
            });
          }
          await refuseVoidOfSettledInvoice(trx, "sales", {
            companyId,
            invoiceId,
            status: locked?.status
          });
          if (locked && !salesInvoiceStatus.can(locked.status, "Voided")) {
            throw new ValidationError({
              message: salesInvoiceStatus.refusal(locked.status, "Voided")
            });
          }
          await lockOrderLinesAsRead(
            trx,
            "salesOrderLine",
            companyId,
            salesOrderLines,
            "A sales order line changed while this invoice was voiding. Void the invoice again."
          );
          // Before the cutover the invoice's Posted lines are the opening
          // journal's receivable, not its posting: it is built again below.
          const journalEntries = beforeCutover
            ? []
            : await documentJournalLines(trx, companyId, {
                documentId: invoiceId,
                documentType: "Invoice"
              });

          // A Rental line's revenue legs reference the rental agreement, not
          // the invoice, so the query above misses them; a contract line's
          // revenue legs (and FX reclass) reference the contract. They share
          // the posting journal and the journal line reference of their
          // invoice line's AR leg, which is how they are found.
          const rentalJournalEntries =
            (rentalLineIds.length > 0 || contractInvoiceLines.length > 0) &&
            journalEntries.length > 0
              ? await documentJournalLines(trx, companyId, {
                  documentType: ["Rental Agreement", "Contract"],
                  journalId: [
                    ...new Set(journalEntries.map((entry) => entry.journalId))
                  ],
                  journalLineReference: [
                    ...new Set(
                      journalEntries
                        .map((entry) => entry.journalLineReference)
                        .filter((reference): reference is string => !!reference)
                    )
                  ]
                })
              : [];

          const reversedJournalEntries = [
            ...journalEntries,
            ...rentalJournalEntries
          ];
          const reversingJournalEntries: Omit<
            rows.Tables["journalLine"]["Insert"],
            "journalId"
          >[] = reversedJournalEntries.map((entry) => ({
            accountId: entry.accountId,
            // A reversed stand-in line names the same default, so the enable
            // re-points both sides together.
            accountDefaultRole: entry.accountDefaultRole,
            description: `VOID: ${entry.description}`,
            // A reversal is a sign flip of an already-posted value, which is
            // exact — no rounding to do.
            amount: -entry.amount,
            quantity: -entry.quantity,
            ...(entry.documentType === "Rental Agreement" ||
            entry.documentType === "Contract"
              ? {
                  documentType: entry.documentType,
                  documentId: entry.documentId
                }
              : {
                  documentType: "Invoice" as const,
                  documentId: invoiceHeader.id
                }),
            externalDocumentId: entry.externalDocumentId,
            documentLineReference: entry.documentLineReference,
            journalLineReference: entry.journalLineReference,
            companyId
          }));

          // The rebuilt posting, negated: its lines follow the reversed ones,
          // and carry their own dimension values.
          const rebuilt = beforeCutover
            ? await rebuildPreCutoverSalesInvoice(trx, {
                companyId,
                invoiceId,
                cutoverDate: cutoverDate!
              })
            : null;
          const rebuiltDimensions = (rebuilt?.lines ?? []).map((line) => {
            const { dimensions: _, dimensionValues, ...insert } = line;
            reversingJournalEntries.push({
              ...insert,
              description: `VOID: ${insert.description}`,
              amount: -Number(insert.amount),
              quantity: -Number(insert.quantity ?? 0),
              companyId
            });
            return dimensionValues ?? [];
          });

          // The position lock before any schedule row, as a recognition
          // proposal and a run's Recalculate, Post, Reverse and Delete take it
          // before they touch the run or its schedule rows. Taken after them,
          // a void holding a Draft run's row deadlocked with that run.
          if (holdsSchedules) await lockContractPositions(trx, companyId);

          if (invoiceLineIds.length > 0) {
            // Re-checked under lock: a run may have posted since the check
            // above, and its rows must never be dropped. Every row left is
            // Planned; a Draft recognition run may hold some, and its lines
            // go with them (a Draft is a proposal, not a commitment).
            const rows = await trx
              .selectFrom("revenueRecognitionSchedule")
              .select(["id", "status", "runLineId"])
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", invoiceLineIds)
              .forUpdate()
              .execute();
            if (rows.some((row) => row.status === "Posted")) {
              throw new ValidationError({
                message: RECOGNIZED_REVENUE_VOID_ERROR
              });
            }
            await syncDraftRecognitionRuns(trx, {
              companyId,
              userId,
              deletedScheduleIds: rows
                .filter((row) => row.runLineId !== null)
                .map((row) => row.id)
            });
            await trx
              .deleteFrom("revenueRecognitionSchedule")
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", invoiceLineIds)
              .execute();
          }

          // A service job's accruals are unbilled again: the reversed journal
          // restores the contract asset they were billed off.
          const serviceLineIds = salesInvoiceLines.data
            .filter((line) => !!line.serviceJobId)
            .map((line) => line.id);
          if (serviceLineIds.length > 0) {
            await trx
              .updateTable("revenueRecognitionSchedule")
              .set({
                billedBySalesInvoiceLineId: null,
                updatedBy: userId,
                updatedAt: datetime.timestamp()
              })
              .where("companyId", "=", companyId)
              .where("type", "=", "Accrual")
              .where("billedBySalesInvoiceLineId", "in", serviceLineIds)
              .execute();
          }

          // Undo what posting a Rental line consumed: its accruals are unbilled
          // again (the reversed journal restores the contract asset), and the
          // billing periods and charges it billed are billable again — and
          // remember the voided invoice, so the automated re-bill is held for
          // review.
          if (rentalLineIds.length > 0) {
            const updatedAt = datetime.timestamp();
            await trx
              .updateTable("revenueRecognitionSchedule")
              .set({
                billedBySalesInvoiceLineId: null,
                updatedBy: userId,
                updatedAt
              })
              .where("companyId", "=", companyId)
              .where("billedBySalesInvoiceLineId", "in", rentalLineIds)
              .execute();
            await trx
              .updateTable("rentalBillingPeriod")
              .set({
                status: "Pending",
                salesInvoiceLineId: null,
                voidedSalesInvoiceId: invoiceId,
                updatedBy: userId,
                updatedAt
              })
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", rentalLineIds)
              .where("status", "in", rentalBillingPeriodStatus.from("Pending"))
              .execute();
            await trx
              .updateTable("rentalAgreementCharge")
              .set({
                salesInvoiceLineId: null,
                voidedSalesInvoiceId: invoiceId,
                updatedBy: userId,
                updatedAt
              })
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", rentalLineIds)
              .execute();
            // A voided purchase option un-sells the unit: back on rent, but
            // only if nothing has moved the line on since it was sold.
            const soldAgreementLineIds = [
              ...new Set<string>(
                salesInvoiceLines.data
                  .filter(
                    (line) =>
                      line.invoiceLineType === "Rental" &&
                      line.rentalLineType === "Purchase Option"
                  )
                  .map((line) => line.rentalAgreementLineId)
                  .filter((id: string | null): id is string => !!id)
              )
            ];
            if (soldAgreementLineIds.length > 0) {
              await trx
                .updateTable("rentalAgreementLine")
                .set({ status: "On Rent", updatedBy: userId, updatedAt })
                .where("companyId", "=", companyId)
                .where("id", "in", soldAgreementLineIds)
                .where(
                  "status",
                  "in",
                  rentalAgreementLineStatus.from("On Rent", ["Sold"])
                )
                .execute();
            }
          }

          // Undo what drafting a contract invoice stamped: its schedule rows
          // are billable again (remembering the voided invoice, so the
          // automated re-bill is held for review) and the planned invoice is
          // Planned again.
          if (invoiceLineIds.length > 0) {
            const updatedAt = datetime.timestamp();
            await trx
              .updateTable("customerContractInvoiceLine")
              .set({
                salesInvoiceLineId: null,
                voidedSalesInvoiceId: invoiceId,
                updatedBy: userId,
                updatedAt
              })
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", invoiceLineIds)
              .execute();
          }
          await trx
            .updateTable("customerContractInvoice")
            .set({
              status: "Planned",
              salesInvoiceId: null,
              updatedBy: userId,
              updatedAt: datetime.timestamp()
            })
            .where("companyId", "=", companyId)
            .where("salesInvoiceId", "=", invoiceId)
            .where(
              "status",
              "in",
              customerContractInvoiceStatus.from("Planned")
            )
            .execute();

          // A project billing or service order invoice: its billable items
          // are billable again, remembering the voided invoice so a re-bill
          // is held for review (project billing P4).
          if (invoiceLineIds.length > 0) {
            await trx
              .updateTable("projectBillableItem")
              .set({
                status: "Unbilled",
                salesInvoiceLineId: null,
                voidedSalesInvoiceId: invoiceId,
                updatedBy: userId,
                updatedAt: datetime.timestamp()
              })
              .where("companyId", "=", companyId)
              .where("salesInvoiceLineId", "in", invoiceLineIds)
              .where(
                "status",
                "in",
                projectBillableItemStatus.from("Unbilled", ["Billed"])
              )
              .execute();
          }

          // A service job invoice: the job is Completed again, with no
          // invoice, so it can be invoiced again.
          const voidedServiceJobIds = [
            ...new Set(
              salesInvoiceLines.data.flatMap((line) =>
                line.serviceJobId ? [line.serviceJobId] : []
              )
            )
          ];
          await trx
            .updateTable("serviceJob")
            .set({
              status: "Completed",
              salesInvoiceId: null,
              updatedBy: userId,
              updatedAt: datetime.timestamp()
            })
            .where("companyId", "=", companyId)
            .where(
              "status",
              "in",
              serviceJobStatus.from("Completed", ["Invoiced"])
            )
            .where((eb) =>
              voidedServiceJobIds.length > 0
                ? eb.or([
                    eb("salesInvoiceId", "=", invoiceId),
                    eb("id", "in", voidedServiceJobIds)
                  ])
                : eb("salesInvoiceId", "=", invoiceId)
            )
            .execute();

          // Update sales order lines to reverse invoiced quantities
          await updateRowsById(
            trx,
            "salesOrderLine",
            companyId,
            Object.entries(salesOrderLineUpdates).map(([id, data]) => ({
              id,
              data
            }))
          );

          // Update sales orders status - fetch fresh data after updates
          const salesOrdersUpdated = Object.values(
            salesOrderLineUpdates
          ).reduce<string[]>((acc, update) => {
            if (update.salesOrderId && !acc.includes(update.salesOrderId)) {
              acc.push(update.salesOrderId);
            }
            return acc;
          }, []);

          for await (const salesOrderId of salesOrdersUpdated) {
            // Fetch fresh data after the sales order line updates
            const salesOrderLines = await trx
              .selectFrom("salesOrderLine")
              .selectAll()
              .where("salesOrderId", "=", salesOrderId)
              .execute();

            const areAllLinesInvoiced = salesOrderLines.every(
              (line) =>
                line.salesOrderLineType === "Comment" || line.invoicedComplete
            );

            const areAllLinesShipped = salesOrderLines.every(
              (line) =>
                line.salesOrderLineType === "Comment" ||
                line.salesOrderLineType === "Service" ||
                line.sentComplete
            );

            let status: Database["public"]["Tables"]["salesOrder"]["Row"]["status"] =
              "To Ship and Invoice";

            if (areAllLinesInvoiced && areAllLinesShipped) {
              status = "Completed";
            } else if (areAllLinesInvoiced) {
              status = "To Ship";
            } else if (areAllLinesShipped) {
              status = "To Invoice";
            }

            // If no lines are invoiced anymore, remove invoiced flag from shipments
            if (!areAllLinesInvoiced) {
              await trx
                .updateTable("shipment")
                .set({
                  invoiced: false
                })
                .where("sourceDocumentId", "=", salesOrderId)
                .where("companyId", "=", companyId)
                .execute();
            }

            await trx
              .updateTable("salesOrder")
              .set({
                status
              })
              .where("id", "=", salesOrderId)
              .where("companyId", "=", companyId)
              .where("status", "in", salesOrderStatus.from(status))
              .execute();
          }

          // A contract line's VOID is the negation of its Invoice entry —
          // the journal above reverses its legs exactly — then any pool the
          // negation drove below zero (the run already recognized part of
          // what this invoice deferred) is reclassed to the other pool, on
          // this VOID journal, so Deferred Revenue and Contract Assets stay
          // max(N, 0) / max(−N, 0).
          const contractVoidEntries: Omit<
            rows.Tables["customerContractLedgerEntry"]["Insert"],
            "journalId"
          >[] = [];
          if (contractInvoiceLines.length > 0) {
            // The position lock is held (holdsSchedules): taken above, before
            // the schedule rows.
            const invoiceEntries = await trx
              .selectFrom("customerContractLedgerEntry")
              .select([
                "customerContractId",
                "customerContractLineId",
                "salesInvoiceLineId",
                "deferredAmount",
                "deferredBase",
                "assetAmount",
                "assetBase"
              ])
              .where("companyId", "=", companyId)
              .where("entryType", "=", "Invoice")
              .where(
                "salesInvoiceLineId",
                "in",
                contractInvoiceLines.map((line) => line.id)
              )
              .orderBy("createdAt")
              .orderBy("id")
              .execute();
            if (invoiceEntries.length > 0) {
              const positions = await loadContractPositions(
                trx,
                companyId,
                invoiceEntries.map((entry) => entry.customerContractLineId)
              );
              const defaults = await trx
                .selectFrom("accountDefault")
                .select(["deferredRevenueAccount", "contractAssetAccount"])
                .where("companyId", "=", companyId)
                .executeTakeFirst();
              for (const entry of invoiceEntries) {
                const negation = negatePosition({
                  deferredAmount: Number(entry.deferredAmount),
                  deferredBase: Number(entry.deferredBase),
                  assetAmount: Number(entry.assetAmount),
                  assetBase: Number(entry.assetBase)
                });
                const before = addMovement(
                  positions.get(entry.customerContractLineId) ?? EMPTY_POSITION,
                  negation
                );
                const reclass = normalizePosition(before);
                const movement = addMovement(negation, reclass);
                positions.set(
                  entry.customerContractLineId,
                  addMovement(before, reclass)
                );
                contractVoidEntries.push({
                  customerContractId: entry.customerContractId,
                  customerContractLineId: entry.customerContractLineId,
                  entryType: "Void",
                  postingDate: voidDate,
                  salesInvoiceLineId: entry.salesInvoiceLineId,
                  ...movement,
                  companyId,
                  createdBy: userId
                });
                // Equal base on both pools: one Contract Assets / Deferred
                // Revenue pair.
                if (reclass.deferredBase !== 0) {
                  // The contract defaults never take a stand-in: the void
                  // refuses when either is empty, as the posting does.
                  const deferredRevenueAccount =
                    defaults?.deferredRevenueAccount;
                  const contractAssetAccount = defaults?.contractAssetAccount;
                  if (!deferredRevenueAccount || !contractAssetAccount) {
                    throw new ValidationError({
                      message:
                        "Voiding a contract invoice needs the Deferred Revenue and Contract Assets accounts mapped in the accounting defaults"
                    });
                  }
                  const invoiceLine = contractInvoiceLines.find(
                    (line) => line.id === entry.salesInvoiceLineId
                  );
                  const reference = nanoid();
                  for (const [target, accountClass, description, value] of [
                    [
                      deferredRevenueAccount,
                      "Liability",
                      "VOID: Deferred Revenue reclass",
                      reclass.deferredBase
                    ],
                    [
                      contractAssetAccount,
                      "Asset",
                      "VOID: Contract Assets reclass",
                      -reclass.assetBase
                    ]
                  ] as const) {
                    reversingJournalEntries.push({
                      accountId: target,
                      description,
                      amount: signedCreditAmount(accountClass, value),
                      quantity: invoiceLine?.quantity ?? 0,
                      documentType: "Contract",
                      documentId: entry.customerContractId,
                      externalDocumentId: invoiceHeader.customerReference,
                      documentLineReference: null,
                      journalLineReference: reference,
                      companyId
                    });
                  }
                }
              }
            }
          }

          // Nothing to reverse for a zero-value invoice — no empty VOID header.
          if (reversingJournalEntries.length > 0) {
            const voidJournalEntryId = await getNextSequence(
              trx,
              "journalEntry",
              companyId
            );

            const voidJournalResult = await trx
              .insertInto("journal")
              .values({
                journalEntryId: voidJournalEntryId,
                accountingPeriodId,
                description: `VOID Sales Invoice ${invoiceHeader.invoiceId}`,
                postingDate: voidDate,
                companyId,
                sourceType: "Sales Invoice",
                status: postingStatus,
                postedAt: datetime.timestamp(),
                postedBy: userId,
                createdBy: userId
              })
              .returning(["id"])
              .executeTakeFirstOrThrow();

            // Ids allocated first, so each reversing line can carry the
            // dimensions of the line it negates. The contract reclass lines
            // pushed after them negate nothing.
            const reversingLineIds = await allocateJournalLineIds(
              trx,
              reversingJournalEntries.length
            );
            await trx
              .insertInto("journalLine")
              .values(
                reversingJournalEntries.map((line, index) => ({
                  ...line,
                  id: reversingLineIds[index],
                  journalId: voidJournalResult.id
                }))
              )
              .execute();
            await copyJournalLineDimensions(trx, {
              companyId,
              reversals: reversedJournalEntries.map((entry, index) => ({
                originalLineId: entry.id,
                reversingLineId: reversingLineIds[index]!
              }))
            });

            const rebuiltDimensionRows = rebuiltDimensions.flatMap(
              (values, index) =>
                values.map(({ dimensionId, valueId }) => ({
                  journalLineId:
                    reversingLineIds[reversedJournalEntries.length + index]!,
                  dimensionId,
                  valueId,
                  companyId
                }))
            );
            if (rebuiltDimensionRows.length > 0) {
              await trx
                .insertInto("journalLineDimension")
                .values(rebuiltDimensionRows)
                .execute();
            }

            await negateDocumentTaxLedger(trx, {
              companyId,
              documentType: "Sales Invoice",
              documentId: invoiceId,
              journalId: voidJournalResult.id,
              postingDate: voidDate,
              createdBy: userId
            });
            // An invoice whose tax rows went with its journal: the rebuilt
            // tax ledger, negated, as the void journal books it.
            if (rebuilt?.taxLedger && !rebuilt.hadTaxLedger) {
              await insertTaxLedgers(trx, {
                companyId,
                userId,
                journals: [
                  {
                    journalId: voidJournalResult.id,
                    postingDate: voidDate,
                    taxLedger: { ...rebuilt.taxLedger, sign: -1 }
                  }
                ]
              });
            }

            if (contractVoidEntries.length > 0) {
              await trx
                .insertInto("customerContractLedgerEntry")
                .values(
                  contractVoidEntries.map((entry) => ({
                    ...entry,
                    journalId: voidJournalResult.id
                  }))
                )
                .execute();
            }
          }

          // Insert reversing item ledger entries
          if (reversingItemLedgerEntries.length > 0) {
            await trx
              .insertInto("itemLedger")
              .values(reversingItemLedgerEntries)
              .returning(["id"])
              .execute();
          }

          // Delete invoice-created shipments
          if (invoiceShipments && invoiceShipments.length > 0) {
            await trx
              .updateTable("shipment")
              .set({
                invoiced: false,
                status: "Voided",
                updatedAt: datetime.timestamp(),
                updatedBy: userId
              })
              .where(
                "id",
                "in",
                invoiceShipments.map((shipment) => shipment.id)
              )
              .where("companyId", "=", companyId)
              .where("status", "in", shipmentStatus.from("Voided"))
              .execute();
          }

          // Remove invoiced flag from related shipment if it exists
          if (invoiceHeader.shipmentId) {
            await trx
              .updateTable("shipment")
              .set({
                invoiced: false
              })
              .where("id", "=", invoiceHeader.shipmentId)
              .where("companyId", "=", companyId)
              .execute();
          }

          // Update invoice status to voided
          await trx
            .updateTable("salesInvoice")
            .set({
              status: "Voided",
              updatedAt: datetime.timestamp(),
              updatedBy: userId
            })
            .where("id", "=", invoiceId)
            .where("companyId", "=", companyId)
            .where("status", "in", salesInvoiceStatus.from("Voided"))
            .execute();
        });

        break;
      }
    }

    return { success: true };
  } catch (err) {
    // A failed VOID must not touch status: the invoice is still Posted and its
    // ledger/journal rows still stand, so forcing it to Draft would contradict
    // the books and let it be edited and posted a second time. Same guard
    // post-receipt, post-shipment and post-purchase-invoice carry.
    if (type !== "void") {
      await updateRows(
        db,
        "salesInvoice",
        { status: "Draft" },
        {
          id: invoiceId,
          companyId,
          status: [...salesInvoiceStatus.from("Draft", ["Pending"])]
        }
      );
    }
    throw err;
  }
}
export type MemoRow = Selectable<KyselyDatabase["memo"]>;

/** A memo journal line with the stand-in role the posting gives it. */
export type MemoJournalLineWithRole = MemoJournalLine & {
  accountDefaultRole: OptionalDefaultRole | null;
};

/** How a memo's tax posts (`planMemoTax`). */
export type MemoTaxPlan = {
  netAmount: number;
  /** Base amount through Tax Received (all of a customer memo's tax) or Tax
   *  Paid (a supplier memo's recoverable share, summed from `parts`, so the
   *  GL moves exactly what the ledger records). */
  taxToAccountBase: number;
  /** The tax split by the code's components: the memo's own tax, or the
   *  tax a Reverse Charge supplier memo self-assesses. */
  parts: ComponentTax[];
  /** A supplier memo on a Reverse Charge code: `parts` is self-assessed tax,
   *  owed to the authority on the reverse-charge account. */
  selfAssessed: boolean;
  /** All of the self-assessed tax, base; 0 unless `selfAssessed`. */
  selfAssessedBase: number;
};

/**
 * How a memo's tax posts. `amount` is the gross on AR or
 * AP and `taxAmount` the tax inside it, both in document currency.
 * - A customer memo moves all of its tax through Tax Received.
 * - A supplier memo moves only the recoverable share through Tax Paid and
 *   leaves the rest in the reason leg.
 * - A supplier memo on a Reverse Charge code carries no tax, but reverses
 *   (or adds) the tax its bill self-assessed, as the purchase invoice does.
 * - With no code a supplier memo moves no tax, as a legacy purchase line
 *   folded its tax into cost.
 * `taxCode` carries only the components in force on the memo's tax point. A
 * coded memo is split even at 0 tax, so its ledger rows name the authority.
 * Shared by the posting and the pre-cutover rebuild, so both build the same
 * journal.
 */
export function planMemoTax(args: {
  isAR: boolean;
  amount: number;
  taxAmount: number;
  exchangeRate: number;
  decimals: number;
  taxCode: TaxCodeInput | undefined;
}): MemoTaxPlan {
  const { isAR, amount, taxAmount, exchangeRate, decimals, taxCode } = args;
  const netAmount = round(amount - taxAmount, decimals);
  const base = toBaseAmount(netAmount, exchangeRate);
  const none = { selfAssessed: false, selfAssessedBase: 0 };
  if (!taxCode || taxCode.components.length === 0) {
    return {
      netAmount,
      taxToAccountBase:
        isAR && taxAmount > 0 ? toBaseAmount(taxAmount, exchangeRate) : 0,
      parts: [],
      ...none
    };
  }
  if (!isAR && taxCode.calculationType === "Reverse Charge") {
    const parts =
      purchaseLineTaxParts({ base, taxAmount: 0, code: taxCode })
        .selfAssessedParts ?? [];
    return {
      netAmount,
      taxToAccountBase: recoverableTax(parts),
      parts,
      selfAssessed: true,
      selfAssessedBase: parts.reduce((total, part) => total + part.taxAmount, 0)
    };
  }
  const lineTax = taxAmount > 0 ? toBaseAmount(taxAmount, exchangeRate) : 0;
  const parts = splitLineTax({
    base,
    lineTax,
    components: taxCode.components,
    scale: SCALE
  });
  return {
    netAmount,
    taxToAccountBase: isAR ? lineTax : recoverableTax(parts),
    parts,
    ...none
  };
}

/**
 * The tax-ledger input of a coded or taxed memo: one line at its net. A
 * customer credit and a supplier debit reverse tax the invoice recorded, so
 * they write negative; the other two add to it. Shared by the posting and
 * the cutover backfill.
 */
export function memoTaxLedger(args: {
  memo: {
    id: string;
    direction: "Credit" | "Debit";
    currencyCode: string;
    taxCodeId: string | null;
  };
  isAR: boolean;
  partyId: string;
  exchangeRate: number;
  taxAmount: number;
  plan: MemoTaxPlan;
  taxCode: TaxCodeInput | undefined;
}): TaxLedgerDocument {
  const { memo, isAR, partyId, exchangeRate, plan } = args;
  return {
    source: isAR ? "Sales" : "Purchase",
    documentType: "Memo",
    documentId: memo.id,
    customerId: isAR ? partyId : null,
    supplierId: isAR ? null : partyId,
    currencyCode: memo.currencyCode,
    exchangeRate,
    sign: (memo.direction === "Credit") === isAR ? -1 : 1,
    lines: [
      {
        documentLineId: null,
        taxCodeId: memo.taxCodeId,
        taxableBase: toBaseAmount(plan.netAmount, exchangeRate),
        components: plan.parts,
        taxPercent: args.taxCode
          ? effectiveTaxPercent(args.taxCode.components)
          : 0,
        taxAmount: plan.selfAssessed
          ? plan.selfAssessedBase
          : toBaseAmount(args.taxAmount, exchangeRate),
        exempt: null,
        selfAssessed: plan.selfAssessed
      }
    ]
  };
}

/**
 * A memo's tax legs (`buildMemoJournal` `taxLegs`): one per component, on
 * the component's own Tax Received (customer) or Tax Paid (supplier)
 * account, weighted by the tax the ledger records for it, so each account
 * moves as its ledger rows do. Empty for a memo with no code.
 */
export function memoTaxLegs(
  parts: ComponentTax[],
  isAR: boolean
): Array<{ accountId: string | null; weight: number }> {
  return parts
    .map((part) => ({
      accountId:
        (isAR
          ? part.component.taxReceivedAccountId
          : part.component.taxPaidAccountId) ?? null,
      weight: isAR ? part.taxAmount : part.recoverableAmount
    }))
    .filter((leg) => leg.weight !== 0);
}

/** A credit memo that credits a contract or a rental agreement. */
export function isContractOrRentalCredit(memo: MemoRow): boolean {
  return (
    memo.direction === "Credit" &&
    Boolean(memo.customerContractId || memo.rentalAgreementId)
  );
}

/**
 * The reason account of a memo that credits no contract and no rental
 * agreement. A customer-RMA credit memo books to Sales Returns, which falls
 * back to Sales when empty (`resolveDefaultAccount`).
 */
export function plainMemoReasonAccount(
  memo: MemoRow,
  defaults: Selectable<KyselyDatabase["accountDefault"]>,
  isAR: boolean,
  postingStatus: AutomaticJournalStatus
): {
  accountId: string | null;
  accountDefaultRole: OptionalDefaultRole | null;
} {
  if (memo.salesReturnOrderId) {
    return resolveDefaultAccount(
      defaults,
      "salesReturnsAccount",
      postingStatus
    );
  }
  return {
    accountId: memo.purchaseReturnOrderId
      ? defaults.goodsReceivedNotInvoicedAccount
      : isAR
        ? defaults.salesDiscountAccount
        : defaults.supplierPaymentDiscountAccount,
    accountDefaultRole: null
  };
}

/**
 * The lines with their stand-in roles. Only the reason leg can be a
 * stand-in; it is the line on the reason account.
 */
export function withReasonRole(
  lines: MemoJournalLine[],
  reasonAccountId: string,
  reasonAccountDefaultRole: OptionalDefaultRole | null
): MemoJournalLineWithRole[] {
  return lines.map((line) => ({
    ...line,
    accountDefaultRole:
      line.accountId === reasonAccountId ? reasonAccountDefaultRole : null
  }));
}

/**
 * The carried cost a supplier-return memo's reason leg clears, in base
 * currency. Undefined for every other memo, and for a return with no cost
 * basis.
 */
export async function supplierReturnCarriedCost(
  trx: Transaction<KyselyDatabase>,
  memo: MemoRow
): Promise<number | undefined> {
  const costs = await supplierReturnCarriedCosts(trx, [memo], memo.companyId);
  return costs.get(memo.id);
}

/** `supplierReturnCarriedCost` for many memos, in a fixed number of reads. */
export async function supplierReturnCarriedCosts(
  trx: Transaction<KyselyDatabase>,
  memos: MemoRow[],
  companyId: string
): Promise<Map<string, number | undefined>> {
  // Supplier returns only: the reason leg (GRNI) must clear exactly what the
  // return SHIPMENT debited — the goods' carried cost, already in BASE
  // currency (do NOT scale by the memo's exchange rate) — while the control
  // leg (AP) moves by what the supplier agreed to credit. Recover the carried
  // cost here and let the builder book the difference as a purchase price
  // variance; without it GRNI keeps a residual for the life of the company.
  const result = new Map<string, number | undefined>();
  const returns = memos.filter((memo) => memo.purchaseReturnOrderId);
  if (returns.length === 0) return result;
  const returnOrderIds = [
    ...new Set(returns.map((memo) => memo.purchaseReturnOrderId!))
  ];
  // Posted shipments only: a voided shipment's journal was reversed but its
  // costLedger rows survive, so counting it would over-credit GRNI.
  const shipments = await trx
    .selectFrom("shipment")
    .select(["id", "sourceDocumentId"])
    .where("sourceDocument", "=", "Purchase Return Order")
    .where("sourceDocumentId", "in", returnOrderIds)
    .where("status", "=", "Posted")
    .where("companyId", "=", companyId)
    .execute();
  const shipmentIds = shipments.map((row) => row.id);
  if (shipmentIds.length === 0) return result;

  const [costRows, creditLines] = await Promise.all([
    trx
      .selectFrom("costLedger")
      .select(["documentId", "itemId", "quantity", "cost"])
      .where("documentType", "=", "Purchase Return Shipment")
      .where("documentId", "in", shipmentIds)
      // What the shipment relieved. A shipment that ships units an inspection
      // reject wrote off first puts them back (a positive row at the
      // write-off's cost), which is not carried cost the return took out.
      .where("quantity", "<", 0)
      .where("companyId", "=", companyId)
      .execute(),
    trx
      .selectFrom("purchaseReturnOrderCreditLine")
      .select(["memoId", "purchaseReturnOrderLineId", "quantity"])
      .where(
        "memoId",
        "in",
        returns.map((memo) => memo.id)
      )
      .where("companyId", "=", companyId)
      .execute()
  ]);
  const lineIds = [
    ...new Set(
      creditLines.map((row) => row.purchaseReturnOrderLineId as string)
    )
  ];
  const returnLines = lineIds.length
    ? await trx
        .selectFrom("purchaseReturnOrderLine")
        .select(["id", "itemId"])
        .where("id", "in", lineIds)
        .where("companyId", "=", companyId)
        .execute()
    : [];
  const itemByLine = new Map(
    returnLines.map((row) => [row.id as string, row.itemId as string])
  );
  const returnOrderByShipment = new Map(
    shipments.map((row) => [row.id, row.sourceDocumentId])
  );

  // Per return order, per-item carried cost per unit, from what its
  // shipments relieved.
  const relievedByReturn = new Map<
    string,
    Map<string, { qty: number; cost: number }>
  >();
  for (const row of costRows) {
    const returnOrderId = returnOrderByShipment.get(row.documentId as string);
    if (!returnOrderId) continue;
    const relieved =
      relievedByReturn.get(returnOrderId) ??
      new Map<string, { qty: number; cost: number }>();
    relievedByReturn.set(returnOrderId, relieved);
    const key = row.itemId as string;
    const prev = relieved.get(key) ?? { qty: 0, cost: 0 };
    relieved.set(key, {
      qty: prev.qty + Math.abs(Number(row.quantity ?? 0)),
      cost: prev.cost + Math.abs(Number(row.cost ?? 0))
    });
  }

  for (const memo of returns) {
    const relieved = relievedByReturn.get(memo.purchaseReturnOrderId!);
    // Credited quantity x that item's per-unit carried cost.
    let carried = 0;
    for (const creditLine of creditLines) {
      if (creditLine.memoId !== memo.id) continue;
      const itemId = itemByLine.get(
        creditLine.purchaseReturnOrderLineId as string
      );
      const totals = itemId ? relieved?.get(itemId) : undefined;
      if (!totals || totals.qty === 0) continue;
      carried += (totals.cost / totals.qty) * Number(creditLine.quantity ?? 0);
    }
    // Only override when we actually recovered a cost basis. A zero-cost or
    // accounting-disabled-at-shipment return keeps the two-line shape.
    result.set(memo.id, carried > 0 ? carried : undefined);
  }
  return result;
}
export type PostMemoArgs = {
  type: "post" | "void";
  memoId: string;
  companyId: string;
  userId: string;
  today: string;
  /** The date the caller asked a post to take (`backdatedPostingDate`). */
  requestedPostingDate?: { ctx: ServiceContext; date: string };
};

/** The endpoint's commit boundary. Headers, defaults and account classes come from this transaction. */
export function postMemoTransaction(
  db: Kysely<KyselyDatabase>,
  args: PostMemoArgs
): Promise<{ journalId: string | null }> {
  const { type, memoId, companyId, userId, today } = args;
  const requested = type === "post" ? args.requestedPostingDate : undefined;
  return db.transaction().execute(async (trx) => {
    const memo = await trx
      .selectFrom("memo")
      .selectAll()
      .where("id", "=", memoId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!memo) throw new NotFoundError({ message: "Memo not found" });
    if (type === "post" && memo.status === "Posted") {
      if (requested && requested.date !== memo.postingDate) {
        throw new ConflictError({
          message: `This memo is already posted on ${memo.postingDate}. To post it on another date, void it and create a replacement draft.`
        });
      }
      return { journalId: memo.journalId };
    }
    if (type === "void" && memo.status === "Voided") {
      return { journalId: memo.journalId };
    }
    if (memo.status !== (type === "post" ? "Draft" : "Posted")) {
      throw new Error(`Cannot ${type} memo in status ${memo.status}`);
    }
    // Every memo posts a journal: Provisional before the company's accounting
    // cutover, Posted after it. FOR SHARE holds the cutover until commit. A
    // Provisional journal has no accounting period.
    const cutoverDate = await readAccountingCutoverDate(trx, companyId);
    const postingStatus = postingStatusFor(cutoverDate);
    const backdatedTo = requested
      ? backdatedPostingDate(requested.ctx, {
          requested: requested.date,
          today,
          postingStatus
        })
      : null;
    if (
      backdatedTo &&
      (memo.salesReturnOrderId || memo.purchaseReturnOrderId)
    ) {
      throw new ValidationError({
        message: "A backdated post cannot credit a return order."
      });
    }
    // Their schedule rows and contract movements hold their own dates.
    if (backdatedTo && (memo.customerContractId || memo.rentalAgreementId)) {
      throw new ValidationError({
        message:
          "A backdated post cannot credit a rental or a customer contract."
      });
    }
    const postingDate =
      type === "post"
        ? (backdatedTo ?? today)
        : voidPostingDate({
            documentPostingDate: memo.postingDate,
            today,
            postingStatus
          });
    const timestamp = datetime.timestamp();
    let accountingPeriodId: string | null = null;
    if (postingStatus === "Posted") {
      accountingPeriodId = await getCurrentAccountingPeriod(
        companyId,
        trx,
        postingDate
      );
      const period = await trx
        .selectFrom("accountingPeriod")
        .select(["id", "closeStatus", "closedAt"])
        .where("id", "=", accountingPeriodId)
        .where("companyId", "=", companyId)
        .forShare()
        .executeTakeFirst();
      if (
        !period ||
        period.closeStatus === "Locked" ||
        period.closeStatus === "Closed" ||
        period.closedAt
      )
        throw new Error("Accounting period is closed or locked");
    }
    if (type === "void") {
      // Posting a consuming payment takes this same memo lock. A void cannot
      // erase its source while that payment still carries the application.
      const consumption = await trx
        .selectFrom("invoiceSettlement as s")
        .leftJoin("payment as applying", (join) =>
          join
            .onRef("applying.id", "=", "s.appliedViaPaymentId")
            .onRef("applying.companyId", "=", "s.companyId")
        )
        .leftJoin("payment as refund", (join) =>
          join
            .onRef("refund.id", "=", "s.paymentId")
            .onRef("refund.companyId", "=", "s.companyId")
        )
        .select("s.id")
        .where("s.companyId", "=", companyId)
        .where((eb) =>
          eb.or([
            eb.and([
              eb("s.memoId", "=", memoId),
              eb.or([
                eb("s.appliedViaPaymentId", "is", null),
                eb("applying.status", "=", "Posted")
              ])
            ]),
            eb.and([
              eb("s.targetMemoId", "=", memoId),
              eb("refund.status", "=", "Posted")
            ])
          ])
        )
        .limit(1)
        .executeTakeFirst();
      if (consumption) {
        throw new Error(
          "Cannot void a consumed memo; void its applying payment or remove its direct application first"
        );
      }
      let journalId: string | null = null;
      const insertVoidJournal = async () =>
        (
          await trx
            .insertInto("journal")
            .values({
              journalEntryId: await getNextSequence(
                trx,
                "journalEntry",
                companyId
              ),
              accountingPeriodId,
              description: `VOID Memo ${memo.memoId}`,
              postingDate,
              companyId,
              sourceType:
                memo.direction === "Credit" ? "Credit Memo" : "Debit Memo",
              status: postingStatus,
              postedAt: timestamp,
              postedBy: userId,
              createdBy: userId
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
      // Before the cutover the memo's own journal is Superseded, and the
      // opening journal carries the memo's open amount. The void builds the
      // memo's posting again and negates it, today, so it nets that line.
      if (memo.postingDate && isBeforeCutover(memo.postingDate, cutoverDate)) {
        const rebuilt = await rebuildMemoJournal(trx, memo, postingStatus);
        const reversedId = await insertVoidJournal();
        journalId = reversedId;
        await negateDocumentTaxLedger(trx, {
          companyId,
          documentType: "Memo",
          documentId: memoId,
          journalId: reversedId,
          postingDate,
          createdBy: userId
        });
        const lines = await trx
          .insertInto("journalLine")
          .values(
            rebuilt.lines.map((line) => ({
              journalId: reversedId,
              accountId: line.accountId,
              amount: -line.amount,
              quantity: line.quantity,
              description: `VOID: ${line.description}`,
              documentType: "Memo" as const,
              documentId: memoId,
              journalLineReference: line.journalLineReference,
              accountDefaultRole: line.accountDefaultRole,
              companyId
            }))
          )
          .returning("id")
          .execute();
        const dimensionValues = rebuilt.dimensions.flatMap((dimension) =>
          lines.map((line) => ({
            journalLineId: line.id,
            ...dimension,
            companyId
          }))
        );
        if (dimensionValues.length) {
          await trx
            .insertInto("journalLineDimension")
            .values(dimensionValues)
            .execute();
        }
      } else if (memo.journalId) {
        const originalJournal = await trx
          .selectFrom("journal")
          .select(["id", "status", "sourceType"])
          .where("id", "=", memo.journalId)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
        if (
          !originalJournal ||
          !(OPEN_ITEM_JOURNAL_STATUSES as readonly string[]).includes(
            originalJournal.status
          ) ||
          originalJournal.sourceType !==
            (memo.direction === "Credit" ? "Credit Memo" : "Debit Memo")
        )
          throw new NotFoundError({
            message: "Original memo journal not found in this company"
          });
        const original = await trx
          .selectFrom("journalLine")
          .innerJoin("journal", (join) =>
            join
              .onRef("journal.id", "=", "journalLine.journalId")
              .onRef("journal.companyId", "=", "journalLine.companyId")
          )
          .selectAll("journalLine")
          .where("journalLine.journalId", "=", memo.journalId)
          .where("journalLine.companyId", "=", companyId)
          .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
          .orderBy("journalLine.id")
          .execute();
        if (!original.length) {
          throw new Error("Original memo journal has no lines to reverse");
        }
        const reversedId = await insertVoidJournal();
        journalId = reversedId;
        await negateDocumentTaxLedger(trx, {
          companyId,
          documentType: "Memo",
          documentId: memoId,
          journalId: reversedId,
          postingDate,
          createdBy: userId
        });
        const lines = await trx
          .insertInto("journalLine")
          .values(
            original.map((line) => ({
              journalId: reversedId,
              accountId: line.accountId,
              amount: -Number(line.amount),
              quantity: line.quantity,
              description: `VOID: ${line.description ?? ""}`,
              documentType: "Memo" as const,
              documentId: memoId,
              documentLineReference: line.documentLineReference,
              journalLineReference: line.journalLineReference,
              accountDefaultRole: line.accountDefaultRole,
              companyId
            }))
          )
          .returning("id")
          .execute();
        const dimensions = await trx
          .selectFrom("journalLineDimension")
          .select(["journalLineId", "dimensionId", "valueId"])
          .where("companyId", "=", companyId)
          .where(
            "journalLineId",
            "in",
            original.map((line) => line.id)
          )
          .execute();
        const reverseByOriginal = new Map(
          original.map((line, index) => [line.id, lines[index]!.id])
        );
        if (dimensions.length) {
          await trx
            .insertInto("journalLineDimension")
            .values(
              dimensions.map((d) => ({
                ...d,
                journalLineId: reverseByOriginal.get(d.journalLineId)!,
                companyId
              }))
            )
            .execute();
        }
      }
      // A rental early-return credit gives its periods back: its Planned
      // Deferral rows go (index.ts refused the void if any had posted or a
      // Draft run held one) and the adjustments return to Pending, so the
      // next invoice run credits them on a new memo.
      if (memo.rentalAgreementId) {
        await trx
          .deleteFrom("revenueRecognitionSchedule")
          .where("companyId", "=", companyId)
          .where("memoId", "=", memoId)
          .where("status", "=", "Planned")
          .where("runLineId", "is", null)
          .execute();
        await trx
          .updateTable("rentalBillingPeriod")
          .set({
            status: "Pending",
            memoId: null,
            updatedBy: userId,
            updatedAt: timestamp
          })
          .where("companyId", "=", companyId)
          .where("memoId", "=", memoId)
          .where("status", "in", rentalBillingPeriodStatus.from("Pending"))
          .execute();
      }
      await trx
        .updateTable("memo")
        .set({
          status: "Voided",
          voidedAt: timestamp,
          voidedBy: userId,
          updatedAt: timestamp,
          updatedBy: userId
        })
        .where("id", "=", memoId)
        .where("companyId", "=", companyId)
        .where("status", "in", memoStatus.from("Voided", ["Posted"]))
        .execute();
      return { journalId };
    }

    if (Boolean(memo.customerId) === Boolean(memo.supplierId)) {
      throw new Error("Memo must have exactly one customer or supplier");
    }
    const isAR = Boolean(memo.customerId);
    const partyId = (isAR ? memo.customerId : memo.supplierId)!;
    const company = await trx
      .selectFrom("company")
      .select(["companyGroupId", "baseCurrencyCode"])
      .where("id", "=", companyId)
      .executeTakeFirst();
    if (!company?.companyGroupId || !memo.currencyCode) {
      throw new Error("Memo currency configuration is missing");
    }
    const currency = await trx
      .selectFrom("currency")
      .select("decimalPlaces")
      .where("companyGroupId", "=", company.companyGroupId)
      .where("code", "=", memo.currencyCode)
      .executeTakeFirst();
    if (!currency || currency.decimalPlaces == null) {
      throw new Error("Memo currency decimal places are not configured");
    }
    const amount = Number(memo.amount);
    const exchangeRate = Number(memo.exchangeRate);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("Memo amount must be positive and finite");
    }
    toBaseAmount(amount, exchangeRate);
    if (toDocumentAmount(amount, 1, currency.decimalPlaces) !== amount) {
      throw new Error("Memo amount exceeds document currency precision");
    }
    if (company.baseCurrencyCode === memo.currencyCode && exchangeRate !== 1) {
      throw new Error("Base-currency memo must use exchange rate 1");
    }
    // The tax inside the memo: `amount` is the gross on AR
    // or AP, `taxAmount` the tax the form computed forward from the net. The
    // code splits on the memo's tax point, its memo date; a coded memo with
    // no component in force then is refused, whatever its tax.
    const memoTax = Number(memo.taxAmount ?? 0);
    const memoTaxCode = memo.taxCodeId
      ? (
          await loadTaxCodesInForce(trx, {
            companyId,
            taxCodeIds: [memo.taxCodeId],
            taxPointDate: memo.memoDate,
            document: "memo"
          })
        ).get(memo.taxCodeId)
      : undefined;
    const memoTaxPlan = planMemoTax({
      isAR,
      amount,
      taxAmount: memoTax,
      exchangeRate,
      decimals: currency.decimalPlaces,
      taxCode: memoTaxCode
    });
    const { netAmount, taxToAccountBase, parts: memoTaxParts } = memoTaxPlan;
    const party = isAR
      ? await trx
          .selectFrom("customer")
          .select(["customerTypeId as typeId", "intercompanyCompanyId"])
          .where("id", "=", partyId)
          .where("companyId", "=", companyId)
          .executeTakeFirst()
      : await trx
          .selectFrom("supplier")
          .select(["supplierTypeId as typeId", "intercompanyCompanyId"])
          .where("id", "=", partyId)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
    if (!party)
      throw new NotFoundError({
        message: "Memo counterparty not found in this company"
      });
    const defaults = await trx
      .selectFrom("accountDefault")
      .selectAll()
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!defaults) {
      throw new Error("Accounting defaults are required before posting");
    }
    const controlAccountId = isAR
      ? defaults.receivablesAccount
      : defaults.payablesAccount;
    // Return-order memos override the reason (offset) account. A customer-RMA
    // credit memo books to contra-revenue (salesReturnsAccount, fallback
    // salesAccount); a supplier-return DEBIT memo nets GRNI against payables —
    // its shipment already DEBITED GRNI at carried cost, so the memo's reason
    // leg credits GRNI back to zero while the control leg reduces AP. Every
    // other memo keeps the deterministic-by-party offset.
    //
    // A contract cancellation credit lowers each credited line's position:
    // it debits Deferred Revenue up to the line's deferred pool
    // and Contract Assets for the rest, so the cancelled months are never
    // recognized afterwards and anything already recognized becomes an
    // asset the next run clears against the cancellation's catch-up rows.
    const contractCredit =
      memo.customerContractId && isAR && memo.direction === "Credit"
        ? await planContractCredit(trx, {
            memoId,
            companyId,
            customerContractId: memo.customerContractId,
            amount: netAmount,
            exchangeRate
          })
        : null;
    // A rental early-return credit books what the negative Rent invoice line
    // did: the unearned part off Deferred Revenue (shrinking the period's
    // Planned rows), anything already recognized off Rental Income.
    const rentalCredit =
      memo.rentalAgreementId && isAR && memo.direction === "Credit"
        ? await loadRentalCredit(trx, {
            memoId,
            companyId,
            rentalAgreementId: memo.rentalAgreementId,
            amount: netAmount,
            decimals: currency.decimalPlaces
          })
        : null;
    const rentalAccountIds = {
      deferredRevenue: defaults.deferredRevenueAccount,
      rentalIncome: defaults.rentalIncomeAccount
    };
    const contractAccountIds = contractCredit
      ? {
          deferredRevenue: defaults.deferredRevenueAccount,
          contractAsset: defaults.contractAssetAccount,
          sales: defaults.salesAccount,
          fxGain: defaults.realizedExchangeGainAccount,
          fxLoss: defaults.realizedExchangeLossAccount
        }
      : null;
    const plainReason =
      contractCredit || rentalCredit
        ? null
        : plainMemoReasonAccount(memo, defaults, isAR, postingStatus);
    const reasonAccountDefaultRole = plainReason?.accountDefaultRole ?? null;
    const reasonAccountId = plainReason
      ? plainReason.accountId
      : defaults.deferredRevenueAccount;
    if (!controlAccountId || !reasonAccountId) {
      throw new Error("Memo control and reason account defaults are required");
    }
    // The legs replacing the reason leg of a contract or rental credit,
    // each account required only when its leg posts.
    const contractLegs = contractCredit
      ? contractCreditLegs(contractCredit, contractAccountIds!)
      : rentalCredit
        ? rentalCredit.legs.map((leg) => ({
            ...leg,
            accountId: rentalAccountIds[leg.account]
          }))
        : [];
    for (const leg of contractLegs) {
      if (!leg.accountId) {
        throw new Error(
          `${rentalCredit ? "Rental" : "Contract"} credit memos need the ${leg.description} account mapped in the accounting defaults`
        );
      }
    }
    const memoTaxAccountId = isAR
      ? defaults.taxReceivedAccount
      : defaults.taxPaidAccount;
    const memoTaxLegAccounts =
      taxToAccountBase > 0 ? memoTaxLegs(memoTaxParts, isAR) : [];
    const reverseChargeAccountId = memoTaxPlan.selfAssessedBase
      ? defaults.reverseChargeSalesTaxPayableAccount
      : null;
    if (memoTaxPlan.selfAssessedBase && !reverseChargeAccountId) {
      throw new ValidationError({
        message:
          "Set the Reverse Charge Sales Tax account default before posting a memo on a reverse charge code"
      });
    }
    const accountIds = [
      ...new Set(
        [
          controlAccountId,
          reasonAccountId,
          ...(taxToAccountBase > 0 ? [memoTaxAccountId] : []),
          ...memoTaxLegAccounts.map((leg) => leg.accountId),
          reverseChargeAccountId,
          ...contractLegs.map((leg) => leg.accountId)
        ].filter((id): id is string => !!id)
      )
    ];
    const accounts = await trx
      .selectFrom("account")
      .select(["id", "class"])
      .where("id", "in", accountIds)
      .where("companyGroupId", "=", company.companyGroupId)
      .where("active", "=", true)
      .where("isGroup", "=", false)
      .execute();
    const control = accounts.find((a) => a.id === controlAccountId);
    const reason = accounts.find((a) => a.id === reasonAccountId);
    if (
      accounts.length !== accountIds.length ||
      control?.class !== (isAR ? "Asset" : "Liability") ||
      !reason?.class ||
      contractLegs.some(
        (leg) =>
          accounts.find((a) => a.id === leg.accountId)?.class !==
          leg.accountClass
      )
    ) {
      throw new Error(
        "Memo accounts must be active posting accounts in this company group with the correct control class"
      );
    }
    const reasonAmountBase = await supplierReturnCarriedCost(trx, memo);

    const { lines } = buildMemoJournal({
      memoId,
      companyId,
      isAR,
      direction: memo.direction,
      amount,
      exchangeRate,
      journalLineReference: nanoid(),
      controlAccountId,
      reasonAccountId,
      reasonAccountClass: reason.class,
      reasonAmountBase,
      varianceAccountId: defaults.purchaseVarianceAccount,
      taxAmount: memoTax,
      taxAmountBase: taxToAccountBase,
      taxAccountId: memoTaxAccountId,
      taxAccountClass: accounts.find((a) => a.id === memoTaxAccountId)?.class,
      taxLegs: memoTaxLegAccounts.map((leg) => ({
        ...leg,
        accountClass: accounts.find((a) => a.id === leg.accountId)?.class
      })),
      selfAssessed: reverseChargeAccountId
        ? {
            amountBase: memoTaxPlan.selfAssessedBase,
            accountId: reverseChargeAccountId,
            accountClass: accounts.find((a) => a.id === reverseChargeAccountId)
              ?.class
          }
        : undefined,
      reasonDescription: memo.purchaseReturnOrderId
        ? "Goods Received Not Invoiced"
        : contractCredit || rentalCredit
          ? "Deferred Revenue"
          : undefined
    });
    if (contractCredit || rentalCredit) {
      // The builder books one reason leg (index 1, after the control leg).
      // Replace it with the contract legs; they add up to it exactly (the
      // FX leg is the remainder), so the entry still balances.
      const reasonLine = lines[1]!;
      lines.splice(
        1,
        1,
        ...contractLegs.map((leg) => ({
          ...reasonLine,
          accountId: leg.accountId!,
          description: leg.description,
          amount: signedCreditAmount(leg.accountClass, leg.credit)
        }))
      );
    }
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: await getNextSequence(trx, "journalEntry", companyId),
        accountingPeriodId,
        description: `${memo.direction} Memo ${memo.memoId}`,
        postingDate,
        companyId,
        sourceType: memo.direction === "Credit" ? "Credit Memo" : "Debit Memo",
        status: postingStatus,
        postedAt: timestamp,
        postedBy: userId,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const journalId = journal.id;
    const inserted = await trx
      .insertInto("journalLine")
      .values(
        withReasonRole(lines, reasonAccountId, reasonAccountDefaultRole).map(
          (line) => ({ ...line, journalId: journal.id })
        )
      )
      .returning("id")
      .execute();
    if (memoTax > 0 || memoTaxCode) {
      const memoLedgerRows = buildTaxLedgerRows({
        ...memoTaxLedger({
          memo: { ...memo, taxCodeId: memo.taxCodeId ?? null },
          isAR,
          partyId,
          exchangeRate,
          taxAmount: memoTax,
          plan: memoTaxPlan,
          taxCode: memoTaxCode
        }),
        companyId,
        createdBy: userId,
        journalId: journal.id,
        postingDate,
        currencyDecimals: currency.decimalPlaces
      });
      await trx.insertInto("taxLedger").values(memoLedgerRows).execute();
    }
    if (rentalCredit && rentalCredit.scheduleRows.length > 0) {
      await trx
        .insertInto("revenueRecognitionSchedule")
        .values(
          rentalCredit.scheduleRows.map((row) => ({
            type: "Deferral" as const,
            status: "Planned" as const,
            memoId,
            rentalAgreementLineId: row.rentalAgreementLineId,
            periodStart: row.periodStart,
            periodEnd: row.periodEnd,
            scheduledDate: row.scheduledDate,
            amount: row.amount,
            debitAccountId: rentalAccountIds.deferredRevenue!,
            creditAccountId: rentalAccountIds.rentalIncome!,
            companyId,
            createdBy: userId
          }))
        )
        .execute();
    }
    if (contractCredit && contractCredit.lines.length > 0) {
      await trx
        .insertInto("customerContractLedgerEntry")
        .values(
          contractCredit.lines.map(({ lineId, movement }) => ({
            customerContractId: memo.customerContractId!,
            customerContractLineId: lineId,
            entryType: "Credit Memo" as const,
            postingDate,
            memoId,
            journalId: journal.id,
            deferredAmount: movement.deferredAmount,
            deferredBase: movement.deferredBase,
            assetAmount: movement.assetAmount,
            assetBase: movement.assetBase,
            companyId,
            createdBy: userId
          }))
        )
        .execute();
    }
    const dimensions = await partyDimensionValues(trx, {
      companyGroupId: company.companyGroupId,
      isAR,
      partyId,
      typeId: party.typeId
    });
    const dimensionValues = dimensions.flatMap((dimension) =>
      inserted.map((line) => ({
        journalLineId: line.id,
        ...dimension,
        companyId
      }))
    );
    if (dimensionValues.length) {
      await trx
        .insertInto("journalLineDimension")
        .values(dimensionValues)
        .execute();
    }
    await trx
      .updateTable("memo")
      .set({
        status: "Posted",
        postingDate,
        journalId,
        // A stand-in is not the memo's reason account; the enable re-points
        // the line, and the memo keeps none, as before the cutover.
        reasonAccount: reasonAccountDefaultRole ? null : reasonAccountId,
        postedAt: timestamp,
        postedBy: userId,
        updatedAt: timestamp,
        updatedBy: userId
      })
      .where("id", "=", memoId)
      .where("companyId", "=", companyId)
      .where("status", "in", memoStatus.from("Posted", ["Draft"]))
      .execute();
    return { journalId };
  });
}

type ContractCredit = {
  /** One movement per credited contract line. */
  lines: { lineId: string; movement: ContractMovement }[];
  /** The memo in base: what the AR leg credits. */
  memoBase: number;
  /** The part of the memo no credited line covers, in base (debits Sales). */
  uncoveredBase: number;
};

/**
 * What a contract cancellation credit does to each line it credits: the
 * memo-borne adjustment rows (`customerContractInvoiceLine.memoId`), summed
 * per line, applied to the line's position as a reducing movement at the
 * memo's rate against the receivable. Takes the position lock; the ledger
 * entries are written with the journal.
 */
async function planContractCredit(
  trx: Transaction<KyselyDatabase>,
  args: {
    memoId: string;
    companyId: string;
    customerContractId: string;
    amount: number;
    exchangeRate: number;
  }
): Promise<ContractCredit> {
  const { memoId, companyId, customerContractId, amount, exchangeRate } = args;
  await lockContractPositions(trx, companyId);
  const credited = await trx
    .selectFrom("customerContractInvoiceLine")
    .select(["customerContractLineId", "amount"])
    .where("companyId", "=", companyId)
    .where("customerContractId", "=", customerContractId)
    .where("memoId", "=", memoId)
    .orderBy("customerContractLineId")
    .orderBy("id")
    .execute();
  const byLine = new Map<string, number>();
  for (const row of credited) {
    byLine.set(
      row.customerContractLineId,
      (byLine.get(row.customerContractLineId) ?? 0) + Number(row.amount)
    );
  }
  const positions = await loadContractPositions(trx, companyId, [
    ...byLine.keys()
  ]);
  const lines: ContractCredit["lines"] = [];
  let covered = 0;
  for (const [lineId, sum] of byLine) {
    const lineAmount = round(sum);
    if (lineAmount === 0) continue;
    covered = round(covered - lineAmount);
    lines.push({
      lineId,
      movement: applyContractMovement({
        position: positions.get(lineId) ?? EMPTY_POSITION,
        amount: lineAmount,
        rate: exchangeRate,
        counterpart: "receivable"
      })
    });
  }
  const uncovered = round(amount - covered);
  if (uncovered < -EPSILON) {
    throw new Error(
      "The contract lines this memo credits add up to more than the memo amount"
    );
  }
  return {
    lines,
    memoBase: toBaseAmount(amount, exchangeRate),
    uncoveredBase:
      uncovered > EPSILON ? toBaseAmount(uncovered, exchangeRate) : 0
  };
}

/** The journal legs replacing a contract credit memo's reason leg, as signed
 *  credits (negative = debit): Deferred Revenue and Contract Assets by the
 *  pools' base deltas, Sales for any part no line covers, and the realized
 *  FX that makes them sum to the AR credit. Zero legs are dropped. */
function contractCreditLegs(
  credit: ContractCredit,
  accounts: {
    deferredRevenue: string | null;
    contractAsset: string | null;
    sales: string | null;
    fxGain: string | null;
    fxLoss: string | null;
  }
): {
  accountId: string | null;
  accountClass: "Liability" | "Asset" | "Revenue" | "Expense";
  description: string;
  credit: number;
}[] {
  const deferred = round(
    credit.lines.reduce((sum, { movement }) => sum + movement.deferredBase, 0)
  );
  const asset = round(
    -credit.lines.reduce((sum, { movement }) => sum + movement.assetBase, 0)
  );
  const sales = -credit.uncoveredBase;
  // The revenue side must debit exactly what AR credits.
  const fx = round(-credit.memoBase - deferred - asset - sales);
  return [
    {
      accountId: accounts.deferredRevenue,
      accountClass: "Liability" as const,
      description: "Deferred Revenue",
      credit: deferred
    },
    {
      accountId: accounts.contractAsset,
      accountClass: "Asset" as const,
      description: "Contract Assets",
      credit: asset
    },
    {
      accountId: accounts.sales,
      accountClass: "Revenue" as const,
      description: "Sales",
      credit: sales
    },
    fx > 0
      ? {
          accountId: accounts.fxGain,
          accountClass: "Revenue" as const,
          description: "Realized FX gain",
          credit: fx
        }
      : {
          accountId: accounts.fxLoss,
          accountClass: "Expense" as const,
          description: "Realized FX loss",
          credit: fx
        }
  ].filter((leg) => leg.credit !== 0);
}

/**
 * Loads what a rental early-return credit memo credits — its adjustment
 * periods (`rentalBillingPeriod.memoId`) and the Planned Deferral rows of
 * their agreement lines — and plans the posting (`planRentalCredit`). The
 * periods are locked: a concurrent void or delete of the same memo waits.
 */
async function loadRentalCredit(
  trx: Transaction<KyselyDatabase>,
  args: {
    memoId: string;
    companyId: string;
    rentalAgreementId: string;
    amount: number;
    decimals: number;
  }
): Promise<RentalCreditPlan> {
  const { memoId, companyId, rentalAgreementId } = args;
  const periods = await trx
    .selectFrom("rentalBillingPeriod as p")
    .innerJoin("rentalAgreementLine as l", (join) =>
      join
        .onRef("l.id", "=", "p.rentalAgreementLineId")
        .onRef("l.companyId", "=", "p.companyId")
    )
    .select([
      "p.id",
      "p.rentalAgreementLineId",
      sql<string>`p."periodStart"::text`.as("periodStart"),
      sql<string>`p."periodEnd"::text`.as("periodEnd"),
      "p.amount",
      "l.lessorClassification",
      "l.rentalAgreementId"
    ])
    .where("p.companyId", "=", companyId)
    .where("p.memoId", "=", memoId)
    .orderBy("p.periodStart")
    .orderBy("p.id")
    .forUpdate("p")
    .execute();
  if (
    periods.some((period) => period.rentalAgreementId !== rentalAgreementId)
  ) {
    throw new Error(
      "This credit memo credits periods of another rental agreement"
    );
  }
  const lineIds = [...new Set(periods.map((p) => p.rentalAgreementLineId))];
  const deferralRows =
    lineIds.length === 0
      ? []
      : await trx
          .selectFrom("revenueRecognitionSchedule")
          .select([
            "id",
            "rentalAgreementLineId",
            sql<string>`"periodStart"::text`.as("periodStart"),
            sql<string>`"periodEnd"::text`.as("periodEnd"),
            sql<string>`"scheduledDate"::text`.as("scheduledDate"),
            "amount"
          ])
          .where("companyId", "=", companyId)
          .where("rentalAgreementLineId", "in", lineIds)
          .where("type", "=", "Deferral")
          .where("status", "=", "Planned")
          .orderBy("id")
          .execute();
  const plannedDeferrals = new Map<string, RentalScheduleFact[]>();
  for (const row of deferralRows) {
    if (!row.rentalAgreementLineId) continue;
    const facts = plannedDeferrals.get(row.rentalAgreementLineId) ?? [];
    facts.push({
      id: row.id,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
      scheduledDate: row.scheduledDate,
      amount: Number(row.amount)
    });
    plannedDeferrals.set(row.rentalAgreementLineId, facts);
  }
  return planRentalCredit({
    memoAmount: args.amount,
    decimals: args.decimals,
    periods: periods.map((period) => ({
      id: period.id,
      rentalAgreementLineId: period.rentalAgreementLineId,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      amount: Number(period.amount),
      classification: period.lessorClassification
    })),
    plannedDeferrals,
    rentalAgreementId
  });
}
export const MEMO_CREDIT_VOID_BEFORE_CUTOVER_ERROR =
  "This credit memo is from before your accounting cutover and credits a contract or a rental agreement. Invoice the customer for the amount instead.";

/** A memo's journal built again: its lines, each with the stand-in role its
 *  posting gives it, and the party dimensions every line carries. */
export type RebuiltMemoJournal = {
  lines: MemoJournalLineWithRole[];
  dimensions: { dimensionId: string; valueId: string }[];
  /** The memo's tax-ledger input; null for a memo with no tax. */
  taxLedger: TaxLedgerDocument | null;
};

/**
 * The journals of many memos of one company, built again with
 * `buildMemoJournal` in a fixed number of reads: the control leg on today's
 * receivables or payables default, which is where the opening journal opened
 * the memo, and the reason leg on the memo's own reason account.
 *
 * `postingStatus` is the status the journal posts with, and it decides what
 * a customer credit memo that credits a contract or a rental agreement does:
 * - `Posted` (the void of a memo dated before the cutover) refuses it with
 *   `MEMO_CREDIT_VOID_BEFORE_CUTOVER_ERROR`: its legs came from contract
 *   positions and deferral rows that the enable has moved on.
 * - `Provisional` (the enable's legacy memos) books it as a plain memo on
 *   the sales account.
 */
export async function rebuildMemoJournals(
  trx: Transaction<KyselyDatabase>,
  memos: MemoRow[],
  companyId: string,
  options: { postingStatus: AutomaticJournalStatus }
): Promise<RebuiltMemoJournal[]> {
  if (memos.length === 0) return [];
  const { postingStatus } = options;
  for (const memo of memos) {
    if (Boolean(memo.customerId) === Boolean(memo.supplierId)) {
      throw new Error("Memo must have exactly one customer or supplier");
    }
    if (
      postingStatus === "Posted" &&
      memo.customerId &&
      isContractOrRentalCredit(memo)
    ) {
      throw new ValidationError({
        message: MEMO_CREDIT_VOID_BEFORE_CUTOVER_ERROR
      });
    }
  }
  const company = await trx
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirst();
  if (!company?.companyGroupId) {
    throw new Error("Memo currency configuration is missing");
  }
  const companyGroupId = company.companyGroupId;
  const customerIds = [
    ...new Set(memos.flatMap((memo) => memo.customerId ?? []))
  ];
  const supplierIds = [
    ...new Set(memos.flatMap((memo) => memo.supplierId ?? []))
  ];
  const customers = customerIds.length
    ? await trx
        .selectFrom("customer")
        .select(["id", "customerTypeId as typeId"])
        .where("companyId", "=", companyId)
        .where("id", "in", customerIds)
        .execute()
    : [];
  const suppliers = supplierIds.length
    ? await trx
        .selectFrom("supplier")
        .select(["id", "supplierTypeId as typeId"])
        .where("companyId", "=", companyId)
        .where("id", "in", supplierIds)
        .execute()
    : [];
  const typeByParty = new Map(
    [...customers, ...suppliers].map((row) => [row.id, row.typeId])
  );
  const defaults = await trx
    .selectFrom("accountDefault")
    .selectAll()
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!defaults) {
    throw new Error("Accounting defaults are required before posting");
  }

  const plans = memos.map((memo) => {
    const isAR = Boolean(memo.customerId);
    const partyId = (isAR ? memo.customerId : memo.supplierId)!;
    if (!typeByParty.has(partyId)) {
      throw new NotFoundError({
        message: "Memo counterparty not found in this company"
      });
    }
    const controlAccountId = isAR
      ? defaults.receivablesAccount
      : defaults.payablesAccount;
    // A contract or rental credit books a plain memo on the sales account.
    // Otherwise the memo keeps the reason account it posted to, unless that
    // was a stand-in; then the default it stood in for.
    const reason =
      isAR && isContractOrRentalCredit(memo)
        ? { accountId: defaults.salesAccount, accountDefaultRole: null }
        : memo.reasonAccount
          ? { accountId: memo.reasonAccount, accountDefaultRole: null }
          : plainMemoReasonAccount(memo, defaults, isAR, postingStatus);
    if (!controlAccountId || !reason.accountId) {
      throw new Error("Memo control and reason account defaults are required");
    }
    return {
      memo,
      isAR,
      partyId,
      controlAccountId,
      reasonAccountId: reason.accountId,
      reasonAccountDefaultRole: reason.accountDefaultRole
    };
  });
  // Memo tax plans exactly as the posting did (planMemoTax): the codes on
  // each memo's tax point (its memo date) and each currency's precision,
  // read once.
  const taxedMemos = memos.filter(
    (memo) => Number(memo.taxAmount ?? 0) > 0 || memo.taxCodeId
  );
  const taxCodes = await loadTaxCodes(
    trx,
    companyId,
    taxedMemos.map((memo) => memo.taxCodeId),
    null
  );
  const reasonAccounts = await trx
    .selectFrom("account")
    .select(["id", "class"])
    .where("id", "in", [
      ...new Set(
        [
          ...plans.map((plan) => plan.reasonAccountId),
          defaults.taxReceivedAccount,
          defaults.taxPaidAccount,
          defaults.reverseChargeSalesTaxPayableAccount,
          ...[...taxCodes.values()].flatMap((code) =>
            code.components.flatMap((component) => [
              component.taxReceivedAccountId,
              component.taxPaidAccountId
            ])
          )
        ].filter((id): id is string => !!id)
      )
    ])
    .where("companyGroupId", "=", companyGroupId)
    .execute();
  const classByAccount = new Map(
    reasonAccounts.map((row) => [row.id, row.class])
  );
  const carriedCosts = await supplierReturnCarriedCosts(trx, memos, companyId);
  const currencyCodes = [
    ...new Set(taxedMemos.map((memo) => memo.currencyCode).filter(Boolean))
  ] as string[];
  const decimalsByCurrency = new Map(
    currencyCodes.length > 0
      ? (
          await trx
            .selectFrom("currency")
            .select(["code", "decimalPlaces"])
            .where("companyGroupId", "=", companyGroupId)
            .where("code", "in", currencyCodes)
            .execute()
        ).map((row) => [row.code, row.decimalPlaces ?? 2])
      : []
  );
  const dimensions = await loadPartyDimensions(trx, companyGroupId);

  return plans.map((plan) => {
    const { memo, isAR, partyId } = plan;
    const reasonClass = classByAccount.get(plan.reasonAccountId);
    if (!reasonClass) {
      throw new Error(
        "Memo accounts must be active posting accounts in this company group with the correct control class"
      );
    }
    const memoTax = Number(memo.taxAmount ?? 0);
    const taxCode = memo.taxCodeId
      ? taxCodesInForceOn(taxCodes, {
          taxCodeIds: [memo.taxCodeId],
          taxPointDate: memo.memoDate,
          document: `Memo ${memo.memoId}`
        }).get(memo.taxCodeId)
      : undefined;
    const taxPlan = planMemoTax({
      isAR,
      amount: Number(memo.amount),
      taxAmount: memoTax,
      exchangeRate: Number(memo.exchangeRate),
      decimals: decimalsByCurrency.get(memo.currencyCode ?? "") ?? 2,
      taxCode
    });
    const reverseChargeAccountId = taxPlan.selfAssessedBase
      ? defaults.reverseChargeSalesTaxPayableAccount
      : null;
    if (taxPlan.selfAssessedBase && !reverseChargeAccountId) {
      throw new ValidationError({
        message:
          "Set the Reverse Charge Sales Tax account default before posting a memo on a reverse charge code"
      });
    }
    const { lines } = buildMemoJournal({
      memoId: memo.id,
      companyId,
      isAR,
      direction: memo.direction,
      amount: Number(memo.amount),
      exchangeRate: Number(memo.exchangeRate),
      journalLineReference: nanoid(),
      controlAccountId: plan.controlAccountId,
      reasonAccountId: plan.reasonAccountId,
      reasonAccountClass: reasonClass,
      reasonAmountBase: carriedCosts.get(memo.id),
      varianceAccountId: defaults.purchaseVarianceAccount,
      reasonDescription: memo.purchaseReturnOrderId
        ? "Goods Received Not Invoiced"
        : undefined,
      taxAmount: memoTax,
      taxAmountBase: taxPlan.taxToAccountBase,
      taxAccountId: isAR
        ? defaults.taxReceivedAccount
        : defaults.taxPaidAccount,
      taxAccountClass: classByAccount.get(
        (isAR ? defaults.taxReceivedAccount : defaults.taxPaidAccount) ?? ""
      ),
      taxLegs: (taxPlan.taxToAccountBase > 0
        ? memoTaxLegs(taxPlan.parts, isAR)
        : []
      ).map((leg) => ({
        ...leg,
        accountClass: leg.accountId ? classByAccount.get(leg.accountId) : null
      })),
      selfAssessed: reverseChargeAccountId
        ? {
            amountBase: taxPlan.selfAssessedBase,
            accountId: reverseChargeAccountId,
            accountClass: classByAccount.get(reverseChargeAccountId)
          }
        : undefined
    });
    assertNoMigrationClearing(lines, defaults.migrationClearingAccount);
    return {
      lines: withReasonRole(
        lines,
        plan.reasonAccountId,
        plan.reasonAccountDefaultRole
      ),
      dimensions: partyDimensionValuesFrom(dimensions, {
        isAR,
        partyId,
        typeId: typeByParty.get(partyId) ?? null
      }),
      taxLedger:
        (memoTax > 0 || taxCode) && memo.currencyCode
          ? memoTaxLedger({
              memo: { ...memo, currencyCode: memo.currencyCode },
              isAR,
              partyId,
              exchangeRate: Number(memo.exchangeRate),
              taxAmount: memoTax,
              plan: taxPlan,
              taxCode
            })
          : null
    };
  });
}

/** The journal of a memo dated before the cutover, built again for its void. */
export async function rebuildMemoJournal(
  trx: Transaction<KyselyDatabase>,
  memo: MemoRow,
  postingStatus: AutomaticJournalStatus
): Promise<RebuiltMemoJournal> {
  const [rebuilt] = await rebuildMemoJournals(trx, [memo], memo.companyId, {
    postingStatus
  });
  return rebuilt!;
}
/** One early-return adjustment the memo bills (`rentalBillingPeriod.memoId`). */
export type RentalCreditPeriod = {
  id: string;
  rentalAgreementLineId: string;
  periodStart: string;
  periodEnd: string;
  /** The adjustment row's amount: negative. */
  amount: number;
  classification: RentalClassification | null;
};

export type RentalCreditScheduleRow = {
  rentalAgreementLineId: string;
  periodStart: string;
  periodEnd: string;
  scheduledDate: string;
  /** Negative: it shrinks the period's Planned rows. */
  amount: number;
};

export type RentalCreditPlan = {
  /** Signed credits (negative = debit) replacing the memo's reason leg. */
  legs: {
    account: "deferredRevenue" | "rentalIncome";
    accountClass: "Liability" | "Revenue";
    description: string;
    credit: number;
  }[];
  scheduleRows: RentalCreditScheduleRow[];
};

// planRentalLine returns its legs with the accounts it was given; only the
// amounts are read here, the accounts come from the account defaults.
const PLACEHOLDER_ACCOUNT: SalesPostingAccount = {
  id: "",
  class: null,
  active: true,
  isGroup: false,
  companyGroupId: ""
};

export function planRentalCredit(args: {
  /** The memo amount, in the agreement (base) currency. */
  memoAmount: number;
  /** The currency's `decimalPlaces`. */
  decimals: number;
  periods: RentalCreditPeriod[];
  /** Planned Deferral rows per agreement line. */
  plannedDeferrals: Map<string, RentalScheduleFact[]>;
  rentalAgreementId: string;
}): RentalCreditPlan {
  const { memoAmount, decimals, periods, rentalAgreementId } = args;
  if (periods.length === 0) {
    throw new Error(
      "This rental credit memo bills no early-return periods; delete it and invoice the agreement again"
    );
  }
  const credits = periods.map((period) => -period.amount);
  const total = round(
    credits.reduce((sum, value) => sum + value, 0),
    decimals
  );
  if (total !== memoAmount) {
    throw new Error(
      `This credit memo is for ${memoAmount}, but the early returns it credits come to ${total}; delete it and invoice the agreement again`
    );
  }
  // Each period's share at settlement precision, summing to the memo exactly
  // (a period cut before billing rounded to the currency kept sub-unit digits).
  const shares = distributeRoundingResidual(credits, memoAmount, decimals);

  // A copy per line, grown by every row this memo writes, so two credits on
  // one line never shrink the same Planned row twice.
  const deferrals = new Map(
    [...args.plannedDeferrals].map(([lineId, rows]) => [lineId, [...rows]])
  );
  let deferred = 0;
  let income = 0;
  const scheduleRows: RentalCreditScheduleRow[] = [];
  periods.forEach((period, index) => {
    const revenueBase = -shares[index]!;
    if (revenueBase === 0) return;
    const facts = deferrals.get(period.rentalAgreementLineId) ?? [];
    const plan = planRentalLine({
      lineType: "Rent",
      classification: period.classification,
      revenueBase,
      period: { periodStart: period.periodStart, periodEnd: period.periodEnd },
      unbilledAccruals: [],
      plannedDeferrals: facts,
      accounts: {
        deferredRevenue: PLACEHOLDER_ACCOUNT,
        contractAsset: PLACEHOLDER_ACCOUNT,
        rentalIncome: PLACEHOLDER_ACCOUNT
      },
      rentalAgreementId
    });
    // A credit's first leg is Rental Income with its amount; the deferred leg
    // takes the rest.
    const incomeAmount = plan.revenueLegs[0]?.amount ?? 0;
    const deferredAmount = round(revenueBase - incomeAmount);
    income = round(income + incomeAmount);
    deferred = round(deferred + deferredAmount);
    for (const row of rentalScheduleRows(plan.schedule, deferredAmount)) {
      const scheduleRow = {
        rentalAgreementLineId: period.rentalAgreementLineId,
        ...row
      };
      scheduleRows.push(scheduleRow);
      facts.push({ id: `${period.id}:${scheduleRows.length}`, ...row });
    }
    deferrals.set(period.rentalAgreementLineId, facts);
  });

  return {
    legs: [
      {
        account: "deferredRevenue" as const,
        accountClass: "Liability" as const,
        description: "Deferred Revenue",
        credit: deferred
      },
      {
        account: "rentalIncome" as const,
        accountClass: "Revenue" as const,
        description: "Rental Income",
        credit: income
      }
    ].filter((leg) => leg.credit !== 0),
    scheduleRows
  };
}
export const postMemoInput = z.object({
  type: z.enum(["post", "void"]).default("post"),
  memoId: z.string(),
  postingDate: backdatedPostingDateInput
});

/** Posts or voids a credit/debit memo and its journal, atomically. */
export async function postMemo(
  ctx: ServiceContext,
  raw: z.input<typeof postMemoInput>
) {
  const {
    type,
    memoId,
    postingDate: requestedPostingDate
  } = postMemoInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();

  // A contract cancellation credit is irreversible once its memo has
  // posted: reversing its journal would not restore the contract.
  if (type === "void") {
    const memo = await db
      .selectFrom("memo")
      .select(["customerContractId", "rentalAgreementId"])
      .where("id", "=", memoId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (memo?.customerContractId) {
      throw new ValidationError({
        message: "A contract cancellation credit cannot be voided"
      });
    }
    // A rental early-return credit can be voided while its Deferral rows are
    // all still Planned and unclaimed: the void deletes them and returns the
    // periods to Pending. Once a run has recognized one, reversing the memo
    // journal would leave that recognition standing.
    if (memo?.rentalAgreementId) {
      const recognized = await db
        .selectFrom("revenueRecognitionSchedule")
        .select("id")
        .where("companyId", "=", companyId)
        .where("memoId", "=", memoId)
        .where((eb) =>
          eb.or([eb("status", "=", "Posted"), eb("runLineId", "is not", null)])
        )
        .limit(1)
        .executeTakeFirst();
      if (recognized) {
        throw new ValidationError({
          message:
            "This rental credit is already part of a lease run; reverse or delete the run before voiding it"
        });
      }
    }
  }

  const result = await postMemoTransaction(db, {
    type,
    memoId,
    userId,
    companyId,
    today,
    requestedPostingDate: requestedPostingDate
      ? { ctx, date: requestedPostingDate }
      : undefined
  });
  return { success: true, ...result };
}
type Trx = Transaction<KyselyDatabase>;

export type PaymentRow = Selectable<KyselyDatabase["payment"]>;

type journalInputAccountDefaults = Selectable<KyselyDatabase["accountDefault"]>;

/** A journal line with the stand-in role the posting gives it. */
export type PaymentJournalLineWithRole = PaymentJournalLine & {
  accountDefaultRole: OptionalDefaultRole | null;
};

/** What decides the shape of a payment's journal, from the stored row. */
export function paymentKind(
  payment: Pick<
    PaymentRow,
    | "customerId"
    | "supplierId"
    | "employeeId"
    | "paymentType"
    | "rentalAgreementId"
    | "salesOrderId"
    | "customerContractId"
    | "purchaseOrderId"
  >
) {
  // An employee payee is a reimbursement payout: always cash OUT against the
  // employee-payable control account, so it is neither AR nor a refund, has
  // no trade-party row, and has no on-account credit history to draw on.
  const isReimbursement = payment.employeeId !== null;
  const isAR = payment.customerId !== null;
  const partyId = isReimbursement
    ? payment.employeeId
    : isAR
      ? payment.customerId
      : payment.supplierId;
  if (
    !partyId ||
    [payment.customerId, payment.supplierId, payment.employeeId].filter(Boolean)
      .length !== 1
  ) {
    throw new Error(
      "A payment requires exactly one party (customer, supplier, or employee)"
    );
  }
  const cashIn = payment.paymentType === "Receipt";
  const isRefund = !isReimbursement && cashIn !== isAR;
  return {
    isReimbursement,
    isAR,
    cashIn,
    isRefund,
    // A customer payment that references a sales order, rental agreement or
    // customer contract is a customer deposit: its unapplied cash is a
    // liability on the prepayment account rather than on-account receivable
    // credit. A contract deposit is how a progress payment is received. A
    // supplier payment that references a purchase order is a supplier
    // prepayment: an asset on the supplier prepayment account rather than an
    // on-account debit inside payables.
    isDeposit: isAR
      ? Boolean(
          payment.rentalAgreementId ??
          payment.salesOrderId ??
          payment.customerContractId
        )
      : !isReimbursement && Boolean(payment.purchaseOrderId),
    partyId,
    targetColumn: isReimbursement
      ? ("targetReimbursementId" as const)
      : isRefund
        ? ("targetMemoId" as const)
        : isAR
          ? ("targetSalesInvoiceId" as const)
          : ("targetPurchaseInvoiceId" as const),
    // A target's control line: its document type, descriptions and source
    // types. A target open at the accounting cutover carries its control line
    // in the opening journal, with the same document keys.
    targetDocumentType: isReimbursement
      ? ("Reimbursement" as const)
      : isRefund
        ? ("Memo" as const)
        : ("Invoice" as const),
    targetDescriptions: (isReimbursement
      ? [REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION]
      : isAR
        ? RECEIVABLE_POSTING_DESCRIPTIONS
        : PAYABLE_POSTING_DESCRIPTIONS) as readonly string[],
    targetSourceTypes: [
      isReimbursement
        ? "Reimbursement"
        : isRefund
          ? isAR
            ? "Credit Memo"
            : "Debit Memo"
          : isAR
            ? "Sales Invoice"
            : "Purchase Invoice",
      "Opening Balance"
    ] as readonly string[],
    // A source's unapplied cash was booked EITHER as on-account credit or,
    // for a deposit, on the side's prepayment account; the description says
    // which.
    sourceDescriptions: [
      onAccountCreditDescription(isAR),
      depositDescription(isAR)
    ] as readonly string[]
  };
}

export type PaymentKind = ReturnType<typeof paymentKind>;

/**
 * The class of the account a payment moves its money through, or null when
 * the payment cannot use it. Any Asset account can; a supplier payment can
 * also use a Credit Card account, which is a liability.
 */
export function paymentAccountClass(
  account: { class: string | null; accountType: string | null },
  kind: Pick<PaymentKind, "isAR" | "isReimbursement">
): "Asset" | "Liability" | null {
  if (account.class === "Asset") return "Asset";
  if (
    account.class === "Liability" &&
    account.accountType === CARD_ACCOUNT_TYPE &&
    !kind.isAR &&
    !kind.isReimbursement
  ) {
    return "Liability";
  }
  return null;
}

const TARGET_DESCRIPTIONS = [
  ...new Set<string>([
    REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION,
    ...RECEIVABLE_POSTING_DESCRIPTIONS,
    ...PAYABLE_POSTING_DESCRIPTIONS
  ])
];

/** The control lines of the targets, for every payment kind; filter them
 *  per payment with `foldTargetControls`. */
export function readTargetControlLines(
  trx: Kysely<KyselyDatabase>,
  companyId: string,
  targetIds: string[]
) {
  if (targetIds.length === 0) return Promise.resolve([]);
  return trx
    .selectFrom("journalLine as line")
    .innerJoin("journal as journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select([
      "line.documentId",
      "line.documentType",
      "line.description",
      "line.amount",
      "line.accountId",
      "line.accountDefaultRole",
      "journal.sourceType"
    ])
    .where("line.companyId", "=", companyId)
    .where("line.documentType", "in", ["Invoice", "Memo", "Reimbursement"])
    .where(sql<boolean>`"line"."documentId" = any(${targetIds}::text[])`)
    .where("line.description", "in", TARGET_DESCRIPTIONS)
    .where("journal.sourceType", "in", [
      "Reimbursement",
      "Credit Memo",
      "Debit Memo",
      "Sales Invoice",
      "Purchase Invoice",
      "Opening Balance"
    ])
    .where("journal.status", "in", [...OPEN_ITEM_JOURNAL_STATUSES])
    .execute();
}

export type TargetControlLine = Awaited<
  ReturnType<typeof readTargetControlLines>
>[number];

/** Each target's original control account, carrying value and stand-in role. */
export type TargetControls = {
  controlById: Map<string, string>;
  carryingById: Map<string, number>;
  /** Before the cutover a control line may be a stand-in: booked on
   *  retained earnings, naming the default it wanted. */
  roleById: Map<string, OptionalDefaultRole | null>;
};

/** The control lines of `kind`'s targets, folded per target. */
export function foldTargetControls(
  kind: PaymentKind,
  lines: TargetControlLine[]
): TargetControls {
  const controls: TargetControls = {
    controlById: new Map(),
    carryingById: new Map(),
    roleById: new Map()
  };
  for (const line of lines) {
    if (
      !line.documentId ||
      line.documentType !== kind.targetDocumentType ||
      !kind.targetDescriptions.includes(line.description ?? "") ||
      !kind.targetSourceTypes.includes(line.sourceType ?? "")
    ) {
      continue;
    }
    if (!line.accountId) {
      throw new Error("Invoice is missing its original control account");
    }
    const originalAccount = controls.controlById.get(line.documentId);
    if (originalAccount && originalAccount !== line.accountId) {
      throw new Error("Invoice has conflicting original control accounts");
    }
    controls.controlById.set(line.documentId, line.accountId);
    controls.carryingById.set(
      line.documentId,
      round(
        (controls.carryingById.get(line.documentId) ?? 0) + Number(line.amount)
      )
    );
    if (line.accountDefaultRole || !controls.roleById.has(line.documentId)) {
      controls.roleById.set(
        line.documentId,
        (line.accountDefaultRole as OptionalDefaultRole | null) ?? null
      );
    }
  }
  return controls;
}

/** What a payment's void and its force delete put before the description of
 *  each line they negate. */
const PAYMENT_REVERSAL_PREFIXES = ["VOID: ", "FORCE DELETE: "];

/** What a settlement takes off its target, in the base currency. */
const settledAmount = (row: {
  appliedAmount: number;
  discountAmount: number;
  writeOffAmount: number;
}): number =>
  Number(row.appliedAmount) +
  Number(row.discountAmount) +
  Number(row.writeOffAmount);

/** A target the opening journal has no line for, since it was settled. */
type ReopenedControl = {
  /** Where a reversed payment put the balance back, or null for the
   *  company's default. */
  accountId: string | null;
  /** What was settled before the cutover, in the base currency: a target
   *  priced again since holds no more than this in the GL. */
  settled: number;
};

/**
 * The targets settled before the cutover: the opening journal has no line
 * for one settled in full, so `readTargetControlLines` finds none.
 *
 * Three reads, since no one of them finds every target. A payment's reversal
 * names the document as its lines' reference. A memo's application books
 * nothing, and neither does undoing it: only its row shows it. A force
 * delete removes that row too, and leaves the document's own journal, now
 * Superseded, which a document from before Carbon kept journals lacks.
 */
async function readReopenedControls(
  trx: Kysely<KyselyDatabase>,
  kind: Pick<
    PaymentKind,
    "isRefund" | "targetColumn" | "targetDocumentType" | "targetDescriptions"
  >,
  {
    companyId,
    cutoverDate,
    targetIds
  }: { companyId: string; cutoverDate: string | null; targetIds: string[] }
): Promise<Map<string, ReopenedControl>> {
  if (!cutoverDate || targetIds.length === 0) return new Map();
  // Posted when accounting was enabled, so one voided since then too.
  const wasPosted = (document: "p" | "vp" | "m") => sql<boolean>`(
    ${sql.ref(`${document}.postingDate`)} < ${cutoverDate}::date
    and (
      ${sql.ref(`${document}.status`)} = 'Posted'
      or (
        ${sql.ref(`${document}.status`)} = 'Voided'
        and coalesce(${sql.ref(`${document}.voidedAt`)} >= "settings"."accountingActivatedAt", true)
      )
    )
  )`;
  const [paymentLines, settlements, booked] = await Promise.all([
    trx
      .selectFrom("journalLine as line")
      .innerJoin("journal as journal", (join) =>
        join
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select((eb) => [
        "line.documentLineReference as targetId",
        "line.documentId as paymentId",
        "line.accountId",
        eb.fn.sum<number>("line.amount").as("amount")
      ])
      .where("line.companyId", "=", companyId)
      .where("line.documentType", "=", "Payment")
      .where("line.documentLineReference", "in", targetIds)
      // A payment since then takes the balance off again, under the plain
      // description.
      .where(
        "line.description",
        "in",
        ["", ...PAYMENT_REVERSAL_PREFIXES].flatMap((prefix) =>
          kind.targetDescriptions.map(
            (description) => `${prefix}${description}`
          )
        )
      )
      .where("journal.sourceType", "=", "Payment")
      .where("journal.status", "in", [...OPEN_ITEM_JOURNAL_STATUSES])
      .groupBy([
        "line.documentLineReference",
        "line.documentId",
        "line.accountId"
      ])
      .execute(),
    settlementQuery(trx, companyId)
      .innerJoin("companySettings as settings", "settings.id", "s.companyId")
      // As the opening balance counted them (`getSettlementsBeforeCutover`).
      .select(
        sql<boolean | null>`case
          when "s"."paymentId" is not null then ${wasPosted("p")}
          when "s"."appliedViaPaymentId" is not null
            then ${wasPosted("m")} and ${wasPosted("vp")}
          else ${wasPosted("m")} and "s"."appliedDate" < ${cutoverDate}::date
        end`.as("wasSettled")
      )
      .where((eb) =>
        eb.or([
          eb(`s.${kind.targetColumn}`, "in", targetIds),
          ...(kind.isRefund ? [eb("s.memoId", "in", targetIds)] : [])
        ])
      )
      .execute(),
    trx
      .selectFrom("journalLine as line")
      .innerJoin("journal as journal", (join) =>
        join
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .select((eb) => [
        "line.documentId as targetId",
        eb.fn.sum<number>("line.amount").as("amount")
      ])
      .where("line.companyId", "=", companyId)
      .where("line.documentType", "=", kind.targetDocumentType)
      .where("line.documentId", "in", targetIds)
      .where("line.description", "in", [...kind.targetDescriptions])
      .where("journal.status", "=", "Superseded")
      .where("journal.sourceType", "is distinct from", "Historical")
      .groupBy("line.documentId")
      .execute()
  ]);

  const reopened = new Map<string, ReopenedControl>();
  for (const targetId of targetIds) {
    const rows = settlements.filter(
      (row) => row[kind.targetColumn] === targetId || row.memoId === targetId
    );
    const settledByRows = rows
      .filter((row) => row.wasSettled)
      .reduce((total, row) => total + settledAmount(row), 0);
    const lines = paymentLines.filter((line) => line.targetId === targetId);
    // A force deleted payment left its journal and no row. One from after
    // the cutover comes to zero.
    const settledByDeleted = lines
      .filter((line) => !rows.some((row) => row.paymentId === line.paymentId))
      .reduce((total, line) => total + Math.abs(line.amount), 0);
    const own = booked.find((row) => row.targetId === targetId);
    const settled = Math.max(
      settledByRows + settledByDeleted,
      Math.abs(own?.amount ?? 0)
    );
    if (settled <= EPSILON) continue;
    const amountByAccount = new Map<string | null, number>();
    for (const line of lines) {
      amountByAccount.set(
        line.accountId,
        (amountByAccount.get(line.accountId) ?? 0) + line.amount
      );
    }
    const [accountId] =
      [...amountByAccount].find(([, amount]) => Math.abs(amount) > EPSILON) ??
      [];
    reopened.set(targetId, { accountId: accountId ?? null, settled });
  }
  return reopened;
}

/** The on-account and deposit lines of the funding sources, for every
 *  payment kind; filter them per payment with `foldSourceControls`. */
export function readSourceControlLines(
  trx: Trx,
  companyId: string,
  sourceIds: string[]
) {
  if (sourceIds.length === 0) return Promise.resolve([]);
  return trx
    .selectFrom("journalLine as line")
    .innerJoin("journal as journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select([
      "line.documentId",
      "line.accountId",
      "line.description",
      "line.accountDefaultRole"
    ])
    .where("line.companyId", "=", companyId)
    .where("line.documentType", "=", "Payment")
    .where(sql<boolean>`"line"."documentId" = any(${sourceIds}::text[])`)
    .where("line.description", "in", [
      onAccountCreditDescription(true),
      onAccountCreditDescription(false),
      ...DEPOSIT_DESCRIPTIONS
    ])
    .where("journal.sourceType", "in", ["Payment", "Opening Balance"])
    .where("journal.status", "in", [...OPEN_ITEM_JOURNAL_STATUSES])
    .execute();
}

export type SourceControlLine = {
  documentId: string | null;
  accountId: string | null;
  description: string | null;
  accountDefaultRole: string | null;
};

/** Each funding source's original control account, whether it is a
 *  deposit, and its stand-in role. */
export type SourceControls = {
  accountById: Map<string, string>;
  /** Sources whose credit is a deposit (booked on the side's prepayment
   *  account): released from that account under the deposit description. */
  depositIds: Set<string>;
  roleById: Map<string, OptionalDefaultRole | null>;
};

/** The control lines of `kind`'s funding sources, folded per source. */
export function foldSourceControls(
  kind: PaymentKind,
  lines: SourceControlLine[]
): SourceControls {
  const controls: SourceControls = {
    accountById: new Map(),
    depositIds: new Set(),
    roleById: new Map()
  };
  for (const line of lines) {
    if (
      !line.documentId ||
      !kind.sourceDescriptions.includes(line.description ?? "")
    ) {
      continue;
    }
    if (!line.accountId) {
      throw new Error("Funding source is missing its original control account");
    }
    const lineIsDeposit = line.description === depositDescription(kind.isAR);
    const originalAccount = controls.accountById.get(line.documentId);
    if (
      originalAccount &&
      (originalAccount !== line.accountId ||
        controls.depositIds.has(line.documentId) !== lineIsDeposit)
    ) {
      throw new Error(
        "Funding source has conflicting original control accounts"
      );
    }
    controls.accountById.set(line.documentId, line.accountId);
    if (lineIsDeposit) controls.depositIds.add(line.documentId);
    if (line.accountDefaultRole || !controls.roleById.has(line.documentId)) {
      controls.roleById.set(
        line.documentId,
        (line.accountDefaultRole as OptionalDefaultRole | null) ?? null
      );
    }
  }
  return controls;
}

/** A payment's counterparty: its type, for the party dimension, and its
 *  intercompany link. */
export type PaymentParty = {
  typeId: string | null;
  intercompanyCompanyId: string | null;
};

/**
 * The counterparties of the payments, in one read per party table. An
 * employee is neither a customer nor a supplier, so it has no trade party
 * type to tag journal lines with. The lookup throws for a party that is not
 * in the company.
 */
export async function readPaymentParties(
  trx: Trx,
  companyId: string,
  kinds: PaymentKind[]
): Promise<(kind: PaymentKind) => PaymentParty> {
  const ids = (predicate: (kind: PaymentKind) => boolean) => [
    ...new Set(kinds.filter(predicate).map((kind) => kind.partyId))
  ];
  const customerIds = ids((kind) => !kind.isReimbursement && kind.isAR);
  const supplierIds = ids((kind) => !kind.isReimbursement && !kind.isAR);
  const employeeIds = ids((kind) => kind.isReimbursement);
  type PartyRow = PaymentParty & { id: string };
  const none = Promise.resolve([] as PartyRow[]);
  const [customers, suppliers, employees] = await Promise.all([
    customerIds.length
      ? trx
          .selectFrom("customer")
          .select(["id", "customerTypeId as typeId", "intercompanyCompanyId"])
          .where("companyId", "=", companyId)
          .where("id", "in", customerIds)
          .execute()
      : none,
    supplierIds.length
      ? trx
          .selectFrom("supplier")
          .select(["id", "supplierTypeId as typeId", "intercompanyCompanyId"])
          .where("companyId", "=", companyId)
          .where("id", "in", supplierIds)
          .execute()
      : none,
    employeeIds.length
      ? trx
          .selectFrom("employee")
          .select("id")
          .where("companyId", "=", companyId)
          .where("id", "in", employeeIds)
          .execute()
      : Promise.resolve([] as { id: string }[])
  ]);
  const customerById = new Map(customers.map((row) => [row.id, row]));
  const supplierById = new Map(suppliers.map((row) => [row.id, row]));
  const employeeIdSet = new Set(employees.map((row) => row.id));
  return (kind) => {
    const party = kind.isReimbursement
      ? employeeIdSet.has(kind.partyId)
        ? { typeId: null, intercompanyCompanyId: null }
        : undefined
      : (kind.isAR ? customerById : supplierById).get(kind.partyId);
    if (!party)
      throw new NotFoundError({ message: "Payment counterparty not found" });
    return {
      typeId: party.typeId,
      intercompanyCompanyId: party.intercompanyCompanyId
    };
  };
}

/** The classes of the payment discount, realized FX and rounding accounts,
 *  for the natural-balance sign of their lines. */
export async function readPaymentAccountClasses(
  trx: Trx,
  companyGroupId: string,
  defaults: journalInputAccountDefaults
): Promise<Map<string, string | null>> {
  const ids = [
    ...new Set(
      [
        defaults.customerPaymentDiscountAccount,
        defaults.supplierPaymentDiscountAccount,
        defaults.realizedExchangeGainAccount,
        defaults.realizedExchangeLossAccount,
        defaults.roundingAccount
      ].filter((id): id is string => !!id)
    )
  ];
  if (ids.length === 0) return new Map();
  const rows = await trx
    .selectFrom("account")
    .select(["id", "class"])
    .where("id", "in", ids)
    .where("companyGroupId", "=", companyGroupId)
    .execute();
  return new Map(rows.map((row) => [row.id, row.class]));
}

/**
 * The control account a payment books its new on-account credit to, and a
 * target with no control line. A reimbursement books to the employee
 * payable default and an intercompany party to its intercompany default;
 * each falls back to payables or receivables when empty.
 */
export function paymentControlAccount(
  kind: PaymentKind,
  party: PaymentParty,
  defaults: journalInputAccountDefaults,
  postingStatus: AutomaticJournalStatus
): { accountId: string; accountDefaultRole: OptionalDefaultRole | null } {
  if (kind.isReimbursement) {
    return resolveDefaultAccount(
      defaults,
      "employeeReimbursementsPayableAccount",
      postingStatus
    );
  }
  if (party.intercompanyCompanyId) {
    return resolveDefaultAccount(
      defaults,
      kind.isAR
        ? "intercompanyReceivablesAccount"
        : "intercompanyPayablesAccount",
      postingStatus
    );
  }
  return {
    accountId: kind.isAR
      ? defaults.receivablesAccount
      : defaults.payablesAccount,
    accountDefaultRole: null
  };
}

/** One settlement of the payment, as the posting stores it. */
export type PaymentApplication = {
  targetPaymentId?: string | null;
  targetSalesInvoiceId: string | null;
  targetPurchaseInvoiceId: string | null;
  targetMemoId: string | null;
  targetReimbursementId: string | null;
  sourcePaymentId: string | null;
  sourceAmount: number;
  sourceExchangeRate: number;
  targetExchangeRate: number;
  appliedAmount: number;
  discountAmount: number;
  writeOffAmount: number;
  fxGainLossAmount: number;
};

/**
 * The accounts a payment's Rounding line may not book to. Something outside
 * the ledger holds each one's balance: the customer, supplier and employee
 * subledgers hold the control and prepayment accounts, and the bank holds the
 * account the payment moves cash through. A Rounding line would move the
 * account away from it.
 */
export function roundingRefusedAccounts(
  defaults: Pick<
    journalInputAccountDefaults,
    | "receivablesAccount"
    | "payablesAccount"
    | "intercompanyReceivablesAccount"
    | "intercompanyPayablesAccount"
    | "employeeReimbursementsPayableAccount"
    | "prepaymentAccount"
    | "supplierPrepaymentAccount"
  >,
  input: Pick<BuildPaymentJournalInput, "bankAccount" | "applications"> & {
    accounts: Pick<BuildPaymentJournalInput["accounts"], "controlAccountId">;
  }
): Set<string> {
  return new Set(
    [
      defaults.receivablesAccount,
      defaults.payablesAccount,
      defaults.intercompanyReceivablesAccount,
      defaults.intercompanyPayablesAccount,
      defaults.employeeReimbursementsPayableAccount,
      defaults.prepaymentAccount,
      defaults.supplierPrepaymentAccount,
      input.bankAccount,
      // A target or source can sit on an account no default names any more.
      input.accounts.controlAccountId,
      ...input.applications.flatMap((application) => [
        application.targetControlAccountId,
        application.sourceControlAccountId
      ])
    ].filter((id): id is string => Boolean(id))
  );
}

/**
 * Builds the payment's journal from what the posting resolves: the lines,
 * each with its stand-in role, the applications and accounts the builder
 * took, and the realized FX and rounding it booked (the posting checks their
 * classes).
 *
 * A line takes a stand-in role from what it books, not from its account, so
 * two empty defaults on one payment keep their own roles even when both
 * stand in on retained earnings:
 * - a target's control line takes the role of the target's control line,
 *   else (a target with no control line) the control account's;
 * - the new on-account credit takes the control account's role;
 * - a released prior credit takes its source's role, else the control
 *   account's.
 */
export function assemblePaymentJournal(args: {
  payment: PaymentRow;
  kind: PaymentKind;
  companyId: string;
  defaults: journalInputAccountDefaults;
  control: {
    accountId: string;
    accountDefaultRole: OptionalDefaultRole | null;
  };
  accountClasses: Map<string, string | null>;
  targets: TargetControls;
  sources: SourceControls;
  applications: PaymentApplication[];
  /** The current cash the funding allocation left unapplied, in base. */
  newOnAccountBase: number;
  /** The payment currency's `currency.decimalPlaces`. */
  currencyDecimals: number;
  fee?: PaymentJournalFeeInput;
  legacyCustomerDepositRefund?: boolean;
  journalLineReference: string;
  /** The class of `payment.bankAccount` (`paymentAccountClass`). */
  bankAccountClass: "Asset" | "Liability";
}): {
  lines: PaymentJournalLineWithRole[];
  input: BuildPaymentJournalInput;
  /** Realized FX (+gain / −loss): the builder's `totalFxImpact`. */
  totalFxImpact: number;
  /** Rounding (+gain / −loss): the builder's `totalRoundingImpact`. */
  totalRoundingImpact: number;
} {
  const {
    payment,
    kind,
    companyId,
    defaults,
    control,
    accountClasses,
    targets,
    sources
  } = args;
  const discountAccountId = kind.isAR
    ? defaults.customerPaymentDiscountAccount
    : defaults.supplierPaymentDiscountAccount;
  // The discount account's class signs the discount line by its natural
  // balance (customer discount -> Revenue/contra-revenue; supplier discount
  // -> Expense/contra-COGS).
  if (discountAccountId && !accountClasses.has(discountAccountId)) {
    throw new Error("Failed to fetch the payment discount account class");
  }
  const discountAccountClass = discountAccountId
    ? (accountClasses.get(discountAccountId) ?? null)
    : null;
  const applications = args.applications.map((application) => {
    const target = application[kind.targetColumn];
    const sourceId = application.sourcePaymentId;
    return {
      ...application,
      // Before the cutover a target posted with no journal has no control
      // line: the default control account stands in for it.
      targetControlAccountId:
        (target ? targets.controlById.get(target) : undefined) ??
        control.accountId,
      sourceControlAccountId: sourceId
        ? sources.accountById.get(sourceId)
        : undefined,
      sourceIsDeposit: sourceId ? sources.depositIds.has(sourceId) : undefined
    };
  });
  const input: BuildPaymentJournalInput = {
    paymentId: payment.id,
    companyId,
    isAR: kind.isAR,
    isReimbursement: kind.isReimbursement,
    cashIn: kind.cashIn,
    totalAmount: Number(payment.totalAmount),
    exchangeRate: Number(payment.exchangeRate),
    bankAccount: payment.bankAccount,
    bankAccountClass: args.bankAccountClass,
    journalLineReference: args.journalLineReference,
    applications,
    newOnAccountBase: args.newOnAccountBase,
    currencyDecimals: args.currencyDecimals,
    legacyCustomerDepositRefund: args.legacyCustomerDepositRefund,
    fee: args.fee,
    accounts: {
      // For a reimbursement this drives ONLY the new on-account remainder:
      // every application carries the payable line of the reimbursement's
      // own journal as its `targetControlAccountId`.
      controlAccountId: control.accountId,
      discountAccountId,
      discountAccountClass,
      writeOffAccountId: kind.isAR
        ? defaults.customerWriteOffAccount
        : defaults.supplierWriteOffAccount,
      fxGainAccountId: defaults.realizedExchangeGainAccount,
      fxLossAccountId: defaults.realizedExchangeLossAccount,
      fxGainAccountClass:
        accountClasses.get(defaults.realizedExchangeGainAccount) ?? null,
      fxLossAccountClass:
        accountClasses.get(defaults.realizedExchangeLossAccount) ?? null,
      roundingAccountId: defaults.roundingAccount,
      roundingAccountClass: accountClasses.get(defaults.roundingAccount) ?? null
    },
    isDeposit: kind.isDeposit,
    depositAccountId: kind.isAR
      ? defaults.prepaymentAccount
      : defaults.supplierPrepaymentAccount
  };

  const controlDescription = kind.isReimbursement
    ? "Employee Reimbursements Payable"
    : kind.isAR
      ? "Accounts Receivable"
      : "Accounts Payable";
  const creditAppliedDescriptions = [
    `${kind.isAR ? "Accounts Receivable" : "Accounts Payable"} (credit applied)`,
    depositAppliedDescription(kind.isAR)
  ];
  // The builder releases prior credit one line per account.
  const sourceRoleByAccount = new Map<string, OptionalDefaultRole | null>();
  for (const application of applications) {
    const sourceId = application.sourcePaymentId;
    if (!sourceId) continue;
    const accountId = application.sourceControlAccountId ?? control.accountId;
    const role = sources.accountById.has(sourceId)
      ? (sources.roleById.get(sourceId) ?? null)
      : control.accountDefaultRole;
    if (role || !sourceRoleByAccount.has(accountId)) {
      sourceRoleByAccount.set(accountId, role);
    }
  }
  const roleOf = (line: PaymentJournalLine): OptionalDefaultRole | null => {
    if (line.documentLineReference && line.description === controlDescription) {
      const target = line.documentLineReference;
      return targets.controlById.has(target)
        ? (targets.roleById.get(target) ?? null)
        : control.accountDefaultRole;
    }
    if (line.description === onAccountCreditDescription(kind.isAR)) {
      return control.accountDefaultRole;
    }
    if (creditAppliedDescriptions.includes(line.description)) {
      return sourceRoleByAccount.get(line.accountId) ?? null;
    }
    return null;
  };
  const built = buildPaymentJournal(input);
  // The builder signs the Rounding line by its account's class, so any class
  // balances. Refused here, the rule also holds for a journal built again
  // from stored settlements, which posts with today's Rounding Account.
  if (
    built.totalRoundingImpact !== 0 &&
    roundingRefusedAccounts(defaults, input).has(defaults.roundingAccount)
  ) {
    throw new ValidationError({
      message:
        "Set an account other than a bank, receivables, payables or prepayment account as the Rounding Account in Account Defaults."
    });
  }
  return {
    input,
    totalFxImpact: built.totalFxImpact,
    totalRoundingImpact: built.totalRoundingImpact,
    lines: built.lines.map((line) => ({
      ...line,
      accountDefaultRole: roleOf(line)
    }))
  };
}

/**
 * The party dimensions every line of the payment's journal carries. A
 * reimbursement payout has no trade party to tag, and the reimbursement's
 * own journal writes no party dimension either.
 */
export function paymentDimensions(
  dimensions: { id: string; entityType: string }[],
  kind: PaymentKind,
  party: PaymentParty
): { dimensionId: string; valueId: string }[] {
  if (kind.isReimbursement) return [];
  return partyDimensionValuesFrom(dimensions, {
    isAR: kind.isAR,
    partyId: kind.partyId,
    typeId: party.typeId
  });
}
export type PostPaymentArgs = {
  type: "post" | "void";
  paymentId: string;
  companyId: string;
  userId: string;
  today: string;
  /** A void's past posting date, already through `pastInvoicePostingDate`;
   *  left out, the void posts today. */
  voidDate?: string;
  fee?: PaymentJournalFeeInput;
};

function settlementQuery(trx: Kysely<KyselyDatabase>, companyId: string) {
  return trx
    .selectFrom("invoiceSettlement as s")
    .leftJoin("payment as p", (join) =>
      join
        .onRef("p.id", "=", "s.paymentId")
        .onRef("p.companyId", "=", "s.companyId")
    )
    .leftJoin("memo as m", (join) =>
      join
        .onRef("m.id", "=", "s.memoId")
        .onRef("m.companyId", "=", "s.companyId")
    )
    .leftJoin("payment as vp", (join) =>
      join
        .onRef("vp.id", "=", "s.appliedViaPaymentId")
        .onRef("vp.companyId", "=", "s.companyId")
    )
    .selectAll("s")
    .select([
      "p.status as paymentStatus",
      "m.status as memoStatus",
      "vp.status as viaStatus"
    ])
    .where("s.companyId", "=", companyId);
}

function principal(value: number | null, label: string): number {
  if (value === null || !Number.isFinite(Number(value)) || Number(value) < 0) {
    throw new Error(`Missing or invalid source principal for ${label}`);
  }
  return Number(value);
}

/**
 * Locks the accounting period that holds `date` and returns its id. A closed
 * or locked period is refused by name, with `remedy` appended.
 */
async function lockOpenPeriodFor(
  trx: Transaction<KyselyDatabase>,
  companyId: string,
  date: string,
  remedy: string
): Promise<string> {
  const period = await trx
    .selectFrom("accountingPeriod")
    .select([
      sql<string>`"startDate"::text`.as("startDate"),
      "closeStatus",
      "closedAt"
    ])
    .where("companyId", "=", companyId)
    .where("startDate", "<=", date)
    .where("endDate", ">=", date)
    .orderBy("startDate")
    .forUpdate()
    .executeTakeFirst();
  if (period && (period.closeStatus !== "Open" || period.closedAt !== null)) {
    const name = new Date(`${period.startDate}T00:00:00Z`).toLocaleString(
      "en-US",
      { month: "long", year: "numeric", timeZone: "UTC" }
    );
    const state =
      period.closeStatus === "Locked" && period.closedAt === null
        ? "locked"
        : "closed";
    throw new ValidationError({
      message: `${date} is in the ${name} accounting period, which is ${state}. ${remedy}`
    });
  }
  // Creates the period when none holds the date yet.
  return getCurrentAccountingPeriod(companyId, trx, date);
}

/**
 * Prior credit is counted as it stands today. A void or a force delete
 * releases the credit a payment consumed, with a journal dated the day it
 * ran, so on an earlier date that credit was still spent. A payment dated
 * before such a release cannot draw on the party's prior credit.
 */
async function refuseCreditReleasedAfter(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    paymentId: string;
    party: { customerId: string } | { supplierId: string };
    currencyCode: string;
    postingDate: string;
  }
): Promise<void> {
  const { companyId, postingDate } = args;
  const release = await trx
    .selectFrom("payment as p")
    .innerJoin("journalLine as l", (join) =>
      join
        .onRef("l.documentId", "=", "p.id")
        .onRef("l.companyId", "=", "p.companyId")
    )
    .innerJoin("journal as j", (join) =>
      join
        .onRef("j.id", "=", "l.journalId")
        .onRef("j.companyId", "=", "l.companyId")
    )
    .select(sql<string | null>`max(j."postingDate")::text`.as("releasedOn"))
    .where("p.companyId", "=", companyId)
    .where((eb) =>
      "customerId" in args.party
        ? eb("p.customerId", "=", args.party.customerId)
        : eb("p.supplierId", "=", args.party.supplierId)
    )
    .where("p.currencyCode", "=", args.currencyCode)
    .where("p.id", "!=", args.paymentId)
    .where("l.documentType", "=", "Payment")
    .where("j.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
    .where("j.postingDate", ">", postingDate)
    // A payment's own journals are its posting, a void and a force delete's
    // unapply; an invoice that spends a prepayment writes its own source.
    .where("j.sourceType", "=", "Payment")
    .where((eb) =>
      eb.or([
        eb("p.journalId", "is", null),
        eb("j.id", "!=", eb.ref("p.journalId"))
      ])
    )
    .executeTakeFirst();
  if (release?.releasedOn) {
    throw new ValidationError({
      message: `Prior credit was released on ${release.releasedOn} by a voided or unapplied payment, after the payment date ${postingDate}. Date the payment on or after ${release.releasedOn} to use it.`
    });
  }
}

/**
 * A payment cannot settle a document that posted after its payment date: the
 * settlement and its journal would predate what they settle.
 */
function refuseDocumentsAfter(
  documents: { postingDate: string | null }[],
  postingDate: string
): void {
  const later = documents.find(
    (document) => document.postingDate && document.postingDate > postingDate
  );
  if (later) {
    throw new ValidationError({
      message: `A document this payment settles posted on ${later.postingDate}, after the payment date ${postingDate}. Date the payment on or after ${later.postingDate}.`
    });
  }
}

/** The endpoint's single commit boundary; every monetary snapshot is read under locks. */
export function postPaymentTransaction(
  db: Kysely<KyselyDatabase>,
  args: PostPaymentArgs
): Promise<{ journalId: string | null }> {
  const { companyId, paymentId, userId, today, fee, type } = args;
  return db.transaction().execute(async (trx) => {
    // Activation locks settings before rebuilding payments; use the same order.
    const cutoverDate = await readAccountingCutoverDate(trx, companyId);
    const postingStatus = postingStatusFor(cutoverDate);
    // The date was checked against the cutover read before this lock.
    if (
      args.voidDate &&
      (postingStatus !== "Posted" ||
        isBeforeCutover(args.voidDate, cutoverDate))
    ) {
      throw new ValidationError({
        message: "The accounting cutover changed. Try again."
      });
    }
    const reference = await trx
      .selectFrom("payment")
      .select("purchaseOrderId")
      .where("id", "=", paymentId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    // A PO delete locks the order before its FK updates linked draft payments.
    const purchaseOrder = reference?.purchaseOrderId
      ? await trx
          .selectFrom("purchaseOrder")
          .select("supplierId")
          .where("id", "=", reference.purchaseOrderId)
          .where("companyId", "=", companyId)
          .forShare()
          .executeTakeFirst()
      : null;
    const payment = await trx
      .selectFrom("payment")
      .selectAll()
      .where("id", "=", paymentId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!payment) throw new NotFoundError({ message: "Payment not found" });
    if (payment.purchaseOrderId !== reference?.purchaseOrderId) {
      throw new ValidationError({
        message: "The payment's purchase order changed. Try again."
      });
    }
    if (type === "post" && payment.status === "Posted") {
      return { journalId: payment.journalId };
    }
    if (type === "void" && payment.status === "Voided") {
      return { journalId: payment.journalId };
    }
    if (payment.status !== (type === "post" ? "Draft" : "Posted")) {
      throw new Error(`Cannot ${type} payment in status ${payment.status}`);
    }

    const voidDate = args.voidDate ?? today;
    const postingDate = type === "post" ? payment.paymentDate : voidDate;
    if (type === "post" && isBeforeCutover(postingDate, cutoverDate)) {
      throw new ValidationError({
        message: `The payment date ${postingDate} is before your accounting cutover on ${cutoverDate}. Change the payment date to ${cutoverDate} or later.`
      });
    }

    // Every payment posts a journal: Provisional before the company's
    // accounting cutover, Posted after it. FOR SHARE holds the cutover until
    // commit. A Provisional journal has no accounting period.
    const timestamp = datetime.timestamp();
    const accountingPeriodId =
      postingStatus === "Posted"
        ? await lockOpenPeriodFor(
            trx,
            companyId,
            postingDate,
            type === "post"
              ? "Reopen it or change the payment date."
              : "Reopen it before voiding."
          )
        : null;

    if (type === "void") {
      const scope = fundingScopeOf(payment);
      if (payment.customerId && payment.paymentType === "Receipt" && scope) {
        const currency = await trx
          .selectFrom("currency")
          .innerJoin(
            "company",
            "company.companyGroupId",
            "currency.companyGroupId"
          )
          .select("currency.decimalPlaces")
          .where("company.id", "=", companyId)
          .where("currency.code", "=", payment.currencyCode)
          .executeTakeFirstOrThrow();
        const history = await readLegacyDepositRefunds(
          trx,
          companyId,
          payment.customerId,
          payment.currencyCode,
          [payment.id],
          new Map([[payment.currencyCode, currency.decimalPlaces]]),
          scope
        );
        if (
          history.refunds.some(
            (refund) =>
              refund.scope.type === scope.type && refund.scope.id === scope.id
          )
        )
          throw new Error(
            "Void or reconcile historical deposit refunds before voiding this advance"
          );
      }
      const consumers = await settlementQuery(trx, companyId)
        .where("s.sourcePaymentId", "=", paymentId)
        .execute();
      if (
        consumers.some(
          (row) =>
            isEffectiveSettlement(row) &&
            principal(row.sourceAmount, row.id) > 0
        )
      ) {
        throw new Error(
          "Cannot void a funding source while posted payments consume its credit"
        );
      }
      let reversalId: string | null = null;
      const insertVoidJournals = async (dates: string[]) => {
        const entryIds = await getNextSequences(
          trx,
          "journalEntry",
          companyId,
          dates.length
        );
        return trx
          .insertInto("journal")
          .values(
            dates.map((date, index) => ({
              journalEntryId: entryIds[index]!,
              accountingPeriodId,
              description: `VOID Payment ${payment.paymentId}`,
              postingDate: date,
              companyId,
              sourceType: "Payment" as const,
              status: postingStatus,
              postedAt: timestamp,
              postedBy: userId,
              createdBy: userId
            }))
          )
          .returning(["id", "postingDate"])
          .execute();
      };
      // Before the cutover the payment's own journal is Superseded, and the
      // opening journal carries what the payment left open. The void builds
      // the payment's posting again and negates it on the void date, so it
      // nets those opening lines.
      if (
        payment.postingDate &&
        isBeforeCutover(payment.postingDate, cutoverDate)
      ) {
        const rebuilt = await rebuildPaymentJournal(
          trx,
          payment,
          companyId,
          postingStatus
        );
        if (rebuilt.lines.length) {
          const [journal] = await insertVoidJournals([voidDate]);
          reversalId = journal!.id;
          const lines = await trx
            .insertInto("journalLine")
            .values(
              rebuilt.lines.map((line) => ({
                journalId: reversalId!,
                accountId: line.accountId,
                amount: -line.amount,
                quantity: line.quantity,
                description: `VOID: ${line.description}`,
                documentType: "Payment" as const,
                documentId: paymentId,
                documentLineReference: line.documentLineReference ?? null,
                journalLineReference: line.journalLineReference,
                accountDefaultRole: line.accountDefaultRole,
                companyId
              }))
            )
            .returning("id")
            .execute();
          const values = rebuilt.dimensions.flatMap((dimension) =>
            lines.map((line) => ({
              journalLineId: line.id,
              ...dimension,
              companyId
            }))
          );
          if (values.length) {
            await trx
              .insertInto("journalLineDimension")
              .values(values)
              .execute();
          }
        }
      } else if (payment.journalId) {
        const original = await trx
          .selectFrom("journalLine")
          .innerJoin("journal", (join) =>
            join
              .onRef("journal.id", "=", "journalLine.journalId")
              .onRef("journal.companyId", "=", "journalLine.companyId")
          )
          .selectAll("journalLine")
          .select(sql<string>`journal."postingDate"::text`.as("sourceDate"))
          // Activation can supersede the payment and promote a later unapply.
          // Pair each provisional reversal with its source date.
          .select((eb) =>
            postingStatus === "Provisional"
              ? eb.ref("journal.postingDate").as("reversalDate")
              : eb.val(voidDate).as("reversalDate")
          )
          // Every journal line of the payment: its posting, and any unapply
          // a force delete posted since (`unapplyForceDeleteSettlements`).
          .where("journalLine.documentType", "=", "Payment")
          .where("journalLine.documentId", "=", paymentId)
          .where("journalLine.companyId", "=", companyId)
          .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
          .orderBy("journalLine.id")
          .execute();
        // No reversal may predate what it reverses: the payment's posting,
        // or an unapply a force delete posted after it.
        const lastPosted = original.reduce<string | null>(
          (last, line) =>
            last && last >= line.sourceDate ? last : line.sourceDate,
          null
        );
        if (args.voidDate && lastPosted && args.voidDate < lastPosted) {
          throw new ValidationError({
            message: `The payment posted on ${lastPosted}. Void it on or after that date.`
          });
        }
        if (original.length) {
          const dates = [...new Set(original.map((line) => line.reversalDate))];
          const journals = await insertVoidJournals(dates);
          const journalByDate = new Map(
            journals.map((row) => [row.postingDate, row.id])
          );
          const paymentLine = original.find(
            (line) => line.journalId === payment.journalId
          );
          reversalId = journalByDate.get(
            (paymentLine ?? original[0]!).reversalDate
          )!;
          const lines = await trx
            .insertInto("journalLine")
            .values(
              original.map((line) => ({
                journalId: journalByDate.get(line.reversalDate)!,
                accountId: line.accountId,
                amount: -Number(line.amount),
                quantity: line.quantity,
                description: `VOID: ${line.description ?? ""}`,
                documentType: "Payment" as const,
                documentId: paymentId,
                documentLineReference: line.documentLineReference,
                journalLineReference: line.journalLineReference,
                accountDefaultRole: line.accountDefaultRole,
                companyId
              }))
            )
            .returning("id")
            .execute();
          const dimensions = await trx
            .selectFrom("journalLineDimension")
            .select(["journalLineId", "dimensionId", "valueId"])
            .where("companyId", "=", companyId)
            .where(
              "journalLineId",
              "in",
              original.map((line) => line.id)
            )
            .execute();
          const reverseIdByOriginal = new Map(
            original.map((line, index) => [line.id, lines[index]!.id])
          );
          if (dimensions.length) {
            await trx
              .insertInto("journalLineDimension")
              .values(
                dimensions.map((dimension) => ({
                  ...dimension,
                  journalLineId: reverseIdByOriginal.get(
                    dimension.journalLineId
                  )!,
                  companyId
                }))
              )
              .execute();
          }
        }
      }
      await trx
        .updateTable("payment")
        .set({
          status: "Voided",
          voidedAt: timestamp,
          voidedBy: userId,
          updatedAt: timestamp,
          updatedBy: userId
        })
        .where("id", "=", paymentId)
        .where("companyId", "=", companyId)
        .where("status", "in", paymentStatus.from("Voided", ["Posted"]))
        .execute();
      // The requests it settled are unpaid again, with the void or not at all.
      await releasePaymentRequestsOfPayment(trx, {
        companyId,
        userId,
        paymentId
      });
      return { journalId: reversalId };
    }

    const kind = paymentKind(payment);
    const { isAR, isReimbursement, cashIn, isRefund, isDeposit, partyId } =
      kind;
    if (isReimbursement && cashIn) {
      throw new Error("An employee payment must be a disbursement");
    }
    assertExchangeRate(Number(payment.exchangeRate));
    const company = await trx
      .selectFrom("company")
      .select(["companyGroupId", "baseCurrencyCode"])
      .where("id", "=", companyId)
      .executeTakeFirstOrThrow();
    if (!company.companyGroupId || !payment.currencyCode) {
      throw new Error("Payment currency configuration is missing");
    }
    const currency = await trx
      .selectFrom("currency")
      .select("decimalPlaces")
      .where("code", "=", payment.currencyCode)
      .where("companyGroupId", "=", company.companyGroupId)
      .executeTakeFirst();
    if (!currency || currency.decimalPlaces === null) {
      throw new Error("Payment currency decimal places are not configured");
    }
    const decimals = currency.decimalPlaces;
    assertCurrencyDecimals(decimals);
    const isDepositRefund = isDeposit && isRefund;
    if (
      company.baseCurrencyCode === payment.currencyCode &&
      Number(payment.exchangeRate) !== 1
    )
      throw new Error("Base-currency payment must use exchange rate 1");

    const drafts = await trx
      .selectFrom("invoiceSettlement")
      .selectAll()
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.or([
          eb("paymentId", "=", paymentId),
          eb("appliedViaPaymentId", "=", paymentId)
        ])
      )
      .orderBy("id")
      .execute();
    if (isDepositRefund && drafts.length) {
      throw new Error("A deposit refund cannot also settle invoices or memos");
    }
    const targetColumn = kind.targetColumn;
    for (const draft of drafts) {
      if (
        !draft[targetColumn] ||
        draft.targetPaymentId ||
        (isReimbursement
          ? // A reimbursement payout carries no other target, no memo/prior-
            // credit funding source (an employee has neither), and no trade
            // discount or write-off.
            draft.targetSalesInvoiceId ||
            draft.targetPurchaseInvoiceId ||
            draft.targetMemoId ||
            draft.memoId ||
            draft.sourcePaymentId ||
            Number(draft.discountAmount) !== 0 ||
            Number(draft.writeOffAmount) !== 0
          : isRefund
            ? draft.targetSalesInvoiceId ||
              draft.targetPurchaseInvoiceId ||
              draft.targetReimbursementId ||
              draft.memoId ||
              draft.sourcePaymentId ||
              Number(draft.discountAmount) !== 0 ||
              Number(draft.writeOffAmount) !== 0
            : draft.targetMemoId ||
              draft.targetReimbursementId ||
              (isAR
                ? draft.targetPurchaseInvoiceId
                : draft.targetSalesInvoiceId))
      )
        throw new Error("Unsupported payment settlement target");
    }
    const targetIds = [
      ...new Set(drafts.map((draft) => draft[targetColumn]!))
    ].sort();
    const memoIds = [
      ...new Set(
        drafts.flatMap((draft) => (draft.memoId ? [draft.memoId] : []))
      )
    ].sort();
    const refundMemos =
      isRefund && targetIds.length
        ? await trx
            .selectFrom("memo")
            .selectAll()
            .where("companyId", "=", companyId)
            .where("id", "in", targetIds)
            .orderBy("id")
            .forUpdate()
            .execute()
        : [];
    // `payableAccountId` is stamped onto the row when the reimbursement posts,
    // so the payout debits the account the liability was actually booked to —
    // never today's `accountDefault`, which may have changed since.
    const reimbursements =
      isReimbursement && targetIds.length
        ? await trx
            .selectFrom("reimbursement")
            .select([
              "id",
              "employeeId as partyId",
              "status",
              "currencyCode",
              "exchangeRate",
              "amount",
              "payableAccountId",
              "postingDate"
            ])
            .where("companyId", "=", companyId)
            .where("id", "in", targetIds)
            .orderBy("id")
            .forUpdate()
            .execute()
        : [];
    const invoices = isReimbursement
      ? reimbursements
      : isRefund
        ? refundMemos.map((memo) => ({
            ...memo,
            partyId: isAR ? memo.customerId : memo.supplierId
          }))
        : targetIds.length
          ? await (isAR
              ? trx
                  .selectFrom("salesInvoice")
                  .select([
                    "id",
                    "customerId as partyId",
                    "status",
                    "currencyCode",
                    "exchangeRate",
                    "postingDate"
                  ])
                  .where("companyId", "=", companyId)
                  .where("id", "in", targetIds)
                  .orderBy("id")
                  .forUpdate()
                  .execute()
              : trx
                  .selectFrom("purchaseInvoice")
                  .select([
                    "id",
                    "supplierId as partyId",
                    "status",
                    "currencyCode",
                    "exchangeRate",
                    "postingDate"
                  ])
                  .where("companyId", "=", companyId)
                  .where("id", "in", targetIds)
                  .orderBy("id")
                  .forUpdate()
                  .execute())
          : [];
    const totals = isReimbursement
      ? reimbursements.map((reimbursement) => ({
          id: reimbursement.id,
          totalAmount: toBaseAmount(
            Number(reimbursement.amount),
            Number(reimbursement.exchangeRate)
          )
        }))
      : isRefund
        ? refundMemos.map((memo) => ({
            id: memo.id,
            totalAmount: toBaseAmount(
              Number(memo.amount),
              Number(memo.exchangeRate)
            )
          }))
        : targetIds.length
          ? await (isAR
              ? trx
                  .selectFrom("salesInvoices")
                  .select(["id", "totalAmount"])
                  .where("companyId", "=", companyId)
                  .where("id", "in", targetIds)
                  .execute()
              : trx
                  .selectFrom("purchaseInvoices")
                  .select(["id", "totalAmount"])
                  .where("companyId", "=", companyId)
                  .where("id", "in", targetIds)
                  .execute())
          : [];
    if (
      invoices.length !== targetIds.length ||
      totals.length !== targetIds.length
    )
      throw new NotFoundError({
        message: "Payment target invoice not found in this company"
      });
    refuseDocumentsAfter(invoices, postingDate);
    const totalById = new Map(
      totals.map((row) => [row.id, Number(row.totalAmount)])
    );
    const priorTargetRows = targetIds.length
      ? (
          await settlementQuery(trx, companyId)
            .where((eb) =>
              isRefund
                ? eb.or([
                    eb("s.targetMemoId", "in", targetIds),
                    eb("s.memoId", "in", targetIds)
                  ])
                : eb(`s.${targetColumn}`, "in", targetIds)
            )
            .execute()
        ).filter(isEffectiveSettlement)
      : [];
    const targetControls = foldTargetControls(
      kind,
      await readTargetControlLines(trx, companyId, targetIds)
    );
    const { carryingById, controlById: targetControlById } = targetControls;
    const reopened = await readReopenedControls(trx, kind, {
      companyId,
      cutoverDate,
      targetIds: targetIds.filter((id) => !targetControlById.has(id))
    });
    for (const [id, { accountId }] of reopened) {
      if (accountId) targetControlById.set(id, accountId);
    }
    // The reimbursement row's `payableAccountId` is checked AGAINST the booked
    // journal, never used in place of it. The map is seeded by the journal read
    // above and by nothing else — exactly as the AR/AP arms are — so the
    // missing-control guard in the targets loop below can still bite: seeding
    // it from the ROW made that guard unreachable for a reimbursement, and a
    // reimbursement POSTED with accounting disabled (no journal, so its
    // employee payable was never credited) then had its payout DEBIT that
    // liability once accounting was turned on.
    //
    // The row is still what stops the payout re-resolving the account from
    // today's `accountDefault`: a value that disagrees with the ledger means the
    // two have diverged, which must not post silently.
    for (const reimbursement of reimbursements) {
      // A Draft reimbursement has no stored payable yet — it is refused by the
      // status check in the targets loop below, which says so far more usefully
      // than "missing control account" would.
      if (reimbursement.status !== "Posted") continue;
      if (!reimbursement.payableAccountId) {
        throw new Error(
          "Reimbursement is missing its employee-payable control account"
        );
      }
      const booked = targetControlById.get(reimbursement.id);
      if (booked && booked !== reimbursement.payableAccountId) {
        throw new Error(
          "Reimbursement control account disagrees with its posted journal"
        );
      }
    }
    const targets = new Map<
      string,
      { rate: number; remainingDocument: number; remainingBase: number }
    >();
    for (const invoice of invoices) {
      if (
        invoice.partyId !== partyId ||
        invoice.currencyCode !== payment.currencyCode
      )
        throw new Error("Invoice party/currency does not match payment");
      const payableStatuses =
        isReimbursement || isRefund
          ? ["Posted"]
          : isAR
            ? ["Submitted", "Partially Paid", "Overdue"]
            : ["Open", "Partially Paid", "Overdue"];
      if (!payableStatuses.includes(invoice.status)) {
        throw new Error(
          `Cannot settle invoice ${invoice.id} in status ${invoice.status}`
        );
      }
      const rate = Number(invoice.exchangeRate);
      const total = totalById.get(invoice.id)!;
      const refundMemo = refundMemos.find((memo) => memo.id === invoice.id);
      if (refundMemo && refundMemo.direction !== (isAR ? "Credit" : "Debit")) {
        throw new Error("Refund target must be a balance-reducing memo");
      }
      const used = priorTargetRows.filter(
        (row) => row.memoId === invoice.id || row.targetMemoId === invoice.id
      );
      const { remainingDocument, remainingBase } = isRefund
        ? {
            remainingDocument: toDocumentAmount(
              Number(refundMemo!.amount) -
                used.reduce(
                  (sum, row) => sum + principal(row.sourceAmount, row.id),
                  0
                ),
              1,
              decimals
            ),
            remainingBase: round(
              -(carryingById.get(invoice.id) ?? -total) -
                used.reduce((sum, row) => sum + Number(row.appliedAmount), 0)
            )
          }
        : invoiceRemainingAmounts(
            { ...invoice, totalAmount: total },
            priorTargetRows,
            carryingById,
            decimals,
            isAR,
            isReimbursement
          );
      if (remainingDocument < 0 || remainingBase < 0) {
        throw new Error("Target memo is over-applied");
      }
      // Before the cutover an invoice posted with no journal has no control
      // line; the payment then books the default control account.
      const settledBefore = reopened.get(invoice.id)?.settled;
      // What was priced since a settlement in full never reached the GL.
      const unbooked = Math.max(0, total - (settledBefore ?? total));
      const requested = drafts
        .filter((row) => row[targetColumn] === invoice.id)
        .reduce((amount, row) => amount + settledAmount(row), 0);
      const isHeld =
        (settledBefore !== undefined || targetControlById.has(invoice.id)) &&
        (toDocumentAmount(unbooked, rate, decimals) === 0 ||
          toDocumentAmount(
            requested - (remainingBase - unbooked),
            rate,
            decimals
          ) <= 0);
      if (postingStatus === "Posted" && !isHeld) {
        throw new Error("Target is missing its original control account");
      }
      targets.set(invoice.id, { rate, remainingDocument, remainingBase });
    }

    const memos = memoIds.length
      ? await trx
          .selectFrom("memo")
          .selectAll()
          .where("companyId", "=", companyId)
          .where("id", "in", memoIds)
          .orderBy("id")
          .forUpdate()
          .execute()
      : [];
    if (memos.length !== memoIds.length) {
      throw new NotFoundError({
        message: "Staged memo not found in this company"
      });
    }
    refuseDocumentsAfter(memos, postingDate);
    const memoConsumption = memoIds.length
      ? (
          await settlementQuery(trx, companyId)
            .where((eb) =>
              eb.or([
                eb("s.memoId", "in", memoIds),
                eb("s.targetMemoId", "in", memoIds)
              ])
            )
            .execute()
        ).filter(isEffectiveSettlement)
      : [];
    const memoRemaining = new Map(
      memos.map((memo) => {
        if (
          memo.status !== "Posted" ||
          memo.currencyCode !== payment.currencyCode ||
          (isAR ? memo.customerId : memo.supplierId) !== partyId ||
          memo.direction !== (isAR ? "Credit" : "Debit")
        ) {
          throw new Error(
            "Staged memo must be posted with matching party, currency and direction"
          );
        }
        assertExchangeRate(Number(memo.exchangeRate));
        return [
          memo.id,
          {
            memo,
            document: toDocumentAmount(
              Number(memo.amount) -
                memoConsumption
                  .filter(
                    (row) =>
                      row.memoId === memo.id || row.targetMemoId === memo.id
                  )
                  .reduce(
                    (sum, row) => sum + principal(row.sourceAmount, row.id),
                    0
                  ),
              1,
              decimals
            )
          }
        ] as [string, { memo: typeof memo; document: number }];
      })
    );
    const normalizedMemos: Array<{
      id: string;
      appliedAmount: number;
      sourceAmount: number;
      sourceExchangeRate: number;
      targetExchangeRate: number;
    }> = [];
    for (const draft of drafts.filter((row) => row.memoId !== null)) {
      if (
        draft.paymentId ||
        draft.sourcePaymentId ||
        Number(draft.discountAmount) !== 0 ||
        Number(draft.writeOffAmount) !== 0
      ) {
        throw new Error(
          "Memo applications cannot carry payment funding, discounts or write-offs"
        );
      }
      const target = targets.get(draft[targetColumn]!)!;
      const source = memoRemaining.get(draft.memoId!)!;
      if (Number(source.memo.exchangeRate) !== target.rate) {
        throw new Error("Memo and invoice exchange-rate snapshots must match");
      }
      const sourceAmount =
        draft.sourceAmount === null
          ? toDocumentAmount(Number(draft.appliedAmount), target.rate, decimals)
          : principal(draft.sourceAmount, draft.id);
      if (
        toDocumentAmount(sourceAmount, 1, decimals) !== sourceAmount ||
        sourceAmount > source.document ||
        sourceAmount > target.remainingDocument
      )
        throw new Error("Staged memo principal exceeds remaining balance");
      const appliedAmount =
        sourceAmount === target.remainingDocument
          ? target.remainingBase
          : toBaseAmount(sourceAmount, target.rate);
      if (appliedAmount > target.remainingBase) {
        throw new Error("Staged memo exceeds target carrying balance");
      }
      source.document = toDocumentAmount(
        source.document - sourceAmount,
        1,
        decimals
      );
      target.remainingDocument = toDocumentAmount(
        target.remainingDocument - sourceAmount,
        1,
        decimals
      );
      target.remainingBase = round(target.remainingBase - appliedAmount);
      normalizedMemos.push({
        id: draft.id,
        appliedAmount,
        sourceAmount,
        sourceExchangeRate: target.rate,
        targetExchangeRate: target.rate
      });
    }

    // An employee holds no on-account credit: a reimbursement payout is always
    // funded by the current disbursement, never by a prior overpayment.
    const sources =
      (isRefund && !isDepositRefund) || isReimbursement
        ? []
        : await trx
            .selectFrom("payment")
            .selectAll()
            .where("companyId", "=", companyId)
            .where("status", "=", "Posted")
            .where("paymentType", "=", isAR ? "Receipt" : "Disbursement")
            .where(isAR ? "customerId" : "supplierId", "=", partyId)
            .where("currencyCode", "=", payment.currencyCode)
            .where("id", "!=", paymentId)
            // Credit posted after the payment date did not exist yet.
            .where("postingDate", "<=", postingDate)
            .orderBy("id")
            .forUpdate()
            .execute();
    const sourceIds = sources.map((source) => source.id);
    const sourceControls = foldSourceControls(
      kind,
      await readSourceControlLines(trx, companyId, sourceIds)
    );
    const consumed = sourceIds.length
      ? (
          await settlementQuery(trx, companyId)
            .where((eb) =>
              eb.or([
                eb("s.sourcePaymentId", "in", sourceIds),
                eb.and([
                  eb("s.sourcePaymentId", "is", null),
                  eb("s.paymentId", "in", sourceIds)
                ])
              ])
            )
            .execute()
        ).filter(isEffectiveSettlement)
      : [];
    // A deposit funds only invoices of its own rental agreement, sales order,
    // contract or purchase order, and a deposit payment applies to nothing
    // else — re-derived here so a crafted Draft cannot spend one document's
    // deposit on another.
    const sourceDecimals = new Map([[payment.currencyCode, decimals]]);
    const priorSources = reserveLegacyRefundFunding(
      remainingFundingSources(
        sources.map((source) => ({ ...source, scope: fundingScopeOf(source) })),
        consumed,
        sourceDecimals,
        isAR
      ),
      sources,
      isAR
        ? await readLegacyDepositRefunds(
            trx,
            companyId,
            partyId,
            payment.currencyCode,
            sourceIds,
            sourceDecimals
          )
        : { refunds: [], accounts: new Map<string, string>() },
      sourceDecimals
    );
    if (
      payment.purchaseOrderId &&
      purchaseOrder?.supplierId !== payment.supplierId
    ) {
      throw new ValidationError({
        message:
          "The purchase order belongs to a different supplier or no longer exists"
      });
    }
    const currentScope =
      !isRefund && !isReimbursement
        ? await loadDepositScope(trx, companyId, payment)
        : null;
    const invoiceDocuments = await loadInvoiceDocumentIds(
      trx,
      companyId,
      isAR,
      targetIds,
      !isRefund &&
        !isReimbursement &&
        Boolean(currentScope || priorSources.some((source) => source.scope))
    );
    const requestByTarget = new Map<string, FundingRequest>();
    for (const draft of drafts.filter((row) => row.paymentId === paymentId)) {
      const targetId = draft[targetColumn]!;
      const target = targets.get(targetId)!;
      const requested =
        draft.sourceAmount === null
          ? Number(draft.appliedAmount) === target.remainingBase &&
            Number(draft.discountAmount) === 0 &&
            Number(draft.writeOffAmount) === 0
            ? target.remainingDocument
            : toDocumentAmount(
                Number(draft.appliedAmount),
                target.rate,
                decimals
              )
          : principal(draft.sourceAmount, draft.id);
      if (toDocumentAmount(requested, 1, decimals) !== requested) {
        throw new Error(
          "Requested principal exceeds document currency precision"
        );
      }
      const request = requestByTarget.get(targetId) ?? {
        targetId,
        targetExchangeRate: target.rate,
        remainingDocument: target.remainingDocument,
        remainingBase: target.remainingBase,
        requestedDocumentPrincipal: 0,
        discountAmount: 0,
        writeOffAmount: 0,
        ...invoiceDocuments.get(targetId)
      };
      request.requestedDocumentPrincipal = toDocumentAmount(
        request.requestedDocumentPrincipal + requested,
        1,
        decimals
      );
      request.discountAmount = round(
        request.discountAmount + Number(draft.discountAmount)
      );
      request.writeOffAmount = round(
        request.writeOffAmount + Number(draft.writeOffAmount)
      );
      requestByTarget.set(targetId, request);
    }
    const allocation = allocatePaymentFunding({
      currentPayment: {
        paymentId,
        postingDate,
        exchangeRate: Number(payment.exchangeRate),
        remainingDocument: Number(payment.totalAmount),
        remainingBase: toBaseAmount(
          Number(payment.totalAmount),
          Number(payment.exchangeRate)
        ),
        scope: currentScope
      },
      priorSources,
      requests: [...requestByTarget.values()].sort((a, b) =>
        a.targetId.localeCompare(b.targetId)
      ),
      currencyDecimals: decimals,
      isAR: cashIn
    });

    const defaults = await trx
      .selectFrom("accountDefault")
      .selectAll()
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!defaults) {
      throw new Error("Accounting defaults are required before posting");
    }
    const party = (await readPaymentParties(trx, companyId, [kind]))(kind);
    let normalized: Array<PaymentApplication & { targetId: string }> =
      allocation.applications.map((application) => ({
        ...application,
        targetPaymentId: null,
        targetSalesInvoiceId:
          !isRefund && !isReimbursement && isAR ? application.targetId : null,
        targetPurchaseInvoiceId:
          !isRefund && !isReimbursement && !isAR ? application.targetId : null,
        targetMemoId:
          isRefund && !isReimbursement ? application.targetId : null,
        targetReimbursementId: isReimbursement ? application.targetId : null
      }));
    if (isDepositRefund) {
      const scope = await loadDepositScope(trx, companyId, payment);
      if (!scope) throw new Error("A deposit refund requires its document");
      normalized = allocateDepositRefund({
        scope,
        sources: priorSources,
        requestedDocumentPrincipal: Number(payment.totalAmount),
        currencyDecimals: decimals
      }).map((application) => {
        if (!sourceControls.depositIds.has(application.sourcePaymentId)) {
          throw new Error(
            "Refund source is missing its original deposit account"
          );
        }
        return {
          targetId: application.sourcePaymentId,
          targetPaymentId: application.sourcePaymentId,
          targetSalesInvoiceId: null,
          targetPurchaseInvoiceId: null,
          targetMemoId: null,
          targetReimbursementId: null,
          sourcePaymentId: application.sourcePaymentId,
          sourceAmount: application.sourceAmount,
          appliedAmount: application.carryingBase,
          sourceExchangeRate: application.sourceExchangeRate,
          targetExchangeRate: application.sourceExchangeRate,
          discountAmount: 0,
          writeOffAmount: 0,
          fxGainLossAmount: 0
        };
      });
    }
    if (normalized.some((application) => application.sourcePaymentId)) {
      await refuseCreditReleasedAfter(trx, {
        companyId,
        paymentId,
        party: isAR ? { customerId: partyId } : { supplierId: partyId },
        currencyCode: payment.currencyCode,
        postingDate
      });
    }
    const paidThrough = await trx
      .selectFrom("account")
      .select(["class", "accountType"])
      .where("id", "=", payment.bankAccount)
      .where("companyGroupId", "=", company.companyGroupId)
      .where("active", "=", true)
      .where("isGroup", "=", false)
      .executeTakeFirst();
    const bankAccountClass = paidThrough
      ? paymentAccountClass(paidThrough, kind)
      : null;
    if (!bankAccountClass) {
      throw new ValidationError({
        message:
          isAR || isReimbursement
            ? "Pay from an active Asset account, such as a bank or cash account"
            : "Pay from an active Asset account, such as a bank or cash account, or a Credit Card account"
      });
    }
    const assembled = assemblePaymentJournal({
      bankAccountClass,
      payment,
      kind,
      companyId,
      defaults,
      control: paymentControlAccount(kind, party, defaults, postingStatus),
      accountClasses: await readPaymentAccountClasses(
        trx,
        company.companyGroupId,
        defaults
      ),
      targets: targetControls,
      sources: sourceControls,
      applications: normalized,
      newOnAccountBase: isDepositRefund
        ? 0
        : allocation.sourceRemainders[0]!.remainingBase,
      currencyDecimals: decimals,
      fee,
      journalLineReference: nanoid()
    });
    const { accounts } = assembled.input;
    const journalLines = assembled.lines;
    // One account set as both FX defaults may be Revenue or Expense: either
    // class takes a gain and a loss. Two accounts keep their own class.
    const fxClasses = (expected: AccountClass): readonly AccountClass[] =>
      accounts.fxGainAccountId === accounts.fxLossAccountId
        ? ["Revenue", "Expense"]
        : [expected];
    const expectedAccountClasses: Array<
      [string | null | undefined, string | readonly string[]]
    > = [
      [payment.bankAccount, bankAccountClass],
      [accounts.controlAccountId, isAR ? "Asset" : "Liability"],
      [accounts.discountAccountId, isAR ? "Revenue" : "Expense"],
      [accounts.writeOffAccountId, isAR ? "Expense" : "Revenue"],
      // An FX default is held to its class only when this journal books its
      // line.
      [
        assembled.totalFxImpact > 0 ? accounts.fxGainAccountId : null,
        fxClasses("Revenue")
      ],
      [
        assembled.totalFxImpact < 0 ? accounts.fxLossAccountId : null,
        fxClasses("Expense")
      ],
      [fee?.accountId, "Expense"]
    ];
    // A customer deposit is a liability; a supplier prepayment an asset.
    const depositClass = isAR ? "Liability" : "Asset";
    if (isDeposit && !isRefund) {
      const depositAccount = isAR
        ? defaults.prepaymentAccount
        : defaults.supplierPrepaymentAccount;
      // Migration 20260711155312 and seedCompany fall back to the receivables
      // account for a chart with no 1150, which would book the prepayment as
      // a customer receivable. Refuse until the default names its own account.
      if (
        !isAR &&
        (depositAccount === defaults.receivablesAccount ||
          depositAccount === defaults.intercompanyReceivablesAccount)
      ) {
        throw new Error(
          "Set Supplier Prepayments in Account Defaults to its own asset account before posting a prepayment"
        );
      }
      expectedAccountClasses.push([depositAccount, depositClass]);
    }
    for (const application of assembled.input.applications) {
      expectedAccountClasses.push(
        [application.targetControlAccountId, isAR ? "Asset" : "Liability"],
        [
          application.sourceControlAccountId,
          application.sourceIsDeposit
            ? depositClass
            : isAR
              ? "Asset"
              : "Liability"
        ]
      );
    }
    const accountIds = [
      ...new Set([
        payment.bankAccount,
        ...journalLines.map((line) => line.accountId)
      ])
    ];
    const postingAccounts = await trx
      .selectFrom("account")
      .select(["id", "class"])
      .where("id", "in", accountIds)
      .where("companyGroupId", "=", company.companyGroupId)
      .where("active", "=", true)
      .where("isGroup", "=", false)
      .execute();
    if (postingAccounts.length !== accountIds.length) {
      // Only a payment that leaves a rounding difference books to the
      // Rounding Account, so the refusal names it.
      if (
        assembled.totalRoundingImpact !== 0 &&
        !postingAccounts.some(
          (account) => account.id === accounts.roundingAccountId
        )
      ) {
        throw new ValidationError({
          message:
            "Set an active posting account as the Rounding Account in Account Defaults."
        });
      }
      throw new Error(
        "Payment accounts must be active posting accounts in this company group"
      );
    }
    const classById = new Map(
      postingAccounts.map((account) => [account.id, account.class])
    );
    // A stand-in account is not the account its role wants, so its class is
    // not checked; the enable re-points it to the default.
    const standInAccounts = new Set(
      journalLines.flatMap((line) =>
        line.accountDefaultRole ? [line.accountId] : []
      )
    );
    if (
      expectedAccountClasses.some(
        ([id, expected]) =>
          id &&
          !standInAccounts.has(id) &&
          classById.has(id) &&
          !(typeof expected === "string"
            ? classById.get(id) === expected
            : expected.includes(classById.get(id)!))
      )
    ) {
      throw new Error("Payment account class does not match its posting role");
    }
    // Replace current-cash/prior-credit splits only after all authoritative
    // validation. The entire replacement, journal and status share this transaction.
    await trx
      .deleteFrom("invoiceSettlement")
      .where("paymentId", "=", paymentId)
      .where("companyId", "=", companyId)
      .execute();
    if (normalized.length) {
      await trx
        .insertInto("invoiceSettlement")
        .values(
          normalized.map(({ targetId: _, ...application }) => ({
            ...application,
            paymentId,
            companyId,
            appliedDate: postingDate,
            createdBy: userId
          }))
        )
        .execute();
    }
    // One set-based UPDATE preserves memo row identities and avoids query-per-row writes.
    if (normalizedMemos.length) {
      await sql`UPDATE "invoiceSettlement" s SET "appliedAmount"=v."appliedAmount", "sourceAmount"=v."sourceAmount",
        "sourceExchangeRate"=v."sourceExchangeRate", "targetExchangeRate"=v."targetExchangeRate", "fxGainLossAmount"=0, "appliedDate"=${postingDate}::date, "updatedBy"=${userId}
        FROM jsonb_to_recordset(${JSON.stringify(
          normalizedMemos
        )}::jsonb) AS v(id text,"appliedAmount" numeric,"sourceAmount" numeric,"sourceExchangeRate" numeric,"targetExchangeRate" numeric)
        WHERE s.id=v.id AND s."companyId"=${companyId} AND s."appliedViaPaymentId"=${paymentId}`.execute(
        trx
      );
    }
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: await getNextSequence(trx, "journalEntry", companyId),
        accountingPeriodId,
        description: `Payment ${payment.paymentId}`,
        postingDate,
        companyId,
        sourceType: "Payment",
        status: postingStatus,
        postedAt: timestamp,
        postedBy: userId,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const journalId = journal.id;
    if (journalLines.length) {
      const lines = await trx
        .insertInto("journalLine")
        .values(
          journalLines.map((line) => ({
            ...line,
            journalId: journal.id
          }))
        )
        .returning("id")
        .execute();
      // A reimbursement payout has no trade party to tag, and the document's
      // own journal (post-reimbursement) writes no party dimension either —
      // so the two stay symmetric rather than the payout carrying a
      // dimension the liability it clears never had.
      const dimensions = isReimbursement
        ? []
        : paymentDimensions(
            await loadPartyDimensions(trx, company.companyGroupId),
            kind,
            party
          );
      const values = dimensions.flatMap((dimension) =>
        lines.map((line) => ({
          journalLineId: line.id,
          ...dimension,
          companyId
        }))
      );
      if (values.length) {
        await trx.insertInto("journalLineDimension").values(values).execute();
      }
    }
    await trx
      .updateTable("payment")
      .set({
        status: "Posted",
        postingDate,
        postError: null,
        journalId,
        postedAt: timestamp,
        postedBy: userId,
        updatedAt: timestamp,
        updatedBy: userId
      })
      .where("id", "=", paymentId)
      .where("companyId", "=", companyId)
      .where("status", "in", paymentStatus.from("Posted", ["Draft"]))
      .execute();
    // The invoices owe less now: a request for the old balance must not
    // reach Ramp as a second bill.
    if (targetColumn === "targetPurchaseInvoiceId") {
      await fitPaymentRequestsToBalance(trx, {
        companyId,
        userId,
        paymentId,
        purchaseInvoiceIds: targetIds
      });
    }
    return { journalId };
  });
}
/** A payment's journal built again: its lines, each with the stand-in role
 *  its posting gives it, and the party dimensions every line carries. */
export type RebuiltPaymentJournal = {
  lines: PaymentJournalLineWithRole[];
  dimensions: { dimensionId: string; valueId: string }[];
};

/**
 * What the funding allocation left of the current cash, from the stored
 * settlements. `allocatePaymentFunding` starts the current payment at its
 * gross base and draws down, per application it funds, the carrying value
 * the application released (`sourceBaseAmount`), rounding at each step. The
 * settlement stores that value as its applied amount and realized FX:
 * `calculateSettlementFx` is `sourceBase − applied` for cash in and
 * `applied − sourceBase` for cash out. So this is the number the posting
 * passed as `newOnAccountBase`.
 */
export function storedOnAccountRemainder(
  payment: Pick<PaymentRow, "totalAmount" | "exchangeRate">,
  applications: PaymentApplication[],
  cashIn: boolean
): number {
  if (applications.some((application) => application.targetPaymentId)) return 0;
  let remaining = toBaseAmount(
    Number(payment.totalAmount),
    Number(payment.exchangeRate)
  );
  for (const application of applications) {
    if (application.sourcePaymentId) continue;
    const released = round(
      application.appliedAmount +
        (cashIn ? application.fxGainLossAmount : -application.fxGainLossAmount)
    );
    remaining = round(remaining - released);
  }
  return remaining;
}

/**
 * The journals of many payments of one company, built again in a fixed
 * number of reads.
 *
 * - `postingStatus` is the status the journal posts with. It decides the
 *   control account as the posting does (`paymentControlAccount`).
 * - `feeByPaymentId` is the processor fee each payment withheld
 *   (`readPaymentProcessorFees`).
 * - A target or funding source books to the control account of its line in
 *   a Provisional or Posted journal (the opening journal for a document open
 *   at the cutover), else to the control account, as the posting does.
 * - Payments are built in the order given. A payment that an earlier one in
 *   the list funds from on-account credit books that credit to the control
 *   account the earlier one was just built with, as its posting read it from
 *   the earlier payment's journal.
 */
export async function rebuildPaymentJournals(
  trx: Trx,
  payments: PaymentRow[],
  companyId: string,
  options: {
    postingStatus: AutomaticJournalStatus;
    feeByPaymentId: Map<string, PaymentJournalFeeInput>;
  }
): Promise<RebuiltPaymentJournal[]> {
  if (payments.length === 0) return [];
  const { postingStatus, feeByPaymentId } = options;
  const kinds = payments.map(paymentKind);
  const company = await trx
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  if (!company.companyGroupId) {
    throw new Error("Payment currency configuration is missing");
  }
  const companyGroupId = company.companyGroupId;
  const defaults = await trx
    .selectFrom("accountDefault")
    .selectAll()
    .where("companyId", "=", companyId)
    .executeTakeFirst();
  if (!defaults) {
    throw new Error("Accounting defaults are required before posting");
  }
  const partyOf = await readPaymentParties(trx, companyId, kinds);
  const accountClasses = await readPaymentAccountClasses(
    trx,
    companyGroupId,
    defaults
  );
  // A card account is a liability; every other payment account an asset.
  const cardAccountIds = new Set(
    (
      await trx
        .selectFrom("account")
        .select("id")
        .where("companyGroupId", "=", companyGroupId)
        .where("id", "in", [
          ...new Set(payments.map((payment) => payment.bankAccount))
        ])
        .where("class", "=", "Liability")
        .execute()
    ).map((account) => account.id)
  );

  const decimalsByCurrency = new Map(
    (
      await trx
        .selectFrom("currency")
        .select(["code", "decimalPlaces"])
        .where("companyGroupId", "=", companyGroupId)
        .where("code", "in", [
          ...new Set(payments.map((payment) => payment.currencyCode))
        ])
        .execute()
    ).map((currency) => [currency.code, currency.decimalPlaces])
  );

  const settlements = await trx
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("companyId", "=", companyId)
    .where(
      "paymentId",
      "in",
      payments.map((payment) => payment.id)
    )
    .orderBy("id")
    .execute();
  const settlementsByPayment = new Map<string, typeof settlements>();
  for (const row of settlements) {
    const list = settlementsByPayment.get(row.paymentId!) ?? [];
    list.push(row);
    settlementsByPayment.set(row.paymentId!, list);
  }

  const targetIds = [
    ...new Set(
      payments.flatMap((payment, index) =>
        (settlementsByPayment.get(payment.id) ?? []).flatMap((row) => {
          const target = row[kinds[index]!.targetColumn];
          return target ? [target] : [];
        })
      )
    )
  ];
  const sourceIds = [
    ...new Set(
      settlements.flatMap((row) =>
        row.sourcePaymentId ? [row.sourcePaymentId] : []
      )
    )
  ];
  const [targetLines, sourceLines] = await Promise.all([
    readTargetControlLines(trx, companyId, targetIds),
    readSourceControlLines(trx, companyId, sourceIds)
  ]);
  const activeSourceIds = new Set(sourceLines.map((line) => line.documentId));
  const exhaustedRefundSourceIds = [
    ...new Set(
      settlements.flatMap((row) =>
        row.targetPaymentId && !activeSourceIds.has(row.targetPaymentId)
          ? [row.targetPaymentId]
          : []
      )
    )
  ];
  if (exhaustedRefundSourceIds.length) {
    // A fully refunded deposit has no opening item at cutover. Rebuilding its
    // refund still needs the account of the source's superseded own journal.
    const historicalSourceLines = await trx
      .selectFrom("payment as source")
      .innerJoin("journal as journal", (join) =>
        join
          .onRef("journal.id", "=", "source.journalId")
          .onRef("journal.companyId", "=", "source.companyId")
      )
      .innerJoin("journalLine as line", (join) =>
        join
          .onRef("line.journalId", "=", "journal.id")
          .onRef("line.companyId", "=", "source.companyId")
          .onRef("line.documentId", "=", "source.id")
      )
      .select([
        "line.documentId",
        "line.accountId",
        "line.description",
        "line.accountDefaultRole"
      ])
      .where("source.companyId", "=", companyId)
      .where("source.id", "in", exhaustedRefundSourceIds)
      .where("line.documentType", "=", "Payment")
      .where("line.description", "in", [...DEPOSIT_DESCRIPTIONS])
      .where("journal.sourceType", "=", "Payment")
      .where("journal.status", "=", "Superseded")
      .execute();
    sourceLines.push(...historicalSourceLines);
  }
  // The on-account and deposit lines of the payments built here, for the
  // later payments they fund.
  const builtSourceLines: SourceControlLine[] = [];

  const dimensions = kinds.some((kind) => !kind.isReimbursement)
    ? await loadPartyDimensions(trx, companyGroupId)
    : [];

  return payments.map((payment, index) => {
    const kind = kinds[index]!;
    const party = partyOf(kind);
    const rows = settlementsByPayment.get(payment.id) ?? [];
    const ownTargets = new Set(rows.map((row) => row[kind.targetColumn]));
    const ownSources = new Set(rows.map((row) => row.sourcePaymentId));
    const applications: PaymentApplication[] = rows.map((row) => ({
      targetPaymentId: row.targetPaymentId,
      targetSalesInvoiceId: row.targetSalesInvoiceId,
      targetPurchaseInvoiceId: row.targetPurchaseInvoiceId,
      targetMemoId: row.targetMemoId,
      targetReimbursementId: row.targetReimbursementId,
      sourcePaymentId: row.sourcePaymentId,
      sourceAmount: principal(row.sourceAmount, row.id),
      sourceExchangeRate: Number(row.sourceExchangeRate),
      targetExchangeRate: Number(row.targetExchangeRate),
      appliedAmount: Number(row.appliedAmount),
      discountAmount: Number(row.discountAmount),
      writeOffAmount: Number(row.writeOffAmount),
      fxGainLossAmount: Number(row.fxGainLossAmount)
    }));

    const currencyDecimals = decimalsByCurrency.get(payment.currencyCode);
    if (currencyDecimals === undefined) {
      // A run builds many payments: the refusal names the currency to add.
      throw new Error(
        `Payment currency ${payment.currencyCode} decimal places are not configured`
      );
    }
    const { lines } = assemblePaymentJournal({
      bankAccountClass: cardAccountIds.has(payment.bankAccount)
        ? "Liability"
        : "Asset",
      payment,
      kind,
      companyId,
      defaults,
      control: paymentControlAccount(kind, party, defaults, postingStatus),
      accountClasses,
      targets: foldTargetControls(
        kind,
        targetLines.filter((line) => ownTargets.has(line.documentId))
      ),
      sources: foldSourceControls(
        kind,
        [...sourceLines, ...builtSourceLines].filter((line) =>
          ownSources.has(line.documentId)
        )
      ),
      applications,
      newOnAccountBase: storedOnAccountRemainder(
        payment,
        applications,
        kind.cashIn
      ),
      currencyDecimals,
      fee: feeByPaymentId.get(payment.id),
      legacyCustomerDepositRefund:
        payment.status !== "Draft" &&
        kind.isAR &&
        kind.isDeposit &&
        !kind.cashIn &&
        applications.every((application) => !application.targetPaymentId),
      journalLineReference: nanoid()
    });
    assertNoMigrationClearing(lines, defaults.migrationClearingAccount);

    for (const line of lines) {
      if (kind.sourceDescriptions.includes(line.description)) {
        builtSourceLines.push({
          documentId: payment.id,
          accountId: line.accountId,
          description: line.description,
          accountDefaultRole: line.accountDefaultRole
        });
      }
    }

    return {
      lines,
      dimensions: paymentDimensions(dimensions, kind, party)
    };
  });
}

/**
 * The journal of a payment dated before the cutover, built again for its
 * void. The processor fee comes from the payment's integration mapping
 * (`readPaymentProcessorFees`); a payment with no mapping row has its fee
 * read off its own journal (`postedProcessorFee`).
 */
export async function rebuildPaymentJournal(
  trx: Trx,
  payment: PaymentRow,
  companyId: string,
  postingStatus: AutomaticJournalStatus
): Promise<RebuiltPaymentJournal> {
  const { fees, mapped } = await readPaymentProcessorFees(trx, companyId, [
    payment
  ]);
  const fee =
    fees.get(payment.id) ??
    (mapped.has(payment.id)
      ? undefined
      : await postedProcessorFee(trx, payment, companyId));
  const [rebuilt] = await rebuildPaymentJournals(trx, [payment], companyId, {
    postingStatus,
    feeByPaymentId: new Map(fee ? [[payment.id, fee]] : [])
  });
  return rebuilt!;
}

/** Every description `buildPaymentJournal` writes, except the processor fee's. */
const PAYMENT_BUILDER_DESCRIPTIONS = new Set([
  "Bank / Cash",
  "Accounts Receivable",
  "Accounts Payable",
  "Employee Reimbursements Payable",
  "Customer Payment Discount",
  "Supplier Payment Discount",
  "Bad Debt Expense",
  "Vendor Write-Off Income",
  "Accounts Receivable (credit applied)",
  "Accounts Payable (credit applied)",
  "Realized FX Gain",
  "Realized FX Loss",
  "Rounding",
  onAccountCreditDescription(true),
  onAccountCreditDescription(false),
  CUSTOMER_DEPOSIT_DESCRIPTION,
  CUSTOMER_DEPOSIT_APPLIED_DESCRIPTION,
  SUPPLIER_PREPAYMENT_DESCRIPTION,
  SUPPLIER_PREPAYMENT_APPLIED_DESCRIPTION
]);

/**
 * The processor fee of a payment with no integration mapping, read off the
 * payment's own journal: the bank line is short of the gross cash by the
 * fee, and the fee line is the one line the builder does not describe. A
 * payment with no journal has no fee here.
 */
async function postedProcessorFee(
  trx: Trx,
  payment: PaymentRow,
  companyId: string
): Promise<PaymentJournalFeeInput | undefined> {
  if (!payment.journalId) return undefined;
  const grossBase = toBaseAmount(
    Number(payment.totalAmount),
    Number(payment.exchangeRate)
  );
  const lines = await trx
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("companyId", "=", companyId)
    .where("journalId", "=", payment.journalId)
    .where("documentType", "=", "Payment")
    .where("documentId", "=", payment.id)
    .execute();
  const bank = lines.find((line) => line.description === "Bank / Cash");
  if (!bank) return undefined;
  const feeBase = round(grossBase - Math.abs(Number(bank.amount)));
  if (Math.abs(feeBase) <= EPSILON) return undefined;
  const fees = lines.filter(
    (line) => !PAYMENT_BUILDER_DESCRIPTIONS.has(line.description ?? "")
  );
  if (
    fees.length !== 1 ||
    !fees[0]!.accountId ||
    !equals(Math.abs(Number(fees[0]!.amount)), feeBase)
  ) {
    throw new Error(
      "The payment's processor fee cannot be read from its journal"
    );
  }
  return {
    // The builder converts the fee at the payment's rate; this is its inverse.
    amount: round(feeBase * Number(payment.exchangeRate)),
    accountId: fees[0]!.accountId,
    description: fees[0]!.description ?? undefined
  };
}
export const postPaymentInput = z.object({
  type: z.enum(["post", "void"]).default("post"),
  paymentId: z.string(),
  // A void's posting date, YYYY-MM-DD: on or after the payment posted, not
  // after today, on or after the cutover; a past date needs Edit on Journal
  // Entries. Left out, the void posts today. A post takes its payment date.
  postingDate: z.iso.date().optional(),
  // A fee withheld by a payment processor before the cash reached the bank
  // (e.g. Stripe Connect's per-charge commission). The caller resolves the
  // account (an integration override or the company's service-charge
  // default) — this operation stays payment-processor-agnostic.
  fee: z
    .object({
      amount: z.number().positive(),
      accountId: z.string(),
      description: z.string().optional()
    })
    .optional()
});

export const postPaymentPermission = Permissions.Invoicing.Payments
  .Edit satisfies PermissionRule<z.output<typeof postPaymentInput>>;

/** Posts or voids a payment: settlements, funding and its journal, atomically. */
export async function postPayment(
  ctx: ServiceContext,
  raw: z.input<typeof postPaymentInput>
) {
  const { type, paymentId, fee, postingDate } = postPaymentInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  if (postingDate && type === "post") {
    throw new ValidationError({
      message:
        "A payment posts on its payment date. Change the payment date instead."
    });
  }
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();
  // Checked again under the cutover's lock in the transaction.
  const cutoverDate = postingDate
    ? await readAccountingCutoverDate(db, companyId)
    : null;
  const voidDate = await pastInvoicePostingDate(ctx, db, {
    requested: postingDate,
    today,
    postingStatus: postingStatusFor(cutoverDate),
    cutoverDate,
    notEnabledMessage:
      "Accounting is not enabled. A void reverses the payment on its own date."
  });

  try {
    const result = await postPaymentTransaction(db, {
      type,
      paymentId,
      companyId,
      userId,
      today,
      voidDate: voidDate ?? undefined,
      fee
    });
    return { success: true, ...result };
  } catch (error) {
    // The transaction rolled back, so the reason is kept on the Draft outside
    // it, for the payment page to show until a post succeeds.
    if (type === "post") {
      await db
        .updateTable("payment")
        .set({
          postError:
            error instanceof Error ? error.message : "The payment did not post"
        })
        .where("id", "=", paymentId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Draft")
        .execute();
    }
    throw error;
  }
}
type Enums = Database["public"]["Enums"];

export type LeaseStatus = Enums["leaseStatus"];

export type LeaseAccount = { id: string; name: string; class: AccountClass };

type LeaseAccountRole = "liability" | "operating" | "variable";

/** A payment row, with what posting reads of its asset (`leaseLine`). */
export type LeasePostingPayment = {
  leaseId: string;
  amount: number;
  /** The invoice line that bills the row; null while it is Pending. */
  purchaseInvoiceLineId: string | null;
  /** The asset's description. */
  description: string;
  /** Null until the lease is activated. */
  lesseeClassification: Enums["lesseeClassification"] | null;
};

export type LeasePostingFacts = {
  leases: Map<string, { status: LeaseStatus }>;
  payments: Map<string, LeasePostingPayment>;
  accounts: Map<LeaseAccountRole, LeaseAccount>;
};

export type LeaseAccountDefaults = Pick<
  Tables["accountDefault"]["Row"],
  | "leaseLiabilityAccount"
  | "operatingLeaseExpenseAccount"
  | "variableLeaseExpenseAccount"
>;

export type LeaseInvoiceLine = Pick<
  Tables["purchaseInvoiceLine"]["Row"],
  "id" | "leaseId" | "leasePaymentId" | "projectId"
>;

/** Kept under Postgres' bind-parameter limit for a long legacy backfill. */
const IDS_PER_STATEMENT = 1000;

function unique(ids: (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

/** Reads the leases, payment rows and lease accounts the lines name. */
export async function loadLeasePostingFacts(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    defaults: LeaseAccountDefaults;
    lines: Pick<LeaseInvoiceLine, "leaseId" | "leasePaymentId">[];
  }
): Promise<LeasePostingFacts> {
  const { companyId, companyGroupId, defaults, lines } = args;
  const facts: LeasePostingFacts = {
    leases: new Map(),
    payments: new Map(),
    accounts: new Map()
  };
  if (lines.length === 0) return facts;

  for (const ids of chunkArray(
    unique(lines.map((line) => line.leaseId)),
    IDS_PER_STATEMENT
  )) {
    const leases = await db
      .selectFrom("lease")
      .select(["id", "status"])
      .where("companyId", "=", companyId)
      .where("id", "in", ids)
      .execute();
    for (const lease of leases) {
      facts.leases.set(lease.id, { status: lease.status });
    }
  }

  for (const ids of chunkArray(
    unique(lines.map((line) => line.leasePaymentId)),
    IDS_PER_STATEMENT
  )) {
    const payments = await db
      .selectFrom("leasePayment as p")
      .innerJoin("leaseLine as l", (join) =>
        join
          .onRef("l.id", "=", "p.leaseLineId")
          .onRef("l.companyId", "=", "p.companyId")
      )
      .select([
        "p.id",
        "p.leaseId",
        "p.amount",
        "p.purchaseInvoiceLineId",
        "l.description",
        "l.lesseeClassification"
      ])
      .where("p.companyId", "=", companyId)
      .where("p.id", "in", ids)
      .execute();
    for (const { id, ...payment } of payments) {
      facts.payments.set(id, { ...payment, amount: Number(payment.amount) });
    }
  }

  const roles: [LeaseAccountRole, string | null][] = [
    ["liability", defaults.leaseLiabilityAccount],
    ["operating", defaults.operatingLeaseExpenseAccount],
    ["variable", defaults.variableLeaseExpenseAccount]
  ];
  const accountIds = unique(roles.map(([, id]) => id));
  const accounts =
    accountIds.length > 0
      ? await db
          .selectFrom("account")
          .select(["id", "name", "class"])
          .where("companyGroupId", "=", companyGroupId)
          .where("id", "in", accountIds)
          .execute()
      : [];
  for (const [role, id] of roles) {
    const account = accounts.find((row) => row.id === id);
    if (account?.class) {
      facts.accounts.set(role, {
        id: account.id,
        name: account.name,
        class: account.class
      });
    }
  }
  return facts;
}

const MISSING_ACCOUNTS =
  "Set the lease (lessee) accounts in Accounting → Default Accounts";

/**
 * The accounts a Lease line debits, or an `ValidationError` when it cannot
 * be posted: no lease, a Draft or Cancelled lease, a project, a payment row of
 * another lease or billed by another invoice line, a lease not yet activated,
 * a capitalized payment whose amount differs from its row's, or a lease
 * account left unset.
 *
 * `account` takes the nominal amount; `extrasAccount`, set for a capitalized
 * payment only, takes the rest of the line's total (tax, shipping, freight).
 */
export function resolveLeasePostingLine(
  line: LeaseInvoiceLine,
  amounts: Pick<PurchasePostingAmounts, "nominalBaseCost" | "totalBaseCost">,
  facts: LeasePostingFacts
): {
  leaseId: string;
  account: LeaseAccount;
  extrasAccount: LeaseAccount | null;
} {
  const lease = line.leaseId ? facts.leases.get(line.leaseId) : undefined;
  if (!line.leaseId || !lease) {
    throw new ValidationError({
      message: `Lease invoice line ${line.id} has no lease selected`
    });
  }
  if (lease.status === "Draft") {
    throw new ValidationError({
      message: "Activate the lease before invoicing it"
    });
  }
  if (!isBillableLeaseStatus(lease.status)) {
    throw new ValidationError({
      message: "The lease is cancelled; remove its line from this invoice"
    });
  }
  if (line.projectId) {
    throw new ValidationError({
      message: "A lease line cannot be charged to a project"
    });
  }

  const payment = line.leasePaymentId
    ? facts.payments.get(line.leasePaymentId)
    : undefined;
  if (line.leasePaymentId && (!payment || payment.leaseId !== line.leaseId)) {
    throw new ValidationError({
      message: `Lease invoice line ${line.id} names a payment of another lease`
    });
  }
  // The row is billed by the line its drafting stamped on it. Another line
  // naming it would settle the same payment twice.
  if (payment && payment.purchaseInvoiceLineId !== line.id) {
    throw new ValidationError({
      message: `The ${payment.description} payment is billed by another invoice line; remove this line from the invoice`
    });
  }
  if (payment && !payment.lesseeClassification) {
    throw new ValidationError({
      message: "Activate the lease before invoicing it"
    });
  }

  const role: LeaseAccountRole = !payment
    ? "variable"
    : payment.lesseeClassification === "Short-Term"
      ? "operating"
      : "liability";
  // A capitalized payment settles exactly what the schedule took out of the
  // liability; another amount would leave the liability off. A different
  // price is a Modify of the lease. Compared in base, as the liability is.
  if (
    payment &&
    role === "liability" &&
    !equals(amounts.nominalBaseCost, payment.amount)
  ) {
    throw new ValidationError({
      message: `The ${payment.description} line must be ${payment.amount}, its payment's amount; modify the lease to change a payment`
    });
  }

  const account = facts.accounts.get(role);
  if (!account) throw new ValidationError({ message: MISSING_ACCOUNTS });
  if (role !== "liability") {
    return { leaseId: line.leaseId, account, extrasAccount: null };
  }
  const extrasAccount = facts.accounts.get("operating") ?? null;
  if (
    !extrasAccount &&
    !equals(amounts.totalBaseCost, amounts.nominalBaseCost)
  ) {
    throw new ValidationError({ message: MISSING_ACCOUNTS });
  }
  return { leaseId: line.leaseId, account, extrasAccount };
}
type JournalLineInsert = Database["public"]["Tables"]["journalLine"]["Insert"];

/** The posting's threshold for a variance worth a line. */
const VARIANCE_THRESHOLD = 0.005;

/** One line before it has a journal, and its dimension values by entity
 *  type, in the order the posting writes them. A null value writes none. */
export type PurchaseInvoiceJournalLine = Omit<
  JournalLineInsert,
  "journalId" | "companyId" | "createdBy"
> & {
  dimensions: JournalLineDimensionValues;
};

export type PurchaseInvoiceAccountDefaults = Pick<
  Database["public"]["Tables"]["accountDefault"]["Row"],
  | "goodsReceivedNotInvoicedAccount"
  | "purchaseVarianceAccount"
  | "indirectCostAccount"
  | "workInProgressAccount"
  | "rawMaterialsAccount"
  | "finishedGoodsAccount"
  | "taxPaidAccount"
  | "reverseChargeSalesTaxPayableAccount"
>;

/** What the journal reads of a line's item. */
export type PurchaseInvoiceItem = {
  itemId: string | null;
  /** Null when the item has no row: the line posts as Inventory. */
  itemTrackingType: Enums["itemTrackingType"] | null;
  replenishmentSystem: Enums["itemReplenishmentSystem"] | null;
  itemPostingGroupId: string | null;
  /** Null when the item has no cost record. The journal refuses it only
   *  when it must know whether the variance writes up receipt layers. */
  costingMethod: Enums["itemCostingMethod"] | null;
};

/**
 * How the variance of the received units splits between inventory and
 * purchase variance.
 * - `receiptLayers`: the receipt cost layers of the PO line's item, in FIFO
 *   order. Their unconsumed units take their share into inventory. With no
 *   layer (goods received before receipts wrote layers), the item's on-hand
 *   quantity measures the units still in stock.
 * - `storedWriteUp`: the write-up of the item's layers the posting stored for
 *   this invoice, shared across the invoice's lines of the item in
 *   proportion to their variance.
 */
export type VarianceCoverage =
  | { receiptLayers: ReceiptLayerLike[]; onHandQuantity: number }
  | { storedWriteUp: number };

/** A PO line, as it stood before this invoice. Quantities in inventory
 *  units. */
export type InvoicedPurchaseOrderLine = {
  purchaseOrderLineId: string;
  quantityReceived: number;
  /** What the invoices before this one invoiced. */
  quantityInvoiced: number;
  /** The receipts, in the order they were posted. `postingDate` is read
   *  only by the past-date rule (`loadPurchaseDateLines`). */
  receiptGroups: { quantity: number; cost: number; postingDate?: string }[];
  /** A PO line for a job operation (outside processing). */
  isOutsideProcessing: boolean;
  processId: string | null;
  coverage: VarianceCoverage;
  /** A PO line made for a planning group (Projects Phase 3). */
  planningGroupId?: string | null;
};

type LineBase = {
  id: string;
  invoiceLineType: Enums["payableLineType"];
  locationId: string | null;
  amounts: Pick<
    PurchasePostingAmounts,
    | "inventoryQuantity"
    | "nominalBaseCost"
    | "totalBaseCost"
    | "inventoryUnitCost"
    | "payableBaseCost"
    | "payableUnitCost"
    | "selfAssessedTaxBase"
    | "taxLegs"
  >;
};

export type PurchaseInvoicePostingLine = LineBase &
  (
    | {
        /** An item line with no PO: the invoice receives the goods. */
        kind: "direct";
        item: PurchaseInvoiceItem;
        /** The invoice posts the receipt (an item ledger row) with it. */
        receivedWithInvoice: boolean;
      }
    | {
        kind: "ordered";
        item: PurchaseInvoiceItem;
        purchaseOrderLine: InvoicedPurchaseOrderLine;
      }
    | {
        kind: "fixedAsset";
        purchaseOrderLineId: string | null;
        purchaseOrderLineLocationId: string | null;
        assetLocationId: string | null;
        fixedAssetClassId: string | null;
        /** The receipt cost when a receipt brought the asset in, else the
         *  account of the asset's class, which the invoice debits. */
        acquisition: { receiptCost: number } | { assetAccountId: string };
      }
    | {
        kind: "glAccount";
        purchaseOrderLineId: string | null;
        /** The debit is signed by its class, so a balance sheet account (an
         *  Equity draw, a Liability paid down) balances. An account with no
         *  class posts as an expense, as every G/L line once did. */
        account: { id: string; name: string; class: AccountClass | null };
        costCenterId: string | null;
        projectId: string | null;
        projectElementId?: string | null;
      }
    | {
        /** A lessee lease's line, its accounts from `resolveLeasePostingLine`.
         *  Never a project or cost center cost. */
        kind: "lease";
        leaseId: string;
        /** Takes the nominal amount, and the whole total when there is no
         *  `extrasAccount`. */
        account: LeaseAccount;
        /** A capitalized payment's: takes the total less the nominal amount
         *  (tax, line shipping, the share of header freight), so the lease
         *  liability is debited by exactly what the schedule took out of it. */
        extrasAccount: LeaseAccount | null;
      }
  );

export type BuildPurchaseInvoicePostingLinesInput = {
  invoice: {
    id: string;
    supplierId: string | null;
    supplierReference: string | null;
  };
  supplierTypeId: string | null;
  accounts: PurchaseInvoiceAccountDefaults;
  /** Payables, or Intercompany Payables for a sister company's invoice. */
  payables: {
    accountId: string;
    accountDefaultRole: OptionalDefaultRole | null;
  };
  /** The invoice's lines in order, comments left out. */
  lines: PurchaseInvoicePostingLine[];
  /**
   * The class of each tax account a line can post to (Tax Paid defaults and
   * components, the reverse charge account). A company may keep one VAT
   * control account for both directions, so Tax Paid is not always an asset;
   * the legs are signed by the real class. An account
   * missing here is taken as its usual class (Tax Paid an asset, reverse
   * charge a liability).
   */
  taxAccountClasses?: ReadonlyMap<string, string>;
  /** The project charges of the invoice's lines (`loadInvoiceProjectCharges`).
   *  Absent: no line is charged to a project. */
  projectCharges?: InvoiceProjectCharges | null;
};

/** One projectLedger row the posting writes once the journal line ids exist:
 *  `journalLineIndex` is the index of its line in `lines`. */
export type PurchaseInvoiceProjectDraft = {
  invoiceLineId: string;
  projectId: string;
  projectElementId: string | null;
  costType: "Purchased Service" | "Other Direct" | "Material Variance";
  itemId: string | null;
  quantity: number;
  amount: number;
  journalLineIndex: number | null;
  fixedAssetId: string | null;
  postCapitalization: boolean;
  unallowable: boolean;
};

/** The units a line cleared from GR/IR and what their variance did. */
export type ReceivedVariance = {
  quantity: number;
  receiptCost: number;
  /** Invoice cost less receipt cost. */
  variance: number;
  /** The split of the variance, with the adjustment of each receipt layer. */
  allocation: VarianceAllocation;
  /** The units still on hand that get a new layer, when the PO line has no
   *  receipt layer. 0 otherwise. */
  selfHealQuantity: number;
};

export type PurchaseInvoicePosting = {
  lines: PurchaseInvoiceJournalLine[];
  /** By invoice line id: each PO item line that cleared received units, and
   *  each fixed asset line a receipt brought in. */
  receivedVariances: Map<string, ReceivedVariance>;
  /** The project ledger rows of the lines charged to a project. */
  projectDrafts: PurchaseInvoiceProjectDraft[];
};

/** A line of an item: `direct` with no PO, else `ordered`. */
export function isItemLineType(type: Enums["payableLineType"]): boolean {
  return ITEM_LINE_TYPES.has(type);
}

/** Does the variance of the line's received units write up receipt layers?
 *  Standard cost, outside processing and Non-Inventory lines have none. */
export function usesReceiptLayers(
  item: PurchaseInvoiceItem,
  isOutsideProcessing: boolean
): boolean {
  return (
    !isOutsideProcessing &&
    (item.itemTrackingType ?? "Inventory") !== "Non-Inventory" &&
    item.itemId !== null &&
    costingMethodOf(item) !== "Standard"
  );
}

function costingMethodOf(item: PurchaseInvoiceItem) {
  if (!item.costingMethod) {
    throw new ValidationError({
      message: `Item ${item.itemId} on a purchase invoice has no cost record, so its invoice cannot be journaled.`
    });
  }
  return item.costingMethod;
}

type Clearing = {
  quantity: number;
  receiptCost: number;
  invoiceCost: number;
  variance: number;
  /** The latest posting date of the receipts cleared, when they carry one. */
  receivedOn: string | null;
  usesLayers: boolean;
};

/** The received units no earlier invoice cleared, costed at their receipts:
 *  skip the units invoiced before, cost the next ones. */
function clearReceipts(
  amounts: Pick<
    PurchasePostingAmounts,
    "inventoryQuantity" | "inventoryUnitCost"
  >,
  purchaseOrderLine: Pick<
    InvoicedPurchaseOrderLine,
    "quantityReceived" | "quantityInvoiced" | "receiptGroups"
  >
): Omit<Clearing, "usesLayers"> | null {
  const { quantityReceived, quantityInvoiced } = purchaseOrderLine;
  const quantity = Math.max(
    0,
    Math.min(amounts.inventoryQuantity, quantityReceived - quantityInvoiced)
  );
  if (quantity <= 0) return null;

  const alreadyCleared =
    quantityReceived > quantityInvoiced ? quantityInvoiced : 0;
  let receiptCost = 0;
  let counted = 0;
  let cleared = 0;
  let receivedOn: string | null = null;
  for (const group of purchaseOrderLine.receiptGroups) {
    if (!group.quantity) continue;
    const unitCost = group.cost / group.quantity;
    const available =
      alreadyCleared > counted
        ? group.quantity + counted - alreadyCleared
        : group.quantity;
    const taken = Math.max(0, Math.min(available, quantity - cleared));
    receiptCost += taken * unitCost;
    counted += group.quantity;
    cleared += taken;
    if (
      taken > 0 &&
      group.postingDate &&
      (!receivedOn || group.postingDate > receivedOn)
    ) {
      receivedOn = group.postingDate;
    }
  }
  const invoiceCost = quantity * amounts.inventoryUnitCost;
  return {
    quantity,
    receiptCost,
    invoiceCost,
    variance: invoiceCost - receiptCost,
    receivedOn
  };
}

function allocate(
  clearing: Clearing,
  coverage: VarianceCoverage,
  itemVariance: number
): { allocation: VarianceAllocation; selfHealQuantity: number } {
  const { quantity, variance } = clearing;
  const significant = Math.abs(variance) > VARIANCE_THRESHOLD;
  if (!clearing.usesLayers || !significant) {
    return {
      allocation: {
        inventoryShare: 0,
        ppvShare: significant ? variance : 0,
        perLayer: []
      },
      selfHealQuantity: 0
    };
  }
  if ("storedWriteUp" in coverage) {
    const inventoryShare =
      coverage.storedWriteUp && Math.abs(itemVariance) > EPSILON
        ? coverage.storedWriteUp * (variance / itemVariance)
        : 0;
    return {
      allocation: {
        inventoryShare,
        ppvShare: variance - inventoryShare,
        perLayer: []
      },
      selfHealQuantity: 0
    };
  }
  if (coverage.receiptLayers.length > 0) {
    return {
      allocation: allocateVarianceAcrossLayers(
        coverage.receiptLayers,
        quantity,
        variance
      ),
      selfHealQuantity: 0
    };
  }
  // Goods received before receipts wrote layers: the units still on hand
  // take their share into a new layer, the write-up baked into it.
  const covered = Math.min(Math.max(0, coverage.onHandQuantity), quantity);
  const allocation = allocateVarianceAcrossLayers(
    [{ id: "legacy-self-heal", quantity, remainingQuantity: covered }],
    quantity,
    variance
  );
  return {
    allocation: { ...allocation, perLayer: [] },
    selfHealQuantity: covered
  };
}

/**
 * An Average item's coverage: its receipt layers are never drawn down, so
 * they cannot say what is still in stock. The item's on-hand does, and the
 * layers only carry the write-up — capped, oldest first, at the on-hand the
 * invoice's earlier lines of the item have not already taken.
 */
function averageCoverage(
  coverage: Extract<VarianceCoverage, { receiptLayers: unknown }>,
  onHand: number
): Extract<VarianceCoverage, { receiptLayers: unknown }> {
  let left = Math.max(0, onHand);
  return {
    receiptLayers: coverage.receiptLayers.map((layer) => {
      const remainingQuantity = Math.min(
        Math.max(layer.remainingQuantity, 0),
        left
      );
      left -= remainingQuantity;
      return { ...layer, remainingQuantity };
    }),
    onHandQuantity: Math.max(0, onHand)
  };
}

export function buildPurchaseInvoicePostingLines(
  input: BuildPurchaseInvoicePostingLinesInput
): PurchaseInvoicePosting {
  const { invoice, accounts, payables, supplierTypeId } = input;
  const projectCharges = input.projectCharges ?? null;
  const projectDrafts: PurchaseInvoiceProjectDraft[] = [];
  // An Average item's on-hand still free to take a write-up, per item.
  const averageOnHandLeft = new Map<string, number>();

  const clearings = new Map<string, Clearing>();
  // The variance of the lines that share a stored write-up, per item.
  const writeUpVarianceByItem = new Map<string, number>();
  for (const line of input.lines) {
    if (line.kind !== "ordered") continue;
    const cleared = clearReceipts(line.amounts, line.purchaseOrderLine);
    if (!cleared) continue;
    const clearing: Clearing = {
      ...cleared,
      usesLayers: usesReceiptLayers(
        line.item,
        line.purchaseOrderLine.isOutsideProcessing
      )
    };
    // A line its receipt charged to a project has no layers: its whole
    // variance goes to the account the receipt debited.
    if (
      projectCharges?.chargedAtReceipt(
        line.purchaseOrderLine.purchaseOrderLineId
      )
    ) {
      clearing.usesLayers = false;
    }
    clearings.set(line.id, clearing);
    const itemId = line.item.itemId;
    if (
      itemId &&
      clearing.usesLayers &&
      Math.abs(clearing.variance) > VARIANCE_THRESHOLD &&
      "storedWriteUp" in line.purchaseOrderLine.coverage
    ) {
      writeUpVarianceByItem.set(
        itemId,
        (writeUpVarianceByItem.get(itemId) ?? 0) + clearing.variance
      );
    }
  }

  const lines: PurchaseInvoiceJournalLine[] = [];
  const receivedVariances = new Map<string, ReceivedVariance>();

  type Dimensions = {
    supplierTypeId: string | null;
    itemPostingGroupId: string | null;
    itemId: string | null;
    locationId: string | null;
    costCenterId: string | null;
    projectId: string | null;
    projectElementId?: string | null;
    processId: string | null;
    fixedAssetClassId: string | null;
  };
  type Line = Omit<
    PurchaseInvoiceJournalLine,
    "dimensions" | "documentType" | "documentId" | "externalDocumentId"
  >;
  const push = (line: Line, meta: Dimensions) =>
    lines.push({
      ...line,
      documentType: "Invoice",
      documentId: invoice.id,
      externalDocumentId: invoice.supplierReference,
      dimensions: {
        SupplierType: meta.supplierTypeId,
        ItemPostingGroup: meta.itemPostingGroupId,
        Item: meta.itemId,
        Supplier: invoice.supplierId,
        Location: meta.locationId,
        CostCenter: meta.costCenterId,
        Project: meta.projectId,
        ProjectElement: meta.projectElementId ?? null,
        Process: meta.processId,
        FixedAssetClass: meta.fixedAssetClassId
      }
    });
  const payable = (
    amount: number,
    quantity: number,
    keys: {
      journalLineReference: string;
      documentLineReference?: string | null;
      accrual?: boolean;
    }
  ): Line => ({
    accountId: payables.accountId,
    accountDefaultRole: payables.accountDefaultRole,
    description: "Accounts Payable",
    amount: round(credit("liability", amount)),
    quantity: round(quantity),
    ...keys
  });

  for (const line of input.lines) {
    const {
      inventoryQuantity: quantity,
      totalBaseCost: total,
      payableBaseCost: payableTotal
    } = line.amounts;

    switch (line.kind) {
      case "direct": {
        const { item } = line;
        const trackingType = item.itemTrackingType ?? "Inventory";
        let debitAccount: string;
        let debitDescription: string;
        // A Non-Inventory line charged to a non-Statistical project debits
        // the project account.
        const directProjectCharge =
          trackingType === "Non-Inventory"
            ? (projectCharges?.forLine(line.id) ?? null)
            : null;
        if (trackingType === "Inventory" && line.receivedWithInvoice) {
          const inventory = resolveInventoryAccount(
            item.replenishmentSystem,
            accounts
          );
          debitAccount = inventory.account;
          debitDescription = inventory.description;
        } else if (directProjectCharge) {
          debitAccount = directProjectCharge.accountId;
          debitDescription = "Project Account";
        } else if (trackingType === "Non-Inventory") {
          debitAccount = accounts.indirectCostAccount;
          debitDescription = "Indirect Cost Account";
        } else {
          debitAccount = accounts.workInProgressAccount;
          debitDescription = "WIP Account";
        }
        const journalLineReference = nanoid();
        const meta: Dimensions = {
          supplierTypeId,
          itemPostingGroupId: item.itemPostingGroupId,
          itemId: item.itemId,
          locationId: line.locationId,
          costCenterId: null,
          projectId: null,
          processId: null,
          fixedAssetClassId: null
        };
        if (directProjectCharge) {
          projectDrafts.push({
            invoiceLineId: line.id,
            projectId: directProjectCharge.projectId,
            projectElementId: directProjectCharge.projectElementId,
            fixedAssetId: directProjectCharge.fixedAssetId,
            postCapitalization: directProjectCharge.postCapitalization,
            unallowable: directProjectCharge.unallowable,
            costType:
              line.invoiceLineType === "Service"
                ? "Purchased Service"
                : "Other Direct",
            itemId: item.itemId,
            quantity,
            amount: total,
            journalLineIndex: lines.length
          });
        }
        push(
          {
            accountId: debitAccount,
            description: debitDescription,
            amount: round(debit("asset", total)),
            quantity: round(quantity),
            journalLineReference
          },
          directProjectCharge
            ? {
                ...meta,
                projectId: directProjectCharge.projectId,
                projectElementId: directProjectCharge.projectElementId
              }
            : meta
        );
        push(payable(payableTotal, quantity, { journalLineReference }), meta);
        break;
      }

      case "ordered": {
        const { item, purchaseOrderLine } = line;
        const documentLineReference = journalReference.to.purchaseInvoice(
          purchaseOrderLine.purchaseOrderLineId
        );
        const meta: Dimensions = {
          supplierTypeId,
          itemPostingGroupId: item.itemPostingGroupId,
          itemId: item.itemId,
          locationId: line.locationId,
          costCenterId: null,
          projectId: null,
          processId: purchaseOrderLine.processId,
          fixedAssetClassId: null
        };

        // Received units clear GR/IR at their receipt cost.
        const clearing = clearings.get(line.id);
        if (clearing) {
          const { coverage } = purchaseOrderLine;
          const averageItemId =
            item.costingMethod === "Average" && "receiptLayers" in coverage
              ? item.itemId
              : null;
          const onHandLeft =
            averageItemId && "receiptLayers" in coverage
              ? (averageOnHandLeft.get(averageItemId) ??
                coverage.onHandQuantity)
              : 0;
          const { allocation, selfHealQuantity } = allocate(
            clearing,
            averageItemId && "receiptLayers" in coverage
              ? averageCoverage(coverage, onHandLeft)
              : coverage,
            item.itemId ? (writeUpVarianceByItem.get(item.itemId) ?? 0) : 0
          );
          if (averageItemId) {
            const covered =
              selfHealQuantity +
              allocation.perLayer.reduce(
                (sum, entry) => sum + entry.appliedQuantity,
                0
              );
            averageOnHandLeft.set(
              averageItemId,
              Math.max(0, onHandLeft - covered)
            );
          }
          receivedVariances.set(line.id, {
            quantity: clearing.quantity,
            receiptCost: clearing.receiptCost,
            variance: clearing.variance,
            allocation,
            selfHealQuantity
          });
          const keys = {
            quantity: round(clearing.quantity),
            documentLineReference,
            journalLineReference: nanoid()
          };
          push(
            {
              accountId: accounts.goodsReceivedNotInvoicedAccount,
              description: "GR/IR Clearing",
              amount: round(debit("liability", clearing.receiptCost)),
              ...keys
            },
            meta
          );
          const receiptProjectCharge =
            projectCharges?.chargedAtReceipt(
              purchaseOrderLine.purchaseOrderLineId
            ) ?? null;
          // The on-hand share writes up inventory; the consumed share is
          // purchase variance.
          let inventoryVarianceLineIndex: number | null = null;
          if (Math.abs(allocation.inventoryShare) > VARIANCE_THRESHOLD) {
            inventoryVarianceLineIndex = lines.length;
            const inventory = resolveInventoryAccount(
              item.replenishmentSystem,
              accounts
            );
            push(
              {
                accountId: inventory.account,
                description: inventory.description,
                amount: round(debit("asset", allocation.inventoryShare)),
                ...keys
              },
              meta
            );
          }
          // A PO line made for a planning group (Projects Phase 3): the
          // consumed share of a member stripe's layer is that member's cost.
          // It posts to the member's project account with a Material Variance
          // row; the rest stays in PPV.
          let remainingPpvShare = allocation.ppvShare;
          if (purchaseOrderLine.planningGroupId && projectCharges) {
            const consumedByProject = new Map<
              string,
              { quantity: number; cost: number }
            >();
            for (const entry of allocation.consumed ?? []) {
              if (!entry.projectId) continue;
              const total = consumedByProject.get(entry.projectId) ?? {
                quantity: 0,
                cost: 0
              };
              consumedByProject.set(entry.projectId, {
                quantity: total.quantity + entry.quantity,
                cost: total.cost + entry.cost
              });
            }
            for (const [memberProjectId, share] of consumedByProject) {
              const amount = round(share.cost);
              if (Math.abs(amount) <= VARIANCE_THRESHOLD) continue;
              const memberCharge =
                projectCharges.stripeVarianceCharge(memberProjectId);
              if (!memberCharge) continue;
              projectDrafts.push({
                invoiceLineId: line.id,
                projectId: memberProjectId,
                projectElementId: null,
                fixedAssetId: memberCharge.fixedAssetId,
                postCapitalization: memberCharge.postCapitalization,
                unallowable: memberCharge.unallowable,
                costType: "Material Variance",
                itemId: item.itemId,
                quantity: share.quantity,
                amount,
                journalLineIndex: lines.length
              });
              push(
                {
                  accountId: memberCharge.accountId,
                  description: "Project Account (Price Variance)",
                  amount: round(debit("expense", amount)),
                  ...keys,
                  quantity: round(share.quantity)
                },
                { ...meta, projectId: memberProjectId, projectElementId: null }
              );
              remainingPpvShare -= amount;
            }
          }
          // Charge at receipt into project stock (Projects Phase 2a): the
          // receipt charged the project at receipt cost while the goods
          // entered its stock, so the project's ledger gets the price variance
          // too, on the line that carries it. Units still on hand carry it on
          // the inventory write-up; units already issued left inventory for
          // the project, so their share debits the project account, not PPV.
          const stockReceiptCharge = receiptProjectCharge
            ? null
            : (projectCharges?.stockChargedAtReceipt(
                purchaseOrderLine.purchaseOrderLineId
              ) ?? null);
          const consumedCharge = stockReceiptCharge?.consumedCharge ?? null;
          if (
            consumedCharge &&
            Math.abs(remainingPpvShare) > VARIANCE_THRESHOLD
          ) {
            projectDrafts.push({
              invoiceLineId: line.id,
              projectId: consumedCharge.projectId,
              projectElementId: consumedCharge.projectElementId,
              fixedAssetId: consumedCharge.fixedAssetId,
              postCapitalization: consumedCharge.postCapitalization,
              unallowable: consumedCharge.unallowable,
              costType: "Material Variance",
              itemId: item.itemId,
              quantity: clearing.quantity,
              amount: remainingPpvShare,
              journalLineIndex: lines.length
            });
            push(
              {
                accountId: consumedCharge.accountId,
                description: "Project Account (Price Variance)",
                amount: round(debit("expense", remainingPpvShare)),
                ...keys
              },
              {
                ...meta,
                projectId: consumedCharge.projectId,
                projectElementId: consumedCharge.projectElementId
              }
            );
            remainingPpvShare = 0;
          }
          let ppvLineIndex: number | null = null;
          if (Math.abs(remainingPpvShare) > VARIANCE_THRESHOLD) {
            ppvLineIndex = lines.length;
            if (receiptProjectCharge) {
              projectDrafts.push({
                invoiceLineId: line.id,
                projectId: receiptProjectCharge.projectId,
                projectElementId: receiptProjectCharge.projectElementId,
                fixedAssetId: receiptProjectCharge.fixedAssetId,
                postCapitalization: receiptProjectCharge.postCapitalization,
                unallowable: receiptProjectCharge.unallowable,
                costType: "Material Variance",
                itemId: item.itemId,
                quantity: clearing.quantity,
                amount: remainingPpvShare,
                journalLineIndex: ppvLineIndex
              });
            }
            push(
              {
                accountId:
                  receiptProjectCharge?.accountId ??
                  accounts.purchaseVarianceAccount,
                description: receiptProjectCharge
                  ? "Project Account (Price Variance)"
                  : "Purchase Price Variance",
                amount: round(debit("expense", remainingPpvShare)),
                ...keys
              },
              receiptProjectCharge
                ? {
                    ...meta,
                    projectId: receiptProjectCharge.projectId,
                    projectElementId: receiptProjectCharge.projectElementId
                  }
                : meta
            );
          }
          // What the lines above did not already give the project: the
          // inventory write-up, plus any consumed share left in PPV.
          const stockVariance = round(
            allocation.inventoryShare + remainingPpvShare
          );
          if (
            stockReceiptCharge &&
            Math.abs(stockVariance) > VARIANCE_THRESHOLD
          ) {
            projectDrafts.push({
              invoiceLineId: line.id,
              projectId: stockReceiptCharge.projectId,
              projectElementId: stockReceiptCharge.projectElementId,
              // Stock builds no asset until it is issued.
              fixedAssetId: null,
              postCapitalization: false,
              unallowable: stockReceiptCharge.unallowable,
              costType: "Material Variance",
              itemId: item.itemId,
              quantity: clearing.quantity,
              amount: stockVariance,
              journalLineIndex: inventoryVarianceLineIndex ?? ppvLineIndex
            });
          }
          push(
            payable(
              clearing.quantity * line.amounts.payableUnitCost,
              clearing.quantity,
              keys
            ),
            meta
          );
        }

        // Units not yet received accrue GR/IR. A service is never received,
        // so it expenses them to indirect cost.
        const quantityCleared = clearing?.quantity ?? 0;
        if (quantity > quantityCleared) {
          const quantityToAccrue = quantity - quantityCleared;
          const accrualCost = quantityToAccrue * line.amounts.inventoryUnitCost;
          const isService = line.invoiceLineType === "Service";
          // A service charged to a non-Statistical project debits the project
          // account instead of indirect cost.
          const serviceProjectCharge = isService
            ? (projectCharges?.forLine(line.id) ?? null)
            : null;
          const keys = {
            quantity: round(quantityToAccrue),
            documentLineReference,
            journalLineReference: nanoid()
          };
          if (serviceProjectCharge) {
            projectDrafts.push({
              invoiceLineId: line.id,
              projectId: serviceProjectCharge.projectId,
              projectElementId: serviceProjectCharge.projectElementId,
              fixedAssetId: serviceProjectCharge.fixedAssetId,
              postCapitalization: serviceProjectCharge.postCapitalization,
              unallowable: serviceProjectCharge.unallowable,
              costType: "Purchased Service",
              itemId: item.itemId,
              quantity: quantityToAccrue,
              amount: accrualCost,
              journalLineIndex: lines.length
            });
          }
          push(
            isService
              ? {
                  accountId:
                    serviceProjectCharge?.accountId ??
                    accounts.indirectCostAccount,
                  description: serviceProjectCharge
                    ? "Project Account"
                    : "Indirect Cost Account",
                  amount: round(debit("asset", accrualCost)),
                  ...keys
                }
              : {
                  accountId: accounts.goodsReceivedNotInvoicedAccount,
                  description: "GR/IR Clearing",
                  accrual: true,
                  amount: round(debit("liability", accrualCost)),
                  ...keys
                },
            serviceProjectCharge
              ? {
                  ...meta,
                  projectId: serviceProjectCharge.projectId,
                  projectElementId: serviceProjectCharge.projectElementId
                }
              : meta
          );
          push(
            payable(
              quantityToAccrue * line.amounts.payableUnitCost,
              quantityToAccrue,
              {
                ...keys,
                ...(isService ? {} : { accrual: true })
              }
            ),
            meta
          );
        }
        break;
      }

      case "fixedAsset": {
        const meta: Dimensions = {
          supplierTypeId,
          itemPostingGroupId: null,
          itemId: null,
          locationId:
            line.locationId ??
            line.purchaseOrderLineLocationId ??
            line.assetLocationId,
          costCenterId: null,
          projectId: null,
          processId: null,
          fixedAssetClassId: line.fixedAssetClassId
        };
        const keys = {
          quantity: round(quantity),
          documentLineReference: line.purchaseOrderLineId
            ? journalReference.to.purchaseInvoice(line.purchaseOrderLineId)
            : null,
          journalLineReference: nanoid()
        };
        if ("receiptCost" in line.acquisition) {
          // Received: clear GR/IR at the receipt cost.
          const { receiptCost } = line.acquisition;
          const variance = total - receiptCost;
          const significant = Math.abs(variance) > VARIANCE_THRESHOLD;
          receivedVariances.set(line.id, {
            quantity,
            receiptCost,
            variance,
            allocation: {
              inventoryShare: 0,
              ppvShare: significant ? variance : 0,
              perLayer: []
            },
            selfHealQuantity: 0
          });
          push(
            {
              accountId: accounts.goodsReceivedNotInvoicedAccount,
              description: "GR/IR Clearing",
              amount: round(debit("liability", receiptCost)),
              ...keys
            },
            meta
          );
          if (significant) {
            push(
              {
                accountId: accounts.purchaseVarianceAccount,
                description: "Purchase Price Variance",
                amount: round(debit("expense", variance)),
                ...keys
              },
              meta
            );
          }
        } else {
          push(
            {
              accountId: line.acquisition.assetAccountId,
              description: "Fixed Asset Acquisition",
              amount: round(debit("asset", total)),
              ...keys
            },
            meta
          );
        }
        push(payable(payableTotal, quantity, keys), meta);
        break;
      }

      case "glAccount": {
        // A non-Statistical project replaces the line's account.
        const glProjectCharge = projectCharges?.forLine(line.id) ?? null;
        const meta: Dimensions = {
          supplierTypeId: null,
          itemPostingGroupId: null,
          itemId: null,
          locationId: line.locationId,
          costCenterId: line.costCenterId,
          projectId: glProjectCharge?.projectId ?? line.projectId,
          projectElementId: glProjectCharge
            ? glProjectCharge.projectElementId
            : (line.projectElementId ?? null),
          processId: null,
          fixedAssetClassId: null
        };
        if (glProjectCharge) {
          projectDrafts.push({
            invoiceLineId: line.id,
            projectId: glProjectCharge.projectId,
            projectElementId: glProjectCharge.projectElementId,
            fixedAssetId: glProjectCharge.fixedAssetId,
            postCapitalization: glProjectCharge.postCapitalization,
            unallowable: glProjectCharge.unallowable,
            costType: "Other Direct",
            itemId: null,
            quantity,
            amount: total,
            journalLineIndex: lines.length
          });
        }
        const keys = {
          quantity: round(quantity),
          documentLineReference: line.purchaseOrderLineId
            ? journalReference.to.purchaseInvoice(line.purchaseOrderLineId)
            : null,
          journalLineReference: nanoid()
        };
        push(
          {
            accountId: glProjectCharge?.accountId ?? line.account.id,
            description: glProjectCharge
              ? "Project Account"
              : line.account.name,
            amount: round(
              debitSigned(
                glProjectCharge ? "Expense" : (line.account.class ?? "Expense"),
                total
              )
            ),
            ...keys
          },
          meta
        );
        push(payable(payableTotal, quantity, keys), meta);
        break;
      }

      case "lease": {
        const meta: Dimensions = {
          supplierTypeId: null,
          itemPostingGroupId: null,
          itemId: null,
          locationId: line.locationId,
          costCenterId: null,
          projectId: null,
          processId: null,
          fixedAssetClassId: null
        };
        const keys = {
          quantity: round(quantity),
          documentLineReference: null,
          journalLineReference: nanoid()
        };
        const extras = line.extrasAccount
          ? total - line.amounts.nominalBaseCost
          : 0;
        // Signed by the account's class: a debit to the Liability-class lease
        // liability stores a negative amount, to an expense a positive one.
        push(
          {
            accountId: line.account.id,
            description: line.account.name,
            amount: round(
              debit(accountTypeFromClass(line.account.class), total - extras)
            ),
            ...keys
          },
          meta
        );
        if (line.extrasAccount && !equals(extras, 0)) {
          push(
            {
              accountId: line.extrasAccount.id,
              description: line.extrasAccount.name,
              amount: round(
                debit(accountTypeFromClass(line.extrasAccount.class), extras)
              ),
              ...keys
            },
            meta
          );
        }
        push(payable(payableTotal, quantity, keys), meta);
        break;
      }
    }

    // Recoverable tax goes to Tax Paid (the component's account, else the
    // default); self-assessed tax is owed to the authority, not the supplier.
    const recoverable = line.amounts.taxLegs.filter(
      (leg) => !equals(leg.part.recoverableAmount, 0)
    );
    if (
      recoverable.length > 0 ||
      !equals(line.amounts.selfAssessedTaxBase, 0)
    ) {
      const taxMeta: Dimensions = {
        supplierTypeId,
        itemPostingGroupId: null,
        itemId: null,
        locationId: line.locationId,
        costCenterId: null,
        projectId: null,
        processId: null,
        fixedAssetClassId: null
      };
      const keys = {
        quantity: round(quantity),
        documentLineReference: null,
        journalLineReference: nanoid()
      };
      for (const leg of recoverable) {
        const accountId =
          leg.part.component.taxPaidAccountId ?? accounts.taxPaidAccount;
        if (!accountId) {
          throw new ValidationError({
            message:
              "Set the Tax Paid account default before posting recoverable tax"
          });
        }
        push(
          {
            accountId,
            description: TAX_PAID_POSTING_DESCRIPTION,
            amount: round(
              debit(
                accountTypeFromClass(
                  input.taxAccountClasses?.get(accountId) ?? "Asset"
                ),
                leg.part.recoverableAmount
              )
            ),
            ...keys
          },
          taxMeta
        );
      }
      if (!equals(line.amounts.selfAssessedTaxBase, 0)) {
        if (!accounts.reverseChargeSalesTaxPayableAccount) {
          throw new ValidationError({
            message:
              "Set the Reverse Charge Sales Tax account default before posting a reverse charge"
          });
        }
        push(
          {
            accountId: accounts.reverseChargeSalesTaxPayableAccount,
            description: REVERSE_CHARGE_TAX_POSTING_DESCRIPTION,
            amount: round(
              credit(
                accountTypeFromClass(
                  input.taxAccountClasses?.get(
                    accounts.reverseChargeSalesTaxPayableAccount
                  ) ?? "Liability"
                ),
                line.amounts.selfAssessedTaxBase
              )
            ),
            ...keys
          },
          taxMeta
        );
      }
    }
  }

  return { lines, receivedVariances, projectDrafts };
}
export type PurchasePostingLine = {
  id: string;
  invoiceLineType: string;
  quantity: number;
  conversionFactor: number | null;
  /** Generated company-base amount per purchase unit. */
  unitPrice: number | null;
  /** Generated company-base line freight and nonrecoverable tax. */
  shippingCost: number | null;
  taxAmount: number | null;
  /** Supplier-currency fields used only for the existing pretax IC matching basis. */
  supplierUnitPrice?: number | null;
  supplierShippingCost?: number | null;
  /** The supplier's tax (`taxAmount`) split by tax code component
   *  (`splitLineTax`, base). Its recoverable share goes to Tax Paid instead
   *  of cost. Empty or absent: all of `taxAmount` is cost, as before. */
  taxParts?: ComponentTax[];
  /** Tax the company self-assesses on a Reverse Charge code (the supplier
   *  charged none), split by component. Its recoverable share goes to Tax
   *  Paid, the rest to cost, and the whole to the reverse-charge account. */
  selfAssessedParts?: ComponentTax[];
};

export type PurchaseTaxLeg = {
  part: ComponentTax;
  /** Charged by the supplier (in AP) or self-assessed (reverse charge). */
  selfAssessed: boolean;
};

export type PurchasePostingAmounts = {
  id: string;
  inventoryQuantity: number;
  nominalBaseCost: number;
  headerShippingBase: number;
  /** Cost: net, shipping, header freight and the tax that is not
   *  recoverable. Inventory, expense and acquisition take this. */
  totalBaseCost: number;
  inventoryUnitCost: number;
  /** What AP owes: the cost plus the recoverable tax the supplier charged,
   *  less self-assessed tax (never owed to the supplier). */
  payableBaseCost: number;
  payableUnitCost: number;
  /** The recoverable tax, to Tax Paid. */
  recoverableTaxBase: number;
  /** All self-assessed tax, to the reverse-charge account. */
  selfAssessedTaxBase: number;
  taxLegs: PurchaseTaxLeg[];
  intercompanyDocumentAmount: number;
};

const sum = (values: number[]) => values.reduce((t, v) => t + v, 0);

/** Both the PO counter and invoice quantity are in purchase units. */
export function getInvoicedPurchaseQuantityAfterVoid(
  quantityInvoiced: number | null,
  invoicePurchaseQuantity: number
): number {
  return Math.max(0, (quantityInvoiced ?? 0) - invoicePurchaseQuantity);
}

export function calculatePurchasePostingAmounts(input: {
  lines: PurchasePostingLine[];
  exchangeRate: number;
  supplierShippingCost: number;
}): PurchasePostingAmounts[] {
  const lines = input.lines.filter(
    (line) => line.invoiceLineType !== "Comment"
  );
  const headerBase = toBaseAmount(
    input.supplierShippingCost,
    input.exchangeRate
  );
  const costs = lines.map((line) => {
    const factor = line.conversionFactor ?? 1;
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new Error(
        `Purchase line ${line.id} conversion factor must be positive and finite`
      );
    }
    const nominal = line.quantity * (line.unitPrice ?? 0);
    const charged = line.taxParts ?? [];
    const selfAssessed = line.selfAssessedParts ?? [];
    const recoverableCharged = sum(charged.map((p) => p.recoverableAmount));
    const recoverableSelf = sum(selfAssessed.map((p) => p.recoverableAmount));
    const nonRecoverableSelf = sum(
      selfAssessed.map((p) => p.nonRecoverableAmount)
    );
    // Header freight is weighted on the gross line, as before recoverable tax
    // existed, so a company with no recoverable code allocates exactly as
    // today.
    const gross = nominal + (line.shippingCost ?? 0) + (line.taxAmount ?? 0);
    const cost = gross - recoverableCharged + nonRecoverableSelf;
    const inventoryQuantity = line.quantity * factor;
    const intercompanyDocumentAmount =
      line.quantity * (line.supplierUnitPrice ?? 0) +
      (line.supplierShippingCost ?? 0);
    if (
      ![nominal, cost, inventoryQuantity, intercompanyDocumentAmount].every(
        Number.isFinite
      )
    ) {
      throw new Error(`Purchase line ${line.id} amounts must be finite`);
    }
    return {
      nominal,
      gross,
      cost,
      inventoryQuantity,
      intercompanyDocumentAmount,
      recoverableCharged,
      recoverableSelf,
      nonRecoverableSelf,
      selfAssessedTotal: sum(selfAssessed.map((p) => p.taxAmount)),
      taxLegs: [
        ...charged.map((part) => ({ part, selfAssessed: false })),
        ...selfAssessed.map((part) => ({ part, selfAssessed: true }))
      ]
    };
  });
  const totalLinesCost = costs.reduce((total, row) => total + row.gross, 0);
  let allocatedHeader = 0;
  return lines.map((line, index) => {
    const {
      nominal,
      gross,
      cost,
      inventoryQuantity,
      intercompanyDocumentAmount,
      recoverableCharged,
      recoverableSelf,
      nonRecoverableSelf,
      selfAssessedTotal,
      taxLegs
    } = costs[index]!;
    const weight =
      totalLinesCost === 0 ? 1 / lines.length : gross / totalLinesCost;
    // Reconcile the final share to the converted header, so all posted shares
    // retain the total even when an equal allocation crosses internal precision.
    const headerShippingBase = round(
      index === lines.length - 1
        ? headerBase - allocatedHeader
        : headerBase * weight
    );
    allocatedHeader += headerShippingBase;
    // Generated line fields are already base; only supplier header freight is
    // converted. These same amounts fund AP, inventory/expense and acquisition.
    const totalBaseCost = round(cost + headerShippingBase);
    const payableBaseCost = round(
      totalBaseCost + recoverableCharged - nonRecoverableSelf
    );
    return {
      id: line.id,
      inventoryQuantity,
      nominalBaseCost: round(nominal),
      headerShippingBase,
      totalBaseCost,
      inventoryUnitCost:
        inventoryQuantity === 0 ? 0 : totalBaseCost / inventoryQuantity,
      payableBaseCost,
      payableUnitCost:
        inventoryQuantity === 0 ? 0 : payableBaseCost / inventoryQuantity,
      recoverableTaxBase: round(recoverableCharged + recoverableSelf),
      selfAssessedTaxBase: round(selfAssessedTotal),
      taxLegs,
      intercompanyDocumentAmount
    };
  });
}
const postPurchaseInvoiceLogger = getLogger(
  "erp",
  "invoicing",
  "post-purchase-invoice"
);

type JournalLineRow = Database["public"]["Tables"]["journalLine"]["Row"];

/** What the receipt helpers read of a receipt journal line. */
type ReceiptJournalLine = Pick<
  JournalLineRow,
  "journalId" | "accrual" | "quantity" | "amount" | "description"
>;

/** A PO line's receipts as its receipt journals record them: consecutive
 *  lines of one journal and accrual flag are one receipt, costed by its first
 *  line. */
function receiptGroups(
  receiptLines: ReceiptJournalLine[],
  postingDateByJournalId?: ReadonlyMap<string, string>
): InvoicedPurchaseOrderLine["receiptGroups"] {
  const groups: InvoicedPurchaseOrderLine["receiptGroups"] = [];
  let previous: ReceiptJournalLine | undefined;
  for (const line of receiptLines) {
    if (
      !previous ||
      line.journalId !== previous.journalId ||
      line.accrual !== previous.accrual
    ) {
      groups.push({
        quantity: line.quantity,
        cost: Math.abs(line.amount ?? 0),
        postingDate: postingDateByJournalId?.get(line.journalId)
      });
    }
    previous = line;
  }
  return groups;
}

/** What the receipts of a fixed asset's PO line booked: its acquisition
 *  debits, else its GR/IR credits. */
function fixedAssetReceiptCost(receiptLines: ReceiptJournalLine[]): number {
  let receiptCost = 0;
  for (const entry of receiptLines) {
    if (
      (entry.amount ?? 0) > 0 &&
      entry.description === "Fixed Asset Acquisition"
    ) {
      receiptCost += Math.abs(entry.amount ?? 0);
    }
  }
  if (receiptCost === 0) {
    for (const entry of receiptLines) {
      if (
        (entry.amount ?? 0) < 0 &&
        entry.description === "Goods Received Not Invoiced"
      ) {
        receiptCost += Math.abs(entry.amount ?? 0);
      }
    }
  }
  return receiptCost;
}

export const postPurchaseInvoiceInput = z.object({
  type: z.enum(["post", "void"]).default("post"),
  invoiceId: z.string(),
  skipReceiptPost: z.boolean().optional(),
  postingDate: backdatedPostingDateInput,
  /** today: when the requested date cannot be used, post today instead of refusing. */
  ifDateRefused: z.enum(["today"]).optional()
});

export const postPurchaseInvoicePermission = Permissions.Invoicing
  .PurchaseInvoices.Edit satisfies PermissionRule<
  z.output<typeof postPurchaseInvoiceInput>
>;

type PurchaseInvoiceLineRow =
  Database["public"]["Tables"]["purchaseInvoiceLine"]["Row"];
type PurchaseOrderLineRow =
  Database["public"]["Tables"]["purchaseOrderLine"]["Row"];

/** A PO line's quantities, in inventory units. */
function inventoryQuantities(
  purchaseOrderLine:
    | Pick<
        PurchaseOrderLineRow,
        "quantityReceived" | "quantityInvoiced" | "conversionFactor"
      >
    | undefined
) {
  return {
    quantityReceived:
      (purchaseOrderLine?.quantityReceived ?? 0) *
      (purchaseOrderLine?.conversionFactor ?? 1),
    quantityInvoiced:
      (purchaseOrderLine?.quantityInvoiced ?? 0) *
      (purchaseOrderLine?.conversionFactor ?? 1)
  };
}

/** The receipt journal lines of the PO lines that hold received units no
 *  invoice has cleared, by PO line. */
async function loadUninvoicedReceiptLines(
  db: Kysely<DB>,
  companyId: string,
  purchaseOrderLines: Pick<
    PurchaseOrderLineRow,
    "id" | "quantityReceived" | "quantityInvoiced"
  >[]
): Promise<Record<string, JournalLineRow[]>> {
  const journalLines = await documentJournalLines(db, companyId, {
    documentLineReference: purchaseOrderLines
      .filter(
        (line) => (line.quantityReceived ?? 0) > (line.quantityInvoiced ?? 0)
      )
      .map((line) => journalReference.to.receipt(line.id))
  });
  const byPurchaseOrderLine: Record<string, JournalLineRow[]> = {};
  for (const journalLine of journalLines) {
    // A "receipt:" reference always carries the line id after the colon.
    const [type, purchaseOrderLineId] = (
      journalLine.documentLineReference ?? ""
    ).split(":") as [string, string];
    if (type === "receipt") {
      (byPurchaseOrderLine[purchaseOrderLineId] ??= []).push(journalLine);
    }
  }
  return byPurchaseOrderLine;
}

/**
 * Each line's posting amounts, with its tax split by its code's components
 * on the invoice's tax point: the recoverable share leaves cost for Tax
 * Paid, and a Reverse Charge code self-assesses tax the supplier did not
 * charge.
 */
async function loadPurchasePostingAmounts(
  db: Kysely<DB>,
  args: {
    companyId: string;
    lines: PurchaseInvoiceLineRow[];
    taxPointDate: string;
    exchangeRate: number;
    supplierShippingCost: number;
  }
) {
  const taxCodes = await loadTaxCodesInForce(db, {
    companyId: args.companyId,
    taxCodeIds: args.lines.map((line) => line.taxCodeId),
    taxPointDate: args.taxPointDate,
    document: "purchase invoice"
  });
  return {
    taxCodes,
    amountsByLineId: new Map(
      calculatePurchasePostingAmounts({
        lines: withPurchaseTax(args.lines, taxCodes),
        exchangeRate: args.exchangeRate,
        supplierShippingCost: args.supplierShippingCost
      }).map((amounts) => [amounts.id, amounts])
    )
  };
}

/** The part of an invoice line the past-date rule reads. */
type PurchaseDateLine = Pick<
  PurchaseInvoiceLineRow,
  "invoiceLineType" | "projectId" | "purchaseOrderLineId"
> & {
  /** The received units a line of goods on a PO line clears, as the post
   *  costs them; null when it clears none. */
  clearing: Pick<Clearing, "variance" | "receivedOn"> | null;
};

/** A line of goods: an item line other than a Service, which is never received. */
const isGoodsLine = (line: Pick<PurchaseInvoiceLineRow, "invoiceLineType">) =>
  isItemLineType(line.invoiceLineType) && line.invoiceLineType !== "Service";

/**
 * The lines as the past-date rule reads them. The post and the date check
 * both call this, so they clear the same receipts at the same cost.
 *
 * @param received - Called only when a line of goods is on a PO line: the
 *   invoice's posting amounts on its tax point, its PO lines, and their
 *   receipt journal lines (`loadUninvoicedReceiptLines`).
 */
async function loadPurchaseDateLines(
  db: Kysely<DB>,
  companyId: string,
  invoiceLines: Pick<
    PurchaseInvoiceLineRow,
    "id" | "invoiceLineType" | "projectId" | "purchaseOrderLineId"
  >[],
  received: () => Promise<{
    amountsByLineId: ReadonlyMap<
      string,
      Pick<PurchasePostingAmounts, "inventoryQuantity" | "inventoryUnitCost">
    >;
    purchaseOrderLines: Pick<
      PurchaseOrderLineRow,
      "id" | "quantityReceived" | "quantityInvoiced" | "conversionFactor"
    >[];
    receiptLines: Record<string, ReceiptJournalLine[]>;
  }>
): Promise<PurchaseDateLine[]> {
  const clearings = new Map<string, PurchaseDateLine["clearing"]>();
  const ordered = invoiceLines.filter(
    (line) => isGoodsLine(line) && !!line.purchaseOrderLineId
  );
  if (ordered.length > 0) {
    const { amountsByLineId, purchaseOrderLines, receiptLines } =
      await received();
    const receiptLinesOf = (line: (typeof ordered)[number]) =>
      receiptLines[line.purchaseOrderLineId as string] ?? [];
    const journals = await many(
      db,
      "journal",
      {
        id: [
          ...new Set(
            ordered.flatMap((line) =>
              receiptLinesOf(line).map((receiptLine) => receiptLine.journalId)
            )
          )
        ],
        companyId
      },
      { columns: ["id", "postingDate"] }
    );
    if (journals.error) throw new Error("Failed to fetch receipt journals");
    const postingDateByJournalId = new Map(
      journals.data.map((journal) => [journal.id, journal.postingDate])
    );
    const purchaseOrderLineById = new Map(
      purchaseOrderLines.map((purchaseOrderLine) => [
        purchaseOrderLine.id,
        purchaseOrderLine
      ])
    );
    for (const line of ordered) {
      const amounts = amountsByLineId.get(line.id);
      if (!amounts) continue;
      clearings.set(
        line.id,
        clearReceipts(amounts, {
          ...inventoryQuantities(
            purchaseOrderLineById.get(line.purchaseOrderLineId ?? "")
          ),
          receiptGroups: receiptGroups(
            receiptLinesOf(line),
            postingDateByJournalId
          )
        })
      );
    }
  }
  return invoiceLines.map((line) => ({
    invoiceLineType: line.invoiceLineType,
    projectId: line.projectId,
    purchaseOrderLineId: line.purchaseOrderLineId,
    clearing: clearings.get(line.id) ?? null
  }));
}

/**
 * What keeps a purchase invoice on today's date once accounting is enabled:
 * a record the post writes that holds its own date. A line of goods with no
 * PO line receives stock, one priced apart from its receipt changes the
 * receipt's cost, and a fixed asset, a lease and a project charge each write
 * their own. A line of goods on a PO line otherwise only clears or accrues
 * GR/IR, so it may post on the day the supplier issued the invoice, like an
 * expense, service or G/L line, but never before a receipt it clears.
 */
export function pastDatedPurchaseInvoiceRefusal(
  lines: PurchaseDateLine[],
  pastDate: string
): string | null {
  if (lines.some((line) => line.invoiceLineType === "Fixed Asset")) {
    return "An invoice that buys a fixed asset posts today.";
  }
  if (lines.some((line) => line.invoiceLineType === "Lease")) {
    return "An invoice that pays a lease posts today.";
  }
  if (lines.some((line) => !!line.projectId)) {
    return "An invoice that charges a project posts today.";
  }
  const goods = lines.filter(isGoodsLine);
  if (goods.some((line) => !line.purchaseOrderLineId)) {
    return "An invoice with a line that receives stock posts today.";
  }
  if (
    goods.some(
      (line) => Math.abs(line.clearing?.variance ?? 0) > VARIANCE_THRESHOLD
    )
  ) {
    return "An invoice whose price differs from its receipt changes inventory cost, so it posts today.";
  }
  const receivedOn = goods
    .flatMap((line) => line.clearing?.receivedOn ?? [])
    .sort()
    .at(-1);
  if (receivedOn && receivedOn > pastDate) {
    return `An invoice posts on or after the day its goods were received (${receivedOn}).`;
  }
  return null;
}

/** Why a purchase invoice does not post on the date asked for. */
export type RefusedPurchasePostingDate = {
  reason: string;
  /** date: the date itself (malformed, after today, before the cutover, a
   *  locked or closed period). line: a line that keeps today's date.
   *  permission: the caller lacks Edit on Journal Entries. disabled:
   *  accounting is not enabled. */
  rule: "date" | "line" | "permission" | "disabled";
};

/**
 * The past date a purchase invoice posts on once accounting is enabled, or
 * null when it posts today: the one answer the post and the date check share.
 * A past date passes the date rules (`pastInvoicePostingDate`), an open
 * period, and the lines (`pastDatedPurchaseInvoiceRefusal`). Today's own date
 * needs its period open. Before accounting is enabled no date but today is
 * accepted: the post decides an opening invoice itself (`backdatedPostingDate`).
 *
 * @param args.lines - Called with the past date, only when it passed every
 *   other rule (`loadPurchaseDateLines`).
 * @returns With `ifDateRefused`, `refused` in place of a throw: the invoice
 *   posts today, whose period must be open.
 * @throws ValidationError, ForbiddenError for a refused date, without
 *   `ifDateRefused`; ValidationError when today's period is locked or closed.
 */
export async function resolvePurchasePostingDate(
  ctx: Pick<ServiceContext, "can" | "company" | "lacks">,
  db: Kysely<DB>,
  args: {
    requested: string | null | undefined;
    today: string;
    cutoverDate: string | null;
    lines: (pastDate: string) => Promise<PurchaseDateLine[]>;
    ifDateRefused?: "today";
  }
): Promise<{ pastDate: string | null; refused?: RefusedPurchasePostingDate }> {
  const { requested, today, cutoverDate, ifDateRefused } = args;
  const companyId = ctx.company.id;
  const postingStatus = postingStatusFor(cutoverDate);
  const enabled = postingStatus === "Posted";
  if (!requested || requested === today) {
    if (requested && enabled) {
      await refuseClosedPostingPeriod(db, companyId, today);
    }
    return { pastDate: null };
  }
  let rule: RefusedPurchasePostingDate["rule"] = enabled ? "date" : "disabled";
  try {
    if (!enabled) {
      throw new ValidationError({
        message:
          "Accounting is not enabled, so an invoice posts on today's date here."
      });
    }
    const pastDate = await pastInvoicePostingDate(ctx, db, {
      requested,
      today,
      postingStatus,
      cutoverDate
    });
    if (pastDate) await refuseClosedPostingPeriod(db, companyId, pastDate);
    rule = "line";
    const refusal = pastDatedPurchaseInvoiceRefusal(
      await args.lines(requested),
      requested
    );
    if (refusal) throw new ValidationError({ message: refusal });
    return { pastDate };
  } catch (error) {
    const refused =
      isServiceError(error) &&
      (error.category === "validation" || error.category === "forbidden")
        ? error
        : null;
    if (!ifDateRefused || !refused) throw error;
    if (refused.category === "forbidden") rule = "permission";
    if (enabled) await refuseClosedPostingPeriod(db, companyId, today);
    return { pastDate: null, refused: { reason: refused.message, rule } };
  }
}

/**
 * The day a purchase invoice would post on, without posting
 * (`resolvePurchasePostingDate`). Posting checks again and holds the selected
 * period open until commit.
 *
 * @returns `refusedDate` when `ifDateRefused` moved the post to today.
 * @throws ValidationError, ForbiddenError as the post would refuse.
 */
export async function previewPurchaseInvoicePostingDate(
  ctx: ServiceContext,
  args: { invoiceId: string; postingDate: string; ifDateRefused?: "today" }
) {
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const today = datetime
    .today(await getCompanyTimeZone(db, companyId))
    .toString();
  const { pastDate, refused } = await resolvePurchasePostingDate(ctx, db, {
    requested: args.postingDate,
    today,
    cutoverDate: await readAccountingCutoverDate(db, companyId),
    ifDateRefused: args.ifDateRefused,
    lines: async (pastDate) => {
      const { invoiceId } = args;
      const invoiceLines = await many(db, "purchaseInvoiceLine", {
        invoiceId,
        companyId
      });
      if (invoiceLines.error) throw new Error("Failed to fetch invoice lines");
      // The reads the post makes, with its arguments.
      return loadPurchaseDateLines(
        db,
        companyId,
        invoiceLines.data,
        async () => {
          const [invoice, delivery, purchaseOrderLines] = await inOrder([
            () =>
              maybeSingle(
                db,
                "purchaseInvoice",
                { id: invoiceId, companyId },
                { columns: ["dateIssued", "exchangeRate"] }
              ),
            () =>
              single(
                db,
                "purchaseInvoiceDelivery",
                { companyId, id: invoiceId },
                { columns: ["supplierShippingCost"] }
              ),
            () =>
              many(
                db,
                "purchaseOrderLine",
                {
                  id: [
                    ...new Set(
                      invoiceLines.data.flatMap(
                        (line) => line.purchaseOrderLineId ?? []
                      )
                    )
                  ],
                  companyId
                },
                {
                  columns: [
                    "id",
                    "quantityReceived",
                    "quantityInvoiced",
                    "conversionFactor"
                  ]
                }
              )
          ]);
          if (invoice.error || delivery.error || purchaseOrderLines.error) {
            throw new Error("Failed to fetch the purchase invoice");
          }
          if (!invoice.data)
            throw new NotFoundError({
              message: "Purchase invoice not found"
            });
          const { amountsByLineId } = await loadPurchasePostingAmounts(db, {
            companyId,
            lines: invoiceLines.data,
            taxPointDate: invoice.data.dateIssued ?? pastDate,
            exchangeRate: invoice.data.exchangeRate ?? 1,
            supplierShippingCost: delivery.data.supplierShippingCost ?? 0
          });
          return {
            amountsByLineId,
            purchaseOrderLines: purchaseOrderLines.data,
            receiptLines: await loadUninvoicedReceiptLines(
              db,
              companyId,
              purchaseOrderLines.data
            )
          };
        }
      );
    }
  });
  return {
    postingDate: pastDate ?? today,
    ...(refused ? { refusedDate: refused } : {})
  };
}

/** Posts or voids a purchase invoice: receipts, cost, ledger and journal rows. */
export async function postPurchaseInvoice(
  ctx: ServiceContext,
  raw: z.input<typeof postPurchaseInvoiceInput>
) {
  const {
    type,
    invoiceId,
    skipReceiptPost,
    postingDate: requestedPostingDate,
    ifDateRefused
  } = postPurchaseInvoiceInput.parse(raw);

  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  postPurchaseInvoiceLogger.info("Posting a purchase invoice", {
    type,
    invoiceId,
    userId,
    skipReceiptPost
  });
  const fixedAssetWrites = new FixedAssetWrites();
  if (type === "post")
    await assertPostable(db, "purchaseInvoice", invoiceId, companyId);
  try {
    const today = datetime
      .today(await getCompanyTimeZone(db, companyId))
      .toString();

    // Every invoice posts a journal: Provisional before the company's
    // accounting cutover, Posted after it. Read here to decide whether to
    // resolve a period, and again inside each transaction, where FOR SHARE
    // holds the status until commit.
    const cutoverDate = await readAccountingCutoverDate(db, companyId);
    const postingStatus = postingStatusFor(cutoverDate);

    if (type === "void") {
      // The client is service-role: authorization proved the caller may
      // act in companyId, not that invoiceId belongs to it.
      const invoice = await maybeSingle(db, "purchaseInvoice", {
        id: invoiceId,
        companyId
      });
      if (invoice.error) throw new Error("Failed to fetch purchaseInvoice");
      if (!invoice.data)
        throw new NotFoundError({ message: "Purchase invoice not found" });

      if (!invoice.data.postingDate) {
        throw new Error("Can only void posted purchase invoices");
      }

      if (invoice.data.status === "Voided") {
        throw new Error("Purchase invoice is already voided");
      }

      // The enable superseded this invoice's journal and opened its
      // payable in the opening journal.
      await refuseVoidBeforeCutover(
        db,
        companyId,
        invoice.data.postingDate,
        PURCHASE_INVOICE_VOID_BEFORE_CUTOVER_ERROR
      );

      const [originalItemLedger, postedJournalLines, originalCostLedger] =
        await inOrder([
          () => many(db, "itemLedger", { documentId: invoiceId, companyId }),
          () =>
            documentJournalLines(db, companyId, {
              documentId: invoiceId,
              documentType: "Invoice"
            }),
          () =>
            many(db, "costLedger", {
              documentId: invoiceId,
              documentType: ["Purchase Invoice", "Purchase Receipt"],
              companyId
            })
        ]);

      if (originalItemLedger.error)
        throw new Error("Failed to fetch item ledger entries");
      if (originalCostLedger.error)
        throw new Error("Failed to fetch cost ledger entries");

      const invoiceLinesVoid = await many(db, "purchaseInvoiceLine", {
        invoiceId
      });
      if (invoiceLinesVoid.error)
        throw new Error("Failed to fetch purchase invoice lines");

      // Receipt-backed invoices can write price adjustments without moving
      // any units. Their cost reversal and their journal must both stay on
      // today's date, as for other operational invoices.
      const standalonePayable =
        originalItemLedger.data.length === 0 &&
        originalCostLedger.data.length === 0 &&
        invoiceLinesVoid.data.every(
          (line) =>
            !line.purchaseOrderLineId &&
            line.invoiceLineType !== "Lease" &&
            line.invoiceLineType !== "Fixed Asset" &&
            !line.projectId
        );
      const voidDate = standalonePayable
        ? voidPostingDate({
            documentPostingDate: invoice.data.postingDate,
            today,
            postingStatus
          })
        : today;

      // A Fixed Asset line that posted into Construction in Progress wrote a
      // CIP cost row; voiding removes those rows and takes their amount back
      // off the asset. A capitalized asset must be reversed first. Assets on a
      // depreciating class keep the existing behaviour (no asset write).
      const faAssetIdsVoid: string[] = [];
      for (const line of invoiceLinesVoid.data) {
        if (
          line.invoiceLineType === "Fixed Asset" &&
          line.assetId &&
          !faAssetIdsVoid.includes(line.assetId)
        ) {
          faAssetIdsVoid.push(line.assetId);
        }
      }
      const cipAssetUpdatesVoid = new Map<string, number>();
      if (faAssetIdsVoid.length > 0) {
        const [cipCostRowsVoid, faRecordsVoid] = await inOrder([
          () =>
            many(
              db,
              "fixedAssetCipCost",
              { companyId, sourceDocumentId: invoiceId },
              { columns: ["fixedAssetId", "amount"] }
            ),
          () =>
            many<
              "fixedAsset",
              Pick<
                rows.Tables["fixedAsset"]["Row"],
                "id" | "status" | "acquisitionCost"
              > & {
                fixedAssetClass: Pick<
                  rows.Tables["fixedAssetClass"]["Row"],
                  "isConstructionInProgress"
                > | null;
              }
            >(
              db,
              "fixedAsset",
              { companyId, id: faAssetIdsVoid },
              {
                columns: ["id", "status", "acquisitionCost"],
                embed: {
                  fixedAssetClass: {
                    table: "fixedAssetClass",
                    via: "fixedAssetClassId",
                    columns: ["isConstructionInProgress"]
                  }
                }
              }
            )
        ]);
        if (cipCostRowsVoid.error)
          throw new Error("Failed to fetch fixed asset CIP costs");
        if (faRecordsVoid.error)
          throw new Error("Failed to fetch fixed assets");

        const cipCostByAssetVoid = new Map<string, number>();
        for (const row of cipCostRowsVoid.data) {
          cipCostByAssetVoid.set(
            row.fixedAssetId,
            (cipCostByAssetVoid.get(row.fixedAssetId) ?? 0) + Number(row.amount)
          );
        }

        for (const asset of faRecordsVoid.data) {
          const isConstructionInProgress =
            cipCostByAssetVoid.has(asset.id) ||
            Boolean((asset.fixedAssetClass as any)?.isConstructionInProgress);
          if (!isConstructionInProgress) continue;
          if (asset.status !== "Under Construction") {
            throw new Error(
              "Asset was capitalized; reverse the capitalization first"
            );
          }
          // Every acquisitionCost change this invoice made to a CIP asset
          // wrote a CIP cost row (the direct line's cost, a receipt-backed
          // line's variance), so no row means it changed nothing to undo:
          // a receipt-backed line whose variance was within a cent.
          const cipCost = cipCostByAssetVoid.get(asset.id);
          if (cipCost !== undefined) {
            cipAssetUpdatesVoid.set(
              asset.id,
              Math.max(0, round(Number(asset.acquisitionCost) - cipCost))
            );
          }
        }
      }

      const purchaseOrderLineIdsVoid = invoiceLinesVoid.data.reduce<string[]>(
        (acc, invoiceLine) => {
          if (
            invoiceLine.purchaseOrderLineId &&
            !acc.includes(invoiceLine.purchaseOrderLineId)
          ) {
            acc.push(invoiceLine.purchaseOrderLineId);
          }
          return acc;
        },
        []
      );

      const affectedPurchaseOrderIdsVoid: string[] = [];

      if (purchaseOrderLineIdsVoid.length > 0) {
        const touchedLines = await many(
          db,
          "purchaseOrderLine",
          { companyId, id: purchaseOrderLineIdsVoid },
          { columns: ["purchaseOrderId"] }
        );
        if (touchedLines.error)
          throw new Error("Failed to fetch purchase order lines");
        for (const { purchaseOrderId } of touchedLines.data) {
          if (
            purchaseOrderId &&
            !affectedPurchaseOrderIdsVoid.includes(purchaseOrderId)
          ) {
            affectedPurchaseOrderIdsVoid.push(purchaseOrderId);
          }
        }
      }

      const purchaseOrderLinesVoid =
        affectedPurchaseOrderIdsVoid.length > 0
          ? await many(db, "purchaseOrderLine", {
              purchaseOrderId: affectedPurchaseOrderIdsVoid
            })
          : {
              data: [] as Database["public"]["Tables"]["purchaseOrderLine"]["Row"][],
              error: null
            };

      if (purchaseOrderLinesVoid.error)
        throw new Error("Failed to fetch purchase order lines");

      const purchaseOrderLinesByIdVoid = purchaseOrderLinesVoid.data.reduce<
        Record<string, Database["public"]["Tables"]["purchaseOrderLine"]["Row"]>
      >((acc, purchaseOrderLine) => {
        acc[purchaseOrderLine.id] = purchaseOrderLine;
        return acc;
      }, {});

      const purchaseOrderLineUpdatesVoid = invoiceLinesVoid.data.reduce<
        Record<
          string,
          Database["public"]["Tables"]["purchaseOrderLine"]["Update"] & {
            purchaseOrderId: string;
          }
        >
      >((acc, invoiceLine) => {
        const purchaseOrderLine =
          purchaseOrderLinesByIdVoid[invoiceLine.purchaseOrderLineId ?? ""];
        if (
          invoiceLine.purchaseOrderLineId &&
          purchaseOrderLine &&
          invoiceLine.quantity &&
          purchaseOrderLine.purchaseQuantity &&
          purchaseOrderLine.purchaseQuantity > 0
        ) {
          const newQuantityInvoiced = getInvoicedPurchaseQuantityAfterVoid(
            purchaseOrderLine.quantityInvoiced,
            invoiceLine.quantity
          );

          // Short-close aware: compare against the billable (received)
          // quantity for short-closed lines, not the ordered quantity.
          const invoicedComplete =
            newQuantityInvoiced >= getBillableQuantity(purchaseOrderLine);

          acc[invoiceLine.purchaseOrderLineId] = {
            quantityInvoiced: newQuantityInvoiced,
            invoicedComplete,
            purchaseOrderId: purchaseOrderLine.purchaseOrderId
          };
        }
        return acc;
      }, {});

      const purchaseOrderStatusUpdatesVoid: Record<
        string,
        Database["public"]["Tables"]["purchaseOrder"]["Row"]["status"]
      > = {};
      for (const purchaseOrderId of affectedPurchaseOrderIdsVoid) {
        const projectedLines = purchaseOrderLinesVoid.data
          .filter((line) => line.purchaseOrderId === purchaseOrderId)
          .map((line) => {
            const update = purchaseOrderLineUpdatesVoid[line.id];
            if (update && update.quantityInvoiced !== undefined) {
              return { ...line, quantityInvoiced: update.quantityInvoiced };
            }
            return line;
          });

        const areAllLinesInvoicedProjected = projectedLines.every((line) => {
          if (line.purchaseOrderLineType === "Comment") return true;
          const target = line.purchaseQuantity ?? 0;
          if (target <= 0) return true;
          return (line.quantityInvoiced ?? 0) >= target;
        });

        const areAllLinesReceivedProjected = projectedLines.every((line) => {
          if (
            line.purchaseOrderLineType === "Comment" ||
            line.purchaseOrderLineType === "G/L Account" ||
            line.purchaseOrderLineType === "Service"
          )
            return true;
          const target = line.purchaseQuantity ?? 0;
          if (target <= 0) return true;
          return (line.quantityReceived ?? 0) >= target;
        });

        let status: Database["public"]["Tables"]["purchaseOrder"]["Row"]["status"] =
          "To Receive and Invoice";
        if (areAllLinesInvoicedProjected && areAllLinesReceivedProjected) {
          status = "Completed";
        } else if (areAllLinesInvoicedProjected) {
          status = "To Receive";
        } else if (areAllLinesReceivedProjected) {
          status = "To Invoice";
        }

        purchaseOrderStatusUpdatesVoid[purchaseOrderId] = status;
      }

      const reversingItemLedger: Database["public"]["Tables"]["itemLedger"]["Insert"][] =
        originalItemLedger.data.map((entry) => ({
          postingDate: voidDate,
          itemId: entry.itemId,
          quantity: -entry.quantity,
          locationId: entry.locationId,
          storageUnitId: entry.storageUnitId,
          trackedEntityId: entry.trackedEntityId,
          entryType:
            entry.entryType === "Positive Adjmt."
              ? "Negative Adjmt."
              : entry.entryType === "Negative Adjmt."
                ? "Positive Adjmt."
                : entry.entryType,
          documentType: entry.documentType,
          documentId: entry.documentId,
          externalDocumentId: entry.externalDocumentId,
          // a reversal copies the stripe of the row it reverses
          projectId: entry.projectId,
          createdBy: userId,
          companyId
        }));

      // Partition invoice-created costLedger rows for reversal:
      // - adjustment children (variance bumps on receipt layers)
      // - legacy self-heal layers (documentType 'Purchase Receipt')
      // - plain rows (no-PO direct-invoice layers): negative-mirror as before
      type CostLedgerRow = Database["public"]["Tables"]["costLedger"]["Row"];
      const adjustmentChildrenVoid = originalCostLedger.data.filter(
        (entry: CostLedgerRow) =>
          entry.adjustment && entry.appliesToCostLedgerId
      );
      const selfHealLayersVoid = originalCostLedger.data.filter(
        (entry: CostLedgerRow) =>
          !entry.adjustment && entry.documentType === "Purchase Receipt"
      );
      const plainCostLedgerVoid = originalCostLedger.data.filter(
        (entry: CostLedgerRow) =>
          !adjustmentChildrenVoid.includes(entry) &&
          !selfHealLayersVoid.includes(entry)
      );

      // What the void takes back off an Average item: the units a direct
      // line received and their cost, and the write-up each received PO line
      // booked. The write-up is read from the journal, where it is that
      // line's only debit to an inventory account: it is the posting's
      // `inventoryShare` whether it went onto receipt layers, into a legacy
      // self-heal layer (whose cost also holds the receipt's) or nowhere.
      const accountDefaultsVoid = await getDefaultPostingGroup(db, companyId);
      if (accountDefaultsVoid.error || !accountDefaultsVoid.data) {
        throw new Error("Failed to fetch account defaults");
      }
      const inventoryAccountsVoid = new Set([
        accountDefaultsVoid.data.rawMaterialsAccount,
        accountDefaultsVoid.data.finishedGoodsAccount
      ]);
      const itemIdByLineReferenceVoid = new Map(
        invoiceLinesVoid.data.flatMap((line) =>
          line.purchaseOrderLineId && line.itemId
            ? [
                [
                  journalReference.to.purchaseInvoice(line.purchaseOrderLineId),
                  line.itemId
                ] as const
              ]
            : []
        )
      );
      const receivedItemIdsVoid = new Set(
        originalItemLedger.data.map((entry) => entry.itemId)
      );
      // The journal's write-ups are added under the invoice lock below.
      const stockAverageCostChangesVoid: AverageCostChange[] = [
        ...originalItemLedger.data.map((entry) => ({
          itemId: entry.itemId,
          quantity: -Number(entry.quantity),
          value: 0
        })),
        ...plainCostLedgerVoid.flatMap((entry) =>
          entry.itemId && receivedItemIdsVoid.has(entry.itemId)
            ? [
                {
                  itemId: entry.itemId,
                  quantity: 0,
                  value: -Number(entry.cost)
                }
              ]
            : []
        )
      ];

      const reversingCostLedger: Database["public"]["Tables"]["costLedger"]["Insert"][] =
        plainCostLedgerVoid.map((entry) => ({
          itemLedgerType: entry.itemLedgerType,
          costLedgerType: entry.costLedgerType,
          adjustment: entry.adjustment,
          documentType: entry.documentType,
          documentId: entry.documentId,
          externalDocumentId: entry.externalDocumentId,
          itemId: entry.itemId,
          quantity: -entry.quantity,
          nominalCost: -entry.nominalCost,
          cost: -entry.cost,
          supplierId: entry.supplierId,
          projectId: entry.projectId,
          companyId,
          postingDate: voidDate
        }));

      // A Provisional journal has no accounting period. Whether the void
      // writes a journal can be read here: a line account change adds lines
      // only to a posting that has some.
      const accountingPeriodIdVoid =
        postingStatus === "Posted" && postedJournalLines.length > 0
          ? await getCurrentAccountingPeriod(companyId, db, voidDate)
          : null;

      await db.transaction().execute(async (trx) => {
        await assertPostingStatusUnchanged(trx, companyId, postingStatus);
        // Locked before the journal is read, as a line account change locks
        // it before it adds lines: those are reversed with the rest, never
        // left on a voided invoice.
        const locked = await trx
          .selectFrom("purchaseInvoice")
          .select("status")
          .where("id", "=", invoiceId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (locked?.status === "Voided") {
          throw new ValidationError({
            message: "Purchase invoice is already voided"
          });
        }
        await refuseVoidOfSettledInvoice(trx, "purchase", {
          companyId,
          invoiceId,
          status: locked?.status
        });
        if (locked && !purchaseInvoiceStatus.can(locked.status, "Voided")) {
          throw new ValidationError({
            message: purchaseInvoiceStatus.refusal(locked.status, "Voided")
          });
        }
        // Every line of the orders: the order's status is set from them.
        await lockOrderLinesAsRead(
          trx,
          "purchaseOrderLine",
          companyId,
          purchaseOrderLinesVoid.data,
          "A purchase order line changed while this invoice was voiding. Void the invoice again."
        );
        const originalJournalLines = await documentJournalLines(
          trx,
          companyId,
          { documentId: invoiceId, documentType: "Invoice" }
        );
        const reversingJournalLines: Omit<
          Database["public"]["Tables"]["journalLine"]["Insert"],
          "journalId"
        >[] = originalJournalLines.map((entry) => ({
          accountId: entry.accountId,
          // A reversed stand-in line names the same default, so the enable
          // re-points both sides together.
          accountDefaultRole: entry.accountDefaultRole,
          accrual: entry.accrual,
          description: `VOID: ${entry.description}`,
          // A reversal is a sign flip of an already-posted value, which is
          // exact — no rounding to do.
          amount: -entry.amount,
          quantity: -entry.quantity,
          documentType: entry.documentType,
          documentId: entry.documentId,
          externalDocumentId: entry.externalDocumentId,
          documentLineReference: entry.documentLineReference,
          journalLineReference: entry.journalLineReference,
          companyId
        }));
        const averageCostChangesVoid: AverageCostChange[] = [
          ...stockAverageCostChangesVoid,
          ...originalJournalLines.flatMap((entry) => {
            const itemId = entry.documentLineReference
              ? itemIdByLineReferenceVoid.get(entry.documentLineReference)
              : undefined;
            return itemId &&
              entry.accountId &&
              inventoryAccountsVoid.has(entry.accountId)
              ? [{ itemId, quantity: 0, value: -Number(entry.amount) }]
              : [];
          })
        ];

        await updateRowsById(
          trx,
          "purchaseOrderLine",
          companyId,
          Object.entries(purchaseOrderLineUpdatesVoid).map(
            ([id, { purchaseOrderId: _purchaseOrderId, ...data }]) => ({
              id,
              data
            })
          )
        );
        // Only a released order follows its lines: a void never releases an
        // order that is closed or waiting for approval. One update per status.
        const voidOrderIdsByStatus = new Map<
          (typeof purchaseOrderStatusUpdatesVoid)[string],
          string[]
        >();
        for (const [id, status] of Object.entries(
          purchaseOrderStatusUpdatesVoid
        )) {
          voidOrderIdsByStatus.set(status, [
            ...(voidOrderIdsByStatus.get(status) ?? []),
            id
          ]);
        }
        for (const [status, ids] of voidOrderIdsByStatus) {
          await trx
            .updateTable("purchaseOrder")
            .set({ status })
            .where("id", "in", ids)
            .where("companyId", "=", companyId)
            .where(
              "status",
              "in",
              purchaseOrderStatus.from(status, PURCHASE_ORDER_RELEASED_STATUSES)
            )
            .execute();
        }

        for (const [assetId, acquisitionCost] of cipAssetUpdatesVoid) {
          await trx
            .deleteFrom("fixedAssetCipCost")
            .where("companyId", "=", companyId)
            .where("sourceDocumentId", "=", invoiceId)
            .where("fixedAssetId", "=", assetId)
            .execute();
          await trx
            .updateTable("fixedAsset")
            .set({ acquisitionCost, updatedBy: userId })
            .where("id", "=", assetId)
            .where("companyId", "=", companyId)
            .execute();
        }

        const reversalByOriginal = new Map<string, string>();
        if (reversingJournalLines.length > 0) {
          const voidJournalEntryId = await getNextSequence(
            trx,
            "journalEntry",
            companyId
          );

          const journal = await trx
            .insertInto("journal")
            .values({
              journalEntryId: voidJournalEntryId,
              accountingPeriodId: accountingPeriodIdVoid,
              description: `VOID Purchase Invoice ${invoice.data!.invoiceId}`,
              postingDate: voidDate,
              companyId,
              sourceType: "Purchase Invoice",
              status: postingStatus,
              postedAt: datetime.timestamp(),
              postedBy: userId,
              createdBy: userId
            })
            .returning(["id"])
            .execute();

          const journalId = journal[0]!.id;
          if (!journalId) throw new Error("Failed to insert journal");

          // Ids allocated first, so each project ledger reversal row can
          // name the line that negates its original line.
          const reversingLineIds = await allocateJournalLineIds(
            trx,
            reversingJournalLines.length
          );
          await trx
            .insertInto("journalLine")
            .values(
              reversingJournalLines.map((journalLine, index) => ({
                ...journalLine,
                id: reversingLineIds[index],
                journalId
              }))
            )
            .execute();
          for (const [index, line] of originalJournalLines.entries()) {
            reversalByOriginal.set(line.id, reversingLineIds[index]!);
          }
          await copyJournalLineDimensions(trx, {
            companyId,
            reversals: [...reversalByOriginal].map(
              ([originalLineId, reversingLineId]) => ({
                originalLineId,
                reversingLineId
              })
            )
          });

          await negateDocumentTaxLedger(trx, {
            companyId,
            documentType: "Purchase Invoice",
            documentId: invoiceId,
            journalId,
            postingDate: voidDate,
            createdBy: userId
          });
        }

        await voidInvoicedReceipts(trx, {
          companyId,
          userId,
          invoiceId,
          today: voidDate,
          postingStatus,
          accountingPeriodId: accountingPeriodIdVoid
        });

        // Before the reversing item ledger rows: on-hand as it stood.
        await applyAverageCostChanges(trx, {
          companyId,
          changes: averageCostChangesVoid
        });

        if (reversingItemLedger.length > 0) {
          await trx
            .insertInto("itemLedger")
            .values(reversingItemLedger)
            .execute();
        }

        // Reverse the project charges of this invoice.
        await reverseProjectLedgerRows(trx, {
          companyId,
          documentType: "Purchase Invoice",
          documentId: invoiceId,
          postingDate: voidDate,
          userId,
          reversalLineIds: reversalByOriginal
        });
        await reverseProjectCipRows(trx, {
          companyId,
          userId,
          sourceType: "Purchase Invoice",
          sourceDocumentId: invoiceId
        });

        if (reversingCostLedger.length > 0) {
          await trx
            .insertInto("costLedger")
            .values(reversingCostLedger)
            .execute();
          // A reversed layer feeds no later issue.
          await trx
            .updateTable("costLedger")
            .set({ remainingQuantity: 0 })
            .where(
              "id",
              "in",
              plainCostLedgerVoid.map((entry) => entry.id)
            )
            .where("companyId", "=", companyId)
            .execute();
        }

        // Reverse variance adjustment children created by this invoice.
        // Untouched children are deleted; partially consumed ones get a
        // counter-child with the SAME remainingQuantity while the original
        // stays live — future consumption applies +bump and −bump together,
        // netting remaining units back to base cost. Already-consumed bumps
        // stay in posted COGS (no retroactive restatement).
        for (const child of adjustmentChildrenVoid) {
          if (Number(child.remainingQuantity ?? 0) === Number(child.quantity)) {
            await trx
              .deleteFrom("costLedger")
              .where("id", "=", child.id)
              .where("companyId", "=", companyId)
              .execute();
          } else {
            await trx
              .insertInto("costLedger")
              .values({
                itemLedgerType: child.itemLedgerType,
                costLedgerType: child.costLedgerType,
                adjustment: true,
                appliesToCostLedgerId: child.appliesToCostLedgerId,
                documentType: child.documentType,
                documentId: child.documentId,
                externalDocumentId: child.externalDocumentId,
                itemId: child.itemId,
                quantity: round(child.quantity),
                nominalCost: round(-child.nominalCost),
                cost: round(-child.cost),
                remainingQuantity: round(child.remainingQuantity),
                supplierId: child.supplierId,
                projectId: child.projectId,
                companyId,
                postingDate: voidDate
              })
              .execute();
          }
        }

        // Reverse legacy self-heal layers created by this invoice. Unconsumed
        // layers are deleted (restores the pre-invoice no-layer state);
        // partially consumed ones get a negative mirror row and stop feeding
        // consumption (remainingQuantity zeroed).
        for (const layer of selfHealLayersVoid) {
          if (Number(layer.remainingQuantity ?? 0) === Number(layer.quantity)) {
            await trx
              .deleteFrom("costLedger")
              .where("id", "=", layer.id)
              .where("companyId", "=", companyId)
              .execute();
          } else {
            await trx
              .insertInto("costLedger")
              .values({
                itemLedgerType: layer.itemLedgerType,
                costLedgerType: layer.costLedgerType,
                adjustment: layer.adjustment,
                documentType: layer.documentType,
                documentId: layer.documentId,
                externalDocumentId: layer.externalDocumentId,
                itemId: layer.itemId,
                quantity: round(-layer.quantity),
                nominalCost: round(-layer.nominalCost),
                cost: round(-layer.cost),
                remainingQuantity: 0,
                supplierId: layer.supplierId,
                projectId: layer.projectId,
                companyId,
                postingDate: voidDate
              })
              .execute();
            await trx
              .updateTable("costLedger")
              .set({ remainingQuantity: 0 })
              .where("id", "=", layer.id)
              .where("companyId", "=", companyId)
              .execute();
          }
        }

        // The lease payment rows this invoice billed are owed again: the
        // next run of the daily job drafts them anew.
        const leaseLineIds = invoiceLinesVoid.data
          .filter((line) => line.invoiceLineType === "Lease")
          .map((line) => line.id);
        if (leaseLineIds.length > 0) {
          await trx
            .updateTable("leasePayment")
            .set({
              status: "Pending",
              purchaseInvoiceLineId: null,
              voidedPurchaseInvoiceId: invoiceId,
              updatedBy: userId,
              updatedAt: datetime.timestamp()
            })
            .where("purchaseInvoiceLineId", "in", leaseLineIds)
            .where("companyId", "=", companyId)
            .where("status", "in", leasePaymentStatus.from("Pending"))
            .execute();
        }

        await trx
          .updateTable("purchaseInvoice")
          .set({
            status: "Voided",
            updatedAt: datetime.timestamp(),
            updatedBy: userId
          })
          .where("id", "=", invoiceId)
          .where("companyId", "=", companyId)
          .where("status", "in", purchaseInvoiceStatus.from("Voided"))
          .execute();
      });

      return { success: true };
    }

    const companyRecord = await single(
      db,
      "company",
      { id: companyId },
      { columns: ["companyGroupId"] }
    );
    if (companyRecord.error) throw new Error("Failed to fetch company");
    const companyGroupId = companyRecord.data.companyGroupId;

    const [
      purchaseInvoice,
      purchaseInvoiceLines,
      purchaseInvoiceDelivery,
      dimensions
    ] = await inOrder([
      // Scoped for the same reason as the void path's read.
      () => maybeSingle(db, "purchaseInvoice", { id: invoiceId, companyId }),
      () => many(db, "purchaseInvoiceLine", { invoiceId, companyId }),
      () =>
        single(
          db,
          "purchaseInvoiceDelivery",
          { companyId, id: invoiceId },
          { columns: ["supplierShippingCost"] }
        ),
      () =>
        many(
          db,
          "dimension",
          {
            companyGroupId: companyGroupId!,
            active: true,
            entityType: [
              "SupplierType",
              "Supplier",
              "ItemPostingGroup",
              "Item",
              "Location",
              "CostCenter",
              "Project",
              "ProjectElement",
              "Process",
              "FixedAssetClass"
            ]
          },
          { columns: ["id", "entityType"] }
        )
    ]);

    if (purchaseInvoice.error)
      throw new Error("Failed to fetch purchaseInvoice");
    if (!purchaseInvoice.data)
      throw new NotFoundError({ message: "Purchase invoice not found" });
    if (purchaseInvoiceLines.error)
      throw new Error("Failed to fetch receipt lines");

    // Before accounting is enabled a past date loads an opening invoice
    // (`backdatedPostingDate`), unless the caller would rather post today.
    const opening = postingStatus !== "Posted" && !ifDateRefused;
    const backdatedTo = opening
      ? backdatedPostingDate(ctx, {
          requested: requestedPostingDate,
          today,
          postingStatus
        })
      : null;

    // Funds are released only against approved, released purchase orders
    // whose totals are within their approved amounts. Here, not in the
    // service function, so every caller of the posting (the Ramp bill sync
    // included) is held to it. Posting would otherwise also set an
    // unapproved order's status to a released one.
    const fundsRefused = await purchaseOrderFundsGate(
      ctx,
      purchaseInvoiceLines.data.map((line) => line.purchaseOrderId),
      {
        intent: "invoice",
        purchaseOrderLineIds: purchaseInvoiceLines.data.map(
          (line) => line.purchaseOrderLineId
        )
      }
    );
    // 422: a rule refusal, in the gate's own words, for every caller.
    if (fundsRefused) throw new RuleError({ message: fundsRefused.message });

    if (purchaseInvoiceDelivery.error)
      throw new Error("Failed to fetch purchase invoice delivery");

    if (dimensions.error) {
      postPurchaseInvoiceLogger.error("Failed to fetch dimensions", {
        error: dimensions.error
      });
    }

    const dimensionMap = new Map<string, string>();
    for (const dim of dimensions.data ?? []) {
      if (dim.entityType) dimensionMap.set(dim.entityType, dim.id);
    }

    const itemIds = purchaseInvoiceLines.data.reduce<string[]>(
      (acc, invoiceLine) => {
        if (invoiceLine.itemId && !acc.includes(invoiceLine.itemId)) {
          acc.push(invoiceLine.itemId);
        }
        return acc;
      },
      []
    );

    const [items, itemCosts, purchaseOrderLines, supplier] = await inOrder([
      () =>
        many(
          db,
          "item",
          { id: itemIds, companyId },
          {
            columns: [
              "id",
              "itemTrackingType",
              "readableIdWithRevision",
              "replenishmentSystem"
            ]
          }
        ),
      () =>
        many(
          db,
          "itemCost",
          { itemId: itemIds },
          { columns: ["itemId", "itemPostingGroupId", "costingMethod"] }
        ),
      () =>
        many(db, "purchaseOrderLine", {
          id: purchaseInvoiceLines.data.reduce<string[]>((acc, invoiceLine) => {
            if (
              invoiceLine.purchaseOrderLineId &&
              !acc.includes(invoiceLine.purchaseOrderLineId)
            ) {
              acc.push(invoiceLine.purchaseOrderLineId);
            }
            return acc;
          }, [])
        }),
      () =>
        single(db, "supplier", {
          id: purchaseInvoice.data?.supplierId ?? "",
          companyId
        })
    ]);
    if (items.error) throw new Error("Failed to fetch items");
    if (itemCosts.error) throw new Error("Failed to fetch item costs");
    if (purchaseOrderLines.error)
      throw new Error("Failed to fetch purchase order lines");
    if (supplier.error) throw new Error("Failed to fetch supplier");

    const journalLinesByPurchaseOrderLine = await loadUninvoicedReceiptLines(
      db,
      companyId,
      purchaseOrderLines.data
    );

    // The amounts on a tax point (the date issued, else the posting date),
    // read once for each: the date rule costs the invoice on the date asked
    // for, and the post on the date it takes.
    const invoiceDateIssued = purchaseInvoice.data.dateIssued;
    const amountInputs = {
      companyId,
      lines: purchaseInvoiceLines.data,
      exchangeRate: purchaseInvoice.data.exchangeRate ?? 1,
      supplierShippingCost:
        purchaseInvoiceDelivery.data.supplierShippingCost ?? 0
    };
    const amountsByTaxPoint = new Map<
      string,
      ReturnType<typeof loadPurchasePostingAmounts>
    >();
    const amountsOn = (taxPointDate: string) => {
      const amounts =
        amountsByTaxPoint.get(taxPointDate) ??
        loadPurchasePostingAmounts(db, { ...amountInputs, taxPointDate });
      amountsByTaxPoint.set(taxPointDate, amounts);
      return amounts;
    };

    // After accounting is enabled, a past date is the day the supplier issued
    // the invoice: it books in that day's open period. Decided here, from the
    // receipts the journal clears and before any row that carries the date.
    const { pastDate, refused: refusedDate } = opening
      ? { pastDate: null, refused: undefined }
      : await resolvePurchasePostingDate(ctx, db, {
          requested: requestedPostingDate,
          today,
          cutoverDate,
          ifDateRefused,
          lines: (requestedDate) =>
            loadPurchaseDateLines(
              db,
              companyId,
              purchaseInvoiceLines.data,
              async () => ({
                amountsByLineId: (
                  await amountsOn(invoiceDateIssued ?? requestedDate)
                ).amountsByLineId,
                purchaseOrderLines: purchaseOrderLines.data,
                receiptLines: journalLinesByPurchaseOrderLine
              })
            )
        });
    const postingDate = backdatedTo ?? pastDate ?? today;
    // A date the caller chose and the post keeps: its period is held open
    // until commit.
    const requestedPeriodDate =
      postingStatus === "Posted" && !refusedDate
        ? requestedPostingDate
        : undefined;
    // The supplier's own date is kept; an invoice with none takes the past
    // date it posts on.
    const dateIssued = backdatedTo
      ? backdatedIssueDate(invoiceDateIssued, backdatedTo)
      : (invoiceDateIssued ?? pastDate);
    const { taxCodes, amountsByLineId } = await amountsOn(
      dateIssued ?? postingDate
    );

    // Detect the buyer side of an intercompany transaction. The sister supplier
    // row carries intercompanyCompanyId when both companies belong to a group.
    // post-sales-invoice records the seller side; this records the buyer side,
    // so runIntercompanyMatching can pair them for consolidation.
    const isIntercompany = supplier.data.intercompanyCompanyId != null;
    const intercompanyPartnerId = isIntercompany
      ? supplier.data.intercompanyCompanyId
      : null;

    // Keep the existing pre-tax matching basis in the document currency named
    // on the trade. Supplier fields retain that denomination; generated unitPrice
    // and shippingCost are base and must not be labelled as document amounts.
    const intercompanyAmount = [...amountsByLineId.values()].reduce(
      (total, amounts) => total + amounts.intercompanyDocumentAmount,
      0
    );

    const purchaseOrders = await many(db, "purchaseOrder", {
      purchaseOrderId: purchaseOrderLines.data.reduce<string[]>(
        (acc, purchaseOrderLine) => {
          if (
            purchaseOrderLine.purchaseOrderId &&
            !acc.includes(purchaseOrderLine.purchaseOrderId)
          ) {
            acc.push(purchaseOrderLine.purchaseOrderId);
          }
          return acc;
        },
        []
      ),
      companyId
    });

    if (purchaseOrders.error)
      throw new Error("Failed to fetch purchase orders");

    const costLedgerInserts: Database["public"]["Tables"]["costLedger"]["Insert"][] =
      [];

    // A Construction in Progress asset records every posting that adds to its
    // acquisition cost as a CIP cost row. Written inside the transaction, after
    // the journal, so it can carry the journal id.
    const cipCostInserts: Omit<
      Database["public"]["Tables"]["fixedAssetCipCost"]["Insert"],
      "journalId"
    >[] = [];

    const processIdByJobOperationId = new Map<string, string>();
    {
      const jobOpIds = purchaseOrderLines.data
        .map((pol) => pol.jobOperationId)
        .filter((id): id is string => !!id);
      if (jobOpIds.length > 0) {
        const jobOps = await many(
          db,
          "jobOperation",
          { companyId, id: jobOpIds },
          { columns: ["id", "processId"] }
        );
        for (const op of jobOps.data ?? []) {
          if (op.processId) processIdByJobOperationId.set(op.id, op.processId);
        }
      }
    }

    const receiptLineInserts: Omit<
      Database["public"]["Tables"]["receiptLine"]["Insert"],
      "receiptId"
    >[] = [];

    const itemLedgerInserts: Database["public"]["Tables"]["itemLedger"]["Insert"][] =
      [];
    // What the journal books to an Average item's inventory, per line.
    const averageCostChanges: AverageCostChange[] = [];

    const purchaseInvoiceLinesByPurchaseOrderLine =
      purchaseInvoiceLines.data.reduce<
        Record<
          string,
          Database["public"]["Tables"]["purchaseInvoiceLine"]["Row"]
        >
      >((acc, invoiceLine) => {
        if (invoiceLine.purchaseOrderLineId) {
          acc[invoiceLine.purchaseOrderLineId] = invoiceLine;
        }
        return acc;
      }, {});

    const purchaseOrderLineUpdates = purchaseOrderLines.data.reduce<
      Record<
        string,
        Database["public"]["Tables"]["purchaseOrderLine"]["Update"]
      >
    >((acc, purchaseOrderLine) => {
      const invoiceLine =
        purchaseInvoiceLinesByPurchaseOrderLine[purchaseOrderLine.id];
      if (
        invoiceLine &&
        invoiceLine.quantity &&
        purchaseOrderLine.purchaseQuantity &&
        purchaseOrderLine.purchaseQuantity > 0
      ) {
        const newQuantityInvoiced =
          (purchaseOrderLine.quantityInvoiced ?? 0) + invoiceLine.quantity;

        // Short-close aware: a line whose receiving was stopped is fully
        // invoiced once the received (not ordered) quantity is billed.
        const invoicedComplete =
          purchaseOrderLine.invoicedComplete ||
          invoiceLine.quantity >=
            getRemainingQuantityToInvoice(purchaseOrderLine);

        return {
          ...acc,
          [purchaseOrderLine.id]: {
            quantityInvoiced: newQuantityInvoiced,
            invoicedComplete,
            purchaseOrderId: purchaseOrderLine.purchaseOrderId
          }
        };
      }

      return acc;
    }, {});

    // Get account defaults (once for all lines)
    const accountDefaults = await getDefaultPostingGroup(db, companyId);
    if (accountDefaults.error || !accountDefaults.data) {
      throw new Error("Error getting account defaults");
    }

    // For IC transactions, book the payable to Inter-Company Payables instead of
    // regular AP — the mirror of post-sales-invoice's IC Receivables swap. Resolve
    // it from accountDefault (stable id), not by account number. An empty IC
    // default falls back to regular payables.
    const payables = isIntercompany
      ? resolveDefaultAccount(
          accountDefaults.data,
          "intercompanyPayablesAccount",
          postingStatus
        )
      : {
          accountId: accountDefaults.data.payablesAccount,
          accountDefaultRole: null
        };
    const payablesAccountId = payables.accountId;

    const purchaseOrderLineOf = (id: string | null) =>
      purchaseOrderLines.data.find((line) => line.id === id);
    const itemOf = (itemId: string | null): PurchaseInvoiceItem => {
      const item = items.data.find((row) => row.id === itemId);
      const itemCost = itemCosts.data.find((row) => row.itemId === itemId);
      return {
        itemId,
        itemTrackingType: item?.itemTrackingType ?? null,
        replenishmentSystem: item?.replenishmentSystem ?? null,
        itemPostingGroupId: itemCost?.itemPostingGroupId ?? null,
        // An item with no cost record posts as FIFO.
        costingMethod: itemCost?.costingMethod ?? "FIFO"
      };
    };
    // The receipt layers a received line's variance may write up, read once
    // for the invoice: the layers of the line's item on the receipts of its
    // PO line, and the on-hand quantity of an item whose receipts wrote none.
    const layerLines = purchaseInvoiceLines.data.filter((invoiceLine) => {
      if (!isItemLineType(invoiceLine.invoiceLineType) || !invoiceLine.itemId) {
        return false;
      }
      const purchaseOrderLine = purchaseOrderLineOf(
        invoiceLine.purchaseOrderLineId
      );
      if (!purchaseOrderLine) return false;
      const { quantityReceived, quantityInvoiced } =
        inventoryQuantities(purchaseOrderLine);
      return (
        quantityReceived > quantityInvoiced &&
        usesReceiptLayers(
          itemOf(invoiceLine.itemId),
          !!purchaseOrderLine.jobOperationId
        )
      );
    });
    const receiptIdsByPurchaseOrderLine = new Map<string, Set<string>>();
    if (layerLines.length > 0) {
      const receiptLines = await selectRows(
        db,
        "receiptLine",
        {
          lineId: [
            ...new Set(
              layerLines.map((line) => line.purchaseOrderLineId as string)
            )
          ],
          companyId
        },
        { columns: ["lineId", "receiptId"] }
      );
      for (const { lineId, receiptId } of receiptLines) {
        if (!lineId || !receiptId) continue;
        const receiptIds = receiptIdsByPurchaseOrderLine.get(lineId);
        if (receiptIds) receiptIds.add(receiptId);
        else receiptIdsByPurchaseOrderLine.set(lineId, new Set([receiptId]));
      }
    }
    const layerReceiptIds = [
      ...new Set(
        [...receiptIdsByPurchaseOrderLine.values()].flatMap((ids) => [...ids])
      )
    ];
    const receiptLayers =
      layerReceiptIds.length > 0
        ? await selectRows(
            db,
            "costLedger",
            {
              documentType: "Purchase Receipt",
              documentId: layerReceiptIds,
              itemId: [
                ...new Set(layerLines.map((line) => line.itemId as string))
              ],
              adjustment: false,
              companyId
            },
            {
              columns: [
                "id",
                "documentId",
                "itemId",
                "quantity",
                "remainingQuantity",
                "projectId"
              ],
              orderBy: ["postingDate", "createdAt"]
            }
          )
        : [];
    const layersByInvoiceLine = new Map(
      layerLines.map((invoiceLine) => {
        const receiptIds = receiptIdsByPurchaseOrderLine.get(
          invoiceLine.purchaseOrderLineId as string
        );
        return [
          invoiceLine.id,
          receiptLayers
            .filter(
              (layer) =>
                layer.itemId === invoiceLine.itemId &&
                !!layer.documentId &&
                !!receiptIds?.has(layer.documentId)
            )
            .map((layer) => ({
              id: layer.id,
              quantity: Number(layer.quantity),
              remainingQuantity: Number(layer.remainingQuantity ?? 0),
              projectId: layer.projectId
            }))
        ];
      })
    );
    // The on-hand of an item whose receipts wrote no layer, and of an
    // Average item, whose layers are never drawn down.
    const onHandItemIds = [
      ...new Set(
        layerLines
          .filter(
            (line) =>
              layersByInvoiceLine.get(line.id)?.length === 0 ||
              itemOf(line.itemId).costingMethod === "Average"
          )
          .map((line) => line.itemId as string)
      )
    ];
    const onHand =
      onHandItemIds.length > 0
        ? await db
            .selectFrom("itemLedger")
            .select((eb) => [
              "itemId",
              eb.fn.sum<number>("quantity").as("quantity")
            ])
            .where("itemId", "in", onHandItemIds)
            .where("companyId", "=", companyId)
            .groupBy("itemId")
            .execute()
        : [];
    const onHandByItem = new Map(
      onHand.map((row) => [row.itemId, Number(row.quantity ?? 0)])
    );

    const glAccountIds = [
      ...new Set(
        purchaseInvoiceLines.data.flatMap((line) =>
          line.invoiceLineType === "G/L Account" && line.accountId
            ? [line.accountId]
            : []
        )
      )
    ];
    const glAccounts =
      glAccountIds.length > 0
        ? await selectRows(
            db,
            "account",
            { companyGroupId: companyGroupId!, id: glAccountIds },
            { columns: ["id", "name", "class", "isGroup"] }
          )
        : [];

    type FixedAssetRow = Pick<
      rows.Tables["fixedAsset"]["Row"],
      | "id"
      | "status"
      | "acquisitionDate"
      | "acquisitionCost"
      | "locationId"
      | "fixedAssetClassId"
    > & {
      fixedAssetClass: Pick<
        rows.Tables["fixedAssetClass"]["Row"],
        "assetAccountId" | "isConstructionInProgress"
      > | null;
    };
    const fixedAssetIds = [
      ...new Set(
        purchaseInvoiceLines.data.flatMap((line) =>
          line.invoiceLineType === "Fixed Asset" && line.assetId
            ? [line.assetId]
            : []
        )
      )
    ];
    const fixedAssets =
      fixedAssetIds.length > 0
        ? await selectRows<"fixedAsset", FixedAssetRow>(
            db,
            "fixedAsset",
            { companyId, id: fixedAssetIds },
            {
              columns: [
                "id",
                "status",
                "acquisitionDate",
                "acquisitionCost",
                "locationId",
                "fixedAssetClassId"
              ],
              embed: {
                fixedAssetClass: {
                  table: "fixedAssetClass",
                  via: "fixedAssetClassId",
                  columns: ["assetAccountId", "isConstructionInProgress"]
                }
              }
            }
          )
        : [];
    const fixedAssetById = new Map(
      fixedAssets.map((asset) => [asset.id, asset])
    );

    // Lines charged to a non-Statistical project debit its account. A
    // purchase order line its receipt already charged writes only its price
    // variance here.
    const projectCharges = await loadInvoiceProjectCharges(db, companyId, {
      invoiceLines: purchaseInvoiceLines.data,
      purchaseOrderLines: purchaseOrderLines.data,
      postingDate
    });

    // Lease lines: the leases, payment rows and lease accounts they name.
    const leaseFacts = await loadLeasePostingFacts(db, {
      companyId,
      companyGroupId: companyGroupId!,
      defaults: accountDefaults.data,
      lines: purchaseInvoiceLines.data.filter(
        (line) => line.invoiceLineType === "Lease"
      )
    });

    // The facts of each line, in order. A line the journal cannot be built
    // from is refused here.
    const postingLines: PurchaseInvoicePostingLine[] = [];
    for (const invoiceLine of purchaseInvoiceLines.data) {
      if (invoiceLine.invoiceLineType === "Comment") continue;
      const base = {
        id: invoiceLine.id,
        invoiceLineType: invoiceLine.invoiceLineType,
        locationId: invoiceLine.locationId ?? null,
        amounts: amountsByLineId.get(invoiceLine.id)!
      };

      if (isItemLineType(invoiceLine.invoiceLineType)) {
        const item = itemOf(invoiceLine.itemId ?? null);
        if (invoiceLine.purchaseOrderLineId === null) {
          postingLines.push({
            ...base,
            kind: "direct",
            item,
            receivedWithInvoice: !skipReceiptPost
          });
          continue;
        }
        const purchaseOrderLine = purchaseOrderLineOf(
          invoiceLine.purchaseOrderLineId
        );
        postingLines.push({
          ...base,
          kind: "ordered",
          item,
          purchaseOrderLine: {
            purchaseOrderLineId: invoiceLine.purchaseOrderLineId,
            ...inventoryQuantities(purchaseOrderLine),
            receiptGroups: receiptGroups(
              journalLinesByPurchaseOrderLine[
                invoiceLine.purchaseOrderLineId
              ] ?? []
            ),
            isOutsideProcessing: !!purchaseOrderLine?.jobOperationId,
            planningGroupId: purchaseOrderLine?.planningGroupId ?? null,
            processId: purchaseOrderLine?.jobOperationId
              ? (processIdByJobOperationId.get(
                  purchaseOrderLine.jobOperationId
                ) ?? null)
              : null,
            coverage: {
              receiptLayers: layersByInvoiceLine.get(invoiceLine.id) ?? [],
              onHandQuantity: invoiceLine.itemId
                ? (onHandByItem.get(invoiceLine.itemId) ?? 0)
                : 0
            }
          }
        });
        continue;
      }

      switch (invoiceLine.invoiceLineType) {
        case "Fixed Asset": {
          // Silently skipping would credit less to AP than the invoice total
          // the payment flow is allowed to apply against.
          if (!invoiceLine.assetId) {
            throw new Error(
              `Fixed Asset invoice line ${invoiceLine.id} has no asset selected`
            );
          }
          const purchaseOrderLine = purchaseOrderLineOf(
            invoiceLine.purchaseOrderLineId
          );
          const asset = fixedAssetById.get(invoiceLine.assetId);
          const wasReceived =
            !!invoiceLine.purchaseOrderLineId &&
            (purchaseOrderLine?.quantityReceived ?? 0) > 0;
          if (!wasReceived && !asset) {
            throw new Error("Failed to fetch fixed asset");
          }
          postingLines.push({
            ...base,
            kind: "fixedAsset",
            purchaseOrderLineId: invoiceLine.purchaseOrderLineId,
            purchaseOrderLineLocationId: purchaseOrderLine?.locationId ?? null,
            assetLocationId: asset?.locationId ?? null,
            fixedAssetClassId: asset?.fixedAssetClassId ?? null,
            acquisition: wasReceived
              ? {
                  receiptCost: fixedAssetReceiptCost(
                    journalLinesByPurchaseOrderLine[
                      invoiceLine.purchaseOrderLineId!
                    ] ?? []
                  )
                }
              : { assetAccountId: asset!.fixedAssetClass!.assetAccountId }
          });
          break;
        }
        case "G/L Account": {
          const account = glAccounts.find(
            (row) => row.id === invoiceLine.accountId
          );
          if (!account) throw new Error("Failed to fetch account");
          if (account.isGroup)
            throw new Error("Cannot post to a group account");
          postingLines.push({
            ...base,
            kind: "glAccount",
            purchaseOrderLineId: invoiceLine.purchaseOrderLineId,
            account,
            costCenterId: invoiceLine.costCenterId ?? null,
            projectId: invoiceLine.projectId ?? null,
            projectElementId: invoiceLine.projectElementId ?? null
          });
          break;
        }
        case "Lease": {
          postingLines.push({
            ...base,
            kind: "lease",
            ...resolveLeasePostingLine(invoiceLine, base.amounts, leaseFacts)
          });
          break;
        }
        default:
          throw new Error("Unsupported invoice line type");
      }
    }

    const posting = buildPurchaseInvoicePostingLines({
      invoice: {
        id: purchaseInvoice.data.id,
        supplierId: purchaseInvoice.data.supplierId,
        supplierReference: purchaseInvoice.data.supplierReference
      },
      supplierTypeId: supplier.data.supplierTypeId ?? null,
      accounts: accountDefaults.data,
      payables,
      lines: postingLines,
      taxAccountClasses: await loadTaxAccountClasses(db, {
        companyId,
        defaults: accountDefaults.data,
        taxCodes
      }),
      projectCharges
    });
    const journalLineInserts = posting.lines.map(
      ({ dimensions: _dimensions, ...line }) => ({ ...line, companyId })
    );

    // What the journal decided, written to the receipts, ledgers, layers
    // and fixed assets.
    for (const invoiceLine of purchaseInvoiceLines.data) {
      if (invoiceLine.invoiceLineType === "Comment") continue;
      const postingAmounts = amountsByLineId.get(invoiceLine.id)!;
      const {
        inventoryQuantity: invoiceLineQuantityInInventoryUnit,
        totalBaseCost: totalLineCostWithWeightedShipping,
        inventoryUnitCost: invoiceLineUnitCostInInventoryUnit
      } = postingAmounts;
      const received = posting.receivedVariances.get(invoiceLine.id);

      if (isItemLineType(invoiceLine.invoiceLineType)) {
        const item = items.data.find((item) => item.id === invoiceLine.itemId);
        const itemTrackingType = item?.itemTrackingType ?? "Inventory";

        postPurchaseInvoiceLogger.debug("Resolved the invoice line item", {
          invoiceLineItemId: invoiceLine.itemId,
          foundItem: item,
          itemTrackingType,
          requiresSerialTracking: itemTrackingType === "Serial",
          requiresBatchTracking: itemTrackingType === "Batch"
        });

        // With no PO line the invoice receives the part itself.
        if (invoiceLine.purchaseOrderLineId === null) {
          // A stocked item charged to a project with project stock enters
          // that project's stock (Projects Phase 2a).
          const directStockStripe =
            itemTrackingType === "Non-Inventory"
              ? null
              : projectCharges.stockStripe(invoiceLine.id);
          // Services are never received, so they must not materialize a
          // receipt document — only the expense + AP entries.
          if (invoiceLine.invoiceLineType !== "Service") {
            if (
              skipReceiptPost &&
              !invoiceLine.locationId &&
              itemTrackingType !== "Non-Inventory"
            ) {
              // Receipts are per location: with none, the goods could never
              // be received and their cost would stay in work in process.
              throw new ValidationError({
                message: `${item?.readableIdWithRevision ?? "A line"}: set a location on its line, so it can be received.`
              });
            }
            receiptLineInserts.push({
              itemId: invoiceLine.itemId!,
              lineId: invoiceLine.id,
              orderQuantity: invoiceLineQuantityInInventoryUnit,
              outstandingQuantity: invoiceLineQuantityInInventoryUnit,
              receivedQuantity: invoiceLineQuantityInInventoryUnit,
              locationId: invoiceLine.locationId,
              storageUnitId: invoiceLine.storageUnitId,
              unitOfMeasure: invoiceLine.inventoryUnitOfMeasureCode ?? "EA",
              unitPrice: invoiceLineUnitCostInInventoryUnit,
              requiresSerialTracking: itemTrackingType === "Serial",
              requiresBatchTracking: itemTrackingType === "Batch",
              createdBy: invoiceLine.createdBy,
              companyId
            });
          }

          // Only create item ledger entries if the receipt is being posted
          // (not when skipReceiptPost is true, as entries will be created when the receipt is posted later)
          if (itemTrackingType === "Inventory" && !skipReceiptPost) {
            averageCostChanges.push({
              itemId: invoiceLine.itemId!,
              quantity: invoiceLineQuantityInInventoryUnit,
              value: totalLineCostWithWeightedShipping
            });
            itemLedgerInserts.push({
              postingDate,
              itemId: invoiceLine.itemId!,
              quantity: round(invoiceLineQuantityInInventoryUnit),
              locationId: invoiceLine.locationId,
              storageUnitId: invoiceLine.storageUnitId,
              entryType: "Positive Adjmt.",
              documentType: "Purchase Receipt",
              documentId: purchaseInvoice.data?.id ?? undefined,
              externalDocumentId:
                purchaseInvoice.data?.supplierReference ?? undefined,
              projectId: directStockStripe,
              createdBy: userId,
              companyId
            });
          }

          // Services are never stocked — a cost ledger layer would pollute
          // inventory valuation, so only the journal entries apply.
          if (invoiceLine.invoiceLineType !== "Service") {
            costLedgerInserts.push({
              itemLedgerType: "Purchase",
              costLedgerType: "Direct Cost",
              adjustment: false,
              documentType: "Purchase Invoice",
              documentId: purchaseInvoice.data?.id ?? undefined,
              externalDocumentId:
                purchaseInvoice.data?.supplierReference ?? undefined,
              itemId: invoiceLine.itemId,
              quantity: round(invoiceLineQuantityInInventoryUnit),
              nominalCost: postingAmounts.nominalBaseCost,
              cost: round(totalLineCostWithWeightedShipping),
              remainingQuantity: round(invoiceLineQuantityInInventoryUnit),
              supplierId: purchaseInvoice.data?.supplierId,
              projectId: directStockStripe,
              companyId,
              postingDate
            });
          }
          continue;
        }

        // The receipt is the sole creator of purchase cost layers; this
        // invoice adjusts the receipt's layers instead of creating its own.
        if (!received) continue;

        // The on-hand share the journal writes up inventory with.
        if (
          invoiceLine.itemId &&
          Math.abs(received.allocation.inventoryShare) > VARIANCE_THRESHOLD
        ) {
          averageCostChanges.push({
            itemId: invoiceLine.itemId,
            quantity: 0,
            value: round(received.allocation.inventoryShare)
          });
        }

        // Subledger: adjustment child rows on the covered layers, consumed
        // alongside their parent by calculateCOGS. A child carries its
        // parent layer's stock stripe.
        for (const entry of received.allocation.perLayer) {
          costLedgerInserts.push({
            itemLedgerType: "Purchase",
            costLedgerType: "Direct Cost",
            adjustment: true,
            appliesToCostLedgerId: entry.costLedgerId,
            documentType: "Purchase Invoice",
            documentId: purchaseInvoice.data?.id ?? undefined,
            externalDocumentId:
              purchaseInvoice.data?.supplierReference ?? undefined,
            itemId: invoiceLine.itemId,
            quantity: round(entry.appliedQuantity),
            nominalCost: round(entry.adjustmentCost),
            cost: round(entry.adjustmentCost),
            remainingQuantity: round(entry.appliedQuantity),
            supplierId: purchaseInvoice.data?.supplierId,
            projectId: entry.projectId ?? null,
            companyId,
            postingDate
          });
        }

        // Legacy self-heal: goods received before receipt-created layers
        // shipped. The layer only represents stock still on hand, at
        // receipt cost plus its share of the variance — the consumed
        // remainder's variance is PPV and must not become consumable
        // subledger value.
        const coveredQuantity = received.selfHealQuantity;
        if (coveredQuantity > 0) {
          const coverageRatio = coveredQuantity / received.quantity;
          costLedgerInserts.push({
            itemLedgerType: "Purchase",
            costLedgerType: "Direct Cost",
            adjustment: false,
            documentType: "Purchase Receipt",
            documentId: purchaseInvoice.data?.id ?? undefined,
            externalDocumentId:
              purchaseInvoice.data?.supplierReference ?? undefined,
            itemId: invoiceLine.itemId,
            quantity: round(coveredQuantity),
            nominalCost: round(
              coveredQuantity * invoiceLineUnitCostInInventoryUnit
            ),
            cost: round(
              received.receiptCost * coverageRatio +
                received.allocation.inventoryShare
            ),
            remainingQuantity: round(coveredQuantity),
            supplierId: purchaseInvoice.data?.supplierId,
            projectId: projectCharges.stockStripe(invoiceLine.id),
            companyId,
            postingDate
          });
        }
        continue;
      }

      if (invoiceLine.invoiceLineType !== "Fixed Asset") continue;
      const assetId = invoiceLine.assetId!;
      const asset = fixedAssetById.get(assetId);

      if (received) {
        // Received: a variance changes the asset's acquisition cost.
        const { variance } = received;
        if (Math.abs(variance) > 0.005 && asset) {
          const assetRecord = fixedAssetWrites.overlay(assetId, {
            ...asset
          });
          fixedAssetWrites.patch(assetId, {
            acquisitionCost: Number(assetRecord.acquisitionCost) + variance,
            updatedBy: userId
          });

          if (asset.fixedAssetClass?.isConstructionInProgress) {
            cipCostInserts.push({
              fixedAssetId: assetId,
              sourceType: "Purchase Invoice",
              sourceDocumentId: invoiceId,
              sourceDocumentLineId: invoiceLine.id,
              amount: round(variance),
              costDate: postingDate,
              companyId,
              createdBy: userId
            });
          }
        }
        continue;
      }

      // Direct invoice (no prior receipt) — full acquisition
      const assetRecord = fixedAssetWrites.overlay(assetId, { ...asset! });
      const isConstructionInProgress = Boolean(
        assetRecord.fixedAssetClass?.isConstructionInProgress
      );
      const updateData: Database["public"]["Tables"]["fixedAsset"]["Update"] = {
        acquisitionCost:
          (Number(assetRecord.acquisitionCost) ?? 0) +
          totalLineCostWithWeightedShipping,
        updatedBy: userId
      };
      if (!assetRecord.acquisitionDate) {
        updateData.acquisitionDate = postingDate;
      }
      // The depreciation start date stays null: an asset depreciates from
      // the day it is placed in service, a CIP asset from its capitalization.
      if (assetRecord.status === "Draft") {
        updateData.status = isConstructionInProgress
          ? "Under Construction"
          : "Active";
      }

      if (invoiceLine.locationId) {
        updateData.locationId = invoiceLine.locationId;
      }

      fixedAssetWrites.patch(assetId, updateData);

      if (isConstructionInProgress) {
        cipCostInserts.push({
          fixedAssetId: assetId,
          sourceType: "Purchase Invoice",
          sourceDocumentId: invoiceId,
          sourceDocumentLineId: invoiceLine.id,
          amount: round(totalLineCostWithWeightedShipping),
          costDate: postingDate,
          companyId,
          createdBy: userId
        });
      }
    }

    if (backdatedTo) {
      refuseBackdatedInvoice({
        billsOrderLine: purchaseInvoiceLines.data.some(
          (line) => !!line.purchaseOrderLineId
        ),
        // A lease line settles a lease payment row, and a project charge
        // posts to the project's ledger; both hold their own dates.
        billsLeaseRentalServiceOrProject:
          purchaseInvoiceLines.data.some(
            (line) => line.invoiceLineType === "Lease"
          ) ||
          posting.projectDrafts.some((draft) => !draft.fixedAssetId) ||
          (posting.projectDrafts.length === 0 &&
            purchaseInvoiceLines.data.some((line) => !!line.projectId)),
        schedulesRevenue: false,
        movesStock:
          receiptLineInserts.length > 0 ||
          itemLedgerInserts.length > 0 ||
          costLedgerInserts.length > 0,
        // A line charged to a Capitalize project raises its asset's cost.
        changesAsset:
          fixedAssetWrites.staged ||
          posting.projectDrafts.some((draft) => !!draft.fixedAssetId) ||
          purchaseInvoiceLines.data.some(
            (line) => line.invoiceLineType === "Fixed Asset"
          )
      });
    }

    // A Provisional journal has no accounting period.
    // Hold an explicitly chosen date's period open until commit.
    const currentPeriodId =
      postingStatus === "Posted" && !requestedPeriodDate
        ? await getCurrentAccountingPeriod(companyId, db, postingDate)
        : null;

    const createdReceiptIds: string[] = [];
    const invoicePurchaseOrderIds = purchaseInvoiceLines.data
      .map((line) => line.purchaseOrderId)
      .filter((id): id is string => Boolean(id));
    const invoicePurchaseOrderLineIds = purchaseInvoiceLines.data
      .map((line) => line.purchaseOrderLineId)
      .filter((id): id is string => Boolean(id));

    await db.transaction().execute(async (trx) => {
      await lockPostable(trx, "purchaseInvoice", invoiceId, companyId);
      await assertPostingStatusUnchanged(trx, companyId, postingStatus);
      const accountingPeriodId = requestedPeriodDate
        ? await confirmInvoicePostingPeriod(trx, companyId, requestedPeriodDate)
        : currentPeriodId;

      // The gate above ran before this transaction. Lock the invoice's orders
      // and check again: an edit that sent one back to approval in between
      // either committed first (and is refused here) or waits on this lock,
      // since a re-submit locks the order before it changes the status.
      if (
        invoicePurchaseOrderIds.length > 0 ||
        invoicePurchaseOrderLineIds.length > 0
      ) {
        await trx
          .selectFrom("purchaseOrder")
          .select("id")
          .where("companyId", "=", companyId)
          .where((eb) =>
            eb.or([
              eb("id", "in", [...invoicePurchaseOrderIds, ""]),
              eb("id", "in", (sub) =>
                sub
                  .selectFrom("purchaseOrderLine")
                  .select("purchaseOrderId")
                  .where("companyId", "=", companyId)
                  .where("id", "in", [...invoicePurchaseOrderLineIds, ""])
              )
            ])
          )
          .orderBy("id")
          .forUpdate()
          .execute();
        const lockedFundsRefused = await purchaseOrderFundsGate(
          ctx,
          invoicePurchaseOrderIds,
          {
            intent: "invoice",
            purchaseOrderLineIds: invoicePurchaseOrderLineIds
          }
        );
        if (lockedFundsRefused) {
          throw new RuleError({ message: lockedFundsRefused.message });
        }
      }
      await lockOrderLinesAsRead(
        trx,
        "purchaseOrderLine",
        companyId,
        purchaseOrderLines.data,
        "A purchase order line changed while this invoice was posting. Post the invoice again."
      );

      await fixedAssetWrites.apply(trx, companyId);
      if (receiptLineInserts.length > 0) {
        const receiptLinesGroupedByLocationId = receiptLineInserts.reduce<
          Record<string, typeof receiptLineInserts>
        >((acc, line) => {
          if (line.locationId) {
            if (line.locationId in acc) {
              acc[line.locationId]!.push(line);
            } else {
              acc[line.locationId] = [line];
            }
          }

          return acc;
        }, {});

        for await (const [locationId, receiptLines] of Object.entries(
          receiptLinesGroupedByLocationId
        )) {
          const readableReceiptId = await getNextSequence(
            trx,
            "receipt",
            companyId
          );
          const receipt = await trx
            .insertInto("receipt")
            .values({
              receiptId: readableReceiptId,
              locationId,
              sourceDocument: "Purchase Invoice",
              sourceDocumentId: purchaseInvoice.data!.id,
              sourceDocumentReadableId: purchaseInvoice.data!.invoiceId,
              externalDocumentId: purchaseInvoice.data!.supplierReference,
              supplierId: purchaseInvoice.data!.supplierId,
              status: skipReceiptPost ? "Draft" : "Posted",
              postingDate: skipReceiptPost ? null : postingDate,
              postedBy: skipReceiptPost ? null : userId,
              invoiced: true,
              companyId,
              createdBy: purchaseInvoice.data!.createdBy
            })
            .returning(["id"])
            .execute();

          const receiptId = receipt[0]!.id;
          if (!receiptId) throw new Error("Failed to insert receipt");
          createdReceiptIds.push(receiptId);

          await trx
            .insertInto("receiptLine")
            .values(
              receiptLines.map((r) => ({
                ...r,
                receiptId: receiptId
              }))
            )
            .returning(["id"])
            .execute();
        }
      }

      await updateRowsById(
        trx,
        "purchaseOrderLine",
        companyId,
        Object.entries(purchaseOrderLineUpdates).map(([id, data]) => ({
          id,
          data
        }))
      );

      const purchaseOrdersUpdated = Object.values(
        purchaseOrderLineUpdates
      ).reduce<string[]>((acc, update) => {
        if (update.purchaseOrderId && !acc.includes(update.purchaseOrderId)) {
          acc.push(update.purchaseOrderId);
        }
        return acc;
      }, []);

      for await (const purchaseOrderId of purchaseOrdersUpdated) {
        const purchaseOrderLines = await trx
          .selectFrom("purchaseOrderLine")
          .select([
            "id",
            "purchaseOrderLineType",
            "invoicedComplete",
            "receivedComplete"
          ])
          .where("purchaseOrderId", "=", purchaseOrderId)
          .execute();

        const areAllLinesInvoiced = purchaseOrderLines.every(
          (line) =>
            line.purchaseOrderLineType === "Comment" || line.invoicedComplete
        );

        const areAllLinesReceived = purchaseOrderLines.every(
          (line) =>
            line.purchaseOrderLineType === "Comment" ||
            line.purchaseOrderLineType === "G/L Account" ||
            line.purchaseOrderLineType === "Service" ||
            line.receivedComplete
        );

        let status: Database["public"]["Tables"]["purchaseOrder"]["Row"]["status"] =
          "To Receive and Invoice";

        if (areAllLinesInvoiced && areAllLinesReceived) {
          status = "Completed";
        } else if (areAllLinesInvoiced) {
          status = "To Receive";
        } else if (areAllLinesReceived) {
          status = "To Invoice";
        }

        // Only a released order follows its lines: a Closed one stays
        // closed, and one waiting for approval is never released by a post.
        await trx
          .updateTable("purchaseOrder")
          .set({
            status
          })
          .where("id", "=", purchaseOrderId)
          .where("companyId", "=", companyId)
          .where(
            "status",
            "in",
            purchaseOrderStatus.from(status, PURCHASE_ORDER_RELEASED_STATUSES)
          )
          .execute();
      }

      let invoiceJournalId: string | null = null;
      let invoiceJournalLineIds: string[] = [];
      if (journalLineInserts.length > 0) {
        const journalEntryId = await getNextSequence(
          trx,
          "journalEntry",
          companyId
        );

        const journal = await trx
          .insertInto("journal")
          .values({
            journalEntryId,
            accountingPeriodId,
            description: `Purchase Invoice ${purchaseInvoice.data?.invoiceId}`,
            postingDate,
            companyId,
            sourceType: "Purchase Invoice",
            status: postingStatus,
            postedAt: datetime.timestamp(),
            postedBy: userId,
            createdBy: userId
          })
          .returning(["id"])
          .execute();

        const journalId = journal[0]!.id;
        if (!journalId) throw new Error("Failed to insert journal");
        invoiceJournalId = journalId;

        const journalLineResults = await trx
          .insertInto("journalLine")
          .values(
            journalLineInserts.map((journalLine) => ({
              ...journalLine,
              journalId
            }))
          )
          .returning(["id"])
          .execute();
        invoiceJournalLineIds = journalLineResults.map((jl) => jl.id);

        // The tax ledger: one row per line per component, from the same
        // split the journal posted (the amounts' tax legs).
        const ledgerCurrencyCode =
          purchaseInvoice.data?.currencyCode ??
          (
            await trx
              .selectFrom("company")
              .select("baseCurrencyCode")
              .where("id", "=", companyId)
              .executeTakeFirstOrThrow()
          ).baseCurrencyCode;
        const taxLedgerRows = buildTaxLedgerRows({
          companyId,
          createdBy: userId,
          source: "Purchase",
          documentType: "Purchase Invoice",
          documentId: invoiceId,
          journalId,
          postingDate,
          supplierId: purchaseInvoice.data?.supplierId ?? null,
          currencyCode: ledgerCurrencyCode,
          exchangeRate: purchaseInvoice.data?.exchangeRate ?? 1,
          currencyDecimals: await currencyDecimals(
            trx,
            companyId,
            ledgerCurrencyCode
          ),
          sign: 1,
          lines: purchaseTaxLedgerLines(
            purchaseInvoiceLines.data,
            amountsByLineId
          )
        });
        if (taxLedgerRows.length > 0) {
          await trx.insertInto("taxLedger").values(taxLedgerRows).execute();
        }

        if (dimensionMap.size > 0) {
          const journalLineDimensionInserts = journalLineDimensionRows({
            journalLineIds: journalLineResults.map((line) => line.id),
            lines: posting.lines,
            dimensionIdByEntity: dimensionMap,
            companyId
          });

          if (journalLineDimensionInserts.length > 0) {
            await trx
              .insertInto("journalLineDimension")
              .values(journalLineDimensionInserts)
              .execute();
          }
        }

        // Record the buyer side of an intercompany transaction (mirrors the
        // seller-side insert in post-sales-invoice) so runIntercompanyMatching can
        // pair the two and generateEliminationEntries can eliminate them for
        // consolidated reporting. Uses the first journal line as the reference,
        // exactly as the sales side does.
        // Keep the first payable as the matching anchor while capturing every
        // actual payable row for elimination of multiline and split receipts.
        const icControlLines = isIntercompany
          ? classifyIntercompanyPostingLines(
              journalLineInserts.map((line, index) => ({
                ...line,
                id: journalLineResults[index]?.id ?? ""
              })),
              posting.lines.map((line) => ({
                itemId: line.dimensions.Item ?? null
              })),
              { controlAccountId: payablesAccountId }
            )
          : [];
        const icJournalLineId = icControlLines[0]?.journalLineId ?? null;
        if (
          isIntercompany &&
          intercompanyPartnerId &&
          companyGroupId &&
          icJournalLineId
        ) {
          const icTxn = await trx
            .insertInto("intercompanyTransaction")
            .values({
              companyGroupId,
              sourceCompanyId: companyId,
              targetCompanyId: intercompanyPartnerId,
              sourceJournalLineId: icJournalLineId,
              amount: round(intercompanyAmount),
              currencyCode: purchaseInvoice.data?.currencyCode ?? "USD",
              description: `Purchase Invoice ${purchaseInvoice.data?.invoiceId}`,
              documentType: "Invoice",
              documentId: purchaseInvoice.data?.id,
              status: "Unmatched"
            })
            .returning(["id"])
            .executeTakeFirstOrThrow();

          // Capture the buyer side's role-classified elimination lines. The
          // profit the consolidation defers is embedded in whatever ASSET the
          // buyer capitalized the goods into — inventory OR a fixed asset — so
          // capture the buyer's actual capitalization account (not the seller's
          // inventory relief, which was the negative-Finished-Goods bug).
          const eliminationLineInserts: Database["public"]["Tables"]["intercompanyEliminationLine"]["Insert"][] =
            icControlLines.map((line) => ({
              ...line,
              companyId,
              intercompanyTransactionId: icTxn.id,
              createdBy: userId
            }));

          // Capitalization is any Asset-class DEBIT the buyer posted for the
          // goods — which excludes GR/IR clearing (a liability) and expensed
          // indirect cost by construction. It lands in two places: on THIS
          // invoice for not-yet-received / fixed-asset-at-invoice lines, and on
          // the linked RECEIPT posting for goods already received (the common
          // path — the invoice only trues up the price variance there).
          const poLineToItem = new Map<string, string | null>();
          for (const line of purchaseInvoiceLines.data) {
            if (line.purchaseOrderLineId)
              poLineToItem.set(line.purchaseOrderLineId, line.itemId ?? null);
          }
          const jlIdToItem = new Map<string, string | null>();
          journalLineResults.forEach((jl, index) => {
            jlIdToItem.set(
              jl.id,
              posting.lines[index]?.dimensions.Item ?? null
            );
          });

          // (i) inline capitalization on this invoice's journal
          const invoiceCapLines = await trx
            .selectFrom("journalLine as jl")
            .innerJoin("journal as j", (join) =>
              join
                .onRef("j.id", "=", "jl.journalId")
                .onRef("j.companyId", "=", "jl.companyId")
            )
            .innerJoin("account as a", "a.id", "jl.accountId")
            .select([
              "jl.id as id",
              "jl.accountId as accountId",
              "jl.amount as amount",
              "jl.quantity as quantity"
            ])
            .where("jl.journalId", "=", journalId)
            .where("jl.companyId", "=", companyId)
            .where("a.class", "=", "Asset")
            .where("jl.amount", ">", 0)
            .where("j.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
            .execute();
          for (const cap of invoiceCapLines) {
            eliminationLineInserts.push({
              companyId,
              intercompanyTransactionId: icTxn.id,
              role: "Capitalization",
              journalLineId: cap.id,
              accountId: cap.accountId!,
              amount: cap.amount ?? 0,
              itemId: jlIdToItem.get(cap.id) ?? null,
              quantity: cap.quantity ?? null,
              createdBy: userId
            });
          }

          // (ii) receipt capitalization (goods received before invoicing)
          const poLineIds = [...poLineToItem.keys()];
          if (poLineIds.length > 0) {
            const receiptLineRows = await trx
              .selectFrom("receiptLine")
              .select(["receiptId", "lineId"])
              .where("lineId", "in", poLineIds)
              .where("companyId", "=", companyId)
              .execute();
            const receiptIds = [
              ...new Set(
                receiptLineRows
                  .map((row) => row.receiptId)
                  .filter((id): id is string => !!id)
              )
            ];
            if (receiptIds.length > 0) {
              const receiptCapLines = await trx
                .selectFrom("journalLine as jl")
                .innerJoin("journal as j", (join) =>
                  join
                    .onRef("j.id", "=", "jl.journalId")
                    .onRef("j.companyId", "=", "jl.companyId")
                )
                .innerJoin("account as a", "a.id", "jl.accountId")
                .select([
                  "jl.id as id",
                  "jl.accountId as accountId",
                  "jl.amount as amount",
                  "jl.quantity as quantity",
                  "jl.documentLineReference as documentLineReference"
                ])
                .where("jl.companyId", "=", companyId)
                .where("jl.documentId", "in", receiptIds)
                .where("a.class", "=", "Asset")
                .where("jl.amount", ">", 0)
                .where("j.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
                .execute();
              for (const cap of receiptCapLines) {
                // documentLineReference is `receipt:<purchaseOrderLineId>`; map
                // it back to the item so on-hand realization can scale the
                // writedown. Fixed assets carry no item -> full deferral.
                let itemId: string | null = null;
                const ref = cap.documentLineReference ?? "";
                if (ref.startsWith("receipt:")) {
                  itemId =
                    poLineToItem.get(ref.slice("receipt:".length)) ?? null;
                }
                eliminationLineInserts.push({
                  companyId,
                  intercompanyTransactionId: icTxn.id,
                  role: "Capitalization",
                  journalLineId: cap.id,
                  accountId: cap.accountId!,
                  amount: cap.amount ?? 0,
                  itemId,
                  quantity: cap.quantity ?? null,
                  createdBy: userId
                });
              }
            }
          }

          if (eliminationLineInserts.length > 0) {
            await trx
              .insertInto("intercompanyEliminationLine")
              .values(eliminationLineInserts)
              .execute();
          }
        }
      }

      const projectLedgerDrafts = posting.projectDrafts;
      if (projectLedgerDrafts.length > 0) {
        await insertProjectLedgerRows(trx, {
          companyId,
          userId,
          rows: projectLedgerDrafts.map((draft) =>
            buildProjectLedgerRow({
              companyId,
              projectId: draft.projectId,
              projectElementId: draft.projectElementId,
              postingDate,
              costType: draft.costType,
              documentType: "Purchase Invoice",
              documentId: invoiceId,
              documentLineId: draft.invoiceLineId,
              itemId: draft.itemId,
              supplierId: purchaseInvoice.data?.supplierId ?? null,
              quantity: draft.quantity,
              amount: draft.amount,
              journalLineId:
                draft.journalLineIndex === null
                  ? null
                  : (invoiceJournalLineIds[draft.journalLineIndex] ?? null),
              unallowable: draft.unallowable,
              createdBy: userId
            })
          )
        });

        // A line charged to a Capitalize project builds its asset.
        await writeProjectCipRows(trx, {
          companyId,
          userId,
          rows: projectLedgerDrafts.map((draft) =>
            buildProjectCipRow({
              resolved: draft,
              companyId,
              userId,
              projectId: draft.projectId,
              projectElementId: draft.projectElementId,
              sourceType: "Purchase Invoice",
              sourceDocumentId: invoiceId,
              sourceDocumentLineId: draft.invoiceLineId,
              amount: draft.amount,
              costDate: postingDate,
              journalId: invoiceJournalId
            })
          )
        });
      }

      if (cipCostInserts.length > 0) {
        await trx
          .insertInto("fixedAssetCipCost")
          .values(
            cipCostInserts.map((row) => ({
              ...row,
              journalId: invoiceJournalId
            }))
          )
          .execute();
      }

      // Before the item ledger rows below: on-hand as it stood.
      await applyAverageCostChanges(trx, {
        companyId,
        changes: averageCostChanges
      });

      if (itemLedgerInserts.length > 0) {
        await trx
          .insertInto("itemLedger")
          .values(itemLedgerInserts)
          .returning(["id"])
          .execute();
      }

      if (costLedgerInserts.length > 0) {
        await trx
          .insertInto("costLedger")
          .values(costLedgerInserts)
          .returning(["id"])
          .execute();
      }

      // Posting keeps the supplier's dateIssued, so only fill dateDue when it
      // is empty — a manually entered due date from the supplier's invoice wins.
      // With no payment term the invoice still gets one, via Net 30.
      const paymentTerm =
        !purchaseInvoice.data?.dateDue && purchaseInvoice.data?.paymentTermId
          ? await trx
              .selectFrom("paymentTerm")
              .select(["daysDue", "calculationMethod"])
              .where("id", "=", purchaseInvoice.data.paymentTermId)
              .where("companyId", "=", companyId)
              .executeTakeFirst()
          : undefined;
      const dateDue = purchaseInvoice.data?.dateDue
        ? null
        : calculateDueDate(dateIssued ?? postingDate, paymentTerm);

      await trx
        .updateTable("purchaseInvoice")
        .set({
          ...(dateDue ? { dateDue } : {}),
          ...(backdatedTo || pastDate ? { dateIssued } : {}),
          postingDate,
          status: "Open"
        })
        .where("id", "=", invoiceId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          purchaseInvoiceStatus.from("Open", ["Draft", "Pending"])
        )
        .execute();

      // In this transaction, after the invoice is Open: a failed post leaves
      // no request behind. The Ramp sweep picks a Ready request up after
      // commit; nothing here calls Ramp.
      await createAutomaticPaymentRequest(trx, {
        companyId,
        userId,
        invoiceId,
        dueDate: purchaseInvoice.data?.dateDue ?? dateDue ?? null,
        purchaseOrderIds: [...new Set(invoicePurchaseOrderIds)]
      });
    });

    return {
      success: true,
      receiptIds: createdReceiptIds,
      postingDate,
      refusedDate
    };
  } catch (err) {
    // A failed VOID leaves the invoice Posted: its rows still stand. Only
    // from Pending: a second post refused because the first one won must
    // leave it Open.
    if (type !== "void") {
      await updateRows(
        db,
        "purchaseInvoice",
        { status: "Draft" },
        {
          id: invoiceId,
          companyId,
          status: [...purchaseInvoiceStatus.from("Draft", ["Pending"])]
        }
      );
    }
    throw err;
  }
}

// ─── Admin force delete: invoices, receipts and payments ───
//
// The building blocks of `requestDocumentForceDelete` and
// `decideDocumentForceDelete` (invoicing.server.ts). Approving voids a posted
// document through its own void, then deletes it here, in the approval's
// transaction.

/** A document a force delete names, as it is now. */
export type ForceDeleteDocument = {
  documentType: ForceDeleteDocumentType;
  id: string;
  readableId: string;
  status: string;
  /**
   * What approving does first: `void` it (it is posted), `delete` it straight
   * away (Draft or Voided), or refuse while it is `busy` being posted.
   */
  step: "void" | "delete" | "busy";
  /** When it was posted (null while Draft); decides the cutover side. */
  postingDate: string | null;
  /** Receipt only: where it came from, and whether a purchase invoice made it. */
  sourceDocument?: string | null;
  sourceDocumentId?: string | null;
  invoiced?: boolean;
};

function forceDeleteStep(
  status: string,
  { busy = [] }: { busy?: string[] } = {}
): ForceDeleteDocument["step"] {
  if (status === "Draft" || status === "Voided") return "delete";
  if (busy.includes(status)) return "busy";
  return "void";
}

/**
 * The document, or null when it is not the company's. `lock` takes it FOR
 * UPDATE, so it cannot be posted or voided under the approval.
 */
export async function getForceDeleteDocument(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    documentType,
    documentId,
    lock = false
  }: {
    companyId: string;
    documentType: ForceDeleteDocumentType;
    documentId: string;
    lock?: boolean;
  }
): Promise<ForceDeleteDocument | null> {
  switch (documentType) {
    case "purchaseInvoice": {
      const query = db
        .selectFrom("purchaseInvoice")
        .select(["id", "invoiceId", "status", "postingDate"])
        .where("id", "=", documentId)
        .where("companyId", "=", companyId);
      const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
      if (!row) return null;
      return {
        documentType,
        id: row.id,
        readableId: row.invoiceId ?? row.id,
        status: row.status,
        postingDate: row.postingDate ? String(row.postingDate) : null,
        step: forceDeleteStep(row.status, { busy: ["Pending"] })
      };
    }
    case "salesInvoice": {
      const query = db
        .selectFrom("salesInvoice")
        .select(["id", "invoiceId", "status", "postingDate"])
        .where("id", "=", documentId)
        .where("companyId", "=", companyId);
      const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
      if (!row) return null;
      return {
        documentType,
        id: row.id,
        readableId: row.invoiceId ?? row.id,
        status: row.status,
        postingDate: row.postingDate ? String(row.postingDate) : null,
        step: forceDeleteStep(row.status, { busy: ["Pending"] })
      };
    }
    case "receipt": {
      const query = db
        .selectFrom("receipt")
        .select([
          "id",
          "receiptId",
          "status",
          "postingDate",
          "sourceDocument",
          "sourceDocumentId",
          "invoiced"
        ])
        .where("id", "=", documentId)
        .where("companyId", "=", companyId);
      const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
      if (!row) return null;
      return {
        documentType,
        id: row.id,
        readableId: row.receiptId ?? row.id,
        status: row.status,
        postingDate: row.postingDate ? String(row.postingDate) : null,
        step: forceDeleteStep(row.status, { busy: ["Pending"] }),
        sourceDocument: row.sourceDocument ?? null,
        sourceDocumentId: row.sourceDocumentId ?? null,
        invoiced: !!row.invoiced
      };
    }
    case "payment": {
      const query = db
        .selectFrom("payment")
        .select(["id", "paymentId", "status", "postingDate"])
        .where("id", "=", documentId)
        .where("companyId", "=", companyId);
      const row = await (lock ? query.forUpdate() : query).executeTakeFirst();
      if (!row) return null;
      return {
        documentType,
        id: row.id,
        readableId: row.paymentId ?? row.id,
        status: row.status,
        postingDate: row.postingDate ? String(row.postingDate) : null,
        step: forceDeleteStep(row.status)
      };
    }
  }
}

/**
 * Why the document cannot be force deleted right now, or null. Force delete
 * is the emergency override: it unapplies what is applied to the document,
 * voids it, and reverses it by journal when the void refuses. So it refuses
 * only a document still being posted, and a receipt that brought in a purchase
 * invoice's goods on its own: their cost layers are the invoice's.
 */
export async function getForceDeleteRefusal(
  db: Kysely<KyselyDatabase> | KyselyTx,
  { companyId, document }: { companyId: string; document: ForceDeleteDocument }
): Promise<string | null> {
  if (document.step === "busy") {
    return `${document.readableId} is being posted. Try again in a moment.`;
  }
  if (
    document.documentType === "receipt" &&
    document.sourceDocument === "Purchase Invoice" &&
    document.step === "void"
  ) {
    const invoice = await db
      .selectFrom("purchaseInvoice")
      .select("invoiceId")
      .where("id", "=", document.sourceDocumentId ?? "")
      .where("companyId", "=", companyId)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("itemLedger")
            .select("itemLedger.id")
            .where("itemLedger.companyId", "=", companyId)
            .where("itemLedger.documentId", "=", document.id)
        )
      )
      .executeTakeFirst();
    if (invoice) {
      return `${document.readableId} received the goods of purchase invoice ${invoice.invoiceId}. Void or Force Delete the invoice instead: its receipts go with it.`;
    }
  }
  return null;
}

function forceDeleteReceipt(
  document: ForceDeleteDocument
): PurchaseOrderForceDeleteReceipt {
  return {
    id: document.id,
    readableId: document.readableId,
    status: document.status as PurchaseOrderForceDeleteReceipt["status"],
    postingDate: document.postingDate
  };
}

/** A payment or memo applied to (or drawing on) a force deleted document. */
export type ForceDeleteSettlement = {
  id: string;
  paymentId: string | null;
  memoId: string | null;
  /** The payment's or memo's number. */
  readableId: string;
  status: string;
};

/**
 * What a force delete unapplies before it voids the document:
 * - an invoice: every payment and memo applied to it;
 * - a payment: every other payment's application that draws on it (its
 *   credit or deposit funds them, or it is a refund's target).
 * The payments themselves stay as they are, Posted ones as unapplied credit.
 */
export async function getForceDeleteSettlements(
  db: Kysely<KyselyDatabase> | KyselyTx,
  { companyId, document }: { companyId: string; document: ForceDeleteDocument }
): Promise<ForceDeleteSettlement[]> {
  if (document.documentType === "receipt") return [];
  const rows = await db
    .selectFrom("invoiceSettlement as s")
    .leftJoin("payment as p", (join) =>
      join
        .onRef("p.id", "=", "s.paymentId")
        .onRef("p.companyId", "=", "s.companyId")
    )
    .leftJoin("memo as m", (join) =>
      join
        .onRef("m.id", "=", "s.memoId")
        .onRef("m.companyId", "=", "s.companyId")
    )
    .select([
      "s.id",
      "s.paymentId",
      "s.memoId",
      "p.paymentId as paymentReadableId",
      "p.status as paymentStatus",
      "m.memoId as memoReadableId",
      "m.status as memoStatus"
    ])
    .where("s.companyId", "=", companyId)
    .where((eb) =>
      document.documentType === "purchaseInvoice"
        ? eb("s.targetPurchaseInvoiceId", "=", document.id)
        : document.documentType === "salesInvoice"
          ? eb("s.targetSalesInvoiceId", "=", document.id)
          : eb.and([
              eb.or([
                eb("s.sourcePaymentId", "=", document.id),
                eb("s.targetPaymentId", "=", document.id)
              ]),
              eb.or([
                eb("s.paymentId", "is", null),
                eb("s.paymentId", "<>", document.id)
              ])
            ])
    )
    .orderBy("s.id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    paymentId: row.paymentId,
    memoId: row.memoId,
    readableId:
      (row.paymentId ? row.paymentReadableId : row.memoReadableId) ?? row.id,
    status: (row.paymentId ? row.paymentStatus : row.memoStatus) ?? "Unknown"
  }));
}

/**
 * Unapplies the document's settlements (`getForceDeleteSettlements`), in
 * its own transaction, before the force delete voids the document: a
 * payment's void refuses while others draw on it, and an invoice's paid
 * share must leave its payments first.
 *
 * A Posted payment's journal is a function of the payment and its
 * settlements (`buildPaymentJournal`), so the unapply builds it again with
 * the settlements and without them, and posts the difference today: the
 * invoice's control, discount, write-off and FX lines come off and the cash
 * goes back to the payment's unapplied (on-account or deposit) credit. A
 * later void of the payment reverses every journal line of the payment,
 * this one too. Memo applications book no journal, and a Draft or Voided
 * payment's rows are only removed.
 *
 * Sets `app.force_delete` so the advance-application guard
 * (`prevent_invalid_deposit_refund`) lets the rows go.
 */
export async function unapplyForceDeleteSettlements(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    document,
    accounting
  }: {
    companyId: string;
    userId: string;
    document: ForceDeleteDocument;
    accounting: ForceDeleteReversalAccounting;
  }
): Promise<ForceDeleteSettlement[]> {
  return withTransaction(db, async (trx) => {
    const settlements = await getForceDeleteSettlements(trx, {
      companyId,
      document
    });
    if (settlements.length === 0) return [];
    await sql`SELECT set_config('app.force_delete', 'on', true)`.execute(trx);
    const { postingStatus, accountingPeriodId } = accounting.accounting;
    await assertPostingStatusUnchanged(trx, companyId, postingStatus);

    const paymentIds = [
      ...new Set(settlements.flatMap((row) => row.paymentId ?? []))
    ];
    const payments =
      paymentIds.length === 0
        ? []
        : await trx
            .selectFrom("payment")
            .selectAll()
            .where("companyId", "=", companyId)
            .where("id", "in", paymentIds)
            .where("status", "=", "Posted")
            .orderBy("id")
            .forUpdate()
            .execute();

    for (const payment of payments) {
      const ids = settlements
        .filter((row) => row.paymentId === payment.id)
        .map((row) => row.id);
      const before = await rebuildPaymentJournal(
        trx,
        payment,
        companyId,
        postingStatus
      );
      await trx
        .deleteFrom("invoiceSettlement")
        .where("companyId", "=", companyId)
        .where("id", "in", ids)
        .execute();
      const after = await rebuildPaymentJournal(
        trx,
        payment,
        companyId,
        postingStatus
      );
      const difference = paymentJournalDifference(before.lines, after.lines);
      if (difference.length === 0) continue;

      const journal = await trx
        .insertInto("journal")
        .values({
          journalEntryId: await getNextSequence(trx, "journalEntry", companyId),
          accountingPeriodId,
          description: `Unapply Payment ${payment.paymentId} (force delete of ${document.readableId})`,
          postingDate: accounting.today,
          companyId,
          sourceType: "Payment",
          status: postingStatus,
          postedAt: datetime.timestamp(),
          postedBy: userId,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const lines = await trx
        .insertInto("journalLine")
        .values(
          difference.map((line) => ({
            journalId: journal.id,
            accountId: line.accountId,
            amount: line.amount,
            quantity: 1,
            description: line.description,
            documentType: "Payment" as const,
            documentId: payment.id,
            documentLineReference: line.documentLineReference ?? null,
            journalLineReference: line.journalLineReference,
            accountDefaultRole: line.accountDefaultRole,
            companyId
          }))
        )
        .returning("id")
        .execute();
      const dimensions = after.dimensions.flatMap((dimension) =>
        lines.map((line) => ({
          journalLineId: line.id,
          ...dimension,
          companyId
        }))
      );
      if (dimensions.length) {
        await trx
          .insertInto("journalLineDimension")
          .values(dimensions)
          .execute();
      }
    }

    // Memo applications, and those of Draft or Voided payments: no journal.
    await trx
      .deleteFrom("invoiceSettlement")
      .where("companyId", "=", companyId)
      .where(
        "id",
        "in",
        settlements.map((row) => row.id)
      )
      .execute();
    return settlements;
  });
}

/**
 * Voids a posted document through its own void, in its own posting (each
 * opens its own transaction, so this runs before the approval's). `refusal`
 * is the void's refusal, in words for the person. `adjustOut` is a receipt
 * from a purchase order whose void refused only because its stock was moved
 * since, or because it predates the accounting cutover: the approval adjusts
 * its stock out instead (`deleteForceDeleteDocument`), as a purchase order
 * force delete does.
 */
export async function voidForceDeleteDocument(
  ctx: ServiceContext,
  document: ForceDeleteDocument
): Promise<
  | { refusal: null; adjustOut: boolean }
  | { refusal: string; adjustOut: false; internal?: unknown }
> {
  const voided =
    document.documentType === "purchaseInvoice"
      ? await invokePosting(
          ctx,
          "post-purchase-invoice",
          { type: "void" as const, invoiceId: document.id },
          postPurchaseInvoice
        )
      : document.documentType === "salesInvoice"
        ? await invokePosting(
            ctx,
            "post-sales-invoice",
            { type: "void" as const, invoiceId: document.id },
            postSalesInvoice
          )
        : document.documentType === "payment"
          ? await invokePosting(
              ctx,
              "post-payment",
              { type: "void" as const, paymentId: document.id },
              postPayment
            )
          : await invokePosting(
              ctx,
              "post-receipt",
              { type: "void" as const, receiptId: document.id },
              postReceipt
            );
  if (!voided.error) return { refusal: null, adjustOut: false };
  if (
    document.documentType === "receipt" &&
    document.sourceDocument === "Purchase Order" &&
    (voided.error.message === INVENTORY_VOID_BEFORE_CUTOVER_ERROR ||
      voided.error.message === RECEIPT_VOID_STOCK_MOVED_ERROR)
  ) {
    return { refusal: null, adjustOut: true };
  }
  if (voided.error.status >= 500) {
    return {
      refusal: `${document.readableId} could not be voided: ${voided.error.message}`,
      adjustOut: false,
      internal: voided.error
    };
  }
  return {
    refusal: `${document.readableId} could not be voided: ${voided.error.message}`,
    adjustOut: false
  };
}

/**
 * Deletes the document inside the approval's transaction, which holds it
 * locked. It must be Draft or Voided by now, except a purchase order
 * receipt its void left for adjusting out (`reversal` set): that is reversed
 * here first (`reverseReceiptsByAdjustment`), and what it received is given
 * back to its order (`restorePurchaseOrderReceived`).
 *
 * Sets `app.force_delete` for the transaction, so the Draft-only delete
 * guards of the invoices step aside. Removes what still names the document
 * and counts for nothing: settlements of Voided payments and memos, and the
 * receipts a voided purchase invoice created (marked Voided: its void
 * reversed their stock).
 *
 * Throws `ValidationError` when the document is no longer in a state the
 * delete can take.
 */
export async function deleteForceDeleteDocument(
  trx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    document,
    reversal,
    reversedByJournal = false
  }: {
    companyId: string;
    userId: string;
    document: ForceDeleteDocument;
    /** A purchase order receipt the void left for adjusting out. */
    reversal: ForceDeleteReversalAccounting | null;
    /** `reverseDocumentByJournal` already took its postings back. */
    reversedByJournal?: boolean;
  }
): Promise<void> {
  const { documentType } = document;
  const adjustOut =
    documentType === "receipt" &&
    document.status === "Posted" &&
    reversal !== null &&
    !reversedByJournal;
  if (document.step !== "delete" && !adjustOut && !reversedByJournal) {
    throw new ValidationError({
      message: `${document.readableId} is ${document.status}: it was not voided`
    });
  }

  await sql`SELECT set_config('app.force_delete', 'on', true)`.execute(trx);
  const now = datetime.timestamp();

  switch (documentType) {
    case "purchaseInvoice": {
      await trx
        .deleteFrom("invoiceSettlement")
        .where("companyId", "=", companyId)
        .where("targetPurchaseInvoiceId", "=", document.id)
        .execute();
      await trx
        .updateTable("receipt")
        .set({ status: "Voided", updatedBy: userId, updatedAt: now })
        .where("companyId", "=", companyId)
        .where("sourceDocument", "=", "Purchase Invoice")
        .where("sourceDocumentId", "=", document.id)
        .where("status", "in", receiptStatus.from("Voided", ["Posted"]))
        .execute();
      await deletePurchaseInvoiceReleasingLeases(trx, {
        companyId,
        invoiceId: document.id,
        userId,
        voided: true
      });
      return;
    }
    case "salesInvoice": {
      await trx
        .deleteFrom("invoiceSettlement")
        .where("companyId", "=", companyId)
        .where("targetSalesInvoiceId", "=", document.id)
        .execute();
      await deleteSalesInvoiceReleasingRentals(trx, {
        companyId,
        invoiceId: document.id,
        userId,
        voided: true
      });
      return;
    }
    case "payment": {
      // Its own settlements cascade; rows of other (Voided) payments that
      // name it as their source or target are removed first.
      await trx
        .deleteFrom("invoiceSettlement")
        .where("companyId", "=", companyId)
        .where((eb) =>
          eb.or([
            eb("sourcePaymentId", "=", document.id),
            eb("targetPaymentId", "=", document.id)
          ])
        )
        .execute();
      // A payment request it settled is unpaid again (and its FK released).
      await releasePaymentRequestsOfPayment(trx, {
        companyId,
        userId,
        paymentId: document.id
      });
      await trx
        .deleteFrom("payment")
        .where("id", "=", document.id)
        .where("companyId", "=", companyId)
        .execute();
      await releasePaymentMappings(trx, companyId, document.id);
      return;
    }
    case "receipt": {
      if (adjustOut && reversal) {
        const purchaseOrderId = document.sourceDocumentId;
        if (!purchaseOrderId) {
          throw new ValidationError({
            message: `${document.readableId} names no purchase order`
          });
        }
        const order = await trx
          .selectFrom("purchaseOrder")
          .select("purchaseOrderId")
          .where("id", "=", purchaseOrderId)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
        const receipt = forceDeleteReceipt(document);
        const reversible = await forceDeleteReceiptRefusal(trx, {
          companyId,
          receipts: [receipt],
          afterVoid: true
        });
        if (reversible.refusal !== null) {
          // Its stock was used, or it issued to a project or received an
          // asset: no plan finds the stock, so it is reversed by journal.
          await reverseDocumentByJournal(trx, {
            companyId,
            userId,
            document,
            reversal
          });
          await trx
            .deleteFrom("receipt")
            .where("id", "=", document.id)
            .where("companyId", "=", companyId)
            .execute();
          return;
        }
        await reverseReceiptsByAdjustment(trx, {
          companyId,
          userId,
          purchaseOrderId,
          purchaseOrderReadableId: order?.purchaseOrderId ?? purchaseOrderId,
          receipts: [receipt],
          removals: reversible.plan.removals,
          reversal
        });
        await restorePurchaseOrderReceived(trx, {
          companyId,
          userId,
          receiptId: document.id,
          purchaseOrderId
        });
      }
      await trx
        .deleteFrom("receipt")
        .where("id", "=", document.id)
        .where("companyId", "=", companyId)
        .execute();
      return;
    }
  }
}

/**
 * Claims a Pending request for `userId`'s approval (status Approving), so a
 * cancel or reject cannot run while its void commits. A claim the same Admin
 * left, or one older than ten minutes (a failed approval that never released
 * it), is taken again. Returns false when the request is not claimable; the
 * caller reads it again for the reason.
 */
export async function claimForceDeleteRequest(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    requestId,
    documentType,
    userId
  }: {
    companyId: string;
    requestId: string;
    documentType: ForceDeleteDocumentType;
    userId: string;
  }
): Promise<boolean> {
  const claimed = await db
    .updateTable("forceDeleteRequest")
    .set({
      status: "Approving",
      decidedBy: userId,
      decidedAt: sql`now()`,
      updatedBy: userId,
      updatedAt: sql`now()`
    })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where("documentType", "=", documentType)
    .where("status", "in", forceDeleteRequestStatus.from("Approving"))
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

/**
 * Gives back a claim left for more than ten minutes (an approval that
 * stopped), so the request can be cancelled, rejected or approved again.
 */
export async function releaseExpiredForceDeleteClaim(
  db: Kysely<KyselyDatabase>,
  { companyId, requestId }: { companyId: string; requestId: string }
): Promise<void> {
  await db
    .updateTable("forceDeleteRequest")
    .set({ status: "Pending", decidedBy: null, decidedAt: null })
    .where("id", "=", requestId)
    .where("companyId", "=", companyId)
    .where(
      "status",
      "in",
      forceDeleteRequestStatus.from("Pending", ["Approving"])
    )
    .where("decidedAt", "<", sql<string>`now() - interval '10 minutes'`)
    .execute();
}

/** Gives a claim back (Pending) after the approval refused or failed. */
export async function releaseForceDeleteClaim(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    requestId,
    userId
  }: { companyId: string; requestId: string; userId: string }
): Promise<void> {
  await db
    .updateTable("forceDeleteRequest")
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
      forceDeleteRequestStatus.from("Pending", ["Approving"])
    )
    .where("decidedBy", "=", userId)
    .execute();
}

/** A document's open force delete request, for its page. */
export type DocumentForceDeleteRequest = {
  id: string;
  /** Pending, or Approving while an Admin's approval runs. */
  status: string;
  /**
   * An Approving claim older than ten minutes: its approval stopped, and
   * any other Admin may approve again (`claimForceDeleteRequest`).
   */
  claimExpired: boolean;
  reason: string;
  requestedBy: string;
  approverId: string | null;
  requestedAt: string;
  documentStatus: string;
};

export async function getPendingForceDeleteRequest(
  db: Kysely<KyselyDatabase>,
  {
    companyId,
    documentType,
    documentId
  }: {
    companyId: string;
    documentType: ForceDeleteDocumentType;
    documentId: string;
  }
): Promise<DocumentForceDeleteRequest | null> {
  const request = await db
    .selectFrom("forceDeleteRequest")
    .select([
      "id",
      "status",
      "reason",
      "requestedBy",
      "requestedAt",
      "documentStatus",
      designatedApproverId("documentForceDelete", "forceDeleteRequest.id"),
      sql<boolean>`coalesce("decidedAt" < now() - interval '10 minutes', false)`.as(
        "claimExpired"
      )
    ])
    .where("companyId", "=", companyId)
    .where("documentType", "=", documentType)
    .where("documentId", "=", documentId)
    .where("status", "in", ["Pending", "Approving"])
    .executeTakeFirst();
  return request
    ? { ...request, requestedAt: String(request.requestedAt) }
    : null;
}

/**
 * Tells about a document force delete: `Requested` goes to every Admin but
 * the one who asked; `Approved` / `Rejected` go to the one who asked. Never
 * throws.
 */
export async function notifyDocumentForceDelete(
  ctx: ServiceContext,
  {
    event,
    documentType,
    documentId,
    requestId,
    requestedBy,
    approverIds
  }: {
    event: "Requested" | "Approved" | "Rejected";
    documentType: ForceDeleteDocumentType;
    documentId: string;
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
      documentId: forceDeleteNotificationId(
        documentType,
        documentId,
        requestId
      ),
      documentType: "documentForceDelete",
      recipient: { type: "users", userIds },
      from: ctx.auditUserId
    });
  } catch (e) {
    logger.error("Failed to notify about a force delete", { error: e });
  }
}

/** Best-effort: a failed audit write never undoes the override. */
export async function auditDocumentForceDelete(
  ctx: ServiceContext,
  entry: {
    documentType: ForceDeleteDocumentType;
    documentId: string;
    requestId: string;
    operation: "INSERT" | "UPDATE" | "DELETE";
    diff: Record<string, { old: unknown; new: unknown }>;
  }
) {
  try {
    await insertAuditLogEntries(ctx.asSystem.supabase, ctx.company.id, [
      {
        tableName: "forceDeleteRequest",
        entityType: entry.documentType,
        entityId: entry.documentId,
        recordId: entry.requestId,
        operation: entry.operation,
        actorId: ctx.auditUserId,
        diff: entry.diff
      }
    ]);
  } catch (err) {
    logger.error("audit write skipped for a force delete", { error: err });
  }
}

/**
 * What a document's page loads for the force delete override: whether the
 * user is an Admin (who sees the menu item) and the open request (the
 * banner).
 */
export async function getDocumentForceDeleteData(
  client: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    documentType: ForceDeleteDocumentType;
    documentId: string;
  }
): Promise<{
  isAdmin: boolean;
  forceDeleteApproval: ForceDeleteApproval;
  forceDeleteRequest: DocumentForceDeleteRequest | null;
}> {
  // The override is an extra on the page: a failed lookup leaves it off
  // rather than failing the document's page.
  try {
    const [{ names, isAdmin }, forceDeleteRequest] = await Promise.all([
      getAdminApprovers(client, args.companyId, args.userId),
      getPendingForceDeleteRequest(db, args)
    ]);
    return {
      isAdmin,
      forceDeleteApproval: forceDeleteApproval(
        names,
        forceDeleteRequest?.requestedBy ?? args.userId,
        args.userId,
        forceDeleteRequest?.approverId
      ),
      forceDeleteRequest
    };
  } catch (error) {
    logger.error("Failed to load the force delete override", {
      documentType: args.documentType,
      documentId: args.documentId,
      error
    });
    return {
      isAdmin: false,
      forceDeleteApproval: NO_FORCE_DELETE_APPROVAL,
      forceDeleteRequest: null
    };
  }
}

// ─── Force delete: reverse by journal (the void refused) ───

/** The journal source type a document's force delete reversal posts under. */
const FORCE_DELETE_SOURCE_TYPE = {
  purchaseInvoice: "Purchase Invoice",
  salesInvoice: "Sales Invoice",
  receipt: "Purchase Receipt",
  payment: "Payment"
} as const;

/**
 * The journal source types of a document's own postings. Whole journals are
 * negated only when they are one of these: the Opening Balance journal also
 * carries a pre-cutover document's open lines, beside every other document's,
 * and only the document's own lines of it are taken back
 * (`reverseBeforeCutover`).
 */
const FORCE_DELETE_OWN_SOURCE_TYPES: Record<
  ForceDeleteDocumentType,
  Database["public"]["Enums"]["journalEntrySourceType"][]
> = {
  purchaseInvoice: ["Purchase Invoice", "Purchase Receipt"],
  salesInvoice: ["Sales Invoice"],
  receipt: ["Purchase Receipt", "Sales Return Receipt"],
  payment: ["Payment"]
};

/** The journal line document types a document's own postings carry. */
const FORCE_DELETE_JOURNAL_DOCUMENT_TYPES: Record<
  ForceDeleteDocumentType,
  Database["public"]["Enums"]["journalLineDocumentType"][]
> = {
  purchaseInvoice: ["Invoice", "Purchase Invoice", "Receipt"],
  salesInvoice: ["Invoice"],
  receipt: ["Receipt", "Purchase Receipt"],
  payment: ["Payment"]
};

/**
 * Takes a posted document's postings back when its own void refused (a
 * partial inspection, a credit memo on its return, stock used since, a
 * capitalized asset, the accounting cutover), inside the force delete's
 * transaction, so the document can be deleted:
 *
 * 1. One journal, today, negates every line of every journal that carries
 *    the document's lines (its posting, and for a payment any unapply).
 *    Before the cutover there are none (the opening balance carries the
 *    document): an invoice writes its open amount off to the customer or
 *    supplier write-off account, a payment negates its posting built again.
 * 2. Stock the document (and its inspections) moved is moved back by
 *    adjustment, even below zero, into the same journal against inventory
 *    adjustment variance. The negated journal already took the stock's
 *    original value off inventory, so that value is added back per item
 *    (the document's cost ledger), leaving inventory at the carrying value
 *    actually relieved and the difference in variance. Its inspections are
 *    cancelled, Put Aways removed and serials/batches drained, as a void
 *    does.
 * 3. What the document gave its source comes back: a purchase order's
 *    received or invoiced quantities and status; a capitalized asset's
 *    value from this invoice moves back out of the asset account
 *    (acquisition cost lowered, its CIP rows removed).
 * 4. The document is marked Voided, for the delete that follows.
 */
export async function reverseDocumentByJournal(
  trx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    document,
    reversal
  }: {
    companyId: string;
    userId: string;
    document: ForceDeleteDocument;
    reversal: ForceDeleteReversalAccounting;
  }
): Promise<void> {
  await withTransaction(trx, async (tx) => {
    const { today, cutoverDate } = reversal;
    const { postingStatus, accountingPeriodId } = reversal.accounting;
    await assertPostingStatusUnchanged(tx, companyId, postingStatus);
    const description = `FORCE DELETE ${document.readableId}`;

    let journalId: string | null = null;
    const getJournalId = async () => {
      if (journalId) return journalId;
      const journal = await tx
        .insertInto("journal")
        .values({
          journalEntryId: await getNextSequence(tx, "journalEntry", companyId),
          accountingPeriodId,
          description,
          postingDate: today,
          companyId,
          sourceType: FORCE_DELETE_SOURCE_TYPE[document.documentType],
          status: postingStatus,
          postedAt: datetime.timestamp(),
          postedBy: userId,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      journalId = journal.id;
      return journalId;
    };

    const beforeCutover =
      !!document.postingDate &&
      isBeforeCutover(document.postingDate, cutoverDate);

    // The receipts a purchase invoice created post stock and a journal of
    // their own when they were left in Draft for serial or batch numbers.
    const receiptIds =
      document.documentType === "purchaseInvoice"
        ? (await postedReceiptsOfInvoice(tx, companyId, document.id)).map(
            (receipt) => receipt.id
          )
        : [];

    // 1. The document's postings, negated. A payment from before the cutover
    // is negated from its posting built again (`reverseBeforeCutover`), which
    // already reflects any unapply since, so its journals are not read.
    const originals =
      document.documentType === "payment" && beforeCutover
        ? []
        : await tx
            .selectFrom("journalLine")
            .innerJoin("journal", (join) =>
              join
                .onRef("journal.id", "=", "journalLine.journalId")
                .onRef("journal.companyId", "=", "journalLine.companyId")
            )
            .selectAll("journalLine")
            .where("journalLine.companyId", "=", companyId)
            .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
            .where(
              "journal.sourceType",
              "in",
              FORCE_DELETE_OWN_SOURCE_TYPES[document.documentType]
            )
            .where("journalLine.journalId", "in", (eb) =>
              eb
                .selectFrom("journalLine as own")
                .select("own.journalId")
                .where("own.companyId", "=", companyId)
                .where("own.documentId", "in", [document.id, ...receiptIds])
                .where(
                  "own.documentType",
                  "in",
                  FORCE_DELETE_JOURNAL_DOCUMENT_TYPES[document.documentType]
                )
            )
            .orderBy("journalLine.id")
            .execute();

    if (originals.length > 0) {
      const id = await getJournalId();
      const ids = await allocateJournalLineIds(tx as Trx, originals.length);
      await tx
        .insertInto("journalLine")
        .values(
          originals.map((line, index) => ({
            id: ids[index]!,
            journalId: id,
            accountId: line.accountId,
            accountDefaultRole: line.accountDefaultRole,
            accrual: line.accrual,
            amount: -Number(line.amount),
            quantity: -Number(line.quantity ?? 0),
            description: `FORCE DELETE: ${line.description ?? ""}`,
            documentType: line.documentType,
            documentId: line.documentId,
            externalDocumentId: line.externalDocumentId,
            documentLineReference: line.documentLineReference,
            journalLineReference: line.journalLineReference,
            companyId
          }))
        )
        .execute();
      await copyJournalLineDimensions(tx as Trx, {
        companyId,
        reversals: originals.map((line, index) => ({
          originalLineId: line.id,
          reversingLineId: ids[index]!
        }))
      });
      // The invoice's tax-ledger rows, negated with its journal, as a void
      // negates them.
      if (
        document.documentType === "salesInvoice" ||
        document.documentType === "purchaseInvoice"
      ) {
        await negateDocumentTaxLedger(tx as Trx, {
          companyId,
          documentType:
            document.documentType === "salesInvoice"
              ? "Sales Invoice"
              : "Purchase Invoice",
          documentId: document.id,
          journalId: id,
          postingDate: today,
          createdBy: userId
        });
      }
    }
    if (beforeCutover) {
      await reverseBeforeCutover(tx, {
        companyId,
        document,
        getJournalId,
        postingStatus,
        varianceAccount:
          reversal.accounting.accountDefaults.inventoryAdjustmentVarianceAccount
      });
    }

    // 2. Stock.
    if (document.documentType === "purchaseInvoice") {
      await closeUnreceivedLayers(tx, companyId, document.id);
    }
    await reverseDocumentStock(tx, {
      companyId,
      userId,
      document,
      receiptIds,
      reversal,
      description,
      getJournalId,
      addBackOriginalValue: originals.length > 0
    });

    // 3. Sources.
    if (
      document.documentType === "receipt" &&
      document.sourceDocument === "Purchase Order" &&
      document.sourceDocumentId
    ) {
      await restorePurchaseOrderReceived(tx, {
        companyId,
        userId,
        receiptId: document.id,
        purchaseOrderId: document.sourceDocumentId
      });
    }
    if (document.documentType === "salesInvoice") {
      await restoreSalesOrderInvoiced(tx, {
        companyId,
        userId,
        invoiceId: document.id
      });
    }
    if (document.documentType === "purchaseInvoice") {
      await restorePurchaseOrderInvoiced(tx, {
        companyId,
        userId,
        invoiceId: document.id
      });
      await reverseCapitalizedCip(tx, {
        companyId,
        userId,
        invoiceId: document.id,
        getJournalId
      });
    }

    // 4. Voided, for the delete.
    const table = {
      purchaseInvoice: "purchaseInvoice",
      salesInvoice: "salesInvoice",
      receipt: "receipt",
      payment: "payment"
    } as const;
    await tx
      .updateTable(table[document.documentType])
      .set({
        status: "Voided",
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", document.id)
      .where("companyId", "=", companyId)
      .execute();
  });
}

/** A line of the force delete journal, signed by its account's type. */
async function accountTypes(
  db: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  accountIds: string[]
): Promise<Map<string, AccountType>> {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return new Map();
  const company = await db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  const rows = await db
    .selectFrom("account")
    .select(["id", "class"])
    .where("companyGroupId", "=", company.companyGroupId as string)
    .where("id", "in", ids)
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.class && isAccountClass(row.class)
        ? [[row.id, accountTypeFromClass(row.class as AccountClass)] as const]
        : []
    )
  );
}

/**
 * A document from before the cutover: its own journal is Superseded and the
 * Opening Balance journal carries what it left open, among every other
 * document's balances. Only its own lines of that journal are negated (its
 * open receivable or payable, deferred revenue, GR/IR...), and the difference
 * goes to the customer or supplier write-off account (inventory adjustment
 * variance for a receipt), as the write-off of what it left open. A payment
 * negates its posting built again instead, as its void does.
 */
async function reverseBeforeCutover(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    document,
    getJournalId,
    postingStatus,
    varianceAccount
  }: {
    companyId: string;
    document: ForceDeleteDocument;
    getJournalId: () => Promise<string>;
    postingStatus: AutomaticJournalStatus;
    varianceAccount: string;
  }
): Promise<void> {
  if (document.documentType === "payment") {
    const payment = await tx
      .selectFrom("payment")
      .selectAll()
      .where("id", "=", document.id)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    const rebuilt = await rebuildPaymentJournal(
      tx as Trx,
      payment,
      companyId,
      postingStatus
    );
    if (rebuilt.lines.length === 0) return;
    const id = await getJournalId();
    await tx
      .insertInto("journalLine")
      .values(
        rebuilt.lines.map((line) => ({
          journalId: id,
          accountId: line.accountId,
          amount: -line.amount,
          quantity: line.quantity,
          description: `FORCE DELETE: ${line.description}`,
          documentType: "Payment" as const,
          documentId: document.id,
          documentLineReference: line.documentLineReference ?? null,
          journalLineReference: line.journalLineReference,
          accountDefaultRole: line.accountDefaultRole,
          companyId
        }))
      )
      .execute();
    return;
  }

  const opening = await tx
    .selectFrom("journalLine")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "journalLine.journalId")
        .onRef("journal.companyId", "=", "journalLine.companyId")
    )
    .selectAll("journalLine")
    .where("journalLine.companyId", "=", companyId)
    .where("journalLine.documentId", "=", document.id)
    .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
    .where("journal.sourceType", "=", "Opening Balance")
    .orderBy("journalLine.id")
    .execute();
  if (opening.length === 0) return;

  let offsetAccount = varianceAccount;
  let offsetDescription = "Inventory Adjustment Variance Account";
  if (document.documentType !== "receipt") {
    const isSales = document.documentType === "salesInvoice";
    const defaults = await tx
      .selectFrom("accountDefault")
      .select(["customerWriteOffAccount", "supplierWriteOffAccount"])
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow();
    const writeOff = isSales
      ? defaults.customerWriteOffAccount
      : defaults.supplierWriteOffAccount;
    if (!writeOff) {
      throw new ValidationError({
        message: `Map the ${isSales ? "customer" : "supplier"} write-off account in the accounting defaults to force delete ${document.readableId}`
      });
    }
    offsetAccount = writeOff;
    offsetDescription = isSales
      ? "Bad Debt Expense"
      : "Vendor Write-Off Income";
  }

  const accountOf = (line: (typeof opening)[number]) => {
    if (!line.accountId) {
      throw new Error(`Opening balance line ${line.id} has no account`);
    }
    return line.accountId;
  };
  const types = await accountTypes(tx, companyId, [
    ...opening.map(accountOf),
    offsetAccount
  ]);
  const typeOf = (accountId: string) => {
    const type = types.get(accountId);
    if (!type) throw new Error(`Account ${accountId} has no class`);
    return type;
  };
  // Debit-signed total of the negated lines; the offset takes the rest.
  const debitTotal = opening.reduce(
    (sum, line) => sum + debit(typeOf(accountOf(line)), -Number(line.amount)),
    0
  );
  const offset = toBaseAmount(-debitTotal, 1);
  const id = await getJournalId();
  const journalLineReference = nanoid();
  await tx
    .insertInto("journalLine")
    .values([
      ...opening.map((line) => ({
        journalId: id,
        accountId: line.accountId,
        accountDefaultRole: line.accountDefaultRole,
        amount: -Number(line.amount),
        quantity: -Number(line.quantity ?? 0),
        description: `FORCE DELETE: ${line.description ?? ""}`,
        documentType: line.documentType,
        documentId: line.documentId,
        documentLineReference: line.documentLineReference,
        journalLineReference,
        companyId
      })),
      ...(offset === 0
        ? []
        : [
            {
              journalId: id,
              accountId: offsetAccount,
              // `debit` turns a debit-signed value into the stored amount.
              amount: debit(typeOf(offsetAccount), offset),
              quantity: 1,
              description: `FORCE DELETE: ${offsetDescription}`,
              documentType: opening[0]!.documentType,
              documentId: document.id,
              journalLineReference,
              companyId
            }
          ])
    ])
    .execute();
}

/**
 * Takes out of a purchase invoice's cost layers the goods its unposted
 * receipts never brought in. The stock reversal adjusts out only what was
 * received, so the rest would stay open with no stock behind it.
 */
async function closeUnreceivedLayers(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  companyId: string,
  invoiceId: string
): Promise<void> {
  const unreceived = await tx
    .selectFrom("purchaseInvoiceLine as line")
    .innerJoin("receiptLine", (join) =>
      join
        .onRef("receiptLine.lineId", "=", "line.id")
        .onRef("receiptLine.companyId", "=", "line.companyId")
    )
    .innerJoin("receipt", (join) =>
      join
        .onRef("receipt.id", "=", "receiptLine.receiptId")
        .onRef("receipt.companyId", "=", "receiptLine.companyId")
    )
    // A receipt line can be split: each invoice line once.
    .distinctOn("line.id")
    .select([
      "line.itemId",
      "line.quantity",
      "line.conversionFactor",
      "receiptLine.unitPrice"
    ])
    .where("line.companyId", "=", companyId)
    .where("line.invoiceId", "=", invoiceId)
    .where("receipt.sourceDocument", "=", "Purchase Invoice")
    .where("receipt.sourceDocumentId", "=", invoiceId)
    .where("receipt.status", "in", ["Draft", "Pending"])
    .orderBy("line.id")
    .execute();
  if (unreceived.length === 0) return;
  const layers = await tx
    .selectFrom("costLedger")
    .select(["id", "itemId", "quantity", "cost", "remainingQuantity"])
    .where("companyId", "=", companyId)
    .where("documentType", "=", "Purchase Invoice")
    .where("documentId", "=", invoiceId)
    .where("remainingQuantity", ">", 0)
    // Not the price adjustments of the invoice's order lines.
    .where(isCostLayer)
    .orderBy("id")
    .forUpdate()
    .execute();
  const taken = new Map<string, number>();
  const openIn = (layer: (typeof layers)[number]) =>
    round(layer.remainingQuantity - (taken.get(layer.id) ?? 0));
  for (const line of unreceived) {
    const billed = round(line.quantity * (line.conversionFactor ?? 1));
    const cost = round(billed * line.unitPrice);
    // The line's own layer first: its quantity, then its cost. Then what else
    // the invoice still holds of the item, for units taken from it since.
    const distance = (layer: (typeof layers)[number]) => [
      Number(!equals(layer.quantity, billed)),
      Math.abs(layer.cost - cost),
      -openIn(layer)
    ];
    const candidates = layers
      .filter((layer) => layer.itemId === line.itemId)
      .map((layer) => ({ layer, distance: distance(layer) }))
      .sort(
        (a, b) =>
          a.distance
            .map((value, key) => value - b.distance[key]!)
            .find(Boolean) ?? 0
      )
      .map(({ layer }) => layer);
    let left = billed;
    for (const layer of candidates) {
      const quantity = Math.min(left, openIn(layer));
      if (quantity <= 0) continue;
      taken.set(layer.id, (taken.get(layer.id) ?? 0) + quantity);
      left = round(left - quantity);
    }
  }
  await inOrder(
    [...taken].map(
      ([id, quantity]) =>
        () =>
          tx
            .updateTable("costLedger")
            .set((eb) => ({
              remainingQuantity: eb("remainingQuantity", "-", quantity)
            }))
            .where("id", "=", id)
            .where("companyId", "=", companyId)
            .execute()
    )
  );
}

/**
 * Moves back the stock the document moved (its own item ledger rows and,
 * for a receipt, its inspections' transfers and write-offs), netted per
 * item, location, storage unit, serial/batch and project, by adjustment into
 * the force delete journal against inventory adjustment variance. A serial
 * or batch no longer on hand moves untracked. With `addBackOriginalValue`
 * (the document's posting was negated, taking its stock value off
 * inventory) that value goes back per item from the document's cost ledger.
 */
async function reverseDocumentStock(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    document,
    receiptIds,
    reversal,
    description,
    getJournalId,
    addBackOriginalValue
  }: {
    companyId: string;
    userId: string;
    document: ForceDeleteDocument;
    /** The Posted receipts a purchase invoice created. */
    receiptIds: string[];
    reversal: ForceDeleteReversalAccounting;
    description: string;
    getJournalId: () => Promise<string>;
    addBackOriginalValue: boolean;
  }
): Promise<void> {
  if (document.documentType === "payment") return;
  const inspections =
    document.documentType === "receipt"
      ? await tx
          .selectFrom("inspection")
          .select("id")
          .where("companyId", "=", companyId)
          .where("sourceDocument", "=", "Receipt")
          .where("sourceDocumentId", "=", document.id)
          .execute()
      : [];
  const ledgerDocumentIds = [
    document.id,
    ...receiptIds,
    ...inspections.map((row) => row.id)
  ];
  const rows = await tx
    .selectFrom("itemLedger")
    .select([
      "itemId",
      "locationId",
      "storageUnitId",
      "trackedEntityId",
      "projectId",
      "documentType",
      "documentId",
      "quantity"
    ])
    .where("companyId", "=", companyId)
    .where("documentId", "in", ledgerDocumentIds)
    .execute();

  await withInspectionRelease(tx as Trx, async () => {
    if (document.documentType === "receipt") {
      await removeUnpickedPutAways(tx as Trx, companyId, document.id);
      await tx
        .updateTable("inspection")
        .set({
          status: "Cancelled",
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("companyId", "=", companyId)
        .where("sourceDocument", "=", "Receipt")
        .where("sourceDocumentId", "=", document.id)
        .where("status", "in", inspectionStatus.from("Cancelled"))
        .execute();
    }
    const receiptsWithStock = receiptIds.filter((id) =>
      rows.some((row) => row.documentId === id)
    );
    await removeUnpickedPutAways(tx as Trx, companyId, receiptsWithStock);
    if (rows.length === 0) return;

    const net = new Map<
      string,
      {
        itemId: string;
        locationId: string | null;
        storageUnitId: string | null;
        trackedEntityId: string | null;
        projectId: string | null;
        documentType: (typeof rows)[number]["documentType"];
        quantity: number;
      }
    >();
    for (const row of rows) {
      const key = [
        row.itemId,
        row.locationId,
        row.storageUnitId,
        row.trackedEntityId,
        row.projectId
      ].join("|");
      const entry = net.get(key) ?? {
        itemId: row.itemId,
        locationId: row.locationId ?? null,
        storageUnitId: row.storageUnitId ?? null,
        trackedEntityId: row.trackedEntityId ?? null,
        projectId: row.projectId ?? null,
        documentType: row.documentType,
        quantity: 0
      };
      entry.quantity += Number(row.quantity);
      net.set(key, entry);
    }
    const positions = [...net.values()].filter(
      (position) => Math.abs(position.quantity) > 1e-9
    );
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    const trackedIds = [
      ...new Set(rows.flatMap((row) => row.trackedEntityId ?? []))
    ];
    const [items, itemCosts, entities] = await Promise.all([
      tx
        .selectFrom("item")
        .select(["id", "itemTrackingType", "replenishmentSystem"])
        .where("companyId", "=", companyId)
        .where("id", "in", itemIds)
        .execute(),
      tx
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
      trackedIds.length === 0
        ? Promise.resolve([])
        : tx
            .selectFrom("trackedEntity")
            .select(["id", "status"])
            .where("companyId", "=", companyId)
            .where("id", "in", trackedIds)
            .execute()
    ]);
    const gone = new Set(
      entities
        .filter((entity) =>
          ["Consumed", "Scrapped"].includes(String(entity.status))
        )
        .map((entity) => entity.id)
    );

    for (const position of positions) {
      const item = items.find((row) => row.id === position.itemId);
      const itemCost = itemCosts.find((row) => row.itemId === position.itemId);
      if (!item || !itemCost) {
        throw new Error(`Item ${position.itemId} has no item or cost record`);
      }
      const quantity = -position.quantity;
      await bookAdjustment(tx as Trx, {
        ledger: {
          postingDate: reversal.today,
          itemId: position.itemId,
          quantity,
          locationId: position.locationId,
          storageUnitId: position.storageUnitId,
          trackedEntityId:
            position.trackedEntityId && !gone.has(position.trackedEntityId)
              ? position.trackedEntityId
              : null,
          entryType: quantity < 0 ? "Negative Adjmt." : "Positive Adjmt.",
          documentId: document.id,
          comment: description,
          projectId: position.projectId,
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
          offsetAccount: null,
          description,
          getJournalId
        }
      });
    }

    if (trackedIds.length > 0) {
      await tx
        .updateTable("trackedEntity")
        .set({ quantity: 0, status: "Consumed" })
        .where("companyId", "=", companyId)
        .where("id", "in", trackedIds)
        .where(
          "status",
          "in",
          trackedEntityStatus.from("Consumed", [
            "Available",
            "Reserved",
            "On Hold",
            "Consumed"
          ])
        )
        .execute();
      await tx
        .updateTable("trackedEntity")
        .set({ quantity: 0 })
        .where("companyId", "=", companyId)
        .where("id", "in", trackedIds)
        .where("status", "in", ["Scrapped", "Rejected"])
        .execute();
    }

    // The negated posting took the stock's original value off inventory; the
    // adjustments took its carrying value off again. Add the original back.
    if (addBackOriginalValue) {
      // An invoice whose receipts posted on their own holds the layers of
      // every receipt, posted or still in Draft: only what was received ever
      // reached inventory.
      const costs =
        receiptsWithStock.length > 0
          ? await receivedValueOfInvoicedReceipts(
              tx as Trx,
              companyId,
              receiptsWithStock
            )
          : await tx
              .selectFrom("costLedger")
              .select(["itemId", (eb) => eb.fn.sum<number>("cost").as("cost")])
              .where("companyId", "=", companyId)
              .where("documentId", "=", document.id)
              .where("itemLedgerType", "<>", "Negative Adjmt.")
              .where("itemLedgerType", "<>", "Positive Adjmt.")
              .groupBy("itemId")
              .execute();
      const lines = costs.flatMap((row) => {
        const value = toBaseAmount(Number(row.cost ?? 0), 1);
        if (value === 0) return [];
        const item = items.find((candidate) => candidate.id === row.itemId);
        const inventory = resolveInventoryAccount(
          item?.replenishmentSystem ?? null,
          reversal.accounting.accountDefaults
        );
        const magnitude = Math.abs(value);
        const inventorySide = value > 0 ? "debit" : "credit";
        return [
          {
            accountId: inventory.account,
            amount:
              inventorySide === "debit"
                ? debit("asset", magnitude)
                : credit("asset", magnitude),
            description: `FORCE DELETE: ${inventory.description}`
          },
          {
            accountId:
              reversal.accounting.accountDefaults
                .inventoryAdjustmentVarianceAccount,
            amount:
              inventorySide === "debit"
                ? credit("expense", magnitude)
                : debit("expense", magnitude),
            description: "FORCE DELETE: Inventory Adjustment Variance Account"
          }
        ];
      });
      if (lines.length > 0) {
        const id = await getJournalId();
        await tx
          .insertInto("journalLine")
          .values(
            lines.map((line) => ({
              journalLineReference: nanoid(),
              ...line,
              journalId: id,
              quantity: 1,
              documentType:
                FORCE_DELETE_JOURNAL_DOCUMENT_TYPES[document.documentType][0]!,
              documentId: document.id,
              companyId
            }))
          )
          .execute();
      }
    }
  });
  if (document.documentType === "receipt") {
    await sql`SELECT public.refresh_receipt_inspection_status(${document.id})`.execute(
      tx
    );
  }
}

/**
 * Gives back to the purchase orders what a purchase invoice invoiced, as its
 * void does: each line's `quantityInvoiced` drops by the invoice line's
 * quantity and `invoicedComplete` follows the billable quantity; the order's
 * status is set again while it is released.
 */
async function restorePurchaseOrderInvoiced(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    invoiceId
  }: { companyId: string; userId: string; invoiceId: string }
): Promise<void> {
  const invoiceLines = await tx
    .selectFrom("purchaseInvoiceLine")
    .select(["purchaseOrderLineId", "quantity"])
    .where("companyId", "=", companyId)
    .where("invoiceId", "=", invoiceId)
    .where("purchaseOrderLineId", "is not", null)
    .execute();
  if (invoiceLines.length === 0) return;
  // The orders before every line of them, as each writer of the lines'
  // counters takes them.
  await lockOrderLines(
    tx as Kysely<KyselyDatabase>,
    "purchaseOrderLine",
    companyId,
    invoiceLines.map((line) => line.purchaseOrderLineId as string)
  );
  const orderLines = await tx
    .selectFrom("purchaseOrderLine")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("purchaseOrderId", "in", (eb) =>
      eb
        .selectFrom("purchaseOrderLine as l")
        .select("l.purchaseOrderId")
        .where("l.companyId", "=", companyId)
        .where(
          "l.id",
          "in",
          invoiceLines.map((line) => line.purchaseOrderLineId as string)
        )
    )
    .orderBy("id")
    .forUpdate()
    .execute();
  const invoicedByLine = new Map<string, number>();
  for (const line of invoiceLines) {
    const id = line.purchaseOrderLineId as string;
    invoicedByLine.set(
      id,
      (invoicedByLine.get(id) ?? 0) + Number(line.quantity ?? 0)
    );
  }
  const now = datetime.timestamp();
  const updated = orderLines.map((line) => {
    const invoiced = invoicedByLine.get(line.id);
    if (invoiced === undefined) return line;
    const quantityInvoiced = getInvoicedPurchaseQuantityAfterVoid(
      Number(line.quantityInvoiced ?? 0),
      invoiced
    );
    return {
      ...line,
      quantityInvoiced,
      invoicedComplete: quantityInvoiced >= getBillableQuantity(line)
    };
  });
  const changes = updated.filter((line) => invoicedByLine.has(line.id));
  if (changes.length > 0) {
    await updateRowsById(
      tx as Kysely<KyselyDatabase>,
      "purchaseOrderLine",
      companyId,
      changes.map((line) => ({
        id: line.id,
        data: {
          quantityInvoiced: line.quantityInvoiced,
          invoicedComplete: line.invoicedComplete,
          updatedBy: userId,
          updatedAt: now
        }
      }))
    );
  }
  const orderIds = [...new Set(updated.map((line) => line.purchaseOrderId))];
  for (const purchaseOrderId of orderIds) {
    const status = purchaseOrderStatusAfterReversal(
      updated
        .filter((line) => line.purchaseOrderId === purchaseOrderId)
        .map((line) => ({
          purchaseOrderLineType: line.purchaseOrderLineType,
          purchaseQuantity: Number(line.purchaseQuantity ?? 0),
          quantityReceived: Number(line.quantityReceived ?? 0),
          quantityInvoiced: Number(line.quantityInvoiced ?? 0)
        }))
    );
    await tx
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
  }
}

/**
 * Gives back to the sales orders what a sales invoice invoiced, as its void
 * does: each order line's `quantityInvoiced` drops by the invoice line's
 * quantity, `invoicedComplete` follows, and the order's status is set again
 * from its lines. The shipments the invoice created are Voided, and the
 * order's shipments lose their invoiced flag while it is not fully invoiced.
 */
async function restoreSalesOrderInvoiced(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    invoiceId
  }: { companyId: string; userId: string; invoiceId: string }
): Promise<void> {
  const now = datetime.timestamp();
  const [invoice, invoiceLines] = await Promise.all([
    tx
      .selectFrom("salesInvoice")
      .select("shipmentId")
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .executeTakeFirst(),
    tx
      .selectFrom("salesInvoiceLine")
      .select(["salesOrderLineId", "quantity"])
      .where("companyId", "=", companyId)
      .where("invoiceId", "=", invoiceId)
      .where("salesOrderLineId", "is not", null)
      .execute()
  ]);
  // The orders before every line of them and before their shipments, as an
  // invoice post takes them.
  await lockOrderLines(
    tx as Kysely<KyselyDatabase>,
    "salesOrderLine",
    companyId,
    invoiceLines.map((line) => line.salesOrderLineId as string)
  );

  await tx
    .updateTable("shipment")
    .set({
      status: "Voided",
      invoiced: false,
      updatedBy: userId,
      updatedAt: now
    })
    .where("companyId", "=", companyId)
    .where("sourceDocument", "=", "Sales Invoice")
    .where("sourceDocumentId", "=", invoiceId)
    .where("status", "in", shipmentStatus.from("Voided"))
    .execute();
  if (invoice?.shipmentId) {
    await tx
      .updateTable("shipment")
      .set({ invoiced: false, updatedBy: userId, updatedAt: now })
      .where("id", "=", invoice.shipmentId)
      .where("companyId", "=", companyId)
      .execute();
  }
  if (invoiceLines.length === 0) return;

  const invoicedByLine = new Map<string, number>();
  for (const line of invoiceLines) {
    const id = line.salesOrderLineId as string;
    invoicedByLine.set(
      id,
      (invoicedByLine.get(id) ?? 0) + Number(line.quantity ?? 0)
    );
  }
  const orderLines = await tx
    .selectFrom("salesOrderLine")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("salesOrderId", "in", (eb) =>
      eb
        .selectFrom("salesOrderLine as l")
        .select("l.salesOrderId")
        .where("l.companyId", "=", companyId)
        .where("l.id", "in", [...invoicedByLine.keys()])
    )
    .orderBy("id")
    .forUpdate()
    .execute();
  const updated = orderLines.map((line) => {
    const invoiced = invoicedByLine.get(line.id);
    const saleQuantity = Number(line.saleQuantity ?? 0);
    if (invoiced === undefined || saleQuantity <= 0) return line;
    const quantityInvoiced = Math.max(
      0,
      Number(line.quantityInvoiced ?? 0) - invoiced
    );
    return {
      ...line,
      quantityInvoiced,
      invoicedComplete: quantityInvoiced >= saleQuantity
    };
  });
  const changes = updated.filter((line, index) => line !== orderLines[index]);
  if (changes.length > 0) {
    await updateRowsById(
      tx as Kysely<KyselyDatabase>,
      "salesOrderLine",
      companyId,
      changes.map((line) => ({
        id: line.id,
        data: {
          quantityInvoiced: line.quantityInvoiced,
          invoicedComplete: line.invoicedComplete,
          updatedBy: userId,
          updatedAt: now
        }
      }))
    );
  }
  for (const salesOrderId of new Set(
    changes.map((line) => line.salesOrderId)
  )) {
    const lines = updated.filter((line) => line.salesOrderId === salesOrderId);
    const allInvoiced = lines.every(
      (line) => line.salesOrderLineType === "Comment" || line.invoicedComplete
    );
    const allShipped = lines.every(
      (line) =>
        line.salesOrderLineType === "Comment" ||
        line.salesOrderLineType === "Service" ||
        line.sentComplete
    );
    const status: Database["public"]["Enums"]["salesOrderStatus"] =
      allInvoiced && allShipped
        ? "Completed"
        : allInvoiced
          ? "To Ship"
          : allShipped
            ? "To Invoice"
            : "To Ship and Invoice";
    if (!allInvoiced) {
      await tx
        .updateTable("shipment")
        .set({ invoiced: false })
        .where("sourceDocumentId", "=", salesOrderId)
        .where("companyId", "=", companyId)
        .execute();
    }
    await tx
      .updateTable("salesOrder")
      .set({ status, updatedBy: userId, updatedAt: now })
      .where("id", "=", salesOrderId)
      .where("companyId", "=", companyId)
      .where("status", "in", salesOrderStatus.from(status))
      .execute();
  }
}

/**
 * A purchase invoice's cost on a fixed asset: its CIP rows go and the
 * asset's acquisition cost drops by them. For an asset capitalized since,
 * that value moved from the CIP account into the asset account, so it moves
 * back (Dr the account the invoice line debited, Cr the asset class's asset
 * account), and the negated invoice posting then takes it off CIP.
 * Depreciation already posted on it stays.
 */
async function reverseCapitalizedCip(
  tx: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    invoiceId,
    getJournalId
  }: {
    companyId: string;
    userId: string;
    invoiceId: string;
    getJournalId: () => Promise<string>;
  }
): Promise<void> {
  const cipRows = await tx
    .selectFrom("fixedAssetCipCost as c")
    .innerJoin("fixedAsset as a", (join) =>
      join
        .onRef("a.id", "=", "c.fixedAssetId")
        .onRef("a.companyId", "=", "c.companyId")
    )
    .leftJoin("fixedAssetClass as k", (join) =>
      join
        .onRef("k.id", "=", "a.fixedAssetClassId")
        .onRef("k.companyId", "=", "a.companyId")
    )
    .select([
      "c.id",
      "c.fixedAssetId",
      "c.amount",
      "c.journalId",
      "c.sourceDocumentLineId",
      "a.status",
      "a.acquisitionCost",
      "k.assetAccountId"
    ])
    .where("c.companyId", "=", companyId)
    .where("c.sourceDocumentId", "=", invoiceId)
    .execute();
  if (cipRows.length === 0) return;

  // A capitalized asset moved this cost from its CIP class's account into
  // its asset class's account: the capitalization transfer names the CIP
  // class it left (`fromClassId`). Both accounts are resolved before anything
  // is written, and a cost with no account to move back refuses.
  const capitalized = cipRows.filter(
    (row) => row.status !== "Under Construction"
  );
  if (capitalized.length > 0) {
    const transfers = await tx
      .selectFrom("fixedAssetTransfer as t")
      .innerJoin("fixedAssetClass as k", (join) =>
        join
          .onRef("k.id", "=", "t.fromClassId")
          .onRef("k.companyId", "=", "t.companyId")
      )
      .select(["t.fixedAssetId", "t.createdAt", "k.assetAccountId"])
      .where("t.companyId", "=", companyId)
      .where("t.type", "=", "Capitalization")
      .where(
        "t.fixedAssetId",
        "in",
        capitalized.map((row) => row.fixedAssetId)
      )
      .orderBy("t.createdAt", "desc")
      .execute();
    const cipAccountByAsset = new Map<string, string>();
    for (const transfer of transfers) {
      if (
        transfer.assetAccountId &&
        !cipAccountByAsset.has(transfer.fixedAssetId)
      ) {
        cipAccountByAsset.set(transfer.fixedAssetId, transfer.assetAccountId);
      }
    }
    const lines = capitalized.flatMap((row) => {
      const cipAccount = cipAccountByAsset.get(row.fixedAssetId);
      const assetAccount = row.assetAccountId;
      if (!cipAccount || !assetAccount) {
        throw new ValidationError({
          message:
            "A fixed asset this invoice paid for was capitalized, and its construction-in-progress account could not be found. Reverse the capitalization first."
        });
      }
      const magnitude = Math.abs(Number(row.amount));
      if (magnitude === 0) return [];
      return [
        {
          accountId: cipAccount,
          amount: debit("asset", magnitude),
          description: "FORCE DELETE: Construction in Progress"
        },
        {
          accountId: assetAccount,
          amount: credit("asset", magnitude),
          description: "FORCE DELETE: Fixed Asset"
        }
      ];
    });
    if (lines.length > 0) {
      const id = await getJournalId();
      await tx
        .insertInto("journalLine")
        .values(
          lines.map((line) => ({
            journalLineReference: nanoid(),
            ...line,
            journalId: id,
            quantity: 1,
            documentType: "Invoice" as const,
            documentId: invoiceId,
            companyId
          }))
        )
        .execute();
    }
  }

  const costByAsset = new Map<string, number>();
  for (const row of cipRows) {
    costByAsset.set(
      row.fixedAssetId,
      (costByAsset.get(row.fixedAssetId) ?? 0) + Number(row.amount)
    );
  }
  const now = datetime.timestamp();
  for (const [fixedAssetId, cost] of costByAsset) {
    await tx
      .updateTable("fixedAsset")
      .set((eb) => ({
        acquisitionCost: sql`GREATEST(0, ${eb.ref("acquisitionCost")} - ${cost})`,
        updatedBy: userId,
        updatedAt: now
      }))
      .where("id", "=", fixedAssetId)
      .where("companyId", "=", companyId)
      .execute();
  }
  await tx
    .deleteFrom("fixedAssetCipCost")
    .where("companyId", "=", companyId)
    .where(
      "id",
      "in",
      cipRows.map((row) => row.id)
    )
    .execute();
}

/**
 * Takes a sales invoice's recognized revenue back before its void, which
 * refuses while any of its schedule rows is Posted: one journal, today,
 * reverses each Posted row (Dr the revenue account it credited, Cr the
 * deferred account it debited), and the rows leave their runs. The runs stay
 * Posted, smaller by this invoice; the void then removes the rest.
 */
export async function reverseRecognizedRevenue(
  db: Kysely<KyselyDatabase> | KyselyTx,
  {
    companyId,
    userId,
    document,
    reversal
  }: {
    companyId: string;
    userId: string;
    document: ForceDeleteDocument;
    reversal: ForceDeleteReversalAccounting;
  }
): Promise<number> {
  if (document.documentType !== "salesInvoice") return 0;
  return withTransaction(db, async (tx) => {
    const schedules = await tx
      .selectFrom("revenueRecognitionSchedule")
      .select(["id", "amount", "debitAccountId", "creditAccountId"])
      .where("companyId", "=", companyId)
      .where("status", "=", "Posted")
      .where("salesInvoiceLineId", "in", (eb) =>
        eb
          .selectFrom("salesInvoiceLine")
          .select("id")
          .where("companyId", "=", companyId)
          .where("invoiceId", "=", document.id)
      )
      .forUpdate()
      .execute();
    if (schedules.length === 0) return 0;
    const { postingStatus, accountingPeriodId } = reversal.accounting;
    await assertPostingStatusUnchanged(tx, companyId, postingStatus);
    const types = await accountTypes(
      tx,
      companyId,
      schedules.flatMap((row) => [row.debitAccountId, row.creditAccountId])
    );
    const journal = await tx
      .insertInto("journal")
      .values({
        journalEntryId: await getNextSequence(tx, "journalEntry", companyId),
        accountingPeriodId,
        description: `FORCE DELETE ${document.readableId}: recognized revenue`,
        postingDate: reversal.today,
        companyId,
        sourceType: "Sales Invoice",
        status: postingStatus,
        postedAt: datetime.timestamp(),
        postedBy: userId,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const lines = schedules.flatMap((row) => {
      const magnitude = Math.abs(Number(row.amount));
      if (magnitude === 0 || !row.debitAccountId || !row.creditAccountId) {
        return [];
      }
      const revenueType = types.get(row.creditAccountId) ?? "revenue";
      const deferredType = types.get(row.debitAccountId) ?? "liability";
      return [
        {
          accountId: row.creditAccountId,
          amount: debit(revenueType, magnitude),
          description: "FORCE DELETE: Recognized Revenue"
        },
        {
          accountId: row.debitAccountId,
          amount: credit(deferredType, magnitude),
          description: "FORCE DELETE: Deferred Revenue"
        }
      ];
    });
    if (lines.length > 0) {
      await tx
        .insertInto("journalLine")
        .values(
          lines.map((line) => ({
            journalLineReference: nanoid(),
            ...line,
            journalId: journal.id,
            quantity: 1,
            documentType: "Invoice" as const,
            documentId: document.id,
            companyId
          }))
        )
        .execute();
    }
    const ids = schedules.map((row) => row.id);
    await tx
      .deleteFrom("revenueRecognitionRunLine")
      .where("companyId", "=", companyId)
      .where("scheduleId", "in", ids)
      .execute();
    await tx
      .deleteFrom("revenueRecognitionSchedule")
      .where("companyId", "=", companyId)
      .where("id", "in", ids)
      .execute();
    return schedules.length;
  });
}

/** Role readers (`classifyAccountingPostingRole`) match descriptions exactly,
 *  so the prefixed change lines take no role. */
export const LINE_ACCOUNT_CHANGE_PREFIX = "Account change: ";

export const LINE_ACCOUNT_CHANGE_BEFORE_CUTOVER_ERROR =
  "This invoice is from before your accounting cutover. Record a journal entry to correct it instead.";

export type InvoiceLineLeg = {
  id: string;
  accountId: string | null;
  accountClass: AccountClass | null;
  /** Natural-balance signed, as stored. */
  amount: number;
  quantity: number;
  description: string | null;
  documentType: Database["public"]["Enums"]["journalLineDocumentType"] | null;
  documentId: string | null;
  externalDocumentId: string | null;
  documentLineReference: string | null;
  journalLineReference: string;
  accountDefaultRole: string | null;
  postingDate: string;
  dimensions: Readonly<Record<string, string>>;
};

export type InvoiceLinePositionTarget = {
  accountId: string;
  quantity: number;
  documentLineReference: string | null;
  /** Debit-signed: a revenue credit is negative. */
  amount: number;
  dimensions: Readonly<Record<string, string | null>>;
};

export type InvoiceLinePosition = {
  /** The group's leg on the account; the change copies its keys and dimensions. */
  leg: InvoiceLineLeg & { accountId: string; accountClass: AccountClass };
  /** What the group holds on the account, debit-signed. */
  amount: number;
  postingDate: string;
  /** Every leg of the group, on any account. */
  groupLegIds: string[];
  /** The other accounts the group holds an amount on (shipping, tax, AR). */
  otherAccountIds: string[];
};

const legValue = (leg: InvoiceLineLeg) =>
  leg.accountClass ? debitSigned(leg.accountClass, Number(leg.amount)) : 0;

/** A position, or why there is none: no group holds the line's amount on
 *  the account (`missing`), or several do and nothing tells them apart
 *  (`ambiguous`). */
export type InvoiceLinePositionMatch =
  | { position: InvoiceLinePosition; refusal: null }
  | { position: null; refusal: "missing" | "ambiguous" };

/**
 * The `journalLineReference` group holding the line's amount on
 * `target.accountId`. No journal line links to its invoice line, so the group
 * is matched on what the posting copies from the line (quantity, order line
 * reference, dimensions) and on the amount the posting computed, and must
 * still hold that amount there. Every group is checked the same way, a sole
 * one too: a group that differs is another line's.
 */
export function findInvoiceLinePosition(
  legs: readonly InvoiceLineLeg[],
  target: InvoiceLinePositionTarget
): InvoiceLinePositionMatch {
  const missing = { position: null, refusal: "missing" } as const;
  if (equals(target.amount, 0)) return missing;
  const onAccount = (leg: InvoiceLineLeg) =>
    leg.accountId === target.accountId && leg.accountClass !== null;

  // Net of the posting, every change into and out of the group, and a void.
  const held = new Map<string, number>();
  for (const leg of legs) {
    if (!onAccount(leg)) continue;
    held.set(
      leg.journalLineReference,
      round((held.get(leg.journalLineReference) ?? 0) + legValue(leg))
    );
  }

  // A dimension the leg lacks was inactive or empty when it posted.
  const matchesDimensions = (leg: InvoiceLineLeg) =>
    Object.entries(target.dimensions).every(
      ([entityType, value]) =>
        !(entityType in leg.dimensions) ||
        leg.dimensions[entityType] === (value ?? undefined)
    );

  const groups = new Set<string>();
  const candidates = legs.filter((leg) => {
    if (!onAccount(leg)) return false;
    if (leg.description?.startsWith("VOID: ")) return false;
    if (!equals(Number(leg.quantity), round(target.quantity))) return false;
    if ((leg.documentLineReference ?? null) !== target.documentLineReference) {
      return false;
    }
    if (!matchesDimensions(leg)) return false;
    const value = legValue(leg);
    if (!equals(value, target.amount)) return false;
    if (!equals(held.get(leg.journalLineReference) ?? 0, value)) return false;
    if (groups.has(leg.journalLineReference)) return false;
    groups.add(leg.journalLineReference);
    return true;
  });
  if (candidates.length > 1) return { position: null, refusal: "ambiguous" };
  const leg = candidates[0];
  if (!leg?.accountId || !leg.accountClass) return missing;

  const group = legs.filter(
    (row) => row.journalLineReference === leg.journalLineReference
  );
  const others = new Map<string, number>();
  for (const row of group) {
    if (!row.accountId || row.accountId === target.accountId) continue;
    others.set(
      row.accountId,
      round((others.get(row.accountId) ?? 0) + legValue(row))
    );
  }
  return {
    position: {
      leg: { ...leg, accountId: leg.accountId, accountClass: leg.accountClass },
      amount: held.get(leg.journalLineReference) ?? 0,
      postingDate: group
        .map((row) => row.postingDate)
        .reduce((a, b) => (b < a ? b : a)),
      groupLegIds: group.map((row) => row.id),
      otherAccountIds: [...others]
        .filter(([, value]) => !equals(value, 0))
        .map(([accountId]) => accountId)
    },
    refusal: null
  };
}

/** Refuses a new account another leg of the line's posting holds an amount
 *  on (a sales line's shipping account, say): the group would then hold both
 *  there, and no later read could tell the line's share apart. */
export function lineAccountChangeTargetRefusal(
  position: Pick<InvoiceLinePosition, "otherAccountIds">,
  to: { id: string; number: string | null; name: string | null }
): string | null {
  if (!position.otherAccountIds.includes(to.id)) return null;
  const label = [to.number, to.name].filter(Boolean).join(" ") || to.id;
  return `This line's posting already has another amount on ${label}, so the line cannot move there. Choose another account.`;
}

export type LineAccountChangeLine = Omit<
  Database["public"]["Tables"]["journalLine"]["Insert"],
  "id" | "journalId"
>;

/** Both lines carry the group's document keys, so a void of the invoice
 *  reverses them with the posting, and a later change finds the new line as
 *  it found the posting. */
export function buildLineAccountChangeLines(
  position: InvoiceLinePosition,
  to: { accountId: string; accountClass: AccountClass },
  companyId: string
): LineAccountChangeLine[] {
  const { leg, amount } = position;
  const keys = {
    description: `${LINE_ACCOUNT_CHANGE_PREFIX}${leg.description ?? ""}`,
    documentType: leg.documentType,
    documentId: leg.documentId,
    externalDocumentId: leg.externalDocumentId,
    documentLineReference: leg.documentLineReference,
    journalLineReference: leg.journalLineReference,
    companyId
  };
  return [
    {
      ...keys,
      accountId: leg.accountId,
      // A stand-in line's role goes with its reversal, as a void's does.
      accountDefaultRole: leg.accountDefaultRole,
      amount: debitSigned(leg.accountClass, -amount),
      quantity: -Number(leg.quantity)
    },
    {
      ...keys,
      accountId: to.accountId,
      amount: debitSigned(to.accountClass, amount),
      quantity: Number(leg.quantity)
    }
  ];
}

type PeriodNameFields = {
  fiscalYear: number | null;
  periodNumber: number | null;
  startDate: string;
  endDate: string;
};

/** "FY2026 · Period 3", as the period close screen names a period. */
export function accountingPeriodName(period: PeriodNameFields): string {
  return period.fiscalYear && period.periodNumber
    ? `FY${period.fiscalYear} · Period ${period.periodNumber}`
    : `${period.startDate} to ${period.endDate}`;
}

/** Why a posted invoice cannot be changed in its period, or null when the
 *  period is Open. `action` finishes "Reopen it before …". */
export function lineAccountChangePeriodRefusal(
  period: PeriodNameFields & {
    closeStatus: string;
    closedAt: string | Date | null;
  },
  action = "changing the account"
): string | null {
  const name = accountingPeriodName(period);
  if (period.closeStatus === "Closed" || period.closedAt) {
    return `Accounting period ${name} is closed. Reopen it before ${action}.`;
  }
  if (period.closeStatus === "Locked") {
    return `Accounting period ${name} is locked. Unlock it before ${action}.`;
  }
  return null;
}

export const changeInvoiceLineAccountInput = z.object({
  side: z.enum(["sales", "purchase"]),
  invoiceId: z.string().min(1),
  lineId: z.string().min(1),
  accountId: z.string().min(1)
});

const LINE_ACCOUNT_SIDES = {
  sales: {
    label: "Sales Invoice",
    sourceType: "Sales Invoice",
    accountClasses: ["Revenue"]
  },
  purchase: {
    label: "Purchase Invoice",
    sourceType: "Purchase Invoice",
    accountClasses: purchaseLineAccountClasses
  }
} as const;

const isPostedInvoice = (invoice: {
  status: string;
  postingDate: string | null;
}) =>
  !!invoice.postingDate &&
  !["Draft", "Pending", "Voided"].includes(invoice.status);

type LineAccountFacts = {
  invoice: {
    id: string;
    invoiceId: string;
    status: string;
    postingDate: string | null;
  };
  /** The accounts the line's amount may sit on, in the order to look. */
  accountIds: string[];
  target: Omit<InvoiceLinePositionTarget, "accountId">;
};

async function salesLineAccountFacts(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string,
  lineId: string,
  lock: boolean
): Promise<LineAccountFacts> {
  const invoice = await db
    .selectFrom("salesInvoice")
    .select(["id", "invoiceId", "status", "postingDate"])
    .where("id", "=", invoiceId)
    .where("companyId", "=", companyId)
    .$if(lock, (query) => query.forUpdate())
    .executeTakeFirst();
  if (!invoice) throw new NotFoundError({ message: "Sales invoice not found" });

  const [lines, shipment] = await inOrder([
    () => many(db, "salesInvoiceLine", { invoiceId, companyId }),
    () =>
      maybeSingle(
        db,
        "salesInvoiceShipment",
        { companyId, id: invoiceId },
        { columns: ["shippingCost"] }
      )
  ]);
  if (lines.error) throw new Error("Failed to fetch sales invoice lines");
  if (shipment.error) throw new Error("Failed to fetch sales invoice shipment");
  const line = lines.data.find((row) => row.id === lineId);
  if (!line)
    throw new NotFoundError({ message: "Sales invoice line not found" });
  if (line.invoiceLineType === "Comment") {
    throw new ValidationError({
      message: "A comment line posts nothing to change."
    });
  }
  if (postingLineRevenue(line).book !== "sales") {
    throw new ValidationError({
      message:
        "Only a line whose revenue posted to the Sales account can change account. Deferred, contract, rental, service job and fixed asset lines post through accounts their schedules and assets read."
    });
  }

  const allocations = allocateSalesHeaderShipping(
    lines.data,
    shipment.data?.shippingCost ?? 0
  );
  const amounts = roundSalesPostingAmounts({
    ...line,
    allocatedHeaderShipping: allocations.get(line.id) ?? 0
  });
  return {
    invoice: {
      ...invoice,
      postingDate: invoice.postingDate ? String(invoice.postingDate) : null
    },
    accountIds: line.accountId ? [line.accountId] : [],
    target: {
      quantity: line.quantity,
      documentLineReference: line.salesOrderLineId
        ? journalReference.to.salesInvoice(line.salesOrderLineId)
        : null,
      amount: debitSigned("Revenue", amounts.salesRevenueBase),
      dimensions: {
        Item: line.itemId ?? null,
        Location: line.locationId ?? null,
        Project: line.projectId ?? null
      }
    }
  };
}

async function purchaseLineAccountFacts(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string,
  lineId: string,
  lock: boolean
): Promise<LineAccountFacts> {
  const invoice = await db
    .selectFrom("purchaseInvoice")
    .select([
      "id",
      "invoiceId",
      "status",
      "postingDate",
      "dateIssued",
      "exchangeRate"
    ])
    .where("id", "=", invoiceId)
    .where("companyId", "=", companyId)
    .$if(lock, (query) => query.forUpdate())
    .executeTakeFirst();
  if (!invoice)
    throw new NotFoundError({ message: "Purchase invoice not found" });

  const [lines, delivery] = await inOrder([
    () => many(db, "purchaseInvoiceLine", { invoiceId, companyId }),
    () =>
      maybeSingle(
        db,
        "purchaseInvoiceDelivery",
        { companyId, id: invoiceId },
        { columns: ["supplierShippingCost"] }
      )
  ]);
  if (lines.error) throw new Error("Failed to fetch purchase invoice lines");
  if (delivery.error) {
    throw new Error("Failed to fetch purchase invoice delivery");
  }
  const line = lines.data.find((row) => row.id === lineId);
  if (!line)
    throw new NotFoundError({ message: "Purchase invoice line not found" });
  if (line.invoiceLineType !== "G/L Account" || !line.accountId) {
    throw new ValidationError({
      message:
        "Only a G/L Account line can change account. Item, fixed asset and lease lines post through inventory, asset and lease accounts."
    });
  }

  // Split the lines' tax as the posting did, on the invoice's tax point:
  // the recoverable share went to Tax Paid, not to the line's account.
  const taxPoint = invoice.dateIssued ?? invoice.postingDate;
  const taxCodes = await loadTaxCodes(
    db,
    companyId,
    lines.data.map((row) => row.taxCodeId),
    taxPoint ? String(taxPoint) : null
  );
  const amounts = calculatePurchasePostingAmounts({
    lines: withPurchaseTax(lines.data, taxCodes),
    exchangeRate: invoice.exchangeRate ?? 1,
    supplierShippingCost: delivery.data?.supplierShippingCost ?? 0
  }).find((row) => row.id === line.id);
  if (!amounts) throw new Error("Failed to compute the line's posted amount");
  return {
    invoice: {
      ...invoice,
      postingDate: invoice.postingDate ? String(invoice.postingDate) : null
    },
    accountIds: [line.accountId],
    target: {
      quantity: amounts.inventoryQuantity,
      documentLineReference: line.purchaseOrderLineId
        ? journalReference.to.purchaseInvoice(line.purchaseOrderLineId)
        : null,
      // The posting debits the line's account.
      amount: round(amounts.totalBaseCost),
      dimensions: {
        Location: line.locationId ?? null,
        CostCenter: line.costCenterId ?? null,
        Project: line.projectId ?? null,
        ProjectElement: line.projectElementId ?? null
      }
    }
  };
}

async function invoiceLineLegs(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string,
  sourceType: "Sales Invoice" | "Purchase Invoice"
): Promise<InvoiceLineLeg[]> {
  const rows = await db
    .selectFrom("journalLine")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "journalLine.journalId")
        .onRef("journal.companyId", "=", "journalLine.companyId")
    )
    .leftJoin("account", "account.id", "journalLine.accountId")
    .select([
      "journalLine.id",
      "journalLine.accountId",
      "journalLine.amount",
      "journalLine.quantity",
      "journalLine.description",
      "journalLine.documentType",
      "journalLine.documentId",
      "journalLine.externalDocumentId",
      "journalLine.documentLineReference",
      "journalLine.journalLineReference",
      "journalLine.accountDefaultRole",
      sql<string>`"journal"."postingDate"::text`.as("postingDate"),
      "account.class as accountClass"
    ])
    .where("journalLine.companyId", "=", companyId)
    .where("journalLine.documentType", "=", "Invoice")
    .where("journalLine.documentId", "=", invoiceId)
    .where("journal.sourceType", "=", sourceType)
    .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
    .execute();
  if (rows.length === 0) return [];

  const dimensionRows = await db
    .selectFrom("journalLineDimension")
    .innerJoin("dimension", "dimension.id", "journalLineDimension.dimensionId")
    .select([
      "journalLineDimension.journalLineId",
      "journalLineDimension.valueId",
      "dimension.entityType"
    ])
    .where("journalLineDimension.companyId", "=", companyId)
    .where(
      "journalLineDimension.journalLineId",
      "in",
      rows.map((row) => row.id)
    )
    .execute();
  const dimensions = new Map<string, Record<string, string>>();
  for (const row of dimensionRows) {
    const values = dimensions.get(row.journalLineId) ?? {};
    values[row.entityType] = row.valueId;
    dimensions.set(row.journalLineId, values);
  }

  return rows.map((row) => ({
    ...row,
    accountClass: isAccountClass(row.accountClass) ? row.accountClass : null,
    amount: Number(row.amount),
    quantity: Number(row.quantity),
    dimensions: dimensions.get(row.id) ?? {}
  }));
}

/**
 * Tries the line's own account, then, for a sales line, every account the
 * posting credited as its Sales Account. Sales posting never reads the line's
 * account (convert copies the order line's into it), so it holds the amount
 * only once a change moved it there.
 */
export function locateInvoiceLinePosition(
  legs: readonly InvoiceLineLeg[],
  side: "sales" | "purchase",
  lineAccountIds: readonly string[],
  target: Omit<InvoiceLinePositionTarget, "accountId">
): InvoiceLinePositionMatch {
  const accountIds = new Set(lineAccountIds);
  if (side === "sales") {
    for (const leg of legs) {
      if (leg.description === "Sales Account" && leg.accountId) {
        accountIds.add(leg.accountId);
      }
    }
  }
  for (const accountId of accountIds) {
    const match = findInvoiceLinePosition(legs, { ...target, accountId });
    // A tie on any account ends the search: the line's group may be either.
    if (match.refusal !== "missing") return match;
  }
  return { position: null, refusal: "missing" };
}

const LINE_POSITION_REFUSALS = {
  missing:
    "This line's posted amount could not be found on its account, so it cannot change account. Record a journal entry to correct it instead.",
  ambiguous:
    "Another line of this invoice posted the same amount with the same quantity and dimensions, so this line's posting cannot be told apart from it. Record a journal entry to correct it instead."
} as const;

/** Runs every refusal that does not depend on the new account. `lock` reads
 *  the invoice FOR UPDATE: pass it only inside the change's transaction. */
async function readInvoiceLinePosition(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  args: { side: "sales" | "purchase"; invoiceId: string; lineId: string },
  lock: boolean
): Promise<{ facts: LineAccountFacts; position: InvoiceLinePosition }> {
  const { side, invoiceId, lineId } = args;
  const facts =
    side === "sales"
      ? await salesLineAccountFacts(db, companyId, invoiceId, lineId, lock)
      : await purchaseLineAccountFacts(db, companyId, invoiceId, lineId, lock);
  if (!isPostedInvoice(facts.invoice)) {
    throw new ValidationError({
      message:
        facts.invoice.status === "Voided"
          ? "A voided invoice's lines cannot change account."
          : "Only a posted invoice's lines can change account. Edit the line while the invoice is a Draft."
    });
  }
  // Before the cutover another system kept the books: the invoice's journal
  // was superseded by the opening balance.
  await refuseVoidBeforeCutover(
    db,
    companyId,
    facts.invoice.postingDate,
    LINE_ACCOUNT_CHANGE_BEFORE_CUTOVER_ERROR
  );

  // The project ledger holds a charged line's cost against the project's
  // account, which replaced the line's own.
  const projectCharge = await db
    .selectFrom("projectLedger")
    .select("id")
    .where("companyId", "=", companyId)
    .where("documentId", "=", invoiceId)
    .where("documentLineId", "=", lineId)
    .executeTakeFirst();
  if (projectCharge) {
    throw new ValidationError({
      message:
        "This line is charged to a project, which posted it to the project's account. Record a journal entry to correct it instead."
    });
  }

  const legs = await invoiceLineLegs(
    db,
    companyId,
    invoiceId,
    LINE_ACCOUNT_SIDES[side].sourceType
  );
  const match = locateInvoiceLinePosition(
    legs,
    side,
    facts.accountIds,
    facts.target
  );
  if (!match.position) {
    throw new ValidationError({
      message: LINE_POSITION_REFUSALS[match.refusal]
    });
  }
  const { position } = match;

  const eliminated = await db
    .selectFrom("intercompanyEliminationLine")
    .select("id")
    .where("companyId", "=", companyId)
    .where("journalLineId", "in", position.groupLegIds)
    .executeTakeFirst();
  if (eliminated) {
    throw new ValidationError({
      message:
        "Intercompany eliminations read this line's posted account, so it cannot change. Record a journal entry to correct it instead."
    });
  }

  return { facts, position };
}

export const invoiceLinePostedAccountInput = z.object({
  side: z.enum(["sales", "purchase"]),
  invoiceId: z.string().min(1),
  lineId: z.string().min(1)
});

export type InvoiceLinePostedAccount = {
  invoiceId: string;
  lineId: string;
  accountId: string;
  accountNumber: string | null;
  accountName: string | null;
  /** The amount on the account, unsigned. */
  amount: number;
  postingDate: string;
};

/** The journal match `changeInvoiceLineAccount` moves, never the line's
 *  `accountId`; refused with the change's own messages. */
export async function getInvoiceLinePostedAccount(
  ctx: ServiceContext,
  raw: z.input<typeof invoiceLinePostedAccountInput>
): Promise<InvoiceLinePostedAccount> {
  const args = invoiceLinePostedAccountInput.parse(raw);
  const db = ctx.asSystem.pg;
  const { position } = await readInvoiceLinePosition(
    db,
    ctx.company.id,
    args,
    false
  );
  const account = await db
    .selectFrom("account")
    .select(["number", "name"])
    .where("id", "=", position.leg.accountId)
    .where("companyGroupId", "=", ctx.company.groupId)
    .executeTakeFirst();
  return {
    invoiceId: args.invoiceId,
    lineId: args.lineId,
    accountId: position.leg.accountId,
    accountNumber: account?.number ?? null,
    accountName: account?.name ?? null,
    amount: Math.abs(position.amount),
    postingDate: position.postingDate
  };
}

/** One journal dated on the original posting, in its period, which must be
 *  Open; then the line records the new account. */
export async function changeInvoiceLineAccount(
  ctx: ServiceContext,
  raw: z.input<typeof changeInvoiceLineAccountInput>
) {
  const { side, invoiceId, lineId, accountId } =
    changeInvoiceLineAccountInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const { label, sourceType, accountClasses } = LINE_ACCOUNT_SIDES[side];

  const postingStatus = await journalPostingStatus(db, companyId);

  return db.transaction().execute(async (trx) => {
    await assertPostingStatusUnchanged(trx, companyId, postingStatus);
    // Reads the invoice FOR UPDATE: a second change, or a void, waits.
    const { facts, position } = await readInvoiceLinePosition(
      trx,
      companyId,
      { side, invoiceId, lineId },
      true
    );

    const to = await trx
      .selectFrom("account")
      .select(["id", "number", "name", "class", "active", "isGroup"])
      .where("id", "=", accountId)
      .where("companyGroupId", "=", ctx.company.groupId)
      .executeTakeFirst();
    const toClass = accountClasses.find((c) => c === to?.class);
    if (!to || !to.active || to.isGroup || !toClass) {
      throw new ValidationError({
        message: `Choose an active ${new Intl.ListFormat("en", { type: "disjunction" }).format(accountClasses)} account that is not a group.`
      });
    }
    if (position.leg.accountId === to.id) {
      throw new ValidationError({
        message: "The line is already posted to this account."
      });
    }
    const targetRefusal = lineAccountChangeTargetRefusal(position, to);
    if (targetRefusal) throw new ValidationError({ message: targetRefusal });

    // A Provisional journal has no period.
    const postingDate = position.postingDate;
    let accountingPeriodId: string | null = null;
    if (postingStatus === "Posted") {
      const period = await trx
        .selectFrom("accountingPeriod")
        .select([
          "closeStatus",
          "closedAt",
          "fiscalYear",
          "periodNumber",
          sql<string>`"startDate"::text`.as("startDate"),
          sql<string>`"endDate"::text`.as("endDate")
        ])
        .where("companyId", "=", companyId)
        .where("startDate", "<=", postingDate)
        .where("endDate", ">=", postingDate)
        .orderBy("startDate")
        // FOR UPDATE, as `resolveAccountingPeriod` locks it next: two
        // changes that each held a share lock would deadlock on the upgrade.
        .forUpdate()
        .executeTakeFirst();
      const refusal = period ? lineAccountChangePeriodRefusal(period) : null;
      if (refusal) throw new ValidationError({ message: refusal });
      accountingPeriodId = (
        await resolveAccountingPeriod(trx, companyId, postingDate, "historical")
      ).id;
    }

    const lines = buildLineAccountChangeLines(
      position,
      { accountId: to.id, accountClass: toClass },
      companyId
    );
    const journalEntryId = await getNextSequence(
      trx,
      "journalEntry",
      companyId
    );
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId,
        accountingPeriodId,
        description: `Account change ${label} ${facts.invoice.invoiceId}`,
        postingDate,
        companyId,
        sourceType,
        status: postingStatus,
        postedAt: datetime.timestamp(),
        postedBy: userId,
        createdBy: userId
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();
    const lineIds = await allocateJournalLineIds(trx, lines.length);
    await trx
      .insertInto("journalLine")
      .values(
        lines.map((line, index) => ({
          ...line,
          id: lineIds[index]!,
          journalId: journal.id,
          createdBy: userId
        }))
      )
      .execute();
    // Both lines take the posted line's dimensions. One call each: the helper
    // maps an original line to a single copy.
    for (const changeLineId of lineIds) {
      await copyJournalLineDimensions(trx, {
        companyId,
        reversals: [
          { originalLineId: position.leg.id, reversingLineId: changeLineId }
        ]
      });
    }

    const lineUpdate = {
      accountId: to.id,
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    };
    const recorded =
      side === "sales"
        ? await trx
            .updateTable("salesInvoiceLine")
            .set(lineUpdate)
            .where("id", "=", lineId)
            .where("invoiceId", "=", invoiceId)
            .where("companyId", "=", companyId)
            .executeTakeFirst()
        : await trx
            .updateTable("purchaseInvoiceLine")
            .set(lineUpdate)
            .where("id", "=", lineId)
            .where("invoiceId", "=", invoiceId)
            .where("companyId", "=", companyId)
            .executeTakeFirst();
    if (Number(recorded.numUpdatedRows) !== 1) {
      throw new Error("Failed to record the line's new account");
    }

    return {
      invoiceId,
      lineId,
      journalId: journal.id,
      journalEntryId,
      fromAccountId: position.leg.accountId,
      toAccountId: to.id,
      amount: Math.abs(position.amount),
      postingDate
    };
  });
}

export const ROUNDING_LINE_DESCRIPTION = "Rounding";

export const adjustPurchaseInvoiceRoundingInput = z.object({
  invoiceId: z.string().min(1),
  targetTotal: z.number().finite()
});

export const ROUNDING_BEFORE_CUTOVER_ERROR =
  "This invoice is from before your accounting cutover. Record a journal entry to correct it instead.";

/** Statuses whose lines are never changed for rounding. */
const ROUNDING_REFUSED_STATUSES: Record<string, string> = {
  Pending: "The invoice is being posted. Try again in a moment.",
  Voided: "A voided invoice cannot be adjusted for rounding."
};

/**
 * Brings a purchase invoice's total to `targetTotal` (the amount the supplier
 * actually charged) with one G/L line on the company's default rounding
 * account. The invoice's other lines, inventory lines included, keep their
 * prices, so receipts and purchase orders are untouched. Setting the same
 * total again changes nothing; a total the other lines already match removes
 * the rounding line.
 *
 * On a posted invoice it also posts the change as one journal, dated on the
 * invoice's posting date in its period (which must be Open): the rounding
 * account against the invoice's own Accounts Payable account, keyed to the
 * invoice, so payments and balances read the new total and a void reverses
 * it. A decrease is refused when it would take the total below what is
 * already paid.
 */
export async function adjustPurchaseInvoiceRounding(
  ctx: ServiceContext,
  raw: z.input<typeof adjustPurchaseInvoiceRoundingInput>
) {
  const { invoiceId, targetTotal } =
    adjustPurchaseInvoiceRoundingInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  const postingStatus = await journalPostingStatus(db, companyId);

  return withTransaction(db, async (trx) => {
    // FOR UPDATE: a void locks the invoice before it reads the journal it
    // reverses, so it reverses an adjustment that committed first.
    const invoice = await trx
      .selectFrom("purchaseInvoice")
      .select([
        "id",
        "invoiceId",
        "status",
        "currencyCode",
        "exchangeRate",
        sql<string | null>`"postingDate"::text`.as("postingDate")
      ])
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!invoice)
      throw new NotFoundError({ message: "Purchase invoice not found" });
    const refusedStatus = invoice.status
      ? ROUNDING_REFUSED_STATUSES[invoice.status]
      : undefined;
    if (refusedStatus) throw new ValidationError({ message: refusedStatus });
    const posted = invoice.status !== "Draft";
    if (posted) {
      // A posted invoice's adjustment posts a journal.
      // Its refusal names the page; nothing is written yet, so returning it
      // commits only the row lock.
      const lacking = ctx.lacks(Permissions.Accounting.JournalEntries.Edit);
      if (lacking) return lacking;
      await assertPostingStatusUnchanged(trx, companyId, postingStatus);
      await refuseVoidBeforeCutover(
        trx,
        companyId,
        invoice.postingDate,
        ROUNDING_BEFORE_CUTOVER_ERROR
      );
    }

    const [defaults, decimals, lines, delivery] = await Promise.all([
      trx
        .selectFrom("accountDefault")
        .select("roundingAccount")
        .where("companyId", "=", companyId)
        .executeTakeFirst(),
      sharedPostings.currencyDecimals(trx, companyId, invoice.currencyCode),
      trx
        .selectFrom("purchaseInvoiceLine")
        .select([
          "id",
          "invoiceLineType",
          "accountId",
          "description",
          "purchaseOrderLineId",
          "quantity",
          "unitPrice",
          "shippingCost",
          "taxAmount",
          "sortOrder"
        ])
        .where("invoiceId", "=", invoiceId)
        .where("companyId", "=", companyId)
        .execute(),
      trx
        .selectFrom("purchaseInvoiceDelivery")
        .select("supplierShippingCost")
        .where("id", "=", invoiceId)
        .where("companyId", "=", companyId)
        .executeTakeFirst()
    ]);

    const roundingAccountId = defaults?.roundingAccount;
    if (!roundingAccountId) {
      throw new ValidationError({
        message: "Set a Rounding Account in the account defaults first."
      });
    }

    // The account alone is not enough: a company may use its rounding
    // account for ordinary expense lines, which this must never rewrite.
    const isRoundingLine = (line: (typeof lines)[number]) =>
      line.invoiceLineType === "G/L Account" &&
      line.accountId === roundingAccountId &&
      line.description === ROUNDING_LINE_DESCRIPTION &&
      !line.purchaseOrderLineId;
    const roundingLines = lines.filter(isRoundingLine);
    if (roundingLines.length > 1) {
      throw new ValidationError({
        message:
          "The invoice has more than one line on the rounding account. Remove all but one first."
      });
    }
    const roundingLine = roundingLines[0];

    // The same arithmetic as the `purchaseInvoices` view's document total,
    // which balances and settlements read: base line amounts (each at its own
    // rate) plus header freight, converted back at the invoice's rate.
    const rate = Number(invoice.exchangeRate);
    let baseWithoutRounding =
      Number(delivery?.supplierShippingCost ?? 0) / (rate === 0 ? 1 : rate);
    for (const line of lines) {
      if (line === roundingLine) continue;
      baseWithoutRounding +=
        Number(line.quantity) * Number(line.unitPrice ?? 0) +
        Number(line.shippingCost ?? 0) +
        Number(line.taxAmount ?? 0);
    }
    const totalWithoutRounding = baseWithoutRounding * rate;

    const result = purchaseInvoiceRoundingAmount(
      totalWithoutRounding,
      targetTotal,
      decimals
    );
    if ("refusal" in result)
      throw new ValidationError({ message: result.refusal });
    const { amount } = result;

    // What the posting booked for the rounding line, in base currency, and
    // what it books now: a posted invoice moves by the difference.
    const previousBase = roundingLine
      ? Number(roundingLine.quantity) * Number(roundingLine.unitPrice ?? 0)
      : 0;
    const nextBase = amount / (rate === 0 ? 1 : rate);

    if (amount === 0) {
      if (roundingLine) {
        await trx
          .deleteFrom("purchaseInvoiceLine")
          .where("id", "=", roundingLine.id)
          .where("companyId", "=", companyId)
          .execute();
      }
    } else if (roundingLine) {
      await trx
        .updateTable("purchaseInvoiceLine")
        .set({
          quantity: 1,
          supplierUnitPrice: amount,
          supplierShippingCost: 0,
          supplierTaxAmount: 0,
          taxPercent: 0,
          exchangeRate: invoice.exchangeRate,
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", roundingLine.id)
        .where("companyId", "=", companyId)
        .execute();
    } else {
      const sortOrder =
        lines.reduce((max, line) => Math.max(max, line.sortOrder ?? 0), 0) + 1;
      await trx
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId,
          companyId,
          invoiceLineType: "G/L Account",
          accountId: roundingAccountId,
          description: ROUNDING_LINE_DESCRIPTION,
          quantity: 1,
          supplierUnitPrice: amount,
          supplierShippingCost: 0,
          supplierTaxAmount: 0,
          taxPercent: 0,
          exchangeRate: invoice.exchangeRate,
          sortOrder,
          createdBy: userId
        })
        .execute();
    }

    if (!posted) return { amount };

    const journal = await postPurchaseInvoiceRoundingJournal(trx, {
      companyId,
      companyGroupId: ctx.company.groupId,
      userId,
      invoice: {
        id: invoice.id,
        invoiceId: invoice.invoiceId,
        postingDate: invoice.postingDate
      },
      roundingAccountId,
      previousBase,
      nextBase,
      postingStatus
    });
    return { amount, ...journal };
  });
}

/** The posting's own signs for a G/L line and its payable: a debit to the
 *  rounding account (signed by its class) against a credit to payables. An
 *  amount below zero reverses both. Lines carry the payable's document keys
 *  and share one `journalLineReference`, as a posted G/L line does. */
export function buildRoundingJournalLines(args: {
  amount: number;
  rounding: { accountId: string; name: string; accountClass: AccountClass };
  payable: {
    accountId: string;
    accountDefaultRole: string | null;
    externalDocumentId: string | null;
  };
  invoiceId: string;
  companyId: string;
  journalLineReference: string;
}) {
  const keys = {
    quantity: 1,
    documentType: "Invoice" as const,
    documentId: args.invoiceId,
    externalDocumentId: args.payable.externalDocumentId,
    documentLineReference: null,
    journalLineReference: args.journalLineReference,
    companyId: args.companyId
  };
  return [
    {
      ...keys,
      accountId: args.rounding.accountId,
      description: args.rounding.name,
      amount: debitSigned(args.rounding.accountClass, args.amount)
    },
    {
      ...keys,
      accountId: args.payable.accountId,
      accountDefaultRole: args.payable.accountDefaultRole,
      // Role readers find payables by this description.
      description: "Accounts Payable",
      amount: debitSigned("Liability", -args.amount)
    }
  ];
}

/** Posts the change in a posted invoice's rounding line. Refuses a closed or
 *  locked period, and a decrease below what is already paid. */
async function postPurchaseInvoiceRoundingJournal(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    userId: string;
    invoice: { id: string; invoiceId: string; postingDate: string | null };
    roundingAccountId: string;
    previousBase: number;
    nextBase: number;
    postingStatus: Awaited<ReturnType<typeof journalPostingStatus>>;
  }
): Promise<{ journalId?: string; journalEntryId?: string }> {
  const { companyId, userId, invoice } = args;
  const company = await trx
    .selectFrom("company")
    .select("baseCurrencyCode")
    .where("id", "=", companyId)
    .executeTakeFirstOrThrow();
  const baseDecimals = await sharedPostings.currencyDecimals(
    trx,
    companyId,
    company.baseCurrencyCode
  );
  const delta = round(args.nextBase - args.previousBase, baseDecimals);
  if (delta === 0) return {};

  const postingDate = invoice.postingDate;
  if (!postingDate) throw new Error("The posted invoice has no posting date");

  const lines = await documentJournalLines(trx, companyId, {
    documentId: invoice.id,
    documentType: "Invoice"
  });
  const payable = lines.find((line) => line.description === "Accounts Payable");
  if (!payable) {
    throw new ValidationError({
      message: "The invoice has no posted Accounts Payable line to adjust."
    });
  }

  if (delta < 0) {
    // A decrease cannot take the total below what payments and memos have
    // already settled.
    const totals = await trx
      .selectFrom("purchaseInvoices")
      .select(["balance"])
      .where("id", "=", invoice.id)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (Number(totals?.balance ?? 0) + delta < 0) {
      throw new ValidationError({
        message:
          "The invoice is already paid past the lower total. Use a credit memo instead."
      });
    }
  }

  const rounding = await trx
    .selectFrom("account")
    .select(["id", "name", "class"])
    .where("id", "=", args.roundingAccountId)
    .where("companyGroupId", "=", args.companyGroupId)
    .executeTakeFirstOrThrow();
  if (!isAccountClass(rounding.class)) {
    throw new ValidationError({
      message: "The Rounding Account has no class."
    });
  }

  // A Provisional journal has no period.
  let accountingPeriodId: string | null = null;
  if (args.postingStatus === "Posted") {
    const period = await trx
      .selectFrom("accountingPeriod")
      .select([
        "closeStatus",
        "closedAt",
        "fiscalYear",
        "periodNumber",
        sql<string>`"startDate"::text`.as("startDate"),
        sql<string>`"endDate"::text`.as("endDate")
      ])
      .where("companyId", "=", companyId)
      .where("startDate", "<=", postingDate)
      .where("endDate", ">=", postingDate)
      .orderBy("startDate")
      .forUpdate()
      .executeTakeFirst();
    const refusal = period
      ? lineAccountChangePeriodRefusal(period, "adjusting the invoice")
      : null;
    if (refusal) throw new ValidationError({ message: refusal });
    accountingPeriodId = (
      await resolveAccountingPeriod(trx, companyId, postingDate, "historical")
    ).id;
  }

  const journalEntryId = await getNextSequence(trx, "journalEntry", companyId);
  const journal = await trx
    .insertInto("journal")
    .values({
      journalEntryId,
      accountingPeriodId,
      description: `Rounding Purchase Invoice ${invoice.invoiceId}`,
      postingDate,
      companyId,
      sourceType: "Purchase Invoice",
      status: args.postingStatus,
      postedAt: datetime.timestamp(),
      postedBy: userId,
      createdBy: userId
    })
    .returning(["id"])
    .executeTakeFirstOrThrow();

  const journalLines = buildRoundingJournalLines({
    amount: delta,
    rounding: {
      accountId: rounding.id,
      name: rounding.name,
      accountClass: rounding.class
    },
    payable: {
      accountId: payable.accountId!,
      accountDefaultRole: payable.accountDefaultRole,
      externalDocumentId: payable.externalDocumentId
    },
    invoiceId: invoice.id,
    companyId,
    journalLineReference: nanoid()
  });
  const lineIds = await allocateJournalLineIds(trx, journalLines.length);
  await trx
    .insertInto("journalLine")
    .values(
      journalLines.map((line, index) => ({
        ...line,
        id: lineIds[index]!,
        journalId: journal.id,
        createdBy: userId
      }))
    )
    .execute();
  // Both lines take the payable's dimensions (supplier type, location).
  for (const lineId of lineIds) {
    await copyJournalLineDimensions(trx, {
      companyId,
      reversals: [{ originalLineId: payable.id, reversingLineId: lineId }]
    });
  }

  return { journalId: journal.id, journalEntryId };
}

export const changePurchaseInvoicePostingDateInput = z.object({
  invoiceId: z.string().min(1),
  postingDate: z.iso.date()
});

/** Statuses whose posting date is never moved. */
const POSTING_DATE_CHANGE_REFUSED_STATUSES: Record<string, string> = {
  Draft: "The invoice is not posted. Post it on the date you want.",
  Pending: "The invoice is being posted. Try again in a moment.",
  Voided: "A voided invoice cannot change its posting date."
};

export const POSTING_DATE_CHANGE_BEFORE_CUTOVER_ERROR =
  "This invoice is from before your accounting cutover. Record a journal entry to correct it instead.";

type PostedJournalLine = Selectable<KyselyDatabase["journalLine"]>;

/**
 * The two line sets that move a posting to another day: `leaving` negates
 * each line on the day the invoice is on, `arriving` books each line again as
 * it was. Both keep the line's description and document keys: a reader that
 * sums the invoice's lines by description (a payment reads what its payable
 * carries from the "Accounts Payable" lines) then nets the day it left to
 * zero and finds the amount once, on the new day.
 */
export function buildPostingDateChangeLines(lines: PostedJournalLine[]) {
  const copy = (line: PostedJournalLine) => ({
    accountId: line.accountId,
    accountDefaultRole: line.accountDefaultRole,
    accrual: line.accrual,
    documentType: line.documentType,
    documentId: line.documentId,
    externalDocumentId: line.externalDocumentId,
    documentLineReference: line.documentLineReference,
    journalLineReference: line.journalLineReference,
    companyId: line.companyId
  });
  return {
    leaving: lines.map((line) => ({
      ...copy(line),
      description: line.description,
      amount: -line.amount,
      quantity: -line.quantity
    })),
    arriving: lines.map((line) => ({
      ...copy(line),
      description: line.description,
      amount: line.amount,
      quantity: line.quantity
    }))
  };
}

/** The Open period of `date`, locked until commit, or null for a Provisional
 *  journal, which has no period.
 *  @throws ValidationError when the period is Locked or Closed. */
async function lockOpenPostingPeriod(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    date: string;
    postingStatus: Awaited<ReturnType<typeof journalPostingStatus>>;
  }
): Promise<string | null> {
  if (args.postingStatus !== "Posted") return null;
  const period = await trx
    .selectFrom("accountingPeriod")
    .select([
      "closeStatus",
      "closedAt",
      "fiscalYear",
      "periodNumber",
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate")
    ])
    .where("companyId", "=", args.companyId)
    .where("startDate", "<=", args.date)
    .where("endDate", ">=", args.date)
    .orderBy("startDate")
    .forUpdate()
    .executeTakeFirst();
  const refusal = period
    ? lineAccountChangePeriodRefusal(period, "changing the posting date")
    : null;
  if (refusal) throw new ValidationError({ message: refusal });
  return (
    await resolveAccountingPeriod(trx, args.companyId, args.date, "historical")
  ).id;
}

/** One of a posting date change's two journals: its lines with the
 *  dimensions of the lines they copy, and its tax ledger rows. */
async function postPostingDateChangeJournal(
  trx: Transaction<KyselyDatabase>,
  args: {
    companyId: string;
    userId: string;
    postingStatus: Awaited<ReturnType<typeof journalPostingStatus>>;
    invoiceNumber: string;
    postingDate: string;
    accountingPeriodId: string | null;
    lines: ReturnType<typeof buildPostingDateChangeLines>[
      | "leaving"
      | "arriving"];
    originalLineIds: string[];
    taxRows: (stamp: {
      journalId: string;
      postingDate: string;
      createdBy: string;
    }) => TaxLedgerRow[];
  }
): Promise<void> {
  const { companyId, userId, postingDate } = args;
  const journal = await trx
    .insertInto("journal")
    .values({
      journalEntryId: await getNextSequence(trx, "journalEntry", companyId),
      accountingPeriodId: args.accountingPeriodId,
      description: `Posting date change Purchase Invoice ${args.invoiceNumber}`,
      postingDate,
      companyId,
      sourceType: "Purchase Invoice",
      status: args.postingStatus,
      postedAt: datetime.timestamp(),
      postedBy: userId,
      createdBy: userId
    })
    .returning(["id"])
    .executeTakeFirstOrThrow();
  const lineIds = await allocateJournalLineIds(trx, args.lines.length);
  await trx
    .insertInto("journalLine")
    .values(
      args.lines.map((line, index) => ({
        ...line,
        id: lineIds[index]!,
        journalId: journal.id,
        createdBy: userId
      }))
    )
    .execute();
  await copyJournalLineDimensions(trx, {
    companyId,
    reversals: args.originalLineIds.map((originalLineId, index) => ({
      originalLineId,
      reversingLineId: lineIds[index]!
    }))
  });
  const taxRows = args.taxRows({
    journalId: journal.id,
    postingDate,
    createdBy: userId
  });
  if (taxRows.length > 0) {
    await trx.insertInto("taxLedger").values(taxRows).execute();
  }
}

/**
 * Moves a posted purchase invoice to another posting date. Posted journals
 * are never edited: one journal takes the invoice's lines off the day it is
 * on, another books them on the new day, and the tax ledger moves with them.
 * The invoice keeps its number, status, due date, settlements, payment
 * requests and Ramp bill.
 *
 * The date passes the rules of a post on that date
 * (`previewPurchaseInvoicePostingDate`); both periods must be Open.
 *
 * @throws ValidationError for an invoice that is not posted, the date it is
 *   already on, a date the post would refuse, a Locked or Closed period, an
 *   invoice that moved stock or cost, charged a project or is read by an
 *   intercompany elimination, or a date after its first payment.
 * @returns A ForbiddenError naming Journal Entries without Edit there.
 */
export async function changePurchaseInvoicePostingDate(
  ctx: ServiceContext,
  raw: z.input<typeof changePurchaseInvoicePostingDateInput>
) {
  const { invoiceId, postingDate: requested } =
    changePurchaseInvoicePostingDateInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;

  const lacking = ctx.lacks(Permissions.Accounting.JournalEntries.Edit);
  if (lacking) return lacking;
  // The post's own date rules. They read outside the transaction, as the
  // post's first check does; the periods are locked again below.
  const [postingStatus, { postingDate }] = await Promise.all([
    journalPostingStatus(db, companyId),
    previewPurchaseInvoicePostingDate(ctx, {
      invoiceId,
      postingDate: requested
    })
  ]);

  return withTransaction(db, async (trx) => {
    await assertPostingStatusUnchanged(trx, companyId, postingStatus);
    // FOR UPDATE: a void, a rounding adjustment or a line account change
    // waits, so the lines read below are every line the invoice has.
    const invoice = await trx
      .selectFrom("purchaseInvoice")
      .select([
        "id",
        "invoiceId",
        "status",
        sql<string | null>`"postingDate"::text`.as("postingDate")
      ])
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    if (!invoice)
      throw new NotFoundError({ message: "Purchase invoice not found" });
    const refusedStatus = invoice.status
      ? POSTING_DATE_CHANGE_REFUSED_STATUSES[invoice.status]
      : undefined;
    if (refusedStatus) throw new ValidationError({ message: refusedStatus });
    const previousPostingDate = invoice.postingDate;
    if (!previousPostingDate) {
      throw new ValidationError({
        message: POSTING_DATE_CHANGE_REFUSED_STATUSES.Draft!
      });
    }
    if (previousPostingDate === postingDate) {
      throw new ValidationError({
        message: `The invoice is already posted on ${postingDate}.`
      });
    }
    await refuseVoidBeforeCutover(
      trx,
      companyId,
      previousPostingDate,
      POSTING_DATE_CHANGE_BEFORE_CUTOVER_ERROR
    );

    // Rows that carry a date of their own, which this change does not move.
    const [stock, cost, project, firstSettlement] = await Promise.all([
      trx
        .selectFrom("itemLedger")
        .select("id")
        .where("companyId", "=", companyId)
        .where("documentId", "=", invoiceId)
        .limit(1)
        .executeTakeFirst(),
      trx
        .selectFrom("costLedger")
        .select("id")
        .where("companyId", "=", companyId)
        .where("documentId", "=", invoiceId)
        .where("documentType", "in", ["Purchase Invoice", "Purchase Receipt"])
        .limit(1)
        .executeTakeFirst(),
      trx
        .selectFrom("projectLedger")
        .select("id")
        .where("companyId", "=", companyId)
        .where("documentId", "=", invoiceId)
        .limit(1)
        .executeTakeFirst(),
      trx
        .selectFrom("invoiceSettlement")
        .select(sql<string | null>`min("appliedDate")::text`.as("appliedDate"))
        .where("companyId", "=", companyId)
        .where("targetPurchaseInvoiceId", "=", invoiceId)
        .executeTakeFirst()
    ]);
    if (stock || cost) {
      throw new ValidationError({
        message:
          "This invoice moved stock or cost on its posting date, so its date cannot change."
      });
    }
    if (project) {
      throw new ValidationError({
        message:
          "This invoice is charged to a project on its posting date, so its date cannot change."
      });
    }
    const firstPaid = firstSettlement?.appliedDate?.slice(0, 10);
    if (firstPaid && postingDate > firstPaid) {
      throw new ValidationError({
        message: `The invoice was first paid on ${firstPaid}. Choose a posting date on or before it.`
      });
    }

    // The lines on the day the invoice is on: an earlier move left lines on
    // other days, which already net to zero there.
    const documentLines = await documentJournalLines(trx, companyId, {
      documentId: invoiceId,
      documentType: "Invoice"
    });
    const journalIds = [...new Set(documentLines.map((l) => l.journalId))];
    const journalsOnDate =
      journalIds.length === 0
        ? []
        : await trx
            .selectFrom("journal")
            .select("id")
            .where("companyId", "=", companyId)
            .where("id", "in", journalIds)
            .where("postingDate", "=", previousPostingDate)
            .execute();
    const onDate = new Set(journalsOnDate.map((journal) => journal.id));
    const lines = documentLines.filter((line) => onDate.has(line.journalId));

    if (lines.length > 0) {
      const eliminated = await trx
        .selectFrom("intercompanyEliminationLine")
        .select("id")
        .where("companyId", "=", companyId)
        .where(
          "journalLineId",
          "in",
          lines.map((line) => line.id)
        )
        .limit(1)
        .executeTakeFirst();
      if (eliminated) {
        throw new ValidationError({
          message:
            "Intercompany eliminations read this invoice's posted lines, so its date cannot change."
        });
      }

      // Earlier day first: two changes then lock the periods in one order.
      const [firstDate, secondDate] = [previousPostingDate, postingDate].sort();
      const firstPeriodId = await lockOpenPostingPeriod(trx, {
        companyId,
        date: firstDate!,
        postingStatus
      });
      const secondPeriodId = await lockOpenPostingPeriod(trx, {
        companyId,
        date: secondDate!,
        postingStatus
      });
      const periodIdOf = (date: string) =>
        date === firstDate ? firstPeriodId : secondPeriodId;

      const { leaving, arriving } = buildPostingDateChangeLines(lines);
      const taxRows = (
        await trx
          .selectFrom("taxLedger")
          .selectAll()
          .where("companyId", "=", companyId)
          .where("documentType", "=", "Purchase Invoice")
          .where("documentId", "=", invoiceId)
          .where("postingDate", "=", previousPostingDate)
          .execute()
      ).map(
        ({ id: _id, createdAt: _createdAt, updatedBy: _updatedBy, ...row }) =>
          row
      ) as TaxLedgerRow[];
      const journal = {
        companyId,
        userId,
        postingStatus,
        invoiceNumber: invoice.invoiceId,
        originalLineIds: lines.map((line) => line.id)
      };
      await postPostingDateChangeJournal(trx, {
        ...journal,
        postingDate: previousPostingDate,
        accountingPeriodId: periodIdOf(previousPostingDate),
        lines: leaving,
        taxRows: (stamp) => negateTaxLedgerRows(taxRows, stamp)
      });
      await postPostingDateChangeJournal(trx, {
        ...journal,
        postingDate,
        accountingPeriodId: periodIdOf(postingDate),
        lines: arriving,
        taxRows: (stamp) => taxRows.map((row) => ({ ...row, ...stamp }))
      });
    }

    const moved = await trx
      .updateTable("purchaseInvoice")
      .set({ postingDate, updatedBy: userId, updatedAt: datetime.timestamp() })
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirst();
    if (!moved) throw new Error("Failed to record the new posting date");

    return { invoiceId, previousPostingDate, postingDate };
  });
}

// Posting a pre-cutover purchase invoice to the GL.
//
// An invoice posted before the accounting cutover whose lines were priced
// after it has a payable in the sub-ledger and none in the GL: the enable
// superseded its journal and took no payable for it into the opening
// journal, and a price entered later wrote no journal. Its payments are then
// refused for want of a control line. This posts the journal Carbon's own
// posting would write for it today, through the same builder: the PO lines as
// they stood before this invoice, the receipts and cost layers as they are.

/** The journal description's suffix, after "Purchase Invoice <number>". */
export const LEDGER_POSTING_DESCRIPTION_SUFFIX = "(posted after cutover)";

export const purchaseInvoiceLedgerPostingInput = z.object({
  invoiceId: z.string().min(1),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A date is required"),
  /** The account for value the opening balance already holds; the company's
   *  Migration Clearing account when absent. */
  openingOffsetAccountId: z.string().min(1).optional()
});

export type PurchaseInvoiceLedgerGap =
  | {
      eligible: true;
      cutoverDate: string;
      /** The first day on or after the cutover in a period still Open. */
      defaultPostingDate: string;
      /** The offset for value the opening balance holds, unless one is
       *  chosen: the company's Migration Clearing account. */
      defaultOffsetAccountId: string | null;
    }
  | { eligible: false; reason: string };

/** Why the period of `postingDate` refuses the journal, or null. A journal
 *  before the cutover's first period has none to check; the posting's
 *  `resolveAccountingPeriod` decides it. `forUpdate` holds the period
 *  against a close while the posting writes. */
async function ledgerPostingPeriodRefusal(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  postingDate: string,
  forUpdate = false
): Promise<string | null> {
  let query = db
    .selectFrom("accountingPeriod")
    .select([
      "closeStatus",
      "closedAt",
      "fiscalYear",
      "periodNumber",
      sql<string>`"startDate"::text`.as("startDate"),
      sql<string>`"endDate"::text`.as("endDate")
    ])
    .where("companyId", "=", companyId)
    .where("startDate", "<=", postingDate)
    .where("endDate", ">=", postingDate)
    .orderBy("startDate");
  if (forUpdate) query = query.forUpdate();
  const period = await query.executeTakeFirst();
  return period
    ? lineAccountChangePeriodRefusal(period, "posting the invoice")
    : null;
}

/** The first day on or after the cutover whose period is Open: the cutover
 *  itself when its period is, else the start of the first Open period after
 *  it. The cutover when no period after it is Open (the posting refuses). */
async function firstOpenLedgerDate(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  cutoverDate: string
): Promise<string> {
  const periods = await db
    .selectFrom("accountingPeriod")
    .select([
      "closeStatus",
      "closedAt",
      sql<string>`"startDate"::text`.as("startDate")
    ])
    .where("companyId", "=", companyId)
    .where("endDate", ">=", cutoverDate)
    .orderBy("startDate")
    .execute();
  const open = periods.find(
    (period) => period.closeStatus === "Open" && !period.closedAt
  );
  if (!open) return cutoverDate;
  return open.startDate > cutoverDate ? open.startDate : cutoverDate;
}

const LEDGER_JOURNAL_SOURCES = ["Purchase Invoice", "Opening Balance"];

/**
 * Whether a purchase invoice is one this posting is for: Open with nothing
 * applied, posted before the cutover, not settled outside Carbon at the
 * enable, with an amount, and no payable in any journal (the test the
 * payment posting refuses on, so a second run finds one and stops).
 */
export async function purchaseInvoiceLedgerGap(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string
): Promise<PurchaseInvoiceLedgerGap> {
  // One read decides most invoices: the stored status (not the view's, which
  // says Overdue for an Open invoice past due), the posting date and the
  // cutover. A page load pays only this.
  const invoice = await db
    .selectFrom("purchaseInvoice as invoice")
    .innerJoin(
      "companySettings as settings",
      "settings.id",
      "invoice.companyId"
    )
    .leftJoin("accountingCutoverIgnoredInvoice as ignored", (join) =>
      join
        .onRef("ignored.invoiceId", "=", "invoice.id")
        .onRef("ignored.companyId", "=", "invoice.companyId")
    )
    .leftJoin(
      "accountDefault as defaults",
      "defaults.companyId",
      "invoice.companyId"
    )
    .select([
      "invoice.status",
      sql<string | null>`"invoice"."postingDate"::text`.as("postingDate"),
      sql<string | null>`"settings"."accountingCutoverDate"::text`.as(
        "cutoverDate"
      ),
      "ignored.invoiceId as ignoredInvoiceId",
      "defaults.migrationClearingAccount"
    ])
    .where("invoice.id", "=", invoiceId)
    .where("invoice.companyId", "=", companyId)
    .executeTakeFirst();
  if (!invoice)
    throw new NotFoundError({ message: "Purchase invoice not found" });
  const { cutoverDate } = invoice;
  if (!cutoverDate) {
    return { eligible: false, reason: "Accounting has no cutover yet." };
  }
  if (invoice.status !== "Open") {
    return {
      eligible: false,
      reason: "Only an Open invoice with no payment applied can be posted."
    };
  }
  if (
    !invoice.postingDate ||
    !isBeforeCutover(invoice.postingDate, cutoverDate)
  ) {
    return {
      eligible: false,
      reason:
        "Only an invoice posted before the accounting cutover can be posted this way."
    };
  }
  if (invoice.ignoredInvoiceId) {
    return {
      eligible: false,
      reason: "The cutover recorded this invoice as settled before it."
    };
  }

  const [amounts, controls, reopened, defaultPostingDate] = await Promise.all([
    db
      .selectFrom("purchaseInvoices")
      .select(["status", "orderTotal"])
      .where("id", "=", invoiceId)
      .where("companyId", "=", companyId)
      .executeTakeFirstOrThrow(),
    readTargetControlLines(db, companyId, [invoiceId]),
    readReopenedControls(
      db,
      {
        isRefund: false,
        targetColumn: "targetPurchaseInvoiceId",
        targetDocumentType: "Invoice",
        targetDescriptions: PAYABLE_POSTING_DESCRIPTIONS
      },
      { companyId, cutoverDate, targetIds: [invoiceId] }
    ),
    firstOpenLedgerDate(db, companyId, cutoverDate)
  ]);
  const total = Number(amounts.orderTotal ?? 0);
  if (Math.abs(total) <= EPSILON) {
    return { eligible: false, reason: "The invoice has no amount to post." };
  }
  // The view's status, not its balance: the balance is rounded to the
  // invoice's currency, so it differs from the total with nothing applied.
  if (amounts.status === "Partially Paid" || amounts.status === "Paid") {
    return {
      eligible: false,
      reason: "A payment or memo is applied to the invoice."
    };
  }
  const hasPayable =
    reopened.has(invoiceId) ||
    controls.some(
      (line) =>
        line.documentType === "Invoice" &&
        (PAYABLE_POSTING_DESCRIPTIONS as readonly string[]).includes(
          line.description ?? ""
        ) &&
        LEDGER_JOURNAL_SOURCES.includes(line.sourceType ?? "")
    );
  if (hasPayable) {
    return {
      eligible: false,
      reason: "The invoice's payable is already in the GL."
    };
  }
  return {
    eligible: true,
    cutoverDate,
    defaultPostingDate,
    defaultOffsetAccountId: invoice.migrationClearingAccount ?? null
  };
}

/** A layer the variance never writes to: units received before the cutover
 *  of an item that had none left at it. */
const NO_OPENING_LAYER = "no-opening-layer";

/** Less than this is not a unit still to come: each receipt of a converted
 *  quantity rounds to 5 decimals, so several fall short of the invoice. */
const ROUNDED_QUANTITY = 0.0001;

type LedgerOffsetAccount = { id: string; name: string; class: AccountClass };

type PurchaseInvoiceLedgerPlan = {
  invoice: {
    id: string;
    invoiceId: string;
    supplierId: string | null;
    supplierReference: string | null;
  };
  /** The journal lines, with their dimensions, in order. */
  lines: PurchaseInvoiceJournalLine[];
  /** Adjustment rows on cost layers, and the Average cost changes. */
  costLedgerInserts: Insertable<KyselyDatabase["costLedger"]>[];
  averageCostChanges: { itemId: string; quantity: number; value: number }[];
  /** Each asset's new cost, and whether a Draft asset goes Active. */
  assetWrites: {
    assetId: string;
    acquisitionCost: number;
    activate: boolean;
  }[];
  dimensionIdByEntity: Map<string, string>;
  /** Some of the invoice is value the opening balance already holds. */
  hasOpeningValue: boolean;
};

/** No plan yet: part of the invoice is value the opening balance holds, and
 *  neither the request nor the company names the account to offset it. */
type OffsetAccountRequired = { offsetAccountRequired: true };

const OFFSET_ACCOUNT_REQUIRED_MESSAGE =
  "Part of this invoice is already in the opening balance. Choose the account to offset it against.";

/** The way out of a refusal the posted invoice itself cannot fix: its lines
 *  are locked and its void refuses before the cutover. */
const ENTER_AGAIN_INSTEAD =
  "Ask an Admin to Force Delete the invoice, then enter it again.";

/**
 * The journal and sub-ledger rows of posting `invoiceId` to the GL on
 * `postingDate`. Reads only; the preview and the posting share it.
 */
async function planPurchaseInvoiceLedgerPosting(
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    companyGroupId: string;
    invoiceId: string;
    cutoverDate: string;
    postingDate: string;
    openingOffsetAccountId?: string;
  }
): Promise<PurchaseInvoiceLedgerPlan | OffsetAccountRequired> {
  const { companyId, invoiceId, cutoverDate, postingDate } = args;
  const refuse = (message: string): never => {
    throw new ValidationError({ message: message });
  };

  // Two rounds of reads: the invoice, its lines and the company's defaults,
  // then everything the lines name.
  const [invoice, allLines, defaults, dimensions] = await Promise.all([
    db
      .selectFrom("purchaseInvoice as invoice")
      .leftJoin("supplier", (join) =>
        join
          .onRef("supplier.id", "=", "invoice.supplierId")
          .onRef("supplier.companyId", "=", "invoice.companyId")
      )
      .leftJoin("purchaseInvoiceDelivery as delivery", (join) =>
        join
          .onRef("delivery.id", "=", "invoice.id")
          .onRef("delivery.companyId", "=", "invoice.companyId")
      )
      .select([
        "invoice.id",
        "invoice.invoiceId",
        "invoice.supplierId",
        "invoice.supplierReference",
        "invoice.exchangeRate",
        "supplier.supplierTypeId",
        "supplier.intercompanyCompanyId",
        "delivery.supplierShippingCost"
      ])
      .where("invoice.id", "=", invoiceId)
      .where("invoice.companyId", "=", companyId)
      .executeTakeFirst(),
    db
      .selectFrom("purchaseInvoiceLine")
      .select([
        "id",
        "invoiceLineType",
        "quantity",
        "conversionFactor",
        "unitPrice",
        "shippingCost",
        "taxAmount",
        "supplierUnitPrice",
        "supplierShippingCost",
        "taxCodeId",
        "projectId",
        "purchaseOrderLineId",
        "itemId",
        "assetId",
        "accountId",
        "locationId",
        "costCenterId"
      ])
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", companyId)
      .where("invoiceLineType", "!=", "Comment")
      .orderBy("createdAt")
      .orderBy("id")
      .execute(),
    getDefaultPostingGroup(db, companyId),
    db
      .selectFrom("dimension")
      .select(["id", "entityType"])
      .where("companyGroupId", "=", args.companyGroupId)
      .where("active", "=", true)
      .execute()
  ]);
  if (!invoice)
    throw new NotFoundError({ message: "Purchase invoice not found" });
  if (defaults.error || !defaults.data) {
    throw new Error("Failed to read the account defaults");
  }
  const accountDefaults = defaults.data;
  if (invoice.intercompanyCompanyId) {
    refuse("An intercompany invoice cannot be posted this way.");
  }

  // A line replaced by another stays on a posted invoice, set to nothing.
  // The builder posts nothing for it, so it must not refuse the others. An
  // invoice of such lines alone is refused for what it has left, its freight.
  const billed = allLines.filter((line) =>
    [line.quantity, line.shippingCost, line.taxAmount].some(
      (value) => Math.abs(value ?? 0) > EPSILON
    )
  );
  const lines = billed.length > 0 ? billed : allLines;

  // What this posting does not handle.
  const seenPurchaseOrderLines = new Set<string>();
  for (const line of lines) {
    if (line.taxCodeId) {
      refuse("A line with a tax code cannot be posted this way.");
    }
    if (line.invoiceLineType === "Lease") {
      refuse("A lease line cannot be posted this way.");
    }
    if (line.projectId) {
      refuse("A line charged to a project cannot be posted this way.");
    }
    if (line.purchaseOrderLineId) {
      if (seenPurchaseOrderLines.has(line.purchaseOrderLineId)) {
        refuse(
          `Two lines bill the same purchase order line. ${ENTER_AGAIN_INSTEAD}`
        );
      }
      seenPurchaseOrderLines.add(line.purchaseOrderLineId);
    }
  }

  // No line has a tax code (refused above), so there is no tax to split.
  // Each bills its units at the precision the receipts and the item ledger
  // hold, so a converted quantity finds all of its units received.
  const amountsByLineId = new Map(
    calculatePurchasePostingAmounts({
      lines,
      exchangeRate: Number(invoice.exchangeRate ?? 1),
      supplierShippingCost: Number(invoice.supplierShippingCost ?? 0)
    }).map((amounts) => {
      const inventoryQuantity = round(amounts.inventoryQuantity);
      const perUnit = (cost: number) =>
        inventoryQuantity === 0 ? 0 : cost / inventoryQuantity;
      return [
        amounts.id,
        {
          ...amounts,
          inventoryQuantity,
          inventoryUnitCost: perUnit(amounts.totalBaseCost),
          payableUnitCost: perUnit(amounts.payableBaseCost)
        }
      ];
    })
  );
  // The builder posts nothing for a line of no quantity, or a negative one,
  // and comment lines take no amount: Payables would not hold what is owed,
  // and the invoice cannot be voided to post it again.
  if (amountsByLineId.size === 0) {
    refuse("The invoice has no line to post its amount on.");
  }
  for (const amounts of amountsByLineId.values()) {
    if (
      amounts.inventoryQuantity <= EPSILON &&
      Math.abs(amounts.payableBaseCost) > 0.005
    ) {
      refuse(
        "A line has an amount, or a share of the shipping cost, but no quantity. Give it a quantity or move its amount to another line."
      );
    }
  }

  const itemIds = [
    ...new Set(lines.flatMap((line) => (line.itemId ? [line.itemId] : [])))
  ];
  const purchaseOrderLineIds = [...seenPurchaseOrderLines];
  const assetIds = [
    ...new Set(
      lines.flatMap((line) =>
        line.invoiceLineType === "Fixed Asset" && line.assetId
          ? [line.assetId]
          : []
      )
    )
  ];
  const glAccountIds = [
    ...new Set(
      lines.flatMap((line) =>
        line.invoiceLineType === "G/L Account" && line.accountId
          ? [line.accountId]
          : []
      )
    )
  ];
  const hasItems = itemIds.length > 0;
  const hasOrderLines = purchaseOrderLineIds.length > 0;

  const [
    items,
    itemCosts,
    purchaseOrderLines,
    assets,
    glAccounts,
    invoicedBeforeRows,
    receipts,
    receiptJournalLines,
    receiptLayers,
    openingLayers,
    onHand,
    broughtIn
  ] = await Promise.all([
    hasItems
      ? db
          .selectFrom("item")
          .select(["id", "itemTrackingType", "replenishmentSystem"])
          .where("companyId", "=", companyId)
          .where("id", "in", itemIds)
          .execute()
      : [],
    hasItems
      ? db
          .selectFrom("itemCost")
          .select(["itemId", "itemPostingGroupId", "costingMethod"])
          .where("companyId", "=", companyId)
          .where("itemId", "in", itemIds)
          .execute()
      : [],
    hasOrderLines
      ? db
          .selectFrom("purchaseOrderLine")
          .select([
            "id",
            "purchaseOrderLineType",
            "quantityReceived",
            "receivedComplete",
            "jobOperationId",
            "planningGroupId"
          ])
          .where("companyId", "=", companyId)
          .where("id", "in", purchaseOrderLineIds)
          .execute()
      : [],
    assetIds.length
      ? db
          .selectFrom("fixedAsset as asset")
          .innerJoin("fixedAssetClass as class", (join) =>
            join
              .onRef("class.id", "=", "asset.fixedAssetClassId")
              .onRef("class.companyId", "=", "asset.companyId")
          )
          .select([
            "asset.id",
            "asset.status",
            "asset.acquisitionCost",
            "asset.locationId",
            "asset.fixedAssetClassId",
            "class.assetAccountId",
            "class.isConstructionInProgress"
          ])
          .where("asset.companyId", "=", companyId)
          .where("asset.id", "in", assetIds)
          .execute()
      : [],
    glAccountIds.length
      ? db
          .selectFrom("account")
          .select(["id", "name", "class", "isGroup"])
          .where("companyGroupId", "=", args.companyGroupId)
          .where("id", "in", glAccountIds)
          .execute()
      : [],
    // What other posted invoices invoiced on each PO line before this one, in
    // posting order (the legacy builder's rule), in inventory units.
    hasOrderLines
      ? db
          .selectFrom("purchaseInvoiceLine as line")
          .innerJoin("purchaseInvoice as other", (join) =>
            join
              .onRef("other.id", "=", "line.invoiceId")
              .onRef("other.companyId", "=", "line.companyId")
          )
          .innerJoin("purchaseInvoice as this", (join) =>
            join
              .on("this.id", "=", invoiceId)
              .onRef("this.companyId", "=", "line.companyId")
          )
          .select((eb) => [
            "line.purchaseOrderLineId",
            eb.fn
              .sum<number>(
                eb(
                  "line.quantity",
                  "*",
                  eb.fn.coalesce("line.conversionFactor", eb.lit(1))
                )
              )
              .as("quantity")
          ])
          .where("line.companyId", "=", companyId)
          .where("line.purchaseOrderLineId", "in", purchaseOrderLineIds)
          .where("other.status", "not in", ["Draft", "Pending", "Voided"])
          .where(
            sql<boolean>`(coalesce("other"."postingDate", '-infinity'::date), "other"."createdAt", "other"."id" COLLATE "C") < (coalesce("this"."postingDate", '-infinity'::date), "this"."createdAt", "this"."id" COLLATE "C")`
          )
          .groupBy("line.purchaseOrderLineId")
          .execute()
      : [],
    // Each PO line's posted receipts, split at the cutover below.
    hasOrderLines
      ? db
          .selectFrom("receiptLine as line")
          .innerJoin("receipt", (join) =>
            join
              .onRef("receipt.id", "=", "line.receiptId")
              .onRef("receipt.companyId", "=", "line.companyId")
          )
          .select([
            "line.lineId",
            "line.receiptId",
            "line.receivedQuantity",
            sql<string>`"receipt"."postingDate"::text`.as("postingDate")
          ])
          .where("line.companyId", "=", companyId)
          .where("receipt.status", "=", "Posted")
          .where("receipt.sourceDocument", "=", "Purchase Order")
          .where("line.lineId", "in", purchaseOrderLineIds)
          .where("line.receivedQuantity", ">", 0)
          .execute()
      : [],
    // The receipt journals of each PO line, in the order they were posted. A
    // receipt from before the cutover has a Superseded journal, so only those
    // on or after it are here; the opening journal holds the GR/IR the
    // cutover left open, which this posting does not clear.
    hasOrderLines
      ? db
          .selectFrom("journalLine")
          .innerJoin("journal", (join) =>
            join
              .onRef("journal.id", "=", "journalLine.journalId")
              .onRef("journal.companyId", "=", "journalLine.companyId")
          )
          .select([
            "journalLine.journalId",
            "journalLine.accrual",
            "journalLine.quantity",
            "journalLine.amount",
            "journalLine.description",
            "journalLine.documentLineReference",
            "journal.sourceType"
          ])
          .where("journalLine.companyId", "=", companyId)
          .where("journal.status", "in", [...DOCUMENT_JOURNAL_STATUSES])
          .where(
            "journalLine.documentLineReference",
            "in",
            purchaseOrderLineIds.map((id) => journalReference.to.receipt(id))
          )
          .orderBy("journal.postingDate")
          .orderBy("journal.createdAt")
          .orderBy("journal.id")
          .orderBy("journalLine.createdAt")
          .orderBy("journalLine.id")
          .execute()
      : [],
    // The cost layers of the PO lines' receipts on or after the cutover.
    hasItems && hasOrderLines
      ? db
          .selectFrom("costLedger")
          .select([
            "id",
            "documentId",
            "itemId",
            "quantity",
            "remainingQuantity",
            "projectId"
          ])
          .where("companyId", "=", companyId)
          .where("documentType", "=", "Purchase Receipt")
          .where("itemId", "in", itemIds)
          .where("adjustment", "=", false)
          .where("documentId", "in", (eb) =>
            eb
              .selectFrom("receiptLine as line")
              .innerJoin("receipt", (join) =>
                join
                  .onRef("receipt.id", "=", "line.receiptId")
                  .onRef("receipt.companyId", "=", "line.companyId")
              )
              .select("line.receiptId")
              .where("line.companyId", "=", companyId)
              .where("line.lineId", "in", purchaseOrderLineIds)
              .where("line.receivedQuantity", ">", 0)
              .where("receipt.status", "=", "Posted")
              .where("receipt.sourceDocument", "=", "Purchase Order")
              .where("receipt.postingDate", ">=", cutoverDate)
          )
          .orderBy("postingDate")
          .orderBy("createdAt")
          .execute()
      : [],
    // Each item's opening layers, less the units still on them that earlier
    // postings like this one wrote up: what leaves stock takes those first.
    hasItems
      ? db
          .selectFrom("costLedger as layer")
          .select((eb) => [
            "layer.id",
            "layer.itemId",
            "layer.quantity",
            "layer.remainingQuantity",
            "layer.cost",
            "layer.projectId",
            eb
              .selectFrom("costLedger as child")
              .select((child) =>
                child.fn
                  .coalesce(
                    child.fn.sum<number>("child.remainingQuantity"),
                    child.lit(0)
                  )
                  .as("q")
              )
              .whereRef("child.appliesToCostLedgerId", "=", "layer.id")
              .whereRef("child.companyId", "=", "layer.companyId")
              .where("child.documentType", "=", "Purchase Invoice")
              .as("writtenUp")
          ])
          .where("layer.companyId", "=", companyId)
          .where("layer.itemId", "in", itemIds)
          .where("layer.documentType", "=", "Purchase Receipt")
          .where("layer.documentId", "is", null)
          .where("layer.adjustment", "=", false)
          .where("layer.postingDate", "=", cutoverDate)
          .orderBy("layer.createdAt")
          .orderBy("layer.id")
          .execute()
      : [],
    // On hand, for the Average items only: every line passes layers, so the
    // posting reads it for nothing else.
    hasItems
      ? db
          .selectFrom("itemLedger")
          .select((eb) => [
            "itemId",
            eb.fn.sum<number>("quantity").as("quantity")
          ])
          .where("companyId", "=", companyId)
          .where("itemId", "in", (eb) =>
            eb
              .selectFrom("itemCost")
              .select("itemId")
              .where("companyId", "=", companyId)
              .where("itemId", "in", itemIds)
              .where("costingMethod", "=", "Average")
          )
          .groupBy("itemId")
          .execute()
      : [],
    // What the invoice itself brought into stock: its lines on no purchase
    // order, when it was posted with their receipt.
    hasItems
      ? db
          .selectFrom("itemLedger")
          .select((eb) => [
            "itemId",
            eb.fn.sum<number>("quantity").as("quantity")
          ])
          .where("companyId", "=", companyId)
          .where("documentType", "=", "Purchase Receipt")
          .where("documentId", "=", invoiceId)
          .where("itemId", "in", itemIds)
          .groupBy("itemId")
          .execute()
      : []
  ]);

  const itemById = new Map(items.map((row) => [row.id, row]));
  const itemCostByItem = new Map(itemCosts.map((row) => [row.itemId, row]));
  const purchaseOrderLineById = new Map(
    purchaseOrderLines.map((row) => [row.id, row])
  );
  const assetById = new Map(assets.map((row) => [row.id, row]));
  const glAccountById = new Map(glAccounts.map((row) => [row.id, row]));
  const itemOf = (itemId: string | null): PurchaseInvoiceItem => {
    const item = itemId ? itemById.get(itemId) : undefined;
    const itemCost = itemId ? itemCostByItem.get(itemId) : undefined;
    return {
      itemId,
      itemTrackingType: item?.itemTrackingType ?? null,
      replenishmentSystem: item?.replenishmentSystem ?? null,
      itemPostingGroupId: itemCost?.itemPostingGroupId ?? null,
      costingMethod: itemCost?.costingMethod ?? "FIFO"
    };
  };
  const purchaseOrderLineOf = (id: string | null) =>
    id ? purchaseOrderLineById.get(id) : undefined;
  for (const purchaseOrderLine of purchaseOrderLines) {
    if (purchaseOrderLine.jobOperationId) {
      refuse("An outside processing line cannot be posted this way.");
    }
    if (purchaseOrderLine.planningGroupId) {
      refuse("A line for a planning group cannot be posted this way.");
    }
  }

  const invoicedBefore = new Map(
    invoicedBeforeRows.map((row) => [
      row.purchaseOrderLineId!,
      Number(row.quantity ?? 0)
    ])
  );

  const received = new Map<
    string,
    { before: number; after: number; afterReceiptIds: Set<string> }
  >();
  for (const row of receipts) {
    if (!row.lineId) continue;
    const entry = received.get(row.lineId) ?? {
      before: 0,
      after: 0,
      afterReceiptIds: new Set<string>()
    };
    // Already in inventory units, unlike the order's and the invoice's.
    const quantity = Number(row.receivedQuantity);
    if (isBeforeCutover(row.postingDate, cutoverDate)) entry.before += quantity;
    else {
      entry.after += quantity;
      entry.afterReceiptIds.add(row.receiptId);
    }
    received.set(row.lineId, entry);
  }

  const receiptLinesByPurchaseOrderLine = new Map<
    string,
    ReceiptJournalLine[]
  >();
  for (const { sourceType, ...line } of receiptJournalLines) {
    const purchaseOrderLineId = (line.documentLineReference ?? "").split(
      ":"
    )[1];
    if (!purchaseOrderLineId) continue;
    if (sourceType === "Opening Balance") {
      if (Math.abs(Number(line.amount ?? 0)) > EPSILON) {
        refuse(
          "The opening balance still holds GR/IR for a line of this invoice. Correct it with a journal entry instead."
        );
      }
      continue;
    }
    const list = receiptLinesByPurchaseOrderLine.get(purchaseOrderLineId) ?? [];
    list.push(line);
    receiptLinesByPurchaseOrderLine.set(purchaseOrderLineId, list);
  }

  const onHandByItem = new Map(
    onHand.map((row) => [row.itemId, Number(row.quantity ?? 0)])
  );
  const broughtInLeft = new Map(
    broughtIn.map((row) => [row.itemId, row.quantity])
  );
  const openingLeft = new Map(
    openingLayers.map((layer) => [
      layer.id,
      Math.max(
        0,
        Number(layer.remainingQuantity ?? 0) - Number(layer.writtenUp ?? 0)
      )
    ])
  );
  const openingLayersByItem = Map.groupBy(
    openingLayers,
    (layer) => layer.itemId
  );
  const receiptLayersByItem = Map.groupBy(
    receiptLayers,
    (layer) => layer.itemId
  );
  /** An item's value per unit in the opening balance. */
  const openingUnitCost = (itemId: string) => {
    const layers = openingLayersByItem.get(itemId) ?? [];
    const quantity = layers.reduce(
      (sum, layer) => sum + Number(layer.quantity),
      0
    );
    const cost = layers.reduce((sum, layer) => sum + Number(layer.cost), 0);
    return quantity > EPSILON ? cost / quantity : 0;
  };

  // The posting lines, and per ordered line the opening value its received
  // units carry (cleared against the offset account, not GR/IR).
  const postingLines: PurchaseInvoicePostingLine[] = [];
  const openingValueByLine = new Map<string, number>();
  const fixedAssetLines = new Map<
    string,
    { assetId: string; received: boolean }
  >();
  for (const line of lines) {
    const amounts = amountsByLineId.get(line.id);
    if (!amounts) throw new Error("Failed to compute the line's amounts");
    const base = {
      id: line.id,
      invoiceLineType: line.invoiceLineType,
      locationId: line.locationId ?? null,
      amounts
    };

    if (isItemLineType(line.invoiceLineType)) {
      const item = itemOf(line.itemId ?? null);
      const isDirect = line.purchaseOrderLineId === null;
      if (isDirect && item.itemTrackingType === "Non-Inventory") {
        postingLines.push({
          ...base,
          kind: "direct",
          item,
          receivedWithInvoice: false
        });
        continue;
      }
      // Goods on no purchase order came in with the invoice, before the
      // cutover, so the opening balance counted them. They post as an ordered
      // line received before it, under the line's own id: the direct line of
      // the builder would bring them into stock again.
      const purchaseOrderLineId = line.purchaseOrderLineId ?? line.id;
      const itemOpening = openingLayersByItem.get(line.itemId ?? "") ?? [];
      const quantity = amounts.inventoryQuantity;
      if (isDirect) {
        const left = broughtInLeft.get(line.itemId ?? "") ?? 0;
        // With stock at the cutover, goods the invoice did not bring in came
        // in some other way (an adjustment): entering the invoice again
        // would bring them in twice.
        if (quantity - left > ROUNDED_QUANTITY && itemOpening.length === 0) {
          refuse(
            `The goods of a line with no purchase order never came into stock. If you adjusted them in since, reverse that first. ${ENTER_AGAIN_INSTEAD}`
          );
        }
        broughtInLeft.set(line.itemId!, left - quantity);
      }
      const before = invoicedBefore.get(purchaseOrderLineId) ?? 0;
      const receipt = received.get(purchaseOrderLineId) ?? {
        before: isDirect ? quantity : 0,
        after: 0,
        afterReceiptIds: new Set<string>()
      };
      // A line no receipt brought in is taken as stock the cutover counted:
      // the opening balance valued it.
      // A service is never received: the builder expenses it.
      const neverReceived =
        line.invoiceLineType !== "Service" &&
        receipt.before + receipt.after <= EPSILON;
      if (neverReceived && itemOpening.length === 0) {
        // Receiving another type of line never brings this item in.
        const orderedAs =
          purchaseOrderLineOf(purchaseOrderLineId)?.purchaseOrderLineType;
        if (
          orderedAs &&
          (orderedAs === "Service" || !ITEM_LINE_TYPES.has(orderedAs))
        ) {
          refuse(
            `A ${line.invoiceLineType} line bills a ${orderedAs} purchase order line. ${ENTER_AGAIN_INSTEAD}`
          );
        }
        refuse(
          "A line has no receipt and its item had no stock at the cutover. Receive it first."
        );
      }
      // A receipt to come costs its units at the average of the line's
      // accruals, the cutover's at no price among them, so it would not clear
      // an accrual posted here. With no receipt to come, the accrual stands.
      if (
        line.invoiceLineType !== "Service" &&
        !neverReceived &&
        !purchaseOrderLineOf(purchaseOrderLineId)?.receivedComplete &&
        before + quantity - receipt.before - receipt.after > ROUNDED_QUANTITY
      ) {
        refuse("Part of a line has not been received yet. Receive it first.");
      }
      const openingQuantity = neverReceived
        ? before + amounts.inventoryQuantity
        : receipt.before;
      const unitCost = line.itemId ? openingUnitCost(line.itemId) : 0;
      const groups: { quantity: number; cost: number }[] = [];
      if (openingQuantity > EPSILON) {
        groups.push({
          quantity: openingQuantity,
          cost: openingQuantity * unitCost
        });
      }
      const afterGroups = receiptGroups(
        receiptLinesByPurchaseOrderLine.get(purchaseOrderLineId) ?? []
      );
      const grouped = afterGroups.reduce(
        (sum, group) => sum + group.quantity,
        0
      );
      groups.push(...afterGroups);
      // A receipt that posted no journal (at no cost) still holds its units.
      if (receipt.after - grouped > EPSILON) {
        groups.push({ quantity: receipt.after - grouped, cost: 0 });
      }

      // The opening units this line clears: the received units come in
      // receipt order, the opening ones first, after what was invoiced before.
      const openingCleared = Math.max(
        0,
        Math.min(amounts.inventoryQuantity, openingQuantity - before)
      );
      openingValueByLine.set(line.id, openingCleared * unitCost);

      // The opening units still on hand take their share into the opening
      // layers, oldest first; the rest were used, and their share is PPV.
      const layersForLine: ReceiptLayerLike[] = [];
      let toCover = openingCleared;
      for (const layer of itemOpening) {
        if (toCover <= EPSILON) break;
        const left = openingLeft.get(layer.id) ?? 0;
        const taken = Math.min(toCover, left);
        if (taken <= EPSILON) continue;
        layersForLine.push({
          id: layer.id,
          quantity: taken,
          remainingQuantity: taken,
          projectId: layer.projectId
        });
        openingLeft.set(layer.id, left - taken);
        toCover -= taken;
      }
      if (toCover > EPSILON) {
        layersForLine.push({
          id: NO_OPENING_LAYER,
          quantity: toCover,
          remainingQuantity: 0
        });
      }
      for (const layer of receiptLayersByItem.get(line.itemId ?? "") ?? []) {
        if (layer.documentId && receipt.afterReceiptIds.has(layer.documentId)) {
          layersForLine.push({
            id: layer.id,
            quantity: Number(layer.quantity),
            remainingQuantity: Number(layer.remainingQuantity ?? 0),
            projectId: layer.projectId
          });
        }
      }
      // Never empty: an empty list would make a new layer for the on-hand.
      if (layersForLine.length === 0) {
        layersForLine.push({
          id: NO_OPENING_LAYER,
          quantity: 0,
          remainingQuantity: 0
        });
      }

      postingLines.push({
        ...base,
        kind: "ordered",
        item,
        purchaseOrderLine: {
          purchaseOrderLineId,
          quantityReceived: neverReceived
            ? openingQuantity
            : receipt.before + receipt.after,
          quantityInvoiced: before,
          receiptGroups: groups,
          isOutsideProcessing: false,
          processId: null,
          planningGroupId: null,
          coverage: {
            receiptLayers: layersForLine,
            onHandQuantity: line.itemId
              ? (onHandByItem.get(line.itemId) ?? 0)
              : 0
          }
        }
      });
      continue;
    }

    switch (line.invoiceLineType) {
      case "Fixed Asset": {
        const asset = line.assetId ? assetById.get(line.assetId) : undefined;
        if (!asset) refuse("A fixed asset line has no asset selected.");
        if (asset!.isConstructionInProgress) {
          refuse("A construction in progress asset cannot be posted this way.");
        }
        // Its disposal took its cost off the books: cost added now would stay.
        if (asset!.status === "Disposed") {
          refuse("An asset that is disposed cannot be posted this way.");
        }
        const purchaseOrderLine = purchaseOrderLineOf(line.purchaseOrderLineId);
        const wasReceived =
          Number(purchaseOrderLine?.quantityReceived ?? 0) > 0;
        const receiptLines = line.purchaseOrderLineId
          ? (receiptLinesByPurchaseOrderLine.get(line.purchaseOrderLineId) ??
            [])
          : [];
        if (wasReceived && receiptLines.length === 0) {
          refuse(
            "A fixed asset received before the cutover is in the opening fixed assets. Correct it with a journal entry instead."
          );
        }
        fixedAssetLines.set(line.id, {
          assetId: asset!.id,
          received: wasReceived
        });
        postingLines.push({
          ...base,
          kind: "fixedAsset",
          purchaseOrderLineId: line.purchaseOrderLineId,
          purchaseOrderLineLocationId: null,
          assetLocationId: asset!.locationId ?? null,
          fixedAssetClassId: asset!.fixedAssetClassId,
          acquisition: wasReceived
            ? { receiptCost: fixedAssetReceiptCost(receiptLines) }
            : { assetAccountId: asset!.assetAccountId }
        });
        break;
      }
      case "G/L Account": {
        const account = line.accountId
          ? glAccountById.get(line.accountId)
          : undefined;
        if (!account) throw new Error("Failed to fetch account");
        if (account.isGroup) refuse("Cannot post to a group account");
        postingLines.push({
          ...base,
          kind: "glAccount",
          purchaseOrderLineId: line.purchaseOrderLineId,
          account: {
            id: account.id,
            name: account.name,
            class: isAccountClass(account.class) ? account.class : null
          },
          costCenterId: line.costCenterId ?? null,
          projectId: null
        });
        break;
      }
      default:
        refuse(`A ${line.invoiceLineType} line cannot be posted this way.`);
    }
  }

  const posting = buildPurchaseInvoicePostingLines({
    invoice: {
      id: invoice.id,
      supplierId: invoice.supplierId,
      supplierReference: invoice.supplierReference
    },
    supplierTypeId: invoice.supplierTypeId ?? null,
    accounts: accountDefaults,
    payables: {
      accountId: accountDefaults.payablesAccount,
      accountDefaultRole: null
    },
    lines: postingLines
  });

  // The lines are checked above; this holds the builder to them. A payment
  // finds the payable by these descriptions.
  const owed = [...amountsByLineId.values()].reduce(
    (sum, amounts) => sum + amounts.payableBaseCost,
    0
  );
  const payable = posting.lines.reduce(
    (sum, line) =>
      (PAYABLE_POSTING_DESCRIPTIONS as readonly string[]).includes(
        line.description ?? ""
      )
        ? sum + Number(line.amount ?? 0)
        : sum,
    0
  );
  if (posting.lines.length === 0 || Math.abs(payable - owed) > 0.005) {
    refuse(
      `The journal would credit Accounts Payable ${round(payable)}, not the ${round(owed)} the invoice owes, so it cannot be posted this way.`
    );
  }

  // The opening value clears against the offset account; GR/IR keeps the rest.
  const openingTotal = [...openingValueByLine.values()].reduce(
    (a, b) => a + b,
    0
  );
  let offset: LedgerOffsetAccount | null = null;
  if (openingTotal > 0.005) {
    const offsetId =
      args.openingOffsetAccountId ?? accountDefaults.migrationClearingAccount;
    if (!offsetId) return { offsetAccountRequired: true };
    const row = await db
      .selectFrom("account")
      .select(["id", "name", "class", "isGroup"])
      .where("id", "=", offsetId!)
      .where("companyGroupId", "=", args.companyGroupId)
      .executeTakeFirst();
    if (!row || row.isGroup || !isAccountClass(row.class)) {
      refuse("The offset account cannot be posted to.");
    }
    offset = {
      id: row!.id,
      name: row!.name,
      class: row!.class as AccountClass
    };
  }

  // At most one line per PO line (refused above).
  const lineByReference = new Map(
    lines.map((line) => [line.purchaseOrderLineId ?? line.id, line])
  );
  const journalLines: PurchaseInvoiceJournalLine[] = [];
  for (const built of posting.lines) {
    const reference = (built.documentLineReference ?? "").split(":")[1];
    const invoiceLine = reference ? lineByReference.get(reference) : undefined;
    // Readers take the reference for a purchase order line's.
    const journalLine =
      invoiceLine && !invoiceLine.purchaseOrderLineId
        ? { ...built, documentLineReference: null }
        : built;
    const openingValue = invoiceLine
      ? (openingValueByLine.get(invoiceLine.id) ?? 0)
      : 0;
    if (
      offset &&
      journalLine.description === "GR/IR Clearing" &&
      // The units still to be received accrue under the same description.
      !journalLine.accrual &&
      openingValue > 0.005
    ) {
      const receiptCost =
        posting.receivedVariances.get(invoiceLine!.id)?.receiptCost ?? 0;
      const grir = round(debit("liability", receiptCost - openingValue));
      if (Math.abs(grir) > 0.005)
        journalLines.push({ ...journalLine, amount: grir });
      journalLines.push({
        ...journalLine,
        accountId: offset.id,
        description: offset.name,
        amount: round(debitSigned(offset.class, openingValue))
      });
      continue;
    }
    // A fixed asset's price variance is part of its cost (as the register
    // takes it), so it debits the asset's account, not PPV.
    const fixedAsset = invoiceLine
      ? fixedAssetLines.get(invoiceLine.id)
      : undefined;
    if (fixedAsset && journalLine.description === "Purchase Price Variance") {
      const asset = assetById.get(fixedAsset.assetId)!;
      journalLines.push({
        ...journalLine,
        accountId: asset.assetAccountId,
        description: "Fixed Asset Acquisition"
      });
      continue;
    }
    journalLines.push(journalLine);
  }

  // The sub-ledger: write-ups of the covered layers, Average cost changes,
  // and each asset's cost.
  const costLedgerInserts: Insertable<KyselyDatabase["costLedger"]>[] = [];
  const averageCostChanges: PurchaseInvoiceLedgerPlan["averageCostChanges"] =
    [];
  for (const line of lines) {
    const variance = posting.receivedVariances.get(line.id);
    if (!variance || !line.itemId || fixedAssetLines.has(line.id)) continue;
    if (variance.selfHealQuantity > 0) {
      throw new Error("A line's variance would make a new cost layer");
    }
    if (Math.abs(variance.allocation.inventoryShare) > VARIANCE_THRESHOLD) {
      averageCostChanges.push({
        itemId: line.itemId,
        quantity: 0,
        value: round(variance.allocation.inventoryShare)
      });
    }
    for (const entry of variance.allocation.perLayer) {
      if (entry.costLedgerId === NO_OPENING_LAYER) continue;
      costLedgerInserts.push({
        itemLedgerType: "Purchase",
        costLedgerType: "Direct Cost",
        adjustment: true,
        appliesToCostLedgerId: entry.costLedgerId,
        documentType: "Purchase Invoice",
        documentId: invoice.id,
        externalDocumentId: invoice.supplierReference ?? undefined,
        itemId: line.itemId,
        quantity: round(entry.appliedQuantity),
        nominalCost: round(entry.adjustmentCost),
        cost: round(entry.adjustmentCost),
        remainingQuantity: round(entry.appliedQuantity),
        supplierId: invoice.supplierId,
        projectId: entry.projectId ?? null,
        companyId,
        postingDate
      });
    }
  }

  // Each asset's new cost: what the journal debits its account for each of
  // its lines (the whole amount when unreceived, else the variance), added
  // to its cost as read under the post's lock.
  const assetWrites = new Map<
    string,
    PurchaseInvoiceLedgerPlan["assetWrites"][number]
  >();
  for (const [lineId, { assetId, received: wasReceived }] of fixedAssetLines) {
    const asset = assetById.get(assetId)!;
    const debited = round(
      wasReceived
        ? (posting.receivedVariances.get(lineId)?.allocation.ppvShare ?? 0)
        : amountsByLineId.get(lineId)!.totalBaseCost
    );
    const write = assetWrites.get(assetId) ?? {
      assetId,
      acquisitionCost: Number(asset.acquisitionCost ?? 0),
      activate: false
    };
    write.acquisitionCost = round(write.acquisitionCost + debited);
    write.activate ||= !wasReceived && asset.status === "Draft";
    assetWrites.set(assetId, write);
  }

  const dimensionIdByEntity = new Map<string, string>();
  for (const dimension of dimensions) {
    if (dimension.entityType)
      dimensionIdByEntity.set(dimension.entityType, dimension.id);
  }

  return {
    invoice: {
      id: invoice.id,
      invoiceId: invoice.invoiceId,
      supplierId: invoice.supplierId,
      supplierReference: invoice.supplierReference
    },
    lines: journalLines,
    costLedgerInserts,
    averageCostChanges,
    assetWrites: [...assetWrites.values()],
    dimensionIdByEntity,
    hasOpeningValue: offset !== null
  };
}

/** Debits less credits of a journal's lines, by their accounts' classes. */
async function ledgerPlanImbalance(
  db: Kysely<KyselyDatabase>,
  companyGroupId: string,
  lines: PurchaseInvoiceJournalLine[]
) {
  const accounts = await db
    .selectFrom("account")
    .select(["id", "name", "number", "class"])
    .where("companyGroupId", "=", companyGroupId)
    .where("id", "in", [...new Set(lines.map((line) => line.accountId!))])
    .execute();
  const byId = new Map(accounts.map((account) => [account.id, account]));
  let net = 0;
  for (const line of lines) {
    const account = byId.get(line.accountId!);
    const sign =
      account?.class === "Asset" || account?.class === "Expense" ? 1 : -1;
    net += sign * Number(line.amount ?? 0);
  }
  return { net: round(net), byId };
}

export type PurchaseInvoiceLedgerPreview = {
  lines: {
    accountId: string;
    accountNumber: string | null;
    accountName: string;
    description: string;
    debit: number;
    credit: number;
  }[];
  /** Value the opening balance already holds, cleared against the offset. */
  hasOpeningValue: boolean;
  /** Part of the invoice is value the opening balance holds, and no offset
   *  account was given or set as the company's Migration Clearing default:
   *  `lines` is empty until one is given. */
  offsetAccountRequired: boolean;
};

/** Debit or credit of a natural-signed amount on an account of `cls`. */
function debitCredit(cls: string | null | undefined, amount: number) {
  const debitValue = cls === "Asset" || cls === "Expense" ? amount : -amount;
  return debitValue >= 0
    ? { debit: round(debitValue), credit: 0 }
    : { debit: 0, credit: round(-debitValue) };
}

/** What `postPurchaseInvoiceToLedger` would post, one line per account and
 *  description. Writes nothing. */
export async function previewPurchaseInvoiceLedgerPosting(
  ctx: ServiceContext,
  raw: z.input<typeof purchaseInvoiceLedgerPostingInput>
): Promise<PurchaseInvoiceLedgerPreview> {
  const input = purchaseInvoiceLedgerPostingInput.parse(raw);
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const gap = await purchaseInvoiceLedgerGap(db, companyId, input.invoiceId);
  if (!gap.eligible) throw new ValidationError({ message: gap.reason });
  if (isBeforeCutover(input.postingDate, gap.cutoverDate)) {
    throw new ValidationError({
      message: `The posting date must be on or after the accounting cutover (${gap.cutoverDate}).`
    });
  }
  // The period the posting would refuse, said before the post. An eligible
  // invoice means a cutover, so journals post into periods.
  const refusal = await ledgerPostingPeriodRefusal(
    db,
    companyId,
    input.postingDate
  );
  if (refusal) throw new ValidationError({ message: refusal });
  const plan = await planPurchaseInvoiceLedgerPosting(db, {
    companyId,
    companyGroupId: ctx.company.groupId,
    invoiceId: input.invoiceId,
    cutoverDate: gap.cutoverDate,
    postingDate: input.postingDate,
    openingOffsetAccountId: input.openingOffsetAccountId
  });
  if ("offsetAccountRequired" in plan) {
    return { lines: [], hasOpeningValue: true, offsetAccountRequired: true };
  }
  const { byId } = await ledgerPlanImbalance(
    db,
    ctx.company.groupId,
    plan.lines
  );
  const grouped = new Map<
    string,
    { accountId: string; description: string; amount: number }
  >();
  for (const line of plan.lines) {
    const key = `${line.accountId}\u0000${line.description ?? ""}`;
    const entry = grouped.get(key) ?? {
      accountId: line.accountId!,
      description: line.description ?? "",
      amount: 0
    };
    entry.amount += Number(line.amount ?? 0);
    grouped.set(key, entry);
  }
  return {
    lines: [...grouped.values()]
      .filter((entry) => Math.abs(entry.amount) > 0.005)
      .map((entry) => {
        const account = byId.get(entry.accountId);
        return {
          accountId: entry.accountId,
          accountNumber: account?.number ?? null,
          accountName: account?.name ?? entry.accountId,
          description: entry.description,
          ...debitCredit(account?.class, entry.amount)
        };
      })
      // Debits first, then credits, each by account number.
      .sort(
        (a, b) =>
          Number(b.debit > 0) - Number(a.debit > 0) ||
          (a.accountNumber ?? "").localeCompare(b.accountNumber ?? "")
      ),
    hasOpeningValue: plan.hasOpeningValue,
    offsetAccountRequired: false
  };
}

/**
 * Locks what the post reads and writes beyond the invoice: its items'
 * opening cost layers, so two posts cannot write up the same units, and its
 * assets, whose cost it adds to. Each in its own statement before the plan
 * reads them: a read in the statement that takes the lock still sees the
 * rows as they were before it waited. NO KEY UPDATE, so rows that reference
 * them can still be inserted.
 */
async function lockLedgerPostingRows(
  trx: Trx,
  args: { companyId: string; invoiceId: string; cutoverDate: string }
) {
  const { companyId, invoiceId } = args;
  await trx
    .selectFrom("costLedger")
    .select("id")
    .where("companyId", "=", companyId)
    .where("itemId", "in", (eb) =>
      eb
        .selectFrom("purchaseInvoiceLine")
        .select("itemId")
        .where("companyId", "=", companyId)
        .where("invoiceId", "=", invoiceId)
        .where("itemId", "is not", null)
        .$narrowType<{ itemId: string }>()
    )
    .where("documentType", "=", "Purchase Receipt")
    .where("documentId", "is", null)
    .where("adjustment", "=", false)
    .where("postingDate", "=", args.cutoverDate)
    .orderBy("id")
    .forNoKeyUpdate()
    .execute();
  await trx
    .selectFrom("fixedAsset")
    .select("id")
    .where("companyId", "=", companyId)
    .where("id", "in", (eb) =>
      eb
        .selectFrom("purchaseInvoiceLine")
        .select("assetId")
        .where("companyId", "=", companyId)
        .where("invoiceId", "=", invoiceId)
        .where("assetId", "is not", null)
        .$narrowType<{ assetId: string }>()
    )
    .orderBy("id")
    .forNoKeyUpdate()
    .execute();
}

/**
 * Posts a purchase invoice from before the accounting cutover, whose amount
 * never reached the GL, as Carbon's posting would post it today (see
 * `planPurchaseInvoiceLedgerPosting`): one journal on `postingDate`, on or
 * after the cutover in an Open period, with its payable keyed to the
 * invoice, plus the write-ups of the cost layers and the assets' costs. The
 * invoice itself is not changed.
 */
export async function postPurchaseInvoiceToLedger(
  ctx: ServiceContext,
  raw: z.input<typeof purchaseInvoiceLedgerPostingInput>
) {
  const input = purchaseInvoiceLedgerPostingInput.parse(raw);
  const lacking = ctx.lacks(Permissions.Accounting.JournalEntries.Edit);
  if (lacking) return lacking;
  const db = ctx.asSystem.pg;
  const companyId = ctx.company.id;
  const userId = ctx.auditUserId;
  const postingStatus = await journalPostingStatus(db, companyId);

  return withTransaction(db, async (trx) => {
    // FOR UPDATE: a second post, a payment or a void of this invoice waits.
    await trx
      .selectFrom("purchaseInvoice")
      .select("id")
      .where("id", "=", input.invoiceId)
      .where("companyId", "=", companyId)
      .forUpdate()
      .executeTakeFirst();
    await assertPostingStatusUnchanged(trx, companyId, postingStatus);
    const gap = await purchaseInvoiceLedgerGap(trx, companyId, input.invoiceId);
    if (!gap.eligible) throw new ValidationError({ message: gap.reason });
    if (isBeforeCutover(input.postingDate, gap.cutoverDate)) {
      throw new ValidationError({
        message: `The posting date must be on or after the accounting cutover (${gap.cutoverDate}).`
      });
    }

    // A Provisional journal has no period.
    let accountingPeriodId: string | null = null;
    if (postingStatus === "Posted") {
      const refusal = await ledgerPostingPeriodRefusal(
        trx,
        companyId,
        input.postingDate,
        true
      );
      if (refusal) throw new ValidationError({ message: refusal });
      accountingPeriodId = (
        await resolveAccountingPeriod(
          trx,
          companyId,
          input.postingDate,
          "historical"
        )
      ).id;
    }

    await lockLedgerPostingRows(trx, {
      companyId,
      invoiceId: input.invoiceId,
      cutoverDate: gap.cutoverDate
    });
    const plan = await planPurchaseInvoiceLedgerPosting(trx, {
      companyId,
      companyGroupId: ctx.company.groupId,
      invoiceId: input.invoiceId,
      cutoverDate: gap.cutoverDate,
      postingDate: input.postingDate,
      openingOffsetAccountId: input.openingOffsetAccountId
    });
    if ("offsetAccountRequired" in plan) {
      throw new ValidationError({ message: OFFSET_ACCOUNT_REQUIRED_MESSAGE });
    }
    const { net } = await ledgerPlanImbalance(
      trx,
      ctx.company.groupId,
      plan.lines
    );
    if (Math.abs(net) > 0.005) {
      throw new Error(`The invoice's journal does not balance (${net})`);
    }

    const journalEntryId = await getNextSequence(
      trx,
      "journalEntry",
      companyId
    );
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId,
        accountingPeriodId,
        description: `Purchase Invoice ${plan.invoice.invoiceId} ${LEDGER_POSTING_DESCRIPTION_SUFFIX}`,
        postingDate: input.postingDate,
        companyId,
        sourceType: "Purchase Invoice",
        status: postingStatus,
        postedAt: datetime.timestamp(),
        postedBy: userId,
        createdBy: userId
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    const lineIds = await allocateJournalLineIds(trx, plan.lines.length);
    await trx
      .insertInto("journalLine")
      .values(
        plan.lines.map(({ dimensions: _dimensions, ...line }, index) => ({
          ...line,
          id: lineIds[index]!,
          journalId: journal.id,
          companyId,
          createdBy: userId
        }))
      )
      .execute();
    if (plan.dimensionIdByEntity.size > 0) {
      const dimensionRows = journalLineDimensionRows({
        journalLineIds: lineIds,
        lines: plan.lines,
        dimensionIdByEntity: plan.dimensionIdByEntity,
        companyId
      });
      if (dimensionRows.length > 0) {
        await trx
          .insertInto("journalLineDimension")
          .values(dimensionRows)
          .execute();
      }
    }

    if (plan.costLedgerInserts.length > 0) {
      await trx
        .insertInto("costLedger")
        .values(plan.costLedgerInserts)
        .execute();
    }
    await applyAverageCostChanges(trx, {
      companyId,
      changes: plan.averageCostChanges
    });
    for (const write of plan.assetWrites) {
      await trx
        .updateTable("fixedAsset")
        .set({
          acquisitionCost: write.acquisitionCost,
          ...(write.activate
            ? {
                status: "Active" as const,
                acquisitionDate: sql<string>`coalesce("acquisitionDate", ${input.postingDate}::date)`
              }
            : {}),
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .where("id", "=", write.assetId)
        .where("companyId", "=", companyId)
        .execute();
    }

    return {
      invoiceId: plan.invoice.id,
      journalId: journal.id,
      journalEntryId,
      postingDate: input.postingDate
    };
  });
}

// --- Payment requests (operation helpers) ---------------------------------

export function asPaymentRequestTarget(t: {
  purchaseInvoiceId?: string;
  purchaseOrderId?: string;
}) {
  return t.purchaseInvoiceId
    ? { purchaseInvoiceId: t.purchaseInvoiceId }
    : { purchaseOrderId: t.purchaseOrderId! };
}

/** Runs `fn` in one transaction; a refusal rolls back and returns as a rule error. */
export async function inPaymentRequestTx<R>(
  ctx: ServiceContext,
  fn: (db: ServiceContext["asSystem"]["pg"]) => Promise<R>
) {
  const settled = await ctx.transaction(async (tx) => {
    try {
      return await fn(tx.asSystem.pg);
    } catch (err) {
      if (err instanceof PaymentRequestRefusal) {
        return new RuleError({ message: err.message });
      }
      throw err;
    }
  });
  return settled.isErr() ? settled.error : settled.value;
}

/**
 * After a request becomes Ready, start the Ramp sync instead of waiting for
 * the hourly sweep. Best effort: the sweep selects Ready requests anyway, so a
 * lost trigger delays a bill and loses nothing.
 */
export async function queueRampPaymentRequestPush(
  ctx: ServiceContext,
  /** Queue only when this invoice now holds a Ready request. */
  only?: { purchaseInvoiceId: string }
) {
  try {
    let query = ctx.asSystem.pg
      .selectFrom("companyIntegration as ci")
      .select("ci.id")
      .where("ci.id", "=", "ramp")
      .where("ci.companyId", "=", ctx.company.id)
      .where("ci.active", "=", true);
    if (only) {
      query = query.where((eb) =>
        eb.exists(
          eb
            .selectFrom("paymentRequest as r")
            .select("r.id")
            .where("r.companyId", "=", ctx.company.id)
            .where("r.purchaseInvoiceId", "=", only.purchaseInvoiceId)
            .where("r.status", "=", "Ready")
        )
      );
    }
    const ramp = await query.executeTakeFirst();
    if (ramp) {
      await trigger("ramp-sync", {
        companyId: ctx.company.id,
        reason: "payment-request"
      });
    }
  } catch (err) {
    logger.warning("Failed to queue the Ramp sync for a payment request", {
      companyId: ctx.company.id,
      error: err
    });
  }
}

/** Queues the Ramp push when `result` is a Ready request (not a refusal). */
export async function afterPaymentRequestWrite<R>(
  ctx: ServiceContext,
  result: R
) {
  if ((result as { status?: string } | null)?.status === "Ready") {
    await queueRampPaymentRequestPush(ctx);
  }
  return result;
}

// Stripe customer mapping

// Type-only imports on purpose: they are erased at build, so this pure mapper
// loads nothing of `sales.service.ts`, and its unit test none of that module's
// dependencies.
/**
 * Stripe caps a metadata value at 500 characters and rejects the whole request
 * over it — a long tag list would otherwise fail the customer create rather
 * than being quietly trimmed.
 */
const METADATA_VALUE_LIMIT = 500;

export type StripeCustomerSources = {
  customer: NonNullable<Awaited<ReturnType<typeof getCustomer>>["data"]>;
  contact: Awaited<ReturnType<typeof getCustomerContact>>["data"];
  billingLocation: Awaited<ReturnType<typeof getCustomerLocation>>["data"];
  customerTax: Awaited<ReturnType<typeof getCustomerTax>>["data"];
};

function clampMetadata(value: string | null | undefined): string {
  if (!value) return "";
  return value.slice(0, METADATA_VALUE_LIMIT);
}

/**
 * Carbon's `taxExempt` + `taxExemptionReason` → Stripe's single `tax_exempt`.
 *
 * An export sale is zero-rated with the liability shifted to the buyer, which
 * is Stripe's `"reverse"` — not a blanket exemption. Every other Carbon reason
 * (Resale, Government, Nonprofit, Agriculture, Industrial, Medical,
 * Educational, Religious, Other) is an ordinary `"exempt"`.
 */
export function toStripeTaxExempt(
  taxExempt: boolean | null | undefined,
  reason: string | null | undefined
): "none" | "exempt" | "reverse" {
  if (!taxExempt) return "none";
  return reason === "Export" ? "reverse" : "exempt";
}

/**
 * Flatten Carbon's customer graph into Stripe's single-object shape.
 *
 * Pure so the mapping can be tested without a database or a Stripe account.
 * `emailOverride` carries an address the user typed into the post modal for a
 * contact that had none — it has already been written back to `contact.email`
 * by then, but the row in hand is the pre-update read.
 *
 * Returns null when the customer cannot be billed at all (no name, or no email
 * for Stripe to send the invoice to), so the caller has one thing to check.
 */
export function buildStripeCustomerInput(
  sources: StripeCustomerSources,
  emailOverride?: string
): ConnectCustomerInput | null {
  const { customer, contact, billingLocation, customerTax } = sources;

  if (!customer.name) return null;

  const email = emailOverride ?? contact?.contact?.email ?? undefined;
  if (!email) return null;

  // `customerContact` is the join row — the person's details hang off the
  // embedded `contact`, never off the join row itself.
  const person = contact?.contact;
  // The `customers` view derives `phone` from the primary contact already; the
  // selected contact's own numbers are the better answer when it does not.
  const phone =
    customer.phone ?? person?.workPhone ?? person?.mobilePhone ?? undefined;

  // Address fields likewise hang off the embedded `address`, not the
  // `customerLocation` join row. `countryCode` is ISO 3166-1 alpha-2 by
  // construction — it is a foreign key to `country("alpha2")` — so it needs no
  // normalization before Stripe sees it.
  const address = billingLocation?.address
    ? {
        line1: billingLocation.address.addressLine1 ?? undefined,
        line2: billingLocation.address.addressLine2 ?? undefined,
        city: billingLocation.address.city ?? undefined,
        state: billingLocation.address.stateProvince ?? undefined,
        postal_code: billingLocation.address.postalCode ?? undefined,
        country: billingLocation.address.countryCode ?? undefined
      }
    : undefined;

  return {
    name: customer.name,
    email,
    phone,
    website: customer.website,
    readableId: customer.readableId,
    address,
    taxExempt: toStripeTaxExempt(
      customerTax?.taxExempt,
      customerTax?.taxExemptionReason
    ),
    metadata: {
      carbon_customer_id: clampMetadata(customer.id),
      carbon_company_id: clampMetadata(customer.companyId),
      carbon_readable_id: clampMetadata(customer.readableId),
      carbon_status: clampMetadata(customer.status) || "unknown",
      carbon_type: clampMetadata(customer.type) || "unknown",
      // A fraction in [0, 1], not a percent. Carried for traceability only —
      // Stripe computes tax per line item from the invoice's own rates.
      carbon_tax_percent: (customer.taxPercent ?? 0).toString(),
      carbon_tags: clampMetadata(customer.tags?.join(",") ?? "")
    }
  };
}

// Project charges

// The project charges of a purchase invoice: which lines debit a project
// account, and which purchase order lines were already charged to a project
// by their receipt (so the invoice writes only the price variance).

export type InvoiceProjectCharge = {
  projectId: string;
  projectElementId: string | null;
  /** The project account the line debits. */
  accountId: string;
  /** The asset a Capitalize line builds, else null. */
  fixedAssetId: string | null;
  postCapitalization: boolean;
  /** `isUnallowableCharge` for `accountId`. */
  unallowable: boolean;
};

type ChargeableInvoiceLine = {
  id: string;
  purchaseOrderLineId: string | null;
  projectId: string | null;
  projectElementId: string | null;
  /** A G/L Account line's own account, which the project account replaces. */
  accountId?: string | null;
};

type ChargeablePurchaseOrderLine = {
  id: string;
  projectId: string | null;
  projectElementId: string | null;
  planningGroupId?: string | null;
};

export type InvoiceProjectCharges = {
  /**
   * The project account an invoice line debits, or null when the line has no
   * project or its project is Statistical (today's posting, plus the Project
   * tag). Refuses a project or element that takes no postings.
   */
  forLine(invoiceLineId: string): InvoiceProjectCharge | null;
  /**
   * The charge a receipt of this purchase order line already wrote to the
   * project, or null. Such a line's invoice writes only its price variance,
   * to the account the receipt debited.
   */
  chargedAtReceipt(purchaseOrderLineId: string): InvoiceProjectCharge | null;
  /**
   * The stock stripe an invoice line's goods enter: its charge number's
   * project when that project has project stock, else null (common stock).
   */
  stockStripe(invoiceLineId: string): string | null;
  /**
   * The project a receipt of this purchase order line charged at receipt
   * while the goods entered its project stock (Charge at receipt), or null.
   * The invoice adjusts the stock's layers, and the project's ledger gets
   * the price variance as well.
   */
  stockChargedAtReceipt(purchaseOrderLineId: string): {
    projectId: string;
    projectElementId: string | null;
    unallowable: boolean;
    /** Where the variance of units already consumed goes; null keeps it in PPV. */
    consumedCharge: InvoiceProjectCharge | null;
  } | null;
  /**
   * The project account the consumed price variance of a member stripe's
   * layer goes to (Projects Phase 3: a PO line made for a planning group),
   * on the project root. Null for a Statistical project, whose share stays in
   * the variance account.
   */
  stripeVarianceCharge(projectId: string): InvoiceProjectCharge | null;
};

/**
 * Loads the project charges of an invoice in one query plus one
 * `loadProjectPostingContexts` call: the receipts' projectLedger rows of the
 * invoice's purchase order lines, then the posting contexts. A line's charge
 * number is its own, else its purchase order line's.
 */
export async function loadInvoiceProjectCharges(
  db: Kysely<DB>,
  companyId: string,
  args: {
    invoiceLines: ChargeableInvoiceLine[];
    purchaseOrderLines: ChargeablePurchaseOrderLine[];
    postingDate: string;
  }
): Promise<InvoiceProjectCharges> {
  const purchaseOrderLineById = new Map(
    args.purchaseOrderLines.map((line) => [line.id, line])
  );
  const refByInvoiceLineId = new Map<
    string,
    { projectId: string; projectElementId: string | null }
  >();
  for (const line of args.invoiceLines) {
    if (line.projectId) {
      refByInvoiceLineId.set(line.id, {
        projectId: line.projectId,
        projectElementId: line.projectElementId
      });
      continue;
    }
    const purchaseOrderLine = line.purchaseOrderLineId
      ? purchaseOrderLineById.get(line.purchaseOrderLineId)
      : undefined;
    if (purchaseOrderLine?.projectId) {
      refByInvoiceLineId.set(line.id, {
        projectId: purchaseOrderLine.projectId,
        projectElementId: purchaseOrderLine.projectElementId
      });
    }
  }

  const purchaseOrderLineIds = [
    ...new Set(
      args.invoiceLines
        .map((line) => line.purchaseOrderLineId)
        .filter((id): id is string => Boolean(id))
    )
  ];

  const receiptRows =
    purchaseOrderLineIds.length === 0
      ? []
      : await db
          .selectFrom("projectLedger")
          .innerJoin("receiptLine", (join) =>
            join
              .onRef("receiptLine.id", "=", "projectLedger.documentLineId")
              .onRef("receiptLine.companyId", "=", "projectLedger.companyId")
          )
          .leftJoin(
            "journalLine",
            "journalLine.id",
            "projectLedger.journalLineId"
          )
          .select([
            "receiptLine.lineId",
            "projectLedger.projectId",
            "projectLedger.projectElementId",
            "journalLine.accountId"
          ])
          .where("projectLedger.companyId", "=", companyId)
          .where("projectLedger.documentType", "=", "Purchase Receipt")
          .where("projectLedger.reversalOfId", "is", null)
          .where("receiptLine.lineId", "in", purchaseOrderLineIds)
          .orderBy("projectLedger.createdAt", "asc")
          .execute();

  // The latest receipt of a line decides.
  const receiptRowByLineId = new Map(
    receiptRows
      .filter((row) => row.lineId)
      .map((row) => [row.lineId as string, row])
  );

  // The stripes of the receipt layers of grouped PO lines (Projects Phase 3):
  // a member's consumed share of a price variance goes to its project.
  const groupedPurchaseOrderLineIds = purchaseOrderLineIds.filter(
    (id) => purchaseOrderLineById.get(id)?.planningGroupId
  );
  const stripeProjectIds =
    groupedPurchaseOrderLineIds.length === 0
      ? []
      : (
          await db
            .selectFrom("costLedger")
            .innerJoin("receiptLine", (join) =>
              join
                .onRef("receiptLine.receiptId", "=", "costLedger.documentId")
                .onRef("receiptLine.companyId", "=", "costLedger.companyId")
                .onRef("receiptLine.itemId", "=", "costLedger.itemId")
            )
            .select("costLedger.projectId")
            .distinct()
            .where("costLedger.companyId", "=", companyId)
            .where("costLedger.documentType", "=", "Purchase Receipt")
            .where("costLedger.projectId", "is not", null)
            .where("receiptLine.lineId", "in", groupedPurchaseOrderLineIds)
            .execute()
        )
          .map((row) => row.projectId)
          .filter((id): id is string => Boolean(id));

  const refs = [
    ...refByInvoiceLineId.values(),
    ...[...receiptRowByLineId.values()].map((row) => ({
      projectId: row.projectId,
      projectElementId: row.projectElementId
    })),
    ...stripeProjectIds.map((projectId) => ({
      projectId,
      projectElementId: null
    }))
  ];
  const contexts = await loadProjectPostingContexts(db, companyId, refs);
  // Projects with project stock (Projects Phase 2a). A receipt into project
  // stock is the project's inventory, not a charge: its invoice adjusts the
  // receipt's cost layers like any stocked receipt.
  const projectStock = await loadProjectStock(
    db,
    companyId,
    refs.map((ref) => ref.projectId)
  );

  const contextOf = (ref: {
    projectId: string;
    projectElementId: string | null;
  }) => {
    const context = contexts.get(
      projectPostingKey(ref.projectId, ref.projectElementId)
    );
    if (!context) {
      throw new ProjectChargeError(
        "The project or element of an invoice line does not exist"
      );
    }
    return context;
  };

  const unallowableLineAccounts = await loadUnallowableAccountIds(
    db,
    args.invoiceLines.map((line) => line.accountId)
  );
  const lineAccountById = new Map(
    args.invoiceLines.map((line) => [line.id, line.accountId ?? ""])
  );

  const lineCharges = new Map<string, InvoiceProjectCharge | null>();

  return {
    forLine(invoiceLineId) {
      if (lineCharges.has(invoiceLineId)) {
        return lineCharges.get(invoiceLineId)!;
      }
      const ref = refByInvoiceLineId.get(invoiceLineId);
      let charge: InvoiceProjectCharge | null = null;
      if (ref) {
        const context = contextOf(ref);
        const { treatment, accountId, fixedAssetId, postCapitalization } =
          resolveProjectPostingAccount(context, args.postingDate);
        if (treatment !== "Statistical" && accountId) {
          assertChargeable(context, "commitment");
          charge = {
            ...ref,
            accountId,
            fixedAssetId,
            postCapitalization,
            unallowable:
              isUnallowableCharge(context, accountId) ||
              unallowableLineAccounts.has(
                lineAccountById.get(invoiceLineId) ?? ""
              )
          };
        }
      }
      lineCharges.set(invoiceLineId, charge);
      return charge;
    },
    stripeVarianceCharge(projectId) {
      const ref = { projectId, projectElementId: null };
      const context = contextOf(ref);
      const { treatment, accountId, fixedAssetId, postCapitalization } =
        resolveProjectPostingAccount(context, args.postingDate);
      if (treatment === "Statistical" || !accountId) return null;
      assertChargeable(context, "commitment");
      return {
        ...ref,
        accountId,
        fixedAssetId,
        postCapitalization,
        unallowable: isUnallowableCharge(context, accountId)
      };
    },
    stockStripe(invoiceLineId) {
      const ref = refByInvoiceLineId.get(invoiceLineId);
      return ref && projectStock.has(ref.projectId) ? ref.projectId : null;
    },
    stockChargedAtReceipt(purchaseOrderLineId) {
      const row = receiptRowByLineId.get(purchaseOrderLineId);
      if (!row || !projectStock.has(row.projectId)) return null;
      const ref = {
        projectId: row.projectId,
        projectElementId: row.projectElementId
      };
      const context = contextOf(ref);
      // Consumed units left inventory for the project, so their variance is
      // on the account their issue debited, as the treatment stands today.
      const { treatment, accountId, fixedAssetId, postCapitalization } =
        resolveProjectPostingAccount(context, args.postingDate);
      return {
        ...ref,
        unallowable: isUnallowableCharge(context, row.accountId),
        consumedCharge:
          treatment !== "Statistical" && accountId
            ? {
                ...ref,
                accountId,
                fixedAssetId,
                postCapitalization,
                unallowable: isUnallowableCharge(context, accountId)
              }
            : null
      };
    },
    chargedAtReceipt(purchaseOrderLineId) {
      const row = receiptRowByLineId.get(purchaseOrderLineId);
      if (!row) return null;
      // Charge at receipt on a project with project stock: the goods are in
      // the project's stock, so the invoice adjusts their layers.
      if (projectStock.has(row.projectId)) return null;
      const ref = {
        projectId: row.projectId,
        projectElementId: row.projectElementId
      };
      const context = contextOf(ref);
      // A Capitalize variance follows its asset now: the CIP account while
      // it is Under Construction, its class account once it is in service.
      if (resolveProjectTreatment(context, args.postingDate) === "Capitalize") {
        const resolved = resolveProjectPostingAccount(
          context,
          args.postingDate
        );
        return {
          ...ref,
          accountId: resolved.accountId!,
          fixedAssetId: resolved.fixedAssetId,
          postCapitalization: resolved.postCapitalization,
          unallowable: isUnallowableCharge(context, resolved.accountId)
        };
      }
      const noAsset = { fixedAssetId: null, postCapitalization: false };
      if (row.accountId) {
        return {
          ...ref,
          accountId: row.accountId,
          ...noAsset,
          unallowable: isUnallowableCharge(context, row.accountId)
        };
      }
      // Posted with accounting off: resolve the account now.
      const { accountId } = resolveProjectPostingAccount(
        context,
        args.postingDate
      );
      return accountId
        ? {
            ...ref,
            accountId,
            ...noAsset,
            unallowable: isUnallowableCharge(context, accountId)
          }
        : null;
    }
  };
}
