// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createServiceContext,
  defineServiceFn
} from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import type { Json } from "@carbon/database";
import {
  anyOf,
  type PageId,
  writersOf,
  Permissions
} from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import {
  materialRequestStatus,
  pickingListStatus,
  receiptStatus,
  shipmentStatus,
  warehouseTransferStatus
} from "@carbon/database/lifecycle";
import * as materialRequests from "@carbon/database/material-request";
import { Result } from "@carbon/database/postgrest";
import { EPSILON, round } from "@carbon/database/precision";
import { syncReceiptBatchQuantities } from "@carbon/database/receipt-batch-numbers";
import { convertUnitPrice } from "@carbon/database/supplier-part-price";
import {
  dedupeViolations,
  evaluateSalesRuleLines,
  isBlocked,
  resolveSalesOrderShipTo
} from "@carbon/ee/rules.server";
import { SESSION_SECRET } from "@carbon/env";
import {
  ConflictError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  refusal,
  type ServiceError,
  ValidationError,
  withFailureMessage
} from "@carbon/errors";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import { DEFAULT_LEAD_TIME_DAYS, runLocationSchedule } from "@carbon/planning";
import { datetime } from "@carbon/utils/datetime";
import { NOT_APPLIED_CODE } from "@carbon/utils/error-reason";
import { getErrorMessage } from "@carbon/utils/errors";
import { getOverReceiptViolations } from "@carbon/utils/receiving";
import { requireAffected } from "@carbon/utils/require-affected";
import type { Violation } from "@carbon/utils/rules";
import { parseDate } from "@internationalized/date";
import { z } from "zod";
import { getItemReplenishment, itemRule } from "~/modules/items/items.service";
import { getSupplierPartPricing } from "~/modules/items/items.utils";
import { releaseCheckedJobs } from "~/modules/production/production.server";
import {
  approveErpScrap,
  getActiveJobOperationByJobId,
  getJobReleaseReadiness,
  insertJob,
  settleErpScrapApproval,
  updateKanbanJob,
  upsertJobMethod
} from "~/modules/production/production.service";
import { jobReleaseProblems } from "~/modules/production/ui/Jobs/job-release-logic";
import {
  insertPurchaseOrder,
  purchaseOrderFundsGate,
  updatePurchasedPrices,
  upsertPurchaseOrderLine
} from "~/modules/purchasing/purchasing.service";
import { recordSalesRuleOutcome } from "~/modules/sales/sales.service";
import {
  getCompanySettings,
  getNextSequence
} from "~/modules/settings/settings.service";
import {
  booleanField,
  IGNORED_LOCALE,
  optionalTiptapDoc
} from "~/modules/shared/shared.models";
import { customFieldValues } from "~/modules/shared/shared.models";
import {
  clearShipmentTags,
  getCompanyTimeZone,
  getLocationTimeZone,
  invokeCreate,
  invokePosting,
  refuseKeyWithout,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { resolveSupplierPrice } from "~/modules/shared/shared.utils";
import type { GenericQueryFilters } from "~/utils/query";
import {
  applyReceiptSerialImportValidator,
  finishPickingList,
  importOpeningLayersValidator,
  inventoryAdjustmentTypes,
  inventoryCountStatusFrom,
  inventoryItemTypes,
  isPickingListLocked,
  isSameStorageUnit,
  pickingListStatusType,
  planReceiptSerialImport,
  previewReceiptSerialImportValidator,
  type ReceiptSerialImportApplied,
  type ReceiptSerialImportState,
  type ReceiptSerialImportWrite,
  receiptFixedAssetLineUpdateValidator,
  receiptSerialImportResultKey,
  receiptSerialImportStateKey,
  receiptSourceDocumentType,
  resolveStockTransferPickForward,
  SAME_STORAGE_UNIT_MESSAGE,
  shipmentFixedAssetLineUpdateValidator,
  shipmentSourceDocumentType,
  stockTransferStatusType,
  storageTypesGate,
  warehouseTransferStatusType
} from "./inventory.models";
import type { Blocked } from "./inventory.service";
import * as service from "./inventory.service";
import * as utils from "./inventory.utils";
import { getDefaultStorageUnitForJob } from "./inventory.utils";

const logger = getLogger("erp", "inventory");

// ---------------------------------------------------------------------------
// Shared steps
// ---------------------------------------------------------------------------
const customFieldsInput = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
  .optional();
const RECEIPT_NOT_FOUND = "The receipt could not be found";
const RECEIPT_LOCKED = "A posted receipt can no longer be changed";
const RECEIPT_CHANGED_WHILE_POSTING =
  "The receipt changed while it was being posted. Check it and post again.";
const RECEIPT_NOT_PUT_AWAY_POSTED = "Only a posted receipt can be put away.";
const NOTHING_TO_PUT_AWAY = "Nothing is ready for putaway on this receipt.";
// A read by id runs under RLS, which admits every company the caller belongs
// to: another company's row reads like a missing one.
const NOT_FOUND = "No matching record was found.";

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

/**
 * Create a receipt.
 *
 * @remarks
 * From its source document, with its lines: a purchase order, a sales return
 * order, an inbound warehouse transfer or a rental agreement. With no source
 * document it creates an empty receipt. The location is the caller's default
 * location; a sales return falls back to the return order's own.
 *
 * A sales return order or rental agreement with a Draft receipt already
 * returns that receipt instead of a second one. A purchase order with Draft
 * receipts returns the oldest one.
 *
 * @mcp
 */
export const createReceipt = defineServiceFn({
  input: z.object({
    sourceDocument: z.enum(receiptSourceDocumentType).optional(),
    sourceDocumentId: z.string().default("")
  }),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, { sourceDocument, sourceDocumentId }) {
    const locationId = await service.defaultLocationOf(ctx);

    // One open draft per purchase order, return order or agreement: a second
    // Receive goes to the existing draft instead of stacking up duplicates.
    if (
      sourceDocument === "Purchase Order" ||
      sourceDocument === "Sales Return Order" ||
      sourceDocument === "Rental Agreement"
    ) {
      const existing = await ctx.asCaller.supabase
        .from("receipt")
        .select("id")
        .eq("sourceDocument", sourceDocument)
        .eq("sourceDocumentId", sourceDocumentId)
        .eq("status", "Draft")
        .eq("companyId", ctx.company.id)
        // A purchase order reuses its oldest Draft; a return order or an
        // agreement keeps its newest, as before.
        .order("createdAt", { ascending: sourceDocument === "Purchase Order" })
        .order("id", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (existing.error) {
        return new InternalError({
          message: "Failed to check for an existing receipt",
          cause: existing.error
        });
      }
      if (existing.data) return { id: existing.data.id };
    }

    if (sourceDocument === "Purchase Order") {
      const refused = await purchaseOrderFundsGate(ctx, sourceDocumentId, {
        intent: "receive"
      });
      if (refused) return refused;
    }

    const created = await (() => {
      switch (sourceDocument) {
        case "Purchase Order":
          return invokeCreate(ctx, {
            type: "receiptFromPurchaseOrder",
            locationId,
            purchaseOrderId: sourceDocumentId,
            receiptId: undefined
          });
        case "Sales Return Order":
          // No default-location guard: the server function falls back to the
          // return order's own location and errors specifically otherwise.
          return invokeCreate(ctx, {
            type: "receiptFromSalesReturnOrder",
            locationId,
            salesReturnOrderId: sourceDocumentId,
            receiptId: undefined
          });
        case "Inbound Transfer":
          return invokeCreate(ctx, {
            type: "receiptFromInboundTransfer",
            warehouseTransferId: sourceDocumentId,
            receiptId: undefined
          });
        case "Rental Agreement":
          return invokeCreate(ctx, {
            type: "receiptFromRentalAgreement",
            rentalAgreementId: sourceDocumentId
          });
        default:
          return invokeCreate(ctx, {
            type: "receiptDefault",
            locationId: locationId as string
          });
      }
    })();
    if (created.error || !created.data) {
      // Only the return and rental paths ever named the reason.
      const named =
        sourceDocument === "Sales Return Order" ||
        sourceDocument === "Rental Agreement";
      return refusal(created.error?.category ?? "internal", {
        message: named
          ? getErrorMessage(created.error, "Failed to create receipt")
          : "Failed to create receipt",
        cause: created.error
      });
    }
    return { id: created.data.id };
  }
});

/**
 * Update a receipt's details.
 *
 * @remarks
 * A changed source document or location rebuilds the receipt's lines from
 * the new source (a purchase order, a sales return order or an inbound
 * transfer), and is refused once the receipt is not Draft, or while the
 * purchase invoice that created it stands. Otherwise the fields are saved as
 * sent. A rental receipt keeps its rental agreement: changing it is refused.
 *
 * @mcp
 */
export const updateReceipt = defineServiceFn({
  input: z.object({
    id: z.string(),
    receiptId: z.string().min(1),
    locationId: z.string().optional(),
    sourceDocument: z.enum(receiptSourceDocumentType).optional(),
    sourceDocumentId: z.string().min(1),
    externalDocumentId: z.string().optional(),
    sourceDocumentReadableId: z.string().optional(),
    supplierId: z.string().optional(),
    customFields: customFieldsInput
  }),
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { id, ...receipt }) {
    const current = await ctx.asCaller.supabase
      .from("receipt")
      .select("sourceDocument, sourceDocumentId, locationId, status")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to load receipt",
        cause: current.error
      });
    }
    if (!current.data) return new NotFoundError({ message: RECEIPT_NOT_FOUND });

    const sourceChanged =
      current.data.sourceDocument !== receipt.sourceDocument ||
      current.data.sourceDocumentId !== receipt.sourceDocumentId;
    const isRental =
      current.data.sourceDocument === "Rental Agreement" ||
      receipt.sourceDocument === "Rental Agreement";
    if (isRental && sourceChanged) {
      return new RuleError({
        message:
          "A rental receipt keeps its rental agreement. Create it from the agreement."
      });
    }

    const rebuild =
      !isRental &&
      (sourceChanged || current.data.locationId !== receipt.locationId);
    // A rebuild replaces the lines: on a posted receipt, the posted ones.
    if (rebuild && current.data.status !== "Draft") {
      return new RuleError({
        message:
          "Only a Draft receipt can change its source document or location"
      });
    }
    if (rebuild) {
      const invoiced = await service.invoicedReceiptRefusal(
        ctx.asSystem.pg,
        ctx.company.id,
        id
      );
      if (invoiced) return new RuleError({ message: invoiced });
    }
    if (!rebuild) {
      const updated = await service.upsertReceipt(ctx.asCaller.supabase, {
        id,
        ...receipt,
        updatedBy: ctx.auditUserId
      });
      if (updated.error) {
        return new InternalError({
          message: "Failed to update receipt",
          cause: updated.error
        });
      }
      return { id };
    }

    if (receipt.sourceDocument === "Purchase Order") {
      const refused = await purchaseOrderFundsGate(
        ctx,
        receipt.sourceDocumentId,
        { intent: "receive" }
      );
      if (refused) return refused;
    }

    const created = await (() => {
      switch (receipt.sourceDocument) {
        case "Purchase Order":
          return invokeCreate(ctx, {
            type: "receiptFromPurchaseOrder",
            locationId: receipt.locationId,
            purchaseOrderId: receipt.sourceDocumentId,
            receiptId: id
          });
        case "Sales Return Order":
          return invokeCreate(ctx, {
            type: "receiptFromSalesReturnOrder",
            locationId: receipt.locationId,
            salesReturnOrderId: receipt.sourceDocumentId,
            receiptId: id
          });
        case "Inbound Transfer":
          return invokeCreate(ctx, {
            type: "receiptFromInboundTransfer",
            warehouseTransferId: receipt.sourceDocumentId,
            receiptId: id
          });
        default:
          return null;
      }
    })();
    if (!created) {
      return new ValidationError({ message: "Unsupported source document" });
    }
    if (created.error || !created.data) {
      return refusal(created.error?.category ?? "internal", {
        message: "Failed to create receipt",
        cause: created.error
      });
    }
    return { id };
  }
});

/**
 * Post a receipt.
 *
 * @remarks
 * In order:
 *   1. A Posted or Voided receipt is refused (`conflict`): posting it again
 *      would duplicate its ledger entries, cost layers and journal lines.
 *   2. A purchase order receipt refuses a line that needs inspection unless
 *      it is in a storage unit at the receipt's location, and that location
 *      has an inspection storage unit.
 *   3. Storage rules run on the `receipt` and `place` surfaces (and
 *      `warehouseTransfer` for an inbound transfer), and a purchase order
 *      receipt is checked for over-receipt against the live order lines. A
 *      blocking rule returns its `violations` and `ruleNames` and changes
 *      nothing, with an `acknowledgement`. Send `acknowledged: true` with
 *      that `acknowledgement` to post past the warnings. Without it, or with
 *      one given for a different draft or different warnings, the current
 *      warnings come back with a new one; one sent when the draft no longer
 *      raises a warning is refused (`conflict`).
 *   4. The receipt is set Pending (only from Draft or Pending: `conflict`
 *      otherwise), and only while the receipt, its lines and the order
 *      lines are as the checks read them (`conflict` when they changed).
 *      A second post of the receipt takes it over from the first, which
 *      then refuses.
 *   5. The receipt is posted: ledger entries, cost layers, the journal and
 *      tracked entities. A line with no storage unit is refused
 *      when its item has an active default storage unit at the line's
 *      location. Non-Inventory items and lines that receive nothing are
 *      skipped. Serial units the received quantities do not cover
 *      are moved by none of it and taken off the receipt in the posting's
 *      transaction, so they are not made Available as phantom serials. The
 *      posting refuses when another post has claimed the receipt since, or
 *      an order line is no longer as the posting read it. A failed post sets
 *      the receipt back to Draft, unless another post claimed it since, and
 *      keeps them. The receipt a purchase invoice left in Draft brings its
 *      units into stock and moves their cost from work in process to
 *      inventory; it must receive exactly what the invoice bills.
 *   6. Supplier lead times are refreshed when the company setting is on,
 *      labels print when the receiving printer auto-prints, and the
 *      receipt-posted workflow moment is raised.
 *
 * `postingDate` dates a rental return; every other receipt posts today.
 *
 * @mcp
 */
export const postReceipt = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    acknowledged: z.boolean().default(false),
    acknowledgement: z.string().optional(),
    postingDate: z.string().optional()
  }),
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { receiptId, acknowledged, acknowledgement, postingDate }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    // As the system: a user with `inventory` rights may not see the items,
    // bins or purchase order lines the checks read.
    const serviceRole = ctx.asSystem.supabase;

    // Every line: an API read stops at its row cap, and the claim below
    // compares against what this read.
    const postingState = await Result.tryPromise({
      try: () =>
        service.readReceiptPostingState(ctx.asSystem.pg, {
          companyId,
          receiptId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to post receipt", cause })
    });
    if (postingState.isErr()) return postingState.error;
    const checked = postingState.value;
    if (!checked) return new NotFoundError({ message: RECEIPT_NOT_FOUND });
    const { receipt, lines } = checked;
    if (receipt.status === "Posted") {
      return new ConflictError({
        message: "This receipt has already been posted"
      });
    }
    if (receipt.status === "Voided") {
      return new ConflictError({ message: "This receipt has been voided" });
    }

    if (receipt.sourceDocument === "Purchase Order") {
      const unapproved = await purchaseOrderFundsGate(
        ctx,
        receipt.sourceDocumentId,
        { intent: "receive" }
      );
      if (unapproved) return unapproved;

      // Before the storage rules: a warning acknowledged for a post the
      // inspection hold then refuses would be asked for nothing.
      const refused = await service.refuseUnheldInspectedReceiptLines(ctx, {
        purchaseOrderId: receipt.sourceDocumentId,
        locationId: receipt.locationId,
        lines
      });
      if (refused) return new RuleError({ message: refused });
    }

    // The posting refuses it too; here it comes before any warning to acknowledge.
    const missingBin = await Result.tryPromise({
      try: () =>
        service.refuseReceiptLinesWithoutDefaultBin(
          ctx.asSystem.pg,
          companyId,
          lines.map((line) => ({
            ...line,
            locationId: line.locationId ?? receipt.locationId
          }))
        ),
      catch: (cause) =>
        new InternalError({
          message: "Failed to read the items' default storage units",
          cause
        })
    });
    if (missingBin.isErr()) return missingBin.error;
    if (missingBin.value) return new RuleError({ message: missingBin.value });

    const isTransfer = receipt.sourceDocument === "Inbound Transfer";
    const ruleLines = lines.map((line) => ({
      lineId: line.id,
      itemId: line.itemId,
      storageUnitId: line.storageUnitId,
      quantity: Number(line.receivedQuantity ?? 0),
      locationId: line.locationId
    }));
    // The transfer surface rides with both passes: the post completes the
    // parent transfer. Dedupe collapses the overlap.
    const rules = await service.storageRuleViolations(
      ctx,
      isTransfer
        ? ["receipt", "warehouseTransfer", "place", "warehouseTransfer"]
        : ["receipt", "place"],
      ruleLines
    );

    // Over-receipt is checked against the live purchase order lines, not the
    // receipt's snapshot, so concurrent receipts are counted.
    if (receipt.sourceDocument === "Purchase Order") {
      const overReceipt = getOverReceiptViolations(
        lines,
        checked.purchaseOrderLines
      );
      rules.violations.push(...overReceipt.violations);
      Object.assign(rules.ruleNames, overReceipt.ruleNames);
    }

    // A warning is accepted only with the `acknowledgement` it came with:
    // `acknowledged` alone, or with the value of an earlier draft (a
    // quantity raised since the warning was shown), asks again. A value
    // sent when the draft no longer raises a warning was given for a draft
    // that changed, and is refused rather than posted unseen.
    const violations = dedupeViolations(rules.violations);
    const current =
      violations.length > 0
        ? service.receiptPostingAcknowledgement(checked, violations)
        : undefined;
    if (acknowledgement !== undefined && current === undefined) {
      return new ConflictError({ message: RECEIPT_CHANGED_WHILE_POSTING });
    }
    const acknowledgedCurrent =
      acknowledged &&
      acknowledgement !== undefined &&
      acknowledgement === current;
    if (violations.length > 0 && isBlocked(violations, acknowledgedCurrent)) {
      return {
        violations,
        ruleNames: rules.ruleNames,
        acknowledgement: current
      } satisfies service.ReceiptPostBlocked;
    }

    // The checks above read the draft without a lock. The claim takes the
    // receipt, holds off the draft writes that hold it and refuses when what
    // the checks decided on (and any warning acknowledged for it) has
    // changed since. Conditional on a postable status, so a concurrent void
    // or post is not flipped back to Pending, and nothing below touches a
    // posted receipt.
    const claimed = await Result.tryPromise({
      try: () =>
        service.claimReceiptForPosting(ctx.asSystem.pg, {
          companyId,
          receiptId,
          userId,
          checked
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to post receipt", cause })
    });
    if (claimed.isErr()) return claimed.error;
    const claim: service.ReceiptPostingClaim = claimed.value;
    if (!claim.claimed) {
      switch (claim.reason) {
        case "notFound":
          return new NotFoundError({ message: RECEIPT_NOT_FOUND });
        case "status":
          return new ConflictError({
            message: receiptStatus.refusal(claim.status, "Pending")
          });
        case "changed":
          return new ConflictError({
            message: RECEIPT_CHANGED_WHILE_POSTING
          });
        case "missingSerials":
          return new RuleError({ message: "Serial numbers are missing" });
      }
    }

    // Only while this post's claim is the receipt's: a concurrent post that
    // won must stay Posted, and one that claimed it since keeps it Pending.
    const backToDraft = () =>
      service.releaseReceiptClaim(ctx.asSystem.pg, {
        companyId,
        receiptId,
        userId,
        claim: claim.claim
      });

    let failure: ServiceError | null = null;
    const posting = await Result.tryPromise({
      try: async () => {
        const posted = await invokePosting(
          ctx,
          "post-receipt",
          {
            receiptId,
            postingDate,
            checkedPurchaseOrderLines: checked.purchaseOrderLines.map(
              (line) => ({
                id: line.id,
                purchaseQuantity: line.purchaseQuantity,
                quantityReceived: line.quantityReceived
              })
            ),
            surplusSerialIds: claim.surplusIds,
            claim: claim.claim
          },
          service.postReceipt
        );
        if (posted.error) {
          await backToDraft();
          // Below 500 the posting refused the receipt, in words for the person.
          return posted.error.status < 500
            ? posted.error
            : new InternalError({
                message: "Failed to post receipt",
                cause: posted.error
              });
        }
        return null;
      },
      catch: (error) => error
    });
    if (posting.isErr()) {
      await backToDraft();
      failure = new InternalError({
        message: "Failed to post receipt",
        cause: posting.error
      });
    } else if (posting.value) {
      return posting.value;
    }

    if (!failure) {
      const settings = await serviceRole
        .from("companySettings")
        .select("updateLeadTimesOnReceipt")
        .eq("id", companyId)
        .single();
      if (
        settings.data?.updateLeadTimesOnReceipt &&
        receipt.sourceDocument === "Purchase Order" &&
        receipt.sourceDocumentId
      ) {
        // System: the poster needs no purchasing rights to refresh lead times.
        const leadTimes = await invokePosting(
          ctx,
          "update-purchased-prices",
          {
            source: "purchaseOrder",
            purchaseOrderId: receipt.sourceDocumentId,
            updatePrices: false,
            updateLeadTimes: true
          },
          updatePurchasedPrices
        );
        if (leadTimes.error) {
          logger.error("Failed to update lead time on receipt posting", {
            error: leadTimes.error
          });
        }
      }

      await service.autoPrint(ctx, {
        sourceDocument: "Receipt",
        sourceDocumentId: receiptId,
        locationId: receipt.locationId,
        context: "receiving"
      });
    }

    // Raised after a rollback to Draft too: when workflows fire is its own
    // decision (#1294), unchanged here.
    await raiseMoment("inventory.receiptPosted", {
      outputs: { receipt: { id: receiptId }, postedBy: { id: userId } },
      companyId,
      actorId: userId
    });

    if (failure) return failure;
    trackWorkEvent("receipt_posted", {
      companyId,
      userId,
      receiptId,
      sourceDocument: receipt.sourceDocument ?? null
    });
    return { posted: true as const };
  }
});

/**
 * Void a posted receipt.
 *
 * @remarks
 * Reverses its inventory adjustments and journal entries, restores its
 * tracked entities and the purchase order quantities. Only a Posted receipt
 * can be voided, and not one a purchase invoice created: void the invoice
 * instead.
 *
 * @mcp destructive
 */
export const voidReceipt = defineServiceFn({
  input: z.object({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { receiptId }) {
    const receipt = await ctx.asCaller.supabase
      .from("receipt")
      .select("status, invoiced")
      .eq("id", receiptId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (receipt.error) {
      return new InternalError({
        message: "Failed to void receipt",
        cause: receipt.error
      });
    }
    if (!receipt.data)
      return new NotFoundError({ message: "Receipt not found" });
    if (receipt.data.status !== "Posted") {
      return new RuleError({ message: "Can only void posted receipts" });
    }
    if (receipt.data.invoiced) {
      return new RuleError({
        message:
          "Cannot void a receipt created by a purchase invoice. Void the invoice instead."
      });
    }

    const voided = await invokePosting(
      ctx,
      "post-receipt",
      {
        type: "void",
        receiptId
      },
      service.postReceipt
    );
    if (voided.error) {
      // Below 500 the posting refused the void, in words for the person.
      return voided.error.status < 500
        ? voided.error
        : new InternalError({
            message: "Failed to void receipt",
            cause: voided.error
          });
    }
    return { receiptId };
  }
});

/**
 * Split a receipt line in two.
 *
 * @remarks
 * Moves `quantity` of the line onto a new line of the same receipt, so the
 * two can go to different storage units or carry different tracking.
 *
 * @mcp
 */
export const splitReceiptLine = defineServiceFn({
  input: z.object({
    receiptId: z.string().min(1),
    receiptLineId: z.string().min(1),
    locationId: z.string().min(1),
    quantity: z.number()
  }),
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { receiptId, receiptLineId, locationId, quantity }) {
    const line = await ctx.asCaller.supabase
      .from("receiptLine")
      .select("id, receipt!receiptLine_receiptId_fkey(status)")
      .eq("id", receiptLineId)
      .eq("receiptId", receiptId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to split line",
        cause: line.error
      });
    }
    if (!line.data?.receipt) {
      return new NotFoundError({
        message: "The receipt line could not be found"
      });
    }
    if (line.data.receipt.status !== "Draft") {
      return new RuleError({ message: RECEIPT_LOCKED });
    }

    const split = await invokeCreate(ctx, {
      type: "receiptLineSplit",
      locationId,
      receiptId,
      receiptLineId,
      quantity
    });
    if (split.error) {
      return refusal(split.error.category, {
        message: "Failed to split line",
        cause: split.error
      });
    }
    return { receiptLineId };
  }
});

/**
 * Set one field on receipt lines.
 *
 * @remarks
 * `storageUnitId` or `receivedQuantity`, on every line in `ids`. An empty
 * value clears the field. A negative received quantity is refused on a line
 * that needs inspection, unless it is a return line (a negative order
 * quantity). Storage rules run when the receipt is posted, not here.
 *
 * @mcp
 */
export const updateReceiptLines = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum(["storageUnitId", "receivedQuantity"]),
    value: z.string().nullable()
  }),
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { ids, field, value }) {
    const lines = await ctx.asCaller.supabase
      .from("receiptLine")
      .select(
        "id, receiptId, orderQuantity, requiresInspection, receipt!receiptLine_receiptId_fkey(status)"
      )
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (lines.error) {
      return new InternalError({
        message: "Failed to load receipt lines",
        cause: lines.error
      });
    }
    if (lines.data.length !== new Set(ids).size) {
      return new NotFoundError({
        message: "The receipt line could not be found"
      });
    }
    if (lines.data.some((line) => line.receipt?.status !== "Draft")) {
      return new RuleError({ message: RECEIPT_LOCKED });
    }
    const receiptIds = [...new Set(lines.data.map((line) => line.receiptId))];
    // Each edit holds its receipts Draft (FOR SHARE) while it writes. A post
    // claims the receipt FOR UPDATE and reads the lines again under it, so an
    // edit either commits before that read or finds the receipt no longer
    // Draft (`claimReceiptForPosting`).
    const holdDraft = async (trx: typeof ctx.asSystem.pg) => {
      const draft = await trx
        .selectFrom("receipt")
        .select("id")
        .where("id", "in", receiptIds)
        .where("companyId", "=", ctx.company.id)
        .where("status", "=", "Draft")
        .forShare()
        .execute();
      return draft.length === receiptIds.length;
    };

    if (field === "receivedQuantity") {
      const receivedQuantity = Number(value || 0);
      if (!Number.isFinite(receivedQuantity)) {
        return new ValidationError({
          message: "Received quantity must be a number"
        });
      }
      if (
        receivedQuantity < 0 &&
        lines.data.some(
          (line) =>
            line.requiresInspection && Number(line.orderQuantity ?? 0) >= 0
        )
      ) {
        return new ValidationError({
          message: "Received quantity cannot be negative"
        });
      }
      // Drop serials beyond the new quantity in the same transaction.
      const updatedLines = await Result.tryPromise({
        try: () =>
          ctx.asSystem.pg.transaction().execute(async (trx) => {
            if (!(await holdDraft(trx))) return false;
            const updated = await trx
              .updateTable("receiptLine")
              .set({
                receivedQuantity,
                updatedBy: ctx.auditUserId,
                updatedAt: datetime.timestamp()
              })
              .where("id", "in", ids)
              .where("companyId", "=", ctx.company.id)
              .returning([
                "id",
                "receiptId",
                "receivedQuantity",
                "requiresSerialTracking",
                "requiresBatchTracking"
              ])
              .execute();
            if (updated.length === 0) return true;

            const receipts = await trx
              .selectFrom("receipt")
              .select(["id", "sourceDocument"])
              .where("id", "in", [...new Set(updated.map((l) => l.receiptId))])
              .where("companyId", "=", ctx.company.id)
              .where("status", "=", "Draft")
              .execute();
            for (const receipt of receipts) {
              const lines = updated.filter((l) => l.receiptId === receipt.id);
              await service.reconcileReceiptSerialsInTransaction(trx, {
                receiptId: receipt.id,
                companyId: ctx.company.id,
                isSalesReturn: receipt.sourceDocument === "Sales Return Order",
                lines
              });
              await syncReceiptBatchQuantities(trx, {
                receiptId: receipt.id,
                companyId: ctx.company.id,
                lines: lines.flatMap((l) =>
                  l.requiresBatchTracking
                    ? [{ id: l.id, receivedQuantity: l.receivedQuantity }]
                    : []
                )
              });
            }
            return true;
          }),
        catch: (cause) =>
          new InternalError({
            message: "Failed to update receipt lines",
            cause
          })
      });
      if (updatedLines.isErr()) return updatedLines.error;
      if (!updatedLines.value) {
        return new RuleError({ message: RECEIPT_LOCKED });
      }
      return { ids };
    }

    const storageUnitId = value || null;
    if (storageUnitId) {
      const [unit, lines] = await Promise.all([
        ctx.asSystem.pg
          .selectFrom("storageUnit")
          .select(["locationId"])
          .where("id", "=", storageUnitId)
          .where("companyId", "=", ctx.company.id)
          .executeTakeFirst(),
        ctx.asSystem.pg
          .selectFrom("receiptLine as rl")
          .innerJoin("receipt as r", (join) =>
            join
              .onRef("r.id", "=", "rl.receiptId")
              .onRef("r.companyId", "=", "rl.companyId")
          )
          .select(["rl.locationId", "r.locationId as receiptLocationId"])
          .where("rl.id", "in", ids)
          .where("rl.companyId", "=", ctx.company.id)
          .execute()
      ]);
      if (!unit) {
        return new NotFoundError({
          message: "The storage unit could not be found"
        });
      }
      if (
        lines.some(
          (line) =>
            (line.locationId ?? line.receiptLocationId) !== unit.locationId
        )
      ) {
        return new ValidationError({
          message: "Choose a storage unit at the receipt's location"
        });
      }
    }

    const stored = await Result.tryPromise({
      try: () =>
        ctx.asSystem.pg.transaction().execute(async (trx) => {
          if (!(await holdDraft(trx))) return false;
          await trx
            .updateTable("receiptLine")
            .set({
              storageUnitId,
              updatedBy: ctx.auditUserId,
              updatedAt: datetime.timestamp()
            })
            .where("id", "in", ids)
            .where("companyId", "=", ctx.company.id)
            .execute();
          return true;
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to update receipt lines",
          cause
        })
    });
    if (stored.isErr()) return stored.error;
    if (!stored.value) return new RuleError({ message: RECEIPT_LOCKED });
    return { ids };
  }
});

/**
 * Update one field of a fixed-asset line on a receipt.
 *
 * @remarks
 * `received`, `serialNumber`, `meter`, `notes`, `outOfService` (an empty
 * value returns the unit to service, any other text is the reason) or
 * `residualDestination`. A posted or voided receipt is a record: its lines no
 * longer change.
 *
 * @mcp
 */
export const updateReceiptFixedAssetLine = defineServiceFn({
  input: receiptFixedAssetLineUpdateValidator,
  permission: Permissions.Inventory.Receipts.Edit,

  async run(ctx, { id, ...change }) {
    const serviceRole = ctx.asSystem.supabase;
    const line = await serviceRole
      .from("receiptFixedAssetLine")
      .select("receipt!receiptFixedAssetLine_receiptId_fkey(status)")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error || !line.data?.receipt) {
      return new NotFoundError({
        message: "The receipt line could not be found"
      });
    }
    if (line.data.receipt.status !== "Draft") {
      return new RuleError({
        message: "A posted receipt can no longer be changed"
      });
    }

    const update = await requireAffected(
      serviceRole
        .from("receiptFixedAssetLine")
        .update({
          ...service.receiptFixedAssetLineChange(change),
          updatedBy: ctx.auditUserId
        })
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update the line",
        cause: update.error
      });
    }
    return { id };
  }
});
/**
 * Set the batch number of a batch-tracked receipt line.
 *
 * @remarks
 * Creates or updates the line's batch (On Hold until the receipt posts) with
 * the line's quantity, its properties and an optional `expirationDate` in
 * `properties`. `trackedEntityId` names the line's existing batch (another
 * entity is refused); without it the batch already tagged with the line is
 * updated, so renaming a batch number never orphans the old one. Only a
 * Draft receipt's batches change.
 *
 * @mcp
 */
export const setReceiptLineBatch = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    receiptLineId: z.string(),
    batchNumber: z.string(),
    quantity: z.number(),
    properties: z.record(z.string(), z.unknown()).default({}),
    trackedEntityId: z.string().optional()
  }),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, input) {
    const [line, receipt] = await Promise.all([
      service.receiptLineOf(ctx, input),
      ctx.asSystem.supabase
        .from("receipt")
        .select("status")
        .eq("id", input.receiptId)
        .eq("companyId", ctx.company.id)
        .maybeSingle()
    ]);
    if (line instanceof Error) return line;
    if (receipt.error) {
      return new InternalError({
        message: "Failed to load receipt",
        cause: receipt.error
      });
    }
    if (receipt.data?.status !== "Draft") {
      return new RuleError({ message: RECEIPT_LOCKED });
    }

    let trackedEntityId = input.trackedEntityId;
    if (trackedEntityId) {
      // The RPC rewrites this entity's quantity, status and attributes with
      // no ledger entry: it must be this line's own batch.
      const entity = await ctx.asSystem.supabase
        .from("trackedEntity")
        .select("id, attributes")
        .eq("id", trackedEntityId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (entity.error || !entity.data) {
        return new NotFoundError({
          message: "The tracked entity could not be found"
        });
      }
      const attributes = (entity.data.attributes ?? {}) as Record<
        string,
        unknown
      >;
      if (attributes["Receipt Line"] !== input.receiptLineId) {
        return new ValidationError({
          message: "The tracked entity is not this receipt line's batch"
        });
      }
    } else {
      const existing = await ctx.asCaller.supabase
        .from("trackedEntity")
        .select("id")
        .eq("attributes ->> Receipt Line", input.receiptLineId)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (existing.error) {
        return new InternalError({
          message: "Failed to query batch number",
          cause: existing.error
        });
      }
      trackedEntityId = existing.data?.id;
    }

    const updated = await ctx.asSystem.supabase.rpc(
      "update_receipt_line_batch_tracking",
      {
        p_tracked_entity_id: trackedEntityId,
        p_receipt_line_id: input.receiptLineId,
        p_receipt_id: input.receiptId,
        p_batch_number: input.batchNumber,
        p_quantity: input.quantity,
        p_properties: input.properties as NonNullable<Json>
      }
    );
    if (updated.error) {
      return new InternalError({
        message: "Failed to update tracking",
        cause: updated.error
      });
    }
    return { receiptLineId: input.receiptLineId };
  }
});

/**
 * Set one serial number of a serial-tracked receipt line.
 *
 * @remarks
 * `index` is the unit's position on the line, from 0. An empty serial number
 * clears the position. A serial number the line's item already uses at another
 * position, or that belongs to an existing unit with stock movements, is
 * refused and the position is cleared. `properties` are the line's batch
 * properties, keyed by `batchProperty` id; without them the unit keeps the
 * properties it (or another unit on the line) already has.
 *
 * Each serial keeps its own expiration date. With `expiryDateScope: "unit"`,
 * `expiryDate` (YYYY-MM-DD) is this serial's date. Without `expiryDate` an
 * existing serial keeps its date. An `expiryDate` without the scope is taken
 * as one date for the whole line: it is refused for a serial whose own date
 * differs while the line's serials carry different dates.
 *
 * @mcp
 */
export const setReceiptLineSerial = defineServiceFn({
  input: z
    .object({
      receiptId: z.string(),
      receiptLineId: z.string(),
      serialNumber: z.string(),
      index: z.number().int().min(0),
      expiryDate: z.string().optional(),
      expiryDateScope: z.literal("unit").optional(),
      properties: z.record(z.string(), z.unknown()).optional()
    })
    .refine(
      (input) =>
        input.expiryDateScope !== "unit" ||
        !input.expiryDate ||
        utils.isCalendarDate(input.expiryDate),
      {
        message: "Expiration date must be a date written YYYY-MM-DD",
        path: ["expiryDate"]
      }
    ),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, input) {
    const line = await service.receiptLineOf(ctx, input);
    if (line instanceof Error) return line;

    const box = {
      companyId: ctx.company.id,
      receiptLineId: input.receiptLineId,
      index: input.index
    };
    const saving = await Result.tryPromise({
      try: () =>
        service.saveReceiptSerialBox(ctx.asSystem.pg, {
          ...box,
          receiptId: input.receiptId,
          itemId: line.itemId ?? "",
          serialNumber: input.serialNumber.trim(),
          expiryDate: input.expiryDate,
          expiryDateScope: input.expiryDateScope,
          properties: input.properties
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to update tracking", cause })
    });
    if (saving.isErr()) return saving.error;
    const saved: service.ReceiptSerialBoxResult = saving.value;

    if (!saved.ok) {
      switch (saved.reason) {
        case "notFound":
          return new NotFoundError({ message: RECEIPT_NOT_FOUND });
        case "locked":
          return new RuleError({ message: RECEIPT_LOCKED });
        case "unit":
          return new ConflictError({
            message: "Serial number already belongs to an existing unit"
          });
        case "box":
          return new ConflictError({
            message:
              "Serial number is already used for a different item or position"
          });
        // The save emptied the box in its own transaction.
        case "failed":
          return classify(saved.error)?.kind === "duplicate"
            ? new ConflictError({
                message: "Serial number already exists for this item"
              })
            : new InternalError({
                message: "Failed to update tracking",
                cause: saved.error
              });

        case "staleDate":
          return new ConflictError({
            message:
              "The serials on this line have different expiration dates. Reload the page to see each serial's date."
          });
      }
    }
    return { receiptLineId: input.receiptLineId, index: input.index };
  }
});

// A receipt serial import waits this long for another writer of the receipt,
// its order lines or its serials, then asks the receiver to try again.
const RECEIPT_SERIAL_IMPORT_LOCK_TIMEOUT = "10s";
const RECEIPT_IMPORT_BUSY = "The receipt is busy. Try again.";
const RECEIPT_IMPORT_UNVERIFIED =
  "The reviewed import could not be verified. Preview the file again.";

/**
 * Preview supplier serial numbers from an uploaded CSV onto a Draft
 * purchase order receipt.
 *
 * @remarks
 * Internal to the receipt's import screen. `filePath` is the upload in the
 * company's import folder; `mapping` names the header of each column. Reads
 * the receipt, its purchase order and the serials named, writes nothing, and
 * returns every row problem it can find (`invalid`) or the proposed
 * quantities and units with a confirmation for `applyReceiptSerialImport`
 * (`ready`).
 */
export const previewReceiptSerialImport = defineServiceFn({
  input: previewReceiptSerialImportValidator,
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, input) {
    const started = performance.now();
    const receipt = await service.receiptOpenForImport(ctx, input.receiptId);
    if (isServiceError(receipt)) return receipt;
    const loaded = await service.loadReceiptSerialImport(ctx, input);
    if (isServiceError(loaded)) return loaded;

    const stateRead = await Result.tryPromise({
      try: () =>
        service.readReceiptSerialImportState(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          receiptId: input.receiptId,
          rows: loaded.file.rows
        }),
      catch: (error) => error
    });
    if (stateRead.isErr()) {
      return new InternalError({
        message: "Failed to preview the import",
        cause: service.importFailureCause(stateRead.error)
      });
    }
    const state: ReceiptSerialImportState | null = stateRead.value;
    if (!state) return new NotFoundError({ message: RECEIPT_NOT_FOUND });
    const plan = planReceiptSerialImport(loaded.file, state);
    const preview = service.receiptSerialImportPreview(ctx, {
      secret: SESSION_SECRET ?? "",
      receiptId: input.receiptId,
      filePath: input.filePath,
      mapping: input.mapping,
      digest: loaded.digest,
      file: loaded.file,
      state,
      plan
    });
    logger.info("Previewed a receipt serial import", {
      receiptId: input.receiptId,
      outcome: preview.status,
      rows: loaded.file.rowCount,
      issues: plan.issues.length,
      staged: plan.units.length,
      elapsedMs: round(performance.now() - started)
    });
    return preview;
  }
});

/**
 * Apply a previewed serial import to a Draft purchase order receipt.
 *
 * @remarks
 * Internal to the receipt's import screen. Takes the preview's input and its
 * `confirmation`. Under the receipt's lock it plans the file again: when the
 * file, mapping and draft are as previewed it writes the reviewed serials and
 * quantities together (`applied`); when the draft already holds exactly that
 * result it writes nothing (`unchanged`); otherwise it writes nothing and
 * returns the new preview (`stale`). Needs Edit on receipts when the import
 * changes a received quantity.
 */
export const applyReceiptSerialImport = defineServiceFn({
  input: applyReceiptSerialImportValidator,
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, input) {
    const started = performance.now();
    const confirmation = service.readReceiptSerialImportConfirmation(
      SESSION_SECRET ?? "",
      input.confirmation
    );
    if (
      !confirmation ||
      confirmation.companyId !== ctx.company.id ||
      confirmation.receiptId !== input.receiptId ||
      confirmation.userId !== ctx.auditUserId
    ) {
      return new ValidationError({ message: RECEIPT_IMPORT_UNVERIFIED });
    }
    const receipt = await service.receiptOpenForImport(ctx, input.receiptId);
    if (isServiceError(receipt)) return receipt;
    const loaded = await service.loadReceiptSerialImport(ctx, input);
    if (isServiceError(loaded)) return loaded;

    const lacksEdit = ctx.lacks(Permissions.Inventory.Receipts.Edit);
    const sameUpload =
      confirmation.path === input.filePath &&
      confirmation.file === loaded.digest &&
      JSON.stringify(confirmation.mapping) ===
        JSON.stringify(service.receiptSerialImportMappingKey(input.mapping));
    let verdict = "stale" as "write" | "replay" | "stale" | "forbidden";
    const newUnitId = (unit: ReceiptSerialImportWrite) =>
      service.receiptSerialImportUnitId(confirmation.nonce, unit);

    const staging = await Result.tryPromise({
      try: () =>
        service.stageReceiptSerialImport(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          receiptId: input.receiptId,
          userId: ctx.auditUserId,
          rows: loaded.file.rows,
          lockTimeout: RECEIPT_SERIAL_IMPORT_LOCK_TIMEOUT,
          plan: (state) => planReceiptSerialImport(loaded.file, state),
          newUnitId,
          decide: (state, plan) => {
            if (!sameUpload) return false;
            const asPreviewed =
              confirmation.before ===
                service.sha256Hex(receiptSerialImportStateKey(state)) &&
              confirmation.result ===
                service.sha256Hex(
                  receiptSerialImportResultKey(state, plan, newUnitId)
                );
            const alreadyThere =
              plan.units.length === 0 &&
              confirmation.result ===
                service.sha256Hex(receiptSerialImportResultKey(state));
            if (!asPreviewed && !alreadyThere) return false;
            // The original change's permission holds for its replay too.
            if (
              (plan.changesQuantity || confirmation.changesQuantity) &&
              lacksEdit
            ) {
              verdict = "forbidden";
              return false;
            }
            verdict = asPreviewed && plan.units.length > 0 ? "write" : "replay";
            return verdict === "write";
          }
        }),
      catch: (error) => error
    });
    if (staging.isErr()) {
      if (service.isLockTimeout(staging.error))
        return new ConflictError({ message: RECEIPT_IMPORT_BUSY });
      return new InternalError({
        message: "Failed to apply the import",
        cause: service.importFailureCause(staging.error)
      });
    }
    const staged: service.ReceiptSerialImportStage = staging.value;

    switch (staged.outcome) {
      case "notFound":
        return new NotFoundError({ message: RECEIPT_NOT_FOUND });
      case "locked":
        return new RuleError({ message: RECEIPT_LOCKED });
      case "notPurchaseOrder":
        return new RuleError({
          message: service.RECEIPT_IMPORT_NOT_PURCHASE_ORDER
        });
    }
    if (verdict === "forbidden" && lacksEdit) return lacksEdit;

    const { state, plan } = staged;
    const lines = plan.lines.flatMap((line) =>
      line.splits.map((split) => ({
        receiptLineId: split.receiptLineId,
        receivedQuantity: split.proposedQuantity
      }))
    );
    let result: ReceiptSerialImportApplied;
    if (verdict === "write" && staged.wrote) {
      result = {
        status: "applied",
        receiptId: input.receiptId,
        staged: plan.units.length,
        lines
      };
    } else if (verdict === "replay") {
      result = { status: "unchanged", receiptId: input.receiptId, lines };
    } else {
      result = {
        status: "stale",
        preview: service.receiptSerialImportPreview(ctx, {
          secret: SESSION_SECRET ?? "",
          receiptId: input.receiptId,
          filePath: input.filePath,
          mapping: input.mapping,
          digest: loaded.digest,
          file: loaded.file,
          state,
          plan
        })
      };
    }
    logger.info("Applied a receipt serial import", {
      receiptId: input.receiptId,
      outcome: result.status,
      rows: loaded.file.rowCount,
      staged: result.status === "applied" ? result.staged : 0,
      elapsedMs: round(performance.now() - started)
    });
    return result;
  }
});

/**
 * Set the batch properties of every serial on a serial-tracked receipt line.
 *
 * @remarks
 * `properties` is keyed by `batchProperty` id; keys that are not one of the
 * item's batch properties are ignored. Every unit on the line takes the same
 * values, and a serial entered later copies them from a unit already on the
 * line. The values are stored on the units, so the line must be
 * serial-tracked and have at least one serial number entered. Only a Draft
 * receipt's serials change.
 *
 * @mcp
 */
export const setReceiptLineSerialProperties = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    receiptLineId: z.string(),
    properties: z.record(z.string(), z.unknown())
  }),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, input) {
    const line = await service.receiptLineOf(ctx, input);
    if (line instanceof Error) return line;

    const saving = await Result.tryPromise({
      try: () =>
        service.saveReceiptSerialProperties(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          receiptId: input.receiptId,
          receiptLineId: input.receiptLineId,
          itemId: line.itemId ?? "",
          properties: input.properties
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to update tracking", cause })
    });
    if (saving.isErr()) return saving.error;
    const saved = saving.value;
    if (!saved.ok) {
      switch (saved.reason) {
        case "notFound":
          return new NotFoundError({ message: RECEIPT_NOT_FOUND });
        case "locked":
          return new RuleError({ message: RECEIPT_LOCKED });
        case "notSerial":
          return new RuleError({
            message:
              "Serial properties can only be set on a serial-tracked line"
          });
        case "noUnits":
          return new RuleError({
            message:
              "Enter a serial number first. The properties are saved on the line's serials."
          });
      }
    }
    return { receiptLineId: input.receiptLineId };
  }
});
/**
 * Assign a returned tracked entity to a sales-return receipt line.
 *
 * @remarks
 * Re-tags the EXISTING entity a customer sent back with this receipt line,
 * instead of creating a new serial or batch; posting reactivates it On Hold.
 * The entity must be Consumed, the return line's item, and have left on a
 * posted shipment to the return's customer. One that another Draft
 * sales-return receipt has claimed is refused. Whatever entity held the slot
 * (`index` for a serial, the line for a batch) is cleared first.
 *
 * @mcp
 */
export const assignReceiptReturnEntity = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    receiptLineId: z.string(),
    trackedEntityId: z.string(),
    index: z.number().int().min(0).optional()
  }),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, { receiptId, receiptLineId, trackedEntityId, index }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const [returnLine, entity, receipt] = await Promise.all([
      service.returnReceiptLineOf(ctx, { receiptId, receiptLineId }),
      client
        .from("trackedEntity")
        .select("id, status, attributes, itemId")
        .eq("id", trackedEntityId)
        .eq("companyId", companyId)
        .maybeSingle(),
      client
        .from("receipt")
        .select("status")
        .eq("id", receiptId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    if (returnLine instanceof Error) return returnLine;
    if (receipt.data?.status !== "Draft") {
      return new RuleError({ message: RECEIPT_LOCKED });
    }
    if (!entity.data) {
      return new ValidationError({ message: "Tracked entity not found" });
    }
    if (entity.data.status !== "Consumed") {
      return new RuleError({
        message: "Only shipped (consumed) entities can be returned"
      });
    }

    // "Which serial is it" lives on the receipt: the return order does not
    // pre-pick serials. The proof is provenance: the return line's item, and
    // left on a posted shipment to this return's customer.
    const orderLine = await client
      .from("salesReturnOrderLine")
      .select("itemId, salesReturnOrderId")
      .eq("id", returnLine.returnLineId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (
      !orderLine.data ||
      orderLine.data.salesReturnOrderId !== returnLine.returnOrderId
    ) {
      return new ValidationError({
        message: "Return line does not belong to this receipt's return order"
      });
    }
    if (entity.data.itemId !== orderLine.data.itemId) {
      return new ValidationError({
        message: "Entity is a different item than this return line"
      });
    }

    const attributes = (entity.data.attributes ?? {}) as Record<
      string,
      unknown
    >;
    const returnOrder = await client
      .from("salesReturnOrder")
      .select("customerId")
      .eq("id", orderLine.data.salesReturnOrderId)
      .eq("companyId", companyId)
      .maybeSingle();
    const shipmentId = attributes.Shipment;
    const shippedToCustomer =
      returnOrder.data?.customerId && typeof shipmentId === "string"
        ? await client
            .from("shipment")
            .select("id")
            .eq("id", shipmentId)
            .eq("companyId", companyId)
            .eq("customerId", returnOrder.data.customerId)
            .eq("status", "Posted")
            .maybeSingle()
        : { data: null };
    if (!shippedToCustomer.data) {
      return new RuleError({
        message: "Entity was not shipped to this customer"
      });
    }

    // Overwriting another OPEN return receipt's claim would strip a validated
    // assignment off it. A Consumed entity still carrying its original
    // purchase receipt's attributes is fine.
    const claimedLine = attributes["Receipt Line"];
    if (typeof claimedLine === "string" && claimedLine !== receiptLineId) {
      const otherLine = await client
        .from("receiptLine")
        .select("receiptId")
        .eq("id", claimedLine)
        .eq("companyId", companyId)
        .maybeSingle();
      const otherReceipt = otherLine.data?.receiptId
        ? await client
            .from("receipt")
            .select("id, receiptId, sourceDocument, status")
            .eq("id", otherLine.data.receiptId)
            .eq("companyId", companyId)
            .maybeSingle()
        : { data: null };
      if (
        otherReceipt.data &&
        otherReceipt.data.id !== receiptId &&
        otherReceipt.data.sourceDocument === "Sales Return Order" &&
        otherReceipt.data.status === "Draft"
      ) {
        return new ConflictError({
          message: `Entity is already assigned on receipt ${otherReceipt.data.receiptId}. Remove it there first.`
        });
      }
    }

    const serviceRole = ctx.asSystem.supabase;
    // Clear the slot on any other entity occupying it.
    const stale = await client
      .from("trackedEntity")
      .select("id, attributes")
      .eq("attributes ->> Receipt Line", receiptLineId)
      .eq("companyId", companyId)
      .neq("id", trackedEntityId);
    for (const staleEntity of stale.data ?? []) {
      const staleAttributes = (staleEntity.attributes ?? {}) as Record<
        string,
        unknown
      >;
      const staleIndex = staleAttributes["Receipt Line Index"];
      if (index != null && staleIndex !== index && staleIndex !== undefined) {
        continue;
      }
      await serviceRole
        .from("trackedEntity")
        .update({
          attributes: service.withoutReceiptTracking(
            staleAttributes
          ) as NonNullable<Json>
        })
        .eq("id", staleEntity.id)
        .eq("companyId", companyId);
    }

    const assigned = await requireAffected(
      serviceRole
        .from("trackedEntity")
        .update({
          attributes: {
            ...service.withoutReceiptTracking(attributes),
            Receipt: receiptId,
            "Receipt Line": receiptLineId,
            ...(index != null ? { "Receipt Line Index": index } : {})
          } as NonNullable<Json>
        })
        .eq("id", trackedEntityId)
        .eq("companyId", companyId)
        .select("id")
    );
    if (assigned.error) {
      return new InternalError({
        message: "Failed to update tracking",
        cause: assigned.error
      });
    }
    return { trackedEntityId };
  }
});

/**
 * Remove a returned tracked entity from a sales-return receipt line.
 *
 * @remarks
 * Clears the receipt tracking the entity carries, only when it points at
 * this receipt line: another receipt's assignment is refused.
 *
 * @mcp
 */
export const removeReceiptReturnEntity = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    receiptLineId: z.string(),
    trackedEntityId: z.string()
  }),
  permission: Permissions.Inventory.Receipts.Create,

  async run(ctx, { receiptId, receiptLineId, trackedEntityId }) {
    const [returnLine, entity, receipt] = await Promise.all([
      service.returnReceiptLineOf(ctx, { receiptId, receiptLineId }),
      ctx.asCaller.supabase
        .from("trackedEntity")
        .select("id, attributes")
        .eq("id", trackedEntityId)
        .eq("companyId", ctx.company.id)
        .maybeSingle(),
      ctx.asCaller.supabase
        .from("receipt")
        .select("status")
        .eq("id", receiptId)
        .eq("companyId", ctx.company.id)
        .maybeSingle()
    ]);
    if (returnLine instanceof Error) return returnLine;
    if (receipt.data?.status !== "Draft") {
      return new RuleError({ message: RECEIPT_LOCKED });
    }
    if (!entity.data) {
      return new ValidationError({ message: "Tracked entity not found" });
    }

    const attributes = (entity.data.attributes ?? {}) as Record<
      string,
      unknown
    >;
    if (attributes["Receipt Line"] !== receiptLineId) {
      return new RuleError({
        message: "Entity is not assigned to this receipt line"
      });
    }

    const cleared = await requireAffected(
      ctx.asSystem.supabase
        .from("trackedEntity")
        .update({
          attributes: service.withoutReceiptTracking(
            attributes
          ) as NonNullable<Json>
        })
        .eq("id", trackedEntityId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (cleared.error) {
      return new InternalError({
        message: "Failed to update tracking",
        cause: cleared.error
      });
    }
    return { trackedEntityId };
  }
});

// ---------------------------------------------------------------------------
// Shipments
// ---------------------------------------------------------------------------

const SHIPMENT_NOT_FOUND = "Shipment not found";
const SHIPMENT_LOCKED = "A posted shipment can no longer be changed";
const NO_DEFAULT_LOCATION =
  "Set a default location in your settings before creating a shipment";

type ExpiredEntityPolicy = "Warn" | "Block" | "BlockWithOverride";

/**
 * Create a shipment.
 *
 * @remarks
 * From its source document, with its lines: a sales order, a sales return
 * order, a purchase order, a purchase return order, an outbound warehouse
 * transfer or a rental agreement. With no source document it creates an
 * empty shipment. The location is the caller's default location, which a
 * purchase order shipment requires. A sales order shipment ships from the
 * order's location, or from the caller's default location when one of the
 * order's lines ships from there.
 *
 * A return order or rental agreement with a Draft shipment already returns
 * that shipment instead of a second one.
 *
 * A sales order line filled from a serial job whose finished units are not
 * yet in stock at the location is left off, and `warnings` says why; with
 * no line left the create is refused with that message.
 *
 * @mcp
 */
export const createShipment = defineServiceFn({
  input: z.object({
    sourceDocument: z.enum(shipmentSourceDocumentType).optional(),
    sourceDocumentId: z.string().default("")
  }),
  permission: Permissions.Inventory.Shipments.Create,

  async run(ctx, { sourceDocument, sourceDocumentId }) {
    let locationId = await service.defaultLocationOf(ctx);
    if (sourceDocument === "Sales Order") {
      const location = await service.salesOrderShipmentLocationOf(
        ctx,
        sourceDocumentId,
        locationId
      );
      if (location.error) {
        return new InternalError({
          message: "Failed to load the sales order's location",
          cause: location.error
        });
      }
      locationId = location.data ?? undefined;
    }

    if (
      !locationId &&
      (sourceDocument === "Sales Order" || sourceDocument === "Purchase Order")
    ) {
      return new RuleError({ message: NO_DEFAULT_LOCATION });
    }

    // One open draft per return order, agreement or contract: a second Ship
    // goes to the existing draft instead of stacking up duplicates.
    if (
      sourceDocument === "Sales Return Order" ||
      sourceDocument === "Purchase Return Order" ||
      sourceDocument === "Rental Agreement" ||
      sourceDocument === "Customer Contract"
    ) {
      const existing = await ctx.asCaller.supabase
        .from("shipment")
        .select("id")
        .eq("sourceDocument", sourceDocument)
        .eq("sourceDocumentId", sourceDocumentId)
        .eq("status", "Draft")
        .eq("companyId", ctx.company.id)
        .order("createdAt", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existing.error) {
        return new InternalError({
          message: "Failed to check for an existing shipment",
          cause: existing.error
        });
      }
      if (existing.data) return { id: existing.data.id };
    }

    const created = await (() => {
      switch (sourceDocument) {
        case "Sales Order":
          return invokeCreate(ctx, {
            type: "shipmentFromSalesOrder",
            locationId: locationId!,
            salesOrderId: sourceDocumentId,
            shipmentId: undefined
          });
        case "Sales Return Order":
          return invokeCreate(ctx, {
            type: "shipmentFromSalesReturnOrder",
            locationId,
            salesReturnOrderId: sourceDocumentId,
            shipmentId: undefined
          });
        case "Purchase Return Order":
          return invokeCreate(ctx, {
            type: "shipmentFromPurchaseReturnOrder",
            locationId,
            purchaseReturnOrderId: sourceDocumentId,
            shipmentId: undefined
          });
        case "Purchase Order":
          return invokeCreate(ctx, {
            type: "shipmentFromPurchaseOrder",
            locationId: locationId!,
            purchaseOrderId: sourceDocumentId,
            shipmentId: undefined
          });
        case "Outbound Transfer":
          return invokeCreate(ctx, {
            type: "shipmentFromWarehouseTransfer",
            warehouseTransferId: sourceDocumentId,
            shipmentId: undefined
          });
        case "Rental Agreement":
          return invokeCreate(ctx, {
            type: "shipmentFromRentalAgreement",
            rentalAgreementId: sourceDocumentId
          });
        case "Customer Contract":
          return invokeCreate(ctx, {
            type: "shipmentFromCustomerContract",
            customerContractId: sourceDocumentId
          });
        default:
          return invokeCreate(ctx, {
            type: "shipmentDefault",
            locationId
          });
      }
    })();
    if (created.error || !created.data) {
      return refusal(created.error?.category ?? "internal", {
        message: getErrorMessage(created.error, "Failed to create shipment"),
        cause: created.error
      });
    }
    const warnings: string[] =
      "warnings" in created.data && Array.isArray(created.data.warnings)
        ? created.data.warnings
        : [];
    return { id: created.data.id, warnings };
  }
});

/**
 * Update a shipment's details.
 *
 * @remarks
 * A changed source document or location rebuilds the shipment's lines from
 * the new source (a sales order, a sales return order, a purchase order, a
 * purchase return order or an outbound transfer), and is refused once the
 * shipment is not Draft. A rebuild names in `warnings` the serial job lines
 * it left off. Otherwise the fields are saved as sent. A rental shipment
 * keeps its rental agreement: changing it is refused.
 *
 * @mcp
 */
export const updateShipment = defineServiceFn({
  input: z.object({
    id: z.string(),
    shipmentId: z.string().min(1),
    locationId: z.string().optional(),
    sourceDocument: z.enum(shipmentSourceDocumentType).optional(),
    sourceDocumentId: z.string().min(1),
    trackingNumber: z.string().optional(),
    shippingMethodId: z.string().optional(),
    sourceDocumentReadableId: z.string().optional(),
    customerId: z.string().optional(),
    customFields: customFieldsInput
  }),
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { id, ...shipment }) {
    const current = await ctx.asCaller.supabase
      .from("shipment")
      .select("sourceDocument, sourceDocumentId, locationId, status")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to load shipment",
        cause: current.error
      });
    }
    if (!current.data)
      return new NotFoundError({ message: SHIPMENT_NOT_FOUND });

    const sourceChanged =
      current.data.sourceDocument !== shipment.sourceDocument ||
      current.data.sourceDocumentId !== shipment.sourceDocumentId;
    const isRental =
      current.data.sourceDocument === "Rental Agreement" ||
      shipment.sourceDocument === "Rental Agreement";
    const isContract =
      current.data.sourceDocument === "Customer Contract" ||
      shipment.sourceDocument === "Customer Contract";
    if (isContract && sourceChanged) {
      return new RuleError({
        message:
          "A contract delivery keeps its contract. Create it from the contract."
      });
    }
    if (isRental && sourceChanged) {
      return new RuleError({
        message:
          "A rental shipment keeps its rental agreement. Create it from the agreement."
      });
    }

    const rebuild =
      !isRental &&
      !isContract &&
      (sourceChanged || current.data.locationId !== shipment.locationId);
    // A rebuild replaces the lines: on a posted shipment, the posted ones.
    if (rebuild && current.data.status !== "Draft") {
      return new RuleError({
        message:
          "Only a Draft shipment can change its source document or location"
      });
    }
    if (!rebuild) {
      const updated = await service.upsertShipment(ctx.asCaller.supabase, {
        id,
        ...shipment,
        updatedBy: ctx.auditUserId
      });
      if (updated.error) {
        return new InternalError({
          message: "Failed to update shipment",
          cause: updated.error
        });
      }
      return { id, warnings: [] as string[] };
    }

    const { locationId, sourceDocumentId } = shipment;
    const created = await (() => {
      switch (shipment.sourceDocument) {
        case "Sales Order":
          return invokeCreate(ctx, {
            type: "shipmentFromSalesOrder",
            locationId: locationId as string,
            salesOrderId: sourceDocumentId,
            shipmentId: id
          });
        case "Sales Return Order":
          return invokeCreate(ctx, {
            type: "shipmentFromSalesReturnOrder",
            locationId,
            salesReturnOrderId: sourceDocumentId,
            shipmentId: id
          });
        case "Purchase Return Order":
          return invokeCreate(ctx, {
            type: "shipmentFromPurchaseReturnOrder",
            locationId,
            purchaseReturnOrderId: sourceDocumentId,
            shipmentId: id
          });
        case "Purchase Order":
          return invokeCreate(ctx, {
            type: "shipmentFromPurchaseOrder",
            locationId: locationId as string,
            purchaseOrderId: sourceDocumentId,
            shipmentId: id
          });
        case "Outbound Transfer":
          return invokeCreate(ctx, {
            type: "shipmentFromWarehouseTransfer",
            warehouseTransferId: sourceDocumentId,
            shipmentId: id
          });
        default:
          return null;
      }
    })();
    if (!created) {
      return new ValidationError({
        message: `Unsupported source document: ${shipment.sourceDocument}`
      });
    }
    if (created.error || !created.data) {
      return refusal(created.error?.category ?? "internal", {
        message: getErrorMessage(created.error, "Failed to create shipment"),
        cause: created.error
      });
    }
    const warnings: string[] =
      "warnings" in created.data && Array.isArray(created.data.warnings)
        ? created.data.warnings
        : [];
    return { id, warnings };
  }
});
/**
 * Post a shipment.
 *
 * @remarks
 * In order:
 *   1. Storage rules run on the `shipment` and `pick` surfaces (and
 *      `warehouseTransfer` for an outbound transfer), and a sales order
 *      shipment runs its order's sales rules on the lines shipped. An
 *      untracked line whose storage unit holds less than it ships adds a
 *      warning that names the storage units holding the item. A
 *      blocking rule returns its `violations` and `ruleNames` and changes
 *      nothing (a blocked sales rule is recorded on the order); send
 *      `acknowledged: true` to post past warnings.
 *   2. Expired batches on the shipment: the company's expired-entity policy
 *      refuses the post (`Block`, `BlockWithOverride`), or posts it with a
 *      `warning` (`Warn`). Expiry is judged on the shipping location's
 *      calendar. A serial line whose assigned serial numbers (in a status
 *      the shipment may ship) do not match its shipped quantity is refused;
 *      assign them, or change the quantity, first. A unit tagged to a line
 *      the shipment no longer has is not on it, and posting clears its tag.
 *   3. The shipment is set Pending (only from Draft or Pending: `conflict`
 *      otherwise).
 *   4. The shipment is posted: ledger entries, cost of goods, the journal and
 *      tracked entities. A failed post sets it back to Draft.
 *   5. A sales order shipment saves its packing slip, dated, on the order's
 *      opportunity. Labels print when the shipping printer auto-prints (and
 *      for batches the post split), acknowledged sales rules are recorded on
 *      the order, and the shipment-posted workflow moment is raised.
 *
 * `postingDate` (`YYYY-MM-DD`, not after today) is the day a sales order
 * shipment left, or a rental or contract delivery arrived; omitted, it is
 * today. A sales order shipment's stock, cost of goods and journal take it.
 * Once accounting is enabled the date may not be before the cutover or in a
 * locked or closed period, and a shipment that sells a fixed asset posts
 * today. Other shipments post today.
 *
 * @mcp
 */
export const postShipment = defineServiceFn({
  input: z.object({
    shipmentId: z.string(),
    acknowledged: z.boolean().default(false),
    postingDate: z.string().optional(),
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { shipmentId, acknowledged, postingDate }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const serviceRole = ctx.asSystem.supabase;

    const [lines, shipment] = await Promise.all([
      serviceRole
        .from("shipmentLine")
        .select(
          "id, lineId, itemId, storageUnitId, shippedQuantity, locationId, shipmentId, requiresSerialTracking"
        )
        .eq("shipmentId", shipmentId)
        .eq("companyId", companyId),
      serviceRole
        .from("shipment")
        .select("sourceDocument, sourceDocumentId, locationId")
        .eq("id", shipmentId)
        .eq("companyId", companyId)
        .maybeSingle()
    ]);
    // Everything below reads as the system by shipment id, so a shipment
    // outside this company stops here.
    if (!shipment.data) {
      logger.error("Shipment not found for company", { companyId, shipmentId });
      return new NotFoundError({ message: SHIPMENT_NOT_FOUND });
    }
    if (lines.error) {
      return new InternalError({
        message: "Failed to load the shipment's lines",
        cause: lines.error
      });
    }

    const isTransfer = shipment.data.sourceDocument === "Outbound Transfer";
    const rules = await service.storageRuleViolations(
      ctx,
      isTransfer
        ? ["shipment", "warehouseTransfer", "pick", "warehouseTransfer"]
        : ["shipment", "pick"],
      (lines.data ?? []).map((line) => ({
        lineId: line.id,
        itemId: line.itemId,
        storageUnitId: line.storageUnitId,
        quantity: Number(line.shippedQuantity ?? 0),
        locationId: line.locationId
      }))
    );

    // Sales rules have no shipment surface: the order's lines are evaluated
    // as `salesOrderLine`, at THIS shipment's quantities (an unshipped
    // violating line must not block a partial shipment of a clean one), for
    // the order's resolved ship-to.
    const salesOrderId =
      shipment.data.sourceDocument === "Sales Order"
        ? shipment.data.sourceDocumentId
        : null;
    let salesViolations: Violation[] = [];
    if (salesOrderId) {
      const shipTo = await resolveSalesOrderShipTo(
        serviceRole,
        salesOrderId,
        companyId
      );
      const sales = await evaluateSalesRuleLines({
        client: serviceRole,
        companyId,
        userId,
        surface: "salesOrderLine",
        lines: (lines.data ?? [])
          .filter((line) => !!line.itemId && Number(line.shippedQuantity) > 0)
          .map((line) => ({
            // The order line, when linked, so the evidence lands on it.
            lineId: line.lineId ?? line.id,
            itemId: line.itemId as string,
            quantity: Number(line.shippedQuantity)
          })),
        customerId: shipTo.customerId,
        customerLocationId: shipTo.customerLocationId
      });
      salesViolations = dedupeViolations(sales.violations);
      rules.violations.push(...sales.violations);
      Object.assign(rules.ruleNames, sales.ruleNames);
    }

    // Rental, contract and purchase order shipments write no item ledger row.
    if (
      shipment.data.sourceDocument !== "Rental Agreement" &&
      shipment.data.sourceDocument !== "Customer Contract" &&
      shipment.data.sourceDocument !== "Purchase Order"
    ) {
      const stock = await service.shipmentStockWarnings(ctx.asSystem.pg, {
        companyId,
        locationId: shipment.data.locationId,
        lines: lines.data ?? []
      });
      rules.violations.push(...stock.violations);
      Object.assign(rules.ruleNames, stock.ruleNames);
    }

    // Evidence covers the SALES violations only, attributed to the order. A
    // post blocked by any violation records its sales violations as blocked;
    // acknowledged ones wait until the post has committed.
    const violations = dedupeViolations(rules.violations);
    if (violations.length > 0 && isBlocked(violations, acknowledged)) {
      if (salesViolations.length > 0 && salesOrderId) {
        await recordSalesRuleOutcome(serviceRole, {
          companyId,
          userId,
          documentType: "salesOrder",
          documentId: salesOrderId,
          outcome: "blocked",
          violations: salesViolations,
          ruleNames: rules.ruleNames
        });
      }
      return { violations, ruleNames: rules.ruleNames } satisfies Blocked;
    }

    // Expired batches, as post-stock-transfer and issue judge them.
    const [settings, tagged] = await Promise.all([
      serviceRole
        .from("companySettings")
        .select("inventoryShelfLife")
        .eq("id", companyId)
        .single(),
      serviceRole
        .from("trackedEntity")
        .select("id, readableId, expirationDate, status, attributes")
        .contains("attributes", { Shipment: shipmentId })
        .eq("companyId", companyId)
    ]);
    if (tagged.error) {
      return new InternalError({
        message: "Failed to load the shipment's tracked units",
        cause: tagged.error
      });
    }
    // A unit tagged to a deleted line is not on the shipment.
    const entities = utils.liveShipmentTags(
      tagged.data ?? [],
      (lines.data ?? []).map((line) => line.id)
    );
    const policy: ExpiredEntityPolicy =
      (
        settings.data?.inventoryShelfLife as {
          expiredEntityPolicy?: ExpiredEntityPolicy;
        } | null
      )?.expiredEntityPolicy ?? "Block";
    // The shipping site's calendar: a lot that expires today must not read
    // as expired at a plant still on yesterday.
    const today = datetime.today(
      shipment.data.locationId
        ? await getLocationTimeZone(
            serviceRole,
            shipment.data.locationId,
            companyId
          )
        : await getCompanyTimeZone(serviceRole, companyId)
    );
    const expired = entities.filter((entity) => {
      if (!entity.expirationDate) return false;
      const expirationDate = entity.expirationDate;
      const past = Result.try({
        try: () => parseDate(expirationDate).compare(today) < 0,
        catch: (error) => error
      });
      return past.isOk() ? past.value : false;
    });
    let warning: string | null = null;
    if (expired.length > 0) {
      const ids = expired.map((e) => e.readableId ?? e.id).join(", ");
      const batches = expired.length === 1 ? "batch" : "batches";
      if (policy === "Block" || policy === "BlockWithOverride") {
        return new RuleError({
          message: `Cannot post shipment with expired ${batches}: ${ids}`
        });
      }
      warning = `Posted shipment with expired ${batches}: ${ids}`;
    }

    // Before any write: a serial line ships exactly its assigned units.
    const [shortfall] = utils.serialLineShortfalls(
      shipment.data.sourceDocument,
      lines.data ?? [],
      entities
    );
    if (shortfall) {
      const item = shortfall.itemId
        ? await serviceRole
            .from("item")
            .select("readableIdWithRevision")
            .eq("id", shortfall.itemId)
            .eq("companyId", companyId)
            .maybeSingle()
        : null;
      return new RuleError({
        message: utils.serialShortfallMessage(
          shortfall,
          item?.data?.readableIdWithRevision
        )
      });
    }

    const pending = await ctx.asCaller.supabase
      .from("shipment")
      .update({ status: "Pending" })
      .eq("id", shipmentId)
      .eq("companyId", companyId)
      .in("status", shipmentStatus.from("Pending", ["Draft", "Pending"]))
      .select("id");
    if (pending.error) {
      return new InternalError({
        message: "Failed to post shipment",
        cause: pending.error
      });
    }
    if (!pending.data?.length) {
      return new ConflictError({
        message: shipmentStatus.refusal(null, "Pending")
      });
    }

    // Only from Pending: a concurrent post that won must stay Posted.
    const backToDraft = () =>
      ctx.asCaller.supabase
        .from("shipment")
        .update({ status: "Draft" })
        .eq("id", shipmentId)
        .eq("companyId", companyId)
        .in("status", shipmentStatus.from("Draft", ["Pending"]));

    let failure: ServiceError | null = null;
    let splitEntityIds: string[] = [];
    const posting = await Result.tryPromise({
      try: async () => {
        const posted = await invokePosting(
          ctx,
          "post-shipment",
          {
            type: "post",
            shipmentId,
            postingDate
          },
          service.postShipment
        );
        if (posted.error) {
          await backToDraft();
          return withFailureMessage(posted.error, "Failed to post shipment");
        }
        splitEntityIds = posted.data?.splitEntityIds ?? [];
        return null;
      },
      catch: (error) => error
    });
    if (posting.isErr()) {
      await backToDraft();
      failure = new InternalError({
        message: "Failed to post shipment",
        cause: posting.error
      });
    } else if (posting.value) {
      return posting.value;
    }

    if (!failure) {
      // Saved once posted, so the copy carries the shipment's date.
      await service.savePackingSlip(ctx, shipmentId);
      await Promise.all([
        service.autoPrint(ctx, {
          sourceDocument: "Shipment",
          sourceDocumentId: shipmentId,
          locationId: shipment.data.locationId,
          context: "shipping"
        }),
        service.autoPrint(ctx, {
          sourceDocument: "PackingSlip",
          sourceDocumentId: shipmentId,
          locationId: shipment.data.locationId,
          context: "documents"
        })
      ]);
      // The RETAINED shelf lots of a batch split are reprinted: their
      // quantity changed. The shipped child left Consumed and gets no label.
      await service.printEntityLabels(ctx, splitEntityIds);
    }

    // Raised after a rollback to Draft too: when workflows fire is its own
    // decision (#1294), unchanged here.
    await raiseMoment("inventory.shipmentPosted", {
      outputs: { shipment: { id: shipmentId }, postedBy: { id: userId } },
      companyId,
      actorId: userId
    });

    if (failure) return failure;
    // Acknowledged-override evidence only once the post has stuck.
    if (salesViolations.length > 0 && salesOrderId) {
      await recordSalesRuleOutcome(serviceRole, {
        companyId,
        userId,
        documentType: "salesOrder",
        documentId: salesOrderId,
        outcome: "acknowledged",
        violations: salesViolations,
        ruleNames: rules.ruleNames
      });
    }
    trackWorkEvent("shipment_posted", {
      companyId,
      userId,
      shipmentId,
      sourceDocument: shipment.data.sourceDocument ?? null
    });
    return { warning };
  }
});

/**
 * Void a posted shipment.
 *
 * @remarks
 * Reverses its inventory movements and journal entries and restores its
 * tracked entities and the source document's shipped quantities. Only a
 * Posted shipment can be voided.
 *
 * @mcp destructive
 */
export const voidShipment = defineServiceFn({
  input: z.object({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { shipmentId }) {
    const shipment = await ctx.asCaller.supabase
      .from("shipment")
      .select("status")
      .eq("id", shipmentId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (shipment.error) {
      return new InternalError({
        message: "Failed to void shipment",
        cause: shipment.error
      });
    }
    if (!shipment.data)
      return new NotFoundError({ message: SHIPMENT_NOT_FOUND });
    if (shipment.data.status !== "Posted") {
      return new RuleError({ message: "Can only void posted shipments" });
    }

    const voided = await invokePosting(
      ctx,
      "post-shipment",
      {
        type: "void",
        shipmentId
      },
      service.postShipment
    );
    if (voided.error) {
      // Below 500 the posting refused the void, in words for the person
      // (a shipment from before the accounting cutover, say).
      return voided.error.status < 500
        ? voided.error
        : new InternalError({
            message: "Failed to void shipment",
            cause: voided.error
          });
    }
    return { shipmentId };
  }
});

/**
 * Split a shipment line in two.
 *
 * @remarks
 * Moves `quantity` of the line onto a new line of the same shipment, so the
 * two can come from different storage units or carry different tracking.
 *
 * @mcp
 */
export const splitShipmentLine = defineServiceFn({
  input: z.object({
    shipmentId: z.string().min(1),
    shipmentLineId: z.string().min(1),
    locationId: z.string().min(1),
    quantity: z.number()
  }),
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { shipmentId, shipmentLineId, locationId, quantity }) {
    const line = await ctx.asCaller.supabase
      .from("shipmentLine")
      .select("id, shipment!shipmentLine_shipmentId_fkey(status)")
      .eq("id", shipmentLineId)
      .eq("shipmentId", shipmentId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to split line",
        cause: line.error
      });
    }
    if (!line.data?.shipment) {
      return new NotFoundError({
        message: "The shipment line could not be found"
      });
    }
    if (line.data.shipment.status !== "Draft") {
      return new RuleError({ message: SHIPMENT_LOCKED });
    }

    const split = await invokeCreate(ctx, {
      type: "shipmentLineSplit",
      locationId,
      shipmentId,
      shipmentLineId,
      quantity
    });
    if (split.error) {
      return refusal(split.error.category, {
        message: "Failed to split line",
        cause: split.error
      });
    }
    return { shipmentLineId };
  }
});

/**
 * Set one field on shipment lines.
 *
 * @remarks
 * `storageUnitId`, `shippedQuantity` or `serialNumber` (a contract
 * delivery's typed serial), on every line in `ids`. An empty
 * value clears the field. Storage rules run when the shipment is posted, not
 * here.
 *
 * @mcp
 */
export const updateShipmentLines = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum(["storageUnitId", "shippedQuantity", "serialNumber"]),
    value: z.string().nullable()
  }),
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { ids, field, value }) {
    const lines = await ctx.asCaller.supabase
      .from("shipmentLine")
      .select("id, shipment!shipmentLine_shipmentId_fkey(status)")
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (lines.error) {
      return new InternalError({
        message: "Failed to load shipment lines",
        cause: lines.error
      });
    }
    if (lines.data.length !== new Set(ids).size) {
      return new NotFoundError({
        message: "The shipment line could not be found"
      });
    }
    if (lines.data.some((line) => line.shipment?.status !== "Draft")) {
      return new RuleError({ message: SHIPMENT_LOCKED });
    }

    const update = await ctx.asCaller.supabase
      .from("shipmentLine")
      .update({
        ...(field === "storageUnitId"
          ? { storageUnitId: value || null }
          : field === "serialNumber"
            ? { serialNumber: value || null }
            : { shippedQuantity: Number(value || 0) }),
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", ctx.company.id);
    if (update.error) {
      return new InternalError({
        message: "Failed to update shipment lines",
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Update one field of a fixed-asset line on a shipment.
 *
 * @remarks
 * `shipped`, `serialNumber` or `meter` (a rental unit's meter out). A posted
 * or voided shipment is a record: its lines no longer change.
 *
 * @mcp
 */
export const updateShipmentFixedAssetLine = defineServiceFn({
  input: shipmentFixedAssetLineUpdateValidator,
  permission: Permissions.Inventory.Shipments.Edit,

  async run(ctx, { id, ...change }) {
    const serviceRole = ctx.asSystem.supabase;
    const line = await serviceRole
      .from("shipmentFixedAssetLine")
      .select("shipment!shipmentFixedAssetLine_shipmentId_fkey(status)")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error || !line.data?.shipment) {
      return new NotFoundError({
        message: "The shipment line could not be found"
      });
    }
    if (line.data.shipment.status !== "Draft") {
      return new RuleError({
        message: "A posted shipment can no longer be changed"
      });
    }

    const update = await requireAffected(
      serviceRole
        .from("shipmentFixedAssetLine")
        .update({
          ...(change.field === "shipped"
            ? { shipped: change.value }
            : change.field === "serialNumber"
              ? { serialNumber: change.value || null }
              : { meter: change.value === "" ? null : Number(change.value) }),
          updatedBy: ctx.auditUserId
        })
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update the line",
        cause: update.error
      });
    }
    return { id };
  }
});

/**
 * Assign a tracked entity to a shipment line.
 *
 * @remarks
 * Tags the batch, or the serial unit at `index`, with the shipment line;
 * posting ships it. The entity must be the line's item and Available (On
 * Hold or Available for a return-to-customer shipment, and then it must have
 * come back on a receipt of that return order). A batch must hold at least `quantity`.
 * Whatever entity held the slot before is cleared once the new one is set.
 *
 * @mcp
 */
export const assignShipmentLineEntity = defineServiceFn({
  input: z.discriminatedUnion("trackingType", [
    z.object({
      trackingType: z.literal("batch"),
      shipmentId: z.string(),
      shipmentLineId: z.string(),
      trackedEntityId: z.string(),
      quantity: z.number()
    }),
    z.object({
      trackingType: z.literal("serial"),
      shipmentId: z.string(),
      shipmentLineId: z.string(),
      trackedEntityId: z.string(),
      index: z.number().int().min(0)
    })
  ]),
  permission: Permissions.Inventory.Shipments.Create,

  async run(ctx, input) {
    const { shipmentId, shipmentLineId, trackedEntityId } = input;
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // The LINE's item, never the caller's, is what the entity must match.
    const [entity, shipment, line] = await Promise.all([
      client
        .from("trackedEntity")
        .select("*")
        .eq("id", trackedEntityId)
        .eq("companyId", companyId)
        .single(),
      client
        .from("shipment")
        .select("sourceDocument, sourceDocumentId, status, supplierId")
        .eq("id", shipmentId)
        .eq("companyId", companyId)
        .single(),
      client
        .from("shipmentLine")
        .select("itemId, lineId")
        .eq("id", shipmentLineId)
        .eq("shipmentId", shipmentId)
        .eq("companyId", companyId)
        .single()
    ]);
    if (entity.error) {
      return new NotFoundError({
        message: "Tracked entity not found",
        cause: entity.error
      });
    }
    // A failed lookup must not fall back to "Available": that would refuse a
    // legitimate On Hold return-to-customer assignment.
    if (shipment.error) {
      return new InternalError({
        message: "Failed to load shipment",
        cause: shipment.error
      });
    }
    if (shipment.data.status !== "Draft") {
      return new RuleError({ message: SHIPMENT_LOCKED });
    }
    if (line.error) {
      return new InternalError({
        message: "Failed to load shipment line",
        cause: line.error
      });
    }
    if (
      entity.data.itemId &&
      line.data.itemId &&
      entity.data.itemId !== line.data.itemId
    ) {
      return new ValidationError({
        message: "Tracked entity does not match the line's item"
      });
    }

    // The statuses this source may ship (`shippableEntityStatuses`): a
    // return-to-customer ships returned stock, On Hold until it is
    // dispositioned, and serviced units, Available at the depot; a
    // return-to-supplier also ships rejected units; everything else ships
    // Available stock only. The status alone is not provenance: the entity
    // must have COME BACK on a receipt of this return order.
    const isReturn = shipment.data.sourceDocument === "Sales Return Order";
    const allowedStatuses = utils.shippableEntityStatuses(
      shipment.data.sourceDocument
    );
    const attributes = (entity.data.attributes ?? {}) as Record<
      string,
      unknown
    >;
    if (isReturn) {
      const receiptId = attributes.Receipt;
      const provenance =
        typeof receiptId === "string"
          ? await client
              .from("receipt")
              .select("id")
              .eq("id", receiptId)
              .eq("sourceDocument", "Sales Return Order")
              .eq("sourceDocumentId", shipment.data.sourceDocumentId ?? "")
              .eq("companyId", companyId)
              .maybeSingle()
          : { data: null, error: null };
      if (provenance.error) {
        return new InternalError({
          message: "Failed to verify the entity's provenance",
          cause: provenance.error
        });
      }
      if (!provenance.data) {
        return new RuleError({
          message:
            "Tracked entity was not received on this return order and cannot ship back on it"
        });
      }
    }

    if (!allowedStatuses.includes(entity.data.status)) {
      return new RuleError({
        message: `Tracked entity is not available. Current status: ${entity.data.status}`
      });
    }

    // Rejected alone is not provenance either: a rejected unit goes back only
    // to the supplier it came from, i.e. it was received on a posted receipt
    // from this return's supplier (the rule the return-line picker applies).
    if (
      shipment.data.sourceDocument === "Purchase Return Order" &&
      entity.data.status === "Rejected"
    ) {
      const receiptId = attributes.Receipt;
      const provenance =
        typeof receiptId === "string" && shipment.data.supplierId
          ? await client
              .from("receipt")
              .select("id")
              .eq("id", receiptId)
              .eq("supplierId", shipment.data.supplierId)
              .eq("status", "Posted")
              .eq("companyId", companyId)
              .maybeSingle()
          : { data: null, error: null };
      if (provenance.error) {
        return new InternalError({
          message: "Failed to verify the entity's provenance",
          cause: provenance.error
        });
      }
      if (!provenance.data) {
        return new RuleError({
          message:
            "Rejected tracked entity was not received from this supplier and cannot be returned to it"
        });
      }
    }

    // Rounded: a lot left holding 0.020000000000000018 by an earlier split
    // has enough for a 0.02 assignment.
    if (
      input.trackingType === "batch" &&
      round(entity.data.quantity) < round(input.quantity)
    ) {
      return new RuleError({ message: "Batch has insufficient quantity" });
    }

    const serviceRole = ctx.asSystem.supabase;
    const updated = await serviceRole
      .from("trackedEntity")
      .update({
        attributes: {
          ...attributes,
          "Shipment Line": shipmentLineId,
          Shipment: shipmentId,
          ...(input.trackingType === "serial"
            ? { "Shipment Line Index": input.index }
            : {})
        } as NonNullable<Json>
      })
      .eq("id", trackedEntityId)
      .eq("companyId", companyId)
      // Guards a concurrent status change: no row matched is a conflict.
      .eq("status", entity.data.status)
      .select("id");
    if (updated.error) {
      return new InternalError({
        message: "Failed to assign the tracked entity",
        cause: updated.error
      });
    }
    if (!updated.data?.length) {
      return new ConflictError({
        message: `Tracked entity is no longer ${entity.data.status}`
      });
    }

    // Only now is the slot's previous entity cleared: for a batch any other
    // entity on the line, for a serial the one at this index.
    let staleQuery = serviceRole
      .from("trackedEntity")
      .select("id, attributes")
      .eq("companyId", companyId)
      .eq("attributes ->> Shipment Line", shipmentLineId)
      .neq("id", trackedEntityId);
    if (input.trackingType === "serial") {
      staleQuery = staleQuery.eq(
        "attributes ->> Shipment Line Index",
        String(input.index)
      );
    }
    const stale = await staleQuery;
    await Promise.all(
      (stale.data ?? []).map((row) => {
        const {
          "Shipment Line": _line,
          Shipment: _shipment,
          "Shipment Line Index": _index,
          ...cleaned
        } = (row.attributes ?? {}) as Record<string, unknown>;
        return serviceRole
          .from("trackedEntity")
          .update({ attributes: cleaned as NonNullable<Json> })
          .eq("id", row.id)
          .eq("companyId", companyId);
      })
    );

    return { trackedEntityId };
  }
});

// ---------------------------------------------------------------------------
// Stock transfers
// ---------------------------------------------------------------------------

/**
 * Create a stock transfer.
 *
 * @remarks
 * Moves stock between storage units of one location. The transfer is created
 * Released, so storage rules run on the `stockTransfer` surface against each
 * line's destination before it exists: a blocking rule returns its
 * `violations` and `ruleNames` and creates nothing; send `acknowledged: true`
 * to create past warnings. A serial-tracked line of N units becomes N lines
 * of one.
 *
 * @mcp
 */
export const createStockTransfer = defineServiceFn({
  input: z.object({
    locationId: z.string().min(1),
    lines: z
      .array(
        z.object({
          itemId: z.string().min(1),
          fromStorageUnitId: z.string().nullish(),
          toStorageUnitId: z.string().nullish(),
          quantity: z.number().min(0).optional(),
          requiresSerialTracking: z.boolean().optional(),
          requiresBatchTracking: z.boolean().optional(),
          trackedEntityId: z
            .string()
            .nullish()
            .describe(
              "The serial unit or batch a tracked line moves, when it is known up front."
            )
        })
      )
      .min(1),
    acknowledged: z.boolean().default(false),
    moveNow: z
      .boolean()
      .default(false)
      .describe(
        "Pick every line as soon as the transfer is created: untracked lines, and tracked lines that name their trackedEntityId. Other tracked lines stay to be picked."
      ),
    customFields: customFieldsInput
  }),
  permission: Permissions.Inventory.StockTransfers.Create,

  async run(
    ctx,
    { locationId, lines: input, acknowledged, moveNow, customFields }
  ) {
    // Tracking comes from the item, never the caller. Kysely, not PostgREST:
    // a large `.in()` of ids would pass the gateway's URL length limit.
    const items = await ctx.asSystem.pg
      .selectFrom("item")
      .select(["id", "itemTrackingType"])
      .where("companyId", "=", ctx.company.id)
      .where("id", "in", [...new Set(input.map((line) => line.itemId))])
      .execute();
    const trackingByItem = new Map(
      items.map((item) => [item.id, item.itemTrackingType])
    );
    if (input.some((line) => !trackingByItem.has(line.itemId))) {
      return new NotFoundError({ message: "Item not found" });
    }
    const lines = input.map((line) => ({
      ...line,
      requiresSerialTracking: trackingByItem.get(line.itemId) === "Serial",
      requiresBatchTracking: trackingByItem.get(line.itemId) === "Batch",
      // A unit named up front is only kept to pick it now; stored on an
      // unpicked line it would read as picked.
      trackedEntityId: moveNow ? line.trackedEntityId : undefined
    }));

    if (
      lines.some((line) =>
        isSameStorageUnit(line.fromStorageUnitId, line.toStorageUnitId)
      )
    ) {
      return new ValidationError({ message: SAME_STORAGE_UNIT_MESSAGE });
    }
    // A transfer moves stock within one location of this company.
    const unitIds = [
      ...new Set(
        lines.flatMap((line) =>
          [line.fromStorageUnitId, line.toStorageUnitId].filter(
            (unitId): unitId is string => !!unitId
          )
        )
      )
    ];
    const [location, units] = await Promise.all([
      ctx.asSystem.pg
        .selectFrom("location")
        .select("id")
        .where("id", "=", locationId)
        .where("companyId", "=", ctx.company.id)
        .executeTakeFirst(),
      unitIds.length === 0
        ? Promise.resolve([])
        : ctx.asSystem.pg
            .selectFrom("storageUnit")
            .select("id")
            .where("id", "in", unitIds)
            .where("companyId", "=", ctx.company.id)
            .where("locationId", "=", locationId)
            .execute()
    ]);
    if (!location) return new NotFoundError({ message: "Location not found" });
    if (units.length !== unitIds.length) {
      return new ValidationError({
        message: "A storage unit is not at the transfer's location"
      });
    }
    if (
      lines.some(
        (line) =>
          line.trackedEntityId &&
          line.requiresSerialTracking &&
          line.quantity !== 1
      )
    ) {
      return new ValidationError({
        message: "A line that names a serial unit moves exactly one"
      });
    }

    const rules = await service.storageRuleViolations(
      ctx,
      ["stockTransfer"],
      lines.map((line, i) => ({
        lineId: `pending-${i}`,
        itemId: line.itemId,
        storageUnitId: line.toStorageUnitId ?? null,
        quantity: Number(line.quantity ?? 0),
        locationId
      }))
    );
    if (
      rules.violations.length > 0 &&
      isBlocked(rules.violations, acknowledged)
    ) {
      return rules satisfies Blocked;
    }

    const created = await service.insertStockTransfer(ctx.asCaller.supabase, {
      locationId,
      lines,
      companyId: ctx.company.id,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create stock transfer",
        cause: created.error
      });
    }
    const pickedLineIds: string[] = [];
    if (!moveNow) {
      return {
        ...created.data,
        pickedLineIds,
        moveError: undefined as string | undefined
      };
    }

    // The transfer already exists, so a failed pick returns `moveError`
    // instead of an error: an error would invite a resend and a duplicate transfer.
    let moveError: string | undefined;
    const moved = () => ({ ...created.data!, pickedLineIds, moveError });
    // Unpicked lines drop their unit so it stays free for other lines.
    const failed = async (message: string) => {
      moveError = message;
      const cleared = await ctx.asSystem.supabase
        .from("stockTransferLine")
        .update({ trackedEntityId: null })
        .eq("stockTransferId", created.data!.id)
        .eq("companyId", ctx.company.id)
        .eq("pickedQuantity", 0);
      if (cleared.error) {
        logger.error("Failed to clear the unit of unpicked lines", {
          companyId: ctx.company.id,
          stockTransferId: created.data!.id,
          error: cleared.error
        });
      }
      return moved();
    };
    const stockTransferId = created.data.id;
    const picked = await Result.tryPromise({
      try: () =>
        service.pickUntrackedStockTransferLines(ctx.asSystem.pg, {
          stockTransferId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (picked.isErr()) {
      logger.error("Moving the lines of a new stock transfer failed", {
        companyId: ctx.company.id,
        stockTransferId: created.data.id,
        error: picked.error
      });
      return failed(getErrorMessage(picked.error, "Moving its lines failed"));
    }
    pickedLineIds.push(...picked.value);

    // A tracked line that names its unit is picked through the same posting a
    // scan uses, so the source-bin and expiry checks still apply.
    if (lines.some((line) => line.trackedEntityId)) {
      const tracked = await ctx.asSystem.supabase
        .from("stockTransferLine")
        .select(
          "id, quantity, trackedEntityId, requiresSerialTracking, requiresBatchTracking"
        )
        .eq("stockTransferId", created.data.id)
        .eq("companyId", ctx.company.id)
        .not("trackedEntityId", "is", null);
      if (tracked.error) {
        logger.error("Failed to load the tracked lines of a stock transfer", {
          companyId: ctx.company.id,
          stockTransferId: created.data.id,
          error: tracked.error
        });
        return failed("Failed to load its serial and batch lines");
      }
      for (const line of tracked.data) {
        if (!line.requiresSerialTracking && !line.requiresBatchTracking) {
          continue;
        }
        const posted = await service.postStockTransferLine(
          ctx,
          {
            type: line.requiresSerialTracking ? "serial" : "batch",
            stockTransferId: created.data.id,
            stockTransferLineId: line.id,
            trackedEntityId: line.trackedEntityId!,
            quantity: Number(line.quantity ?? 0),
            locationId
          },
          (error) => getErrorMessage(error, "Moving it failed")
        );
        if (posted instanceof Error) return failed(posted.message);
        pickedLineIds.push(line.id);
      }
    }
    return moved();
  }
});

/**
 * Pick every untracked line of a stock transfer.
 *
 * @remarks
 * Moves the remaining quantity of each line that is not serial or batch
 * tracked from its source to its destination storage unit, in one
 * transaction. Tracked lines are left: each needs its unit picked. So is a
 * Put Away line with no To unit, unless no line can be picked (refused). A
 * Draft or Completed transfer is refused.
 *
 * @mcp
 */
export const pickAllStockTransferLines = defineServiceFn({
  input: z.object({ stockTransferId: z.string().min(1) }),
  permission: Permissions.Inventory.StockTransfers.Create,

  async run(ctx, { stockTransferId }) {
    const transfer = await ctx.asCaller.supabase
      .from("stockTransfer")
      .select("id, status")
      .eq("id", stockTransferId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (transfer.error) {
      return new InternalError({
        message: "Failed to load stock transfer",
        cause: transfer.error
      });
    }
    if (!transfer.data) {
      return new NotFoundError({
        message: "The stock transfer could not be found"
      });
    }
    if (transfer.data.status === "Completed") {
      return new RuleError({
        message: "Cannot pick from a completed stock transfer."
      });
    }
    // Release runs the storage rules; picking a Draft would step past them.
    if (transfer.data.status === "Draft") {
      return new RuleError({ message: service.STOCK_TRANSFER_NOT_RELEASED });
    }
    const picked = await Result.tryPromise({
      try: () =>
        service.pickUntrackedStockTransferLines(ctx.asSystem.pg, {
          stockTransferId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (picked.isErr()) {
      // The locked re-read can still find it gone or Completed.
      if (
        isServiceError(picked.error) &&
        picked.error.category === "notFound"
      ) {
        return new NotFoundError({
          message: "The stock transfer could not be found"
        });
      }
      if (picked.error instanceof service.StockTransferPickRefusal) {
        return new RuleError({ message: picked.error.message });
      }
      throw picked.error;
    }
    return { stockTransferId, pickedLineIds: picked.value };
  }
});

/**
 * Get the serial and batch stock at a location
 *
 * @remarks
 * Per item and storage unit: the quantity in Available serial or batch units
 * (what a stock transfer can pick), split by batch number for a batch item,
 * and the quantity that has no serial or batch number, which cannot be picked
 * until it is given one.
 *
 * @mcp read
 */
export const getTrackedStockAtLocation = defineServiceFn({
  input: z.object({ locationId: z.string().min(1) }),
  permission: Permissions.Inventory.StockTransfers.View,

  async run(ctx, { locationId }) {
    const stock = await Result.tryPromise({
      try: () =>
        service.getTrackedStockAtLocation(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          locationId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to load serial and batch stock",
          cause
        })
    });
    if (stock.isErr()) return stock.error;
    return stock.value;
  }
});

/**
 * Give stock with no batch number a batch
 *
 * @remarks
 * For a batch-tracked item: moves `quantity` of the storage unit's stock that
 * has no batch number into a new batch `readableId` in the same storage unit,
 * so it can be picked, moved and shipped. Nothing is revalued and no journal
 * is posted.
 *
 * @mcp
 */
export const assignBatchToUnnumberedStock = defineServiceFn({
  input: z.object({
    itemId: z.string().min(1),
    locationId: z.string().min(1),
    storageUnitId: z.string().nullish(),
    quantity: z.number().positive(),
    readableId: z
      .string()
      .trim()
      .min(1, { message: "Batch number is required" }),
    expirationDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Use a YYYY-MM-DD date" })
      .nullish(),
    comment: z.string().nullish()
  }),
  // Creates stock records, like an inventory adjustment.
  permission: Permissions.Inventory.Quantities.Edit,

  async run(ctx, input) {
    const assigned = await Result.tryPromise({
      try: () =>
        service.assignBatchToUnnumberedStock(ctx.asSystem.pg, {
          ...input,
          storageUnitId: input.storageUnitId ?? null,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (assigned.isErr()) {
      if (
        isServiceError(assigned.error) &&
        assigned.error.category === "notFound"
      ) {
        return assigned.error;
      }
      if (assigned.error instanceof service.AssignBatchRefusal) {
        return new RuleError({ message: assigned.error.message });
      }
      return new InternalError({
        message: "Failed to give the stock a batch",
        cause: assigned.error
      });
    }
    return assigned.value;
  }
});

const COMPLETED_ALREADY = "The stock transfer is already completed";
const COMPLETE_NEEDS_RELEASE =
  "Release the stock transfer before completing it";
const COMPLETE_NEEDS_PICK =
  "Pick at least one line before completing the stock transfer";

/**
 * Set a stock transfer's status.
 *
 * @remarks
 * Released and Completed commit the transfer plan: storage rules run on the
 * `stockTransfer` surface against each line's destination, and a blocking
 * rule returns its `violations` and `ruleNames` and changes nothing (send
 * `acknowledged: true` to continue past warnings). Completing needs a
 * Released or In Progress transfer with at least one line picked; it clears
 * the assignee and stamps the completion time. Reopening a Completed
 * transfer needs the inventory `delete` permission.
 *
 * @mcp
 */
export const setStockTransferStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(stockTransferStatusType),
    acknowledged: z.boolean().default(false)
  }),
  permission: Permissions.Inventory.StockTransfers.Edit,

  async run(ctx, { id, status, acknowledged }) {
    const current = await ctx.asCaller.supabase
      .from("stockTransfer")
      .select("status")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to load stock transfer",
        cause: current.error
      });
    }
    if (!current.data) {
      return new NotFoundError({
        message: "The stock transfer could not be found"
      });
    }
    // Reopening unlocks completed inventory moves.
    if (status !== "Completed" && current.data.status === "Completed") {
      const lacking = ctx.lacks(Permissions.Inventory.StockTransfers.Full);
      if (lacking) return lacking;
    }

    // The page's Complete button rule, checked here so a refused request
    // does no rule work, and again under the lock as it is written.
    if (status === "Completed") {
      if (current.data.status === "Completed") {
        return new RuleError({ message: COMPLETED_ALREADY });
      }
      if (current.data.status === "Draft") {
        return new RuleError({ message: COMPLETE_NEEDS_RELEASE });
      }
      // Filtered, so a picked line past PostgREST's row cap is still found.
      const picked = await ctx.asSystem.supabase
        .from("stockTransferLine")
        .select("id")
        .eq("stockTransferId", id)
        .eq("companyId", ctx.company.id)
        .neq("pickedQuantity", 0)
        .limit(1);
      if (picked.error) {
        return new InternalError({
          message: "Failed to load stock transfer lines",
          cause: picked.error
        });
      }
      if (picked.data.length === 0) {
        return new RuleError({ message: COMPLETE_NEEDS_PICK });
      }
    }

    // Released is the commitment to the plan; Completed is kept as a second
    // gate. Draft is editing and In Progress is set by picking.
    if (status === "Released" || status === "Completed") {
      const lines = await ctx.asSystem.supabase
        .from("stockTransferLine")
        .select("id, itemId, toStorageUnitId, quantity, receiptLineId")
        .eq("stockTransferId", id)
        .eq("companyId", ctx.company.id);
      if (lines.error) {
        return new InternalError({
          message: "Failed to load stock transfer lines",
          cause: lines.error
        });
      }

      if (lines.data.some(service.isPutAwayMissingToUnit)) {
        return new RuleError({ message: service.PUT_AWAY_NEEDS_TO_UNIT });
      }

      const rules = await service.storageRuleViolations(
        ctx,
        ["stockTransfer"],
        lines.data.map((line) => ({
          lineId: line.id,
          itemId: line.itemId,
          storageUnitId: line.toStorageUnitId,
          quantity: Number(line.quantity ?? 0),
          locationId: null
        }))
      );
      if (
        rules.violations.length > 0 &&
        isBlocked(rules.violations, acknowledged)
      ) {
        return rules satisfies Blocked;
      }
    }

    if (status === "Completed") {
      const refusal = await service.completeStockTransfer(ctx.asSystem.pg, {
        id,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
      if (refusal === "notFound") {
        return new NotFoundError({
          message: "The stock transfer could not be found"
        });
      }
      if (refusal === "status") {
        return new RuleError({
          message: "The stock transfer's status has changed"
        });
      }
      if (refusal === "nothingPicked") {
        return new RuleError({ message: COMPLETE_NEEDS_PICK });
      }
      return { id, status };
    }

    const update = await service.updateStockTransferStatus(
      ctx.asCaller.supabase,
      { id, status, completedAt: null, updatedBy: ctx.auditUserId }
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update stock transfer status",
        cause: update.error
      });
    }
    return { id, status };
  }
});
/**
 * Pick a stock transfer line.
 *
 * @remarks
 * Moves `quantity` of the line's item from its source to its destination
 * storage unit. A serial- or batch-tracked line needs its `trackedEntityId`;
 * `pickStockTransferLineEntity` picks a scanned one. A Completed
 * transfer is refused.
 *
 * @mcp
 */
export const pickStockTransferLine = defineServiceFn({
  input: z.object({
    lineId: z.string(),
    quantity: z.number().positive(),
    locationId: z.string(),
    trackedEntityId: z.string().optional()
  }),
  permission: Permissions.Inventory.StockTransfers.Create,

  async run(ctx, { lineId, quantity, locationId, trackedEntityId }) {
    const line = await service.stockTransferLineOf(ctx, lineId, {
      forPick: true
    });
    if (line instanceof Error) return line;
    if (
      !trackedEntityId &&
      (line.requiresSerialTracking || line.requiresBatchTracking)
    ) {
      return new ValidationError({ message: "Tracked entity not found" });
    }
    return service.postStockTransferLine(
      ctx,
      {
        type: "inventory",
        stockTransferId: line.stockTransferId,
        stockTransferLineId: lineId,
        quantity,
        locationId,
        trackedEntityId
      },
      // The over-pick guard's refusal names what is left.
      (error) => getErrorMessage(error, "Failed to pick line")
    );
  }
});

/**
 * Unpick a stock transfer line.
 *
 * @remarks
 * Moves the line's picked stock back to its source storage unit. A serial-
 * or batch-tracked line needs its `trackedEntityId`. Unpicking a line of a
 * Completed transfer reopens the transfer (In Progress, or Released when no
 * other line is picked).
 *
 * @mcp
 */
export const unpickStockTransferLine = defineServiceFn({
  input: z.object({
    lineId: z.string(),
    locationId: z.string(),
    trackedEntityId: z.string().optional()
  }),
  permission: Permissions.Inventory.StockTransfers.Create,

  async run(ctx, { lineId, locationId, trackedEntityId }) {
    const line = await service.stockTransferLineOf(ctx, lineId);
    if (line instanceof Error) return line;
    if (
      !trackedEntityId &&
      (line.requiresSerialTracking || line.requiresBatchTracking)
    ) {
      return new ValidationError({ message: "Tracked entity not found" });
    }
    return service.postStockTransferLine(
      ctx,
      {
        type: line.requiresSerialTracking
          ? "unpickSerial"
          : line.requiresBatchTracking
            ? "unpickBatch"
            : "unpickInventory",
        stockTransferId: line.stockTransferId,
        stockTransferLineId: lineId,
        quantity: 0,
        locationId,
        trackedEntityId
      },
      () => "Failed to pick line"
    );
  }
});

/**
 * Pick a scanned serial unit or batch for a stock transfer line.
 *
 * @remarks
 * A serial scan moves one unit; a batch scan moves `quantity` of it, which
 * may not exceed what the line still has to pick. Refused when the line is
 * already fully picked, when the entity is already picked, or when the
 * transfer is Completed.
 *
 * @mcp
 */
export const pickStockTransferLineEntity = defineServiceFn({
  input: z.object({
    lineId: z.string(),
    trackedEntityId: z.string().min(1),
    quantity: z.number().positive(),
    locationId: z.string().min(1)
  }),
  permission: Permissions.Inventory.StockTransfers.Edit,

  async run(ctx, { lineId, trackedEntityId, quantity, locationId }) {
    const line = await service.stockTransferLineOf(ctx, lineId, {
      forPick: true
    });
    if (line instanceof Error) return line;

    const transferType = line.requiresBatchTracking ? "batch" : "serial";
    // The server function re-checks this under a row lock; refusing a full
    // line here saves the round trip and names the reason.
    const forward = resolveStockTransferPickForward({
      transferType,
      quantity,
      lineQuantity: Number(line.quantity ?? 0),
      pickedQuantity: Number(line.pickedQuantity ?? 0)
    });
    if (!forward.ok) return new RuleError({ message: forward.message });

    return service.postStockTransferLine(
      ctx,
      {
        type: transferType,
        stockTransferId: line.stockTransferId,
        stockTransferLineId: lineId,
        trackedEntityId,
        quantity: forward.quantity,
        locationId
      },
      // Its guard failures (over-pick, already picked) carry the reason.
      (error) => getErrorMessage(error, "Failed to pick line")
    );
  }
});

/**
 * Set one storage unit on stock transfer lines.
 *
 * @remarks
 * `fromStorageUnitId` or `toStorageUnitId`, on every line in `ids`. An empty
 * value clears it. A transfer that is not Draft is locked: reopen it first.
 * Storage rules run when the transfer is released, not here.
 *
 * @mcp
 */
export const updateStockTransferLines = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum(["fromStorageUnitId", "toStorageUnitId"]),
    value: z.string().nullable()
  }),
  permission: Permissions.Inventory.StockTransfers.Edit,

  async run(ctx, { ids, field, value }) {
    const refusal = await service.updateStockTransferLineStorageUnits(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, userId: ctx.auditUserId, ids, field, value }
    );
    if (refusal === "notFound") {
      return new NotFoundError({ message: "Stock transfer line not found" });
    }
    if (refusal === "locked") {
      return new RuleError({ message: service.STOCK_TRANSFER_LOCKED });
    }
    if (refusal === "putAwaySource") {
      return new RuleError({ message: service.PUT_AWAY_LINE_FIXED });
    }
    if (refusal === "same") {
      return new ValidationError({ message: SAME_STORAGE_UNIT_MESSAGE });
    }
    if (refusal === "unknownUnit") {
      return new ValidationError({
        message: "The storage unit is not at the transfer's location"
      });
    }
    return { ids };
  }
});

// ---------------------------------------------------------------------------
// Warehouse transfers
// ---------------------------------------------------------------------------
/** Every status but these commits the transfer plan. */
const WAREHOUSE_TRANSFER_COMMITS = new Set<string>([
  "To Ship and Receive",
  "To Ship",
  "To Receive",
  "Completed"
]);

/**
 * Set a warehouse transfer's status.
 *
 * @remarks
 * Confirming, shipping, receiving or completing commits the transfer plan:
 * storage rules run on the `warehouseTransfer` surface against each line's
 * destination, and a blocking rule returns its `violations` and `ruleNames`
 * and changes nothing (send `acknowledged: true` to continue past warnings).
 * Draft (reopen) and Cancelled are not commits and run no rules.
 *
 * @mcp
 */
export const setWarehouseTransferStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(warehouseTransferStatusType),
    acknowledged: z.boolean().default(false)
  }),
  permission: Permissions.Inventory.WarehouseTransfers.Edit,

  async run(ctx, { id, status, acknowledged }) {
    const transfer = await ctx.asCaller.supabase
      .from("warehouseTransfer")
      .select("id, status")
      .eq("id", id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (transfer.error) {
      return new InternalError({
        message: "Failed to load warehouse transfer",
        cause: transfer.error
      });
    }
    if (!transfer.data) {
      return new NotFoundError({
        message: service.WAREHOUSE_TRANSFER_NOT_FOUND
      });
    }

    if (WAREHOUSE_TRANSFER_COMMITS.has(status)) {
      const lines = await ctx.asSystem.supabase
        .from("warehouseTransferLine")
        .select("id, itemId, toStorageUnitId, toLocationId, quantity")
        .eq("transferId", id)
        .eq("companyId", ctx.company.id);
      const rules = await service.storageRuleViolations(
        ctx,
        ["warehouseTransfer"],
        (lines.data ?? []).map((line) => ({
          lineId: line.id,
          itemId: line.itemId,
          storageUnitId: line.toStorageUnitId,
          quantity: Number(line.quantity ?? 0),
          locationId: line.toLocationId
        }))
      );
      if (
        rules.violations.length > 0 &&
        isBlocked(rules.violations, acknowledged)
      ) {
        return rules satisfies Blocked;
      }
    }

    const update = await service.updateWarehouseTransferStatus(
      ctx.asCaller.supabase,
      id,
      status,
      ctx.auditUserId
    );
    if (update.error?.code === NOT_APPLIED_CODE) {
      return new RuleError({
        message: warehouseTransferStatus.refusal(transfer.data.status, status)
      });
    }
    if (update.error) {
      return new InternalError({
        message: "Failed to update warehouse transfer status",
        cause: update.error
      });
    }
    return { id, status };
  }
});
const warehouseTransferLineFields = {
  quantity: z.number().min(0.0001, "Quantity must be greater than 0"),
  fromStorageUnitId: z.string().optional(),
  toStorageUnitId: z.string().optional(),
  notes: z.string().optional()
};

/**
 * Add a line to a Draft warehouse transfer.
 *
 * @remarks
 * The line moves `quantity` of the item between the transfer's locations.
 * A transfer that is not Draft is locked: reopen it first.
 *
 * @mcp
 */
export const createWarehouseTransferLine = defineServiceFn({
  input: z.object({
    transferId: z.string(),
    itemId: z.string().min(1),
    unitOfMeasureCode: z.string().optional(),
    ...warehouseTransferLineFields
  }),
  permission: Permissions.Inventory.WarehouseTransfers.Edit,

  async run(ctx, { transferId, ...line }) {
    const transfer = await service.unlockedWarehouseTransfer(ctx, transferId);
    if (transfer instanceof Error) return transfer;

    const created = await service.upsertWarehouseTransferLine(
      ctx.asCaller.supabase,
      {
        ...line,
        transferId,
        fromLocationId: transfer.fromLocationId,
        toLocationId: transfer.toLocationId,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      }
    );
    if (created.error) {
      return new InternalError({
        message: "Failed to create warehouse transfer line",
        cause: created.error
      });
    }
    return { id: created.data.id };
  }
});
/**
 * Update a line of a Draft warehouse transfer.
 *
 * @remarks
 * Sets the line's quantity, storage units and notes. A transfer that is not
 * Draft is locked: reopen it first.
 *
 * @mcp
 */
export const updateWarehouseTransferLine = defineServiceFn({
  input: z.object({
    transferId: z.string(),
    id: z.string(),
    ...warehouseTransferLineFields
  }),
  permission: Permissions.Inventory.WarehouseTransfers.Edit,

  async run(ctx, { transferId, id, ...line }) {
    const transfer = await service.unlockedWarehouseTransfer(ctx, transferId);
    if (transfer instanceof Error) return transfer;
    const existing = await service.warehouseTransferLineOf(ctx, {
      transferId,
      id
    });
    if (existing instanceof Error) return existing;

    const updated = await service.upsertWarehouseTransferLine(
      ctx.asCaller.supabase,
      {
        id,
        ...line,
        updatedBy: ctx.auditUserId
      }
    );
    if (updated.error) {
      return new InternalError({
        message: "Failed to update warehouse transfer line",
        cause: updated.error
      });
    }
    return { id };
  }
});

/**
 * Delete a line of a Draft warehouse transfer.
 *
 * @remarks
 * A transfer that is not Draft is locked: reopen it first.
 *
 * @mcp destructive
 */
export const removeWarehouseTransferLine = defineServiceFn({
  input: z.object({ transferId: z.string(), id: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.Edit,

  async run(ctx, { transferId, id }) {
    const transfer = await service.unlockedWarehouseTransfer(ctx, transferId);
    if (transfer instanceof Error) return transfer;
    const existing = await service.warehouseTransferLineOf(ctx, {
      transferId,
      id
    });
    if (existing instanceof Error) return existing;

    const deleted = await service.deleteWarehouseTransferLine(
      ctx.asCaller.supabase,
      id
    );
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete warehouse transfer line",
        cause: deleted.error
      });
    }
    return { id };
  }
});

// ---------------------------------------------------------------------------
// Inventory counts and adjustments
// ---------------------------------------------------------------------------

/**
 * Create an inventory count.
 *
 * @remarks
 * Creates a Draft count at a location and snapshots its on-hand into count
 * lines: one per item, storage unit and tracked entity with stock history,
 * Rejected and Consumed lots left out. `storageUnitIds` and `itemType`
 * narrow what is counted. If the snapshot fails the count is deleted, so no
 * empty count is left behind.
 *
 * @mcp
 */
export const createInventoryCount = defineServiceFn({
  input: z.object({
    locationId: z.string().min(1),
    isBlind: z.boolean().default(false),
    notes: z.string().optional(),
    storageUnitIds: z.array(z.string()).optional(),
    itemType: z.enum(inventoryItemTypes).optional()
  }),
  permission: Permissions.Inventory.InventoryCount.Create,

  async run(ctx, { locationId, isBlind, notes, storageUnitIds, itemType }) {
    const companyId = ctx.company.id;
    const sequence = await getNextSequence(
      ctx.asCaller.supabase,
      "inventoryCount",
      companyId
    );
    if (sequence.error || !sequence.data) {
      return new InternalError({
        message: "Failed to generate inventory count id",
        cause: sequence.error
      });
    }

    // The scope it was generated with, recorded for a future "regenerate from
    // current stock while Draft". Not read back yet.
    const scope = {
      ...(storageUnitIds && storageUnitIds.length > 0
        ? { storageUnitIds }
        : {}),
      ...(itemType ? { itemFilter: { type: itemType } } : {})
    };

    const created = await service.insertInventoryCount(ctx.asCaller.supabase, {
      inventoryCountId: sequence.data as string,
      locationId,
      isBlind,
      notes: notes ?? null,
      scope,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create inventory count",
        cause: created.error
      });
    }

    // The header and the snapshot are not one transaction: a failed snapshot
    // deletes the header instead of leaving an empty Draft count.
    const inventoryCountId = created.data.id;
    const generated = await Result.tryPromise({
      try: () =>
        service.generateInventoryCountLines(ctx.asSystem.pg, {
          inventoryCountId,
          companyId,
          locationId,
          createdBy: ctx.auditUserId,
          storageUnitIds,
          itemType
        }),
      catch: (error) => error
    });
    if (generated.isErr()) {
      await service.deleteInventoryCount(
        ctx.asCaller.supabase,
        created.data.id,
        companyId
      );
      return new InternalError({
        message: "Failed to generate count lines",
        cause: generated.error
      });
    }
    return { id: created.data.id };
  }
});

/**
 * Put away a receipt's inspected stock.
 *
 * @remarks
 * Creates one stock transfer, linked to the receipt, that moves every passed
 * quantity still in the unit it was received into (the inspection storage
 * unit) and on no linked transfer: to the part's nettable default storage
 * unit, or with no To unit for stores to choose. Rejected and On Hold units
 * are never on it. Stores pick and complete it like any stock transfer; the
 * receipt's inspection status becomes Put Away once the picked quantity on
 * Completed linked transfers covers the passed quantity. A line with no To
 * unit must get one before it is picked. Refuses when nothing is ready. The
 * transfer is created Released, or Draft when a line has no To unit, for stores
 * to set it and release the transfer. Storage rules run on the `stockTransfer`
 * surface against each named destination first: a blocking rule returns its
 * `violations` and `ruleNames` and creates nothing; send `acknowledged: true`
 * to create past warnings.
 *
 * @mcp
 */
export const createReceiptPutAway = defineServiceFn({
  input: z.object({
    receiptId: z.string(),
    acknowledged: z.boolean().default(false)
  }),
  permission: Permissions.Inventory.StockTransfers.Create,

  async run(ctx, { receiptId, acknowledged }) {
    const receipt = await ctx.asSystem.supabase
      .from("receipt")
      .select("id, locationId, status")
      .eq("id", receiptId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (!receipt.data) return new NotFoundError({ message: RECEIPT_NOT_FOUND });
    if (receipt.data.status !== "Posted" || !receipt.data.locationId) {
      return new RuleError({ message: RECEIPT_NOT_PUT_AWAY_POSTED });
    }

    // The rules are read before the transaction (a REST read inside it would
    // hold its connection); the insert reads the lines again under the lock.
    const planned = await service.getReceiptPutAwayLines(
      ctx.asSystem.pg,
      ctx.company.id,
      receiptId
    );
    if (planned.length === 0) {
      return new RuleError({ message: NOTHING_TO_PUT_AWAY });
    }
    const locationId = receipt.data.locationId;
    const rules = await service.storageRuleViolations(
      ctx,
      ["stockTransfer"],
      planned
        .filter((line) => line.toStorageUnitId)
        .map((line) => ({
          lineId: line.receiptLineId,
          itemId: line.itemId,
          storageUnitId: line.toStorageUnitId,
          quantity: line.quantity,
          locationId: line.locationId ?? locationId
        }))
    );
    if (
      rules.violations.length > 0 &&
      isBlocked(rules.violations, acknowledged)
    ) {
      return rules satisfies Blocked;
    }

    const result = await service.insertReceiptPutAway(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      receiptId
    });
    if ("refusal" in result) {
      return new RuleError({
        message:
          result.refusal === "notPosted"
            ? RECEIPT_NOT_PUT_AWAY_POSTED
            : NOTHING_TO_PUT_AWAY
      });
    }
    return result.created;
  }
});

/**
 * Post a confirmed inventory count.
 *
 * @remarks
 * Only a Pending (confirmed) count posts. Each counted line's variance
 * against its snapshot is booked as an inventory adjustment, all in one
 * transaction: ledger entries, cost layers and the journal. Posted is
 * final. A count with lines that cannot post (a serial line counted as
 * anything but 0 or 1) is not posted and returns `invalidLineIds` with the
 * reason in `message`. A count may move stock held for inspection (it records
 * where the stock really is); `heldStockWarnings` names each part it found
 * outside its inspection unit, and untracked stock counted short in its
 * inspection unit, with `awaitingInspection` set for a serial or batch unit
 * whose inspection lot Quality has still to decide.
 *
 * @mcp
 */
export const postInventoryCount = defineServiceFn({
  input: z.object({ inventoryCountId: z.string() }),
  permission: Permissions.Inventory.InventoryCount.Edit,

  async run(ctx, { inventoryCountId }) {
    const header = await service.getInventoryCount(
      ctx.asCaller.supabase,
      inventoryCountId,
      ctx.company.id
    );
    if (header.data?.status !== "Pending") {
      return new RuleError({
        message: "Only a confirmed (pending) count can be made effective"
      });
    }

    const posted = await invokePosting(
      ctx,
      "post-inventory-count",
      { inventoryCountId },
      service.postInventoryCount
    );
    // A count that cannot post names the lines to fix, so the page can mark
    // them; the count stays Pending.
    if (posted.error instanceof service.InvalidCountLines) {
      // Annotated, not a bare literal: two literals returned from one body
      // get each other's keys as optional nulls in the published schema.
      const lines: { invalidLineIds: string[]; message: string } = {
        invalidLineIds: posted.error.invalidLineIds,
        message: posted.error.message
      };
      return lines;
    }
    if (posted.error) {
      return withFailureMessage(posted.error, "Failed to post inventory count");
    }
    // The count is already posted: a failed read only loses the warning.
    const held = await Result.tryPromise({
      try: () =>
        service.heldStockMovedByCount(
          ctx.asSystem.pg,
          ctx.company.id,
          inventoryCountId,
          posted.data?.heldTrackedEntityIds ?? []
        ),
      catch: (error) => error
    });
    const heldStockWarnings: service.HeldStockWarning[] = held
      .tapError((error) =>
        logger.error("Failed to read the held stock a posted count moved", {
          companyId: ctx.company.id,
          inventoryCountId,
          error
        })
      )
      .unwrapOr([]);
    return { inventoryCountId, heldStockWarnings };
  }
});

/**
 * Adjust an item's stock.
 *
 * @remarks
 * A positive or negative adjustment, a set quantity, a scrap (with its scrap
 * reason) or an unscrap of a Scrapped tracked entity of the item. It writes
 * the ledger entry, updates the tracked entity, maintains cost layers and
 * posts the journal in one transaction. Stock held for inspection is refused first.
 * Then storage rules run on the `inventoryAdjustment` surface and, when a
 * storage unit is named, on `pick`
 * (a decrease or scrap) or `place` (an increase or unscrap): a blocking rule
 * returns its `violations` and `ruleNames` and changes nothing; send
 * `acknowledged: true` to adjust past warnings. When a scrap approval rule
 * applies to a scrap's estimated value, only an approver at that tier may
 * record it, and an API key is refused.
 *
 * Every adjustment but an unscrap needs `locationId`; an unscrap resolves its
 * location, bin and cost from the original scrap.
 *
 * The stock of a Serial or Batch item is always a serial or lot, as on the
 * quantities page. Without `trackedEntityId`, an increase (a positive
 * adjustment, or a set quantity) creates a new one numbered `readableId`
 * with that quantity, even when a lot with that number exists; a decrease
 * takes the one numbered `readableId` in `storageUnitId` (with no number,
 * stock with no number in the unit, else the unit's only serial or lot); a
 * scrap, and a move to another storage unit (`originalStorageUnitId`), need
 * `trackedEntityId`; an unscrap without it restores stock with no serial or
 * lot. A `trackedEntityId` that names no serial or lot is a new one, as the
 * page sends: an increase creates it, a decrease is taken as above, and a
 * move is refused. A serial item moves one unit at a time, and an increase
 * that would give a serial more than one unit is refused.
 *
 * The posting date is today in the company's time zone; there is no other.
 * An increase is valued at the item's current cost: its standard cost
 * (Standard), its unit cost (Average), or the average of its open cost
 * layers, else its unit cost (FIFO, LIFO). To value opening stock at another
 * cost, set the item's cost first. A decrease relieves cost by the costing
 * method, and an unscrap restores the cost the scrap took.
 *
 * @param quantity - A positive magnitude: `adjustmentType` says which way stock moves. For a set quantity, the quantity on hand to reach.
 * @param trackedEntityId - The serial or lot to adjust: one of this item with stock at `locationId`. Leave it out for a new serial or lot, and for an item that is not Serial or Batch.
 * @param readableId - The serial or batch number. It numbers a new serial or lot, finds the one a decrease takes when `trackedEntityId` is left out, and renames the one `trackedEntityId` names.
 * @param expirationDate - The expiry of the serial or lot (YYYY-MM-DD). A new one left without takes the item's fixed-duration shelf life; a change to an existing one is kept in its history.
 * @param projectId - The project that owns untracked stock or a new serial or lot: a project that keeps project stock. Left out, common stock. An existing serial or lot stays with its owner.
 *
 * @mcp
 */
export const adjustInventory = defineServiceFn({
  input: z
    .object({
      itemId: z.string().min(1),
      adjustmentType: z.enum(inventoryAdjustmentTypes),
      quantity: z.number().min(0),
      locationId: z.string().optional(),
      storageUnitId: z.string().optional(),
      originalStorageUnitId: z.string().optional(),
      trackedEntityId: z.string().optional(),
      readableId: z.string().optional(),
      expirationDate: z.string().optional(),
      comment: z.string().optional(),
      scrapReasonId: z.string().optional(),
      unscrapOfItemLedgerId: z.string().optional(),
      // The stock owner the quantities page sends for a row in project stock.
      projectId: z.string().optional(),
      acknowledged: z.boolean().default(false)
    })
    .refine((d) => d.adjustmentType !== "Scrap" || !!d.scrapReasonId, {
      path: ["scrapReasonId"],
      message: "Scrap reason is required"
    })
    .refine((d) => d.adjustmentType === "Unscrap" || !!d.locationId, {
      path: ["locationId"],
      message: "Location is required"
    }),
  // The adjustment route's gate, and the update the posting itself requires.
  permission: Permissions.Inventory.Quantities.Edit,

  async run(ctx, { acknowledged, ...adjustment }) {
    const refused = await service.refuseTrackedAdjustment(ctx, adjustment);
    if (refused) return refused;

    // Checked on what the caller sent: the posting gives a new serial or lot
    // its id, so the untracked branch still runs when none is named.
    const held = await service.inspectionHoldAdjustmentRefusal(
      ctx.asSystem.pg,
      ctx.company.id,
      adjustment
    );
    if (held) return new RuleError({ message: held });

    const line = [
      {
        lineId: adjustment.itemId,
        itemId: adjustment.itemId,
        storageUnitId: adjustment.storageUnitId ?? null,
        quantity: Number(adjustment.quantity ?? 0),
        locationId: adjustment.locationId ?? null
      }
    ];
    const rules = await service.storageRuleViolations(
      ctx,
      service.adjustmentRuleSurfaces(
        adjustment.adjustmentType,
        adjustment.storageUnitId
      ),
      line
    );
    const violations = dedupeViolations(rules.violations);
    if (violations.length > 0 && isBlocked(violations, acknowledged)) {
      return { violations, ruleNames: rules.ruleNames } satisfies Blocked;
    }

    // After the storage rules, so a warning sent back to be acknowledged
    // records no approval. Only an approver at the scrap's tier records it.
    const approval =
      adjustment.adjustmentType === "Scrap"
        ? await approveErpScrap(ctx, {
            type: "item",
            itemId: adjustment.itemId,
            quantity: adjustment.quantity,
            trackedEntityId: adjustment.trackedEntityId,
            scrapReasonId: adjustment.scrapReasonId,
            notes: adjustment.comment
          })
        : { scrapRequestId: null, quantity: null };
    if (isServiceError(approval)) return approval;

    // A scrap met against the rules posts the quantity it was valued at,
    // approved or under every tier: a whole tracked entity (quantity 0) is
    // resolved once, so it cannot grow past the tier in between.
    const posted = await invokePosting(
      ctx,
      "post-inventory-adjustment",
      approval.quantity !== null
        ? { ...adjustment, quantity: approval.quantity }
        : adjustment,
      service.postInventoryAdjustment
    );
    await settleErpScrapApproval(
      ctx,
      approval.scrapRequestId,
      posted.error ? { error: posted.error } : "written"
    );
    if (posted.error) {
      return withFailureMessage(
        posted.error,
        "Failed to create manual inventory adjustment"
      );
    }
    return { itemLedgerId: posted.data.itemLedger?.id ?? null };
  }
});

// ---------------------------------------------------------------------------
// Storage units
// ---------------------------------------------------------------------------

/**
 * Delete a storage unit.
 *
 * @remarks
 * A unit with nested units is refused unless `cascade` is set, which deletes
 * the whole subtree.
 *
 * @mcp destructive
 */
export const removeStorageUnit = defineServiceFn({
  input: z.object({
    storageUnitId: z.string(),
    cascade: z.boolean().default(false)
  }),
  permission: Permissions.Inventory.StorageUnits.Full,

  async run(ctx, { storageUnitId, cascade }) {
    const unit = await ctx.asCaller.supabase
      .from("storageUnit")
      .select("id")
      .eq("id", storageUnitId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (unit.error) {
      return new InternalError({
        message: "Failed to delete storage unit",
        cause: unit.error
      });
    }
    if (!unit.data) {
      return new NotFoundError({
        message: "The storage unit could not be found"
      });
    }

    const deleted = cascade
      ? await service.deleteStorageUnitCascade(
          ctx.asCaller.supabase,
          storageUnitId
        )
      : await service.deleteStorageUnit(ctx.asCaller.supabase, storageUnitId);
    if (deleted.error) {
      return new InternalError({
        message: "Failed to delete storage unit",
        cause: deleted.error
      });
    }
    return { storageUnitId, cascade };
  }
});

// ---------------------------------------------------------------------------
// Picking lists
// ---------------------------------------------------------------------------

/**
 * Set a picking list's status.
 *
 * @remarks
 * Reopening a Completed, Partial or Cancelled list needs the inventory delete
 * permission. Finishing (Completed) checks the lines first: with lines left
 * unpicked, the company's incomplete picking list policy refuses (`error`) or
 * returns `needsAcknowledgement` with those lines until the call is repeated
 * with `acknowledged` (`warn`). A list with unpicked or short lines finishes
 * Partial, not Completed.
 *
 * @mcp
 */
export const setPickingListStatus = defineServiceFn({
  input: z.object({
    pickingListId: z.string(),
    status: z.enum(pickingListStatusType),
    acknowledged: z.boolean().optional()
  }),
  permission: Permissions.Inventory.PickingLists.Edit,

  async run(ctx, { pickingListId, status, acknowledged }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const current = await client
      .from("pickingList")
      .select("status")
      .eq("id", pickingListId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to read the picking list",
        cause: current.error
      });
    }
    if (!current.data)
      return new NotFoundError({ message: "Picking list not found" });

    if (
      isPickingListLocked(current.data.status) &&
      !isPickingListLocked(status)
    ) {
      const lacking = ctx.lacks(Permissions.Inventory.PickingLists.Full);
      if (lacking) return lacking;
    }

    let finalStatus = status;
    if (status === "Completed") {
      const [lines, settings] = await Promise.all([
        service.getUnresolvedPickingListLines(client, pickingListId, companyId),
        getCompanySettings(client, companyId)
      ]);
      if (lines.error) {
        return new InternalError({
          message: "Failed to check picking list lines",
          cause: lines.error
        });
      }
      // Fail closed: an unreadable policy must not fall back to the
      // bypassable 'warn' default.
      if (settings.error || !settings.data) {
        return new InternalError({
          message: "Failed to read the picking list completion policy",
          cause: settings.error
        });
      }
      const finish = finishPickingList({
        unresolvedItemNames: lines.unresolved.map((line) => line.itemName),
        hasShort: lines.hasShort,
        policy: settings.data.incompletePickingListPolicy,
        acknowledged: acknowledged ?? false
      });
      if (finish.outcome === "refuse")
        return new RuleError({ message: finish.message });
      if (finish.outcome === "ask") {
        return {
          needsAcknowledgement: true as const,
          unresolvedLines: lines.unresolved
        };
      }
      finalStatus = finish.status;
    }

    const update = await service.updatePickingListStatus(
      client,
      pickingListId,
      finalStatus,
      ctx.auditUserId
    );
    if (update.error?.code === NOT_APPLIED_CODE) {
      return new RuleError({
        message: pickingListStatus.refusal(current.data.status, finalStatus)
      });
    }
    if (update.error) {
      return new InternalError({
        message: "Failed to update picking list status",
        cause: update.error
      });
    }

    if (finalStatus === "Completed" || finalStatus === "Partial") {
      // Partial means a line could not be filled: the material-availability
      // half of job cycle time. The status is the discriminator, so a list
      // that goes Partial and later Completed records both.
      trackWorkEvent(
        "picking_list_completed",
        {
          companyId,
          userId: ctx.auditUserId,
          pickingListId,
          finalStatus,
          source: "erp"
        },
        { discriminator: finalStatus }
      );
    }

    // After the status write, so a print failure never blocks the change.
    await service.printTravelersOnStart(ctx, pickingListId);

    return { pickingListId, status: finalStatus };
  }
});

/**
 * Ask for material at a job operation.
 *
 * @remarks
 * Opens a material request at the operation's work center, at that work
 * center's location. Name the item, describe what is needed in the note, or
 * both: a request with neither is refused. The MES "Need material" button
 * writes through the same building block for any operator.
 *
 * @param jobOperationId - The job operation that needs the material.
 * @param itemId - The item it needs, when known.
 * @param jobMaterialId - The job's material line the item replaces, when
 * the item is on the job. Resolving issues to that line.
 * @param quantity - How much is needed.
 * @param note - What is needed, in the requester's words.
 *
 * @returns The new request's `materialRequestId`.
 *
 * @mcp
 */
export const createMaterialRequest = defineServiceFn({
  input: z.object({
    jobOperationId: z.string().min(1),
    itemId: z.string().optional(),
    jobMaterialId: z.string().optional(),
    quantity: z.number().positive().optional(),
    note: z.string().optional()
  }),
  permission: Permissions.Inventory.PickingLists.Create,
  async run(ctx, { jobOperationId, itemId, jobMaterialId, quantity, note }) {
    const created = await materialRequests.createMaterialRequest(
      ctx.asCaller.supabase,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        jobOperationId,
        itemId: itemId ?? null,
        jobMaterialId: jobMaterialId ?? null,
        quantity: quantity ?? null,
        note: note ?? null
      }
    );
    if (created.error || !created.data) {
      return new RuleError({
        message: created.error ?? "The material request could not be created"
      });
    }
    return { materialRequestId: created.data.id };
  }
});

/**
 * Dismiss an open material request.
 *
 * @remarks
 * Takes a request off the line feeder's board without delivering anything:
 * not needed any more, a duplicate, or asked by mistake. The reason is stored
 * with the request. A request already resolved or dismissed is refused.
 *
 * @param materialRequestId - The request to dismiss.
 * @param reason - Why it is dismissed.
 *
 * @mcp
 */
export const dismissMaterialRequest = defineServiceFn({
  input: z.object({
    materialRequestId: z.string().min(1),
    reason: z.string().trim().min(1, "A reason is required").max(500)
  }),
  permission: Permissions.Inventory.PickingLists.Edit,
  async run(ctx, { materialRequestId, reason }) {
    // No API caller updates a request: the gate above is the check.
    const dismissed = await materialRequests.dismissMaterialRequest(
      ctx.asSystem.supabase,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        materialRequestId,
        reason,
        at: datetime.timestamp()
      }
    );
    if (!dismissed.data) {
      return service.materialRequestRefusal(
        ctx,
        dismissed,
        "The material request could not be dismissed"
      );
    }
    return { materialRequestId: dismissed.data.id };
  }
});

/**
 * Cancel one of your own open material requests.
 *
 * @remarks
 * The requester no longer needs what they asked for, as one cancels a
 * purchase requisition. Nothing is delivered. Only the person who raised the
 * request cancels it; anyone else's reads as not found. A request already
 * closed is refused.
 *
 * @param materialRequestId - The request to cancel.
 *
 * @mcp
 */
export const cancelMaterialRequest = defineServiceFn({
  input: z.object({ materialRequestId: z.string().min(1) }),
  // Whoever may raise a request may take their own back.
  permission: Permissions.Inventory.PickingLists.Create,
  async run(ctx, { materialRequestId }) {
    // The write matches the requester, so no other check is needed.
    const cancelled = await materialRequests.cancelMaterialRequest(
      ctx.asSystem.supabase,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        materialRequestId,
        at: datetime.timestamp()
      }
    );
    if (!cancelled.data) {
      return service.materialRequestRefusal(
        ctx,
        cancelled,
        "The material request could not be cancelled"
      );
    }
    return { materialRequestId: cancelled.data.id };
  }
});

/**
 * Resolve an open material request, delivering what it asks for or closing it.
 *
 * @remarks
 * With `storageUnitId` and `quantity`, issues that much of an untracked part
 * from the bin to the request's job operation and resolves the request in one
 * transaction; a bin that holds less is refused. With `trackedEntities`,
 * consumes those serials or batches, from the warehouse bins they are in,
 * into the unit the request names, as a station scan does. Without either,
 * closes the request and moves no stock: for a note-only request, a serial or
 * batch part with no unit named, or a part brought from elsewhere. A request
 * already resolved posts nothing; one dismissed or cancelled is refused. The
 * MES line feeder delivers through the same posting.
 *
 * @param materialRequestId - The request to resolve.
 * @param storageUnitId - The bin to deliver an untracked part from; omit to close without delivering.
 * @param quantity - How much of it to deliver; only with `storageUnitId`.
 * @param trackedEntities - The serials or batches to deliver, each with its quantity; not with `storageUnitId`.
 *
 * @mcp
 */
export const resolveMaterialRequest = defineServiceFn({
  input: z.object({
    materialRequestId: z.string().min(1),
    storageUnitId: z.string().min(1).optional(),
    quantity: z.number().positive().optional(),
    trackedEntities: z
      .array(
        z.object({
          trackedEntityId: z.string().min(1),
          quantity: z.number().positive()
        })
      )
      .min(1)
      .optional()
  }),
  permission: Permissions.Inventory.PickingLists.Edit,
  async run(ctx, input) {
    const resolved = await invokePosting(
      ctx,
      "issue",
      { type: "resolveMaterialRequest", ...input },
      service.issueMaterial
    );
    if (resolved.error) {
      return resolved.error.status < 500
        ? resolved.error
        : new InternalError({
            message: "Failed to resolve the material request",
            cause: resolved.error
          });
    }
    return { materialRequestId: input.materialRequestId };
  }
});

/**
 * List material requests: what the line asked for, and what became of it.
 *
 * @remarks
 * One row per request, of every status, newest first. A row names who asked
 * and when; the item, quantity and unit, or the note of a request for
 * something not on file; the job, the part it builds, the operation, work
 * center and location; and how it ended: delivered quantity, who resolved it,
 * the dismissal reason, and the minutes from request to resolve. `onBom` is
 * false for an item the job's bill of materials does not list: a part the
 * line needs that the BOM may be missing. A request with no item (a note
 * only) has no `onBom`. Filter and sort on any returned field, such as
 * `createdAt`, `status`, `jobItemId` or `onBom`.
 *
 * @param search - Words to match in the item, the note, the job or the part it builds.
 *
 * @mcp
 */
export const getMaterialRequests = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMaterialRequests(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Count material requests by the part being built and the item asked for.
 *
 * @remarks
 * Groups the requests raised in a date range by the part the job builds and
 * the item requested, most requested first. Each row gives the request
 * count, the total quantity requested and delivered, how many jobs asked,
 * when it was last asked for, and `offBomCount`: the requests for an item the
 * job's bill of materials does not list. A part asked for again and again
 * off the BOM is one the BOM may need. Requests for something not on file
 * (a note only) group into a row with no item for their part. Quantities are
 * in the item's unit of measure.
 *
 * @param from - The first day, `YYYY-MM-DD`, in the company's time zone.
 * @param to - The last day, `YYYY-MM-DD`, in the company's time zone; included.
 * @param locationId - Only requests raised at this location.
 * @param statuses - Only requests in these statuses. Leave out to count every request; leave out `Dismissed` and `Cancelled` to drop ones raised by mistake.
 *
 * @mcp
 */
export const getMaterialRequestSummary = defineServiceFn({
  input: z.object({
    from: z.iso.date("Use a real date in YYYY-MM-DD form"),
    to: z.iso.date("Use a real date in YYYY-MM-DD form"),
    locationId: z.string().min(1).optional(),
    statuses: z.array(z.enum(materialRequestStatus.states)).min(1).optional(),
    limit: z
      .number()
      .int()
      .positive()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().min(0).default(0)
  }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    if (parseDate(input.from).compare(parseDate(input.to)) > 0) {
      return new ValidationError({
        message: "The range must start on or before its end"
      });
    }
    return paged(
      ctx,
      await service.getMaterialRequestSummary(
        ctx.asCaller.supabase,
        ctx.company.id,
        input
      )
    );
  }
});

/**
 * Update a Draft picking list's details.
 *
 * @remarks
 * Location, assignee, due date, notes and custom fields. A list past Draft is
 * locked: reopen it first.
 *
 * @mcp
 */
export const updatePickingList = defineServiceFn({
  input: z.object({
    pickingListId: z.string(),
    locationId: z.string().min(1),
    assignee: z.string().optional(),
    dueDate: z.string().optional(),
    notes: optionalTiptapDoc,
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Inventory.PickingLists.Edit,

  async run(ctx, { pickingListId, customFields, ...fields }) {
    const existing = await service.getPickingList(
      ctx.asCaller.supabase,
      pickingListId
    );
    if (existing.error || !existing.data) {
      return new NotFoundError({
        message: "Picking list not found",
        cause: existing.error
      });
    }
    if (existing.data.status !== "Draft") {
      return new RuleError({
        message: "Cannot modify a locked picking list. Reopen it first."
      });
    }

    const updated = await service.upsertPickingList(ctx.asCaller.supabase, {
      id: pickingListId,
      pickingListId: existing.data.pickingListId,
      ...fields,
      updatedBy: ctx.auditUserId,
      customFields: customFields as NonNullable<Json> | undefined
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to update picking list",
        cause: updated.error
      });
    }
    return { pickingListId };
  }
});

const pickingListLineInput = {
  pickingListId: z.string(),
  pickingListLineId: z.string()
};

/**
 * Pick a picking list line, or mark it short.
 *
 * @remarks
 * Sets the line's picked quantity (0 unpicks); with `markShort` the line is
 * Short at that quantity. The line must be on the list.
 *
 * @mcp
 */
export const pickPickingListLineChecked = defineServiceFn({
  input: z.object({
    ...pickingListLineInput,
    quantity: z.number().min(0),
    markShort: z.boolean().optional()
  }),
  permission: Permissions.Inventory.PickingLists.Edit,

  async run(ctx, { pickingListId, pickingListLineId, quantity, markShort }) {
    const owned = await refuseUnlessOwned(ctx, "pickingListLine", {
      id: pickingListLineId,
      pickingListId
    });
    if (owned) return owned;

    const result = await service.pickPickingListLine(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        pickingListLineId,
        quantity,
        markShort,
        userId: ctx.auditUserId,
        companyId: ctx.company.id
      }
    );
    if (result.error) return service.pickRefusal(ctx, result.error);

    // The pick can move the list out of Draft (the status trigger), which
    // starts it. After the pick, so a print failure never blocks it.
    await service.printTravelersOnStart(ctx, pickingListId);

    return result.data;
  }
});

/**
 * Pick a serial or batch for a picking list line, or put it back.
 *
 * @remarks
 * Picks `quantity` of the tracked entity (from `fromStorageUnitId` when
 * given) onto the line; with `unpick` the entity's pick is undone. The line
 * must be on the list.
 *
 * @mcp
 */
export const pickPickingListLineEntity = defineServiceFn({
  input: z.object({
    ...pickingListLineInput,
    trackedEntityId: z.string(),
    fromStorageUnitId: z.string().nullable().optional(),
    quantity: z.number().min(0),
    unpick: z.boolean().optional()
  }),
  permission: Permissions.Inventory.PickingLists.Edit,

  async run(
    ctx,
    {
      pickingListId,
      pickingListLineId,
      trackedEntityId,
      fromStorageUnitId,
      quantity,
      unpick
    }
  ) {
    const owned = await refuseUnlessOwned(ctx, "pickingListLine", {
      id: pickingListLineId,
      pickingListId
    });
    if (owned) return owned;

    const result = await service.setPickingListLineTrackedEntity(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        pickingListLineId,
        trackedEntityId,
        fromStorageUnitId: fromStorageUnitId ?? null,
        quantity,
        unpick: unpick ?? false,
        userId: ctx.auditUserId,
        companyId: ctx.company.id
      }
    );
    if (result.error) return service.pickRefusal(ctx, result.error);

    // The pick can move the list out of Draft (the status trigger), which
    // starts it. After the pick, so a print failure never blocks it.
    await service.printTravelersOnStart(ctx, pickingListId);

    return result.data;
  }
});
// ---------------------------------------------------------------------------
// Kanbans
// ---------------------------------------------------------------------------

/** What a kanban scan did, for the caller to open. */
export type KanbanScan =
  /** A Make kanban that already has a job: the collision page. */
  | { type: "collision" }
  /**
   * The job it made. `operationId` is its first operation when the kanban
   * releases the job; `startAs` how to start it when the kanban starts it.
   * `message` says why the job was not released, or that its method could
   * not be copied.
   */
  | {
      type: "job";
      jobId: string;
      operationId: string | null;
      startAs: "Setup" | "Labor" | "Machine" | null;
      message: string | null;
    }
  | { type: "purchaseOrder"; purchaseOrderId: string }
  | { type: "stockTransfer"; stockTransferId: string };

/**
 * Replenish a kanban: what scanning its card does.
 *
 * @remarks
 * Make: creates a Hard Deadline job for the kanban's item and quantity, due
 * after the item's lead time, copies the item's method and links the job to
 * the kanban; with auto-release it runs the release checks, then releases the
 * job (`releaseCheckedJobs`) and runs the location's schedule. A job that
 * fails the checks, or whose method could not be copied, stays Draft and
 * `message` names the problems. A kanban that already has a job is a
 * collision. Buy: adds a line to the supplier's open Draft or Planned purchase
 * order, or a new Draft one, priced from the supplier part in the order's
 * currency. Transfer: releases a stock transfer to the kanban's storage unit
 * (`kanban-replenish`, as the scanner). Any employee may scan a card. An API
 * key needs Edit on inventory.kanbans; for a Make kanban, Create on
 * production.jobs (Edit when it auto-releases); for a Buy kanban, Create on
 * purchasing.purchaseOrders.
 *
 * @param kanbanId - The kanban's id (`id`, not the printed `kanbanId`); see
 *   `inventory_getKanbans`.
 * @returns What the scan made: `collision`, the `job` (with its first
 *   operation when released), the `purchaseOrder` or the `stockTransfer`.
 *
 * @mcp
 */
export const scanKanban = defineServiceFn({
  input: z.object({ kanbanId: z.string() }),
  // The card's route admits every employee. A key's pages are checked in
  // `run`, because they depend on the card: a Make card needs production.jobs
  // and creates its job as the system, a Buy card purchasing.purchaseOrders.
  permission: "employee",

  async run(ctx, { kanbanId }): Promise<KanbanScan | ServiceError> {
    const refusedKey = refuseKeyWithout(
      ctx,
      Permissions.Inventory.Kanbans.Edit
    );
    if (refusedKey) return refusedKey;

    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const kanban = await service.getKanban(client, kanbanId, companyId);
    if (kanban.error || !kanban.data) {
      return new NotFoundError({
        message: "Kanban is not active",
        cause: kanban.error
      });
    }
    const card = kanban.data;

    // A key needs the page the app's own route needs for what the card
    // makes, before anything is read or written. A Make card creates its
    // job, and with auto-release releases it, as the system. A Buy card
    // writes as the key, but RLS refuses a new order only after its number
    // is taken.
    const cardPermission = service.kanbanKeyGate(card);
    const refusedCard = cardPermission
      ? refuseKeyWithout(ctx, cardPermission)
      : null;
    if (refusedCard) return refusedCard;

    // replenishKanban checks a Transfer card's units itself, for scans and
    // level checks alike.
    if (card.replenishmentSystem !== "Transfer") {
      const refused = await service.refuseNonNettableKanbanUnits(ctx, [
        card.storageUnitId
      ]);
      if (refused) return refused;
    }

    /** No one at a kanban card can choose a purchase order, so unlike
     *  `releaseJobs` the supplier's newest Draft or Planned Outside Processing
     *  PO in its currency is reused rather than a blocker. */
    async function releaseKanbanJob(
      jobId: string,
      locationId: string
    ): Promise<{ released: boolean; message: string | null }> {
      const job = await serviceRole
        .from("job")
        .select("jobId")
        .eq("id", jobId)
        .eq("companyId", companyId)
        .single();
      const readiness = await getJobReleaseReadiness(
        serviceRole,
        [jobId],
        companyId,
        serviceRole
      );
      const ready = readiness.data?.jobs[0];
      if (job.error || readiness.error || !ready) {
        logger.error("Failed to check a kanban job for release", {
          companyId,
          jobId,
          error: job.error ?? readiness.error
        });
        return {
          released: false,
          message: `${job.data?.jobId ?? "The job"} was created but could not be checked for release. Release it from the job.`
        };
      }

      const problems = jobReleaseProblems(ready);
      if (problems.length > 0) {
        return {
          released: false,
          message: `${job.data.jobId} was created but not released: ${problems.join("; ")}`
        };
      }

      // As the system, like the job it releases: the scanner may not hold
      // production update, and the status write runs on the caller's client.
      const system = createServiceContext({
        actor: { type: "system", onBehalfOf: userId },
        company: ctx.company,
        origin: ctx.origin,
        caller: serviceRole,
        system: () => serviceRole,
        pg: () => ctx.asSystem.pg,
        kv: () => ctx.kv
      });
      const result = await releaseCheckedJobs(system, {
        jobIds: [jobId],
        purchaseOrdersBySupplierId: Object.fromEntries(
          (readiness.data?.suppliers ?? []).map((supplier) => [
            supplier.supplierId,
            [...supplier.draftPurchaseOrders].sort((a, b) =>
              b.purchaseOrderId.localeCompare(a.purchaseOrderId)
            )[0]?.id ?? "new"
          ])
        ),
        source: "kanban"
      });
      const failure = result.isErr() ? result.error : result.value.failure;
      const value = result.isOk() ? result.value : null;
      const released = value?.releasedJobIds.includes(jobId) ?? false;
      if (failure) {
        logger.error("Failed to release a kanban job", {
          companyId,
          jobId,
          error: failure
        });
      }
      for (const warning of value?.warnings ?? []) {
        logger.warning("A kanban job was released with a warning", {
          companyId,
          jobId,
          warning: warning.message
        });
      }

      // After the status is persisted: the scheduler only places released jobs.
      if (released) {
        const scheduled = await Result.tryPromise({
          try: () =>
            runLocationSchedule({
              db: ctx.asSystem.pg,
              client: serviceRole,
              locationId,
              companyId,
              userId
            }),
          catch: (error) => error
        });
        if (scheduled.isErr()) {
          logger.error("Failed to schedule a kanban job", {
            companyId,
            jobId,
            error: scheduled.error
          });
        }
      }

      return {
        released,
        message: failure ? `${job.data.jobId}: ${failure.message}` : null
      };
    }

    if (card.replenishmentSystem === "Make") {
      if (card.jobReadableId) return { type: "collision" };
      if (!card.itemId)
        return new RuleError({ message: "Failed to create job" });

      const [manufacturing, defaultStorageUnit] = await Promise.all([
        getItemReplenishment(client, card.itemId, companyId),
        getDefaultStorageUnitForJob(
          client,
          card.itemId,
          card.locationId!,
          companyId
        )
      ]);

      // No location on the kanban → the company calendar.
      const startDate = datetime.today(
        card.locationId
          ? await getLocationTimeZone(client, card.locationId, companyId)
          : await getCompanyTimeZone(client, companyId)
      );
      const dueDate = startDate
        .add({ days: manufacturing.data?.leadTime ?? DEFAULT_LEAD_TIME_DAYS })
        .toString();

      const createdJob = await insertJob(
        serviceRole,
        ctx.asSystem.pg,
        {
          itemId: card.itemId,
          quantity: card.quantity!,
          locationId: card.locationId!,
          storageUnitId: card.storageUnitId || defaultStorageUnit || undefined,
          unitOfMeasureCode: card.purchaseUnitOfMeasureCode!,
          deadlineType: "Hard Deadline",
          startDate: startDate.toString(),
          dueDate,
          companyId,
          createdBy: userId
        },
        { skipMethod: true, skipRecalculate: true, source: "kanban" }
      );
      if (createdJob.error || !createdJob.data) {
        return new InternalError({
          message: "Failed to create job",
          cause: createdJob.error
        });
      }
      const jobId = createdJob.data.id;

      const [method, associated] = await Promise.all([
        upsertJobMethod(serviceRole, ctx.asSystem.pg, "itemToJob", {
          sourceId: card.itemId,
          targetId: jobId,
          companyId,
          userId,
          configuration: undefined
        }),
        updateKanbanJob(serviceRole, {
          id: card.id!,
          jobId,
          companyId,
          userId
        })
      ]);
      if (associated.error) {
        return new InternalError({
          message: "Failed to associate kanban with job",
          cause: associated.error
        });
      }

      if (method.error) {
        logger.error("Kanban operation failed", { error: method.error });
      }
      const release = method.error
        ? {
            released: false,
            message: `${createdJob.data.jobId} was created, but its method could not be copied. Use Get Method on the job before releasing it.`
          }
        : card.autoRelease
          ? await releaseKanbanJob(jobId, card.locationId!)
          : { released: false, message: null };

      const operation = release.released
        ? await getActiveJobOperationByJobId(client, jobId, companyId)
        : null;
      if (!operation) {
        return {
          type: "job",
          jobId,
          operationId: null,
          startAs: null,
          message: release.message
        };
      }
      const startAs = !card.autoStartJob
        ? null
        : operation.setupTime
          ? "Setup"
          : operation.machineTime && !operation.laborTime
            ? "Machine"
            : "Labor";
      return {
        type: "job",
        jobId,
        operationId: operation.id,
        startAs,
        message: release.message
      };
    }

    if (card.replenishmentSystem === "Buy") {
      const existing = await client
        .from("purchaseOrder")
        .select("id, currencyCode, exchangeRate")
        .eq("supplierId", card.supplierId!)
        .in("status", ["Planned", "Draft"])
        .eq("companyId", companyId)
        .maybeSingle();

      let purchaseOrderId = existing.data?.id;
      let orderCurrencyCode = existing.data?.currencyCode ?? null;
      let orderExchangeRate = existing.data?.exchangeRate ?? 1;

      if (!purchaseOrderId) {
        const created = await insertPurchaseOrder(client, {
          supplierId: card.supplierId!,
          defaultSupplierParty: true,
          status: "Draft",
          purchaseOrderType: "Purchase",
          companyId,
          companyGroupId: ctx.company.groupId,
          createdBy: userId
        });
        if (created.error || !created.data) {
          return new InternalError({
            message: "Failed to create purchase order",
            cause: created.error
          });
        }
        purchaseOrderId = created.data.id;
        orderCurrencyCode = null;
        orderExchangeRate = created.data.exchangeRate;
      }

      const [item, supplierPart, pickMethod, company] = await Promise.all([
        client
          .from("item")
          .select(
            "name, readableIdWithRevision, type, unitOfMeasureCode, itemCost(unitCost), itemReplenishment(purchasingUnitOfMeasureCode, conversionFactor, leadTime)"
          )
          .eq("id", card.itemId!)
          .eq("companyId", companyId)
          .single(),
        client
          .from("supplierPart")
          .select("*")
          .eq("itemId", card.itemId!)
          .eq("companyId", companyId)
          .eq("supplierId", card.supplierId!)
          .maybeSingle(),
        client
          .from("pickMethod")
          .select("defaultStorageUnitId")
          .eq("itemId", card.itemId!)
          .eq("companyId", companyId)
          .eq("locationId", card.locationId!)
          .maybeSingle(),
        client
          .from("company")
          .select("baseCurrencyCode")
          .eq("id", companyId)
          .single()
      ]);

      // The line is in the ORDER's currency: the supplier part's price
      // converts from its own currency at today's rate, the item cost from
      // base.
      const baseCurrencyCode = company.data?.baseCurrencyCode ?? "USD";
      const order = {
        currencyCode: orderCurrencyCode ?? baseCurrencyCode,
        exchangeRate: orderExchangeRate
      };
      const pricing = supplierPart.data
        ? await getSupplierPartPricing(
            client,
            supplierPart.data,
            baseCurrencyCode,
            order.currencyCode
          )
        : null;
      if (pricing?.error) {
        return new InternalError({
          message: pricing.error.message,
          cause: pricing.error
        });
      }
      if (item.error) {
        return new InternalError({
          message: "Failed to get item",
          cause: item.error
        });
      }
      const supplierUnitPrice = resolveSupplierPrice(
        pricing?.data ?? null,
        card.quantity!,
        order,
        convertUnitPrice(
          item.data.itemCost?.[0]?.unitCost ?? 0,
          { currencyCode: baseCurrencyCode, exchangeRate: 1 },
          order
        )
      );

      const line = await upsertPurchaseOrderLine(client, {
        purchaseOrderId,
        purchaseOrderLineType: item.data.type,
        itemId: card.itemId!,
        purchaseQuantity: card.quantity!,
        supplierUnitPrice,
        supplierShippingCost: 0,
        supplierTaxAmount: 0,
        taxPercent: 0,
        exchangeRate: order.exchangeRate,
        purchaseUnitOfMeasureCode: card.purchaseUnitOfMeasureCode!,
        inventoryUnitOfMeasureCode:
          item.data.unitOfMeasureCode || card.purchaseUnitOfMeasureCode!,
        conversionFactor:
          card.conversionFactor ||
          item.data.itemReplenishment?.conversionFactor ||
          1,
        locationId: card.locationId!,
        storageUnitId:
          card.storageUnitId ||
          pickMethod.data?.defaultStorageUnitId ||
          undefined,
        companyId,
        createdBy: userId
      });
      if (line.error) {
        return new InternalError({
          message: "Failed to create purchase order line",
          cause: line.error
        });
      }
      return { type: "purchaseOrder", purchaseOrderId };
    }

    if (card.replenishmentSystem === "Transfer") {
      if (!card.itemId) {
        return new RuleError({ message: "Failed to create stock transfer" });
      }
      // kanban-replenish re-reads the kanban under companyId, checks both
      // storage units belong to the kanban's location, and writes the
      // Released transfer with its kanbanId. It runs as the scanner: a scan
      // needs the inventory create permission the stock transfer's RLS
      // rule checks.
      const replenish = await invokePosting(
        { client, db: ctx.asSystem.pg, companyId, userId },
        "kanban-replenish",
        { mode: "scan", kanbanId },
        service.replenishKanban,
        { as: service.replenishKanbanPermission }
      );
      if (replenish.error) {
        return new InternalError({
          message: "Failed to create stock transfer",
          cause: replenish.error
        });
      }
      const outcome = replenish.data.results[0];
      if (outcome?.outcome === "invalid") {
        return new RuleError({ message: outcome.reason });
      }
      if (outcome?.outcome === "created") {
        return { type: "stockTransfer", stockTransferId: outcome.id };
      }
      return new InternalError({
        message: "Failed to create stock transfer"
      });
    }

    return new RuleError({
      message: `${card.replenishmentSystem} is not supported`
    });
  }
});
/**
 * Delete an item's batch property.
 *
 * @remarks
 * Removes the batch property with this `id`.
 *
 * @mcp destructive
 */
export const deleteBatchProperty = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: itemRule("Full", {
    id: "id",
    from: "batchProperty",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "batchProperty", {
      id: input.id
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.deleteBatchProperty(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a kanban.
 *
 * @remarks
 * Removes the kanban with `kanbanId`.
 *
 * @mcp destructive
 */
export const deleteKanban = defineServiceFn({
  input: z.looseObject({ kanbanId: z.string() }),
  permission: Permissions.Inventory.Kanbans.Full,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "kanban", {
      id: input.kanbanId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.deleteKanban(ctx.asCaller.supabase, input.kanbanId)
    );
  }
});

/**
 * Delete a receipt that is not posted.
 *
 * @remarks
 * Removes the receipt and its lines. A posted receipt is refused: void it
 * instead. So is the Draft receipt of a purchase invoice that stands: void
 * the invoice first.
 *
 * @mcp destructive
 */
export const deleteReceipt = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.Full,
  async run(ctx, input) {
    const receipt = await ctx.asCaller.supabase
      .from("receipt")
      .select("postingDate")
      .eq("id", input.receiptId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (receipt.error) {
      return new InternalError({
        message: "Failed to get receipt",
        cause: receipt.error
      });
    }
    if (!receipt.data)
      return new NotFoundError({ message: "Receipt not found" });
    if (receipt.data.postingDate) {
      return new RuleError({ message: "Cannot delete a posted receipt" });
    }
    const refusal = await service.invoicedReceiptRefusal(
      ctx.asSystem.pg,
      ctx.company.id,
      input.receiptId
    );
    if (refusal) return new RuleError({ message: refusal });
    return unwrap(
      ctx,
      await service.deleteReceipt(ctx.asCaller.supabase, input.receiptId)
    );
  }
});

/**
 * Delete a line of a Draft receipt.
 *
 * @remarks
 * Removes the receipt line with `receiptLineId`. Refused when its receipt is
 * not Draft, or when it is the last line for goods a purchase invoice bills:
 * void the invoice first.
 *
 * @mcp destructive
 */
export const deleteReceiptLine = defineServiceFn({
  input: z.looseObject({ receiptLineId: z.string() }),
  permission: Permissions.Inventory.Receipts.Full,
  async run(ctx, input) {
    // Holds the receipt Draft while it deletes, so a post that has claimed
    // the receipt never loses a line it is posting.
    const deleting = await Result.tryPromise({
      try: () =>
        service.deleteDraftReceiptLine(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          receiptLineId: input.receiptLineId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to delete receipt line", cause })
    });
    if (deleting.isErr()) return deleting.error;
    const deleted = deleting.value;
    if (deleted === "notFound") {
      return new NotFoundError({
        message: "The receipt line could not be found"
      });
    }
    if (deleted === "locked") return new RuleError({ message: RECEIPT_LOCKED });
    if (deleted !== "deleted")
      return new RuleError({ message: deleted.refusal });
    return [{ id: input.receiptLineId }];
  }
});

/**
 * Delete a shipment that is not posted.
 *
 * @remarks
 * Removes the shipment and its lines, and takes its tags off the serials and
 * batches assigned to it. A posted shipment is refused: void it instead.
 *
 * @mcp destructive
 */
export const deleteShipment = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.Full,
  async run(ctx, input) {
    const shipment = await ctx.asCaller.supabase
      .from("shipment")
      .select("postingDate")
      .eq("id", input.shipmentId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (shipment.error) {
      return new InternalError({
        message: "Failed to get shipment",
        cause: shipment.error
      });
    }
    if (!shipment.data)
      return new NotFoundError({ message: "Shipment not found" });
    if (shipment.data.postingDate) {
      return new RuleError({ message: "Cannot delete a posted shipment" });
    }
    const deleted = await service.deleteShipment(
      ctx.asCaller.supabase,
      input.shipmentId
    );
    if (!deleted.error) {
      await clearShipmentTags(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        shipmentId: input.shipmentId
      });
    }
    return unwrap(ctx, deleted);
  }
});

/**
 * Delete a line of a Draft shipment.
 *
 * @remarks
 * Removes the shipment line with `shipmentLineId`, and takes its tags off the
 * serials and batches assigned to it. Refused when its shipment is not Draft.
 *
 * @mcp destructive
 */
export const deleteShipmentLine = defineServiceFn({
  input: z.looseObject({ shipmentLineId: z.string() }),
  permission: Permissions.Inventory.Shipments.Full,
  async run(ctx, input) {
    const line = await ctx.asCaller.supabase
      .from("shipmentLine")
      .select("id, shipmentId, shipment!shipmentLine_shipmentId_fkey(status)")
      .eq("id", input.shipmentLineId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to load shipment line",
        cause: line.error
      });
    }
    if (!line.data?.shipment) {
      return new NotFoundError({
        message: "The shipment line could not be found"
      });
    }
    if (line.data.shipment.status !== "Draft") {
      return new RuleError({ message: SHIPMENT_LOCKED });
    }
    const deleted = await service.deleteShipmentLine(
      ctx.asCaller.supabase,
      input.shipmentLineId
    );
    if (!deleted.error) {
      await clearShipmentTags(ctx.asSystem.pg, {
        companyId: ctx.company.id,
        shipmentId: line.data.shipmentId,
        shipmentLineId: input.shipmentLineId
      });
    }
    return unwrap(ctx, deleted);
  }
});

/**
 * Take a shipping method out of use.
 *
 * @remarks
 * Sets the shipping method with `shippingMethodId` inactive. The record is
 * not deleted. Inactive methods are left out of `getShippingMethods` and
 * `getShippingMethodsList`.
 *
 * @mcp destructive
 */
export const deleteShippingMethod = defineServiceFn({
  input: z.looseObject({ shippingMethodId: z.string() }),
  permission: Permissions.Inventory.ShippingMethods.Full,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "shippingMethod", {
      id: input.shippingMethodId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.deleteShippingMethod(
        ctx.asCaller.supabase,
        input.shippingMethodId
      )
    );
  }
});

/**
 * Delete a Draft stock transfer.
 *
 * @remarks
 * Removes the transfer and its lines. Only a Draft transfer can be deleted:
 * reopen a locked one first.
 *
 * @mcp destructive
 */
export const deleteStockTransfer = defineServiceFn({
  input: z.looseObject({ stockTransferId: z.string() }),
  permission: Permissions.Inventory.StockTransfers.Full,
  async run(ctx, input) {
    const transfer = await service.unlockedStockTransfer(
      ctx,
      input.stockTransferId
    );
    if (transfer instanceof Error) return transfer;
    return unwrap(
      ctx,
      await service.deleteStockTransfer(
        ctx.asCaller.supabase,
        input.stockTransferId
      )
    );
  }
});

/**
 * Delete a line of a Draft stock transfer.
 *
 * @remarks
 * Removes the line with `stockTransferLineId`. Only a line of a Draft
 * transfer can be deleted: reopen a locked one first.
 *
 * @mcp destructive
 */
export const deleteStockTransferLine = defineServiceFn({
  input: z.looseObject({ stockTransferLineId: z.string() }),
  permission: Permissions.Inventory.StockTransfers.Full,
  async run(ctx, input) {
    const line = await ctx.asCaller.supabase
      .from("stockTransferLine")
      .select("stockTransferId")
      .eq("id", input.stockTransferLineId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to load stock transfer line",
        cause: line.error
      });
    }
    if (!line.data) {
      return new NotFoundError({ message: "Stock transfer line not found" });
    }
    const transfer = await service.unlockedStockTransfer(
      ctx,
      line.data.stockTransferId
    );
    if (transfer instanceof Error) return transfer;
    return unwrap(
      ctx,
      await service.deleteStockTransferLine(
        ctx.asCaller.supabase,
        input.stockTransferLineId
      )
    );
  }
});

/**
 * Delete a warehouse transfer.
 *
 * @remarks
 * Removes the transfer with `transferId` and its lines.
 *
 * @mcp destructive
 */
export const deleteWarehouseTransfer = defineServiceFn({
  input: z.looseObject({ transferId: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.Full,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "warehouseTransfer", {
      id: input.transferId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.deleteWarehouseTransfer(
        ctx.asCaller.supabase,
        input.transferId
      )
    );
  }
});

/**
 * List an item's ledger entries at a location, newest first.
 *
 * @remarks
 * Returns a page of 20 `rows`. `hasMore` says another page lies beyond it:
 * send the last row's `entryNumber` to read it.
 *
 * @param itemId - The item.
 * @param locationId - The location.
 * @param entryNumber - The entry to page from. Left out, the page starts at the newest entry.
 * @param direction - `older` (the default) reads entries before `entryNumber`; `newer` reads entries after it. Rows come back newest first either way.
 * @param inclusive - Include the entry `entryNumber` itself.
 *
 * @mcp read
 */
export const getItemLedgerActivity = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    entryNumber: z.number().optional(),
    direction: z.enum(["older", "newer"]).optional(),
    inclusive: z.boolean().optional()
  }),
  permission: Permissions.Inventory.Quantities.View,
  async run(ctx, input) {
    const page = await utils.getItemLedgerActivity(
      ctx.asCaller.supabase,
      payload(ctx, input).build()
    );
    const rows = unwrap(ctx, page);
    if (rows instanceof Error) return rows;
    return { rows, hasMore: page.hasMore };
  }
});

/**
 * Get an item's on-hand quantity at a location.
 *
 * @remarks
 * With `entryNumber`, the quantity right after that ledger entry. Without it,
 * the quantity on hand now. It follows the same definition as the On Hand
 * column of the inventory table.
 *
 * @param entryNumber - The ledger entry to read the balance after.
 *
 * @mcp read
 */
export const getItemLedgerBalance = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    entryNumber: z.number().optional()
  }),
  permission: Permissions.Inventory.Quantities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getItemLedgerBalance(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the batch properties of items.
 *
 * @remarks
 * Returns the batch properties of the items in `itemIds`, in sort order.
 *
 * @mcp read
 */
export const getBatchProperties = defineServiceFn({
  input: z.looseObject({ itemIds: z.array(z.string()) }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBatchProperties(
        ctx.asCaller.supabase,
        input.itemIds,
        ctx.company.id
      )
    );
  }
});

/**
 * List items with their stock quantities at a location.
 *
 * @remarks
 * `locationId` is required. Each row gives the item's quantities on hand, on
 * hold and rejected there, and its planning settings. `search` matches the
 * item name and readable id.
 *
 * @mcp read
 */
export const getInventoryItems = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.Quantities.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInventoryItems(
        ctx.asCaller.supabase,
        input.locationId,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Value inventory by item and location.
 *
 * @remarks
 * Each row gives the quantities on hand, on hold and rejected, the unit cost
 * and the total value. Historical `asOfDate` values are reconstructed from
 * dated cost movements through that company calendar day. It needs access to
 * accounting reports, not only inventory.
 *
 * @param asOfDate - Value stock as of this date (YYYY-MM-DD). Left out, as of now.
 * @param locationId - Only this location. Left out, every location.
 *
 * @mcp read
 */
export const getInventoryValuation = defineServiceFn({
  input: z.looseObject({
    asOfDate: z.string().nullable().optional(),
    locationId: z.string().nullable().optional()
  }),
  // A valuation is the accounting report's: inventory rights alone see no cost.
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInventoryValuation(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Compare the inventory value to the general ledger.
 *
 * @remarks
 * One row per inventory account (raw materials and finished goods): the
 * company-wide subledger value, the ledger balance through the identical date,
 * and the variance. Zero-quantity accounts with residual GL balances remain
 * visible. It returns no rows when accounting has no default accounts. It
 * needs access to accounting reports.
 *
 * @param asOfDate - Compare as of this date (YYYY-MM-DD). Left out, as of today.
 *
 * @mcp read
 */
export const getInventoryValuationTieOut = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string().nullable().optional() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInventoryValuationTieOut(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate
      )
    );
  }
});

/**
 * Check whether an inventory reconciliation draft may be created as of
 * `asOfDate`. Internal to the Inventory Valuation screen.
 */
export const getInventoryReconciliationEligibility = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return service.getInventoryReconciliationEligibility(
      ctx.asSystem.pg,
      ctx.company.id,
      input.asOfDate
    );
  }
});

/**
 * Find an existing Draft inventory reconciliation journal for `asOfDate`.
 * Internal to the Inventory Valuation screen; gated on Journal Entries so
 * callers without Journal Entries access never read journal records.
 */
export const getInventoryReconciliationDraft = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Accounting.JournalEntries.Create,
  async run(ctx, input) {
    return service.findInventoryReconciliationDraft(
      ctx.asSystem.pg,
      ctx.company.id,
      input.asOfDate
    );
  }
});

/**
 * Create a draft journal that clears the inventory valuation variance.
 *
 * @remarks
 * For `asOfDate`, books each account's variance against the inventory
 * adjustment variance account. Nothing posts: the journal is created Draft.
 * Allowed for company today and independently verified post-cutover historical
 * dates; refused for invalid, future, pre-cutover, or unverified historical
 * dates, when production cost coverage or standard-cost job mismatches exist,
 * when a draft already exists for the date, or when there is no variance.
 *
 * @param asOfDate - The date to reconcile as of (YYYY-MM-DD). It is also the journal's posting date.
 *
 * @mcp
 */
export const createInventoryReconciliationJournal = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Accounting.JournalEntries.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createInventoryReconciliationJournal(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        ctx.company.id,
        payload(ctx, input).withUser().forUpsert()
      )
    );
  }
});

/**
 * List the kanbans at a location.
 *
 * @remarks
 * `locationId` is required. `search` matches the kanban id, its name and the
 * item.
 *
 * @mcp read
 */
export const getKanbans = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.Kanbans.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getKanbans(
        ctx.asCaller.supabase,
        input.locationId,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a kanban by id, as the kanban list shows it.
 *
 * @mcp read
 */
export const getKanban = defineServiceFn({
  input: z.looseObject({ kanbanId: z.string() }),
  permission: Permissions.Inventory.Kanbans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getKanban(
        ctx.asCaller.supabase,
        input.kanbanId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the projected stock of Transfer kanbans.
 *
 * @remarks
 * For each kanban in `kanbanIds`, the quantity at its To storage unit: on
 * hand plus the open transfers into it.
 *
 * @mcp read
 */
export const getKanbanProjectedQuantities = defineServiceFn({
  input: z.looseObject({ kanbanIds: z.array(z.string()) }),
  permission: Permissions.Inventory.Kanbans.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getKanbanProjectedQuantities(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.kanbanIds
      )
    );
  }
});

/**
 * Get a stock transfer's header by id. Its lines come from
 * `getStockTransferLines`.
 *
 * @mcp read
 */
export const getStockTransfer = defineServiceFn({
  input: z.looseObject({ stockTransferId: z.string() }),
  permission: Permissions.Inventory.StockTransfers.View,
  async run(ctx, input) {
    const transfer = await service.getStockTransfer(
      ctx.asCaller.supabase,
      input.stockTransferId
    );
    if (transfer.data && transfer.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, transfer);
  }
});

/**
 * List the lines of a stock transfer.
 *
 * @remarks
 * Sorted by item.
 *
 * @mcp read
 */
export const getStockTransferLines = defineServiceFn({
  input: z.looseObject({ stockTransferId: z.string() }),
  permission: Permissions.Inventory.StockTransfers.View,
  async run(ctx, input) {
    const lines = await service.getStockTransferLines(
      ctx.asCaller.supabase,
      input.stockTransferId
    );
    return unwrap(ctx, {
      ...lines,
      data: lines.data?.filter((line) => line.companyId === ctx.company.id)
    });
  }
});

/**
 * List stock transfers.
 *
 * @remarks
 * `search` matches the transfer id. `locationId` limits to one location. A
 * `source` filter of `Kanban` or `Manual` picks transfers a kanban raised or
 * not.
 *
 * @mcp read
 */
export const getStockTransfers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    locationId: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.StockTransfers.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getStockTransfers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List receipts.
 *
 * @remarks
 * `search` matches the receipt id and the source document. A receipt with no
 * source document is not listed.
 *
 * @mcp read
 */
export const getReceipts = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getReceipts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a receipt's header by id. Its lines come from `getReceiptLines`.
 *
 * @mcp read
 */
export const getReceipt = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    const receipt = await service.getReceipt(
      ctx.asCaller.supabase,
      input.receiptId
    );
    if (receipt.data && receipt.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, receipt);
  }
});

/**
 * List the lines of a receipt.
 *
 * @mcp read
 */
export const getReceiptLines = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    const lines = await service.getReceiptLines(
      ctx.asCaller.supabase,
      input.receiptId
    );
    return unwrap(ctx, {
      ...lines,
      data: lines.data?.filter((line) => line.companyId === ctx.company.id)
    });
  }
});

/**
 * List the documents around a receipt that its own row does not name.
 *
 * @remarks
 * Returns the purchase invoices raised against its supplier interaction and,
 * for a customer return, the customer it came back from.
 *
 * @mcp read
 */
export const getReceiptRelatedItems = defineServiceFn({
  input: z.looseObject({
    supplierInteractionId: z.string().nullable(),
    salesReturnOrderId: z.string().nullable()
  }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return await service.getReceiptRelatedItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.supplierInteractionId,
      input.salesReturnOrderId
    );
  }
});

/**
 * List the serials and batches tagged with a receipt.
 *
 * @mcp read
 */
export const getReceiptTracking = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getReceiptTracking(
        ctx.asCaller.supabase,
        input.receiptId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the files attached to receipt lines.
 *
 * @remarks
 * Returns the files of each receipt line in `lineIds`, at most 200 lines a
 * call.
 *
 * @mcp read
 */
export const getReceiptFiles = defineServiceFn({
  // One storage listing per line.
  input: z.looseObject({ lineIds: z.array(z.string()).max(200) }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReceiptFiles(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.lineIds
      )
    );
  }
});

/**
 * List the serial units of an item.
 *
 * @remarks
 * Every status. Units that expire soonest come first, then the oldest.
 *
 * @mcp read
 */
export const getSerialNumbersForItem = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSerialNumbersForItem(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the serials and lots of an item that can be picked at a location.
 *
 * @remarks
 * One row per serial or lot, with its storage unit, its on-hand quantity and
 * the keys that order it by first-expired and first-in.
 *
 * @mcp read
 */
export const getAvailableTrackedEntities = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    locationId: z.string(),
    excludeLineside: z.boolean().optional(),
    excludeNonNettable: z.boolean().optional(),
    excludeAllocated: z.boolean().optional(),
    excludeLineId: z.string().nullable().optional(),
    inStorageUnit: z.looseObject({ id: z.string().nullable() }).optional()
  }),
  permission: Permissions.Inventory.TrackedEntities.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAvailableTrackedEntities(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the order in which an item's serials or lots are picked at a location.
 *
 * @remarks
 * Returns the pick method set for the item at the location, or `Default` when
 * none is set.
 *
 * @mcp read
 */
export const getPickOrder = defineServiceFn({
  input: z.looseObject({ itemId: z.string(), locationId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return await service.getPickOrder(
      ctx.asCaller.supabase,
      payload(ctx, input).build()
    );
  }
});

/**
 * List the batches of an item.
 *
 * @remarks
 * Batches with a quantity of 1 or more. Batches that expire soonest come
 * first, then the oldest.
 *
 * @mcp read
 */
export const getBatchNumbersForItem = defineServiceFn({
  input: z.looseObject({
    itemId: z.string(),
    isReadOnly: z.boolean().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getBatchNumbersForItem(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the active storage units.
 *
 * @remarks
 * Returns the id and name of each unit, by name.
 *
 * @mcp read
 */
export const getStorageUnitsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getStorageUnitsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List the active storage units at a location.
 *
 * @remarks
 * Returns the id and name of each unit, by name.
 *
 * @mcp read
 */
export const getStorageUnitsListForLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStorageUnitsListForLocation(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * List the active storage units at a location with their tree position.
 *
 * @remarks
 * Each row gives the unit's `parentId`, its `depth` and its `ancestorPath`.
 *
 * @mcp read
 */
export const getStorageUnitsTreeForLocation = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStorageUnitsTreeForLocation(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * Get a storage unit by id.
 *
 * @mcp read
 */
export const getStorageUnit = defineServiceFn({
  input: z.looseObject({ storageUnitId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    const unit = await service.getStorageUnit(
      ctx.asCaller.supabase,
      input.storageUnitId
    );
    if (unit.data && unit.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, unit);
  }
});

/**
 * Get the work center a storage unit belongs to.
 *
 * @remarks
 * The unit's own work center, or else the nearest one up its parent chain. It
 * is null when none is set.
 *
 * @mcp read
 */
export const getEffectiveWorkCenterId = defineServiceFn({
  input: z.looseObject({ storageUnitId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "storageUnit", {
      id: input.storageUnitId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.getEffectiveWorkCenterId(
        ctx.asCaller.supabase,
        input.storageUnitId
      )
    );
  }
});

/**
 * List the top-level storage units at a location.
 *
 * @remarks
 * `locationId` is required. `search` matches the unit name.
 *
 * @mcp read
 */
export const getStorageUnitRoots = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getStorageUnitRoots(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the direct children of a storage unit.
 *
 * @remarks
 * Sorted by name.
 *
 * @mcp read
 */
export const getStorageUnitChildren = defineServiceFn({
  input: z.looseObject({ parentId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    const children = await service.getStorageUnitChildren(
      ctx.asCaller.supabase,
      input.parentId
    );
    return unwrap(ctx, {
      ...children,
      data: children.data?.filter((unit) => unit.companyId === ctx.company.id)
    });
  }
});

/**
 * List the storage units below given root units.
 *
 * @remarks
 * Returns the units at the location, below the top level and down to depth
 * `maxDepth`, whose path runs through a unit in `rootIds`.
 *
 * @mcp read
 */
export const getStorageUnitSubtrees = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    rootIds: z.array(z.string()),
    maxDepth: z.number()
  }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStorageUnitSubtrees(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId,
        input.rootIds,
        input.maxDepth
      )
    );
  }
});

/**
 * List the ids of storage units that have children.
 *
 * @remarks
 * Limited to one location.
 *
 * @mcp read
 */
export const getStorageUnitParentIdsWithChildren = defineServiceFn({
  input: z.looseObject({ locationId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStorageUnitParentIdsWithChildren(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId
      )
    );
  }
});

/**
 * Search storage units by name, with their ancestors.
 *
 * @remarks
 * Returns the matching units and every unit above them as `rows`, and the ids
 * to expand to show each match as `expandedParentIds`.
 *
 * @mcp read
 */
export const searchStorageUnitsWithAncestors = defineServiceFn({
  input: z.looseObject({ locationId: z.string(), search: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.searchStorageUnitsWithAncestors(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.locationId,
        input.search
      )
    );
  }
});

/**
 * List stock movements.
 *
 * @remarks
 * One row per item ledger entry. `search` matches the item, its description,
 * the location, the storage unit and the serial or batch number.
 *
 * @mcp read
 */
export const getStockMovements = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.Movements.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getStockMovements(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List shipments.
 *
 * @remarks
 * `search` matches the shipment id and the source document. A shipment with
 * no source document is not listed.
 *
 * @mcp read
 */
export const getShipments = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getShipments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a shipment's header by id. Its lines come from `getShipmentLines`.
 *
 * @mcp read
 */
export const getShipment = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    const shipment = await service.getShipment(
      ctx.asCaller.supabase,
      input.shipmentId
    );
    if (shipment.data && shipment.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, shipment);
  }
});

/**
 * List the lines of a shipment.
 *
 * @remarks
 * Each line includes its fulfillments and their jobs.
 *
 * @mcp read
 */
export const getShipmentLines = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    const lines = await service.getShipmentLines(
      ctx.asCaller.supabase,
      input.shipmentId
    );
    return unwrap(ctx, {
      ...lines,
      data: lines.data?.filter((line) => line.companyId === ctx.company.id)
    });
  }
});

/**
 * List the sales invoices related to a shipment.
 *
 * @remarks
 * Returns the invoices raised for the shipment or for its sales order's
 * opportunity. Both ids must belong to this company.
 *
 * @mcp read
 */
export const getShipmentRelatedItems = defineServiceFn({
  input: z.looseObject({
    shipmentId: z.string(),
    sourceDocumentId: z.string()
  }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    // The reads below run by these ids alone: both must be this company's
    // shipment and its own source document.
    const owned = await refuseUnlessOwned(
      ctx,
      "shipment",
      input.sourceDocumentId
        ? { id: input.shipmentId, sourceDocumentId: input.sourceDocumentId }
        : { id: input.shipmentId }
    );
    if (owned) return owned;
    return await service.getShipmentRelatedItems(
      ctx.asCaller.supabase,
      input.shipmentId,
      input.sourceDocumentId
    );
  }
});

/**
 * List the serials and batches tagged with a shipment.
 *
 * @mcp read
 */
export const getShipmentTracking = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await utils.getShipmentTracking(
        ctx.asCaller.supabase,
        input.shipmentId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the rental lines of a shipment.
 *
 * @remarks
 * Returns the units shipped against rental agreement lines, with the meter
 * reading out.
 *
 * @mcp read
 */
export const getRentalShipmentLines = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Inventory.Shipments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalShipmentLines(
        ctx.asCaller.supabase,
        input.shipmentId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the rental lines of a receipt.
 *
 * @remarks
 * Returns the units received back against rental agreement lines, with the
 * meter reading, notes and whether the unit goes out of service.
 *
 * @mcp read
 */
export const getRentalReceiptLines = defineServiceFn({
  input: z.looseObject({ receiptId: z.string() }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getRentalReceiptLines(
        ctx.asCaller.supabase,
        input.receiptId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a shipping method by id.
 *
 * @mcp read
 */
export const getShippingMethod = defineServiceFn({
  input: z.looseObject({ shippingMethodId: z.string() }),
  permission: Permissions.Inventory.ShippingMethods.View,
  async run(ctx, input) {
    const method = await service.getShippingMethod(
      ctx.asCaller.supabase,
      input.shippingMethodId
    );
    if (method.data && method.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, method);
  }
});

/**
 * List active shipping methods.
 *
 * @remarks
 * `search` matches the name and the carrier.
 *
 * @mcp read
 */
export const getShippingMethods = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.ShippingMethods.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getShippingMethods(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the id and name of active shipping methods.
 *
 * @mcp read
 */
export const getShippingMethodsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getShippingMethodsList(
        ctx.asCaller.supabase,
        ctx.company.id
      )
    );
  }
});

/**
 * List the id and name of active shipping terms.
 *
 * @mcp read
 */
export const getShippingTermsList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getShippingTermsList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * List serials and batches.
 *
 * @remarks
 * Reserved ones are left out. `search` matches the entity id, its number, its
 * source document and the item.
 *
 * @mcp read
 */
export const getTrackedEntities = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.TrackedEntities.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getTrackedEntities(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the serial units of a job make method.
 *
 * @remarks
 * In the order they were created, which is stable.
 *
 * @mcp read
 */
export const getTrackedEntitiesByMakeMethodId = defineServiceFn({
  input: z.looseObject({ jobMakeMethodId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTrackedEntitiesByMakeMethodId(
        ctx.asCaller.supabase,
        input.jobMakeMethodId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a serial or batch by id.
 *
 * @mcp read
 */
export const getTrackedEntity = defineServiceFn({
  input: z.looseObject({ trackedEntityId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    const entity = await service.getTrackedEntity(
      ctx.asCaller.supabase,
      input.trackedEntityId
    );
    if (entity.data && entity.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, entity);
  }
});

/**
 * Set or clear the expiration date of a serial or batch.
 *
 * @remarks
 * An empty or missing `expirationDate` clears it. The `reason` is kept in the
 * entity's override history.
 *
 * @param reason - Why the date changes, 3 to 500 characters.
 *
 * @mcp
 */
export const updateTrackedEntityExpiry = defineServiceFn({
  input: z.looseObject({
    trackedEntityId: z.string(),
    expirationDate: z.string().nullable().optional(),
    reason: z
      .string()
      .min(3, { message: "Reason must be at least 3 characters" })
      .max(500),
    source: z.string().optional()
  }),
  permission: Permissions.Inventory.TrackedEntities.Edit,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "trackedEntity", {
      id: input.trackedEntityId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.updateTrackedEntityExpiry(ctx.asCaller.supabase, {
        trackedEntityId: input.trackedEntityId,
        expirationDate: input.expirationDate || null,
        reason: input.reason,
        source: input.source,
        userId: ctx.auditUserId
      })
    );
  }
});

/**
 * Merge tracked entities into one lot.
 *
 * @remarks
 * Combines two or more Available lots of one item into ONE new lot: their
 * summed quantity, the earliest expiration date and the attributes every lot
 * shares. The merged lots become Consumed, and the new lot's genealogy names
 * each of them. It takes the first lot's number unless `readableId` names one.
 *
 * @mcp
 */
export const mergeTrackedEntities = defineServiceFn({
  input: z.object({
    trackedEntityIds: z.array(z.string()).min(2),
    readableId: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.TrackedEntities.Edit,
  async run(ctx, { trackedEntityIds, readableId }) {
    // As the system: the gate above is the `issue` posting's own rule for a
    // merge, and the posting reads the lots by this company.
    return unwrap(
      ctx,
      await service.mergeTrackedEntities(
        ctx.asSystem.supabase,
        ctx.asSystem.pg,
        {
          trackedEntityIds,
          readableId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }
      )
    );
  }
});

/**
 * List warehouse transfers.
 *
 * @remarks
 * `search` matches the transfer id and the reference. Each row names its from
 * and to locations.
 *
 * @mcp read
 */
export const getWarehouseTransfers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.WarehouseTransfers.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getWarehouseTransfers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a warehouse transfer by id.
 *
 * @remarks
 * Includes its from and to locations.
 *
 * @mcp read
 */
export const getWarehouseTransfer = defineServiceFn({
  input: z.looseObject({ transferId: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.View,
  async run(ctx, input) {
    const transfer = await service.getWarehouseTransfer(
      ctx.asCaller.supabase,
      input.transferId
    );
    if (transfer.data && transfer.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, transfer);
  }
});

/**
 * List the shipments and receipts of a warehouse transfer.
 *
 * @remarks
 * The shipments send the stock out of the source location. The receipts take
 * it in at the destination.
 *
 * @mcp read
 */
export const getWarehouseTransferRelatedItems = defineServiceFn({
  input: z.looseObject({ transferId: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.View,
  async run(ctx, input) {
    return await service.getWarehouseTransferRelatedItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.transferId
    );
  }
});

/**
 * Get one line of a warehouse transfer.
 *
 * @mcp read
 */
export const getWarehouseTransferLine = defineServiceFn({
  input: z.looseObject({ transferId: z.string(), lineId: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.View,
  async run(ctx, input) {
    const line = await service.getWarehouseTransferLine(
      ctx.asCaller.supabase,
      input.transferId,
      input.lineId
    );
    if (line.data && line.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, line);
  }
});

/**
 * List the lines of a warehouse transfer.
 *
 * @remarks
 * Each line includes its item and its from and to storage units.
 *
 * @mcp read
 */
export const getWarehouseTransferLines = defineServiceFn({
  input: z.looseObject({ transferId: z.string() }),
  permission: Permissions.Inventory.WarehouseTransfers.View,
  async run(ctx, input) {
    const lines = await service.getWarehouseTransferLines(
      ctx.asCaller.supabase,
      input.transferId
    );
    return unwrap(ctx, {
      ...lines,
      data: lines.data?.filter((line) => line.companyId === ctx.company.id)
    });
  }
});

/**
 * Get a stock movement's quantity after its corrections.
 *
 * @remarks
 * Follows the corrections of the movement `itemLedgerId` back to the
 * original, then adds the quantities of every correction. Returns the
 * original's id as `rootId` and the total as `effectiveQuantity`.
 *
 * @mcp read
 */
export const getStockMovementEffectiveQuantity = defineServiceFn({
  input: z.looseObject({ itemLedgerId: z.string() }),
  permission: Permissions.Inventory.Movements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStockMovementEffectiveQuantity(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.itemLedgerId
      )
    );
  }
});

/**
 * Correct a posted stock movement.
 *
 * @mcp
 */
export const correctStockMovement = defineServiceFn({
  input: service.correctStockMovementInput,
  permission: Permissions.Inventory.Movements.Edit,
  async run(ctx, input) {
    const corrected = await run(ctx, "correct-stock-movement", () =>
      service.postStockMovementCorrection(ctx, input)
    );
    return corrected instanceof Error ? corrected : corrected.itemLedger;
  }
});

/**
 * List inventory counts.
 *
 * @remarks
 * `search` matches the count id.
 *
 * @mcp read
 */
export const getInventoryCounts = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInventoryCounts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get an inventory count's header by id.
 *
 * @mcp read
 */
export const getInventoryCount = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInventoryCount(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * List the lines of an inventory count.
 *
 * @remarks
 * `search` matches the item name and readable id.
 *
 * @mcp read
 */
export const getInventoryCountLines = defineServiceFn({
  input: z.looseObject({
    inventoryCountId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getInventoryCountLines(
        ctx.asCaller.supabase,
        input.inventoryCountId,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get the groups of an inventory count
 *
 * @remarks
 * One row per item and storage unit: expected, counted and variance, and how
 * many units are Found, Missing, Unexpected, Not counted and without a serial
 * number. While the count is blind and not posted, `expectedQuantity` and
 * `variance` are left out.
 *
 * @mcp read
 */
export const getInventoryCountGroups = defineServiceFn({
  input: z.looseObject({
    inventoryCountId: z.string(),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    const header = await service.getInventoryCount(
      ctx.asCaller.supabase,
      input.inventoryCountId,
      ctx.company.id
    );
    if (header.error || !header.data) {
      return new NotFoundError({
        message: "Inventory count not found",
        cause: header.error
      });
    }
    const blind = utils.isBlindCountEntry(header.data);
    // A blind count withholds what the system expects: the values, and any
    // filter or sort on them, which would reveal them through the rows.
    const args: GenericQueryFilters & { search?: string | null } = payload(
      ctx,
      input
    ).build();
    if (blind) {
      args.filters = args.filters?.filter(
        (filter) => !utils.BLIND_COUNT_GROUP_COLUMNS.includes(filter.column)
      );
      args.sorts = args.sorts?.filter(
        (sort) => !utils.BLIND_COUNT_GROUP_COLUMNS.includes(sort.sortBy)
      );
    }
    const groups = await service.getInventoryCountGroups(
      ctx.asCaller.supabase,
      input.inventoryCountId,
      ctx.company.id,
      args
    );
    if (blind && groups.data) {
      groups.data = groups.data.map((group) => ({
        ...group,
        expectedQuantity: null,
        variance: null,
        missingCount: null,
        notCountedCount: null
      }));
    }
    return paged(ctx, groups);
  }
});

/**
 * Count the uncounted lines and the lines with a variance.
 *
 * @remarks
 * Returns `uncounted` (lines with no counted quantity) and `variances`
 * (counted lines whose variance is not 0).
 *
 * @mcp read
 */
export const getInventoryCountLineSummary = defineServiceFn({
  input: z.looseObject({ inventoryCountId: z.string() }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    return await service.getInventoryCountLineSummary(
      ctx.asCaller.supabase,
      input.inventoryCountId,
      ctx.company.id
    );
  }
});

/**
 * List the stock movements an inventory count posted.
 *
 * @remarks
 * In posting order.
 *
 * @mcp read
 */
export const getInventoryCountMovements = defineServiceFn({
  input: z.looseObject({ inventoryCountId: z.string() }),
  permission: Permissions.Inventory.InventoryCount.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInventoryCountMovements(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.inventoryCountId
      )
    );
  }
});

/**
 * Delete an inventory count.
 *
 * @remarks
 * Removes the count with this `id`. A posted count is refused: correct its
 * stock movements instead.
 *
 * @mcp destructive
 */
export const deleteInventoryCount = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Inventory.InventoryCount.Full,
  async run(ctx, input) {
    const count = await service.getInventoryCount(
      ctx.asCaller.supabase,
      input.id,
      ctx.company.id
    );
    if (count.error && classify(count.error)?.kind !== "notFound") {
      return new InternalError({
        message: "Failed to load inventory count",
        cause: count.error
      });
    }
    // A posted count is the record of the adjustments it booked.
    if (count.data?.status === "Posted") {
      return new RuleError({
        message:
          "Cannot delete a posted count. Correct its stock movements instead."
      });
    }
    return unwrap(
      ctx,
      await service.deleteInventoryCount(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Record the counted quantity of a count line.
 *
 * @mcp
 */
export const updateInventoryCountLine = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    countedQuantity: z.number().min(0).optional()
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, { id, countedQuantity }) {
    const updated = await service.updateInventoryCountLine(ctx.asSystem.pg, {
      id,
      countedQuantity,
      companyId: ctx.company.id,
      countedBy: ctx.auditUserId
    });
    if (!updated) {
      return new ConflictError({
        message: "Counts can only be edited while the document is Draft"
      });
    }
    return updated;
  }
});

/**
 * Record a scanned code on an inventory count
 *
 * @remarks
 * The code is a serial or batch number, an item readable id, or a new number.
 * A unit already on the count in the storage unit is counted (1 for a serial,
 * `quantity` for a batch or an untracked item). A unit on the count in another
 * storage unit, or on no line, gets a new line that reads as Unexpected; the
 * post moves a known unit from its bin and creates a new one. The result's
 * `outcome` says what happened: `counted`, `added`, `alreadyCounted`, or what
 * the caller must send again — `ambiguous` (pick one of `itemIds`), `unknown`
 * (send `itemId` for a new number), `needsQuantity`, `needsUnitNumber` (scan
 * the serial or batch, not the item), `notInventory` (a Non-Inventory item has no
 * stock to count), `wrongStorageUnit`. Draft counts only.
 *
 * @param storageUnitId - The storage unit counted; left out for stock in no storage unit.
 * @param itemId - The item, when the code matches 2 or more items or is a new number.
 * @param quantity - A batch's or an untracked item's counted quantity.
 * @mcp
 */
export const recordInventoryCountScan = defineServiceFn({
  input: z.object({
    inventoryCountId: z.string().min(1),
    storageUnitId: z.string().nullable().optional(),
    code: z.string().trim().min(1),
    itemId: z.string().optional(),
    quantity: z.number().min(0).optional()
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, input) {
    const result = await service.recordInventoryCountUnit(ctx.asSystem.pg, {
      inventoryCountId: input.inventoryCountId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      storageUnitId: input.storageUnitId ?? null,
      code: input.code,
      itemId: input.itemId,
      quantity: input.quantity
    });
    if (!result) {
      return new ConflictError({
        message: "Counts can only be edited while the document is Draft"
      });
    }
    return result;
  }
});

/**
 * Add a unit to an inventory count by hand
 *
 * @remarks
 * The same as `recordInventoryCountScan`, with the item named: for a serial
 * or batch the counter reads off the unit, found on the shelf.
 *
 * @mcp
 */
export const addInventoryCountUnit = defineServiceFn({
  input: z.object({
    inventoryCountId: z.string().min(1),
    storageUnitId: z.string().nullable().optional(),
    code: z.string().trim().min(1),
    itemId: z.string().min(1),
    quantity: z.number().min(0).optional()
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, input) {
    const result = await service.recordInventoryCountUnit(ctx.asSystem.pg, {
      inventoryCountId: input.inventoryCountId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      storageUnitId: input.storageUnitId ?? null,
      code: input.code,
      itemId: input.itemId,
      quantity: input.quantity
    });
    if (!result) {
      return new ConflictError({
        message: "Counts can only be edited while the document is Draft"
      });
    }
    return result;
  }
});

/**
 * Count the units with no serial number in one group
 *
 * @remarks
 * Units with no serial number cannot be told apart, so they are counted as a
 * quantity: the oldest `quantity` units are Found and the rest Missing. A
 * quantity above the number of such units is refused: scan or type a serial
 * number for each extra unit. Draft counts only.
 *
 * @param storageUnitId - The storage unit; left out for stock in no storage unit.
 * @mcp
 */
export const setInventoryCountUnnumberedQuantity = defineServiceFn({
  input: z.object({
    inventoryCountId: z.string().min(1),
    itemId: z.string().min(1),
    storageUnitId: z.string().nullable().optional(),
    quantity: z.number().int().min(0)
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, input) {
    const result = await service.setInventoryCountUnnumberedQuantity(
      ctx.asSystem.pg,
      {
        inventoryCountId: input.inventoryCountId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        itemId: input.itemId,
        storageUnitId: input.storageUnitId ?? null,
        quantity: input.quantity
      }
    );
    if (!result) {
      return new ConflictError({
        message: "Counts can only be edited while the document is Draft"
      });
    }
    if ("tooMany" in result) {
      return new RuleError({
        message: `Only ${result.tooMany} unit(s) here have no serial number. Scan or type a serial number for each extra unit.`
      });
    }
    return result;
  }
});

/**
 * Give a counted unit with no serial number a serial number
 *
 * @remarks
 * The unit must be on the count, counted Found, and have no serial number.
 * The number must not be on another unit of the item, on the shelf or on this
 * count. The post writes it to the unit. Draft counts only.
 *
 * @mcp
 */
export const assignInventoryCountSerial = defineServiceFn({
  input: z.object({
    lineId: z.string().min(1),
    readableId: z.string().trim().min(1)
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, input) {
    const result = await service.assignInventoryCountSerial(ctx.asSystem.pg, {
      lineId: input.lineId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      readableId: input.readableId
    });
    if ("refusal" in result) {
      switch (result.refusal) {
        case "notDraft":
          return new ConflictError({
            message: "Counts can only be edited while the document is Draft"
          });
        case "notFoundUnnumbered":
          return new RuleError({
            message:
              "Only a counted unit with no serial number can be given one"
          });
        case "numberTaken":
          return new RuleError({
            message: `${input.readableId} is already on another unit of this item`
          });
      }
    }
    return result;
  }
});

/**
 * Import the results of an inventory count
 *
 * @remarks
 * Each row names an item, a storage unit (empty for stock in no storage
 * unit), a serial or batch number (empty for an untracked item, or for a
 * serial with no number) and the counted quantity. Each (item, storage unit)
 * with a counted row is a full count: its units the rows leave out become
 * Missing, and units added while counting that the rows leave out are
 * removed. A row with a null quantity is not counted yet and leaves its unit
 * as it is. Non-Inventory items are refused. Rows resolve as a scan does. Nothing is written when any row has an error; the
 * result then lists `errors` with their line numbers. Draft counts only.
 *
 * @mcp
 */
export const importInventoryCountResults = defineServiceFn({
  input: z.object({
    inventoryCountId: z.string().min(1),
    rows: z
      .array(
        z.object({
          line: z.number().int(),
          item: z.string().min(1),
          storageUnit: z.string(),
          code: z.string(),
          quantity: z.number().min(0).nullable()
        })
      )
      .max(20000)
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, input) {
    const result = await service.importInventoryCountRows(ctx.asSystem.pg, {
      inventoryCountId: input.inventoryCountId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      rows: input.rows
    });
    if (!result) {
      return new ConflictError({
        message: "Counts can only be edited while the document is Draft"
      });
    }
    return result;
  }
});

/**
 * Remove a unit added to an inventory count
 *
 * @remarks
 * Removes a line the counter added (an Unexpected unit). A line from the
 * snapshot cannot be removed; count it 0. Draft counts only.
 *
 * @mcp destructive
 */
export const removeInventoryCountUnit = defineServiceFn({
  input: z.object({ lineId: z.string().min(1) }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, { lineId }) {
    const removed = await service.removeInventoryCountUnit(ctx.asSystem.pg, {
      lineId,
      companyId: ctx.company.id
    });
    if (!removed) {
      return new ConflictError({
        message:
          "Only a unit added while counting can be removed, while the count is Draft"
      });
    }
    return { lineId };
  }
});

/**
 * Confirm or reopen an inventory count
 *
 * @remarks
 * `Pending` confirms a Draft count for review; `Draft` reopens a Pending one
 * for entry. A count is posted only by `postInventoryCount`, which books its
 * variances; a Posted count stays Posted.
 *
 * @mcp
 */
export const updateInventoryCountStatus = defineServiceFn({
  input: z.object({
    id: z.string(),
    status: z.enum(["Draft", "Pending"])
  }),
  permission: Permissions.Inventory.InventoryCount.Edit,
  async run(ctx, { id, status }) {
    const from = inventoryCountStatusFrom(status);
    const count = await service.getInventoryCount(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (count.error && classify(count.error)?.kind !== "notFound") {
      return new InternalError({
        message: "Failed to load inventory count",
        cause: count.error
      });
    }
    if (!count.data)
      return new NotFoundError({ message: "Inventory count not found" });
    if (count.data.status !== from.status) {
      return new RuleError({ message: from.refusal });
    }
    const update = await service.updateInventoryCountStatus(
      ctx.asCaller.supabase,
      {
        id,
        companyId: ctx.company.id,
        status,
        expectedStatus: from.status,
        updatedBy: ctx.auditUserId
      }
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to update inventory count status",
        cause: update.error
      });
    }
    return { id, status };
  }
});

/**
 * Set the sort position of a batch property.
 *
 * @remarks
 * Sets `sortOrder` on the property with this `id`.
 *
 * @mcp
 */
export const updateBatchPropertyOrder = defineServiceFn({
  input: z.looseObject({
    id: z.string().min(1),
    sortOrder: z.number().min(0)
  }),
  permission: itemRule("Edit", {
    id: "id",
    from: "batchProperty",
    path: [["itemId", "item"]]
  }),
  async run(ctx, input) {
    // The update matches by id alone: it must be this company's property.
    const owned = await refuseUnlessOwned(ctx, "batchProperty", {
      id: input.id
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.updateBatchPropertyOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create or update an item's batch property.
 *
 * @remarks
 * With `id`, changes that property. Without it, creates one on `itemId`. A
 * `list` property needs its `listOptions`; another type keeps none.
 *
 * @mcp
 */
export const upsertBatchProperty = defineServiceFn({
  input: z
    .looseObject({
      id: z.string().optional(),
      itemId: z.string().min(1),
      label: z.string().min(1),
      dataType: z.enum(["text", "numeric", "boolean", "list", "date"]),
      listOptions: z.array(z.string().min(1)).optional(),
      configurationParameterGroupId: z.string().optional()
    })
    .refine((d) => d.dataType !== "list" || !!d.listOptions, {
      message: "List options are required",
      path: ["listOptions"]
    }),
  permission: itemRule("Edit", { id: "itemId" }),
  async run(ctx, input) {
    if (input.id) {
      // The update matches by id alone: it must be this company's property.
      const owned = await refuseUnlessOwned(ctx, "batchProperty", {
        id: input.id
      });
      if (owned) return owned;
    }
    return unwrap(
      ctx,
      await service.upsertBatchProperty(
        ctx.asCaller.supabase,
        payload(ctx, {
          ...input,
          listOptions: input.dataType === "list" ? input.listOptions : undefined
        })
          .withUser()
          .for(input.id ? "update" : "create")
      )
    );
  }
});

// The kanban form's rules (`kanbanValidator`), for a caller that sends JSON.
const kanbanInput = z
  .looseObject({
    itemId: z.string().min(1),
    replenishmentSystem: z.enum(["Buy", "Make", "Transfer"]),
    autoRelease: z.boolean().optional(),
    autoStartJob: z.boolean().optional(),
    completedBarcodeOverride: z.string().optional(),
    quantity: z.number().int().min(1),
    locationId: z.string().min(1),
    storageUnitId: z.string().optional(),
    fromStorageUnitId: z.string().optional(),
    supplierId: z.string().optional(),
    purchaseUnitOfMeasureCode: z.string().optional(),
    conversionFactor: z
      .number()
      .min(0)
      .describe(
        "1 when left out on create; on update a field left out keeps its value."
      )
      .optional(),
    replenishmentLevel: z.number().min(0).optional(),
    customFields: customFieldValues.optional()
  })
  .refine((d) => d.replenishmentSystem !== "Buy" || !!d.supplierId, {
    message: "Supplier is required",
    path: ["supplierId"]
  })
  .refine(
    (d) => d.replenishmentSystem !== "Transfer" || !!d.fromStorageUnitId,
    { message: "From storage unit is required", path: ["fromStorageUnitId"] }
  )
  .refine((d) => d.replenishmentSystem !== "Transfer" || !!d.storageUnitId, {
    message: "To storage unit is required",
    path: ["storageUnitId"]
  })
  .refine(
    (d) =>
      d.replenishmentSystem !== "Transfer" ||
      d.fromStorageUnitId !== d.storageUnitId,
    {
      message: "From and to storage units must be different",
      path: ["storageUnitId"]
    }
  )
  .refine(
    (d) =>
      d.replenishmentSystem === "Transfer" ||
      d.replenishmentLevel === undefined,
    {
      message: "Only a transfer kanban can have a replenishment level",
      path: ["replenishmentLevel"]
    }
  );

/**
 * Create a kanban
 *
 * @remarks
 * A Buy kanban needs its supplier; a Transfer kanban needs a from and a to
 * storage unit, and only it can have a replenishment level. Neither storage
 * unit may be non-nettable. When the location's Kanbans printer auto-prints,
 * the new kanban's Create card is printed.
 *
 * @mcp
 */
export const createKanban = defineServiceFn({
  input: kanbanInput,
  permission: Permissions.Inventory.Kanbans.Create,
  async run(ctx, { id: _id, ...input }) {
    const refused = await service.refuseNonNettableKanbanUnits(ctx, [
      input.storageUnitId,
      input.fromStorageUnitId
    ]);
    if (refused) return refused;
    const created = unwrap(
      ctx,
      await service.upsertKanban(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
    if (isServiceError(created) || !created) return created;

    await service.autoPrint(ctx, {
      sourceDocument: "Kanban",
      sourceDocumentId: created.id,
      locationId: input.locationId,
      context: "kanban"
    });

    return created;
  }
});

/**
 * Update a kanban
 *
 * @remarks
 * The same rules as `createKanban`.
 *
 * @mcp
 */
export const updateKanban = defineServiceFn({
  input: kanbanInput.extend({
    id: z.string().describe("The kanban to update.")
  }),
  permission: Permissions.Inventory.Kanbans.Edit,
  async run(ctx, input) {
    // Only a unit the update sets: a kanban whose unit became non-nettable
    // later stays editable; scanKanban and replenishKanban refuse its scans.
    const current = await ctx.asCaller.supabase
      .from("kanban")
      .select("storageUnitId, fromStorageUnitId")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to load kanban",
        cause: current.error
      });
    }
    const refused = await service.refuseNonNettableKanbanUnits(ctx, [
      input.storageUnitId !== current.data?.storageUnitId
        ? input.storageUnitId
        : null,
      input.fromStorageUnitId !== current.data?.fromStorageUnitId
        ? input.fromStorageUnitId
        : null
    ]);
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertKanban(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a storage unit at a location.
 *
 * @remarks
 * `parentId` nests it under another unit. `workCenterId` makes it lineside
 * for that work center. A kit rack cannot be assigned to a work center,
 * directly or through its parent.
 *
 * @mcp
 */
export const createStorageUnit = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    locationId: z.string().min(1),
    warehouseId: z.string().optional(),
    parentId: z.string().optional(),
    workCenterId: z.string().optional(),
    storageTypeIds: z.array(z.string()).optional(),
    nonNettable: z
      .boolean()
      .describe(
        "Stock in it is not supply: MRP and planning ignore it, and picking never sources from it."
      )
      .optional(),
    kitRack: z
      .boolean()
      .describe(
        "Holds built kits, which wait here until a station needs them. A kit rack cannot be lineside."
      )
      .optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Inventory.StorageUnits.Create,
  async run(ctx, { id: _id, ...input }) {
    const refused = await service.refuseLinesideKitRack(ctx, input);
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertStorageUnit(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a storage unit.
 *
 * @remarks
 * Changes the storage unit with `id`. A key left out keeps its value. A kit
 * rack cannot be assigned to a work center, directly or through its parent.
 *
 * @mcp
 */
export const updateStorageUnit = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      locationId: z.string().min(1),
      warehouseId: z.string().optional(),
      parentId: z.string().optional(),
      workCenterId: z.string().optional(),
      storageTypeIds: z.array(z.string()).optional(),
      nonNettable: z
        .boolean()
        .describe(
          "Stock in it is not supply: MRP and planning ignore it, and picking never sources from it."
        )
        .optional(),
      kitRack: z
        .boolean()
        .describe(
          "Holds built kits, which wait here until a station needs them. A kit rack cannot be lineside."
        )
        .optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The storage unit to update.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Inventory.StorageUnits.Edit,
  async run(ctx, input) {
    // The update matches by id alone: it must be this company's unit. The
    // same read gives the fields the update may leave as they are.
    const current = await ctx.asCaller.supabase
      .from("storageUnit")
      .select("kitRack, workCenterId, parentId")
      .eq("id", input.id)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (!current.data)
      return new NotFoundError({ message: NOT_FOUND, cause: current.error });
    // A key sent without a value clears the column; a key left out keeps it.
    const refused = await service.refuseLinesideKitRack(ctx, {
      ...current.data,
      ...input,
      kitRack: input.kitRack ?? current.data.kitRack
    });
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.upsertStorageUnit(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a shipping method.
 *
 * @remarks
 * It needs a `name` and a `carrier`.
 *
 * @mcp
 */
export const createShippingMethod = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    carrier: z.enum(["UPS", "FedEx", "USPS", "DHL", "Other"]),
    carrierAccountId: z.string().optional(),
    trackingUrl: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Inventory.ShippingMethods.Create,
  async run(ctx, { id: _id, ...input }) {
    return unwrap(
      ctx,
      await service.upsertShippingMethod(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a shipping method.
 *
 * @remarks
 * Changes the shipping method with `id`.
 *
 * @mcp
 */
export const updateShippingMethod = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      carrier: z.enum(["UPS", "FedEx", "USPS", "DHL", "Other"]),
      carrierAccountId: z.string().optional(),
      trackingUrl: z.string().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The shipping method to update.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Inventory.ShippingMethods.Edit,
  async run(ctx, input) {
    // The update matches by id alone: it must be this company's method.
    const owned = await refuseUnlessOwned(ctx, "shippingMethod", {
      id: input.id
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.upsertShippingMethod(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a stock transfer line
 *
 * @remarks
 * Adds a line to a Draft stock transfer: reopen a locked one first. The line
 * starts unpicked; picking moves stock through `pickStockTransferLine`.
 *
 * @mcp
 */
export const createStockTransferLine = defineServiceFn({
  input: z.object({
    stockTransferId: z.string().min(1),
    itemId: z.string().min(1),
    fromStorageUnitId: z.string().optional(),
    toStorageUnitId: z.string().optional(),
    quantity: z.number().min(0),
    requiresBatchTracking: booleanField(),
    requiresSerialTracking: booleanField()
  }),
  permission: Permissions.Inventory.StockTransfers.Create,
  async run(ctx, input) {
    if (isSameStorageUnit(input.fromStorageUnitId, input.toStorageUnitId)) {
      return new ValidationError({ message: SAME_STORAGE_UNIT_MESSAGE });
    }
    const transfer = await service.unlockedStockTransfer(
      ctx,
      input.stockTransferId
    );
    if (transfer instanceof Error) return transfer;
    return unwrap(
      ctx,
      await service.upsertStockTransferLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Update a stock transfer line
 *
 * @remarks
 * Changes a line of a Draft stock transfer: reopen a locked one first. Its
 * picked quantity moves only by picking (`pickStockTransferLine`).
 *
 * @mcp
 */
export const updateStockTransferLine = defineServiceFn({
  input: z
    .object({
      stockTransferId: z.string().min(1),
      itemId: z.string().min(1),
      fromStorageUnitId: z.string().optional(),
      toStorageUnitId: z.string().optional(),
      quantity: z.number().min(0),
      requiresBatchTracking: booleanField(),
      requiresSerialTracking: booleanField(),
      id: z.string().describe("The line to update.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Inventory.StockTransfers.Edit,
  async run(ctx, input) {
    if (isSameStorageUnit(input.fromStorageUnitId, input.toStorageUnitId)) {
      return new ValidationError({ message: SAME_STORAGE_UNIT_MESSAGE });
    }
    const transfer = await service.unlockedStockTransfer(
      ctx,
      input.stockTransferId
    );
    if (transfer instanceof Error) return transfer;
    // The line must already be on this transfer: an update cannot move it
    // off a locked one.
    const line = await ctx.asCaller.supabase
      .from("stockTransferLine")
      .select(
        "id, receiptLineId, itemId, fromStorageUnitId, quantity, requiresSerialTracking, requiresBatchTracking"
      )
      .eq("id", input.id)
      .eq("stockTransferId", input.stockTransferId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (line.error) {
      return new InternalError({
        message: "Failed to load stock transfer line",
        cause: line.error
      });
    }
    if (!line.data) {
      return new NotFoundError({ message: "Stock transfer line not found" });
    }
    if (
      line.data.receiptLineId &&
      (line.data.itemId !== input.itemId ||
        (line.data.fromStorageUnitId ?? undefined) !==
          input.fromStorageUnitId ||
        Math.abs(Number(line.data.quantity) - input.quantity) > EPSILON)
    ) {
      return new RuleError({ message: service.PUT_AWAY_LINE_FIXED });
    }
    const update = line.data.receiptLineId
      ? {
          ...input,
          requiresSerialTracking: line.data.requiresSerialTracking,
          requiresBatchTracking: line.data.requiresBatchTracking
        }
      : input;
    return unwrap(
      ctx,
      await service.upsertStockTransferLine(
        ctx.asCaller.supabase,
        payload(ctx, update).forUpdate()
      )
    );
  }
});

/**
 * List a storage unit and every unit below it.
 *
 * @mcp read
 */
export const getStorageUnitDescendants = defineServiceFn({
  input: z.looseObject({ storageUnitId: z.string() }),
  permission: Permissions.Inventory.StorageUnits.View,
  async run(ctx, input) {
    const descendants = await service.getStorageUnitDescendants(
      ctx.asCaller.supabase,
      input.storageUnitId
    );
    return unwrap(ctx, {
      ...descendants,
      data: descendants.data?.filter(
        (unit) => unit.companyId === ctx.company.id
      )
    });
  }
});

/**
 * Add the descendants of storage units to a list of ids.
 *
 * @remarks
 * Returns `storageUnitIds` plus the id of every unit below them.
 *
 * @mcp read
 */
export const expandStorageUnitIdsWithDescendants = defineServiceFn({
  input: z.looseObject({ storageUnitIds: z.array(z.string()) }),
  permission: "employee",
  async run(ctx, input) {
    return await service.expandStorageUnitIdsWithDescendants(
      ctx.asCaller.supabase,
      input.storageUnitIds
    );
  }
});

/**
 * Show which storage units use a storage type.
 *
 * @remarks
 * Returns the number of units that have the type and the first five.
 *
 * @mcp read
 */
export const getStorageTypeUsage = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { anyOf: storageTypesGate("View") },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStorageTypeUsage(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Delete a storage type.
 *
 * @remarks
 * A storage type that storage units still have is deleted only with
 * `cascade`, which takes it off those units in the same transaction and needs
 * permission to edit storage units. Without `cascade`, the call is refused.
 *
 * @mcp destructive
 */
export const deleteStorageTypeWithCascade = defineServiceFn({
  input: z.looseObject({ id: z.string(), cascade: z.boolean().optional() }),
  permission: { anyOf: storageTypesGate("Full") },
  async run(ctx, { id, cascade }) {
    const usage = await service.getStorageTypeUsage(
      ctx.asCaller.supabase,
      id,
      ctx.company.id
    );
    if (usage.error) {
      return new InternalError({
        message: "Failed to load storage type usage",
        cause: usage.error
      });
    }
    if (usage.count) {
      if (!cascade) {
        return new RuleError({
          message: "Storage type is in use; confirm cascade to delete"
        });
      }
      // The cascade edits those storage units.
      const lacking = ctx.lacks({
        anyOf: anyOf(
          ["inventory.storageUnits", ...(writersOf("storageUnit") as PageId[])],
          "Edit"
        )
      });
      if (lacking) return lacking;
    }
    await service.deleteStorageTypeWithCascade(
      ctx.asSystem.pg,
      id,
      ctx.company.id
    );
    return { id };
  }
});

/**
 * List storage types.
 *
 * @remarks
 * `search` matches the name.
 *
 * @mcp read
 */
export const getStorageTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { anyOf: storageTypesGate("View") },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getStorageTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a storage type by id.
 *
 * @mcp read
 */
export const getStorageType = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: { anyOf: storageTypesGate("View") },
  async run(ctx, input) {
    const storageType = await service.getStorageType(
      ctx.asCaller.supabase,
      input.id
    );
    if (storageType.data && storageType.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, storageType);
  }
});

/**
 * List the id and name of every storage type.
 *
 * @mcp read
 */
export const getStorageTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getStorageTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Create a storage type.
 *
 * @remarks
 * A storage type is a label on storage units. With `nonNettable`, every
 * storage unit of this type is non-nettable.
 *
 * @mcp
 */
export const createStorageType = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    nonNettable: z
      .boolean()
      .describe("Every storage unit of this type is non-nettable.")
      .optional(),
    customFields: customFieldValues.optional()
  }),
  permission: { anyOf: storageTypesGate("Create") },
  async run(ctx, { id: _id, ...input }) {
    return unwrap(
      ctx,
      await service.upsertStorageType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a storage type.
 *
 * @remarks
 * Changes the storage type with `id`.
 *
 * @mcp
 */
export const updateStorageType = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      nonNettable: z
        .boolean()
        .describe("Every storage unit of this type is non-nettable.")
        .optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The storage type to update.").optional()
    })
    .required({ id: true }),
  permission: { anyOf: storageTypesGate("Edit") },
  async run(ctx, input) {
    // The update matches by id alone: it must be this company's type.
    const owned = await refuseUnlessOwned(ctx, "storageType", {
      id: input.id
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.upsertStorageType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Get the shelf-life rule of items.
 *
 * @remarks
 * For each item in `itemIds` that has one, returns its `mode` and `days`.
 *
 * @mcp read
 */
export const getShelfLifeForItems = defineServiceFn({
  input: z.looseObject({ itemIds: z.array(z.string()) }),
  permission: Permissions.Inventory.Receipts.View,
  async run(ctx, { itemIds }) {
    if (itemIds.length === 0) return [];
    return unwrap(
      ctx,
      await ctx.asCaller.supabase
        .from("itemShelfLife")
        .select("itemId, mode, days")
        .in("itemId", itemIds)
        .eq("companyId", ctx.company.id)
    );
  }
});

/**
 * Get the expiration dates of serials and batches.
 *
 * @remarks
 * Returns a map of tracked entity id to expiration date, null when it has
 * none.
 *
 * @mcp read
 */
export const getTrackedEntityExpirations = defineServiceFn({
  input: z.looseObject({ trackedEntityIds: z.array(z.string()) }),
  permission: Permissions.Inventory.TrackedEntities.View,
  async run(ctx, { trackedEntityIds }) {
    if (trackedEntityIds.length === 0) {
      return {} as Record<string, string | null>;
    }
    const entities = await ctx.asCaller.supabase
      .from("trackedEntity")
      .select("id, expirationDate")
      .in("id", trackedEntityIds)
      .eq("companyId", ctx.company.id);
    if (entities.error) {
      return new InternalError({
        message: "Failed to load expiration dates",
        cause: entities.error
      });
    }
    return Object.fromEntries(
      entities.data.map((entity) => [entity.id, entity.expirationDate ?? null])
    ) as Record<string, string | null>;
  }
});

/**
 * List picking lists.
 *
 * @remarks
 * `search` matches the picking list id. `status`, `assignee` and `locationId`
 * narrow the list.
 *
 * @mcp read
 */
export const getPickingLists = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    assignee: z.string().nullable().optional(),
    locationId: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPickingLists(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a picking list's header by id, with its location and assignee.
 *
 * @mcp read
 */
export const getPickingList = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    const list = await service.getPickingList(
      ctx.asCaller.supabase,
      input.pickingListId
    );
    if (list.data && list.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, list);
  }
});

/**
 * Get what has been picked for each material of a job.
 *
 * @remarks
 * Returns picks keyed by job material id, one entry per item and picking
 * list, with the quantity to pick and the quantity picked net of returns.
 * Cancelled lists and lines are left out.
 *
 * @mcp read
 */
export const getPicksByJobMaterial = defineServiceFn({
  input: z.looseObject({ jobId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPicksByJobMaterial(
        ctx.asCaller.supabase,
        input.jobId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the lines of a picking list.
 *
 * @mcp read
 */
export const getPickingListLines = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    const lines = await service.getPickingListLines(
      ctx.asCaller.supabase,
      input.pickingListId
    );
    return unwrap(ctx, {
      ...lines,
      data: lines.data?.filter((line) => line.companyId === ctx.company.id)
    });
  }
});

/**
 * List the jobs a picking list picks for.
 *
 * @remarks
 * Returns each job's id, readable id, status and item.
 *
 * @mcp read
 */
export const getPickingListRelatedItems = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return await service.getPickingListRelatedItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.pickingListId
    );
  }
});

/**
 * Get the warehouse stock available for each line of a picking list.
 *
 * @remarks
 * Counts every storage unit but lineside ones, including stock in no storage
 * unit. Keyed by picking list line id.
 *
 * @mcp read
 */
export const getPickingListAvailability = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "pickingList", {
      id: input.pickingListId
    });
    if (owned) return owned;
    return await service.getPickingListAvailability(
      ctx.asCaller.supabase,
      input.pickingListId
    );
  }
});

/**
 * Get the recommended serials and lots for the tracked lines of a picking
 * list.
 *
 * @remarks
 * Returns, keyed by picking list line id, the serials or lots to pick for each
 * tracked line, in pick order.
 *
 * @mcp read
 */
export const getPickingListRecommendations = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "pickingList", {
      id: input.pickingListId
    });
    if (owned) return owned;
    return await service.getPickingListRecommendations(
      ctx.asCaller.supabase,
      input.pickingListId
    );
  }
});

/**
 * Get a picking list line by id.
 *
 * @remarks
 * Includes the item, the job, the operation and the storage unit.
 *
 * @mcp read
 */
export const getPickingListLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    const line = await service.getPickingListLine(
      ctx.asCaller.supabase,
      input.lineId
    );
    if (line.data && line.data.companyId !== ctx.company.id) {
      return new NotFoundError({ message: NOT_FOUND });
    }
    return unwrap(ctx, line);
  }
});

/**
 * Delete a picking list.
 *
 * @remarks
 * Removes the picking list and its lines.
 *
 * @mcp destructive
 */
export const deletePickingList = defineServiceFn({
  input: z.looseObject({ pickingListId: z.string() }),
  permission: Permissions.Inventory.PickingLists.Full,
  async run(ctx, input) {
    const owned = await refuseUnlessOwned(ctx, "pickingList", {
      id: input.pickingListId
    });
    if (owned) return owned;
    return unwrap(
      ctx,
      await service.deletePickingList(
        ctx.asCaller.supabase,
        input.pickingListId
      )
    );
  }
});

/**
 * List the job operations with materials to pick at a location.
 *
 * @remarks
 * `locationId` is required. Each row gives the job, the part, the operation,
 * its work center and due date, how many parts to pick and the total
 * quantity. `search` narrows the rows.
 *
 * @mcp read
 */
export const getPickingSchedule = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.PickingLists.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPickingSchedule(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Create a Draft picking list for the materials of job operations.
 *
 * @remarks
 * Creates a Draft picking list with its lines for the materials of the job
 * operations in `jobOperationIds`, to pick at `locationId`. It may create the
 * lineside storage unit of an operation's work center. It is refused when
 * there is nothing to pick. The list and its lines are saved together or not
 * at all.
 *
 * @param jobOperationIds - The job operations to pick materials for.
 * @param locationId - The location to pick from.
 * @param assignee - The user the list is assigned to.
 * @param dueDate - The date the picking is due (YYYY-MM-DD).
 *
 * @mcp destructive
 */
export const generatePickingList = defineServiceFn({
  input: z.looseObject({
    jobOperationIds: z.array(z.string()),
    locationId: z.string(),
    assignee: z.string().nullable().optional(),
    dueDate: z.string().nullable().optional()
  }),
  permission: Permissions.Inventory.PickingLists.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.generatePickingList(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Create a Draft warehouse transfer between locations.
 *
 * @remarks
 * Creates the transfer from `fromLocationId` to `toLocationId` with the next
 * transfer number. Add lines with `createWarehouseTransferLine`. Its status
 * moves only through `setWarehouseTransferStatus`.
 *
 * @mcp
 */
export const insertWarehouseTransfer = defineServiceFn({
  input: z.object({
    fromLocationId: z.string(),
    toLocationId: z.string(),
    transferId: z.string().optional(),
    transferDate: z.string().optional(),
    expectedReceiptDate: z.string().optional(),
    notes: z.string().optional(),
    reference: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Inventory.WarehouseTransfers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertWarehouseTransfer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Change a Draft warehouse transfer's header.
 *
 * @remarks
 * Only a Draft transfer's header changes: reopen it first. Its status moves
 * only through `setWarehouseTransferStatus`.
 *
 * @mcp
 */
export const updateWarehouseTransfer = defineServiceFn({
  input: z.object({
    id: z.string(),
    fromLocationId: z.string().optional(),
    toLocationId: z.string().optional(),
    transferId: z.string().optional(),
    transferDate: z.string().optional(),
    expectedReceiptDate: z.string().optional(),
    notes: z.string().optional(),
    reference: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Inventory.WarehouseTransfers.Edit,
  async run(ctx, input) {
    const transfer = await service.unlockedWarehouseTransfer(ctx, input.id);
    if (transfer instanceof Error) return transfer;
    return unwrap(
      ctx,
      await service.updateWarehouseTransfer(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Value an item's serial units on hand.
 *
 * @remarks
 * What each serial unit of the item on hand would leave stock at, valued the
 * way a shipment or a capitalization relieves it, keyed by tracked entity id.
 * With `locationId`, only the units at that location.
 *
 * @mcp read
 */
export const getSerialUnitCosts = defineServiceFn({
  input: service.previewSerialUnitCostsInput,
  permission: Permissions.Accounting.Reporting.View,
  async run(ctx, input) {
    return run(ctx, "preview-serial-unit-costs", () =>
      service.previewSerialUnitCosts(ctx, input)
    );
  }
});

/**
 * Recost one serial unit in stock.
 *
 * @remarks
 * Re-books the unit's cost layer at `unitCost` and posts the difference
 * against the offset account. The unit must be the only one of its serial on
 * hand at one location, of a FIFO or LIFO item.
 *
 * @mcp
 */
export const recostSerialUnit = defineServiceFn({
  input: service.recostSerialUnitInput,
  permission: Permissions.Accounting.Reporting.Edit,
  async run(ctx, input) {
    return run(ctx, "recost-serial-unit", () =>
      service.recostSerialUnit(ctx, input)
    );
  }
});

/**
 * Preview or commit a pre-cutover batch of opening inventory cost layers.
 *
 * @remarks
 * Pre-cutover bulk loader (`accountingCutoverDate IS NULL`, 1 to 500 layers
 * per batch, up to 1 MiB) writing `trackedEntity` (for serial/batch items),
 * `itemLedger` (`documentType = null`, historical `postingDate`), `costLedger`
 * (`cost = round(quantity * unitCost)`, `remainingQuantity = quantity`,
 * `trackedEntityId`, `projectId`, historical `postingDate`, and strictly
 * chronological `createdAt` preserving input order for same-day ties), and
 * idempotent `externalIntegrationMapping` (`entityType = "openingInventoryLayer"`).
 *
 * Set `dryRun: true` for a side-effect-free preview returning row dispositions,
 * projected totals, and an HMAC `confirmationToken`. Set `dryRun: false` to
 * commit atomically under lock with outbound sync suppression. Identical
 * replays return `status: "unchanged"` with zero duplicate rows. Refused with
 * `AlreadyActivated` once accounting cutover is active.
 *
 * @param sourceSystem - Source ERP slug (letters, digits, `.`, `_`, `-`).
 * @param sourceCompanyId - Source ERP company id preserved verbatim as text.
 * @param snapshotId - Frozen source snapshot identifier.
 * @param batchId - Optional batch identifier for checkpoint correlation.
 * @param sourceRevision - Optional batch-level source revision (defaults to `"1"`).
 * @param extractedAt - Optional ISO extraction timestamp from the source snapshot.
 * @param cutoverDate - Optional planned cutover date (YYYY-MM-DD); every layer postingDate must precede it.
 * @param dryRun - True for side-effect-free preview; false for atomic commit.
 * @param confirmationToken - Optional HMAC preview token verified under lock.
 * @param rows - 1 to 500 opening inventory layers in chronological tie-break order.
 *
 * @mcp
 */
export const importOpeningLayers = defineServiceFn({
  input: importOpeningLayersValidator,
  permission: Permissions.Inventory.Quantities.Edit,

  async run(ctx, input) {
    return service.stageOpeningInventoryLayersBatch(ctx, input);
  }
});
