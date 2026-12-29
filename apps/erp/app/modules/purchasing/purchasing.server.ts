// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import {
  type Database,
  fetchAllByIds,
  getCompanyTimeZone,
  getPlanningWeekStartDay,
  type Json
} from "@carbon/database";
import {
  anyOf,
  ITEM_PAGES,
  tableReadGate,
  Permissions
} from "@carbon/database/access";
import { classify } from "@carbon/database/database-error";
import { assertPostingStatusUnchanged } from "@carbon/database/journal-posting-status";
import {
  approvalRequestStatus,
  purchaseOrderForceDeleteRequestStatus,
  purchaseOrderStatus,
  purchaseRequisitionStatus,
  supplierQuoteStatus,
  supplierSupplierStatus
} from "@carbon/database/lifecycle";
import { Result } from "@carbon/database/postgrest";
import { applyRate, round, SCALE } from "@carbon/database/precision";
import {
  releasePurchaseRequisitions,
  reopenOrderedPurchaseRequisitions,
  syncReceivedPurchaseRequisitions
} from "@carbon/database/purchase-requisition";
import {
  convertUnitPrice,
  supplierPartCurrency
} from "@carbon/database/supplier-part-price";
import { PART_NUMBER_DISPLAYS } from "@carbon/documents/utils";
import { approvalDecisionValidator } from "@carbon/ee/approvals";
import {
  canApproveRequest,
  getAdminApprovers,
  getApprovalRuleByAmount,
  getApproverUserIdsForRule,
  getLatestApprovalRequestForDocument,
  isApprovalRequired,
  isCompanyAdmin
} from "@carbon/ee/approvals.server";
import {
  decideApprovalRequest,
  openApprovalRequests
} from "@carbon/ee/approvals/document.server";
import {
  ConflictError,
  ForbiddenError,
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  refusal,
  ValidationError,
  withFailureMessage
} from "@carbon/errors";
import { storage, storedDocumentPdfName } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { checkPartyContactRequirement } from "@carbon/lib/party-contact.server";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import type { JSONContent } from "@carbon/react";
import { colorNames } from "@carbon/utils/color";
import { PO_EMAIL_ATTACHMENT_LIMIT_MB } from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import { groupBy, patchOf } from "@carbon/utils/object";
import { requireAffected } from "@carbon/utils/require-affected";
import { sanitize } from "@carbon/utils/supabase";
import { taxableBase } from "@carbon/utils/tax";
import { tiptapToHTML } from "@carbon/utils/tiptap";
import { type CalendarDate, parseDate } from "@internationalized/date";
import { z } from "zod";
import {
  getExchangeRate,
  getTaxCodeInputs
} from "~/modules/accounting/accounting.service";
import {
  decideLineTax,
  updatedTaxCodeId
} from "~/modules/accounting/accounting.utils";
import {
  signRecordFileUrl,
  upsertDocument
} from "~/modules/documents/documents.service";
import {
  postReceipt,
  RECEIPT_VOID_STOCK_MOVED_ERROR
} from "~/modules/inventory/inventory.service";
import { getMethodTreeArray, itemRule } from "~/modules/items/items.service";
import {
  classifyPlanningOrders,
  invalidOrderDateMessage,
  nothingOrderedMessage,
  pastStartRefusalMessages,
  type RefusedPlanningOrder
} from "~/modules/production/production.models";
import {
  applyPlannedOrderTargets,
  assignPlanningActions,
  dismissPlanningActions,
  getPlanningActionsByIds,
  type PlannedOrderPlanningAction,
  planningActionQuantity,
  plannedOrderTargetOf,
  reopenDismissedPlanningActions,
  replanAfterPlannedOrderChanges,
  runMRP,
  settleNewSupplyPlanningActions
} from "~/modules/production/production.service";
import {
  applyPurchasingLineActionsPermission,
  applyPurchasingPlanningActionsGate,
  plannedOrderChangePages
} from "~/modules/production/production.utils";
import {
  pegMovesForSettledActions,
  applyTransferPlanningActions,
  checkProjectBudget,
  getPlanningSegmentOwners,
  moveActionPegsToSupply
} from "~/modules/projects/projects.service";
import {
  getCompany,
  getCompanySettings
} from "~/modules/settings/settings.service";
import {
  FORCE_DELETE_NO_APPROVER_MESSAGE,
  FORCE_DELETE_UNKNOWN_APPROVER_MESSAGE,
  forceDeleteNotifiedApproverIds,
  IGNORED_LOCALE,
  incoterms,
  optionalTiptapDoc,
  purchaseOrderExternalNotesNote,
  purchaseOrderLineDescriptionNote,
  rfqLineDescriptionNote,
  supplierQuoteLineDescriptionNote
} from "~/modules/shared/shared.models";
import { customFieldValues } from "~/modules/shared/shared.models";
import {
  getLocationTimeZone,
  INVENTORY_VOID_BEFORE_CUTOVER_ERROR,
  invokePosting,
  isActiveCompanyEmployee,
  refuseKeyWithout,
  refuseUnlessOwned,
  refuseWithoutEmailDelivery
} from "~/modules/shared/shared.service";
import { designatedApproverId } from "~/modules/shared/shared.service";
import { supplierQuoteToPurchaseOrderPermission } from "~/modules/shared/shared.utils";
import { getUser } from "~/modules/users/users.service";
import { ERP_URL, path } from "~/utils/path";
import {
  canCreatePurchaseOrderRevision,
  finalizePurchasingRfqAndNotifyPermission,
  findMergeablePlanningLine,
  findPlanningPurchaseOrder,
  getRfqLinesFromMethod,
  importOpeningPurchaseReceiptsValidator,
  groupRequestQuoteLines,
  isIsoDate,
  isPurchaseOrderAmendable,
  isPurchaseOrderDateField,
  isPurchaseOrderEditableFromPlanning,
  isPurchaseOrderForceDeleteConfirmed,
  isPurchaseOrderLocked,
  isPurchaseReturnOrderLocked,
  isRfqLocked,
  isSupplierQuoteLocked,
  leaseClassificationValidator,
  leaseModifyValidator,
  leasePurchaseValidator,
  leaseTerminateValidator,
  lockedReturnLineField,
  PURCHASE_ORDER_FORCE_DELETE_MIN_REASON_LENGTH,
  PURCHASE_ORDER_REOPEN_STATUSES,
  plannedOrderValidator,
  planningPurchaseOrderWeek,
  promisedDateOf,
  purchaseOrderDeleteRefusal,
  purchaseOrderEditRefusal,
  purchaseOrderForceDeleteApprovalRefusal,
  purchaseOrderForceDeleteBlockerMessage,
  purchaseOrderForceDeleteWithdrawRefusal,
  purchaseOrderLineDateFields,
  purchaseOrderLineDateRefusal,
  purchaseOrderLineReceivingIntents,
  purchaseOrderLineTypeForItem,
  purchaseOrderPromisedDateRefusal,
  purchaseOrderStatusType,
  priceRequisitionLine,
  purchaseRequisitionIdsValidator,
  purchaseRequisitionOrderRefusal,
  purchaseRequisitionUpdateValidator,
  purchaseRequisitionValidator,
  purchaseReturnOrderLineValidator,
  purchasingRfqFinalizeValidator,
  purchasingRfqValidator,
  type RfqLineFromMethod,
  requestQuoteValidator,
  selectedLineSchema,
  selectedLinesValidator,
  supplierQuoteFinalizeValidator,
  taxPairForQuantity
} from "./purchasing.models";
import { renderPurchaseReturnOrderPdf } from "./purchasing.pdf";
import * as service from "./purchasing.service";
import type { PurchaseOrderStatus } from "./types";

// ── Operations ──────────────────────────────────────────────────────────────
// `defineServiceFn` operations: what the routes, the API and MCP call, so each
// holds every check its button made. Listed by entity in `index.server.ts`.

const logger = getLogger("erp", "purchasing");

/** Custom field values, as `setCustomFields` reads them from a form. */
const customFieldsInput = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);
// ── RFQs ────────────────────────────────────────────────────────────────────

/**
 * Create a request for quotation.
 *
 * @remarks
 * Creates the RFQ, numbered from the `purchasingRfq` sequence unless `rfqId`
 * is given, then invites `supplierIds`. The two writes are separate: when the
 * suppliers cannot be saved, the RFQ exists without them and the error says
 * so.
 *
 * @mcp
 */

export const createPurchasingRfq = defineServiceFn({
  input: purchasingRfqValidator
    .omit({ id: true })
    .extend({ customFields: customFieldsInput.optional() }),
  permission: Permissions.Purchasing.Rfqs.Create,

  async run(ctx, { supplierIds, ...rfq }) {
    const companyId = ctx.company.id;
    const created = await service.insertPurchasingRFQ(ctx.asCaller.supabase, {
      ...rfq,
      rfqId: rfq.rfqId || undefined,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to insert RFQ",
        cause: created.error
      });
    }

    const suppliers = await service.upsertPurchasingRFQSuppliers(
      ctx.asCaller.supabase,
      created.data.id,
      supplierIds,
      companyId,
      ctx.auditUserId
    );
    if (suppliers.error) {
      return new InternalError({
        message: "Failed to assign suppliers",
        cause: suppliers.error
      });
    }
    return { id: created.data.id, rfqId: created.data.rfqId };
  }
});

const rfqDateFields = [
  "employeeId",
  "expirationDate",
  "locationId",
  "rfqDate"
] as const;

/**
 * Change one field on one or more RFQs.
 *
 * @remarks
 * `employeeId`, `expirationDate`, `locationId` and `rfqDate` take one value
 * (null clears it); `supplierIds` replaces the invited suppliers of every RFQ.
 * Refused when any of the RFQs is locked (Requested or Closed).
 *
 * @mcp
 */
export const updatePurchasingRfqs = defineServiceFn({
  input: z.discriminatedUnion("field", [
    z.object({
      ids: z.array(z.string()).min(1),
      field: z.enum(rfqDateFields),
      value: z.string().nullable()
    }),
    z.object({
      ids: z.array(z.string()).min(1),
      field: z.literal("supplierIds"),
      value: z.array(z.string())
    })
  ]),
  permission: Permissions.Purchasing.Rfqs.Edit,

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "purchasingRfq", input.ids);
    if (isServiceError(statuses)) return statuses;
    if (statuses.some(isRfqLocked)) {
      return new RuleError({ message: "Cannot modify a locked RFQ." });
    }

    if (input.field === "supplierIds") {
      const removed = await client
        .from("purchasingRfqSupplier")
        .delete()
        .in("purchasingRfqId", input.ids)
        .eq("companyId", companyId);
      if (removed.error) {
        return new InternalError({
          message: "Failed to update suppliers",
          cause: removed.error
        });
      }
      if (input.value.length === 0) return { ids: input.ids };
      const added = await client.from("purchasingRfqSupplier").insert(
        input.ids.flatMap((purchasingRfqId) =>
          input.value.map((supplierId) => ({
            purchasingRfqId,
            supplierId,
            companyId,
            createdBy: ctx.auditUserId
          }))
        )
      );
      if (added.error) {
        return new InternalError({
          message: "Failed to update suppliers",
          cause: added.error
        });
      }
      return { ids: input.ids };
    }

    if (input.field === "rfqDate" && !input.value) {
      return new ValidationError({ message: "RFQ date is required" });
    }
    const patch: Database["public"]["Tables"]["purchasingRfq"]["Update"] =
      patchOf(input.field, input.value || null);
    const update = await client
      .from("purchasingRfq")
      .update({
        ...patch,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", input.ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: "Failed to update the RFQ",
        cause: update.error
      });
    }
    return { ids: input.ids };
  }
});

/**
 * Cancel an RFQ.
 *
 * @remarks
 * Closes the RFQ, clears its assignee, and cancels every supplier quote it
 * raised. A failure to cancel the quotes is logged; the RFQ stays Closed.
 *
 * @mcp destructive
 */
export const cancelPurchasingRfq = defineServiceFn({
  input: z.object({ rfqId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.Edit,

  async run(ctx, { rfqId }) {
    const client = ctx.asCaller.supabase;
    const update = await service.updatePurchasingRFQStatus(client, {
      id: rfqId,
      status: "Closed",
      assignee: null,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to cancel RFQ",
        cause: update.error
      });
    }

    const linked = await service.getLinkedSupplierQuotes(client, rfqId);
    const quoteIds = (linked.data ?? []).map((link) => link.supplierQuoteId);
    if (quoteIds.length > 0) {
      // Purchasing → Supplier Quotes owns the quotes: cancelled as the
      // system, after this page's permission, this company's only.
      const quotes = await ctx.asSystem.supabase
        .from("supplierQuote")
        .update({ status: "Cancelled", updatedBy: ctx.auditUserId })
        .in("id", quoteIds)
        .eq("companyId", ctx.company.id)
        .in("status", supplierQuoteStatus.from("Cancelled"));
      if (quotes.error) {
        logger.error("Failed to cancel the RFQ's supplier quotes", {
          companyId: ctx.company.id,
          rfqId,
          error: quotes.error
        });
      }
    }
    return { rfqId };
  }
});

/**
 * List the item files an RFQ or supplier quote can share.
 *
 * @remarks
 * Each item's model, then the files on its Files tab, as
 * `getItemSupplierFiles` finds them. A file's `path` is what `partFiles` takes
 * on `finalizePurchasingRfqAndNotify` and `sendSupplierQuoteToSupplier`. Also
 * needs View on at least one of the item pages.
 *
 * @mcp read
 */
export const listItemSupplierFiles = defineServiceFn({
  input: z.object({ itemIds: z.array(z.string()) }),
  permission: Permissions.some(
    Permissions.Purchasing.Rfqs.View,
    Permissions.Purchasing.SupplierQuotes.View
  ),
  async run(ctx, { itemIds }) {
    // An item page too: the list is the items' Files tabs. Checked here so
    // the published permission stays the purchasing pages.
    const lacking = ctx.lacks({ anyOf: anyOf(ITEM_PAGES, "View") });
    if (lacking) return lacking;
    const files = await service.getItemSupplierFiles(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      ctx.company.id,
      itemIds
    );
    return files.map(({ itemId, filename, path, size }) => ({
      itemId,
      filename,
      path,
      size
    }));
  }
});

/**
 * Send an RFQ to its suppliers.
 *
 * @remarks
 * Creates one supplier quote per invited supplier, with the RFQ's lines and a
 * share link, and marks the RFQ Requested, in one transaction
 * (`finalize-purchasing-rfq`, which refuses an RFQ that is not Draft). Then,
 * for each supplier in `suppliers` with a `contactId` whose contact has an
 * email, emails the contact the quote's link with the RFQ's documents
 * attached. The sender is also a recipient. A failed email is logged and the
 * rest still go. Refused when the RFQ has no lines.
 *
 * `partFiles` are the storage paths of the line items' files to share
 * (`listItemSupplierFiles`); a path that is not one of them is ignored, and
 * none are shared when it is left out. They go in each email and are saved on
 * each quote (`sharedFilePaths`), whose share page lists only them.
 *
 * Returns `quotesCreated` and `emailsSent`; `emailsSent` counts the contacts
 * it tried to email, whether or not the send worked.
 *
 * @mcp
 */
export const finalizePurchasingRfqAndNotify = defineServiceFn({
  input: purchasingRfqFinalizeValidator.extend({ rfqId: z.string() }),
  permission: finalizePurchasingRfqAndNotifyPermission,

  async run(ctx, { rfqId, suppliers, partFiles }) {
    if (suppliers.some((supplier) => supplier.contactId)) {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const owned = await refuseUnlessOwned(ctx, "purchasingRfq", { id: rfqId });
    if (owned) return owned;

    const [rfq, lines] = await Promise.all([
      service.getPurchasingRFQ(client, rfqId),
      service.getPurchasingRFQLines(client, rfqId)
    ]);
    if (rfq.error)
      return new InternalError({
        message: "Failed to load RFQ",
        cause: rfq.error
      });
    if (lines.error) {
      return new InternalError({
        message: "Failed to load RFQ lines",
        cause: lines.error
      });
    }
    if ((lines.data ?? []).length === 0) {
      return new RuleError({ message: "No line items found for this RFQ" });
    }

    const [company, user, sharedFiles] = await Promise.all([
      getCompany(client, companyId),
      getUser(client, userId),
      service.getItemSupplierFiles(
        client,
        ctx.asSystem.pg,
        companyId,
        (lines.data ?? []).flatMap((line) =>
          line.itemId ? [line.itemId] : []
        ),
        partFiles ?? []
      )
    ]);

    const finalize = await invokePosting(
      ctx,
      "finalize-purchasing-rfq",
      { rfqId, sharedFilePaths: sharedFiles.map((file) => file.path) },
      service.finalizePurchasingRfq
    );
    if (finalize.error) {
      return withFailureMessage(
        finalize.error,
        "Failed to create supplier quotes"
      );
    }
    const quotes = finalize.data.quotes;

    const contactIdBySupplier = new Map(
      suppliers.flatMap((s) =>
        s.contactId ? [[s.supplierId, s.contactId] as const] : []
      )
    );
    const contacts = contactIdBySupplier.size
      ? await client
          .from("supplierContact")
          .select("id, contact(email, firstName)")
          .in("id", [...contactIdBySupplier.values()])
          .eq("companyId", companyId)
      : null;
    const contactById = new Map(
      (contacts?.data ?? []).map((row) => [row.id, row.contact])
    );
    const emails = quotes.flatMap((quote) => {
      const contactId = contactIdBySupplier.get(quote.supplierId);
      const contact = contactId ? contactById.get(contactId) : undefined;
      return contact?.email
        ? [
            {
              to: contact.email,
              firstName: contact.firstName ?? "there",
              quoteReadableId: quote.supplierQuoteId,
              externalLinkId: quote.externalLinkId
            }
          ]
        : [];
    });

    if (emails.length > 0 && company.data && user.data) {
      const attachments = [
        ...(await service.interactionAttachments(client, companyId, rfqId)),
        ...(await service.getSupplierInteractionLineAttachments(
          client,
          companyId,
          (lines.data ?? []).flatMap((line) => (line.id ? [line.id] : []))
        ))
      ];
      // The picked part files: attached while the email stays under the
      // limit, download links past it.
      const itemFiles = await service.supplierFileEmailParts(
        client,
        companyId,
        sharedFiles,
        attachments.reduce((sum, file) => sum + (file.size ?? 0), 0)
      );
      const notesHtml = tiptapToHTML(
        (rfq.data?.internalNotes ?? {}) as JSONContent
      );

      for (const email of emails) {
        const sent = await Result.tryPromise({
          try: async () => {
            const link = `${ERP_URL}${path.to.externalSupplierQuote(email.externalLinkId)}`;
            const body = `Hey ${email.firstName},\n\nPlease provide pricing and lead time(s) for the linked quote:`;
            const signature = `Thanks,\n${user.data.firstName} ${user.data.lastName}\n${company.data.name}`;
            await trigger("send-email", {
              document: true,
              to: [user.data.email, email.to],
              from: user.data.email,
              subject: `Supplier Quote ${email.quoteReadableId} from ${company.data.name}`,
              html: [
                body.replace(/\n/g, "<br>"),
                `<br><a href="${link}">${link}</a>`,
                itemFiles.html,
                notesHtml ? `<br><br>${notesHtml}` : "",
                `<br><br>${signature.replace(/\n/g, "<br>")}`
              ].join(""),
              text: `${body}\n\n${link}${itemFiles.text}\n\n${signature}`,
              attachments: [
                ...attachments.map(({ filename, path }) => ({
                  filename,
                  path
                })),
                ...itemFiles.attachments
              ],
              companyId
            });
          },
          catch: (error) => error
        });
        if (sent.isErr()) {
          logger.error("Failed to send email", { error: sent.error });
        }
      }
    }

    return { quotesCreated: quotes.length, emailsSent: emails.length };
  }
});

// ── Supplier quotes ─────────────────────────────────────────────────────────

const supplierQuoteTextFields = [
  "supplierContactId",
  "supplierLocationId",
  "supplierReference",
  "quotedDate"
] as const;

/**
 * Change one field on one or more supplier quotes.
 *
 * @remarks
 * `value` null clears the field. A new `supplierId` on one quote takes the
 * supplier's currency. A new `currencyCode` takes today's exchange rate
 * (refused when there is none). A new `expirationDate` (`YYYY-MM-DD`) sets the
 * quote Expired when it is before today on the company's calendar, else
 * Active. Refused when any of the quotes is locked.
 *
 * @mcp
 */
export const updateSupplierQuotes = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum([
      "supplierId",
      "currencyCode",
      "expirationDate",
      ...supplierQuoteTextFields
    ]),
    value: z.string().nullable()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "supplierQuote", ids);
    if (isServiceError(statuses)) return statuses;
    if (statuses.some(isSupplierQuoteLocked)) {
      return new RuleError({
        message: "Cannot modify a locked supplier quote. Reopen it first."
      });
    }

    const write = (
      patch: Database["public"]["Tables"]["supplierQuote"]["Update"]
    ) =>
      client
        .from("supplierQuote")
        .update({
          ...patch,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
        .in("id", ids)
        .eq("companyId", companyId);

    let patch: Database["public"]["Tables"]["supplierQuote"]["Update"];
    if (field === "supplierId") {
      patch = { supplierId: value ?? undefined };
      if (value && ids.length === 1) {
        const supplier = await client
          .from("supplier")
          .select("currencyCode")
          .eq("id", value)
          .single();
        if (supplier.data?.currencyCode) {
          patch.currencyCode = supplier.data.currencyCode;
        }
      }
    } else if (field === "expirationDate") {
      let expirationDate: CalendarDate | null = null;
      if (value) {
        const parsed = Result.try({
          try: () => parseDate(value),
          catch: (error) => error
        });
        if (parsed.isErr()) {
          return new ValidationError({ message: "Invalid expiration date" });
        }
        expirationDate = parsed.value;
      }
      // Expiry is judged on the company's calendar — one set of books, one
      // "today" — not the server's or the editing user's.
      const today = datetime.today(await getCompanyTimeZone(client, companyId));
      patch = {
        status:
          expirationDate && today.compare(expirationDate) > 0
            ? "Expired"
            : "Active",
        expirationDate: expirationDate ? expirationDate.toString() : null
      };
    } else if (field === "quotedDate" && !value) {
      return new ValidationError({ message: "Quoted date is required" });
    } else {
      patch = patchOf(field, value ? value : null);
    }

    if (patch.currencyCode) {
      const rate = await getExchangeRate(client, companyId, patch.currencyCode);
      if (rate.error) {
        return new RuleError({
          message: rate.error.message,
          cause: rate.error
        });
      }
      patch.exchangeRate = rate.data;
    }

    const update = await write(patch);
    if (update.error) {
      return new InternalError({
        message: "Failed to update the quote",
        cause: update.error
      });
    }
    return { ids };
  }
});
/**
 * Check a supplier quote's prices and mark it Active.
 *
 * @remarks
 * Refused when the company requires a reachable supplier contact and the
 * supplier has none. Makes sure the quote has a share link, then
 * (`finalize-supplier-quote`, one transaction) checks every line is priced,
 * marks the quote Active and writes the supplier's price list.
 *
 * @mcp
 */
export const finalizeSupplierQuoteWithLink = defineServiceFn({
  input: z.object({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.Create,

  async run(ctx, { supplierQuoteId }) {
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;

    const owned = await refuseUnlessOwned(ctx, "supplierQuote", {
      id: supplierQuoteId
    });
    if (owned) return owned;

    const quote = await service.getSupplierQuote(client, supplierQuoteId);
    if (quote.error) {
      return new InternalError({
        message: "Failed to get supplier quote",
        cause: quote.error
      });
    }

    // A supplier with no reachable contact cannot be created as a vendor at
    // a connected platform, so its documents are rejected there long after
    // anyone is watching. No-op unless the company has turned it on.
    const contactRule = await checkPartyContactRequirement(client, companyId, {
      kind: "supplier",
      id: quote.data.supplierId
    });
    if (contactRule) return new RuleError({ message: contactRule });

    const link = await service.supplierQuoteLink(ctx, {
      ...quote.data,
      id: supplierQuoteId
    });
    if (isServiceError(link)) return link;

    const finalize = await invokePosting(
      ctx,
      "finalize-supplier-quote",
      { supplierQuoteId },
      service.finalizeSupplierQuote
    );
    if (finalize.error) {
      return withFailureMessage(
        finalize.error,
        "Failed to finalize supplier quote"
      );
    }
    return { supplierQuoteId };
  }
});

/**
 * Send a supplier quote to the supplier.
 *
 * @remarks
 * Makes sure the quote has a share link and stamps it sent; the status stays
 * as it is. With `notification` Email, emails `supplierContact` (required
 * then, and it needs an email address) the link, copying `cc`, with the
 * interaction's and the lines' documents and the picked part files attached
 * (`supplierFileEmailParts`). The sender is also a recipient. Share sends
 * nothing: the link is shared by hand.
 *
 * The quote is marked sent before the email goes out, so an email error comes
 * back after the quote is already marked sent.
 *
 * `partFiles` are the storage paths of the line items' files to share
 * (`listItemSupplierFiles`); a path that is not one of them is ignored. When
 * sent, they replace the quote's `sharedFilePaths` (what its share page
 * lists); left out, the email carries no part files and the quote keeps the
 * ones it had.
 *
 * @mcp
 */
export const sendSupplierQuoteToSupplier = defineServiceFn({
  input: supplierQuoteFinalizeValidator.safeExtend({
    supplierQuoteId: z.string()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Create,

  async run(
    ctx,
    { supplierQuoteId, notification, supplierContact, cc, bcc, partFiles }
  ) {
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const owned = await refuseUnlessOwned(ctx, "supplierQuote", {
      id: supplierQuoteId
    });
    if (owned) return owned;

    if (notification === "Email" && !supplierContact) {
      return new ValidationError({
        message: "Supplier contact is required for email"
      });
    }

    if (
      notification === "Email" &&
      supplierContact &&
      !(await service.supplierContactHasEmail(
        client,
        supplierContact,
        companyId
      ))
    ) {
      return new ValidationError({
        message:
          "The supplier contact has no email address. Pick another contact, or send without email."
      });
    }

    const quote = await service.getSupplierQuote(client, supplierQuoteId);
    if (quote.error) {
      return new InternalError({
        message: "Failed to get supplier quote",
        cause: quote.error
      });
    }

    const link = await service.supplierQuoteLink(ctx, {
      ...quote.data,
      id: supplierQuoteId
    });
    if (isServiceError(link)) return link;

    const lines = await service.getSupplierQuoteLines(client, supplierQuoteId);
    if (lines.error) {
      return new InternalError({
        message: "Failed to load supplier quote lines",
        cause: lines.error
      });
    }
    const sharedFiles = partFiles
      ? await service.getItemSupplierFiles(
          client,
          ctx.asSystem.pg,
          companyId,
          (lines.data ?? []).flatMap((line) =>
            line.itemId ? [line.itemId] : []
          ),
          partFiles
        )
      : [];

    const send = await service.sendSupplierQuote(
      client,
      supplierQuoteId,
      userId,
      partFiles ? sharedFiles.map((file) => file.path) : undefined
    );
    if (send.error) {
      return new InternalError({
        message: "Failed to send supplier quote",
        cause: send.error
      });
    }

    if (notification !== "Email") return { supplierQuoteId };
    if (!supplierContact) {
      return new ValidationError({
        message: "Supplier contact is required for email"
      });
    }

    const [company, contact, user] = await Promise.all([
      getCompany(client, companyId),
      service.getSupplierContact(client, supplierContact, companyId),
      getUser(client, userId)
    ]);
    if (!company.data || !contact.data?.contact || !user.data) {
      return new InternalError({
        message: "Failed to send email",
        cause: company.error ?? contact.error ?? user.error
      });
    }

    const interactionId = quote.data.supplierInteractionId;
    const attachments = [
      ...(interactionId
        ? await service.interactionAttachments(
            client,
            companyId,
            interactionId,
            { withoutPurchaseOrderPdfs: true }
          )
        : []),
      ...(await service.getSupplierInteractionLineAttachments(
        client,
        companyId,
        (lines.data ?? []).flatMap((line) => (line.id ? [line.id] : []))
      ))
    ];
    const itemFiles = await service.supplierFileEmailParts(
      client,
      companyId,
      sharedFiles,
      attachments.reduce((sum, file) => sum + (file.size ?? 0), 0)
    );

    const url = `${ERP_URL}${path.to.externalSupplierQuote(link)}`;
    const body = `Hey ${
      contact.data.contact.firstName || "there"
    },\n\nPlease provide pricing and lead time(s) for the linked quote:`;
    const signature = `Thanks,\n${user.data.firstName} ${user.data.lastName}\n${company.data.name}`;
    const sent = await Result.tryPromise({
      try: () =>
        trigger("send-email", {
          document: true,
          to: [user.data.email, contact.data.contact.email].filter(
            Boolean
          ) as string[],
          cc: cc?.length ? cc : undefined,
          bcc: bcc?.length ? bcc : undefined,
          from: user.data.email,
          subject: `Supplier Quote ${quote.data.supplierQuoteId} from ${company.data.name}`,
          html: `${body.replace(/\n/g, "<br>")}<br><a href="${url}">${url}</a>${itemFiles.html}<br><br>${signature.replace(/\n/g, "<br>")}`,
          text: `${body}\n\n${url}${itemFiles.text}\n\n${signature}`,
          attachments: [
            ...attachments.map(({ filename, path }) => ({ filename, path })),
            ...itemFiles.attachments
          ],
          companyId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to send email", cause })
    });
    if (sent.isErr()) return sent.error;
    return { supplierQuoteId };
  }
});

// ── Supplier quote share link ────────────────────────────────────────────────
// The supplier answers through the quote's share link, which is the only
// credential: these run as the system, in the quote's company, on behalf of
// the quote's creator (`shareLinkContext`).
const supplierResponder = {
  submittedBy: z.string().min(1),
  submittedByEmail: z.string().email()
};

/**
 * The supplier submits prices from a quote's share link.
 *
 * @remarks
 * Every line must be the quote's. Writes the price of each selected quantity
 * with its tax (`supplierQuotePriceTaxes`: a code's rate, else the rate
 * derived from the amounts; a Reverse Charge code refuses a tax amount),
 * sets the quote Active with who
 * submitted it in its `externalNotes`, and notifies the company's
 * supplier-quote group. A failed notification is logged; the submission stands.
 */
export const submitDigitalSupplierQuote = defineServiceFn({
  input: z.object({
    supplierQuoteId: z.string(),
    ...supplierResponder,
    selectedLines: z.record(
      z.string(),
      z.record(z.string(), selectedLineSchema)
    )
  }),
  permission: "system",

  async run(
    ctx,
    { supplierQuoteId, submittedBy, submittedByEmail, selectedLines }
  ) {
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const quote = await service.sharedSupplierQuote(ctx, supplierQuoteId);
    if (isServiceError(quote)) return quote;

    const prices = Object.entries(selectedLines).flatMap(
      ([lineId, byQuantity]) =>
        Object.entries(byQuantity).flatMap(([quantity, line]) =>
          Number(quantity) > 0 && line.quantity > 0
            ? [{ lineId, quantity: Number(quantity), line }]
            : []
        )
    );

    // The line ids come from the link's visitor and every write below runs as
    // the service role: each line must be this quote's.
    const lineIds = [...new Set(prices.map(({ lineId }) => lineId))];
    const itemByLine = new Map<string, string | null>();
    if (lineIds.length > 0) {
      const owned = await client
        .from("supplierQuoteLine")
        .select("id, itemId")
        .eq("supplierQuoteId", supplierQuoteId)
        .eq("companyId", companyId)
        .in("id", lineIds);
      if (owned.error) {
        return new InternalError({
          message: "Failed to read the quote lines",
          cause: owned.error
        });
      }
      if (owned.data.length !== lineIds.length) {
        return new ValidationError({
          message: "Invalid selected lines data"
        });
      }
      for (const line of owned.data) itemByLine.set(line.id, line.itemId);
    }

    const existing =
      lineIds.length > 0
        ? await client
            .from("supplierQuoteLinePrice")
            .select("supplierQuoteLineId, quantity, taxCodeId")
            .eq("supplierQuoteId", supplierQuoteId)
            .in("supplierQuoteLineId", lineIds)
        : { data: [], error: null };
    if (existing.error) {
      return new InternalError({
        message: "Failed to save quote prices",
        cause: existing.error
      });
    }
    const stored = new Map(
      existing.data.map((row) => [
        `${row.supplierQuoteLineId}:${row.quantity}`,
        row.taxCodeId
      ])
    );

    // The share page collects amounts only. A price takes a code (its own,
    // else the supplier's) at the code's rate; with none, the rate the
    // amounts give over unit price × quantity + shipping.
    const taxes = await service.supplierQuotePriceTaxes(client, {
      companyId,
      supplierId: quote.supplierId,
      date:
        quote.quotedDate ??
        datetime.today(await getCompanyTimeZone(client, companyId)).toString(),
      prices: prices.map(({ lineId, quantity, line }) => ({
        itemId: itemByLine.get(lineId) ?? null,
        storedTaxCodeId: stored.get(`${lineId}:${quantity}`),
        supplierTaxAmount: line.supplierTaxAmount ?? 0,
        base: taxableBase(
          line.supplierUnitPrice ?? 0,
          quantity,
          line.supplierShippingCost ?? 0
        )
      }))
    });
    if (taxes.error !== null)
      return new ValidationError({ message: taxes.error });

    const now = datetime.timestamp();
    const userId = quote.createdBy;
    const writes = prices.map(({ lineId, quantity, line }, index) => {
      const fields = {
        supplierUnitPrice: line.supplierUnitPrice ?? 0,
        leadTime: line.leadTime ?? 0,
        supplierShippingCost: line.supplierShippingCost ?? 0,
        ...taxes.data[index]
      };
      return stored.has(`${lineId}:${quantity}`)
        ? client
            .from("supplierQuoteLinePrice")
            .update({ ...fields, updatedAt: now, updatedBy: userId })
            .eq("supplierQuoteId", supplierQuoteId)
            .eq("supplierQuoteLineId", lineId)
            .eq("quantity", quantity)
        : client.from("supplierQuoteLinePrice").insert({
            ...fields,
            supplierQuoteId,
            supplierQuoteLineId: lineId,
            companyId,
            quantity,
            exchangeRate: quote.exchangeRate ?? 1,
            createdBy: userId
          });
    });
    // ponytail: one write per price, as the page always did; batch if quotes grow large.
    const failed = (await Promise.all(writes)).find((write) => write.error);
    if (failed?.error) {
      return new InternalError({
        message: "Failed to save quote prices",
        cause: failed.error
      });
    }

    const submitted = await client
      .from("supplierQuote")
      .update({
        status: "Active",
        updatedAt: now,
        externalNotes: {
          ...((quote.externalNotes as Record<string, unknown>) || {}),
          lastSubmittedBy: submittedBy,
          lastSubmittedByEmail: submittedByEmail,
          lastSubmittedAt: now
        }
      })
      .eq("id", supplierQuoteId)
      .eq("companyId", companyId)
      .in("status", supplierQuoteStatus.from("Active"))
      .select("id");
    if (submitted.error) {
      return new InternalError({
        message: "Failed to submit the quote",
        cause: submitted.error
      });
    }
    if (submitted.data.length === 0) {
      return new RuleError({
        message: supplierQuoteStatus.refusal(quote.status, "Active")
      });
    }

    const settings = await getCompanySettings(client, companyId);
    if (settings.error) {
      logger.error("Failed to get company settings", { error: settings.error });
    }
    const groupIds = settings.data?.supplierQuoteNotificationGroup ?? [];
    if (groupIds.length > 0) {
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            companyId,
            documentId: supplierQuoteId,
            event: NotificationEvent.SupplierQuoteResponse,
            recipient: { type: "group", groupIds }
          }),
        catch: (error) => error
      });
      if (notified.isErr()) {
        logger.error("Failed to trigger supplier quote notification", {
          error: notified.error
        });
      }
    }

    return { supplierQuoteId };
  }
});

/**
 * The supplier declines a quote from its share link.
 *
 * @remarks
 * Sets the quote Declined, with who declined it and their note in its
 * `externalNotes`.
 */
export const declineDigitalSupplierQuote = defineServiceFn({
  input: z.object({
    supplierQuoteId: z.string(),
    ...supplierResponder,
    note: z.string().optional()
  }),
  permission: "system",

  async run(ctx, { supplierQuoteId, submittedBy, submittedByEmail, note }) {
    const client = ctx.asSystem.supabase;
    const quote = await service.sharedSupplierQuote(ctx, supplierQuoteId);
    if (isServiceError(quote)) return quote;

    const now = datetime.timestamp();
    const declined = await client
      .from("supplierQuote")
      .update({
        status: "Declined",
        updatedAt: now,
        externalNotes: {
          ...((quote.externalNotes as Record<string, unknown>) || {}),
          declineNote: note ?? null,
          declinedBy: submittedBy,
          declinedByEmail: submittedByEmail,
          declinedAt: now
        }
      })
      .eq("id", supplierQuoteId)
      .eq("companyId", ctx.company.id)
      .in("status", supplierQuoteStatus.from("Declined"))
      .select("id");
    if (declined.error) {
      return new InternalError({
        message: "Failed to decline the quote",
        cause: declined.error
      });
    }
    if (declined.data.length === 0) {
      return new RuleError({
        message: supplierQuoteStatus.refusal(quote.status, "Declined")
      });
    }
    return { supplierQuoteId };
  }
});

/**
 * The supplier writes notes on a quote line from the quote's share link.
 *
 * @remarks
 * `notes` is a TipTap document, or null to clear them. The line must be the
 * quote's.
 */
export const updateDigitalSupplierQuoteLineNotes = defineServiceFn({
  input: z.object({
    supplierQuoteId: z.string(),
    lineId: z.string(),
    notes: z.unknown()
  }),
  permission: "system",

  async run(ctx, { supplierQuoteId, lineId, notes }) {
    const updated = await requireAffected(
      ctx.asSystem.supabase
        .from("supplierQuoteLine")
        .update({
          externalNotes: (notes ?? null) as Json,
          updatedAt: datetime.timestamp()
        })
        .eq("id", lineId)
        .eq("supplierQuoteId", supplierQuoteId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (updated.error) {
      return new InternalError({
        message: "Failed to update notes",
        cause: updated.error
      });
    }
    return { lineId };
  }
});

// ── Suppliers ───────────────────────────────────────────────────────────────

/**
 * Open an approval request for a supplier.
 *
 * @remarks
 * Opens an approval request under the company's supplier approval rule, sets
 * the supplier Pending, and notifies the rule's approvers. Refused when
 * suppliers need no approval, or a request is already pending.
 *
 * @mcp
 */
export const requestSupplierApproval = defineServiceFn({
  input: z.object({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.Edit,

  async run(ctx, { supplierId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const owned = await refuseUnlessOwned(ctx, "supplier", { id: supplierId });
    if (owned) return owned;

    const opened = await openApprovalRequests(ctx.asSystem.supabase, {
      documentType: "supplier",
      documentIds: [supplierId],
      companyId,
      userId
    });
    if (opened.status === "not-required") {
      return new RuleError({ message: "Suppliers do not require approval" });
    }
    if (opened.status !== "opened") {
      return new InternalError({ message: "Failed to submit for approval" });
    }
    if (opened.requested.length === 0) {
      return new ConflictError({
        message: "An approval request already exists for this supplier"
      });
    }

    const update = await requireAffected(
      ctx.asCaller.supabase
        .from("supplier")
        .update({
          supplierStatus: "Pending",
          updatedBy: userId,
          updatedAt: datetime.timestamp()
        })
        .eq("id", supplierId)
        .eq("companyId", companyId)
        .in("supplierStatus", supplierSupplierStatus.from("Pending"))
        .select("id")
    );
    if (update.error) {
      return new InternalError({
        message:
          "The approval request is open, but the supplier could not be set Pending",
        cause: update.error
      });
    }

    if (opened.approverIds.length > 0) {
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            event: NotificationEvent.ApprovalRequested,
            companyId,
            documentId: supplierId,
            documentType: "supplier",
            recipient: { type: "users", userIds: opened.approverIds },
            from: userId
          }),
        catch: (error) => error
      });
      if (notified.isErr()) {
        logger.error("Failed to trigger approval notification", {
          error: notified.error
        });
      }
    }
    return { supplierId };
  }
});

/**
 * Set a supplier Inactive.
 *
 * @remarks
 * Only someone who may approve suppliers may do it.
 *
 * @mcp destructive
 */
export const deactivateSupplier = defineServiceFn({
  input: z.object({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.Edit,

  async run(ctx, { supplierId }) {
    const companyId = ctx.company.id;
    const owned = await refuseUnlessOwned(ctx, "supplier", { id: supplierId });
    if (owned) return owned;

    const canApprove = await canApproveRequest(
      ctx.asSystem.supabase,
      { amount: null, documentType: "supplier", companyId },
      ctx.auditUserId
    );
    if (!canApprove) {
      return new ForbiddenError({
        message: "You do not have permission to deactivate this supplier"
      });
    }

    const update = await requireAffected(
      ctx.asCaller.supabase
        .from("supplier")
        .update({
          supplierStatus: "Inactive",
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
        .eq("id", supplierId)
        .eq("companyId", companyId)
        .in("supplierStatus", supplierSupplierStatus.from("Inactive"))
        .select("id")
    );
    if (update.error) {
      return new InternalError({
        message: "Failed to deactivate the supplier",
        cause: update.error
      });
    }
    return { supplierId };
  }
});

/**
 * Approve or reject a supplier's pending approval request.
 *
 * @remarks
 * Only an approver under the supplier rule may decide. Approving sets the
 * supplier Active; rejecting sets it Rejected. The requester is notified when
 * someone else decided.
 *
 * @mcp
 */
export const decideSupplierApproval = defineServiceFn({
  input: approvalDecisionValidator.extend({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.Edit,

  async run(ctx, { supplierId, approvalRequestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const owned = await refuseUnlessOwned(ctx, "supplier", { id: supplierId });
    if (owned) return owned;

    const result = await decideApprovalRequest(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        documentType: "supplier",
        documentId: supplierId,
        companyId,
        userId,
        approvalRequestId,
        decision,
        notes
      }
    );
    if (result.error) {
      return refusal(
        result.error.code === "not-found"
          ? "notFound"
          : result.error.code === "forbidden"
            ? "forbidden"
            : "internal",
        { message: result.error.message }
      );
    }

    if (result.requestedBy !== userId) {
      const notified = await Result.tryPromise({
        try: () =>
          trigger("notify", {
            event:
              decision === "Approved"
                ? NotificationEvent.ApprovalApproved
                : NotificationEvent.ApprovalRejected,
            companyId,
            documentId: supplierId,
            documentType: "supplier",
            recipient: { type: "user", userId: result.requestedBy },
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
    return { supplierId, decision };
  }
});
// ── Purchase return orders ──────────────────────────────────────────────────

const returnOrderTextFields = [
  "purchaseOrderId",
  "supplierContactId",
  "supplierLocationId",
  "supplierReference",
  "expirationDate",
  "locationId",
  "orderDate"
] as const;

/**
 * Change one field on one or more purchase return orders.
 *
 * @remarks
 * `value` null clears the field. A new `supplierId` on one return takes the
 * supplier's currency and today's rate. A new `currencyCode` takes today's
 * rate (refused when there is none). Refused when any of the returns is
 * Completed or Cancelled.
 *
 * @mcp
 */
export const updateReturnOrders = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum(["supplierId", "currencyCode", ...returnOrderTextFields]),
    value: z.string().nullable()
  }),
  permission: Permissions.Purchasing.Returns.Edit,

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "purchaseReturnOrder", ids);
    if (isServiceError(statuses)) return statuses;
    if (statuses.some(isPurchaseReturnOrderLocked)) {
      return new RuleError({
        message: "Cannot modify a completed or cancelled return order."
      });
    }

    let patch: Database["public"]["Tables"]["purchaseReturnOrder"]["Update"];
    if (field === "supplierId") {
      patch = { supplierId: value ?? undefined };
      if (value && ids.length === 1) {
        const supplier = await client
          .from("supplier")
          .select("currencyCode")
          .eq("id", value)
          .single();
        const currencyCode = supplier.data?.currencyCode;
        if (currencyCode) {
          const rate = await getExchangeRate(client, companyId, currencyCode);
          if (rate.error)
            return new RuleError({
              message: rate.error.message,
              cause: rate.error
            });
          patch = { ...patch, currencyCode, exchangeRate: rate.data };
        }
      }
    } else if (field === "currencyCode" && value) {
      // Missing rate = refusal, never a stale rate or 1.
      const rate = await getExchangeRate(client, companyId, value);
      if (rate.error)
        return new RuleError({
          message: rate.error.message,
          cause: rate.error
        });
      patch = { currencyCode: value, exchangeRate: rate.data };
    } else if (field === "currencyCode") {
      return new ValidationError({ message: "Currency is required" });
    } else if (field === "orderDate" && !value) {
      return new ValidationError({ message: "Order date is required" });
    } else {
      patch = patchOf(field, value ? value : null);
    }

    const update = await client
      .from("purchaseReturnOrder")
      .update({
        ...patch,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .in("id", ids)
      .eq("companyId", companyId);
    if (update.error) {
      return new InternalError({
        message: "Failed to update the return order",
        cause: update.error
      });
    }
    return { ids };
  }
});

/**
 * Cancel a purchase return order.
 *
 * @remarks
 * Refused when the return is Completed or Cancelled, or has a shipment or
 * shipped quantity. Locks the return first, so a shipment posting at the
 * same time either wins or sees it Cancelled.
 *
 * @mcp destructive
 */
export const cancelReturnOrder = defineServiceFn({
  input: z.object({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.Edit,

  async run(ctx, { purchaseReturnOrderId }) {
    const cancelled = await Result.tryPromise({
      try: () =>
        service.cancelPurchaseReturnOrder(ctx.asSystem.pg, {
          id: purchaseReturnOrderId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (cancelled.isErr()) {
      return service.refusedBy(ctx, cancelled.error, "Failed to update status");
    }
    return { purchaseReturnOrderId };
  }
});

/**
 * Reopen a purchase return order.
 *
 * @remarks
 * Sets a To Ship or Cancelled return back to Draft, so its lines can be
 * edited and it can be confirmed again. Refused when anything has shipped.
 *
 * @mcp
 */
export const reopenReturnOrder = defineServiceFn({
  input: z.object({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.Edit,

  async run(ctx, { purchaseReturnOrderId }) {
    const reopened = await Result.tryPromise({
      try: () =>
        service.reopenPurchaseReturnOrder(ctx.asSystem.pg, {
          id: purchaseReturnOrderId,
          companyId: ctx.company.id,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (reopened.isErr()) {
      return service.refusedBy(ctx, reopened.error, "Failed to update status");
    }
    return { purchaseReturnOrderId };
  }
});

const returnOrderLineInput = purchaseReturnOrderLineValidator
  .omit({ id: true, purchaseReturnOrderId: true })
  .extend({
    purchaseReturnOrderId: z.string(),
    customFields: customFieldsInput.optional()
  });

/**
 * Add a line to a Draft purchase return order.
 *
 * @remarks
 * Only while the return is Draft: quantities are checked against their source
 * lines at Confirm. A line added from a purchase order or receipt line links
 * the return to that purchase order when it has none yet (best effort). The
 * batch or serial to send back is `trackedEntityIds`; with none given and a
 * receipt line holding exactly one Available entity, that one is chosen.
 *
 * @mcp
 */
export const addReturnOrderLine = defineServiceFn({
  input: returnOrderLineInput,
  permission: Permissions.Purchasing.Returns.Create,

  async run(ctx, { trackedEntityIds, ...line }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const orderId = line.purchaseReturnOrderId;

    const order = await service.getPurchaseReturnOrder(client, orderId);
    if (isPurchaseReturnOrderLocked(order.data?.status)) {
      return new RuleError({
        message: "Cannot add lines to a completed or cancelled return order."
      });
    }
    if (order.data?.status !== "Draft") {
      return new RuleError({
        message: "Lines can only be added while the return order is Draft"
      });
    }

    const created = await service.upsertPurchaseReturnOrderLine(client, {
      ...line,
      companyId,
      createdBy: userId
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create return order line",
        cause: created.error
      });
    }
    const id = created.data.id;

    // The first line's order wins and a manually linked header is never
    // overwritten, so a return across several orders still works.
    if (!order.data.purchaseOrderId) {
      let purchaseOrderLineId = line.purchaseOrderLineId ?? null;
      if (!purchaseOrderLineId && line.receiptLineId) {
        const receiptLine = await client
          .from("receiptLine")
          .select("lineId")
          .eq("id", line.receiptLineId)
          .eq("companyId", companyId)
          .maybeSingle();
        purchaseOrderLineId = receiptLine.data?.lineId ?? null;
      }
      if (purchaseOrderLineId) {
        const purchaseOrderLine = await client
          .from("purchaseOrderLine")
          .select("purchaseOrderId")
          .eq("id", purchaseOrderLineId)
          .eq("companyId", companyId)
          .maybeSingle();
        if (purchaseOrderLine.data?.purchaseOrderId) {
          await client
            .from("purchaseReturnOrder")
            .update({
              purchaseOrderId: purchaseOrderLine.data.purchaseOrderId,
              updatedBy: userId
            })
            .eq("id", orderId)
            .eq("companyId", companyId);
        }
      }
    }

    let entityIds = trackedEntityIds ?? [];
    if (entityIds.length === 0 && line.receiptLineId) {
      const returnable = await service.getReturnableEntitiesForReceiptLine(
        client,
        companyId,
        line.itemId,
        line.receiptLineId
      );
      if (!returnable.error && returnable.data?.length === 1) {
        entityIds = [returnable.data[0].id];
      }
    }
    if (entityIds.length > 0) {
      const set = await service.setPurchaseReturnOrderLineTrackedEntities(
        client,
        id,
        companyId,
        entityIds,
        userId
      );
      if (set.error) {
        return new InternalError({
          message:
            "The line was added, but its tracked entities could not be set",
          cause: set.error
        });
      }
    }
    return { id };
  }
});

/**
 * Change a line of a purchase return order.
 *
 * @remarks
 * Refused when the return is Completed or Cancelled, or the line is not on it.
 * Once the return is confirmed, the quantity, item, unit price, restocking
 * fee, unit of measure and source links are locked: they were checked against
 * their source lines at Confirm.
 *
 * `trackedEntityIds` replaces the line's batches and serials. Leaving it out
 * clears them.
 *
 * @mcp
 */
export const updateReturnOrderLine = defineServiceFn({
  input: returnOrderLineInput.extend({ lineId: z.string() }),
  permission: Permissions.Purchasing.Returns.Edit,

  async run(ctx, { lineId, trackedEntityIds, ...line }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orderId = line.purchaseReturnOrderId;

    const order = await service.getPurchaseReturnOrder(client, orderId);
    if (isPurchaseReturnOrderLocked(order.data?.status)) {
      return new RuleError({
        message: "Cannot modify a completed or cancelled return order."
      });
    }

    const existing = await client
      .from("purchaseReturnOrderLine")
      .select(
        "purchaseReturnOrderId, quantity, itemId, unitPrice, restockFeePercent, unitOfMeasureCode, purchaseOrderLineId, receiptLineId, purchaseInvoiceLineId"
      )
      .eq("id", lineId)
      .eq("companyId", companyId)
      .single();
    if (existing.error || existing.data.purchaseReturnOrderId !== orderId) {
      return new NotFoundError({
        message: "This line does not belong to this return order"
      });
    }

    if (order.data?.status !== "Draft") {
      const locked = lockedReturnLineField(line, existing.data);
      if (locked) {
        return new RuleError({
          message: `${locked} is locked after confirmation`
        });
      }
    }

    const update = await service.upsertPurchaseReturnOrderLine(client, {
      ...line,
      id: lineId,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return new InternalError({
        message: "Failed to update return order line",
        cause: update.error
      });
    }

    const set = await service.setPurchaseReturnOrderLineTrackedEntities(
      client,
      lineId,
      companyId,
      trackedEntityIds ?? [],
      ctx.auditUserId
    );
    if (set.error) {
      return new InternalError({
        message: "Failed to set tracked entities",
        cause: set.error
      });
    }
    return { id: lineId };
  }
});

// ── Leases (lessee) ─────────────────────────────────────────────────────────
/**
 * Activate a Draft lease.
 *
 * @remarks
 * Classifies and measures each leased asset, posts the commencement journal
 * (or the opening balance, for a lease that commenced before the accounting
 * cutover) and writes the monthly schedule, in one transaction. Refused for a
 * lease that is not Draft, has no asset, an asset with no payment row, a
 * currency other than the base currency, or a Skipped payment no opening
 * balance holds.
 *
 * @mcp
 */
export const activateLease = defineServiceFn({
  input: z.object({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.Edit,

  async run(ctx, { leaseId }) {
    const refused = await service.postLease(
      ctx,
      { type: "activate", leaseId },
      "Failed to activate lease"
    );
    return refused ?? { leaseId };
  }
});

/**
 * Cancel an Active lease.
 *
 * @remarks
 * Undoes an activation: voids its commencement or opening journal and deletes
 * the schedule. Refused for a Draft (delete it instead), and for a lease with
 * a Modify, Terminate or Purchase, an invoiced payment, or a posted or held
 * lease run month.
 *
 * @mcp destructive
 */
export const cancelLease = defineServiceFn({
  input: z.object({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.Edit,

  async run(ctx, { leaseId }) {
    const refused = await service.postLease(
      ctx,
      { type: "cancel", leaseId },
      "Failed to cancel lease"
    );
    return refused ?? { leaseId };
  }
});

/**
 * Modify an Active lease from an effective date.
 *
 * @remarks
 * Updates the term, rate, frequency and escalation, cuts each active asset's
 * remaining payments again at the payment in `lines`, remeasures each
 * capitalized asset, posts the adjustment and rewrites the unposted schedule,
 * in one transaction. The effective date must start a lease month and a
 * payment period, after every posted lease run month.
 *
 * @mcp
 */
export const modifyLease = defineServiceFn({
  input: leaseModifyValidator.safeExtend({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.Edit,

  async run(ctx, { leaseId, notes, ...terms }) {
    const refused = await service.postLease(
      ctx,
      { type: "modify", leaseId, ...terms, notes: notes ?? null },
      "Failed to modify lease"
    );
    return refused ?? { leaseId };
  }
});

/**
 * Terminate one leased asset early.
 *
 * @remarks
 * Deletes its Pending payments after the date, adds a Termination Penalty
 * payment of `penaltyAmount`, posts the derecognition with its gain or loss,
 * and sets the asset Terminated; the lease ends with its last asset. The
 * date must end a payment period, on or after the commencement.
 *
 * @mcp destructive
 */
export const terminateLeaseLine = defineServiceFn({
  input: leaseTerminateValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: Permissions.Purchasing.Leases.Edit,

  async run(ctx, { leaseId, leaseLineId, notes, ...terms }) {
    const refused = await service.postLease(
      ctx,
      {
        type: "terminate",
        leaseId,
        leaseLineId,
        ...terms,
        notes: notes ?? null
      },
      "Failed to terminate lease"
    );
    return refused ?? { leaseId, leaseLineId };
  }
});

/**
 * Exercise a leased asset's purchase option.
 *
 * @remarks
 * Posts the purchase, adds an Active fixed asset of `fixedAssetClassId` at
 * the asset's location, and sets the leased asset Purchased. Refused for a
 * Short-Term asset, and one with neither a purchase option nor ownership
 * transfer.
 *
 * @mcp
 */
export const purchaseLeaseLine = defineServiceFn({
  input: leasePurchaseValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: Permissions.Purchasing.Leases.Edit,

  async run(ctx, { leaseId, leaseLineId, notes, ...terms }) {
    const refused = await service.postLease(
      ctx,
      {
        type: "purchase",
        leaseId,
        leaseLineId,
        ...terms,
        notes: notes ?? null
      },
      "Failed to purchase the leased asset"
    );
    return refused ?? { leaseId, leaseLineId };
  }
});
/**
 * Override a Draft lease asset's classification.
 *
 * @remarks
 * Sets the asset Operating or Finance whatever the five tests say, with the
 * reason; activation keeps it. Only while the lease is Draft. Audit logged.
 *
 * @mcp
 */
export const overrideLeaseLineClassification = defineServiceFn({
  input: leaseClassificationValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: Permissions.Accounting.Leases.Edit,

  async run(ctx, { leaseId, leaseLineId, classification, reason }) {
    const refused = await service.writeClassificationOverride(ctx, {
      leaseId,
      leaseLineId,
      override: { classification, reason }
    });
    return refused ?? { leaseLineId, classification };
  }
});

/**
 * Remove a Draft lease asset's classification override.
 *
 * @remarks
 * The five tests decide the classification again. Only while the lease is
 * Draft. Audit logged.
 *
 * @mcp
 */
export const removeLeaseLineClassificationOverride = defineServiceFn({
  input: z.object({ leaseId: z.string(), leaseLineId: z.string() }),
  permission: Permissions.Accounting.Leases.Edit,

  async run(ctx, { leaseId, leaseLineId }) {
    const refused = await service.writeClassificationOverride(ctx, {
      leaseId,
      leaseLineId,
      override: null
    });
    return refused ?? { leaseLineId };
  }
});

// ── Purchase orders ─────────────────────────────────────────────────────────

const purchaseOrderHeaderFields = [
  "supplierContactId",
  "supplierLocationId",
  "supplierReference",
  "exchangeRate",
  "orderDate"
] as const;

const purchaseOrderDeliveryFields = [
  "receiptRequestedDate",
  "locationId",
  "deliveryDate"
] as const;

/**
 * Change one field on one or more purchase orders.
 *
 * @remarks
 * `value` null clears the field (an empty `supplierId` changes nothing). A
 * new `supplierId` on one order takes the supplier's currency and today's
 * rate; a new `currencyCode` takes today's rate (refused when there is none). `receiptRequestedDate`,
 * `receiptPromisedDate`, `locationId` and `deliveryDate` are the delivery's;
 * a new date also moves the lines still on the order's previous one. Refused
 * on an order in Needs Approval, Completed or Closed, except for
 * `deliveryDate`; `supplierId` and `currencyCode` are also refused on a
 * released order. `receiptPromisedDate` is refused once the order is fully
 * received (To Invoice, Completed or Closed). A new `exchangeRate` on a
 * released order that takes it above its approved amount sends it back to
 * Needs Approval.
 *
 * @mcp
 */
export const updatePurchaseOrders = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum([
      "supplierId",
      "currencyCode",
      "receiptPromisedDate",
      ...purchaseOrderHeaderFields,
      ...purchaseOrderDeliveryFields
    ]),
    value: z.string().nullable()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { ids, field, value }) {
    // One edit of these orders at a time: an exchange rate that sends an
    // order back to approval, and any other edit of it, never interleave.
    return service.withPurchaseOrderEditLock(ctx, ids, async () => {
      const client = ctx.asCaller.supabase;
      const companyId = ctx.company.id;
      const stamp = () => ({
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      });

      if (field === "receiptPromisedDate") {
        const statuses = await service.statusesOf(ctx, "purchaseOrder", ids);
        if (isServiceError(statuses)) return statuses;
        const refusal = statuses
          .map(purchaseOrderPromisedDateRefusal)
          .find((message) => message !== null);
        if (refusal) return new RuleError({ message: refusal });
      } else if (field !== "deliveryDate") {
        const statuses = await service.statusesOf(ctx, "purchaseOrder", ids);
        if (isServiceError(statuses)) return statuses;
        const refusal = statuses
          .map((status) =>
            purchaseOrderEditRefusal(status, {
              changesSupplierOrCurrency:
                field === "supplierId" || field === "currencyCode"
            })
          )
          .find((message) => message !== null);
        if (refusal) return new RuleError({ message: refusal });
      }

      const failed = (error: unknown) =>
        new InternalError({
          message: "Failed to update the purchase order",
          cause: error
        });

      if (isPurchaseOrderDateField(field)) {
        // One transaction: the lines compare against the order's previous date,
        // so they are written before the delivery row changes it.
        const saved = await ctx.transaction(async (tx) => {
          const db = tx.asSystem.pg;
          await service.cascadePurchaseOrderDateToLines(db, {
            companyId,
            userId: ctx.auditUserId,
            purchaseOrderIds: ids,
            field,
            value
          });
          await db
            .updateTable("purchaseOrderDelivery")
            .set({ [field]: value, ...stamp() })
            .where("id", "in", ids)
            .where("companyId", "=", companyId)
            .execute();
        });
        if (saved.isErr()) {
          return saved.error.category === "internal"
            ? failed(saved.error.cause)
            : saved.error;
        }
        return { ids };
      }

      if (field === "locationId") {
        const delivery = await client
          .from("purchaseOrderDelivery")
          .update({ locationId: value, ...stamp() })
          .in("id", ids)
          .eq("companyId", companyId);
        return delivery.error ? failed(delivery.error) : { ids };
      }

      let patch: Database["public"]["Tables"]["purchaseOrder"]["Update"];
      if (field === "supplierId") {
        patch = { supplierId: value ?? undefined };
        if (value && ids.length === 1) {
          const supplier = await client
            .from("supplier")
            .select("currencyCode")
            .eq("id", value)
            .single();
          const currencyCode = supplier.data?.currencyCode;
          if (currencyCode) {
            const rate = await getExchangeRate(client, companyId, currencyCode);
            if (rate.error)
              return new RuleError({
                message: rate.error.message,
                cause: rate.error
              });
            patch = { ...patch, currencyCode, exchangeRate: rate.data };
          }
        }
      } else if (field === "currencyCode" && value) {
        const rate = await getExchangeRate(client, companyId, value);
        if (rate.error)
          return new RuleError({
            message: rate.error.message,
            cause: rate.error
          });
        patch = { currencyCode: value, exchangeRate: rate.data };
      } else if (field === "exchangeRate") {
        const exchangeRate = value?.trim() ? Number(value) : null;
        if (exchangeRate !== null && !Number.isFinite(exchangeRate)) {
          return new ValidationError({
            message: "Exchange rate must be a number"
          });
        }
        patch = { exchangeRate };
      } else {
        patch = patchOf(field, value ? value : null);
      }

      // A new rate changes the base total: a released order above its approved
      // amount goes back to Needs Approval.
      const before =
        field === "exchangeRate"
          ? await service.getPurchaseOrderApprovalStates(
              ctx.asSystem.supabase,
              companyId,
              ids
            )
          : null;
      if (before?.error) return failed(before.error);
      // Each released order before the change: a rejection restores it.
      const amendableIds = [...(before?.data?.values() ?? [])]
        .filter((order) => isPurchaseOrderAmendable(order.status))
        .map((order) => order.id);
      const versions = await Result.tryPromise({
        try: () =>
          service.getPurchaseOrderVersions(
            ctx.asSystem.pg,
            companyId,
            amendableIds
          ),
        catch: failed
      });
      if (versions.isErr()) return versions.error;

      const update = await client
        .from("purchaseOrder")
        .update({ ...patch, ...stamp() })
        .in("id", ids)
        .eq("companyId", companyId);
      if (update.error) return failed(update.error);

      for (const order of before?.data?.values() ?? []) {
        if (!isPurchaseOrderAmendable(order.status)) continue;
        const settled = await Result.tryPromise({
          try: () =>
            service.settlePurchaseOrderAmendment(
              ctx.asSystem.pg,
              ctx.asSystem.supabase,
              {
                companyId,
                userId: ctx.auditUserId,
                purchaseOrderId: order.id,
                previousTotal: order.total,
                priorVersion: versions.value.get(order.id)
              }
            ),
          catch: (error) => error
        });
        if (settled.isErr()) {
          logger.error(
            "Failed to settle the approval of an edited purchase order",
            { companyId, purchaseOrderId: order.id, error: settled.error }
          );
        }
      }
      return { ids };
    });
  }
});

/**
 * Change one date of a purchase order line.
 *
 * @remarks
 * `requiredDate` is refused when the order is in Needs Approval, Completed or
 * Closed. `promisedDate` is refused when the order is Closed or fully received
 * (To Invoice, Completed or Closed), or when the line itself is received in
 * full. `receivedDate`, the line's delivery date, can always be changed.
 *
 * @param lineId - The purchase order line's id.
 * @param field - Which date: `requiredDate`, `promisedDate` or `receivedDate`.
 * @param value - The date, `YYYY-MM-DD`, or null to clear it.
 * @mcp
 */
export const updatePurchaseOrderLineDate = defineServiceFn({
  input: z.object({
    lineId: z.string().min(1),
    field: z.enum(purchaseOrderLineDateFields),
    value: z.string().refine(isIsoDate, "Use a YYYY-MM-DD date").nullable()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { lineId, field, value }) {
    const companyId = ctx.company.id;
    const db = ctx.asSystem.pg;
    const line = await db
      .selectFrom("purchaseOrderLine")
      .innerJoin("purchaseOrder", (join) =>
        join
          .onRef("purchaseOrder.id", "=", "purchaseOrderLine.purchaseOrderId")
          .onRef("purchaseOrder.companyId", "=", "purchaseOrderLine.companyId")
      )
      .select(["purchaseOrderLine.receivedComplete", "purchaseOrder.status"])
      .where("purchaseOrderLine.id", "=", lineId)
      .where("purchaseOrderLine.companyId", "=", companyId)
      .executeTakeFirst();
    if (!line)
      return new NotFoundError({ message: "Purchase order line not found" });

    const refusal = purchaseOrderLineDateRefusal(field, line);
    if (refusal) return new RuleError({ message: refusal });

    await db
      .updateTable("purchaseOrderLine")
      .set({
        [field]: value,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", lineId)
      .where("companyId", "=", companyId)
      .execute();
    return { lineId };
  }
});

/**
 * Save a purchase order's Shipping card. Refused in Needs Approval, Completed
 * and Closed. A new date also moves the lines still on the order's previous
 * one. A released order whose new shipping cost takes it above its approved
 * amount goes back to Needs Approval.
 */
export const updatePurchaseOrderDelivery = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    locationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    trackingNumber: z.string(),
    deliveryDate: z.string().optional(),
    shippedDate: z.string().optional(),
    expectedReceiptDate: z.string().optional(),
    receiptRequestedDate: z.string().optional(),
    receiptPromisedDate: z.string().optional(),
    dropShipment: z.boolean(),
    customerId: z.string().optional(),
    customerLocationId: z.string().optional(),
    supplierShippingCost: z.number().optional(),
    notes: z.string().optional(),
    incoterm: z.enum(incoterms).optional(),
    incotermLocation: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { id, customFields, ...delivery }) {
    const companyId = ctx.company.id;
    // The card re-sends an unchanged promised date; only a change is checked.
    const promised = await service.purchaseOrderPromisedDateChangeRefusal(
      ctx,
      id,
      delivery.receiptPromisedDate
    );
    if (promised) return promised;
    return service.amendPurchaseOrder(ctx, id, async () => {
      const saved = await ctx.transaction(async (tx) => {
        const db = tx.asSystem.pg;
        for (const field of [
          "receiptRequestedDate",
          "receiptPromisedDate",
          "deliveryDate"
        ] as const) {
          await service.cascadePurchaseOrderDateToLines(db, {
            companyId,
            userId: ctx.auditUserId,
            purchaseOrderIds: [id],
            field,
            value: delivery[field] ?? null
          });
        }
        await db
          .updateTable("purchaseOrderDelivery")
          .set({
            ...sanitize(delivery),
            customFields: (customFields ?? null) as Json,
            updatedBy: ctx.auditUserId,
            updatedAt: datetime.timestamp()
          })
          .where("id", "=", id)
          .where("companyId", "=", companyId)
          .execute();
      });
      if (saved.isErr()) {
        return saved.error.category === "internal"
          ? new InternalError({
              message: "Failed to update purchase order delivery",
              cause: saved.error.cause
            })
          : saved.error;
      }
      return { id };
    });
  }
});

/**
 * Delete purchase orders that are not yet released.
 *
 * @remarks
 * Deletes the Draft and Planned orders, and the Needs Approval orders the
 * caller requested (their pending approval requests are cancelled first),
 * and skips the rest: an approver rejects an order instead of deleting it.
 * Refused, with the first order's reason, when none could be deleted.
 *
 * @returns `purchaseOrderIds`, the orders deleted, and `skipped`, how many were not.
 *
 * @mcp destructive
 */
export const deletePurchaseOrders = defineServiceFn({
  input: z.object({ purchaseOrderIds: z.array(z.string()).min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.Full,

  async run(ctx, { purchaseOrderIds }) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const ids = [...new Set(purchaseOrderIds)];

    const orders = await fetchAllByIds(ids, (batch) =>
      system
        .from("purchaseOrder")
        .select("id, status")
        .in("id", batch)
        .eq("companyId", companyId)
        .order("id")
    );
    if (orders.error) {
      return new InternalError({
        message: "Failed to read the purchase orders",
        cause: orders.error
      });
    }

    const inApproval = orders.data
      .filter((order) => order.status === "Needs Approval")
      .map((order) => order.id);
    const pending =
      inApproval.length > 0
        ? await fetchAllByIds(inApproval, (batch) =>
            system
              .from("approvalRequest")
              .select("id, documentId, requestedBy, amount, requestedAt")
              .eq("documentType", "purchaseOrder")
              .in("documentId", batch)
              .eq("companyId", companyId)
              .eq("status", "Pending")
              .order("requestedAt", { ascending: false })
              .order("id")
          )
        : null;
    if (pending?.error) {
      return new InternalError({
        message: "Failed to read the approval requests",
        cause: pending.error
      });
    }

    const deletable: string[] = [];
    let refused: {
      status: string | null;
      refusal: "status" | "notRequester";
      amount: number | null;
    } | null = null;
    for (const order of orders.data) {
      const latest = pending?.data.find((r) => r.documentId === order.id);
      const refusal = purchaseOrderDeleteRefusal({
        status: order.status,
        requestedBy: latest?.requestedBy,
        userId
      });
      if (refusal) {
        refused ??= {
          status: order.status,
          refusal,
          amount: latest?.amount ?? null
        };
      } else {
        deletable.push(order.id);
      }
    }

    if (deletable.length === 0) {
      if (!refused)
        return new NotFoundError({ message: "Purchase order not found" });
      if (refused.refusal === "status") {
        return new RuleError({
          message: `Cannot delete purchase order with status "${refused.status ?? "unknown"}". Only Draft, Planned, or Needs Approval (if you're the requester) purchase orders can be deleted.`
        });
      }
      const isApprover = await canApproveRequest(
        system,
        {
          amount: refused.amount,
          documentType: "purchaseOrder",
          companyId
        },
        userId
      );
      return new ForbiddenError({
        message: isApprover
          ? "Please reject the approval request instead of deleting"
          : "You do not have permission to delete this purchase order"
      });
    }

    // Each order is deleted only in the status it was checked in: one sent
    // for approval since it was read as a Draft stays, with its request.
    const deletableByStatus = groupBy(
      orders.data.filter((order) => deletable.includes(order.id)),
      (order) => order.status!
    );
    // One transaction: a delete that fails (an invoice line still names the
    // order) must leave its approval requests pending. The orders still in the
    // status they were checked in are locked first, so requisitions are
    // reopened only for orders that go.
    const removed = await ctx.transaction(async (tx) => {
      const locked = await tx.asSystem.pg
        .selectFrom("purchaseOrder")
        .select("id")
        .where("companyId", "=", companyId)
        .where((eb) =>
          eb.or(
            Object.entries(deletableByStatus).map(([status, group]) =>
              eb.and([
                eb(
                  "id",
                  "in",
                  group.map((order) => order.id)
                ),
                eb("status", "=", status as PurchaseOrderStatus)
              ])
            )
          )
        )
        .orderBy("id")
        .forUpdate()
        .execute();
      if (locked.length === 0) return [];
      const purchaseOrderIds = locked.map((order) => order.id);
      await releasePurchaseRequisitions(tx.asSystem.pg, {
        companyId,
        userId,
        at: datetime.timestamp(),
        purchaseOrderIds
      });
      const rows = await tx.asSystem.pg
        .deleteFrom("purchaseOrder")
        .where("companyId", "=", companyId)
        .where("id", "in", purchaseOrderIds)
        .returning(["id", "status"])
        .execute();
      await service.cancelPendingApprovals(tx.asSystem.pg, {
        companyId,
        userId,
        purchaseOrderIds: rows
          .filter((row) => row.status === "Needs Approval")
          .map((row) => row.id)
      });
      return rows;
    });
    if (removed.isErr()) {
      return removed.error.category === "internal"
        ? new InternalError({
            message: "Failed to delete purchase orders",
            cause: removed.error.cause
          })
        : removed.error;
    }
    const deleted = removed.value.map((order) => order.id);
    return { purchaseOrderIds: deleted, skipped: ids.length - deleted.length };
  }
});

const NOT_ADMIN_FORCE_DELETE =
  "Only an Admin can force delete a purchase order";

/**
 * Ask to force delete a purchase order.
 *
 * @remarks
 * An Admin override for an order the normal delete refuses (a released
 * order, or one in approval the caller did not request). The caller must be
 * an Admin, give a reason and type the order's number. The request and its
 * `approvalRequest` (type `purchaseOrderForceDelete`) are opened and the
 * other Admins notified; when the caller is the only Admin who can approve,
 * it is approved at once. Approving (`decidePurchaseOrderForceDelete`) also
 * reverses the order's receipts. Refused while a shipment, invoice or
 * prepayment still names the order (`purchaseOrderForceDeleteBlockerMessage`),
 * while a receipt is being posted, or when stock a receipt brought in was
 * since used (it cannot be un-received). One open request per order.
 *
 * @returns `requestId`, `status` (Pending, or Executed when approved at once)
 * and `purchaseOrderReadableId`.
 */
export const requestPurchaseOrderForceDelete = defineServiceFn({
  input: z.object({
    purchaseOrderId: z.string().min(1),
    reason: z
      .string()
      .trim()
      .min(PURCHASE_ORDER_FORCE_DELETE_MIN_REASON_LENGTH),
    confirmation: z.string(),
    approverId: z.string().optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Full,

  async run(ctx, { purchaseOrderId, reason, confirmation, approverId }) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const { approverIds, isAdmin } = await getAdminApprovers(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    if (!isAdmin)
      return new ForbiddenError({ message: NOT_ADMIN_FORCE_DELETE });
    const notified = forceDeleteNotifiedApproverIds(
      approverIds,
      userId,
      approverId
    );
    if (!notified) {
      return new ValidationError({
        message: FORCE_DELETE_UNKNOWN_APPROVER_MESSAGE
      });
    }
    if (notified.length === 0) {
      return new RuleError({ message: FORCE_DELETE_NO_APPROVER_MESSAGE });
    }

    const order = await db
      .selectFrom("purchaseOrder")
      .select(["id", "purchaseOrderId", "status"])
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!order)
      return new NotFoundError({ message: "Purchase order not found" });

    if (
      !isPurchaseOrderForceDeleteConfirmed(confirmation, order.purchaseOrderId)
    ) {
      return new ValidationError({
        message: `Type ${order.purchaseOrderId} to confirm the force delete`
      });
    }

    const blocked = purchaseOrderForceDeleteBlockerMessage(
      await service.getPurchaseOrderForceDeleteBlockers(db, {
        companyId,
        purchaseOrderId
      })
    );
    if (blocked) return new RuleError({ message: blocked });

    // What approving would refuse anyway, refused now.
    const receipts = await service.getPurchaseOrderForceDeleteReceipts(db, {
      companyId,
      purchaseOrderId
    });
    const { refusal: receiptRefusal } = await service.forceDeleteReceiptRefusal(
      db,
      {
        companyId,
        receipts
      }
    );
    if (receiptRefusal) return new RuleError({ message: receiptRefusal });

    const opened = await ctx.transaction(async (tx) => {
      const request = await tx.asSystem.pg
        .insertInto("purchaseOrderForceDeleteRequest")
        .values({
          companyId,
          purchaseOrderId,
          purchaseOrderReadableId: order.purchaseOrderId,
          purchaseOrderStatus: order.status,
          reason,
          requestedBy: userId,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx.asSystem.pg
        .insertInto("approvalRequest")
        .values({
          documentType: "purchaseOrderForceDelete",
          documentId: request.id,
          companyId,
          requestedBy: userId,
          approverId: approverId ?? null,
          createdBy: userId
        })
        .execute();
      return request;
    });
    if (opened.isErr()) {
      return classify(opened.error.cause)?.kind === "duplicate"
        ? new ConflictError({
            message:
              "A force delete of this purchase order is already waiting for approval"
          })
        : new InternalError({
            message: "Failed to request the force delete",
            cause: opened.error.cause
          });
    }
    if (!opened.value) {
      return new InternalError({
        message: "Failed to request the force delete"
      });
    }
    const requestId = opened.value.id;

    await service.auditForceDelete(ctx, {
      purchaseOrderId,
      requestId,
      operation: "INSERT",
      diff: {
        status: { old: null, new: "Pending" },
        reason: { old: null, new: reason },
        purchaseOrderStatus: { old: null, new: order.status }
      }
    });
    await service.notifyForceDelete(ctx, {
      event: "Requested",
      purchaseOrderId,
      requestId,
      requestedBy: userId,
      approverIds: notified
    });

    if (notified[0] === userId) {
      const decided = await decidePurchaseOrderForceDelete(ctx, {
        requestId,
        decision: "approve"
      });
      return decided.isErr() ? decided.error : decided.value;
    }

    return {
      requestId,
      status: "Pending" as const,
      purchaseOrderReadableId: order.purchaseOrderId
    };
  }
});

/**
 * Approve or reject a purchase order force delete.
 *
 * @remarks
 * Admins only, and never the Admin who asked. Approving reverses the order's
 * receipts, then deletes the order:
 *
 * 1. Each posted receipt is voided (`postReceipt`), which reverses it exactly
 *    at its own cost. A void refused because the stock was put away into
 *    another bin, or because the receipt predates the accounting cutover, is
 *    left for step 2; any other refusal stops the approval. Each void commits
 *    on its own: if a later step refuses, those receipts stay voided and the
 *    request stays Pending, so approving again picks up where it stopped.
 * 2. One transaction: the request, its approval, the order and its receipts
 *    are locked; the receipts left are reversed by adjusting their stock out
 *    (`reverseReceiptsByAdjustment`) and Draft receipts are deleted; the
 *    shipments, invoices and prepayments are read again (one posted since the
 *    request refuses the approval); the approval and request are marked
 *    Approved / Executed, the order's pending approval requests cancelled and
 *    the order and its lines deleted.
 *
 * Rejecting marks both Rejected. The requester is notified either way.
 *
 * @returns `status`: Executed (the order was deleted) or Rejected.
 */
export const decidePurchaseOrderForceDelete = defineServiceFn({
  input: z.object({
    requestId: z.string().min(1),
    decision: z.enum(["approve", "reject"]),
    notes: z.string().optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Full,

  async run(ctx, { requestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const { approverIds, isAdmin } = await getAdminApprovers(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    // A claim an approval left for ten minutes is given back first.
    if (decision === "reject")
      await service.releaseExpiredPurchaseOrderForceDeleteClaim(
        ctx.asSystem.pg,
        {
          companyId,
          requestId
        }
      );
    if (!isAdmin)
      return new ForbiddenError({ message: NOT_ADMIN_FORCE_DELETE });

    // Step 1 (approve): void the receipts, each in its own posting. Checked
    // first, so a caller who may not decide this request voids nothing; the
    // transaction below checks again under lock.
    let reversal: service.ForceDeleteReversalAccounting | null = null;
    const system = ctx.asSystem.pg;
    // Approving claims the request first (Approving), so a cancel or reject
    // cannot run while the receipt voids commit; a refusal or failure after
    // the claim gives it back (Pending).
    const release = async () => {
      if (decision !== "approve") return;
      await service.releasePurchaseOrderForceDeleteClaim(system, {
        companyId,
        requestId,
        userId
      });
    };
    if (decision === "approve") {
      const readPending = () =>
        system
          .selectFrom("purchaseOrderForceDeleteRequest")
          .select([
            "status",
            "requestedBy",
            "purchaseOrderId",
            designatedApproverId(
              "purchaseOrderForceDelete",
              "purchaseOrderForceDeleteRequest.id"
            )
          ])
          .where("id", "=", requestId)
          .where("companyId", "=", companyId)
          .executeTakeFirst();
      const pending = await readPending();
      if (!pending) {
        return new NotFoundError({
          message: "Force delete request not found"
        });
      }
      const refusal = purchaseOrderForceDeleteApprovalRefusal({
        status: "Pending",
        requestedBy: pending.requestedBy,
        approverId: pending.approverId,
        userId,
        approverIds
      });
      if (refusal) return new RuleError({ message: refusal });
      const claimed = await service.claimPurchaseOrderForceDeleteRequest(
        system,
        { companyId, requestId, userId }
      );
      if (!claimed) {
        const current = (await readPending()) ?? pending;
        return new RuleError({
          message:
            purchaseOrderForceDeleteApprovalRefusal({
              status: current.status,
              requestedBy: current.requestedBy,
              approverId: current.approverId,
              userId,
              approverIds
            }) ?? "This force delete request can no longer be approved"
        });
      }

      const voiding = await Result.tryPromise({
        try: async () => {
          if (pending.purchaseOrderId) {
            const receipts = await service.getPurchaseOrderForceDeleteReceipts(
              system,
              { companyId, purchaseOrderId: pending.purchaseOrderId }
            );
            for (const receipt of receipts) {
              if (receipt.status !== "Posted") continue;
              const voided = await invokePosting(
                ctx,
                "post-receipt",
                { type: "void" as const, receiptId: receipt.id },
                postReceipt
              );
              if (!voided.error) continue;
              // Reversed by adjusting the stock out, in step 2.
              if (
                voided.error.status < 500 &&
                (voided.error.message === INVENTORY_VOID_BEFORE_CUTOVER_ERROR ||
                  voided.error.message === RECEIPT_VOID_STOCK_MOVED_ERROR)
              ) {
                continue;
              }
              await release();
              return voided.error.status < 500
                ? new RuleError({
                    message: `${receipt.readableId} could not be reversed: ${voided.error.message}`
                  })
                : new InternalError({
                    message: `Failed to reverse ${receipt.readableId}`,
                    cause: voided.error
                  });
            }
          }
          return service.resolveForceDeleteReversalAccounting(system, {
            companyId,
            userId
          });
        },
        catch: (error) => error
      });
      if (voiding.isErr()) {
        await release();
        throw voiding.error;
      }
      if (isServiceError(voiding.value)) return voiding.value;
      reversal = voiding.value;
    }

    const settled = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg;
      const request = await db
        .selectFrom("purchaseOrderForceDeleteRequest")
        .select([
          "id",
          "status",
          "requestedBy",
          "purchaseOrderId",
          "purchaseOrderReadableId",
          "decidedBy",
          designatedApproverId(
            "purchaseOrderForceDelete",
            "purchaseOrderForceDeleteRequest.id"
          )
        ])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!request) {
        return new NotFoundError({
          message: "Force delete request not found"
        });
      }
      if (decision === "approve") {
        if (request.status !== "Approving" || request.decidedBy !== userId) {
          return new ConflictError({
            message:
              "This force delete request is no longer being approved by you"
          });
        }
      } else {
        const refusal = purchaseOrderForceDeleteApprovalRefusal({
          status: request.status,
          requestedBy: request.requestedBy,
          approverId: request.approverId,
          userId,
          approverIds
        });
        if (refusal) return new RuleError({ message: refusal });
      }

      const approval = await db
        .selectFrom("approvalRequest")
        .select("id")
        .where("documentType", "=", "purchaseOrderForceDelete")
        .where("documentId", "=", requestId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Pending")
        .forUpdate()
        .executeTakeFirst();
      if (!approval) {
        return new ConflictError({
          message: "This force delete request is no longer waiting for approval"
        });
      }

      const now = datetime.timestamp();
      const decided = decision === "approve" ? "Approved" : "Rejected";
      if (decision === "approve") {
        const purchaseOrderId = request.purchaseOrderId;
        const order = purchaseOrderId
          ? await db
              .selectFrom("purchaseOrder")
              .select("id")
              .where("id", "=", purchaseOrderId)
              .where("companyId", "=", companyId)
              .forUpdate()
              .executeTakeFirst()
          : undefined;
        if (!purchaseOrderId || !order) {
          return new ConflictError({
            message: "This purchase order no longer exists"
          });
        }

        // Step 2: reverse what the void left, and delete the drafts.
        if (!reversal) throw new Error("Force delete accounting not resolved");
        await assertPostingStatusUnchanged(
          db,
          companyId,
          reversal.accounting.postingStatus
        );
        const receipts = await service.getPurchaseOrderForceDeleteReceipts(db, {
          companyId,
          purchaseOrderId,
          lock: true
        });
        const reversible = await service.forceDeleteReceiptRefusal(db, {
          companyId,
          receipts,
          afterVoid: true
        });
        if (reversible.refusal !== null) {
          return new RuleError({ message: reversible.refusal });
        }
        const plan = reversible.plan;
        const adjusted = await Result.tryPromise({
          try: () =>
            service.reverseReceiptsByAdjustment(db, {
              companyId,
              userId,
              purchaseOrderId,
              purchaseOrderReadableId: request.purchaseOrderReadableId,
              receipts: receipts.filter(
                (receipt) => receipt.status === "Posted"
              ),
              removals: plan.removals,
              reversal
            }),
          catch: (error) => error
        });
        if (adjusted.isErr()) {
          // A stock rule raised by the database (held stock, a picked Put
          // Away): a refusal in words for the person, as the void gives it.
          if (
            isServiceError(adjusted.error) &&
            adjusted.error.category === "validation"
          ) {
            return new RuleError({ message: adjusted.error.message });
          }
          return new InternalError({
            message: "Cannot force delete",
            cause: adjusted.error
          });
        }
        const drafts = receipts.filter((receipt) => receipt.status === "Draft");
        if (drafts.length > 0) {
          await db
            .deleteFrom("receipt")
            .where("companyId", "=", companyId)
            .where(
              "id",
              "in",
              drafts.map((receipt) => receipt.id)
            )
            .where("status", "=", "Draft")
            .execute();
        }

        const blocked = purchaseOrderForceDeleteBlockerMessage(
          await service.getPurchaseOrderForceDeleteBlockers(db, {
            companyId,
            purchaseOrderId
          })
        );
        if (blocked) return new RuleError({ message: blocked });
      }

      await db
        .updateTable("approvalRequest")
        .set({
          status: decided,
          decisionBy: userId,
          decisionAt: now,
          decisionNotes: notes || null,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", approval.id)
        .where("companyId", "=", companyId)
        .where("status", "in", approvalRequestStatus.from(decided))
        .execute();
      await db
        .updateTable("purchaseOrderForceDeleteRequest")
        .set({
          status: decision === "approve" ? "Executed" : "Rejected",
          decidedBy: userId,
          decidedAt: now,
          decisionNotes: notes || null,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          purchaseOrderForceDeleteRequestStatus.from(
            decision === "approve" ? "Executed" : "Rejected"
          )
        )
        .execute();

      if (decision === "approve" && request.purchaseOrderId) {
        await service.cancelPendingApprovals(db, {
          companyId,
          userId,
          purchaseOrderIds: [request.purchaseOrderId]
        });
        await releasePurchaseRequisitions(db, {
          companyId,
          userId,
          at: now,
          purchaseOrderIds: [request.purchaseOrderId]
        });
        await db
          .deleteFrom("purchaseOrder")
          .where("id", "=", request.purchaseOrderId)
          .where("companyId", "=", companyId)
          .execute();
      }
      return request;
    });
    if (settled.isErr()) {
      await release();
      return settled.error;
    }
    const request = settled.value;
    const status = decision === "approve" ? "Executed" : "Rejected";
    // Read before the delete, so it still names the order.
    const purchaseOrderId = request.purchaseOrderId ?? "";

    await service.auditForceDelete(ctx, {
      purchaseOrderId: purchaseOrderId || request.purchaseOrderReadableId,
      requestId,
      operation: status === "Executed" ? "DELETE" : "UPDATE",
      diff: { status: { old: "Pending", new: status } }
    });
    await service.notifyForceDelete(ctx, {
      event: decision === "approve" ? "Approved" : "Rejected",
      purchaseOrderId,
      requestId,
      requestedBy: request.requestedBy
    });

    return {
      requestId,
      status,
      purchaseOrderReadableId: request.purchaseOrderReadableId
    };
  }
});

/**
 * Cancel a purchase order force delete.
 *
 * @remarks
 * Only the Admin who asked, while it is Pending; its approval request is
 * cancelled with it. Other Admins reject it instead.
 */
export const cancelPurchaseOrderForceDelete = defineServiceFn({
  input: z.object({ requestId: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.Full,

  async run(ctx, { requestId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const isAdmin = await isCompanyAdmin(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    // A claim an approval left for ten minutes is given back first.
    await service.releaseExpiredPurchaseOrderForceDeleteClaim(ctx.asSystem.pg, {
      companyId,
      requestId
    });

    const settled = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg;
      const request = await db
        .selectFrom("purchaseOrderForceDeleteRequest")
        .select(["id", "status", "requestedBy", "purchaseOrderId"])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .forUpdate()
        .executeTakeFirst();
      if (!request) {
        return new NotFoundError({
          message: "Force delete request not found"
        });
      }
      const why = purchaseOrderForceDeleteWithdrawRefusal({
        intent: "cancel",
        status: request.status,
        requestedBy: request.requestedBy,
        userId,
        isAdmin
      });
      if (why) return refusal(isAdmin ? "rule" : "forbidden", { message: why });

      const now = datetime.timestamp();
      await db
        .updateTable("purchaseOrderForceDeleteRequest")
        .set({
          status: "Cancelled",
          decidedBy: userId,
          decidedAt: now,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          purchaseOrderForceDeleteRequestStatus.from("Cancelled")
        )
        .execute();
      await db
        .updateTable("approvalRequest")
        .set({ status: "Cancelled", updatedBy: userId, updatedAt: now })
        .where("documentType", "=", "purchaseOrderForceDelete")
        .where("documentId", "=", requestId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          approvalRequestStatus.from("Cancelled", ["Pending"])
        )
        .execute();
      return request;
    });
    if (settled.isErr()) return settled.error;

    await service.auditForceDelete(ctx, {
      purchaseOrderId: settled.value.purchaseOrderId ?? requestId,
      requestId,
      operation: "UPDATE",
      diff: { status: { old: "Pending", new: "Cancelled" } }
    });
    return { requestId, status: "Cancelled" as const };
  }
});

/** The PO statuses whose open lines MRP counts as supply
 *  (`openPurchaseOrderLines`). */
const MRP_SUPPLY_STATUSES = new Set<string>([
  "Planned",
  "To Receive",
  "To Receive and Invoice"
]);
/**
 * Reopen a purchase order.
 *
 * @remarks
 * Moves the order back to Draft (from the order page) or Planned (from the
 * planning pages: Draft is not MRP supply). Reopening a released order needs
 * Full on Purchase Orders. An order in Needs Approval can be reopened only by
 * its requester or an approver. Pending approval requests are cancelled only
 * when the order was Needs Approval or Closed. With `createRevision`, a
 * released order is reopened as its next revision (refused for an order never
 * released). Reopening to Planned runs MRP for the order unless it already was
 * supply.
 *
 * @mcp
 */
export const reopenPurchaseOrder = defineServiceFn({
  input: z.object({
    purchaseOrderId: z.string(),
    status: z.enum(PURCHASE_ORDER_REOPEN_STATUSES),
    createRevision: z.boolean().default(false)
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { purchaseOrderId, status, createRevision }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const current = await ctx.asCaller.supabase
      .from("purchaseOrder")
      .select("status, orderDate, purchaseOrderId")
      .eq("id", purchaseOrderId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (current.error) {
      return new InternalError({
        message: "Failed to read the purchase order",
        cause: current.error
      });
    }
    if (!current.data)
      return new NotFoundError({ message: "Purchase order not found" });
    const currentStatus = current.data.status;

    // Checked BEFORE the approvals are cancelled below: a request about to
    // fail must not have side effects. The revision write re-checks in SQL.
    if (
      createRevision &&
      !canCreatePurchaseOrderRevision({
        newStatus: status,
        currentStatus,
        orderDate: current.data.orderDate
      })
    ) {
      return new RuleError({
        message: "Only a released purchase order can be revised"
      });
    }
    if (isPurchaseOrderLocked(currentStatus)) {
      const lacking = ctx.lacks(Permissions.Purchasing.PurchaseOrders.Full);
      if (lacking) return lacking;
    }

    if (currentStatus === "Needs Approval") {
      const latest = await ctx.asSystem.supabase
        .from("approvalRequest")
        .select("requestedBy, amount")
        .eq("documentType", "purchaseOrder")
        .eq("documentId", purchaseOrderId)
        .eq("companyId", companyId)
        .eq("status", "Pending")
        .limit(1)
        .maybeSingle();
      if (latest.error) {
        return new InternalError({
          message: "Failed to read the approval requests",
          cause: latest.error
        });
      }
      // Only the requester or an approver: anyone else would bypass the
      // approval by reopening.
      if (
        latest.data &&
        latest.data.requestedBy !== userId &&
        !(await canApproveRequest(
          ctx.asSystem.supabase,
          {
            amount: latest.data.amount,
            documentType: "purchaseOrder",
            companyId
          },
          userId
        ))
      ) {
        return new ForbiddenError({
          message: "You do not have permission to reopen this purchase order"
        });
      }
    }
    // One transaction: a reopen that fails leaves the requests pending.
    const reopened = await ctx.transaction(async (tx) => {
      if (currentStatus === "Needs Approval" || currentStatus === "Closed") {
        await service.cancelPendingApprovals(tx.asSystem.pg, {
          companyId,
          userId,
          purchaseOrderIds: [purchaseOrderId]
        });
      }
      if (!createRevision) {
        const rows = await service.setPurchaseOrderStatus(tx.asSystem.pg, {
          id: purchaseOrderId,
          companyId,
          status,
          assignee: undefined,
          updatedBy: userId
        });
        return rows === 0
          ? new RuleError({
              message: purchaseOrderStatus.refusal(currentStatus, status)
            })
          : false;
      }
      const rows = await service.reopenPurchaseOrderAsRevision(tx.asSystem.pg, {
        id: purchaseOrderId,
        companyId,
        updatedBy: userId,
        status
      });
      return rows === 0
        ? new ConflictError({
            message: "Only a released purchase order can be revised"
          })
        : true;
    });
    if (reopened.isErr()) {
      return reopened.error.category === "internal"
        ? new InternalError({
            message: createRevision
              ? "Failed to create revision"
              : "Failed to update purchasing order status",
            cause: reopened.error.cause
          })
        : reopened.error;
    }

    // A closed order's partly received requisitions were Received.
    if (currentStatus === "Closed") {
      await service.syncPurchaseRequisitionsReceived(ctx, {
        purchaseOrderIds: [purchaseOrderId]
      });
    }
    if (reopened.value) return { purchaseOrderId, status, revision: true };

    // Planned makes the lines MRP supply. An order that already was supply
    // changes nothing MRP reads, so the reopen does not wait on a run.
    if (status === "Planned" && !MRP_SUPPLY_STATUSES.has(currentStatus ?? "")) {
      await runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
        type: "purchaseOrder",
        id: purchaseOrderId,
        companyId,
        userId,
        trigger: "Document",
        triggerReason: `purchase order ${current.data.purchaseOrderId} planned`
      });
    }
    return { purchaseOrderId, status, revision: false };
  }
});

/**
 * Close a purchase order and cancel its pending approvals.
 *
 * @remarks
 * Sets the order Closed and clears its assignee; nothing more is received or
 * invoiced against it. Needs permission to update and to delete purchase
 * orders.
 *
 * @mcp destructive
 */
export const closePurchaseOrderAndApprovals = defineServiceFn({
  input: z.object({ purchaseOrderId: z.string() }),
  // The status write runs as the system: update is what RLS demanded of it.
  permission: Permissions.Purchasing.PurchaseOrders.Full,

  async run(ctx, { purchaseOrderId }) {
    const owned = await refuseUnlessOwned(ctx, "purchaseOrder", {
      id: purchaseOrderId
    });
    if (owned) return owned;

    // One transaction: a close that fails leaves the requests pending.
    const closed = await ctx.transaction(async (tx) => {
      const requests = await service.cancelPendingApprovals(tx.asSystem.pg, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        purchaseOrderIds: [purchaseOrderId]
      });
      const rows = await service.setPurchaseOrderStatus(tx.asSystem.pg, {
        id: purchaseOrderId,
        companyId: ctx.company.id,
        status: "Closed",
        assignee: null,
        updatedBy: ctx.auditUserId
      });
      if (rows === 0) {
        return new RuleError({
          message: purchaseOrderStatus.refusal(null, "Closed")
        });
      }
      // Nothing more comes in: what came is Received, the rest is back in
      // the buyer queue.
      const requisitions = {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        at: datetime.timestamp(),
        purchaseOrderIds: [purchaseOrderId]
      };
      const received = await syncReceivedPurchaseRequisitions(
        tx.asSystem.pg,
        requisitions
      );
      await reopenOrderedPurchaseRequisitions(tx.asSystem.pg, requisitions);
      return { approvals: requests.length, received };
    });
    if (closed.isErr()) {
      return closed.error.category === "internal"
        ? new InternalError({
            message: "Failed to update purchasing order status",
            cause: closed.error.cause
          })
        : closed.error;
    }

    if (closed.value.approvals) {
      logger.info("Cancelled pending approval requests when closing", {
        companyId: ctx.company.id,
        purchaseOrderId,
        count: closed.value.approvals
      });
    }
    await service.raisePurchaseRequisitionsReceived(ctx, closed.value.received);
    return { purchaseOrderId };
  }
});
const purchaseOrderNotification = {
  notification: z.enum(["Email", "None"]).optional(),
  supplierContact: z.string().optional(),
  cc: z.array(z.string()).optional(),
  /** Gets a copy the other recipients can't see. */
  bcc: z.array(z.string()).optional()
};

/**
 * Release a purchase order, or send it for approval.
 *
 * @remarks
 * Refused when the order has no lines, when the company requires a promised
 * date and a line has neither its own nor the order's, when the company
 * requires a reachable supplier contact and the supplier has none, or when it
 * requires approved suppliers and this one is not Active. The order gets its
 * status from its lines and today's order date.
 *
 * When the company's approval rule covers its total (a planning order skips it
 * if the company allows), it goes to Needs Approval instead: an approval
 * request is opened and the approvers notified, and nothing else happens until
 * it is approved.
 *
 * Otherwise the order is released first. Then the supplier prices are updated
 * (when the company does that on finalize), the PDF is stored as a document,
 * and with `notification` Email the supplier contact gets it with the
 * interaction's files and the default attachments. A failure of the PDF, an
 * email error or going over the attachment limit comes back as an error, but
 * the order stays released.
 *
 * Every line charged to a project is checked against the project's budget as a
 * new commitment: a Block project refuses the finalize, a Warn project
 * finalizes and the overrun comes back as `budgetWarning`.
 *
 * @mcp
 */
export const finalizePurchaseOrderAndNotify = defineServiceFn({
  input: z
    .object({
      purchaseOrderId: z.string(),
      ...purchaseOrderNotification,
      locale: z.string().describe(IGNORED_LOCALE).optional()
    })
    .refine((d) => (d.notification === "Email" ? !!d.supplierContact : true), {
      message: "Supplier contact is required for email",
      path: ["supplierContact"]
    }),
  // Submitting for approval writes as the system: update is what RLS
  // demanded of that status write.
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { purchaseOrderId, notification, supplierContact, cc, bcc }) {
    if (notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const purchaseOrder = await service.getPurchaseOrder(
      system,
      purchaseOrderId
    );
    if (purchaseOrder.error) {
      return new InternalError({
        message: "Failed to get purchase order",
        cause: purchaseOrder.error
      });
    }
    if (purchaseOrder.data.companyId !== companyId) {
      return new NotFoundError({ message: "Purchase order not found" });
    }

    const line = await ctx.asSystem.pg
      .selectFrom("purchaseOrderLine")
      .select("id")
      .where("companyId", "=", companyId)
      .where("purchaseOrderId", "=", purchaseOrderId)
      .limit(1)
      .executeTakeFirst();
    if (!line) {
      return new RuleError({
        message:
          "Add at least one line before you finalize this purchase order."
      });
    }

    if (notification === "Email" && !supplierContact) {
      return new ValidationError({
        message: "Supplier contact is required for email"
      });
    }

    if (
      notification === "Email" &&
      supplierContact &&
      !(await service.supplierContactHasEmail(
        system,
        supplierContact,
        companyId
      ))
    ) {
      return new ValidationError({
        message:
          "The supplier contact has no email address. Pick another contact, or send without email."
      });
    }

    const contactRule = await checkPartyContactRequirement(
      ctx.asCaller.supabase,
      companyId,
      { kind: "supplier", id: purchaseOrder.data.supplierId }
    );
    if (contactRule) return new RuleError({ message: contactRule });

    const promisedDateRule = await service.requiredPromisedDateRefusal(
      ctx,
      purchaseOrderId
    );
    if (promisedDateRule) return new RuleError({ message: promisedDateRule });

    if (
      purchaseOrder.data.supplierId &&
      (await isApprovalRequired(system, "supplier", companyId))
    ) {
      const supplier = await service.getSupplier(
        system,
        purchaseOrder.data.supplierId
      );
      if (supplier.data?.status !== "Active") {
        return new RuleError({
          message: "Cannot finalize: supplier is not approved (Active)"
        });
      }
    }

    // A planning order, untouched by hand since, skips the approval rule when
    // the company allows it. Fail closed: a failed read is an ordinary check.
    const [planningOrigin, planningSettings] = await Promise.all([
      system
        .from("purchaseOrder")
        .select("createdFromPlanning")
        .eq("id", purchaseOrderId)
        .eq("companyId", companyId)
        .maybeSingle(),
      system
        .from("companySettings")
        .select("skipApprovalForPlanningPurchaseOrders")
        .eq("id", companyId)
        .maybeSingle()
    ]);
    if (planningOrigin.error || planningSettings.error) {
      logger.error("Failed to read the planning approval bypass", {
        companyId,
        purchaseOrderId,
        error: planningOrigin.error ?? planningSettings.error
      });
    }
    const skipsApproval =
      planningOrigin.data?.createdFromPlanning === true &&
      planningSettings.data?.skipApprovalForPlanningPurchaseOrders === true;
    const amount = purchaseOrder.data.orderTotal ?? 0;
    const approvalRequired =
      !skipsApproval &&
      (await isApprovalRequired(system, "purchaseOrder", companyId, amount));

    // Budget control (Government Contracting 5c, C2 and C4): every line
    // charged to a project is checked as a new commitment, with its saved
    // commitment left out. Block refuses the finalize; Warn finalizes and
    // returns the overrun as `budgetWarning`.
    const projectLines = await ctx.asSystem.pg
      .selectFrom("purchaseOrderLine")
      .select([
        "id",
        "projectId",
        "projectElementId",
        "purchaseQuantity",
        "quantityReceived",
        "unitPrice"
      ])
      .where("companyId", "=", companyId)
      .where("purchaseOrderId", "=", purchaseOrderId)
      .where("projectId", "is not", null)
      .execute();
    const budget = await checkProjectBudget(ctx.asSystem.pg, {
      companyId,
      source: "purchase",
      charges: projectLines.map((line) => ({
        projectId: line.projectId as string,
        projectElementId: line.projectElementId,
        amount:
          Math.max(
            0,
            Number(line.purchaseQuantity ?? 0) -
              Number(line.quantityReceived ?? 0)
          ) * Number(line.unitPrice ?? 0),
        excludePurchaseOrderLineIds: [line.id]
      }))
    });
    if (budget.status === "block")
      return new RuleError({ message: budget.message });
    const budgetWarning = budget.status === "warn" ? budget.message : null;

    // The PDF, the email and the prices wait for the approval. The order is
    // never released first: the status and the request are one transaction,
    // so it cannot be left released with no approval.
    if (approvalRequired) {
      const orderDate = datetime
        .today(await getCompanyTimeZone(system, companyId))
        .toString();
      const submitted = await ctx.transaction((tx) =>
        service.submitPurchaseOrderForApproval(tx.asSystem.pg, {
          id: purchaseOrderId,
          companyId,
          userId,
          amount,
          orderDate
        })
      );
      if (submitted.isErr()) {
        const { category, cause } = submitted.error;
        if (category === "validation") {
          return new RuleError({
            message: submitted.error.message,
            cause: submitted.error
          });
        }
        return category === "internal"
          ? new InternalError({
              message: "Failed to submit the purchase order for approval",
              cause
            })
          : submitted.error;
      }
      trackWorkEvent(
        "purchase_order_finalized",
        { companyId, userId, purchaseOrderId, stage: "gated" },
        { discriminator: "gated" }
      );

      if (submitted.value) {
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
          const notified = await Result.tryPromise({
            try: () =>
              trigger("notify", {
                event: NotificationEvent.ApprovalRequested,
                companyId,
                documentId: purchaseOrderId,
                documentType: "purchaseOrder",
                recipient: { type: "users", userIds: approverIds },
                from: userId
              }),
            catch: (error) => error
          });
          if (notified.isErr()) {
            logger.error("Failed to trigger approval notification", {
              error: notified.error
            });
          }
        }
      }
      return { purchaseOrderId, needsApproval: true, budgetWarning };
    }

    const finalize = await service.finalizePurchaseOrder(
      ctx.asCaller.supabase,
      purchaseOrderId,
      userId
    );
    if (finalize.error) {
      return isServiceError(finalize.error) &&
        finalize.error.category === "validation"
        ? new RuleError({
            message: finalize.error.message,
            cause: finalize.error
          })
        : new InternalError({
            message: "Failed to finalize purchase order",
            cause: finalize.error
          });
    }
    trackWorkEvent(
      "purchase_order_finalized",
      { companyId, userId, purchaseOrderId, stage: "committed" },
      { discriminator: "committed" }
    );

    await service.updatePricesOnFinalize(ctx, purchaseOrderId);

    const pdf = await service.attachPurchaseOrderPdf(ctx, purchaseOrder.data);
    if (isServiceError(pdf)) return pdf;

    if (notification === "Email" && supplierContact) {
      const sent = await Result.tryPromise({
        try: async () => {
          const email = await service.purchaseOrderEmail(ctx, {
            purchaseOrderId,
            supplierContactId: supplierContact
          });
          if (email) {
            const interactionId = email.purchaseOrder.supplierInteractionId;
            const defaults = await service.getDefaultAttachmentsForPO(system, {
              companyId,
              supplierId: email.purchaseOrder.supplierId ?? null,
              itemIds: [
                ...new Set(
                  email.lines.flatMap((line) =>
                    line.itemId ? [line.itemId] : []
                  )
                )
              ]
            });
            const attachments = [
              ...(await service.signedAttachments(system, companyId, [
                { filename: pdf.fileName, path: pdf.path }
              ])),
              ...(interactionId
                ? await service.interactionAttachments(
                    system,
                    companyId,
                    interactionId,
                    { withoutPurchaseOrderPdfs: true }
                  )
                : []),
              ...(await service.signedAttachments(
                system,
                companyId,
                defaults.map((file) => ({
                  filename: file.name,
                  path: file.path
                }))
              ))
            ];
            const totalKb = attachments.length
              ? pdf.size + defaults.reduce((sum, r) => sum + (r.size ?? 0), 0)
              : 0;
            if (totalKb > PO_EMAIL_ATTACHMENT_LIMIT_MB * 1024) {
              return new RuleError({
                message: `Total attachments exceed ${PO_EMAIL_ATTACHMENT_LIMIT_MB} MB limit`
              });
            }
            await trigger("send-email", {
              document: true,
              to: email.to,
              cc: cc?.length ? cc : undefined,
              bcc: bcc?.length ? bcc : undefined,
              from: email.from,
              subject: email.subject,
              html: email.html,
              text: email.text,
              attachments: attachments.length ? attachments : undefined,
              companyId
            });
          }
          return null;
        },
        catch: (cause) =>
          new InternalError({ message: "Failed to send email", cause })
      });
      if (sent.isErr()) return sent.error;
      if (sent.value) return sent.value;
    }
    return { purchaseOrderId, needsApproval: false, budgetWarning };
  }
});

/**
 * Approve or reject a purchase order's pending approval request.
 *
 * @remarks
 * Only an approver whose tier covers the order's amount may decide. The
 * requester is notified, and so are the approvers of every lower tier. An
 * approved order is released: the supplier prices are updated (when the
 * company does that on finalize), the PDF is stored as a document, and with
 * `notification` Email the supplier contact gets it. Those follow-ups are
 * logged when they fail; the decision stands. Rejecting the request for an
 * edit of a released order puts back the version that was approved; when
 * that version can no longer be written, the order is left Rejected with the
 * edited values and `warning` says so.
 *
 * @mcp
 */
export const decidePurchaseOrderApproval = defineServiceFn({
  input: z
    .object({
      purchaseOrderId: z.string(),
      approvalRequestId: z.string().min(1),
      decision: z.enum(["Approved", "Rejected"]),
      ...purchaseOrderNotification,
      locale: z.string().describe(IGNORED_LOCALE).optional()
    })
    .refine((d) => (d.notification === "Email" ? !!d.supplierContact : true), {
      message: "Supplier contact is required for email",
      path: ["supplierContact"]
    }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, input) {
    // Only an approval emails the supplier.
    if (input.decision === "Approved" && input.notification === "Email") {
      const noEmail = await refuseWithoutEmailDelivery(ctx);
      if (noEmail) return noEmail;
    }
    const request = await getLatestApprovalRequestForDocument(
      ctx.asSystem.supabase,
      "purchaseOrder",
      input.purchaseOrderId
    );
    // The request must be this order's pending one AND this company's.
    if (
      !request.data ||
      request.data.id !== input.approvalRequestId ||
      request.data.companyId !== ctx.company.id
    ) {
      return new NotFoundError({ message: "Approval request not found" });
    }
    return service.decidePendingPurchaseOrderRequest(ctx, request.data, input);
  }
});

/**
 * Approve the pending approval requests of several purchase orders.
 *
 * @remarks
 * Each order is decided on its own as `decidePurchaseOrderApproval` decides
 * it, without emailing the supplier. An order with no pending request, one
 * above the caller's approval tier, one decided by someone else meanwhile, or
 * (with `approvalRequestIds`) one whose pending request is not among those the
 * caller saw, is skipped; an order the approval refuses (a missing promised
 * date or signature) is failed with the reason. Approving the same orders
 * again skips the ones already approved, so a retried call is safe.
 *
 * @returns `approved`, the orders approved, `skipped`, and `failed`, each
 * with its readable id and the reason.
 *
 * @mcp
 */
export const approvePurchaseOrders = defineServiceFn({
  input: z.object({
    purchaseOrderIds: z.array(z.string()).min(1).max(100),
    /** The pending requests the caller decided on. An order whose latest
     *  pending request is not one of them was resubmitted since, and is
     *  skipped. Absent: the latest pending request of each order. */
    approvalRequestIds: z.array(z.string()).optional(),
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { purchaseOrderIds, approvalRequestIds }) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const ids = [...new Set(purchaseOrderIds)];
    const seen = approvalRequestIds ? new Set(approvalRequestIds) : null;

    const [orders, requests] = await Promise.all([
      system
        .from("purchaseOrder")
        .select("id, purchaseOrderId")
        .in("id", ids)
        .eq("companyId", companyId),
      system
        .from("approvalRequest")
        .select("id, documentId, amount, requestedBy")
        .eq("documentType", "purchaseOrder")
        .in("documentId", ids)
        .eq("companyId", companyId)
        .eq("status", "Pending")
        .order("requestedAt", { ascending: false })
    ]);
    if (orders.error || requests.error) {
      return new InternalError({
        message: "Failed to read the purchase orders",
        cause: orders.error ?? requests.error
      });
    }

    // The latest pending request of each order: the first one read.
    const pending = new Map<string, service.PendingPurchaseOrderRequest>();
    for (const request of requests.data) {
      if (request.documentId && !pending.has(request.documentId)) {
        pending.set(request.documentId, request);
      }
    }

    const approved: string[] = [];
    const skipped: { purchaseOrderId: string; readableId: string }[] = [];
    const failed: {
      purchaseOrderId: string;
      readableId: string;
      message: string;
    }[] = [];
    // One at a time: each decision takes its own transaction and row locks.
    for (const order of orders.data) {
      const readableId = order.purchaseOrderId ?? order.id;
      const request = pending.get(order.id);
      if (!request || (seen && !seen.has(request.id))) {
        skipped.push({ purchaseOrderId: order.id, readableId });
        continue;
      }
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const attempt = await Result.tryPromise({
        try: () =>
          service.decidePendingPurchaseOrderRequest(ctx, request, {
            purchaseOrderId: order.id,
            decision: "Approved",
            notification: "None"
          }),
        catch: (error) => error
      });
      const decided = attempt.isErr()
        ? new InternalError({
            message: "Failed to approve the purchase order",
            cause: attempt.error
          })
        : attempt.value;
      if (!isServiceError(decided)) {
        approved.push(order.id);
      } else if (
        decided.category === "forbidden" ||
        !(await service.isPendingApprovalRequest(ctx, request.id))
      ) {
        // Above the caller's tier, or decided by someone else meanwhile.
        skipped.push({ purchaseOrderId: order.id, readableId });
      } else {
        failed.push({
          purchaseOrderId: order.id,
          readableId,
          message: decided.message
        });
      }
    }
    return { approved, skipped, failed };
  }
});

/**
 * Confirm a purchase return order.
 *
 * @remarks
 * Moves a Draft return to To Ship after checking, under row locks, that no
 * line returns more than its source received, ordered or was invoiced. Then
 * stores the return's PDF as a document; when that fails the return stays
 * confirmed and `warning` says so.
 *
 * @mcp
 */
export const confirmReturnOrder = defineServiceFn({
  input: z.object({
    purchaseReturnOrderId: z.string(),
    locale: z.string().describe(IGNORED_LOCALE).optional()
  }),
  permission: Permissions.Purchasing.Returns.Edit,

  async run(ctx, { purchaseReturnOrderId }) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const order = await service.getPurchaseReturnOrder(
      system,
      purchaseReturnOrderId
    );
    if (order.error) {
      return new InternalError({
        message: "Failed to load purchase return order",
        cause: order.error
      });
    }
    if (order.data.companyId !== companyId) {
      return new NotFoundError({
        message: "Purchase return order not found"
      });
    }

    const confirmed = await Result.tryPromise({
      try: () =>
        service.confirmPurchaseReturnOrder(
          ctx.asSystem.pg,
          { id: purchaseReturnOrderId, companyId },
          userId
        ),
      catch: (error) => error
    });
    if (confirmed.isErr()) {
      return service.refusedBy(
        ctx,
        confirmed.error,
        "Failed to confirm return order"
      );
    }

    const attached = await Result.tryPromise({
      try: async () => {
        const pdf = await renderPurchaseReturnOrderPdf(ctx.asCaller.supabase, {
          companyId,
          companyGroupId: ctx.company.groupId,
          purchaseReturnOrderId
        });
        const fileName = storedDocumentPdfName(
          order.data.purchaseReturnOrderId ?? "",
          datetime.timestamp()
        );
        const path = `${companyId}/purchase-return-order/${purchaseReturnOrderId}/${fileName}`;
        const upload = await storage(system)
          .company(companyId)
          .upload(path, pdf.body, {
            cacheControl: `${12 * 60 * 60}`,
            contentType: "application/pdf",
            upsert: true
          });
        if (upload.error) throw upload.error;
        const document = await upsertDocument(system, {
          path,
          name: fileName,
          size: service.kilobytes(pdf.body),
          sourceDocument: "Purchase Return Order",
          sourceDocumentId: purchaseReturnOrderId,
          readGroups: [userId],
          writeGroups: [userId],
          createdBy: userId,
          companyId
        });
        if (document.error) throw document.error;
      },
      catch: (error) => error
    });
    if (attached.isErr()) {
      logger.error("Failed to attach the return order PDF", {
        companyId,
        purchaseReturnOrderId,
        error: attached.error
      });
      return {
        purchaseReturnOrderId,
        warning: "Return order confirmed, but the PDF could not be generated"
      };
    }
    return { purchaseReturnOrderId, warning: null };
  }
});

// ── Purchasing planning ─────────────────────────────────────────────────────
/**
 * Order purchasing suggestions at a location.
 *
 * @remarks
 * Each suggested order with a supplier
 * and a period becomes a line on a Planned purchase order: one order per
 * supplier per week (`planningPurchaseOrderWeek`), reusing the supplier's open
 * Draft / Planned order at the location that covers only that week in the
 * supplier's currency, else a new one. An order for an item the purchase
 * order already has on the same date adds to that line. The quantity is
 * raised to the supplier part's minimum; the price is the supplier part's,
 * converted at today's rate (refused for a currency with no rate); the tax is
 * the supplier's. An item whose purchasing is blocked is skipped. An order
 * with a date that is not a real `YYYY-MM-DD` day is named in `errors`. An
 * order that starts (its order date, else its due date less the item's lead
 * time) before the location's today is refused and listed in `refusedOrders`
 * (item, segment and its index in the item's `orders`); the item's other
 * orders are still placed. An order joins an existing line only
 * when the line has the same conversion factor. The orders
 * raised keep their planning approval bypass, the supply forecast is
 * recorded, and the Order suggestions they answer are settled. The same
 * settle converts the Buy planned orders the new lines stand for: an order
 * with a `plannedOrderId` converts that planned order while it is still
 * Planned or Firm for the same item, location and segment; any other order
 * converts one of its week's planned orders by quantity.
 *
 * Existing lines are changed with `purchasing_updatePlanningPurchaseOrderLine` or
 * `purchasing_applyPlanningActions`, never here. Refused when nothing could be
 * ordered; otherwise the problems are listed in `errors`.
 *
 * @param items - One entry per planning row (item and netting segment), with
 * the orders to place. An order's `plannedOrderId` names the Buy planned
 * order it stands for (from the suggested orders); leave it out for an order
 * the planner added.
 *
 * @mcp
 */
export const orderPlannedPurchases = defineServiceFn({
  input: z.object({
    locationId: z.string(),
    items: z
      .array(
        z.object({
          id: z.string(),
          // The netting segment of the grid row ('' is common).
          planningSegmentId: z.string().default(""),
          orders: z.array(plannedOrderValidator)
        })
      )
      .min(1, "No items were provided to create purchase orders")
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,

  async run(ctx, { locationId, items: itemsToOrder }) {
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const companyGroupId = ctx.company.groupId;
    const userId = ctx.auditUserId;

    // `order` only creates PO lines. An existing line is changed through
    // `updateLine` or Apply, which carry the status, promised-date and
    // tax-pair guards; a stale client naming one here would get a duplicate.
    if (
      itemsToOrder.some((item) =>
        item.orders.some((o) => o.existingLineId || o.existingId)
      )
    ) {
      return new ValidationError({
        message: "Existing orders are changed from the Open Orders list"
      });
    }

    const supplierIds = new Set<string>();
    const itemIds = new Set(itemsToOrder.map((item) => item.id));
    const periodIds = new Set<string>();
    const allSupplyForecasts: Array<{
      itemId: string;
      locationId: string;
      sourceType: "Purchase Order";
      forecastQuantity: number;
      periodId: string;
      planningSegmentId: string;
      companyId: string;
      createdBy: string;
      updatedBy: string;
    }> = [];

    // Group new orders by supplier; below, each supplier's orders are split
    // again by week, so a supplier gets one PO per week.
    type OrderEntry = {
      itemId: string;
      planningSegmentId: string;
      order: (typeof itemsToOrder)[0]["orders"][0];
    };
    const ordersBySupplier = new Map<string, OrderEntry[]>();
    const errors: string[] = [];
    // The (item, week, segment) of every order that became a PO line, so the
    // Order suggestions it answers leave the worklist now, not at the next
    // run.
    const ordered: {
      itemId: string;
      periodId: string;
      planningSegmentId: string;
      purchaseOrderLineId: string;
      quantity: number;
      dueDate: string | null;
      planningActionId?: string;
      plannedOrderId?: string;
    }[] = [];

    // Weeks are counted from the location's today, and start on the
    // company's planning week start day, as the planning grid's are.
    const [asOf, weekStartDay] = await Promise.all([
      getLocationTimeZone(client, locationId, companyId).then((tz) =>
        datetime.today(tz)
      ),
      getPlanningWeekStartDay(ctx.asSystem.pg, companyId)
    ]);
    const today = asOf.toString();
    const refusedOrders: RefusedPlanningOrder[] = [];
    const invalidCountByItem = new Map<string, number>();

    // Whether purchasing is blocked, and the lead time an order with no order
    // date is dated by, for every item ordered, in one read.
    const purchasingRows = await client
      .from("itemReplenishment")
      .select("itemId, purchasingBlocked, leadTime")
      .in(
        "itemId",
        itemsToOrder.map((item) => item.id)
      )
      .eq("companyId", companyId);
    const purchasingByItem = new Map(
      (purchasingRows.data ?? []).map((row) => [row.itemId, row])
    );

    // Every id comes from the caller and the writes bypass RLS: the location
    // and items must be this company's (supplyForecast upserts on
    // (itemId, locationId, periodId, planningSegmentId) alone).
    const location = await refuseUnlessOwned(ctx, "location", {
      id: locationId
    });
    if (location) return location;
    const ownedItems = await client
      .from("item")
      .select("id, readableId, readableIdWithRevision, taxable")
      .in("id", Array.from(itemIds))
      .eq("companyId", companyId);
    if (ownedItems.error || (ownedItems.data?.length ?? 0) !== itemIds.size) {
      logger.error("Planning order references records outside company", {
        companyId,
        userId,
        locationId,
        itemIds: Array.from(itemIds),
        error: ownedItems.error
      });
      return new NotFoundError({ message: "Item not found" });
    }
    const readableIdByItem = new Map(
      ownedItems.data.map((item) => [
        item.id,
        item.readableIdWithRevision ?? item.readableId
      ])
    );
    const readableIdOf = (itemId: string) =>
      readableIdByItem.get(itemId) ?? itemId;
    for (const item of itemsToOrder) {
      // Nothing of such an item can be placed, so no PO is raised for it.
      const replenishment = purchasingByItem.get(item.id);
      if (purchasingRows.error || !replenishment) {
        errors.push(
          `Failed to retrieve purchasing data for ${readableIdOf(item.id)}: ${
            purchasingRows.error?.message ?? "No replenishment record"
          }`
        );
        continue;
      }
      if (replenishment.purchasingBlocked) {
        errors.push(`Purchasing is blocked for ${readableIdOf(item.id)}`);
        continue;
      }
      const { invalid, past, placeable } = classifyPlanningOrders(
        item.orders,
        today,
        replenishment.leadTime
      );
      if (invalid.length > 0) {
        invalidCountByItem.set(
          item.id,
          (invalidCountByItem.get(item.id) ?? 0) + invalid.length
        );
      }
      refusedOrders.push(
        ...past.map((index) => ({
          itemId: item.id,
          planningSegmentId: item.planningSegmentId,
          index
        }))
      );
      let itemHasUsableOrder = false;
      for (const index of placeable) {
        const order = item.orders[index]!;
        if (order.supplierId) supplierIds.add(order.supplierId);
        if (order.periodId) periodIds.add(order.periodId);
        if (order.supplierId && order.periodId) {
          ordersBySupplier.set(order.supplierId, [
            ...(ordersBySupplier.get(order.supplierId) ?? []),
            {
              itemId: item.id,
              planningSegmentId: item.planningSegmentId,
              order
            }
          ]);
          itemHasUsableOrder = true;
        }
      }
      if (placeable.length > 0 && !itemHasUsableOrder) {
        errors.push(
          `${readableIdOf(item.id)} skipped: no order had both a supplier and a period (check that the item has a preferred supplier)`
        );
      }
    }

    const pastStartErrors = pastStartRefusalMessages(
      refusedOrders,
      readableIdOf,
      today
    );
    for (const [itemId, count] of invalidCountByItem) {
      errors.push(invalidOrderDateMessage(readableIdOf(itemId), count));
    }

    // An order in a project segment is charged to that project: the PO
    // line carries the project, and the receipt puts the stock in the
    // project's stock. An order in a planning group segment is the
    // group's: the line carries the group and no project, and the
    // receipt splits by the pegs. The segment must be a project of this
    // company with project stock, or a planning group of this company.
    const segments = await getPlanningSegmentOwners(
      client,
      companyId,
      itemsToOrder.map((item) => item.planningSegmentId)
    );
    if (segments.error || segments.unknownIds.length > 0) {
      logger.error("Planning order names an unknown segment", {
        companyId,
        userId,
        locationId,
        segmentIds: segments.unknownIds,
        error: segments.error
      });
      return new NotFoundError({ message: "Project not found" });
    }

    const [
      suppliers,
      supplierParts,
      company,
      currencies,
      exchangeRates,
      supplierParties
    ] = await Promise.all([
      client
        .from("supplier")
        .select("id, name, taxPercent, currencyCode")
        .in("id", Array.from(supplierIds))
        .eq("companyId", companyId),
      client
        .from("supplierPart")
        .select("*")
        .in("itemId", Array.from(itemIds))
        .eq("companyId", companyId),
      client
        .from("company")
        .select("id, baseCurrencyCode")
        .eq("id", companyId)
        .single(),
      client
        .from("currencies")
        .select("code, decimalPlaces")
        .eq("companyGroupId", companyGroupId),
      // Today's rate for each currency a supplier part is priced in.
      client.rpc("get_exchange_rates", { p_company_id: companyId }),
      service.getDefaultPurchaseOrderSupplierParties(
        client,
        companyId,
        Array.from(supplierIds)
      )
    ]);
    if (suppliers.error) {
      return new InternalError({
        message: "Failed to retrieve supplier information from database",
        cause: suppliers.error
      });
    }
    if (supplierParts.error) {
      return new InternalError({
        message: "Failed to retrieve supplier part information from database",
        cause: supplierParts.error
      });
    }
    if (company.error) {
      return new InternalError({
        message: "Failed to retrieve company information from database",
        cause: company.error
      });
    }

    const suppliersById = new Map(
      suppliers.data.map((supplier) => [supplier.id, supplier])
    );
    const baseCurrencyCode = company.data.baseCurrencyCode ?? "USD";
    const exchangeRateByCurrency = new Map(
      (exchangeRates.data ?? []).map((rate) => [rate.currencyCode, rate.rate])
    );
    // Settlement amounts round at the currency's own decimals, so the planned
    // order carries a real money value rather than a raw product.
    const currencyDecimals = new Map(
      currencies.data?.map((c) => [c.code, c.decimalPlaces]) ?? []
    );

    let processedItems = 0;
    // Readable ids too, so the client can present a clickable toast.
    const poCache = new Map<string, { id: string; readableId: string }>();

    // The tax a new line takes, by the resolver's own rule
    // (`decideLineTax`): the supplier's tax code, else its bare percent,
    // and none for a non-taxable item. Read once for the whole batch.
    const taxDate = asOf.toString();
    const itemTaxable = new Map(
      ownedItems.data.map((item) => [item.id, item.taxable])
    );
    const supplierTaxes = await client
      .from("supplierTax")
      .select("supplierId, taxCodeId")
      .in("supplierId", Array.from(supplierIds))
      .eq("companyId", companyId);
    const taxCodeIds = Array.from(
      new Set(
        (supplierTaxes.data ?? [])
          .map((row) => row.taxCodeId)
          .filter((id): id is string => !!id)
      )
    );
    // A retired code a supplier still names keeps resolving, as everywhere.
    const taxCodes = await getTaxCodeInputs(client, companyId, taxCodeIds);
    if (supplierTaxes.error || taxCodes.error) {
      return new InternalError({
        message: "Failed to retrieve supplier tax codes from database",
        cause: supplierTaxes.error ?? taxCodes.error
      });
    }
    const taxCodeById = taxCodes.data;
    const supplierTaxCode = new Map(
      (supplierTaxes.data ?? []).map((row) => [
        row.supplierId,
        row.taxCodeId ? (taxCodeById.get(row.taxCodeId) ?? null) : null
      ])
    );

    // Every open PO an order may join, with its lines, in one read: the
    // suppliers' Draft / Planned purchase orders at this location, oldest
    // first. The lines tell which weeks a PO already covers, and which line a
    // same-item, same-date order adds its quantity to.
    const openPurchaseOrders = await client
      .from("purchaseOrder")
      .select(
        "id, purchaseOrderId, supplierId, currencyCode, exchangeRate, createdFromPlanning, purchaseOrderDelivery!inner(locationId), purchaseOrderLine!purchaseOrderLine_purchaseOrderId_fkey(id, itemId, projectId, planningGroupId, requiredDate, purchaseQuantity, conversionFactor, supplierUnitPrice, supplierShippingCost, taxPercent, supplierTaxAmount)"
      )
      .eq("companyId", companyId)
      .in("supplierId", Array.from(ordersBySupplier.keys()))
      .eq("purchaseOrderType", "Purchase")
      .in("status", ["Draft", "Planned"])
      .eq("purchaseOrderDelivery.locationId", locationId)
      .order("createdAt", { ascending: true });
    if (openPurchaseOrders.error) {
      return new InternalError({
        message: "Failed to retrieve open purchase orders from database",
        cause: openPurchaseOrders.error
      });
    }

    const candidatePurchaseOrders = openPurchaseOrders.data.map((po) => ({
      id: po.id,
      purchaseOrderId: po.purchaseOrderId,
      supplierId: po.supplierId,
      currencyCode: po.currencyCode,
      exchangeRate: po.exchangeRate ?? 1,
      createdFromPlanning: po.createdFromPlanning,
      purchaseOrderLine: po.purchaseOrderLine ?? []
    }));

    // The POs this call raised, and the planning POs it added to: their
    // approval bypass (`createdFromPlanning`) is restored once their lines are
    // written, since the shared line writer clears it on any change. A Draft /
    // Planned PO someone created by hand stays unflagged.
    const planningPurchaseOrderIds = new Set<string>();

    for (const [supplierId, ordersForSupplier] of ordersBySupplier) {
      const supplier = suppliersById.get(supplierId);
      if (!supplier) {
        errors.push(`Supplier ${supplierId} not found`);
        continue;
      }

      const currencyCode = supplier.currencyCode ?? baseCurrencyCode;
      const decimals = currencyDecimals.get(currencyCode) ?? SCALE;

      // One PO per supplier per week, so each week's PO is finalized and sent
      // on its own and the later weeks stay Planned, where MRP can still move,
      // resize or cancel them.
      const ordersByWeek = new Map<string, OrderEntry[]>();
      for (const entry of ordersForSupplier) {
        const week = planningPurchaseOrderWeek(
          entry.order.dueDate,
          asOf,
          weekStartDay
        );
        ordersByWeek.set(week, [...(ordersByWeek.get(week) ?? []), entry]);
      }

      for (const [week, ordersInGroup] of ordersByWeek) {
        let purchaseOrder = findPlanningPurchaseOrder(
          candidatePurchaseOrders,
          { supplierId, currencyCode, week },
          asOf,
          weekStartDay
        );

        if (purchaseOrder) {
          if (purchaseOrder.createdFromPlanning) {
            planningPurchaseOrderIds.add(purchaseOrder.id);
          }
        } else {
          const party = supplierParties.get(supplierId);
          const createPO = await service.insertPurchaseOrder(client, {
            status: "Planned",
            supplierId,
            supplierContactId: party?.supplierContactId ?? undefined,
            supplierLocationId: party?.supplierLocationId ?? undefined,
            purchaseOrderType: "Purchase",
            currencyCode,
            locationId,
            companyId,
            companyGroupId,
            createdBy: userId
          });
          if (createPO.error || !createPO.data) {
            logger.error("Failed to create PO for supplier", {
              companyId,
              locationId,
              supplierId,
              week,
              error: createPO.error
            });
            errors.push(
              `Failed to create PO for supplier ${supplierId}: ${createPO.error?.message ?? "no data returned"}`
            );
            continue;
          }
          purchaseOrder = {
            id: createPO.data.id,
            purchaseOrderId: createPO.data.purchaseOrderId,
            supplierId,
            currencyCode,
            exchangeRate: createPO.data.exchangeRate,
            createdFromPlanning: true,
            purchaseOrderLine: []
          };
          planningPurchaseOrderIds.add(createPO.data.id);
          candidatePurchaseOrders.push(purchaseOrder);
        }

        const purchaseOrderId = purchaseOrder.id;
        poCache.set(`${supplierId}:${week}`, {
          id: purchaseOrderId,
          readableId: purchaseOrder.purchaseOrderId ?? purchaseOrderId
        });

        for (const { itemId, planningSegmentId, order } of ordersInGroup) {
          const supplierPart = supplierParts.data.find(
            (sp) => sp.itemId === itemId && sp.supplierId === supplierId
          );

          const minimumOrderQuantity = supplierPart?.minimumOrderQuantity ?? 0;
          const adjustedQuantity =
            minimumOrderQuantity > 0 && order.quantity < minimumOrderQuantity
              ? minimumOrderQuantity
              : order.quantity;

          // An order for an item the PO already has on the same date, for
          // the same project or planning group (or none), adds to that
          // line. Orders for different dates or owners stay on separate
          // lines so each keeps its own required date and stock owner.
          const requiredDate = order.dueDate ?? null;
          const isGroupSegment =
            segments.planningGroupIds.has(planningSegmentId);
          const conversionFactor = supplierPart?.conversionFactor ?? 1;
          const existing = findMergeablePlanningLine(
            purchaseOrder.purchaseOrderLine,
            { itemId, requiredDate, planningSegmentId, conversionFactor }
          );
          let purchaseOrderLineId = existing?.id;

          if (existing) {
            const purchaseQuantity =
              (existing.purchaseQuantity ?? 0) + adjustedQuantity;
            // The extended price follows the quantity on its own; the tax
            // amount is stored, so it is restated at the line's rate.
            const tax = taxPairForQuantity(
              existing,
              purchaseQuantity,
              decimals
            );
            const updateLine = await client
              .from("purchaseOrderLine")
              .update({
                purchaseQuantity,
                taxPercent: tax.percent,
                supplierTaxAmount: tax.amount,
                updatedBy: userId
              })
              .eq("id", existing.id)
              .eq("companyId", companyId);
            if (updateLine.error) {
              errors.push(
                `Failed to update PO line for ${readableIdOf(itemId)}: ${updateLine.error.message}`
              );
              continue;
            }
            existing.purchaseQuantity = purchaseQuantity;
            existing.taxPercent = tax.percent;
            existing.supplierTaxAmount = tax.amount;
          } else {
            // The supplier part's price is in its own currency; the line holds
            // the order's, converted at today's rate.
            const partCurrency = supplierPartCurrency(
              supplierPart?.currencyCode,
              baseCurrencyCode
            );
            // Base is always 1, whether or not the group lists it.
            const partRate =
              partCurrency === baseCurrencyCode
                ? 1
                : exchangeRateByCurrency.get(partCurrency);
            if (
              supplierPart?.supplierUnitPrice != null &&
              partCurrency !== currencyCode &&
              !partRate
            ) {
              errors.push(
                `No exchange rate for ${partCurrency}: set one in Accounting → Exchange Rates`
              );
              continue;
            }
            const supplierUnitPrice =
              supplierPart?.supplierUnitPrice != null
                ? convertUnitPrice(
                    supplierPart.supplierUnitPrice,
                    { currencyCode: partCurrency, exchangeRate: partRate ?? 1 },
                    { currencyCode, exchangeRate: purchaseOrder.exchangeRate }
                  )
                : 0;
            const tax = decideLineTax({
              source: "purchase",
              taxExempt: false,
              taxExemptionReason: null,
              itemTaxable: itemTaxable.get(itemId) ?? true,
              locationTaxCode: null,
              partyTaxCode: supplierTaxCode.get(supplierId) ?? null,
              fallbackTaxPercent: Number(supplier.taxPercent ?? 0),
              date: taxDate
            });
            const taxPercent = round(tax.taxPercent);
            // taxPercent is a 0..1 fraction; the amount follows the
            // canonical denominator. Shipping is 0 on this path.
            const supplierTaxAmount = applyRate(
              taxableBase(supplierUnitPrice, adjustedQuantity, 0),
              taxPercent,
              decimals
            );
            const createLine = await service.upsertPurchaseOrderLine(client, {
              purchaseOrderId,
              itemId,
              description: order.description,
              purchaseOrderLineType: "Part",
              purchaseQuantity: adjustedQuantity,
              purchaseUnitOfMeasureCode:
                supplierPart?.supplierUnitOfMeasureCode ??
                order.unitOfMeasureCode,
              inventoryUnitOfMeasureCode: order.unitOfMeasureCode,
              conversionFactor,
              supplierUnitPrice,
              exchangeRate: purchaseOrder.exchangeRate,
              taxCodeId: tax.taxCodeId ?? undefined,
              taxPercent,
              supplierTaxAmount,
              supplierShippingCost: 0,
              requiredDate: order.dueDate ?? undefined,
              // a project segment's order is the project's stock; a
              // planning group's order is the group's, with no project
              projectId: isGroupSegment
                ? undefined
                : planningSegmentId || undefined,
              planningGroupId: isGroupSegment ? planningSegmentId : undefined,
              locationId,
              companyId,
              createdBy: userId
            });
            if (createLine.error) {
              errors.push(
                `Failed to create PO line for ${readableIdOf(itemId)}: ${createLine.error.message}`
              );
              continue;
            }
            purchaseOrderLineId = createLine.data.id;
            purchaseOrder.purchaseOrderLine.push({
              id: createLine.data.id,
              itemId,
              projectId: isGroupSegment ? null : planningSegmentId || null,
              planningGroupId: isGroupSegment ? planningSegmentId : null,
              requiredDate,
              purchaseQuantity: adjustedQuantity,
              conversionFactor,
              supplierUnitPrice,
              supplierShippingCost: 0,
              taxPercent,
              supplierTaxAmount
            });
          }

          processedItems++;
          ordered.push({
            itemId,
            periodId: order.periodId,
            planningSegmentId,
            purchaseOrderLineId: purchaseOrderLineId!,
            quantity: adjustedQuantity * conversionFactor,
            dueDate: order.dueDate ?? null,
            planningActionId: order.planningActionId,
            plannedOrderId: order.plannedOrderId
          });
          allSupplyForecasts.push({
            itemId,
            locationId,
            sourceType: "Purchase Order",
            forecastQuantity: adjustedQuantity * conversionFactor,
            periodId: order.periodId,
            planningSegmentId,
            companyId,
            createdBy: userId,
            updatedBy: userId
          });
        }
      }
    }

    // Settled as soon as the lines exist, to keep short the window in which an
    // MRP run could net a line and the settle then take it off again. The same
    // transaction converts the settled actions' planned orders to these lines
    // (`purchaseOrderLineId` in `ordered`).
    const warnings: string[] = [];
    const settled = await settleNewSupplyPlanningActions(ctx.asSystem.pg, {
      companyId,
      locationId,
      userId,
      type: "Order",
      asOf: today,
      ordered
    });
    if (settled.error) {
      // The PO lines stand; the suggestions clear on the next MRP run.
      logger.error("Failed to settle ordered planning actions", {
        companyId,
        locationId,
        error: settled.error
      });
      warnings.push(
        "The orders were placed, but their suggestions and planned orders were not updated. Recalculate before ordering them again, and unfirm any Firm planned order a new line replaces: MRP keeps Firm orders as supply."
      );
    } else if (segments.planningGroupIds.size > 0) {
      // A grouped Order's pegs move to the PO lines that answered it. A
      // failure leaves them on the action; the next MRP run re-pegs.
      await moveActionPegsToSupply(ctx.asSystem.pg, {
        companyId,
        userId,
        moves: pegMovesForSettledActions(
          settled.data ?? [],
          ordered.map((entry) => ({
            supplyId: entry.purchaseOrderLineId,
            quantity: entry.quantity,
            dueDate: entry.dueDate
          })),
          "Purchase Order Line",
          segments.planningGroupIds
        )
      });
    }

    if (allSupplyForecasts.length > 0) {
      const forecasts = await client
        .from("supplyForecast")
        .upsert(service.deduplicateForecasts(allSupplyForecasts), {
          onConflict: "itemId,locationId,periodId,planningSegmentId",
          ignoreDuplicates: false
        });
      if (forecasts.error) {
        const message = `Failed to insert supply forecasts: ${forecasts.error.message}`;
        logger.error("Failed to insert supply forecasts", {
          companyId,
          locationId,
          error: forecasts.error
        });
        warnings.push(message);
      }
    }

    if (planningPurchaseOrderIds.size > 0) {
      const flagged = await client
        .from("purchaseOrder")
        .update({ createdFromPlanning: true })
        .in("id", [...planningPurchaseOrderIds])
        .eq("companyId", companyId);
      if (flagged.error) {
        // The orders stand; they go through approval like any other PO.
        logger.error("Failed to mark planning purchase orders", {
          companyId,
          purchaseOrderIds: [...planningPurchaseOrderIds],
          error: flagged.error
        });
      }
    }

    const problems = [...errors, ...pastStartErrors];
    if (processedItems === 0) {
      if (problems.length > 0)
        logger.error("Failed to process any planning orders", {
          companyId,
          locationId,
          itemIds: Array.from(itemIds),
          supplierIds: Array.from(supplierIds),
          periodIds: Array.from(periodIds),
          errors
        });
      return new RuleError({
        message:
          problems.length === 0
            ? "There were no orders to place"
            : nothingOrderedMessage("orders", problems, errors.length === 0)
      });
    }

    return {
      message:
        problems.length === 0
          ? `Successfully processed ${processedItems} orders`
          : `Processed ${processedItems} orders. ${
              problems.length
            } errors occurred: ${problems.slice(0, 2).join("; ")}${
              problems.length > 2 ? "..." : ""
            }`,
      processedItems,
      totalItems: itemsToOrder.length,
      // Each supplier week has its own PO; the dedupe is only a guard.
      purchaseOrders: Array.from(
        new Map(Array.from(poCache.values()).map((po) => [po.id, po])).values()
      ),
      refusedOrders,
      warnings,
      errors: errors.length > 0 ? errors : undefined
    };
  }
});

/**
 * Change the quantity or due date of a purchase order line from planning.
 *
 * @remarks
 * Changes only a line at `locationId`, on a
 * Draft or Planned order (not in approval, not sent), and for a due date only
 * when the supplier has promised none. The tax pair is restated with the
 * quantity.
 *
 * @mcp
 */
export const updatePlanningPurchaseOrderLine = defineServiceFn({
  input: z.object({
    locationId: z.string(),
    line: z.discriminatedUnion("field", [
      z.object({
        id: z.string().min(1),
        field: z.literal("quantity"),
        value: z.number().positive()
      }),
      z.object({
        id: z.string().min(1),
        field: z.literal("dueDate"),
        value: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
      })
    ])
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,

  async run(ctx, { locationId, line }) {
    const companyId = ctx.company.id;
    const committed = () =>
      new ConflictError({
        message:
          "This purchase order is in approval or has been sent to the supplier. Change it on the order."
      });

    const target = await ctx.asSystem.supabase
      .from("purchaseOrderLine")
      .select(
        "id, locationId, promisedDate, purchaseOrder!purchaseOrderLine_purchaseOrderId_fkey!inner(id, status, purchaseOrderDelivery(receiptPromisedDate))"
      )
      .eq("id", line.id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (target.error || !target.data) {
      return new NotFoundError({
        message: "Purchase order line not found",
        cause: target.error
      });
    }
    // The drawer lists one location's orders; a request for another
    // location's line did not come from it.
    if (target.data.locationId !== locationId) {
      return new ConflictError({
        message: "This purchase order line is for another location."
      });
    }
    if (
      !isPurchaseOrderEditableFromPlanning(target.data.purchaseOrder?.status)
    ) {
      return committed();
    }
    if (
      line.field === "dueDate" &&
      promisedDateOf({
        promisedDate: target.data.promisedDate,
        receiptPromisedDate:
          target.data.purchaseOrder?.purchaseOrderDelivery?.receiptPromisedDate
      }) !== null
    ) {
      return new ConflictError({
        message:
          "The supplier has promised a date for this line. Change it on the order."
      });
    }

    const saved = await service.updatePurchaseOrderLineSchedule(
      ctx.asSystem.supabase,
      ctx.asSystem.pg,
      {
        lineId: target.data.id,
        companyId,
        companyGroupId: ctx.company.groupId,
        userId: ctx.auditUserId,
        ...(line.field === "quantity"
          ? { purchaseQuantity: line.value }
          : { requiredDate: line.value })
      }
    );
    if (saved.error) {
      return new InternalError({
        message: "Failed to update purchase order line",
        cause: saved.error
      });
    }
    // Sent or put in approval after the status check above.
    if (!saved.updated) return committed();
    if (line.field === "quantity") {
      await service.syncPurchaseRequisitionsReceived(ctx, {
        purchaseOrderLineIds: [target.data.id]
      });
    }
    return { message: "Updated purchase order line" };
  }
});

const PLANNING_ACTION_TYPE_OF: Record<string, string> = {
  expedite: "Expedite",
  defer: "Defer",
  increase: "Increase",
  decrease: "Decrease",
  cancel: "Cancel"
};
const PLANNING_CHANGE_TYPES = new Set(Object.values(PLANNING_ACTION_TYPE_OF));

/** A planning worklist's ids: one each, at least one. */
const planningActionIds = z
  .array(z.string().min(1))
  .min(1)
  .transform((ids) => [...new Set(ids)]);

type PlanningLine = {
  id: string;
  purchaseOrderId: string;
  conversionFactor: number | null;
  promisedDate: string | null;
  purchaseOrderStatus:
    | Database["public"]["Enums"]["purchaseOrderStatus"]
    | null;
  receiptPromisedDate: string | null;
};

/**
 * Apply MRP's suggestions to their purchase order lines.
 *
 * @remarks
 * Each Open planning action is applied as it was suggested (the type, line,
 * quantity and date come from the stored action, never the caller):
 * Expedite and Defer move the line's required date, Increase and Decrease
 * its quantity, Cancel deletes the line (needs Full on Purchase Orders). `type`
 * `apply` takes any of them; the others only their own. An action on a Buy
 * planned order edits that order instead: Expedite / Defer set its due date
 * (the release date moves by the same days), Increase / Decrease its
 * quantity, and the order becomes Firm; Cancel deletes it; when any such
 * action applied, MRP runs once the batch is written. An action whose
 * order is in approval or sent, or whose date the supplier promised, is
 * listed in `requiresManualAction` to review on the order. With `apply`, an
 * Open Transfer or Borrow creates a Draft project stock transfer
 * (`applyTransferPlanningActions`, which needs Edit on Projects), returned
 * in `transfers`. The PO lines are written in one transaction, the planned
 * orders in another. Needs Edit on Purchase Orders or on Purchasing →
 * Material Planning; an action on a PO line needs the first, one on a
 * planned order the second, else it is listed in `errors`. Every read comes
 * before the first write, so once something is applied a later failure is
 * listed in `errors` and the answer still names what was applied. `success`
 * is false when an action failed or nothing could be applied.
 *
 * @mcp
 */
export const applyPlanningActions = defineServiceFn({
  input: z.object({
    planningActionIds,
    type: z.enum([
      "apply",
      "expedite",
      "defer",
      "increase",
      "decrease",
      "cancel"
    ])
  }),
  // Either page lets the call in; the body checks each action's page.
  permission: { anyOf: applyPurchasingPlanningActionsGate },

  run: (ctx, { planningActionIds: ids, type }) =>
    replanAfterPlannedOrderChanges(ctx, async (changedPlannedOrderIds) => {
      const db = ctx.asSystem.pg;
      const companyId = ctx.company.id;
      const applied: string[] = [];
      const requiresManualAction: {
        id: string;
        purchaseOrderId: string | null;
      }[] = [];
      const errors: string[] = [];

      // Two reads for the whole batch decide what is eligible, then the
      // writes. Every read comes before the first write: once a write has
      // committed (a transfer, a planned order), a later failure is an
      // `errors` line in the answer, never an error that hides `applied`.
      const actionRows = await getPlanningActionsByIds(db, { ids, companyId });
      if (actionRows.error) {
        return new InternalError({
          message: "Failed to read planning actions",
          cause: actionRows.error
        });
      }
      const rowById = new Map(actionRows.data.map((row) => [row.id, row]));

      // A Transfer or a Borrow creates a Draft project stock transfer
      // (approved and posted on the transfer pages); it is never one of the
      // change actions below.
      const transferIds =
        type === "apply"
          ? ids.filter((id) => {
              const row = rowById.get(id);
              return (
                (row?.type === "Transfer" || row?.type === "Borrow") &&
                row.status === "Open"
              );
            })
          : [];
      const transferIdSet = new Set(transferIds);

      // Either page lets the call in; each action needs the page of what it
      // changes: a PO line Edit on Purchase Orders, a Buy planned order Edit
      // on Purchasing → Material Planning.
      const canEditLines = ctx.can(applyPurchasingLineActionsPermission);
      const canChangePlannedOrders = ctx.can(plannedOrderChangePages.Buy);
      const eligible: {
        planningActionId: string;
        row: (typeof actionRows.data)[number];
      }[] = [];
      const plannedOrderTargets: PlannedOrderPlanningAction[] = [];
      for (const planningActionId of ids) {
        if (transferIdSet.has(planningActionId)) continue;
        const row = rowById.get(planningActionId);
        if (!row) {
          errors.push(`Planning action ${planningActionId} not found`);
          continue;
        }
        if (row.status !== "Open") {
          errors.push(`Planning action ${planningActionId} is not open`);
          continue;
        }
        if (
          type === "apply"
            ? !PLANNING_CHANGE_TYPES.has(row.type)
            : PLANNING_ACTION_TYPE_OF[type] !== row.type
        ) {
          errors.push(
            type === "apply"
              ? `Planning action ${planningActionId} is a ${row.type}, which Apply cannot batch`
              : `Planning action ${planningActionId} is a ${row.type}, not ${PLANNING_ACTION_TYPE_OF[type]}`
          );
          continue;
        }
        if (row.plannedOrderId) {
          // A Buy planned order: edited (and firmed) or deleted below.
          const target = plannedOrderTargetOf(row);
          if (!target) {
            errors.push(
              `Planning action ${planningActionId} is a ${row.type}, which Apply cannot batch`
            );
            continue;
          }
          if (!canChangePlannedOrders) {
            errors.push(
              `Planning action ${planningActionId} changes a planned order, which needs Edit on Purchasing → Material Planning`
            );
            continue;
          }
          plannedOrderTargets.push(target);
          continue;
        }
        if (!row.purchaseOrderLineId) {
          errors.push(
            `Planning action ${planningActionId} does not target a purchase order line`
          );
          continue;
        }
        if (!canEditLines) {
          errors.push(
            `Planning action ${planningActionId} changes a purchase order line, which needs Edit on Purchase Orders`
          );
          continue;
        }
        eligible.push({ planningActionId, row });
      }

      // One statement: the id list goes to Postgres as a parameter, never into
      // a PostgREST URL.
      const lineIds = [
        ...new Set(eligible.map(({ row }) => row.purchaseOrderLineId!))
      ];
      const read = await Result.tryPromise({
        try: async () => {
          const lines =
            lineIds.length > 0
              ? await db
                  .selectFrom("purchaseOrderLine as pol")
                  .innerJoin("purchaseOrder as po", (join) =>
                    join
                      .onRef("po.id", "=", "pol.purchaseOrderId")
                      .on("po.companyId", "=", companyId)
                  )
                  .leftJoin("purchaseOrderDelivery as pod", "pod.id", "po.id")
                  .select([
                    "pol.id",
                    "pol.purchaseOrderId",
                    "pol.conversionFactor",
                    "pol.promisedDate",
                    "po.status as purchaseOrderStatus",
                    "pod.receiptPromisedDate"
                  ])
                  .where("pol.id", "in", lineIds)
                  .where("pol.companyId", "=", companyId)
                  .execute()
              : [];
          return new Map(lines.map((line) => [line.id, line]));
        },
        catch: (cause) =>
          new InternalError({
            message:
              "Failed to read the planning actions' purchase order lines",
            cause
          })
      });
      if (read.isErr()) return read.error;
      const lineById: Map<string, PlanningLine> = read.value;

      const mayDeleteLines = ctx.can(
        Permissions.Purchasing.PurchaseOrders.Full
      );
      const toClaim: {
        planningActionId: string;
        row: (typeof eligible)[number]["row"];
        line: PlanningLine;
      }[] = [];
      for (const { planningActionId, row } of eligible) {
        const line = lineById.get(row.purchaseOrderLineId!);
        if (!line) {
          errors.push(
            `Purchase order line for planning action ${planningActionId} not found`
          );
          continue;
        }
        const datePromised =
          (row.type === "Expedite" || row.type === "Defer") &&
          promisedDateOf(line) !== null;
        if (
          !isPurchaseOrderEditableFromPlanning(line.purchaseOrderStatus) ||
          datePromised
        ) {
          // In approval or sent, or a date the supplier promised (which the
          // required date cannot move): review on the order instead.
          requiresManualAction.push({
            id: planningActionId,
            purchaseOrderId: line.purchaseOrderId
          });
          continue;
        }
        if (row.type === "Cancel" && !mayDeleteLines) {
          errors.push(
            `Planning action ${planningActionId} deletes a purchase order line, which needs delete permission`
          );
          continue;
        }
        toClaim.push({ planningActionId, row, line });
      }

      // ── Writes ──
      const transferOutcome = await applyTransferPlanningActions({
        db: ctx.asSystem.pg,
        companyId,
        userId: ctx.auditUserId,
        planningActionIds: transferIds,
        canEditProjects: ctx.can(Permissions.Projects.Projects.Edit)
      });
      applied.push(...transferOutcome.applied);
      errors.push(...transferOutcome.errors);

      // Planned orders: one transaction for the whole batch. Deleting a planned
      // order for a Cancel needs no delete permission: it is a suggestion, not
      // a document. MRP re-plans once the whole batch is written, as after a
      // firm or an edit (`replanAfterPlannedOrderChanges`).
      const plannedOutcome = await applyPlannedOrderTargets(db, {
        companyId,
        userId: ctx.auditUserId,
        orderType: "Buy",
        targets: plannedOrderTargets
      });
      applied.push(...plannedOutcome.applied);
      errors.push(...plannedOutcome.errors);
      for (const id of plannedOutcome.changedPlannedOrderIds) {
        changedPlannedOrderIds.add(id);
      }

      // PO lines: ONE transaction. A failure rolls all of them back (their
      // actions stay Open) and is listed, since the writes above stand.
      const lineActions = await Result.tryPromise({
        try: async () => {
          const outcome = await service.applyPurchasingPlanningActions(db, {
            companyId,
            companyGroupId: ctx.company.groupId,
            userId: ctx.auditUserId,
            actions: toClaim.map(({ planningActionId, row, line }) => ({
              planningActionId,
              type: row.type as
                | "Expedite"
                | "Defer"
                | "Increase"
                | "Decrease"
                | "Cancel",
              lineId: line.id,
              purchaseOrderId: line.purchaseOrderId,
              suggestedDate: row.suggestedDate ?? null,
              suggestedQuantity: planningActionQuantity(row.suggestedQuantity)
            }))
          });
          applied.push(...outcome.applied);
          requiresManualAction.push(...outcome.refused);
          for (const id of outcome.alreadyApplied) {
            errors.push(`Planning action ${id} was already applied`);
          }
          for (const failure of outcome.failed) {
            errors.push(`Planning action ${failure.id}: ${failure.message}`);
          }
        },
        catch: (error) => error
      });
      if (lineActions.isOk() && toClaim.length > 0) {
        // An Increase or Decrease can make a line received, or no longer.
        await service.syncPurchaseRequisitionsReceived(ctx, {
          purchaseOrderLineIds: toClaim.map(({ line }) => line.id)
        });
      }
      if (lineActions.isErr()) {
        logger.error(
          "Failed to apply planning actions to purchase order lines",
          {
            companyId,
            planningActionIds: toClaim.map((a) => a.planningActionId),
            error: lineActions.error
          }
        );
        errors.push(
          `Failed to apply planning actions: ${getErrorMessage(
            lineActions.error,
            "unknown error"
          )}`
        );
      }

      // Committed targets are not failures, but "Applied 0" as a success is a
      // lie: name the manual-review count, and report success only when
      // something was applied (or nothing needed review).
      const manualCount = requiresManualAction.length;
      const messageParts = [
        `Applied ${applied.length} planning action${applied.length === 1 ? "" : "s"}`
      ];
      const transferCount = transferOutcome.transfers.length;
      if (transferCount > 0) {
        messageParts.push(
          `created ${transferCount} Draft project stock transfer${transferCount === 1 ? "" : "s"}`
        );
      }
      if (manualCount > 0) {
        messageParts.push(
          `${manualCount} target${manualCount === 1 ? " is" : "s are"} committed — review on the order`
        );
      }
      if (errors.length > 0) messageParts.push(`${errors.length} failed`);
      return {
        success:
          errors.length === 0 && !(applied.length === 0 && manualCount > 0),
        message: messageParts.join("; "),
        applied,
        transfers: transferOutcome.transfers,
        requiresManualAction,
        errors: errors.length > 0 ? errors : undefined
      };
    })
});
/**
 * Dismiss purchasing suggestions.
 *
 * @remarks
 * Hides Open Buy planning actions from the worklist until their need changes
 * materially. An action applied or changed since it was read is skipped;
 * refused when none changed.
 *
 * @mcp
 */
export const dismissPurchasingPlanningActions = defineServiceFn({
  input: z.object({ planningActionIds }),
  permission: Permissions.Purchasing.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds: ids }) {
    const result = await dismissPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to dismiss planning actions",
        cause: result.error
      });
    }
    return service.worklistChange(
      ctx,
      "Dismissed",
      result.data?.length ?? 0,
      ids.length
    );
  }
});

/**
 * Reopen dismissed purchasing suggestions.
 *
 * @remarks
 * Puts dismissed Buy planning actions back on the worklist. An action that
 * changed since it was read is skipped; refused when none changed.
 *
 * @mcp
 */
export const reopenPurchasingPlanningActions = defineServiceFn({
  input: z.object({ planningActionIds }),
  permission: Permissions.Purchasing.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds: ids }) {
    const result = await reopenDismissedPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to reopen planning actions",
        cause: result.error
      });
    }
    return service.worklistChange(
      ctx,
      "Reopened",
      result.data?.length ?? 0,
      ids.length
    );
  }
});

/**
 * Assign purchasing suggestions to a person.
 *
 * @remarks
 * Sets the owner of Buy planning actions, which MRP then keeps; no
 * `assignee` clears it. The assignee must be an active employee of the
 * company. An action that changed since it was read is skipped; refused when
 * none changed.
 *
 * @mcp
 */
export const assignPurchasingPlanningActions = defineServiceFn({
  input: z.object({ planningActionIds, assignee: z.string().optional() }),
  permission: Permissions.Purchasing.MaterialPlanning.Edit,

  async run(ctx, { planningActionIds: ids, assignee }) {
    const companyId = ctx.company.id;
    if (
      assignee &&
      !(await isActiveCompanyEmployee(
        ctx.asSystem.supabase,
        companyId,
        assignee
      ))
    ) {
      return new ValidationError({
        message: "Choose an employee of this company"
      });
    }
    const result = await assignPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId,
      assignee: assignee || null,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return new InternalError({
        message: "Failed to assign planning actions",
        cause: result.error
      });
    }
    return service.worklistChange(
      ctx,
      "Assigned",
      result.data?.length ?? 0,
      ids.length
    );
  }
});
/**
 * Create a purchase order from supplier quote lines.
 *
 * @remarks
 * Creates a purchase order from the quote lines in `selectedLines`, keyed by
 * quote line id with the quantity, price and tax chosen for each. A line left
 * out, or with a quantity of 0, is not ordered. The order takes the quote's
 * supplier, contact, location, reference, currency and exchange rate, and the
 * supplier's payment and shipping settings. Refused while supplier approval is
 * on and the quote's supplier is not Active.
 *
 * @param id - The supplier quote's id.
 * @param selectedLines - The quote lines to order, keyed by quote line id.
 * @mcp
 */
export const convertSupplierQuoteToOrder = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    selectedLines: selectedLinesValidator
  }),
  permission: supplierQuoteToPurchaseOrderPermission,
  async run(ctx, input) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const quote = await system
      .from("supplierQuote")
      .select("supplierId")
      .eq("id", input.id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (quote.error) {
      return new InternalError({
        message: "Failed to read the supplier quote",
        cause: quote.error
      });
    }
    if (
      quote.data?.supplierId &&
      (await isApprovalRequired(system, "supplier", companyId))
    ) {
      const supplier = await service.getSupplier(system, quote.data.supplierId);
      if (supplier.data?.status !== "Active") {
        return new RuleError({
          message: "Cannot convert to order: supplier is not approved (Active)"
        });
      }
    }
    return unwrap(
      ctx,
      await service.convertSupplierQuoteToOrder(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Delete one line from a purchase order.
 *
 * @remarks
 * Refused in Needs Approval, Completed and Closed, on a released order (lower
 * the line's quantity instead), and for a line with anything received or
 * invoiced. Deleting a line also takes a planning order off the planning
 * approval bypass.
 *
 * @mcp destructive
 */
export const deletePurchaseOrderLine = defineServiceFn({
  input: z.looseObject({ purchaseOrderLineId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Full,
  async run(ctx, input) {
    const line = await service.getPurchaseOrderLineForAmendment(
      ctx,
      input.purchaseOrderLineId
    );
    if (line.error) {
      return new InternalError({
        message: "Failed to read the purchase order line",
        cause: line.error
      });
    }
    if (!line.data) {
      return new NotFoundError({ message: "Purchase order line not found" });
    }
    return service.amendPurchaseOrder(
      ctx,
      line.data.purchaseOrderId,
      () => service.deletePurchaseOrderLine(ctx, input.purchaseOrderLineId),
      { line: { ...line.data, purchaseQuantity: null }, restatesStatus: true }
    );
  }
});

/**
 * Copy a purchase order into a new Draft order.
 *
 * @remarks
 * Creates a Draft order for the same supplier, contact, location, reference,
 * currency, type, notes, delivery location and requested date, numbered from
 * the `purchaseOrder` sequence, then copies the source's lines onto it.
 * Receipt and invoice progress is not copied. When the lines cannot be copied,
 * the new order is deleted again. Returns the new order's `id` and
 * `purchaseOrderId`.
 *
 * @param sourcePurchaseOrderId - The purchase order to copy (its id).
 * @mcp
 */
export const duplicatePurchaseOrder = defineServiceFn({
  input: z.looseObject({ sourcePurchaseOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.duplicatePurchaseOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert()
      )
    );
  }
});

/**
 * Delete a supplier.
 *
 * @remarks
 * Deletes the supplier by `supplierId`. Fails when nothing was deleted: the
 * record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplier = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplier(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * Delete a supplier's contact.
 *
 * @remarks
 * Deletes the contact record behind `supplierContactId`. Fails when that is
 * not one of the supplier's contacts.
 *
 * @mcp destructive
 */
export const deleteSupplierContact = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    supplierContactId: z.string()
  }),
  permission: Permissions.Purchasing.Suppliers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierContact(
        ctx.asCaller.supabase,
        input.supplierId,
        input.supplierContactId
      )
    );
  }
});

/**
 * Delete a supplier's location.
 *
 * @remarks
 * Deletes the location's address record. Fails when nothing was deleted: the
 * record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierLocation = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    supplierLocationId: z.string()
  }),
  permission: Permissions.Purchasing.Suppliers.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierLocation(
        ctx.asCaller.supabase,
        input.supplierId,
        input.supplierLocationId
      )
    );
  }
});

/**
 * Delete a supplier's bank account.
 *
 * @remarks
 * Needs Full on bank accounts in accounting. Fails when nothing was deleted:
 * the record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierBankAccount = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Accounting.BankAccounts.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierBankAccount(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List a supplier's bank accounts.
 *
 * @remarks
 * Sorted by name. Needs View on bank accounts in accounting, not only on
 * suppliers.
 *
 * @mcp read
 */
export const getSupplierBankAccounts = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Accounting.BankAccounts.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierBankAccounts(
        ctx.asCaller.supabase,
        input.supplierId
      )
    );
  }
});

/**
 * Add a bank account to a supplier.
 *
 * @remarks
 * Needs Create on bank accounts in accounting. Always creates a new account; a
 * sent `id` is ignored.
 *
 * @mcp
 */
export const createSupplierBankAccount = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().min(1),
    name: z.string().min(1),
    accountHolderName: z.string().optional(),
    bankName: z.string().min(1),
    bankAddress: z.string().min(1),
    countryCode: z.string().min(1),
    currencyCode: z.string().optional(),
    accountNumber: z.string().optional(),
    bankCode: z.string().optional(),
    swiftBic: z.string().optional(),
    notes: z.string().optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Ignored: a new account is always created and given its own id."
      )
      .optional()
  }),
  permission: Permissions.Accounting.BankAccounts.Create,
  async run(ctx, input) {
    return await service.upsertSupplierBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate()
    );
  }
});

/**
 * Change a supplier's bank account.
 *
 * @remarks
 * Needs Edit on bank accounts in accounting. The account is matched on `id`
 * and `supplierId` together, so an account of another supplier is not changed.
 *
 * @param id - The bank account to change.
 * @mcp
 */
export const updateSupplierBankAccount = defineServiceFn({
  input: z
    .looseObject({
      supplierId: z.string().min(1),
      name: z.string().min(1),
      accountHolderName: z.string().optional(),
      bankName: z.string().min(1),
      bankAddress: z.string().min(1),
      countryCode: z.string().min(1),
      currencyCode: z.string().optional(),
      accountNumber: z.string().optional(),
      bankCode: z.string().optional(),
      swiftBic: z.string().optional(),
      notes: z.string().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The bank account to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Accounting.BankAccounts.Edit,
  async run(ctx, input) {
    return await service.upsertSupplierBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forUpdate()
    );
  }
});

/**
 * Remove a process from a supplier.
 *
 * @remarks
 * Deletes the supplier's process entry (its minimum cost and lead time for the
 * process) by `supplierProcessId`. Fails when nothing was deleted: the record
 * does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierProcess = defineServiceFn({
  input: z.looseObject({ supplierProcessId: z.string() }),
  permission: Permissions.Resources.Processes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierProcess(
        ctx.asCaller.supabase,
        input.supplierProcessId
      )
    );
  }
});

/**
 * Delete a supplier quote.
 *
 * @remarks
 * Deletes the quote by `supplierQuoteId`. Fails when nothing was deleted: the
 * record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierQuote = defineServiceFn({
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId
      )
    );
  }
});

/**
 * Delete one line from a supplier quote.
 *
 * @remarks
 * Fails when nothing was deleted: the record does not exist or is not the
 * caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierQuoteLine = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierQuoteLine(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * Delete a supplier type.
 *
 * @remarks
 * Deletes the type by `supplierTypeId`. Fails when nothing was deleted: the
 * record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deleteSupplierType = defineServiceFn({
  input: z.looseObject({ supplierTypeId: z.string() }),
  permission: Permissions.Purchasing.Types.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierType(
        ctx.asCaller.supabase,
        input.supplierTypeId
      )
    );
  }
});

/**
 * Get a purchase order's header.
 *
 * @remarks
 * The purchase orders view row for the order: status, supplier, totals and
 * dates. `purchaseOrderId` is the order's id, not its readable number.
 *
 * @mcp read
 */
export const getPurchaseOrder = defineServiceFn({
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrder(
        ctx.asCaller.supabase,
        input.purchaseOrderId
      )
    );
  }
});

/**
 * Get who approved a purchase order and when.
 *
 * @remarks
 * Reads the order's latest approval request that was not cancelled. When it
 * is Approved, answers the approver (`approvedBy` is the name, `approvedById`
 * the user id) and `approvedDate`, the business day of the decision in the
 * company's timezone. All three are null when the order was never approved,
 * is waiting on a decision, or its latest request was rejected.
 *
 * @param purchaseOrderId - The purchase order's id (`po_…`), not its number.
 * @mcp read
 */
export const getPurchaseOrderApproval = defineServiceFn({
  input: z.object({ purchaseOrderId: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, { purchaseOrderId }) {
    // approvalRequest has no RLS policies: prove the caller can see the order.
    const order = await ctx.asCaller.supabase
      .from("purchaseOrder")
      .select("id")
      .eq("id", purchaseOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (order.error) {
      return new InternalError({
        message: "Failed to load purchase order",
        cause: order.error
      });
    }
    if (!order.data) {
      return new NotFoundError({ message: "Purchase order not found" });
    }

    const approval = await service.getPurchaseOrderApproval(
      ctx.asSystem.supabase,
      {
        companyId: ctx.company.id,
        purchaseOrderId,
        timezone: await getCompanyTimeZone(
          ctx.asSystem.supabase,
          ctx.company.id
        )
      }
    );
    return {
      purchaseOrderId,
      approvedBy: approval?.approvedBy ?? null,
      approvedById: approval?.approvedById ?? null,
      approvedDate: approval?.approvedDate ?? null
    };
  }
});

/**
 * List purchase orders, newest number first.
 *
 * @remarks
 * `search` matches the order or any of its lines (every word must occur);
 * `status` and `supplierId` narrow the list.
 *
 * @mcp read
 */
export const getPurchaseOrders = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.enum(purchaseOrderStatusType).nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchaseOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a purchase order's delivery details.
 *
 * @remarks
 * Delivery location, shipping method, requested and promised dates, drop
 * shipment, incoterm and shipping cost.
 *
 * @mcp read
 */
export const getPurchaseOrderDelivery = defineServiceFn({
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderDelivery(
        ctx.asCaller.supabase,
        input.purchaseOrderId
      )
    );
  }
});

/**
 * The receipts a force delete of the order would reverse, named in the force
 * delete modal and banner (`getPurchaseOrderForceDeleteReceipts`).
 */
export const getPurchaseOrderForceDeleteReceipts = defineServiceFn({
  input: z.object({ purchaseOrderId: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, { purchaseOrderId }) {
    return service.getPurchaseOrderForceDeleteReceipts(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      purchaseOrderId
    });
  }
});

/**
 * Get a purchase order's payment details.
 *
 * @remarks
 * The payment term and the invoice-to supplier, contact and location.
 *
 * @mcp read
 */
export const getPurchaseOrderPayment = defineServiceFn({
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderPayment(
        ctx.asCaller.supabase,
        input.purchaseOrderId
      )
    );
  }
});

/**
 * List a purchase order's lines.
 *
 * @remarks
 * In line order.
 *
 * @mcp read
 */
export const getPurchaseOrderLines = defineServiceFn({
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderLines(
        ctx.asCaller.supabase,
        input.purchaseOrderId
      )
    );
  }
});

/**
 * Get one purchase order line.
 *
 * @remarks
 * By `purchaseOrderLineId`.
 *
 * @mcp read
 */
export const getPurchaseOrderLine = defineServiceFn({
  input: z.looseObject({ purchaseOrderLineId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderLine(
        ctx.asCaller.supabase,
        input.purchaseOrderLineId
      )
    );
  }
});

/**
 * Get the total of the company's open purchase orders.
 *
 * @remarks
 * The sum of every open order's total (lines, their shipping and tax, and the
 * order's shipping), in the company's base currency.
 *
 * @mcp read
 */
export const getOpenPurchaseOrderTotal = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx) {
    return service.getOpenPurchaseOrderTotal(ctx.asSystem.pg, ctx.company.id);
  }
});

/**
 * List the purchasing documents assigned to the caller.
 *
 * @remarks
 * Purchase orders, supplier quotes and purchase invoices whose assignee is the
 * caller, oldest first, each with a `type`. Only the document types the caller
 * can view are listed.
 *
 * @mcp read
 */
export const getPurchasingDocumentsAssignedToMe = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.some(
    Permissions.Purchasing.PurchaseOrders.View,
    Permissions.Purchasing.SupplierQuotes.View,
    Permissions.Invoicing.PurchaseInvoices.View
  ),
  async run(ctx) {
    const docs = await service.getPurchasingDocumentsAssignedToMe(
      ctx.asCaller.supabase,
      ctx.auditUserId,
      ctx.company.id
    );
    // RLS reads the whole module, so each type checks its own page.
    const can = {
      purchaseOrder: ctx.can(Permissions.Purchasing.PurchaseOrders.View),
      supplierQuote: ctx.can(Permissions.Purchasing.SupplierQuotes.View),
      purchaseInvoice: ctx.can(Permissions.Invoicing.PurchaseInvoices.View)
    };
    return docs.filter((doc) => can[doc.type as keyof typeof can]);
  }
});

/**
 * Get a location's purchasing plan by week.
 *
 * @remarks
 * One row per item and netting segment over the weekly `periods`. `search`
 * matches the item name or number. `actionTypes` keeps items with an open
 * planning action of those types, and `actionAssignees` those whose action is
 * assigned to one of those users.
 *
 * @param locationId - The location to plan.
 * @param periods - The weekly period ids, earliest first, from
 *   `shared_getPlanningPeriods` for the same location.
 * @param asOf - The location's today (YYYY-MM-DD).
 * @mcp read
 */
export const getPurchasingPlanning = defineServiceFn({
  input: z.looseObject({
    locationId: z.string(),
    periods: z.array(z.string()),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    asOf: z.string(),
    actionTypes: z.array(z.string()).optional(),
    actionAssignees: z.array(z.string()).optional()
  }),
  permission: Permissions.Purchasing.MaterialPlanning.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchasingPlanning(
        ctx.asCaller.supabase,
        input.locationId,
        ctx.company.id,
        payload(ctx, input.periods).build(),
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a supplier by id.
 *
 * @remarks
 * The suppliers view row.
 *
 * @mcp read
 */
export const getSupplier = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplier(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * Get a supplier contact with the person's details.
 *
 * @remarks
 * By `supplierContactId`: the link to the supplier plus the contact's name,
 * title, email, phones and notes.
 *
 * @mcp read
 */
export const getSupplierContact = defineServiceFn({
  input: z.looseObject({ supplierContactId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierContact(
        ctx.asCaller.supabase,
        input.supplierContactId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a supplier's contacts.
 *
 * @remarks
 * Each with the person's details and the linked user's active flag, when there
 * is one.
 *
 * @mcp read
 */
export const getSupplierContacts = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: tableReadGate("supplierContact"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierContacts(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * Get the documents raised under a supplier interaction.
 *
 * @remarks
 * The RFQ, supplier quotes, purchase orders and purchase invoices that share
 * one supplier interaction. Null when `opportunityId` is null.
 *
 * @param opportunityId - The supplier interaction's id
 *   (`supplierInteractionId` on the document); null answers null.
 * @mcp read
 */
export const getSupplierInteraction = defineServiceFn({
  input: z.looseObject({ opportunityId: z.string().nullable() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierInteraction(
        ctx.asCaller.supabase,
        input.opportunityId
      )
    );
  }
});

/**
 * List the files on a supplier interaction.
 *
 * @remarks
 * The files on the Files tab of a purchase order, supplier quote or RFQ. An
 * empty list when the files cannot be read.
 *
 * @param interactionId - The supplier interaction's id
 *   (`supplierInteractionId` on the document).
 * @mcp read
 */
export const getSupplierInteractionDocuments = defineServiceFn({
  input: z.looseObject({ interactionId: z.string() }),
  // Read for an invoice too: a cross-module reader.
  permission: Permissions.some(
    Permissions.Purchasing.PurchaseOrders.View,
    Permissions.Invoicing.PurchaseInvoices.View
  ),
  async run(ctx, input) {
    return await service.getSupplierInteractionDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.interactionId
    );
  }
});

/**
 * List the files on a line of a supplier interaction.
 *
 * @remarks
 * The files on the Files tab of one purchase order, supplier quote or RFQ
 * line. An empty list when the files cannot be read.
 *
 * @param lineId - The document line's id.
 * @mcp read
 */
export const getSupplierInteractionLineDocuments = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return await service.getSupplierInteractionLineDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.lineId
    );
  }
});

/**
 * List a supplier's locations.
 *
 * @remarks
 * Each with its address and country.
 *
 * @mcp read
 */
export const getSupplierLocations = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: tableReadGate("supplierLocation"),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierLocations(
        ctx.asCaller.supabase,
        input.supplierId
      )
    );
  }
});

/**
 * Get one supplier location with its address.
 *
 * @param supplierContactId - The supplier location's id (not a contact id).
 * @mcp read
 */
export const getSupplierLocation = defineServiceFn({
  input: z.looseObject({ supplierContactId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierLocation(
        ctx.asCaller.supabase,
        input.supplierContactId
      )
    );
  }
});

/**
 * Get a supplier's payment settings.
 *
 * @remarks
 * The payment term and the invoice-to supplier, contact and location.
 *
 * @mcp read
 */
export const getSupplierPayment = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierPayment(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * List the suppliers that offer a process.
 *
 * @remarks
 * Rows of the supplier processes view for `processId`.
 *
 * @mcp read
 */
export const getSupplierProcessesByProcess = defineServiceFn({
  input: z.looseObject({ processId: z.string() }),
  permission: Permissions.Resources.Processes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierProcessesByProcess(
        ctx.asCaller.supabase,
        input.processId
      )
    );
  }
});

/**
 * List the processes a supplier offers.
 *
 * @remarks
 * Rows of the supplier processes view for `supplierId`.
 *
 * @mcp read
 */
export const getSupplierProcessesBySupplier = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierProcessesBySupplier(
        ctx.asCaller.supabase,
        input.supplierId
      )
    );
  }
});

/**
 * Get a supplier quote by id.
 *
 * @remarks
 * The supplier quotes view row.
 *
 * @mcp read
 */
export const getSupplierQuote = defineServiceFn({
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId
      )
    );
  }
});

/**
 * Get the supplier quote behind a share link.
 *
 * @remarks
 * `externalLinkId` is the id in the quote's share link.
 *
 * @mcp read
 */
export const getSupplierQuoteByExternalLinkId = defineServiceFn({
  input: z.looseObject({ externalLinkId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteByExternalLinkId(
        ctx.asCaller.supabase,
        input.externalLinkId
      )
    );
  }
});

/**
 * List supplier quotes, newest number first.
 *
 * @remarks
 * `search` matches the quote or any of its lines (every word must occur).
 *
 * @mcp read
 */
export const getSupplierQuotes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSupplierQuotes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one supplier quote line.
 *
 * @remarks
 * By `supplierQuoteLineId`.
 *
 * @mcp read
 */
export const getSupplierQuoteLine = defineServiceFn({
  input: z.looseObject({ supplierQuoteLineId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLine(
        ctx.asCaller.supabase,
        input.supplierQuoteLineId
      )
    );
  }
});

/**
 * List a supplier quote's lines.
 *
 * @remarks
 * In line order.
 *
 * @mcp read
 */
export const getSupplierQuoteLines = defineServiceFn({
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLines(
        ctx.asCaller.supabase,
        input.supplierQuoteId
      )
    );
  }
});

/**
 * List the prices quoted for one supplier quote line.
 *
 * @remarks
 * One row per quantity the supplier priced.
 *
 * @mcp read
 */
export const getSupplierQuoteLinePrices = defineServiceFn({
  input: z.looseObject({ supplierQuoteLineId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLinePrices(
        ctx.asCaller.supabase,
        input.supplierQuoteLineId
      )
    );
  }
});

/**
 * List the prices quoted for every line of a supplier quote.
 *
 * @remarks
 * Ordered by line.
 *
 * @mcp read
 */
export const getSupplierQuoteLinePricesByQuoteId = defineServiceFn({
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLinePricesByQuoteId(
        ctx.asCaller.supabase,
        input.supplierQuoteId
      )
    );
  }
});

/**
 * Get a supplier's shipping settings.
 *
 * @remarks
 * The shipping supplier, contact and location, shipping method, incoterm and
 * incoterm location.
 *
 * @mcp read
 */
export const getSupplierShipping = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierShipping(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * Get the contacts printed for suppliers on reports.
 *
 * @remarks
 * For each id in `supplierIds`, three lists: the purchasing contacts, the
 * payment (invoice) contacts and locations, and the shipping contacts and
 * locations.
 *
 * @mcp read
 */
export const getSupplierReportContacts = defineServiceFn({
  input: z.looseObject({ supplierIds: z.array(z.string()) }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.getSupplierReportContacts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.supplierIds).build()
      ))
    );
  }
});

/**
 * List suppliers by name.
 *
 * @remarks
 * `search` matches the supplier name, `type` is a supplier type id, and
 * `status` is Active, Inactive, Pending or Rejected.
 *
 * @mcp read
 */
export const getSuppliers = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    type: z.string().nullable().optional(),
    status: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSuppliers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every supplier's id and name.
 *
 * @remarks
 * Not paged. Sorted by name.
 *
 * @mcp read
 */
export const getSuppliersList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: tableReadGate("supplier"),
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSuppliersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Get a supplier type by id.
 *
 * @mcp read
 */
export const getSupplierType = defineServiceFn({
  input: z.looseObject({ supplierTypeId: z.string() }),
  permission: Permissions.Purchasing.Types.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierType(ctx.asCaller.supabase, input.supplierTypeId)
    );
  }
});

/**
 * List supplier types by name.
 *
 * @remarks
 * `search` matches the type name.
 *
 * @mcp read
 */
export const getSupplierTypes = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSupplierTypes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every supplier type's id and name.
 *
 * @remarks
 * Not paged. Sorted by name.
 *
 * @mcp read
 */
export const getSupplierTypesList = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  permission: Permissions.Purchasing.Types.View,
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSupplierTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Add a contact to a supplier.
 *
 * @remarks
 * Creates the contact and its link to the supplier in one transaction;
 * `supplierLocationId` puts it at one of the supplier's locations. Refused
 * when the contact has neither a name nor an email, when the company requires
 * an email and none is given, or when the supplier or location is not found.
 *
 * @mcp
 */
export const insertSupplierContact = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    contact: z.looseObject({
      id: z.string().optional(),
      contactId: z.string().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      title: z.string().optional(),
      // Blank means no email: stored as NULL, never ''.
      email: z
        .string()
        .trim()
        .transform((v) => v || null)
        .optional(),
      mobilePhone: z.string().optional(),
      homePhone: z.string().optional(),
      workPhone: z.string().optional(),
      notes: z.string().optional(),
      supplierLocationId: z.string().optional()
    }),
    supplierLocationId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierContact(
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Add a location to a supplier.
 *
 * @remarks
 * Creates the address, then the location `name` on it. The two writes are
 * separate: when the location cannot be saved, the address stays.
 *
 * @mcp
 */
export const insertSupplierLocation = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    name: z.string(),
    address: z.looseObject({
      addressLine1: z.string().optional(),
      addressLine2: z.string().optional(),
      city: z.string().optional(),
      stateProvince: z.string().optional(),
      postalCode: z.string().optional(),
      countryCode: z.string().optional()
    }),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Set a purchase order's exchange rate.
 *
 * @remarks
 * Refused in Needs Approval, Completed and Closed. A rate that takes a
 * released order above its approved amount sends it back to Needs Approval.
 *
 * @param id - The purchase order's id.
 * @mcp
 */
export const updatePurchaseOrderExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return service.amendPurchaseOrder(ctx, input.id, async () =>
      unwrap(
        ctx,
        await service.updatePurchaseOrderExchangeRate(
          ctx.asCaller.supabase,
          payload(ctx, input).forUpdate()
        )
      )
    );
  }
});

/**
 * Mark or unmark a purchase order as one of the caller's favorites.
 *
 * @remarks
 * Changes only the caller's own favorites list; the record is unchanged.
 *
 * @mcp
 */
export const updatePurchaseOrderFavorite = defineServiceFn({
  input: z.looseObject({ id: z.string(), favorite: z.boolean() }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchaseOrderFavorite(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build()
      )
    );
  }
});

/**
 * Change a supplier contact's details.
 *
 * @remarks
 * A field left out keeps its value; null clears it. Refused when the
 * contact would have neither a name nor an email, or no email while the
 * company requires one, or when the location is not one of the supplier's.
 *
 * @param contactId - The contact's id (not the supplier contact's).
 * @param supplierContactId - The supplier contact to change, for a contact
 *   linked to several suppliers. Left out, a location is saved for its own
 *   supplier, and custom fields without a location for every one.
 * @mcp
 */
export const updateSupplierContact = defineServiceFn({
  input: z.looseObject({
    contactId: z.string(),
    supplierContactId: z.string().optional(),
    contact: z.looseObject({
      id: z.string().optional(),
      contactId: z.string().optional(),
      firstName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
      title: z.string().nullable().optional(),
      // Blank means no email: stored as NULL, never ''.
      email: z
        .string()
        .trim()
        .transform((v) => v || null)
        .nullable()
        .optional(),
      mobilePhone: z.string().nullable().optional(),
      homePhone: z.string().nullable().optional(),
      workPhone: z.string().nullable().optional(),
      notes: z.string().nullable().optional(),
      supplierLocationId: z.string().optional()
    }),
    supplierLocationId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const settled = await ctx.transaction((tx) =>
      service.updateSupplierContact(tx.asSystem.pg, companyId, {
        contactId: input.contactId,
        supplierContactId: input.supplierContactId,
        contact: input.contact,
        supplierLocationId: input.supplierLocationId,
        customFields: input.customFields
      })
    );
    if (settled.isErr()) return settled.error;
    return (
      settled.value ??
      new NotFoundError({
        message: "No supplier contact has this contact id"
      })
    );
  }
});

/**
 * Change a supplier location's address.
 *
 * @remarks
 * Writes the location's `name` and its address fields.
 *
 * @param addressId - The id of the location's address (not the supplier
 *   location's).
 * @mcp
 */
export const updateSupplierLocation = defineServiceFn({
  input: z.looseObject({
    addressId: z.string(),
    name: z.string(),
    address: z.looseObject({
      addressLine1: z.string().nullable().optional(),
      addressLine2: z.string().nullable().optional(),
      city: z.string().nullable().optional(),
      stateProvince: z.string().nullable().optional(),
      countryCode: z.string().nullable().optional(),
      postalCode: z.string().nullable().optional()
    }),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const settled = await ctx.transaction((tx) =>
      service.updateSupplierLocation(tx.asSystem.pg, companyId, {
        addressId: input.addressId,
        name: input.name,
        address: input.address,
        customFields: input.customFields
      })
    );
    if (settled.isErr()) return settled.error;
    return (
      settled.value ??
      new NotFoundError({
        message: "No supplier location has this address id"
      })
    );
  }
});

/**
 * Change a supplier's payment settings.
 *
 * @remarks
 * Sets the invoice-to supplier, contact and location and the payment term of
 * `supplierId`.
 *
 * @mcp
 */
export const updateSupplierPayment = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().min(1),
    invoiceSupplierId: z.string().nullable().optional(),
    invoiceSupplierLocationId: z.string().nullable().optional(),
    invoiceSupplierContactId: z.string().nullable().optional(),
    paymentTermId: z.string().nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierPayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set a supplier quote's exchange rate.
 *
 * @remarks
 * Also stamps when the rate was set. Fails when no quote matches `id`.
 *
 * @param id - The supplier quote's id.
 * @mcp
 */
export const updateSupplierQuoteExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuoteExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set a supplier quote's status.
 *
 * @remarks
 * `assignee` accepts only null, which clears the quote's assignee. Fails when
 * no quote matches `id`.
 *
 * @param id - The supplier quote's id.
 * @mcp
 */
export const updateSupplierQuoteStatus = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    status: z.enum(["Draft", "Active", "Expired", "Declined", "Cancelled"]),
    assignee: z.null().optional()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuoteStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change a supplier's shipping settings.
 *
 * @remarks
 * Sets the shipping supplier, contact and location, shipping method, incoterm
 * and incoterm location of `supplierId`.
 *
 * @mcp
 */
export const updateSupplierShipping = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().min(1),
    shippingSupplierId: z.string().nullable().optional(),
    shippingSupplierLocationId: z.string().nullable().optional(),
    shippingSupplierContactId: z.string().nullable().optional(),
    shippingMethodId: z.string().nullable().optional(),
    incoterm: z
      .enum([
        "EXW",
        "FCA",
        "FAS",
        "FOB",
        "CPT",
        "CIP",
        "CFR",
        "CIF",
        "DAP",
        "DPU",
        "DDP"
      ])
      .nullable()
      .optional(),
    incotermLocation: z.string().nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierShipping(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Get a supplier's tax settings.
 *
 * @remarks
 * Tax and VAT numbers, EORI, exemption and default tax code. Null when the
 * supplier has none.
 *
 * @mcp read
 */
export const getSupplierTax = defineServiceFn({
  input: z.looseObject({ supplierId: z.string() }),
  permission: Permissions.Purchasing.Suppliers.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierTax(ctx.asCaller.supabase, input.supplierId)
    );
  }
});

/**
 * Change a supplier's tax settings.
 *
 * @remarks
 * Sets the tax and VAT numbers, EORI, exemption flag, reason and certificate,
 * and default tax code of `supplierId`.
 *
 * @mcp
 */
export const updateSupplierTax = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().min(1),
    taxId: z.string().nullable().optional(),
    vatNumber: z.string().nullable().optional(),
    eori: z.string().nullable().optional(),
    taxExempt: z.boolean().optional(),
    taxExemptionReason: z
      .enum([
        "Resale",
        "Government",
        "Nonprofit",
        "Agriculture",
        "Industrial",
        "Export",
        "Medical",
        "Educational",
        "Religious",
        "Other"
      ])
      .nullable()
      .optional(),
    taxExemptionCertificateNumber: z.string().nullable().optional(),
    taxExemptionCertificatePath: z.string().nullable().optional(),
    taxCodeId: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierTax(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Assign a tax code to suppliers
 *
 * @remarks
 * Sets the tax code (`supplierTax.taxCodeId`) of each supplier to one active
 * tax code of the company. New purchase lines for these suppliers default to
 * it.
 *
 * @param ids - The suppliers to update.
 * @param taxCodeId - An active tax code of the company.
 *
 * @mcp
 */
export const assignSupplierTaxCode = defineServiceFn({
  input: z.object({
    ids: z.array(z.string()),
    taxCodeId: z.string().min(1, { message: "Select a tax code" })
  }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, { ids, taxCodeId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const [taxCode, suppliers] = await Promise.all([
      client
        .from("taxCode")
        .select("id")
        .eq("id", taxCodeId)
        .eq("companyId", companyId)
        .eq("active", true)
        .maybeSingle(),
      client
        .from("supplier")
        .select("id")
        .in("id", ids)
        .eq("companyId", companyId)
    ]);
    if (taxCode.error) {
      return new InternalError({
        message: taxCode.error.message,
        cause: taxCode.error
      });
    }
    if (!taxCode.data)
      return new NotFoundError({ message: "Tax code not found" });
    if (suppliers.error) {
      return new InternalError({
        message: suppliers.error.message,
        cause: suppliers.error
      });
    }
    const supplierIds = suppliers.data.map((supplier) => supplier.id);
    if (supplierIds.length === 0) {
      return new NotFoundError({ message: "No suppliers found" });
    }

    const upsert = await service.upsertSupplierTaxCodes(ctx.asSystem.supabase, {
      supplierIds,
      taxCodeId: taxCode.data.id,
      companyId,
      userId: ctx.auditUserId
    });
    if (upsert.error) {
      return new InternalError({
        message: upsert.error.message,
        cause: upsert.error
      });
    }
    return { ids: supplierIds };
  }
});

/**
 * Create a purchase order for a supplier.
 *
 * @remarks
 * Only `supplierId` is required. The number comes from the `purchaseOrder`
 * sequence unless `purchaseOrderId` is sent. The order takes the supplier's
 * payment and shipping settings; its delivery location is `locationId`, else
 * the caller's own location. A `currencyCode` takes its current rate (refused
 * when there is none).
 *
 * A supplier contact or location that is not sent is filled from the
 * supplier's defaults (send null to leave it empty): its purchasing contact,
 * and its shipping location when that is one of the supplier's own, else its
 * only location.
 *
 * The order starts as Draft (or Planned): finalize it to release it, through
 * approval when a rule applies.
 *
 * @mcp
 */
export const insertPurchaseOrder = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    purchaseOrderId: z.string().optional(),
    purchaseOrderType: z
      .enum(["Purchase", "Return", "Outside Processing"])
      .optional(),
    locationId: z.string().optional(),
    // A new order starts unreleased: finalize and approval release it.
    status: z.enum(["Draft", "Planned"]).optional(),
    currencyCode: z.string().optional(),
    orderDate: z.string().optional(),
    supplierContactId: z.string().nullable().optional(),
    supplierLocationId: z.string().nullable().optional(),
    supplierQuoteId: z.string().optional(),
    receiptRequestedDate: z.string().optional(),
    supplierReference: z.string().optional(),
    notes: optionalTiptapDoc,
    externalNotes: optionalTiptapDoc.describe(purchaseOrderExternalNotesNote),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertPurchaseOrder(ctx.asCaller.supabase, {
        ...payload(ctx, input).withGroup().forUpsert(),
        // A contact or location the caller leaves out takes the supplier's.
        defaultSupplierParty: true
      })
    );
  }
});

/**
 * Update a purchase order's header.
 *
 * @remarks
 * The supplier, its contact and location, the supplier reference, the type,
 * the order date, the currency (its exchange rate is read again), internal
 * notes and custom fields. Refused in Needs Approval, Completed and Closed,
 * and a new supplier or currency is refused on a released order. The status
 * changes only through finalize, approval, reopen and close.
 *
 * @mcp
 */
export const updatePurchaseOrder = defineServiceFn({
  input: z.object({
    id: z.string(),
    currencyCode: z.string().optional(),
    orderDate: z.string().optional(),
    supplierId: z.string().optional(),
    supplierContactId: z.string().nullable().optional(),
    supplierLocationId: z.string().nullable().optional(),
    supplierReference: z.string().optional(),
    purchaseOrderType: z.enum(["Purchase", "Outside Processing"]).optional(),
    notes: z.string().nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, { customFields, ...input }) {
    // The header holds no amount, but a new currency reads a new rate; a
    // released order never changes its supplier or currency.
    return service.amendPurchaseOrder(
      ctx,
      input.id,
      async () =>
        unwrap(
          ctx,
          await service.updatePurchaseOrder(ctx.asCaller.supabase, {
            ...input,
            customFields: customFields as NonNullable<Json> | undefined,
            updatedBy: ctx.auditUserId
          })
        ),
      {
        supplierId: input.supplierId,
        currencyCode: input.currencyCode,
        settle: false
      }
    );
  }
});

/**
 * Change a purchase order's delivery details.
 *
 * @remarks
 * Always an update of the order `id`. Refused in Needs Approval, Completed and
 * Closed, and a new `receiptPromisedDate` is refused once the order is fully
 * received. A released order whose new shipping cost takes it above its
 * approved amount goes back to Needs Approval.
 *
 * @param id - The purchase order's id.
 * @mcp
 */
export const upsertPurchaseOrderDelivery = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    locationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    trackingNumber: z.string(),
    deliveryDate: z.string().optional(),
    receiptRequestedDate: z.string().optional(),
    receiptPromisedDate: z.string().optional(),
    dropShipment: z.boolean().optional(),
    customerId: z.string().optional(),
    customerLocationId: z.string().optional(),
    supplierShippingCost: z.number().optional(),
    notes: z.string().optional(),
    incoterm: z
      .enum([
        "EXW",
        "FCA",
        "FAS",
        "FOB",
        "CPT",
        "CIP",
        "CFR",
        "CIF",
        "DAP",
        "DPU",
        "DDP"
      ])
      .optional(),
    incotermLocation: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    // The same promised-date rule as updatePurchaseOrderDelivery.
    const promised = await service.purchaseOrderPromisedDateChangeRefusal(
      ctx,
      input.id,
      input.receiptPromisedDate
    );
    if (promised) return promised;
    return service.amendPurchaseOrder(ctx, input.id, async () =>
      unwrap(
        ctx,
        await service.upsertPurchaseOrderDelivery(
          ctx.asCaller.supabase,
          payload(ctx, input).forUpdate()
        )
      )
    );
  }
});

/**
 * Add a line to a purchase order.
 *
 * @remarks
 * Always creates a new line; a sent `id` is ignored. The line goes last, and a
 * date left out takes the order's requested or promised date. A line sent with
 * no `taxCodeId` takes the supplier's tax code at the order date; an empty
 * `taxCodeId` keeps the sent percent with no code. A sent code sets the rate
 * (its rate on the order date), and a Reverse Charge code refuses a supplier
 * tax amount. A non-taxable item carries no tax, whatever was sent.
 *
 * Refused in Needs Approval, Completed and Closed, and for an item a change
 * notice still holds. A line that takes a released order above its approved
 * amount sends the order back to Needs Approval.
 *
 * @mcp
 */
export const createPurchaseOrderLine = defineServiceFn({
  input: z.looseObject({
    purchaseOrderId: z.string().min(1),
    purchaseOrderLineType: z.enum([
      "Part",
      "Material",
      "Tool",
      "Consumable",
      "Service",
      "Fixture",
      "G/L Account",
      "Fixed Asset"
    ]),
    itemId: z.string().optional(),
    accountId: z.string().optional(),
    costCenterId: z.string().optional(),
    assetId: z.string().optional(),
    conversionFactor: z.number().optional(),
    description: z
      .string()
      .optional()
      .describe(purchaseOrderLineDescriptionNote),
    exchangeRate: z.number().optional(),
    inventoryUnitOfMeasureCode: z.string().optional(),
    jobId: z.string().optional(),
    jobOperationId: z.string().optional(),
    locationId: z.string().optional(),
    promisedDate: z.string().optional(),
    purchaseQuantity: z.number().optional(),
    purchaseUnitOfMeasureCode: z.string().optional(),
    requiredDate: z.string().optional(),
    storageUnitId: z.string().optional(),
    supplierPartId: z.string().optional(),
    partNumberDisplay: z
      .enum(PART_NUMBER_DISPLAYS)
      .describe(
        "Which part numbers the line prints. Omitted on a new line: the supplier's choice, else the company default."
      )
      .optional(),
    supplierShippingCost: z.number().optional(),
    supplierTaxAmount: z.number().optional(),
    supplierUnitPrice: z.number().optional(),
    taxPercent: z
      .number()
      .min(0)
      .max(1)
      .default(0)
      .describe(
        "Defaults to 0. A tax code, sent or taken from the supplier, sets the rate."
      ),
    taxCodeId: z
      .string()
      .optional()
      .describe(
        "Omit to take the supplier's tax code; an empty string keeps the sent percent with no code."
      ),
    customFields: customFieldValues.optional(),
    id: z.string().describe("Ignored: a new line is always created.").optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, { id: _id, ...fields }) {
    // Always a new line: an `id` would turn the write into an update of a
    // line on another order, past that order's own gate.
    const held = await service.unreleasedChangeOrderRefusal(ctx, fields.itemId);
    if (held) return held;
    const jobId = await service.lineOperationJob(ctx, fields);
    if (isServiceError(jobId)) return jobId;
    const input = jobId ? { ...fields, jobId } : fields;
    const client = ctx.asCaller.supabase;
    // A new line takes the tax the form would have opened with: the
    // supplier's code when none is sent, and none for a non-taxable item.
    const tax = await service.resolvePurchaseLineTax(client, {
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      document: "purchaseOrder",
      documentId: input.purchaseOrderId,
      lineId: null,
      sent: {
        itemId: input.itemId,
        unitPrice: input.supplierUnitPrice ?? 0,
        quantity: input.purchaseQuantity ?? 0,
        shippingCost: input.supplierShippingCost ?? 0,
        taxCodeId: input.taxCodeId,
        taxPercent: input.taxPercent,
        supplierTaxAmount: input.supplierTaxAmount
      }
    });
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    return service.amendPurchaseOrder(
      ctx,
      input.purchaseOrderId,
      async () =>
        unwrap(
          ctx,
          await service.upsertPurchaseOrderLine(
            client,
            payload(ctx, {
              ...input,
              supplierTaxAmount: input.supplierTaxAmount ?? 0,
              ...tax.data
            }).forCreate()
          )
        ),
      {
        restatesStatus: true,
        setsPartNumberDisplay: input.partNumberDisplay !== undefined
      }
    );
  }
});

/**
 * Change a purchase order line.
 *
 * @remarks
 * `id` is the line and `purchaseOrderId` must be its order. Refused in Needs
 * Approval, Completed and Closed. The quantity cannot go below what was
 * received or invoiced, and once a line has either, its type, item, asset,
 * purchase unit, conversion factor, job and operation are fixed. A changed
 * `requiredDate` or `promisedDate` follows the rules of
 * `updatePurchaseOrderLineDate`.
 *
 * A non-taxable item carries no tax, whatever was sent. A sent code (or the
 * stored one, when only a percent is sent) sets the rate; an empty `taxCodeId`
 * clears the code. A Reverse Charge code refuses a supplier tax amount.
 *
 * @mcp
 */
export const updatePurchaseOrderLine = defineServiceFn({
  input: z
    .looseObject({
      purchaseOrderId: z.string().min(1),
      purchaseOrderLineType: z.enum([
        "Part",
        "Material",
        "Tool",
        "Consumable",
        "Service",
        "Fixture",
        "G/L Account",
        "Fixed Asset"
      ]),
      itemId: z.string().optional(),
      accountId: z.string().optional(),
      costCenterId: z.string().optional(),
      assetId: z.string().optional(),
      conversionFactor: z.number().optional(),
      description: z
        .string()
        .optional()
        .describe(purchaseOrderLineDescriptionNote),
      exchangeRate: z.number().optional(),
      inventoryUnitOfMeasureCode: z.string().optional(),
      jobId: z.string().optional(),
      jobOperationId: z.string().optional(),
      locationId: z.string().optional(),
      promisedDate: z.string().optional(),
      purchaseQuantity: z.number().optional(),
      purchaseUnitOfMeasureCode: z.string().optional(),
      requiredDate: z.string().optional(),
      storageUnitId: z.string().optional(),
      supplierPartId: z.string().optional(),
      partNumberDisplay: z
        .enum(PART_NUMBER_DISPLAYS)
        .describe("Which part numbers the line prints. Omitted: unchanged.")
        .optional(),
      supplierShippingCost: z.number().optional(),
      supplierTaxAmount: z.number().optional(),
      supplierUnitPrice: z.number().optional(),
      taxPercent: z
        .number()
        .min(0)
        .max(1)
        .describe("Left out, the line keeps its value.")
        .optional(),
      taxCodeId: z.string().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The line to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, fields) {
    const jobId = fields.jobOperationId
      ? await service.lineOperationJob(ctx, fields)
      : null;
    if (isServiceError(jobId)) return jobId;
    const input = jobId ? { ...fields, jobId } : fields;
    const line = await service.getPurchaseOrderLineForAmendment(ctx, input.id);
    if (line.error) {
      return new InternalError({
        message: "Failed to read the purchase order line",
        cause: line.error
      });
    }
    if (!line.data || line.data.purchaseOrderId !== input.purchaseOrderId) {
      return new NotFoundError({ message: "Purchase order line not found" });
    }
    // A non-taxable item carries no tax, a code its rate, and a Reverse
    // Charge code no supplier tax. A field left out keeps its stored value.
    const tax = await service.resolvePurchaseLineTax(ctx.asCaller.supabase, {
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      document: "purchaseOrder",
      documentId: line.data.purchaseOrderId,
      lineId: input.id,
      sent: {
        itemId: input.itemId,
        unitPrice: input.supplierUnitPrice,
        quantity: input.purchaseQuantity,
        shippingCost: input.supplierShippingCost,
        taxCodeId: updatedTaxCodeId(input),
        taxPercent: input.taxPercent,
        supplierTaxAmount: input.supplierTaxAmount
      }
    });
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    if (input.itemId !== undefined && input.itemId !== line.data.itemId) {
      const held = await service.unreleasedChangeOrderRefusal(
        ctx,
        input.itemId
      );
      if (held) return held;
    }
    return service.amendPurchaseOrder(
      ctx,
      line.data.purchaseOrderId,
      async () =>
        unwrap(
          ctx,
          await service.upsertPurchaseOrderLine(ctx.asCaller.supabase, {
            ...payload(ctx, { ...input, ...tax.data }).forUpdate(),
            companyId: ctx.company.id
          })
        ),
      {
        line: {
          ...line.data,
          purchaseQuantity: input.purchaseQuantity,
          edit: {
            purchaseOrderLineType: input.purchaseOrderLineType,
            itemId: input.itemId,
            assetId: input.assetId,
            purchaseUnitOfMeasureCode: input.purchaseUnitOfMeasureCode,
            conversionFactor: input.conversionFactor,
            // A field the edit sends empty is written as null.
            ...("jobId" in input ? { jobId: input.jobId ?? null } : {}),
            ...("jobOperationId" in input
              ? { jobOperationId: input.jobOperationId ?? null }
              : {})
          },
          dates: {
            requiredDate: input.requiredDate,
            promisedDate: input.promisedDate
          }
        },
        restatesStatus: true,
        setsPartNumberDisplay:
          input.partNumberDisplay !== undefined &&
          input.partNumberDisplay !== line.data.partNumberDisplay
      }
    );
  }
});

/**
 * Reorder a purchase order's lines.
 *
 * @remarks
 * Sets the `sortOrder` of each line in `updates` (`id` and `sortOrder`), for
 * lines of `purchaseOrderId` only. Does not check the order's status.
 *
 * @mcp
 */
export const updatePurchaseOrderLineOrder = defineServiceFn({
  input: z.looseObject({
    purchaseOrderId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return await service.updatePurchaseOrderLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.purchaseOrderId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Preview Reprice of outside processing lines
 *
 * @remarks
 * What Reprice would write on a purchase order: its outside processing lines
 * priced together for each process, so the order pays one minimum for each
 * process. Each line's share follows its base amount (quantity times the job
 * operation's unit cost). Prices are in the order's currency.
 *
 * @mcp
 */
export const getOutsideProcessingRepricing = defineServiceFn({
  input: z.object({ purchaseOrderId: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, { purchaseOrderId }) {
    const repricing = await service.readOutsideProcessingRepricing(
      ctx.asSystem.pg,
      ctx.company.id,
      purchaseOrderId
    );
    if (!repricing)
      return new NotFoundError({ message: "Purchase order not found" });
    return repricing;
  }
});

/**
 * Reprice outside processing lines
 *
 * @remarks
 * Writes the prices `getOutsideProcessingRepricing` showed on a Draft or
 * Planned purchase order. Send every outside processing line with the new
 * unit price the preview gave it. When a job operation's cost changed since
 * the preview, the prices differ and nothing is written. A line with a tax
 * code or a tax percent gets its tax amount restated from the new price;
 * other lines keep theirs. Every line takes the order's exchange rate. An
 * order with no currency is in the company's.
 *
 * @mcp
 * @param lines - Each outside processing line's id, and as `supplierUnitPrice` the `newUnitPrice` the preview gave it.
 */
export const repriceOutsideProcessingLines = defineServiceFn({
  input: z.object({
    purchaseOrderId: z.string().min(1),
    lines: z
      .array(
        z.object({
          id: z.string().min(1),
          supplierUnitPrice: z.number().finite().min(0)
        })
      )
      .min(1)
      .refine(
        (lines) => new Set(lines.map((line) => line.id)).size === lines.length,
        { message: "Each line is sent once" }
      )
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return service.repriceOutsideProcessingLines(ctx, input);
  }
});

/**
 * List orders that can take outside processing lines
 *
 * @remarks
 * The supplier's other Draft or Planned Outside Processing purchase orders in
 * the same currency (`orders`): the orders `movePurchaseOrderLines` can move
 * this order's outside processing lines to. Also each of those lines with its
 * job (`lines`), so lines of several jobs for one part can be told apart.
 *
 * @mcp
 */
export const getOutsideProcessingMoveTargets = defineServiceFn({
  input: z.object({ purchaseOrderId: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, { purchaseOrderId }) {
    const targets = await service.getOutsideProcessingMoveTargets(
      ctx.asSystem.pg,
      ctx.company.id,
      purchaseOrderId
    );
    if (!targets)
      return new NotFoundError({ message: "Purchase order not found" });
    return targets;
  }
});

/**
 * Move outside processing lines to another purchase order
 *
 * @remarks
 * Moves outside processing lines from a Draft or Planned purchase order to
 * another one of the same supplier and currency, or to a new Draft order
 * when no target is sent. Each line keeps its job, price and tax: run
 * `repriceOutsideProcessingLines` on the target to share the minimum. If a
 * shipment, receipt, invoice, non-conformance or return names any of the
 * lines, nothing moves. An order with no currency is in the company's.
 * An order emptied by the move keeps its status, Draft or Planned.
 *
 * @mcp
 * @param targetPurchaseOrderId - The order the lines go to. Omit it to create a new Draft order.
 */
export const movePurchaseOrderLines = defineServiceFn({
  input: z.object({
    purchaseOrderId: z.string().min(1),
    lineIds: z
      .array(z.string().min(1))
      .min(1)
      .transform((ids) => [...new Set(ids)]),
    targetPurchaseOrderId: z.string().min(1).optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return service.movePurchaseOrderLines(ctx, input);
  }
});

/**
 * Stop or resume receiving a purchase order line.
 *
 * @remarks
 * For a line whose remaining quantity will never arrive. Only on a released
 * order (To Receive, To Receive and Invoice, To Invoice, Completed): the
 * header status is recomputed from the line flags, so on an unreleased order
 * this would stand in for approval.
 *
 * @param intent - `close` stops receiving the line's remainder; `reopen`
 *   resumes it.
 * @mcp
 */
export const shortClosePurchaseOrderLine = defineServiceFn({
  input: z.object({
    lineId: z.string(),
    purchaseOrderId: z.string(),
    intent: z.enum(purchaseOrderLineReceivingIntents)
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, { lineId, purchaseOrderId, intent }) {
    const result = await service.shortClosePurchaseOrderLine(ctx.asSystem.pg, {
      lineId,
      purchaseOrderId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      intent
    });
    if (!result.found) {
      return new NotFoundError({ message: "Purchase order line not found" });
    }
    if (result.refusal !== null)
      return new RuleError({ message: result.refusal });
    // A close after a partial receipt is the most that will come in.
    await service.raisePurchaseRequisitionsReceived(
      ctx,
      result.requisitionsReceived
    );
    return { purchaseOrderId, lineId, status: result.status };
  }
});

/**
 * Change a purchase order's payment details.
 *
 * @remarks
 * Always an update of the order `id`: sets the invoice-to supplier, contact
 * and location and the payment term. Refused in Needs Approval, Completed and
 * Closed.
 *
 * @param id - The purchase order's id.
 * @mcp
 */
export const upsertPurchaseOrderPayment = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    invoiceSupplierId: z.string().optional(),
    invoiceSupplierLocationId: z.string().optional(),
    invoiceSupplierContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.PurchaseOrders.Edit,
  async run(ctx, input) {
    return service.amendPurchaseOrder(
      ctx,
      input.id,
      async () =>
        unwrap(
          ctx,
          await service.upsertPurchaseOrderPayment(
            ctx.asCaller.supabase,
            payload(ctx, input).forUpdate()
          )
        ),
      { settle: false }
    );
  }
});

/**
 * Create a supplier.
 *
 * @remarks
 * Only `name` is required. Returns the new supplier's id, name, website,
 * status and readable id.
 *
 * @mcp
 */
export const createSupplier = defineServiceFn({
  input: z.looseObject({
    readableId: z.string().optional(),
    name: z.string().min(1),
    supplierStatus: z
      .enum(["Active", "Inactive", "Pending", "Rejected"])
      .nullable()
      .optional(),
    supplierStageId: z.string().optional(),
    supplierTypeId: z.string().optional(),
    accountManagerId: z.string().optional(),
    currencyCode: z.string().optional(),
    purchasingContactId: z.string().optional(),
    website: z.string().optional(),
    partNumberDisplay: z
      .enum(PART_NUMBER_DISPLAYS)
      .describe(
        "Which part numbers this supplier's new purchase order lines print. Null uses the company default."
      )
      .nullable()
      .optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Becomes the new supplier's id when sent; left out, one is generated."
      )
      .optional()
  }),
  permission: Permissions.Purchasing.Suppliers.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplier(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a supplier.
 *
 * @remarks
 * `id` and `name` are required; send the current name to keep it.
 *
 * @mcp
 */
export const updateSupplier = defineServiceFn({
  input: z
    .looseObject({
      readableId: z.string().optional(),
      name: z.string().min(1),
      supplierStatus: z
        .enum(["Active", "Inactive", "Pending", "Rejected"])
        .nullable()
        .optional(),
      supplierStageId: z.string().nullable().optional(),
      supplierTypeId: z.string().nullable().optional(),
      accountManagerId: z.string().nullable().optional(),
      currencyCode: z.string().nullable().optional(),
      purchasingContactId: z.string().nullable().optional(),
      website: z.string().nullable().optional(),
      partNumberDisplay: z
        .enum(PART_NUMBER_DISPLAYS)
        .describe(
          "Which part numbers this supplier's new purchase order lines print. Null clears the supplier's choice, so the company default applies."
        )
        .nullable()
        .optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The supplier to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Purchasing.Suppliers.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplier(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a process to a supplier.
 *
 * @remarks
 * Records the supplier's `minimumCost` and `leadTime` for the process.
 *
 * @mcp
 */
export const createSupplierProcess = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().min(1),
    processId: z.string().min(1),
    minimumCost: z.number().min(0),
    leadTime: z.number().min(0),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Becomes the new record's id when sent; left out, one is generated."
      )
      .optional()
  }),
  permission: Permissions.Resources.Processes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierProcess(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a supplier's process entry.
 *
 * @remarks
 * Changes the `minimumCost` and `leadTime` of the supplier process `id`.
 *
 * @mcp
 */
export const updateSupplierProcess = defineServiceFn({
  input: z
    .looseObject({
      supplierId: z.string().min(1),
      processId: z.string().min(1),
      minimumCost: z.number().min(0),
      leadTime: z.number().min(0),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The supplier process to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Resources.Processes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierProcess(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Create a supplier quote for a supplier.
 *
 * @remarks
 * Only `supplierId` is required. The number comes from the `supplierQuote`
 * sequence unless `supplierQuoteId` is sent. A supplier interaction and a
 * share link are created with the quote, and a `currencyCode` takes its
 * current rate (refused when there is none). The quote starts Draft unless
 * `status` is sent.
 *
 * @mcp
 */
export const insertSupplierQuote = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    supplierQuoteId: z.string().optional(),
    locationId: z.string().optional(),
    status: z
      .enum(["Draft", "Active", "Expired", "Declined", "Cancelled"])
      .optional(),
    currencyCode: z.string().optional(),
    expirationDate: z.string().optional(),
    supplierContactId: z.string().optional(),
    supplierLocationId: z.string().optional(),
    notes: z.string().optional(),
    customFields: customFieldValues.optional(),
    quotedDate: z.string().optional(),
    supplierReference: z.string().optional(),
    supplierQuoteType: z.enum(["Purchase", "Outside Processing"]).optional()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert()
      )
    );
  }
});

/**
 * Change a supplier quote's header.
 *
 * @remarks
 * A new `currencyCode` takes that currency's current rate (refused when there
 * is none). `notes` is the internal notes. A null `expirationDate`,
 * `supplierContactId`, `supplierLocationId` or `notes` clears it.
 *
 * @param id - The supplier quote's id.
 * @mcp
 */
export const updateSupplierQuote = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    status: z
      .enum(["Draft", "Active", "Expired", "Declined", "Cancelled"])
      .optional(),
    currencyCode: z.string().optional(),
    expirationDate: z.string().nullable().optional(),
    supplierContactId: z.string().nullable().optional(),
    supplierLocationId: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Add a line to a supplier quote.
 *
 * @remarks
 * The line goes last. `quantity` lists the quantities to price.
 *
 * @mcp
 */
export const createSupplierQuoteLine = defineServiceFn({
  input: z.looseObject({
    supplierQuoteId: z.string(),
    supplierQuoteLineType: z.enum([
      "Part",
      "Material",
      "Tool",
      "Consumable",
      "Service",
      "G/L Account"
    ]),
    itemId: z.string().optional(),
    accountId: z.string().optional(),
    costCenterId: z.string().optional(),
    description: z
      .string()
      .optional()
      .describe(supplierQuoteLineDescriptionNote),
    supplierPartId: z.string().optional(),
    inventoryUnitOfMeasureCode: z.string().optional(),
    purchaseUnitOfMeasureCode: z.string().optional(),
    conversionFactor: z.number().optional(),
    requiredDate: z.string().optional(),
    quantity: z.array(z.number().min(0.00001)),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Create,
  async run(ctx, input) {
    // A create only creates: a sent `id` is dropped, not written.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.insertSupplierQuoteLine(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change a supplier quote line.
 *
 * @remarks
 * `id` is the line to change.
 *
 * @mcp
 */
export const updateSupplierQuoteLine = defineServiceFn({
  input: z
    .looseObject({
      supplierQuoteId: z.string(),
      supplierQuoteLineType: z.enum([
        "Part",
        "Material",
        "Tool",
        "Consumable",
        "Service",
        "G/L Account"
      ]),
      itemId: z.string().optional(),
      accountId: z.string().optional(),
      costCenterId: z.string().optional(),
      description: z
        .string()
        .optional()
        .describe(supplierQuoteLineDescriptionNote),
      supplierPartId: z.string().optional(),
      inventoryUnitOfMeasureCode: z.string().optional(),
      purchaseUnitOfMeasureCode: z.string().optional(),
      conversionFactor: z.number().optional(),
      requiredDate: z.string().optional(),
      quantity: z.array(z.number().min(0.00001)),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The line to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuoteLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Reorder a supplier quote's lines.
 *
 * @remarks
 * Sets the `sortOrder` of each line in `updates` (`id` and `sortOrder`), for
 * lines of `supplierQuoteId` only.
 *
 * @mcp
 */
export const updateSupplierQuoteLineOrder = defineServiceFn({
  input: z.looseObject({
    supplierQuoteId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Purchasing.SupplierQuotes.Edit,
  async run(ctx, input) {
    return await service.updateSupplierQuoteLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.supplierQuoteId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Create a supplier type.
 *
 * @mcp
 */
export const createSupplierType = defineServiceFn({
  input: z.looseObject({
    name: z.string().min(1),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Becomes the new record's id when sent; left out, one is generated."
      )
      .optional()
  }),
  permission: Permissions.Purchasing.Types.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate()
      )
    );
  }
});

/**
 * Change a supplier type.
 *
 * @remarks
 * Sets the `name` and custom fields of the type `id`.
 *
 * @mcp
 */
export const updateSupplierType = defineServiceFn({
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The supplier type to change.").optional()
    })
    .required({ id: true }),
  permission: Permissions.Purchasing.Types.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete an RFQ.
 *
 * @remarks
 * Deletes the RFQ by `purchasingRfqId`. Fails when nothing was deleted: the
 * record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deletePurchasingRFQ = defineServiceFn({
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchasingRFQ(
        ctx.asCaller.supabase,
        input.purchasingRfqId
      )
    );
  }
});

/**
 * Delete one line from an RFQ.
 *
 * @remarks
 * Fails when nothing was deleted: the record does not exist or is not the
 * caller's to delete.
 *
 * @mcp destructive
 */
export const deletePurchasingRFQLine = defineServiceFn({
  input: z.looseObject({ purchasingRfqLineId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchasingRFQLine(
        ctx.asCaller.supabase,
        input.purchasingRfqLineId
      )
    );
  }
});

/**
 * Get an RFQ by id.
 *
 * @remarks
 * The purchasing RFQs view row.
 *
 * @param id - The RFQ's id, not its readable number.
 * @mcp read
 */
export const getPurchasingRFQ = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQ(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List RFQs, newest number first.
 *
 * @remarks
 * `search` matches the RFQ or any of its lines (every word must occur).
 *
 * @mcp read
 */
export const getPurchasingRFQs = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchasingRFQs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get one RFQ line.
 *
 * @remarks
 * By `lineId`.
 *
 * @mcp read
 */
export const getPurchasingRFQLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQLine(ctx.asCaller.supabase, input.lineId)
    );
  }
});

/**
 * List an RFQ's lines.
 *
 * @remarks
 * In line order.
 *
 * @mcp read
 */
export const getPurchasingRFQLines = defineServiceFn({
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQLines(
        ctx.asCaller.supabase,
        input.purchasingRfqId
      )
    );
  }
});

/**
 * Create or change an RFQ.
 *
 * @remarks
 * With `id`, changes that RFQ. Without it, inserts one numbered `rfqId`: no
 * number is drawn from the sequence (`createPurchasingRfq` does that). Does
 * not touch the invited suppliers, and does not check whether the RFQ is
 * locked.
 *
 * @mcp
 */
export const upsertPurchasingRFQ = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    rfqId: z.string(),
    rfqDate: z.string(),
    expirationDate: z.string().optional(),
    locationId: z.string().optional(),
    employeeId: z.string().optional(),
    status: z.enum(["Draft", "Requested", "Closed"]).optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Add a line to an RFQ.
 *
 * @remarks
 * `quantity` lists the quantities to quote, and `order` is the line's
 * position.
 *
 * @mcp
 */
export const createPurchasingRFQLine = defineServiceFn({
  input: z.looseObject({
    purchasingRfqId: z.string(),
    itemId: z.string(),
    description: z.string().optional().describe(rfqLineDescriptionNote),
    quantity: z.array(z.number()),
    purchaseUnitOfMeasureCode: z.string(),
    inventoryUnitOfMeasureCode: z.string(),
    conversionFactor: z.number().optional(),
    order: z.number(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Rfqs.Create,
  async run(ctx, input) {
    // A create only creates: a sent `id` is dropped, not written.
    const { id: _id, ...fields } = input;
    return unwrap(
      ctx,
      await service.insertPurchasingRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, fields).forCreate()
      )
    );
  }
});

/**
 * Change an RFQ line.
 *
 * @remarks
 * `id` is the line to change.
 *
 * @mcp
 */
export const updatePurchasingRFQLine = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    purchasingRfqId: z.string(),
    itemId: z.string(),
    description: z.string().optional().describe(rfqLineDescriptionNote),
    quantity: z.array(z.number()),
    purchaseUnitOfMeasureCode: z.string(),
    inventoryUnitOfMeasureCode: z.string(),
    conversionFactor: z.number().optional(),
    order: z.number(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchasingRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Reorder an RFQ's lines.
 *
 * @remarks
 * Sets the `sortOrder` of each line in `updates` (`id` and `sortOrder`), for
 * lines of `purchasingRfqId` only.
 *
 * @mcp
 */
export const updatePurchasingRFQLineOrder = defineServiceFn({
  input: z.looseObject({
    purchasingRfqId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Purchasing.Rfqs.Edit,
  async run(ctx, input) {
    return await service.updatePurchasingRFQLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.purchasingRfqId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Replace the suppliers invited to an RFQ.
 *
 * @remarks
 * Deletes all the RFQ's invited suppliers, then inserts `supplierIds`; an
 * empty list leaves it with none. The two writes are separate: when the insert
 * fails, the RFQ is left without suppliers. Does not check whether the RFQ is
 * locked.
 *
 * @mcp destructive
 */
export const upsertPurchasingRFQSuppliers = defineServiceFn({
  input: z.looseObject({
    purchasingRfqId: z.string(),
    supplierIds: z.array(z.string())
  }),
  permission: Permissions.Purchasing.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQSuppliers(
        ctx.asCaller.supabase,
        input.purchasingRfqId,
        payload(ctx, input.supplierIds).forUpsert(),
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Set an RFQ's status and assignee.
 *
 * @remarks
 * Only sets `status` (Draft, Requested or Closed) and, when sent, `assignee`.
 * Refused when the current status does not allow the move. It does not send
 * the RFQ, create supplier quotes or cancel them:
 * `finalizePurchasingRfqAndNotify` sends and `cancelPurchasingRfq` cancels.
 *
 * @param id - The RFQ's id.
 * @mcp
 */
export const updatePurchasingRFQStatus = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    status: z.enum(["Draft", "Requested", "Closed"]),
    assignee: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Rfqs.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchasingRFQStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * List the supplier quotes raised from an RFQ.
 *
 * @remarks
 * Each with its supplier.
 *
 * @mcp read
 */
export const getLinkedSupplierQuotes = defineServiceFn({
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLinkedSupplierQuotes(
        ctx.asCaller.supabase,
        input.purchasingRfqId
      )
    );
  }
});

/**
 * List the other quotes raised from the same RFQ.
 *
 * @remarks
 * The supplier quotes that share an RFQ with `supplierQuoteId`, without that
 * quote. Empty when the quote came from no RFQ.
 *
 * @mcp read
 */
export const getSiblingQuotesForQuote = defineServiceFn({
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSiblingQuotesForQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId
      )
    );
  }
});

/**
 * Get an RFQ's supplier quotes to compare.
 *
 * @remarks
 * `quotes` holds every quote of the RFQ with its supplier; `lines` and
 * `prices` cover only the Active quotes.
 *
 * @mcp read
 */
export const getSupplierQuotesForComparison = defineServiceFn({
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: Permissions.Purchasing.SupplierQuotes.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuotesForComparison(
        ctx.asCaller.supabase,
        input.purchasingRfqId
      )
    );
  }
});

/**
 * List the suppliers invited to an RFQ.
 *
 * @remarks
 * Each with the supplier's id and name.
 *
 * @mcp read
 */
export const getPurchasingRFQSuppliersWithLinks = defineServiceFn({
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: Permissions.Purchasing.Rfqs.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQSuppliersWithLinks(
        ctx.asCaller.supabase,
        input.purchasingRfqId
      )
    );
  }
});

/**
 * List the default files for purchase order emails.
 *
 * @remarks
 * The default attachments stored for the company, for `supplierId` (when
 * given) and for each item in `itemIds`. Each file has its `source` (company,
 * supplier or item), `name`, `size` in KB and `path`.
 *
 * @mcp read
 */
export const getDefaultAttachmentsForPO = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string().nullable(),
    itemIds: z.array(z.string())
  }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, input) {
    return await service.getDefaultAttachmentsForPO(
      ctx.asCaller.supabase,
      payload(ctx, input).build()
    );
  }
});

/**
 * List purchase return orders, newest first.
 *
 * @remarks
 * `search` matches the return number and the supplier reference; `status` and
 * `supplierId` narrow the list.
 *
 * @mcp read
 */
export const getPurchaseReturnOrders = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchaseReturnOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a purchase return order by id.
 *
 * @remarks
 * The purchase return orders view row.
 *
 * @mcp read
 */
export const getPurchaseReturnOrder = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrder(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId
      )
    );
  }
});

/**
 * List a purchase return order's lines.
 *
 * @remarks
 * In line number order, each with its return reason and the item's name,
 * number, tracking type and thumbnail.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderLines = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLines(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get one purchase return order line.
 *
 * @remarks
 * By `lineId`.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId
      )
    );
  }
});

/**
 * List the batches and serials set on return lines.
 *
 * @remarks
 * For the lines in `lineIds`: each tracked entity with its readable id, status
 * and quantity.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderLineTrackedEntities = defineServiceFn({
  input: z.looseObject({ lineIds: z.array(z.string()) }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLineTrackedEntities(
        ctx.asCaller.supabase,
        payload(ctx, input.lineIds).build()
      )
    );
  }
});

/**
 * Create a purchase return order.
 *
 * @remarks
 * `supplierId` and `orderDate` are required. The number comes from the
 * `purchaseReturnOrder` sequence unless `purchaseReturnOrderId` is sent. The
 * currency is `currencyCode`, else the supplier's, else the company's base
 * currency, at its current rate (refused when there is none).
 *
 * @mcp
 */
export const insertPurchaseReturnOrder = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    purchaseReturnOrderId: z.string().optional(),
    orderDate: z.string(),
    supplierLocationId: z.string().optional(),
    supplierContactId: z.string().optional(),
    supplierReference: z.string().optional(),
    locationId: z.string().optional(),
    purchaseOrderId: z.string().optional(),
    currencyCode: z.string().optional(),
    expirationDate: z.string().optional(),
    assignee: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Returns.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertPurchaseReturnOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert()
      )
    );
  }
});

/**
 * Delete a purchase return order.
 *
 * @remarks
 * Deletes the return by `purchaseReturnOrderId`. Fails when nothing was
 * deleted: the record does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deletePurchaseReturnOrder = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchaseReturnOrder(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId
      )
    );
  }
});

/**
 * Delete one line from a purchase return order.
 *
 * @remarks
 * Deletes the line by `lineId`. Fails when nothing was deleted: the record
 * does not exist or is not the caller's to delete.
 *
 * @mcp destructive
 */
export const deletePurchaseReturnOrderLine = defineServiceFn({
  input: z.looseObject({ lineId: z.string() }),
  permission: Permissions.Purchasing.Returns.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchaseReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId
      )
    );
  }
});

/**
 * List a purchase return order's shipments.
 *
 * @remarks
 * Newest first, each with its number, status and posting date.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderShipments = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderShipments(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the credit memos issued for a purchase return order.
 *
 * @remarks
 * Newest first, each with its number, status, amount, currency and dates.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderCredits = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderCredits(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the issues raised on a purchase return order.
 *
 * @remarks
 * Each links a return line to a non-conformance, with its number, name and
 * status.
 *
 * @mcp read
 */
export const getPurchaseReturnOrderIssues = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderIssues(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Stop or resume expecting a return line's remainder.
 *
 * @remarks
 * `close` marks the line complete so nothing more is expected; `reopen` clears
 * that. While the return is To Ship or Completed its status follows its lines:
 * closing the last open line completes it, and reopening a line of a completed
 * return puts it back to To Ship. Fails when the line is not on the return.
 *
 * @param intent - `close` or `reopen`.
 * @mcp
 */
export const shortClosePurchaseReturnOrderLine = defineServiceFn({
  input: z.looseObject({
    lineId: z.string(),
    purchaseReturnOrderId: z.string(),
    intent: z.enum(["close", "reopen"])
  }),
  permission: Permissions.Purchasing.Returns.Edit,
  async run(ctx, input) {
    return await service.shortClosePurchaseReturnOrderLine(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build()
    );
  }
});

/**
 * List a supplier's receipt lines that can still be returned.
 *
 * @remarks
 * Posted receipt lines with a remainder (received less what returns already
 * claim), most recent first. `search` matches the receipt, order, item number
 * and item name, and `purchaseOrderId` narrows it to one order. Pages by
 * `limit` (5 when left out) and `offset`; each row carries `totalCount`, the
 * size of the whole set.
 *
 * @mcp read
 */
export const getReturnableLinesForSupplier = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    purchaseOrderId: z.string().optional(),
    search: z.string().optional(),
    limit: z.number().optional(),
    offset: z.number().optional()
  }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableLinesForSupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.supplierId,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the batches and serials that can go back to a supplier.
 *
 * @remarks
 * Tracked entities of `itemId` that are Available or Rejected and came in on
 * one of the supplier's posted receipts.
 *
 * @mcp read
 */
export const getReturnableEntitiesForSupplier = defineServiceFn({
  input: z.looseObject({ supplierId: z.string(), itemId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableEntitiesForSupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.supplierId,
        input.itemId
      )
    );
  }
});

/**
 * Get how much of each return line can still be credited.
 *
 * @remarks
 * Per line: the quantity shipped, the quantity already credited (on memos that
 * are not voided, drafts included), the creditable remainder, the unit price
 * and the restocking fee percent.
 *
 * @mcp read
 */
export const getCreditableQuantitiesForPurchaseReturn = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.Returns.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCreditableQuantitiesForPurchaseReturn(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId,
        ctx.company.id
      )
    );
  }
});

/**
 * Credit a supplier for the shipped quantities of a return.
 *
 * @remarks
 * Creates accounts-payable memos dated `memoDate`, one per tax rate, that
 * reduce what the company owes the supplier, with a credit line for each entry
 * of `lines` (`purchaseReturnOrderLineId` and `quantity`). The memos are
 * created as Draft; nothing is posted here. A line takes the tax of the
 * invoice line it returns, else of its order line. Returns the first memo's
 * id.
 *
 * Refused when the return is Draft or Cancelled, a line is not on the return,
 * a quantity is above what was shipped and not yet credited (voided memos do
 * not count), or there is nothing to credit.
 *
 * @mcp
 */
export const createPurchaseReturnOrderCredit = defineServiceFn({
  input: z.looseObject({
    purchaseReturnOrderId: z.string(),
    memoDate: z.string(),
    lines: z.array(
      z.looseObject({
        purchaseReturnOrderLineId: z.string(),
        quantity: z.number()
      })
    )
  }),
  permission: Permissions.Invoicing.SupplierCredits.Create,
  async run(ctx, input) {
    return await service.createPurchaseReturnOrderCredit(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      payload(ctx, input).withGroup().withUser().forUpsert()
    );
  }
});

/**
 * Create a Draft purchase order that replaces a supplier return.
 *
 * @remarks
 * Copies the return's lines onto a new order for the same supplier, priced
 * from the linked order line, else the supplier part (converted to the order's
 * currency at today's rate). One replacement per return: when one exists, its
 * id comes back instead. Refused when the return is Draft or Cancelled, or has
 * no lines.
 *
 * @mcp
 */
export const createReplacementPurchaseOrder = defineServiceFn({
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createReplacementPurchaseOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert(),
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Create a signed upload URL for a file on a supplier interaction.
 *
 * @remarks
 * First step of an upload to the Files tab of a purchase order, supplier quote
 * or RFQ: PUT the file bytes to the returned `signedUrl`, then call
 * `documents_insertUploadedDocument` with the returned `path`, the document
 * type as `sourceDocument` and the document id as `sourceDocumentId`. `name`
 * is the file name.
 *
 * @param interactionId - The supplier interaction's id
 *   (`supplierInteractionId` on the document).
 * @mcp
 */
export const createSupplierInteractionDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ interactionId: z.string(), name: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSupplierInteractionDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for a file on a supplier interaction.
 *
 * @remarks
 * A signed link to a file on the supplier interaction's Files tab, valid for an
 * hour (`expiresIn`, in seconds). The response carries the link, never the
 * file. `name` is the file's name as
 * `purchasing_getSupplierInteractionDocuments` lists it, or the name given to
 * `purchasing_createSupplierInteractionDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that is not
 * there is not found.
 *
 * @mcp read
 */
export const getSupplierInteractionDocumentDownloadUrl = defineServiceFn({
  input: z.object({
    interactionId: z.string().min(1),
    name: z.string().min(1)
  }),
  // Read for an invoice too: a cross-module reader.
  permission: Permissions.some(
    Permissions.Purchasing.PurchaseOrders.View,
    Permissions.Invoicing.PurchaseInvoices.View
  ),
  async run(ctx, { interactionId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "supplier-interaction",
      entityId: interactionId,
      name
    });
  }
});

/**
 * Create a signed upload URL for a file on a document line.
 *
 * @remarks
 * First step of an upload to a line's Files tab: PUT the file bytes to the
 * returned `signedUrl`, then call `documents_insertUploadedDocument` with the
 * returned `path`, the line's document type as `sourceDocument` and the line
 * id as `sourceDocumentId`. `name` is the file name.
 *
 * @mcp
 */
export const createSupplierInteractionLineDocumentUploadUrl = defineServiceFn({
  input: z.looseObject({ lineId: z.string(), name: z.string() }),
  permission: Permissions.Purchasing.PurchaseOrders.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSupplierInteractionLineDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get a signed download URL for a file on a document line.
 *
 * @remarks
 * A signed link to a file on the line's Files tab, valid for an hour
 * (`expiresIn`, in seconds). The response carries the link, never the file.
 * `name` is the file's name as `purchasing_getSupplierInteractionLineDocuments`
 * lists it, or the name given to
 * `purchasing_createSupplierInteractionLineDocumentUploadUrl` (an image converted on upload, such as HEIC,
 * is listed as `.jpg` or `.webp`). A file that is
 * not there is not found.
 *
 * @mcp read
 */
export const getSupplierInteractionLineDocumentDownloadUrl = defineServiceFn({
  input: z.object({ lineId: z.string().min(1), name: z.string().min(1) }),
  permission: Permissions.Purchasing.PurchaseOrders.View,
  async run(ctx, { lineId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "supplier-interaction-line",
      entityId: lineId,
      name
    });
  }
});

/**
 * List leases, newest first.
 *
 * @remarks
 * `search` matches the lease number, name and supplier name.
 *
 * @mcp read
 */
export const getLeases = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getLeases(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a lease by id.
 *
 * @param leaseId - The lease's id, not its LSE number.
 * @mcp read
 */
export const getLease = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLease(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * Create a lease.
 *
 * @remarks
 * `leaseId` is the readable LSE number and is required: this operation does
 * not draw one from the sequence.
 *
 * @mcp
 */
export const insertLease = defineServiceFn({
  input: z.looseObject({
    leaseId: z.string(),
    name: z.string().optional(),
    description: z.string().optional(),
    supplierId: z.string().min(1),
    supplierLocationId: z.string().optional(),
    supplierContactId: z.string().optional(),
    locationId: z.string().optional(),
    assignee: z.string().optional(),
    commencementDate: z.string().min(1),
    duration: z
      .enum(["12", "24", "36", "48", "60", "open", "custom"])
      .optional(),
    endDate: z.string().optional(),
    noticeDate: z.string().optional(),
    invoiceFromDate: z.string().optional(),
    paymentFrequency: z.enum(["Monthly", "Quarterly", "Annual"]),
    paymentTiming: z.enum(["Advance", "Arrears"]),
    annualEscalationPercent: z.number().min(0).default(0),
    discountRate: z.number().min(0),
    currencyCode: z.string().min(1),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Purchasing.Leases.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertLease(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Change a lease's name, notes, owner or notice date.
 *
 * @remarks
 * Sets `name`, `description`, `assignee` and `noticeDate` (a blank value
 * clears one), in any status, because nothing is measured from them. Send at
 * least one. A Draft lease's terms and an active lease's terms are not changed
 * here.
 *
 * @mcp
 */
export const updateLeaseDetails = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    assignee: z.string().nullable().optional(),
    noticeDate: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.Leases.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateLeaseDetails(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Delete a Draft lease.
 *
 * @remarks
 * Refused unless the lease is Draft; cancel or terminate an active one
 * instead.
 *
 * @mcp destructive
 */
export const deleteLease = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLease(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a lease's assets.
 *
 * @remarks
 * In their order, each with its fixed asset's thumbnail.
 *
 * @mcp read
 */
export const getLeaseLines = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseLines(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * List every payment row of a lease's assets.
 *
 * @remarks
 * All rows, ordered by due date, not only the first page of 1,000.
 *
 * @mcp read
 */
export const getLeasePayments = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeasePayments(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * Remove an asset from a Draft lease.
 *
 * @remarks
 * Its payment rows go with it. Refused unless the lease is Draft, or when the
 * asset is not on it.
 *
 * @mcp destructive
 */
export const deleteLeaseLine = defineServiceFn({
  input: z.looseObject({ leaseId: z.string(), leaseLineId: z.string() }),
  permission: Permissions.Purchasing.Leases.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLeaseLine(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Add or change one payment row of a Draft lease's asset.
 *
 * @remarks
 * With `id`, changes that row; without it, adds one (a rent holiday, an
 * irregular step). A row due before the lease's invoice-from date is stored as
 * Skipped, else Pending. Refused unless the lease is Draft.
 *
 * @mcp
 */
export const upsertLeasePayment = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    leaseId: z.string().min(1),
    leaseLineId: z.string().min(1),
    paymentType: z
      .enum(["Rent", "Purchase Option", "Termination Penalty"])
      .optional(),
    periodStart: z.string().min(1),
    periodEnd: z.string().min(1),
    dueDate: z.string().min(1),
    amount: z.number().min(0)
  }),
  permission: Permissions.Purchasing.Leases.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertLeasePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate()
      )
    );
  }
});

/**
 * Delete one payment row of a Draft lease.
 *
 * @remarks
 * Refused unless the lease is Draft, or when the payment is not on it.
 *
 * @mcp destructive
 */
export const deleteLeasePayment = defineServiceFn({
  input: z.looseObject({ leaseId: z.string(), paymentId: z.string() }),
  permission: Permissions.Purchasing.Leases.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLeasePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a lease's monthly schedule.
 *
 * @remarks
 * Every asset's schedule lines by period date, each with the lease run rows
 * (type, status, journal) that book it. Not capped at PostgREST's 1,000-row
 * page.
 *
 * @mcp read
 */
export const getLeaseSchedule = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseSchedule(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * List a lease's events, latest effective date first.
 *
 * @mcp read
 */
export const getLeaseEvents = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseEvents(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * List the purchase invoices and journals tied to a lease.
 *
 * @remarks
 * The purchase invoices that bill the lease, and the journals that name it.
 *
 * @mcp read
 */
export const getLeaseRelatedDocuments = defineServiceFn({
  input: z.looseObject({ leaseId: z.string() }),
  permission: Permissions.Purchasing.Leases.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseRelatedDocuments(
        ctx.asCaller.supabase,
        input.leaseId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get a supplier stage by id.
 *
 * @mcp read
 */
export const getSupplierStage = defineServiceFn({
  input: z.object({ supplierStageId: z.string() }),
  permission: Permissions.Purchasing.SupplierStages.View,
  async run(ctx, { supplierStageId }) {
    return unwrap(
      ctx,
      await service.getSupplierStage(
        ctx.asCaller.supabase,
        supplierStageId,
        ctx.company.id
      )
    );
  }
});

/**
 * List supplier stages by name.
 *
 * @remarks
 * `search` matches the stage name.
 *
 * @mcp read
 */
export const getSupplierStages = defineServiceFn({
  input: z.object({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: Permissions.Purchasing.SupplierStages.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSupplierStages(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List every supplier stage's id, name and color.
 *
 * @remarks
 * Not paged. Sorted by name.
 *
 * @mcp read
 */
export const getSupplierStagesList = defineServiceFn({
  input: z.object({}),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSupplierStagesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

/**
 * Create a supplier stage.
 *
 * @remarks
 * `name` is required; `color` is an optional badge color.
 *
 * @mcp
 */
export const createSupplierStage = defineServiceFn({
  input: z.object({
    name: z.string().trim().min(1),
    color: z.enum(colorNames).nullish()
  }),
  permission: Permissions.Purchasing.SupplierStages.Create,
  async run(ctx, { name, color }) {
    return unwrap(
      ctx,
      await service.insertSupplierStage(ctx.asCaller.supabase, {
        name,
        color: color ?? null,
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Rename a supplier stage or change its color.
 *
 * @param color - A badge color. Leave out to keep the stage's color; null clears it.
 *
 * @mcp
 */
export const updateSupplierStage = defineServiceFn({
  input: z.object({
    id: z.string(),
    name: z.string().trim().min(1),
    color: z.enum(colorNames).nullish()
  }),
  permission: Permissions.Purchasing.SupplierStages.Edit,
  async run(ctx, { id, name, color }) {
    return unwrap(
      ctx,
      await service.updateSupplierStage(ctx.asCaller.supabase, {
        id,
        name,
        color,
        companyId: ctx.company.id,
        updatedBy: ctx.auditUserId
      })
    );
  }
});

/**
 * Delete a supplier stage. Its suppliers keep their Supplier Status and lose the stage.
 *
 * @mcp destructive
 */
export const deleteSupplierStage = defineServiceFn({
  input: z.object({ supplierStageId: z.string() }),
  permission: Permissions.Purchasing.SupplierStages.Full,
  async run(ctx, { supplierStageId }) {
    return unwrap(
      ctx,
      await service.deleteSupplierStage(
        ctx.asCaller.supabase,
        supplierStageId,
        ctx.company.id
      )
    );
  }
});

/**
 * Get the parts an item's Request Quote offers.
 *
 * @remarks
 * The item, and the parts to buy for one of it from its Active make method,
 * or its latest version without one; a row's `quantity` is for one of the
 * item, in the part's inventory unit. Each has a supplier to start from
 * (`defaultSupplierId`): the preferred supplier, else the only supplier with
 * a supplier part. purchasing_requestQuoteFromItem takes the rows chosen as
 * its `lines`. Also needs View on the item's own page.
 *
 * @param itemId - The item the quote is for.
 *
 * @mcp
 */
export const getRequestQuoteRows = defineServiceFn({
  input: z.object({ itemId: z.string().min(1) }),
  // The item's own page is checked in `run`: a row rule cannot sit beside a page.
  permission: Permissions.Purchasing.Rfqs.View,

  async run(ctx, { itemId }) {
    const refused = await ctx.check(itemRule("View", { id: "itemId" }), {
      itemId
    });
    if (refused) return refused;
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const item = await client
      .from("item")
      .select("id, readableIdWithRevision, name, replenishmentSystem")
      .eq("id", itemId)
      .eq("companyId", companyId)
      .single();
    if (item.error) return new NotFoundError({ message: "Item not found" });

    const methods = await client
      .from("makeMethod")
      .select("id, status, version")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .order("version", { ascending: false });
    if (methods.error) {
      return new InternalError({
        message: "Failed to read the methods",
        cause: methods.error
      });
    }
    const method =
      methods.data.find((m) => m.status === "Active") ?? methods.data[0];

    let lines: RfqLineFromMethod[] = [];
    if (method) {
      const tree = await getMethodTreeArray(client, method.id);
      if (tree.error) {
        return new InternalError({
          message: "Failed to read the Bill of Material",
          cause: tree.error
        });
      }
      lines = getRfqLinesFromMethod(
        tree.data ?? [],
        method.id,
        item.data.readableIdWithRevision ?? ""
      );
    }

    const itemIds = [itemId, ...lines.map((line) => line.itemId)];
    const [replenishment, supplierParts] = await Promise.all([
      fetchAllByIds(itemIds, (batch) =>
        client
          .from("itemReplenishment")
          .select("itemId, preferredSupplierId")
          .in("itemId", batch)
          .eq("companyId", companyId)
          .order("itemId")
      ),
      fetchAllByIds(itemIds, (batch) =>
        client
          .from("supplierPart")
          .select("itemId, supplierId")
          .in("itemId", batch)
          .eq("companyId", companyId)
          .order("id")
      )
    ]);
    if (replenishment.error || supplierParts.error) {
      return new InternalError({
        message: "Failed to read the suppliers",
        cause: replenishment.error ?? supplierParts.error
      });
    }

    const preferred = new Map(
      replenishment.data.map((r) => [r.itemId, r.preferredSupplierId])
    );
    const suppliersOf = new Map<string, string[]>();
    for (const { itemId, supplierId } of supplierParts.data) {
      suppliersOf.set(itemId, [...(suppliersOf.get(itemId) ?? []), supplierId]);
    }
    const defaultSupplierId = (id: string) => {
      const supplierIds = suppliersOf.get(id);
      return (
        preferred.get(id) ??
        (supplierIds?.length === 1 ? supplierIds[0] : null) ??
        null
      );
    };

    return {
      item: {
        id: item.data.id,
        readableId: item.data.readableIdWithRevision ?? "",
        name: item.data.name,
        replenishmentSystem: item.data.replenishmentSystem,
        defaultSupplierId: defaultSupplierId(itemId)
      },
      rows: lines.map((line) => ({
        ...line,
        defaultSupplierId: defaultSupplierId(line.itemId)
      }))
    };
  }
});

/**
 * Create Draft RFQs for an item or its Bill of Material.
 *
 * @remarks
 * One RFQ per set of suppliers, in one transaction. Nothing goes to a supplier
 * until each RFQ is finalized.
 *
 * @returns `rfqs`, the id and number of each new RFQ.
 *
 * @mcp
 */
export const requestQuoteFromItem = defineServiceFn({
  input: requestQuoteValidator,
  permission: Permissions.Purchasing.Rfqs.Create,

  async run(ctx, { locationId, lines }) {
    const companyId = ctx.company.id;
    const rfqDate = datetime
      .today(await getCompanyTimeZone(ctx.asSystem.supabase, companyId))
      .toString();
    // `run` turns the building block's not-found refusal into a 400 with its message.
    const rfqs = await run(ctx, "requestQuoteFromItem", () =>
      service.insertRequestQuoteRfqs(ctx.asSystem.pg, {
        companyId,
        userId: ctx.auditUserId,
        rfqDate,
        locationId,
        groups: groupRequestQuoteLines(lines)
      })
    );
    if (isServiceError(rfqs)) return rfqs;
    return { rfqs };
  }
});

// ── Purchase requisitions ───────────────────────────────────────────────────

/** Who works the requisition queue: the people who create purchase orders. */
const PURCHASE_REQUISITION_BUYER = Permissions.Purchasing.PurchaseOrders.Create;

/** What an API key needs to act as a requester. */
const PURCHASE_REQUISITION_KEY = Permissions.Purchasing.PurchaseOrders.View;

/**
 * Create a purchase requisition.
 *
 * @remarks
 * Asks purchasing to buy a quantity of a part for a location by a date,
 * optionally for a job. Any employee may ask. The requisition goes straight
 * to the Purchasing → Requisitions queue with the part's preferred supplier
 * chosen. Sending an `id` (it starts `preq_`) the same user already sent
 * returns that requisition instead of making another, so a retry is safe. An
 * API key needs View on purchasing.purchaseOrders.
 *
 * @param quantity - In the part's inventory unit.
 * @param neededBy - The date the part is needed (`YYYY-MM-DD`).
 *
 * @mcp
 */
export const createPurchaseRequisition = defineServiceFn({
  input: purchaseRequisitionValidator,
  permission: "employee",

  async run(ctx, requisition) {
    const refusedKey = refuseKeyWithout(ctx, PURCHASE_REQUISITION_KEY);
    if (refusedKey) return refusedKey;

    const created = await service.insertPurchaseRequisition(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      requisition
    });
    if (!created) {
      return new NotFoundError({
        message: "The part, location or job was not found"
      });
    }
    return created;
  }
});

/**
 * Get a purchase requisition.
 *
 * @remarks
 * One requisition with its part, location, job, supplier and requester, and
 * where it is: Open, Ordered (with its PO), Dismissed (with the buyer's
 * reason) or Cancelled. A requester sees their own; anyone with View on
 * purchasing.purchaseOrders sees every one.
 *
 * @mcp read
 */
export const getPurchaseRequisition = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: "employee",

  async run(ctx, { id }) {
    const refusedKey = refuseKeyWithout(ctx, PURCHASE_REQUISITION_KEY);
    if (refusedKey) return refusedKey;

    const requisition = await service.getPurchaseRequisition(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id
    });
    if (
      !requisition ||
      (requisition.requestedBy !== ctx.auditUserId &&
        !ctx.can(Permissions.Purchasing.PurchaseOrders.View))
    ) {
      return new NotFoundError({ message: "The requisition was not found" });
    }
    return requisition;
  }
});

/**
 * List purchase requisitions to order.
 *
 * @remarks
 * The purchasing queue: requisitions not yet ordered, soonest needed first.
 * Each has the stock on hand and on order at its location, the part's active
 * suppliers with their prices (the preferred one first), the chosen supplier,
 * and that supplier's Draft PO at the location if it has one. Up to `limit`
 * rows after the `after` cursor (the last row's `neededBy` and `id`).
 *
 * @mcp
 */
export const getPurchaseRequisitions = defineServiceFn({
  input: z.object({
    locationId: z.string().nullish(),
    after: z.object({ neededBy: z.iso.date(), id: z.string() }).nullish(),
    limit: z.number().int().min(1).max(200).default(100)
  }),
  permission: Permissions.Purchasing.PurchaseOrders.View,

  async run(ctx, { locationId, after, limit }) {
    return service.getPurchaseRequisitionQueue(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      locationId,
      after,
      limit
    });
  }
});

/**
 * List my purchase requisitions.
 *
 * @remarks
 * The caller's own requisitions, newest first, optionally of one status:
 * Open, Ordered or Received (with its PO), Dismissed (with the buyer's
 * reason) or Cancelled.
 *
 * @mcp read
 */
export const getMyPurchaseRequisitions = defineServiceFn({
  input: z.object({
    status: z.enum(purchaseRequisitionStatus.states).optional(),
    limit: z.number().int().min(1).max(200).default(100)
  }),
  permission: "employee",

  async run(ctx, { status, limit }) {
    return service.getMyPurchaseRequisitions(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      status,
      limit
    });
  }
});

/**
 * Update my purchase requisition.
 *
 * @remarks
 * Changes the quantity, needed-by date or note of one of the caller's own
 * requisitions while purchasing has not yet ordered, dismissed or cancelled
 * it. What is omitted is kept; a null note clears it. Returns the
 * requisition. An API key needs View on purchasing.purchaseOrders.
 *
 * @param quantity - In the part's inventory unit.
 * @param neededBy - The date the part is needed (`YYYY-MM-DD`).
 *
 * @mcp
 */
export const updatePurchaseRequisition = defineServiceFn({
  input: purchaseRequisitionUpdateValidator,
  permission: "employee",

  async run(ctx, { id, quantity, neededBy, note }) {
    const refusedKey = refuseKeyWithout(ctx, PURCHASE_REQUISITION_KEY);
    if (refusedKey) return refusedKey;

    const updated = await service.updatePurchaseRequisition(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      id,
      quantity,
      neededBy,
      note
    });
    if (!updated) {
      return new ConflictError({
        message:
          "Only your own open requisition can be changed, before it is ordered"
      });
    }
    const requisition = await service.getPurchaseRequisition(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      id
    });
    if (!requisition) {
      return new NotFoundError({ message: "The requisition was not found" });
    }
    return requisition;
  }
});

/**
 * Choose the supplier for purchase requisitions.
 *
 * @remarks
 * Sets the supplier the requisitions will be ordered from. Requisitions
 * already ordered, dismissed or cancelled are left alone and listed in
 * `alreadyHandled`.
 *
 * @mcp
 */
export const setPurchaseRequisitionSupplier = defineServiceFn({
  input: z.object({
    ids: purchaseRequisitionIdsValidator,
    supplierId: z.string()
  }),
  permission: PURCHASE_REQUISITION_BUYER,

  async run(ctx, { ids, supplierId }) {
    const changed = await service.setPurchaseRequisitionSupplier(
      ctx.asSystem.pg,
      { companyId: ctx.company.id, userId: ctx.auditUserId, ids, supplierId }
    );
    return service.purchaseRequisitionChange(ids, changed);
  }
});

/**
 * Take purchase requisitions off the queue without ordering them.
 *
 * @remarks
 * Takes requisitions off the queue without ordering them. The reason is shown
 * to the requester. Requisitions already ordered, dismissed or cancelled are
 * listed in `alreadyHandled`.
 *
 * @mcp
 */
export const dismissPurchaseRequisitions = defineServiceFn({
  input: z.object({
    ids: purchaseRequisitionIdsValidator,
    reason: z.string().trim().min(1, "A reason is required").max(500)
  }),
  permission: PURCHASE_REQUISITION_BUYER,

  async run(ctx, { ids, reason }) {
    const changed = await service.closePurchaseRequisitions(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      ids,
      status: "Dismissed",
      dismissedReason: reason
    });
    return service.purchaseRequisitionChange(ids, changed);
  }
});

/**
 * Cancel my purchase requisition.
 *
 * @remarks
 * Withdraws one of the caller's own requisitions while purchasing has not yet
 * ordered or dismissed it. An API key needs View on purchasing.purchaseOrders.
 *
 * @mcp
 */
export const cancelPurchaseRequisition = defineServiceFn({
  input: z.object({ id: z.string() }),
  permission: "employee",

  async run(ctx, { id }) {
    const refusedKey = refuseKeyWithout(ctx, PURCHASE_REQUISITION_KEY);
    if (refusedKey) return refusedKey;

    const changed = await service.closePurchaseRequisitions(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      ids: [id],
      status: "Cancelled",
      createdBy: ctx.auditUserId
    });
    if (changed.length === 0) {
      return new ConflictError({
        message:
          "Only your own open requisition can be cancelled, before it is ordered"
      });
    }
    return { id };
  }
});

/**
 * Put purchase requisitions on Draft purchase orders for their suppliers.
 *
 * @remarks
 * Puts each requisition on a PO line for its chosen supplier: on that
 * supplier's Draft purchase order at the requisition's location, or on a new
 * Draft one. The line is in the supplier's unit (converted from the
 * requisition, raised to the minimum order quantity and order multiple),
 * priced from the supplier part's price breaks in the order's currency (else
 * the item's cost), taxed as the supplier is, required by the requisition's
 * date and charged to its job. Requisitions with no supplier, or whose part
 * has purchasing blocked, are listed in `refused`; ones already ordered,
 * dismissed or cancelled (here or by someone else meanwhile) in
 * `alreadyHandled`. Safe to retry.
 *
 * @returns `ordered` (requisition and PO), the `purchaseOrders` used,
 * `refused` and `alreadyHandled`.
 *
 * @mcp
 */
export const orderPurchaseRequisitions = defineServiceFn({
  input: z.object({ ids: purchaseRequisitionIdsValidator }),
  permission: PURCHASE_REQUISITION_BUYER,

  async run(ctx, { ids }) {
    const pg = ctx.asSystem.pg;
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const companyGroupId = ctx.company.groupId;
    const userId = ctx.auditUserId;

    const [requisitions, company, exchangeRates] = await Promise.all([
      service.getPurchaseRequisitionsToOrder(pg, { companyId, ids }),
      client
        .from("company")
        .select("baseCurrencyCode")
        .eq("id", companyId)
        .single(),
      client.rpc("get_exchange_rates", { p_company_id: companyId })
    ]);
    if (company.error || exchangeRates.error) {
      return new InternalError({
        message: "Failed to read the currencies to price the orders",
        cause: company.error ?? exchangeRates.error
      });
    }
    const baseCurrencyCode = company.data.baseCurrencyCode ?? "USD";
    const exchangeRateByCurrency = new Map(
      exchangeRates.data.map((rate) => [rate.currencyCode, Number(rate.rate)])
    );

    const refused: { id: string; message: string }[] = [];
    const orderable: service.PurchaseRequisitionToOrder[] = [];
    for (const requisition of requisitions) {
      const message = purchaseRequisitionOrderRefusal(requisition);
      if (message) refused.push({ id: requisition.id, message });
      else orderable.push(requisition);
    }

    // One Draft PO per supplier and location: the oldest open one, else a new one.
    const groups = groupBy(
      orderable,
      (requisition) => `${requisition.supplierId}:${requisition.locationId}`
    );
    const drafts = await service.getDraftPurchaseOrdersFor(pg, {
      companyId,
      pairs: Object.values(groups).map(([first]) => ({
        supplierId: first!.supplierId!,
        locationId: first!.locationId
      }))
    });
    const created = new Set<string>();
    await Promise.all(
      Object.entries(groups).map(async ([key, [first]]) => {
        if (drafts.has(key)) return;
        const order = await service.insertPurchaseOrder(client, {
          supplierId: first!.supplierId!,
          locationId: first!.locationId,
          currencyCode: first!.supplierCurrencyCode ?? undefined,
          status: "Draft",
          purchaseOrderType: "Purchase",
          defaultSupplierParty: true,
          companyId,
          companyGroupId,
          createdBy: userId
        });
        if (order.error || !order.data) {
          logger.error("Failed to create a purchase order for requisitions", {
            companyId,
            supplierId: first!.supplierId,
            error: order.error
          });
          return;
        }
        created.add(order.data.id);
        drafts.set(key, {
          id: order.data.id,
          purchaseOrderId: order.data.purchaseOrderId,
          currencyCode: first!.supplierCurrencyCode,
          exchangeRate: order.data.exchangeRate
        });
      })
    );

    // Price each group's lines, then tax them as their order's supplier is.
    const priced = await Promise.all(
      Object.entries(groups).map(async ([key, group]) => {
        const order = drafts.get(key);
        if (!order) {
          for (const requisition of group) {
            refused.push({
              id: requisition.id,
              message: `Failed to create a purchase order for ${requisition.itemReadableId}`
            });
          }
          return [];
        }
        const currency = {
          currencyCode: order.currencyCode ?? baseCurrencyCode,
          exchangeRate: order.exchangeRate
        };
        const lines = group.map((requisition) => ({
          requisition,
          ...priceRequisitionLine(requisition, {
            baseCurrencyCode,
            exchangeRateByCurrency,
            order: currency
          })
        }));
        const taxes = await service.newPurchaseOrderLineTaxes(client, {
          companyId,
          companyGroupId,
          purchaseOrderId: order.id,
          lines: lines.map((line) => ({
            itemId: line.requisition.itemId,
            base: taxableBase(line.supplierUnitPrice, line.purchaseQuantity, 0)
          }))
        });
        if (taxes.error !== null) {
          for (const { requisition } of lines) {
            refused.push({ id: requisition.id, message: taxes.error });
          }
          return [];
        }
        return lines.map(
          (
            { requisition, ...line },
            index
          ): service.PurchaseRequisitionLine => ({
            requisitionId: requisition.id,
            supplierId: requisition.supplierId!,
            purchaseOrderId: order.id,
            purchaseOrderLineType: purchaseOrderLineTypeForItem(
              requisition.itemType
            ),
            itemId: requisition.itemId,
            description: requisition.itemName,
            purchaseQuantity: line.purchaseQuantity,
            purchaseUnitOfMeasureCode:
              requisition.supplierPart?.supplierUnitOfMeasureCode ??
              requisition.unitOfMeasureCode,
            inventoryUnitOfMeasureCode: requisition.unitOfMeasureCode,
            conversionFactor: line.conversionFactor,
            supplierUnitPrice: line.supplierUnitPrice,
            exchangeRate: currency.exchangeRate,
            supplierPartId: requisition.supplierPart?.supplierPartId ?? null,
            taxCodeId: taxes.data[index]?.taxCodeId ?? null,
            // the columns' defaults, as a line with no tax decided gets them
            taxPercent: taxes.data[index]?.taxPercent ?? 0,
            supplierTaxAmount: taxes.data[index]?.supplierTaxAmount ?? 0,
            requiredDate: requisition.neededBy,
            locationId: requisition.locationId,
            jobId: requisition.jobId
          })
        );
      })
    );

    const settled = await ctx.transaction((tx) =>
      service.orderPurchaseRequisitionLines(tx.asSystem.pg, {
        companyId,
        userId,
        lines: priced.flat()
      })
    );
    const ordered = settled.isOk() ? settled.value : [];

    // A PO raised here that got no line is removed, whether its requisitions
    // went elsewhere meanwhile or the transaction failed; an existing Draft is
    // left as it was.
    const usedIds = new Set(ordered.map((row) => row.purchaseOrderId));
    await Promise.all(
      [...created]
        .filter((id) => !usedIds.has(id))
        .map(async (id) => {
          const removed = await service.deletePurchaseOrder(client, id);
          if (removed.error) {
            logger.error("Failed to remove an unused purchase order", {
              companyId,
              purchaseOrderId: id,
              error: removed.error
            });
          }
        })
    );
    if (settled.isErr()) {
      return new InternalError({
        message: "Failed to order the requisitions",
        cause: settled.error
      });
    }
    // Keyed by the PO line, so a resend dedupes and a reorder after the line
    // was deleted is a new moment.
    await Promise.all(
      ordered.map((row) =>
        raiseMoment("purchasing.requisitionOrdered", {
          outputs: {
            purchaseRequisition: { id: row.requisitionId },
            purchaseOrder: { id: row.purchaseOrderId },
            orderedBy: { id: userId }
          },
          companyId,
          actorId: userId,
          momentId: `requisition-ordered:${row.purchaseOrderLineId}`
        })
      )
    );

    const handled = new Set([
      ...ordered.map((row) => row.requisitionId),
      ...refused.map((row) => row.id)
    ]);
    return {
      ordered,
      purchaseOrders: [...drafts.values()]
        .filter((po) => usedIds.has(po.id))
        .map((po) => ({ id: po.id, purchaseOrderId: po.purchaseOrderId })),
      refused,
      alreadyHandled: ids.filter((id) => !handled.has(id))
    };
  }
});

/**
 * Preview or commit a pre-cutover batch of open purchase orders and posted PO receipts.
 *
 * @remarks
 * Pre-cutover bulk loader (`accountingCutoverDate IS NULL`, 1 to 200 POs per
 * batch, up to 1 MiB) creating released open purchase orders (`To Invoice` or
 * `To Receive and Invoice`), `Posted` PO receipts dated before cutover, and
 * balanced `Provisional` Purchase Receipt journals crediting GR/IR under
 * `receipt:<purchaseOrderLineId>` so `getReceivedNotInvoicedItems` lifts open
 * GR/IR cleanly into `Opening Balance` and posting the supplier invoice after
 * cutover clears GR/IR to `$0.00`.
 *
 * Set `dryRun: true` for a side-effect-free preview returning row dispositions,
 * projected GR/IR total, and an HMAC `confirmationToken`. Set `dryRun: false`
 * to commit atomically under lock with outbound sync suppression and idempotent
 * `externalIntegrationMapping` (`entityType = "openingPurchaseReceipt"`).
 * Identical replays return `status: "unchanged"` with zero duplicate rows.
 * Refused with `AlreadyActivated` once accounting cutover is active.
 *
 * @param sourceSystem - Source ERP slug (letters, digits, `.`, `_`, `-`).
 * @param sourceCompanyId - Source ERP company id preserved verbatim as text.
 * @param snapshotId - Frozen source snapshot identifier.
 * @param batchId - Optional batch identifier for checkpoint correlation.
 * @param sourceRevision - Optional batch-level source revision (defaults to `"1"`).
 * @param extractedAt - Optional ISO extraction timestamp from the source snapshot.
 * @param cutoverDate - Optional planned cutover date (YYYY-MM-DD); every receiptDate must precede it.
 * @param dryRun - True for side-effect-free preview; false for atomic commit.
 * @param confirmationToken - Optional HMAC preview token verified under lock.
 * @param rows - 1 to 200 open purchase orders and pre-cutover receipts.
 *
 * @mcp
 */
export const importOpeningPurchaseReceipts = defineServiceFn({
  input: importOpeningPurchaseReceiptsValidator,
  permission: Permissions.all(
    Permissions.Purchasing.PurchaseOrders.Create,
    Permissions.Inventory.Receipts.Create
  ),

  async run(ctx, input) {
    return service.stageOpeningPurchaseReceiptsBatch(ctx, input);
  }
});
