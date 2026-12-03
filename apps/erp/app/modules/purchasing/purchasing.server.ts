// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { InvalidInputError, raisedMessage } from "@carbon/api/errors";
import {
  CarbonError,
  defineServiceFn,
  refusalOf
} from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import {
  type Database,
  fetchAllByIds,
  getCompanyTimeZone,
  type Json
} from "@carbon/database";
import { anyOf, ITEM_PAGES } from "@carbon/database/access";
import { assertPostingStatusUnchanged } from "@carbon/database/journal-posting-status";
import { applyRate, round, SCALE } from "@carbon/database/precision";
import { rows } from "@carbon/database/row-schemas";
import {
  convertUnitPrice,
  supplierPartCurrency
} from "@carbon/database/supplier-part-price";
import { PART_NUMBER_DISPLAYS } from "@carbon/documents/utils";
import { approvalDecisionValidator } from "@carbon/ee/approvals";
import {
  approveRequest,
  canApproveRequest,
  getApprovalRuleByAmount,
  getApproverUserIdsForRule,
  getLatestApprovalRequestForDocument,
  getLowerTierApproverUserIds,
  isApprovalRequired,
  isCompanyAdmin
} from "@carbon/ee/approvals.server";
import {
  decideApprovalRequest,
  openApprovalRequests
} from "@carbon/ee/approvals/document.server";
import { storage, storedDocumentPdfName } from "@carbon/files";
import { trigger } from "@carbon/jobs";
import { checkPartyContactRequirement } from "@carbon/lib/party-contact.server";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { getLogger } from "@carbon/logger";
import { NotificationEvent } from "@carbon/notifications";
import type { JSONContent } from "@carbon/react";
import { colorNames } from "@carbon/utils/color";
import { PO_EMAIL_ATTACHMENT_LIMIT_MB } from "@carbon/utils/const";
import { datetime } from "@carbon/utils/datetime";
import { isUniqueViolation } from "@carbon/utils/errors";
import { groupBy, unchecked } from "@carbon/utils/object";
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
import { pegMovesForSettledActions } from "~/modules/projects/peg-transfer-plan";
import {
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
  incoterms,
  optionalTiptapDoc,
  purchaseOrderExternalNotesNote,
  purchaseOrderLineDescriptionNote,
  rfqLineDescriptionNote,
  supplierQuoteLineDescriptionNote
} from "~/modules/shared/shared.models";
import {
  getLocationTimeZone,
  INVENTORY_VOID_BEFORE_CUTOVER_ERROR,
  invokePosting,
  isActiveCompanyEmployee,
  refuseUnlessOwned
} from "~/modules/shared/shared.service";
import { supplierQuoteToPurchaseOrderPermission } from "~/modules/shared/shared.utils";
import { getUser } from "~/modules/users/users.service";
import { ERP_URL, path } from "~/utils/path";
import { fromServerFn } from "../shared/shared.service";
import {
  canCreatePurchaseOrderRevision,
  finalizePurchasingRfqAndNotifyPermission,
  findMergeablePlanningLine,
  findPlanningPurchaseOrder,
  getRfqLinesFromMethod,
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
  purchaseOrderPromisedDateRefusal,
  purchaseOrderStatusType,
  purchaseReturnOrderLineValidator,
  purchasingRfqFinalizeValidator,
  purchasingRfqValidator,
  type RfqLineFromMethod,
  requestQuoteValidator,
  selectedLineSchema,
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

export const createPurchasingRfq = defineServiceFn({
  publish: true,
  title: "Create a request for quotation",
  description: `Creates the RFQ, numbered from the \`purchasingRfq\` sequence unless \`rfqId\`
is given, then invites \`supplierIds\`. The two writes are separate: when the
suppliers cannot be saved, the RFQ exists without them and the error says
so.`,
  output: rows.purchasingRfq
    .pick({ id: true, rfqId: true })
    .meta({ table: "purchasingRfq" }),
  input: purchasingRfqValidator
    .omit({ id: true })
    .extend({ customFields: customFieldsInput.optional() }),
  permission: { "purchasing.rfqs": "Create" },

  async run(ctx, { supplierIds, ...rfq }) {
    const companyId = ctx.company.id;
    const created = await service.insertPurchasingRFQ(ctx.asCaller.supabase, {
      ...rfq,
      rfqId: rfq.rfqId || undefined,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (created.error || !created.data) {
      return ctx.error("internal", "Failed to insert RFQ", created.error);
    }

    const suppliers = await service.upsertPurchasingRFQSuppliers(
      ctx.asCaller.supabase,
      created.data.id,
      supplierIds,
      companyId,
      ctx.auditUserId
    );
    if (suppliers.error) {
      return ctx.error(
        "internal",
        "Failed to assign suppliers",
        suppliers.error
      );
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

export const updatePurchasingRfqs = defineServiceFn({
  publish: true,
  title: "Change one field of RFQs",
  description: `The RFQ properties panel's edit. \`employeeId\`, \`expirationDate\`,
\`locationId\` and \`rfqDate\` take one value (null clears it); \`supplierIds\`
replaces the invited suppliers of every RFQ. Refused when any of the RFQs is
locked (Requested or Closed).`,
  output: z.object({
    ids: z.array(z.string())
  }),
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
  permission: { "purchasing.rfqs": "Edit" },

  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "purchasingRfq", input.ids);
    if (statuses instanceof CarbonError) return statuses;
    if (statuses.some(isRfqLocked)) {
      return ctx.error("rule", "Cannot modify a locked RFQ.");
    }

    if (input.field === "supplierIds") {
      const removed = await client
        .from("purchasingRfqSupplier")
        .delete()
        .in("purchasingRfqId", input.ids)
        .eq("companyId", companyId);
      if (removed.error) {
        return ctx.error(
          "internal",
          "Failed to update suppliers",
          removed.error
        );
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
        return ctx.error("internal", "Failed to update suppliers", added.error);
      }
      return { ids: input.ids };
    }

    const update = await client
      .from("purchasingRfq")
      .update(
        unchecked({
          [input.field]: input.value || null,
          updatedBy: ctx.auditUserId,
          updatedAt: datetime.timestamp()
        })
      )
      .in("id", input.ids)
      .eq("companyId", companyId);
    if (update.error) {
      return ctx.error("internal", "Failed to update the RFQ", update.error);
    }
    return { ids: input.ids };
  }
});

export const cancelPurchasingRfq = defineServiceFn({
  publish: "destructive",
  title: "Cancel an RFQ",
  description: `Closes the RFQ, clears its assignee, and cancels every supplier quote it
raised. A failure to cancel the quotes is logged; the RFQ stays Closed.`,
  output: rows.purchasingRfq
    .pick({ rfqId: true })
    .meta({ table: "purchasingRfq" }),
  input: z.object({ rfqId: z.string() }),
  permission: { "purchasing.rfqs": "Edit" },

  async run(ctx, { rfqId }) {
    const client = ctx.asCaller.supabase;
    const update = await service.updatePurchasingRFQStatus(client, {
      id: rfqId,
      status: "Closed",
      assignee: null,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error("internal", "Failed to cancel RFQ", update.error);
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
        .eq("companyId", ctx.company.id);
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

export const listItemSupplierFiles = defineServiceFn({
  publish: "read",
  title: "List the files sent with an RFQ or supplier quote for these items",
  description: `Each item's model, then the files on its Files tab, as
\`getItemSupplierFiles\` finds them. A file's \`path\` is what \`partFiles\`
takes on \`finalizePurchasingRfqAndNotify\` and \`sendSupplierQuoteToSupplier\`.
\`includeSupplierPartFiles\` (company settings) is whether the send dialogs
start with every file ticked.`,
  output: z.array(
    z.object({
      itemId: z.string(),
      filename: z.string(),
      path: z.string(),
      size: z.number()
    })
  ),
  input: z.object({ itemIds: z.array(z.string()) }),
  permission: {
    anyOf: [
      { "purchasing.rfqs": "View" },
      { "purchasing.supplierQuotes": "View" }
    ]
  },
  async run(ctx, { itemIds }) {
    // An item page too: the list is the items' Files tabs. Checked here so
    // the published permission stays the purchasing pages.
    if (!anyOf(ITEM_PAGES, "View").some((gate) => ctx.can(gate))) {
      return ctx.error("forbidden", "You do not have permission to do this");
    }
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

export const finalizePurchasingRfqAndNotify = defineServiceFn({
  publish: true,
  title: "Send an RFQ to its suppliers",
  description: `Creates one supplier quote per invited supplier, with the RFQ's lines and a
share link, and marks the RFQ Requested, in one transaction
(\`finalize-purchasing-rfq\`, which refuses an RFQ that is not Draft). Then,
for each supplier with a \`contactId\`, emails the contact the quote's link
with the RFQ's documents attached; a failed email is logged and the rest
still go. Refused when the RFQ has no lines.

\`partFiles\` are the storage paths of the line items' files to share
(\`listItemSupplierFiles\`); a path that is not one of them is ignored, and
none are shared when it is left out. They go in each email and are saved
on each quote (\`sharedFilePaths\`), whose share page lists only them.`,
  output: z.object({
    quotesCreated: z.number(),
    emailsSent: z.number()
  }),
  input: purchasingRfqFinalizeValidator.extend({ rfqId: z.string() }),
  permission: finalizePurchasingRfqAndNotifyPermission,

  async run(ctx, { rfqId, suppliers, partFiles }) {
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
      return ctx.error("internal", "Failed to load RFQ", rfq.error);
    if (lines.error) {
      return ctx.error("internal", "Failed to load RFQ lines", lines.error);
    }
    if ((lines.data ?? []).length === 0) {
      return ctx.error("rule", "No line items found for this RFQ");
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
      return fromServerFn(
        ctx,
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
        try {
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
              ...attachments.map(({ filename, path }) => ({ filename, path })),
              ...itemFiles.attachments
            ],
            companyId
          });
        } catch (err) {
          logger.error("Failed to send email", { error: err });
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

export const updateSupplierQuotes = defineServiceFn({
  publish: true,
  title: "Change one field of supplier quotes",
  description: `The supplier quote properties panel's edit; \`value\` null clears the field.
A new \`supplierId\` on one quote takes the supplier's currency. A new
\`currencyCode\` takes today's exchange rate (refused when there is none).
A new \`expirationDate\` (\`YYYY-MM-DD\`) sets the quote Expired when it is
before today on the company's calendar, else Active. Refused when any of
the quotes is locked.`,
  output: z.object({
    ids: z.array(z.string())
  }),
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
  permission: { "purchasing.supplierQuotes": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "supplierQuote", ids);
    if (statuses instanceof CarbonError) return statuses;
    if (statuses.some(isSupplierQuoteLocked)) {
      return ctx.error(
        "rule",
        "Cannot modify a locked supplier quote. Reopen it first."
      );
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
        try {
          expirationDate = parseDate(value);
        } catch {
          return ctx.error("validation", "Invalid expiration date");
        }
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
    } else {
      patch = unchecked({ [field]: value ? value : null });
    }

    if (patch.currencyCode) {
      const rate = await getExchangeRate(client, companyId, patch.currencyCode);
      if (rate.error) {
        return ctx.error("rule", rate.error.message, rate.error);
      }
      patch.exchangeRate = rate.data;
    }

    const update = await write(patch);
    if (update.error) {
      return ctx.error("internal", "Failed to update the quote", update.error);
    }
    return { ids };
  }
});
export const finalizeSupplierQuoteWithLink = defineServiceFn({
  publish: true,
  title: "Finalize a supplier quote",
  description: `Refused when the company requires a reachable supplier contact and the
supplier has none. Makes sure the quote has a share link, then
(\`finalize-supplier-quote\`, one transaction) checks every line is priced,
marks the quote Active and writes the supplier's price list.`,
  output: rows.supplierQuote
    .pick({ supplierQuoteId: true })
    .meta({ table: "supplierQuote" }),
  input: z.object({ supplierQuoteId: z.string() }),
  permission: { "purchasing.supplierQuotes": "Create" },

  async run(ctx, { supplierQuoteId }) {
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;

    const owned = await refuseUnlessOwned(ctx, "supplierQuote", {
      id: supplierQuoteId
    });
    if (owned) return owned;

    const quote = await service.getSupplierQuote(client, supplierQuoteId);
    if (quote.error) {
      return ctx.error("internal", "Failed to get supplier quote", quote.error);
    }

    // A supplier with no reachable contact cannot be created as a vendor at
    // a connected platform, so its documents are rejected there long after
    // anyone is watching. No-op unless the company has turned it on.
    const contactRule = await checkPartyContactRequirement(client, companyId, {
      kind: "supplier",
      id: quote.data.supplierId
    });
    if (contactRule) return ctx.error("rule", contactRule);

    const link = await service.supplierQuoteLink(ctx, {
      ...quote.data,
      id: supplierQuoteId
    });
    if (link instanceof CarbonError) return link;

    const finalize = await invokePosting(
      ctx,
      "finalize-supplier-quote",
      { supplierQuoteId },
      service.finalizeSupplierQuote
    );
    if (finalize.error) {
      return fromServerFn(
        ctx,
        finalize.error,
        "Failed to finalize supplier quote"
      );
    }
    return { supplierQuoteId };
  }
});

export const sendSupplierQuoteToSupplier = defineServiceFn({
  publish: true,
  title: "Send a supplier quote to the supplier",
  description: `Makes sure the quote has a share link and stamps it sent; the status stays
as it is. With \`notification\` Email, emails \`supplierContact\` (required
then) the link, copying \`cc\`, with the interaction's and the lines'
documents and the picked part files attached (\`supplierFileEmailParts\`).
Share sends nothing: the link is shared by hand.

\`partFiles\` are the storage paths of the line items' files to share
(\`listItemSupplierFiles\`); a path that is not one of them is ignored. When
sent, they replace the quote's \`sharedFilePaths\` (what its share page
lists); left out, the email carries no part files and the quote keeps
the ones it had.`,
  output: rows.supplierQuote
    .pick({ supplierQuoteId: true })
    .meta({ table: "supplierQuote" }),
  input: supplierQuoteFinalizeValidator.safeExtend({
    supplierQuoteId: z.string()
  }),
  permission: { "purchasing.supplierQuotes": "Create" },

  async run(
    ctx,
    { supplierQuoteId, notification, supplierContact, cc, partFiles }
  ) {
    const client = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const owned = await refuseUnlessOwned(ctx, "supplierQuote", {
      id: supplierQuoteId
    });
    if (owned) return owned;

    if (notification === "Email" && !supplierContact) {
      return ctx.error("validation", "Supplier contact is required for email");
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
      return ctx.error(
        "validation",
        "The supplier contact has no email address. Pick another contact, or send without email."
      );
    }

    const quote = await service.getSupplierQuote(client, supplierQuoteId);
    if (quote.error) {
      return ctx.error("internal", "Failed to get supplier quote", quote.error);
    }

    const link = await service.supplierQuoteLink(ctx, {
      ...quote.data,
      id: supplierQuoteId
    });
    if (link instanceof CarbonError) return link;

    const lines = await service.getSupplierQuoteLines(client, supplierQuoteId);
    if (lines.error) {
      return ctx.error(
        "internal",
        "Failed to load supplier quote lines",
        lines.error
      );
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
      return ctx.error("internal", "Failed to send supplier quote", send.error);
    }

    if (notification !== "Email") return { supplierQuoteId };
    if (!supplierContact) {
      return ctx.error("validation", "Supplier contact is required for email");
    }

    const [company, contact, user] = await Promise.all([
      getCompany(client, companyId),
      service.getSupplierContact(client, supplierContact, companyId),
      getUser(client, userId)
    ]);
    if (!company.data || !contact.data?.contact || !user.data) {
      return ctx.error(
        "internal",
        "Failed to send email",
        company.error ?? contact.error ?? user.error
      );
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
    try {
      await trigger("send-email", {
        document: true,
        to: [user.data.email, contact.data.contact.email].filter(
          Boolean
        ) as string[],
        cc: cc?.length ? cc : undefined,
        from: user.data.email,
        subject: `Supplier Quote ${quote.data.supplierQuoteId} from ${company.data.name}`,
        html: `${body.replace(/\n/g, "<br>")}<br><a href="${url}">${url}</a>${itemFiles.html}<br><br>${signature.replace(/\n/g, "<br>")}`,
        text: `${body}\n\n${url}${itemFiles.text}\n\n${signature}`,
        attachments: [
          ...attachments.map(({ filename, path }) => ({ filename, path })),
          ...itemFiles.attachments
        ],
        companyId
      });
    } catch (err) {
      return ctx.error("internal", "Failed to send email", err);
    }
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
 * Record that the supplier opened a quote's share link.
 *
 * @remarks
 * Stamps the link's `lastAccessedAt`.
 */
export const recordSupplierQuoteLinkVisit = defineServiceFn({
  input: z.object({ externalLinkId: z.string() }),
  permission: "system",

  async run(ctx, { externalLinkId }) {
    const visited = await requireAffected(
      ctx.asSystem.supabase
        .from("externalLink")
        .update({ lastAccessedAt: datetime.timestamp() } as never)
        .eq("id", externalLinkId)
        .eq("companyId", ctx.company.id)
        .select("id")
    );
    if (visited.error) {
      return ctx.error("internal", "Failed to record the visit", visited.error);
    }
    return { externalLinkId };
  }
});

/**
 * The supplier submits prices from a quote's share link.
 *
 * @remarks
 * Every line must be the quote's. Writes the price of each selected quantity
 * with its tax (`supplierQuotePriceTaxes`: a code's rate, else the rate
 * derived from the amounts; a Reverse Charge code refuses a tax amount),
 * sets the quote Active with who
 * submitted it, stamps the link, and notifies the company's supplier-quote
 * group. A failed notification is logged; the submission stands.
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
    if (quote instanceof CarbonError) return quote;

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
        return ctx.error(
          "internal",
          "Failed to read the quote lines",
          owned.error
        );
      }
      if (owned.data.length !== lineIds.length) {
        return ctx.error("validation", "Invalid selected lines data");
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
      return ctx.error(
        "internal",
        "Failed to save quote prices",
        existing.error
      );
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
    if (taxes.error !== null) return ctx.error("validation", taxes.error);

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
      return ctx.error("internal", "Failed to save quote prices", failed.error);
    }

    const submitted = await requireAffected(
      client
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
        .select("id")
    );
    if (submitted.error) {
      return ctx.error(
        "internal",
        "Failed to submit the quote",
        submitted.error
      );
    }

    if (quote.externalLinkId) {
      await client
        .from("externalLink")
        .update({ submittedAt: now, submittedBy, submittedByEmail } as never)
        .eq("id", quote.externalLinkId)
        .eq("companyId", companyId);
    }

    const settings = await getCompanySettings(client, companyId);
    if (settings.error) {
      logger.error("Failed to get company settings", { error: settings.error });
    }
    const groupIds = settings.data?.supplierQuoteNotificationGroup ?? [];
    if (groupIds.length > 0) {
      try {
        await trigger("notify", {
          companyId,
          documentId: supplierQuoteId,
          event: NotificationEvent.SupplierQuoteResponse,
          recipient: { type: "group", groupIds }
        });
      } catch (err) {
        logger.error("Failed to trigger supplier quote notification", {
          error: err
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
 * Sets the quote Declined with who declined it and their note, and stamps the
 * link.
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
    if (quote instanceof CarbonError) return quote;

    const now = datetime.timestamp();
    const declined = await requireAffected(
      client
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
        .select("id")
    );
    if (declined.error) {
      return ctx.error(
        "internal",
        "Failed to decline the quote",
        declined.error
      );
    }

    if (quote.externalLinkId) {
      await client
        .from("externalLink")
        .update({
          declinedAt: now,
          declinedBy: submittedBy,
          declinedByEmail: submittedByEmail,
          declineNote: note ?? null
        } as never)
        .eq("id", quote.externalLinkId)
        .eq("companyId", ctx.company.id);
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
      return ctx.error("internal", "Failed to update notes", updated.error);
    }
    return { lineId };
  }
});

export const requestSupplierApproval = defineServiceFn({
  publish: true,
  title: "Submit a supplier for approval",
  description: `Opens an approval request under the company's supplier approval rule, sets
the supplier Pending, and notifies the rule's approvers. Refused when
suppliers need no approval, or a request is already pending.`,
  output: z.object({
    supplierId: z.string()
  }),
  input: z.object({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "Edit" },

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
      return ctx.error("rule", "Suppliers do not require approval");
    }
    if (opened.status !== "opened") {
      return ctx.error("internal", "Failed to submit for approval");
    }
    if (opened.requested.length === 0) {
      return ctx.error(
        "conflict",
        "An approval request already exists for this supplier"
      );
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
        .select("id")
    );
    if (update.error) {
      return ctx.error(
        "internal",
        "The approval request is open, but the supplier could not be set Pending",
        update.error
      );
    }

    if (opened.approverIds.length > 0) {
      await trigger("notify", {
        event: NotificationEvent.ApprovalRequested,
        companyId,
        documentId: supplierId,
        documentType: "supplier",
        recipient: { type: "users", userIds: opened.approverIds },
        from: userId
      }).catch((e) =>
        logger.error("Failed to trigger approval notification", { error: e })
      );
    }
    return { supplierId };
  }
});

export const deactivateSupplier = defineServiceFn({
  publish: "destructive",
  title: "Deactivate a supplier",
  description: `Sets the supplier Inactive. Only someone who may approve suppliers may do
it.`,
  output: z.object({
    supplierId: z.string()
  }),
  input: z.object({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "Edit" },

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
      return ctx.error(
        "forbidden",
        "You do not have permission to deactivate this supplier"
      );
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
        .select("id")
    );
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to deactivate the supplier",
        update.error
      );
    }
    return { supplierId };
  }
});

export const decideSupplierApproval = defineServiceFn({
  publish: true,
  title: "Approve or reject a supplier's pending approval request",
  description: `Only an approver under the supplier rule may decide. Approving sets the
supplier Active; rejecting sets it Rejected. The requester is notified when
someone else decided.`,
  output: z.object({
    supplierId: z.string(),
    decision: z.enum(["Approved", "Rejected"])
  }),
  input: approvalDecisionValidator.extend({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "Edit" },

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
      return ctx.error(
        result.error.code === "not-found"
          ? "notFound"
          : result.error.code === "forbidden"
            ? "forbidden"
            : "internal",
        result.error.message
      );
    }

    if (result.requestedBy !== userId) {
      await trigger("notify", {
        event:
          decision === "Approved"
            ? NotificationEvent.ApprovalApproved
            : NotificationEvent.ApprovalRejected,
        companyId,
        documentId: supplierId,
        documentType: "supplier",
        recipient: { type: "user", userId: result.requestedBy },
        from: userId
      }).catch((e) =>
        logger.error("Failed to trigger approval decision notification", {
          error: e
        })
      );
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

export const updateReturnOrders = defineServiceFn({
  publish: true,
  title: "Change one field of purchase return orders",
  description: `The return order properties panel's edit; \`value\` null clears the field. A
new \`supplierId\` on one return takes the supplier's currency and today's
rate. A new \`currencyCode\` takes today's rate (refused when there is
none). Refused when any of the returns is Completed or Cancelled.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    ids: z.array(z.string()).min(1),
    field: z.enum(["supplierId", "currencyCode", ...returnOrderTextFields]),
    value: z.string().nullable()
  }),
  permission: { "purchasing.returns": "Edit" },

  async run(ctx, { ids, field, value }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const statuses = await service.statusesOf(ctx, "purchaseReturnOrder", ids);
    if (statuses instanceof CarbonError) return statuses;
    if (statuses.some(isPurchaseReturnOrderLocked)) {
      return ctx.error(
        "rule",
        "Cannot modify a completed or cancelled return order."
      );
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
            return ctx.error("rule", rate.error.message, rate.error);
          patch = { ...patch, currencyCode, exchangeRate: rate.data };
        }
      }
    } else if (field === "currencyCode" && value) {
      // Missing rate = refusal, never a stale rate or 1.
      const rate = await getExchangeRate(client, companyId, value);
      if (rate.error) return ctx.error("rule", rate.error.message, rate.error);
      patch = { currencyCode: value, exchangeRate: rate.data };
    } else {
      patch = unchecked({ [field]: value ? value : null });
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
      return ctx.error(
        "internal",
        "Failed to update the return order",
        update.error
      );
    }
    return { ids };
  }
});

export const cancelReturnOrder = defineServiceFn({
  publish: "destructive",
  title: "Cancel a purchase return order",
  description: `Refused when the return is Completed or Cancelled, or has a shipment or
shipped quantity. Locks the return first, so a shipment posting at the
same time either wins or sees it Cancelled.`,
  output: z.object({
    purchaseReturnOrderId: z.string()
  }),
  input: z.object({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "Edit" },

  async run(ctx, { purchaseReturnOrderId }) {
    try {
      await service.cancelPurchaseReturnOrder(ctx.asSystem.pg, {
        id: purchaseReturnOrderId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
    } catch (err) {
      return service.refusedBy(ctx, err, "Failed to update status");
    }
    return { purchaseReturnOrderId };
  }
});

export const reopenReturnOrder = defineServiceFn({
  publish: true,
  title: "Reopen a purchase return order",
  description: `Sets a To Ship or Cancelled return back to Draft, so its lines can be
edited and it can be confirmed again. Refused when anything has shipped.`,
  output: z.object({
    purchaseReturnOrderId: z.string()
  }),
  input: z.object({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "Edit" },

  async run(ctx, { purchaseReturnOrderId }) {
    try {
      await service.reopenPurchaseReturnOrder(ctx.asSystem.pg, {
        id: purchaseReturnOrderId,
        companyId: ctx.company.id,
        userId: ctx.auditUserId
      });
    } catch (err) {
      return service.refusedBy(ctx, err, "Failed to update status");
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

export const addReturnOrderLine = defineServiceFn({
  publish: true,
  title: "Add a line to a purchase return order",
  description: `Only while the return is Draft: quantities are checked against their
source lines at Confirm. A line added from a purchase order or receipt
line links the return to that purchase order when it has none yet (best
effort). The batch or serial to send back is \`trackedEntityIds\`; with none
given and a receipt line holding exactly one Available entity, that one is
chosen.`,
  output: z.object({
    id: z.string()
  }),
  input: returnOrderLineInput,
  permission: { "purchasing.returns": "Create" },

  async run(ctx, { trackedEntityIds, ...line }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const orderId = line.purchaseReturnOrderId;

    const order = await service.getPurchaseReturnOrder(client, orderId);
    if (isPurchaseReturnOrderLocked(order.data?.status)) {
      return ctx.error(
        "rule",
        "Cannot add lines to a completed or cancelled return order."
      );
    }
    if (order.data?.status !== "Draft") {
      return ctx.error(
        "rule",
        "Lines can only be added while the return order is Draft"
      );
    }

    const created = await service.upsertPurchaseReturnOrderLine(client, {
      ...line,
      companyId,
      createdBy: userId
    });
    if (created.error || !created.data) {
      return ctx.error(
        "internal",
        "Failed to create return order line",
        created.error
      );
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
        return ctx.error(
          "internal",
          "The line was added, but its tracked entities could not be set",
          set.error
        );
      }
    }
    return { id };
  }
});

export const updateReturnOrderLine = defineServiceFn({
  publish: true,
  title: "Change a line of a purchase return order",
  description: `Refused when the return is Completed or Cancelled, or the line is not on
it. Once the return is confirmed, the quantity, item, unit price,
restocking fee, unit of measure and source links are locked: they were
checked against their source lines at Confirm. \`trackedEntityIds\`
replaces the line's batches and serials.`,
  output: z.object({
    id: z.string()
  }),
  input: returnOrderLineInput.extend({ lineId: z.string() }),
  permission: { "purchasing.returns": "Edit" },

  async run(ctx, { lineId, trackedEntityIds, ...line }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const orderId = line.purchaseReturnOrderId;

    const order = await service.getPurchaseReturnOrder(client, orderId);
    if (isPurchaseReturnOrderLocked(order.data?.status)) {
      return ctx.error(
        "rule",
        "Cannot modify a completed or cancelled return order."
      );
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
      return ctx.error(
        "notFound",
        "This line does not belong to this return order"
      );
    }

    if (order.data?.status !== "Draft") {
      const locked = lockedReturnLineField(line, existing.data);
      if (locked) {
        return ctx.error("rule", `${locked} is locked after confirmation`);
      }
    }

    const update = await service.upsertPurchaseReturnOrderLine(client, {
      ...line,
      id: lineId,
      updatedBy: ctx.auditUserId
    });
    if (update.error) {
      return ctx.error(
        "internal",
        "Failed to update return order line",
        update.error
      );
    }

    const set = await service.setPurchaseReturnOrderLineTrackedEntities(
      client,
      lineId,
      companyId,
      trackedEntityIds ?? [],
      ctx.auditUserId
    );
    if (set.error) {
      return ctx.error("internal", "Failed to set tracked entities", set.error);
    }
    return { id: lineId };
  }
});

export const activateLease = defineServiceFn({
  publish: true,
  title: "Activate a Draft lease",
  description: `Classifies and measures each leased asset, posts the commencement journal
(or the opening balance, for a lease that commenced before the accounting
cutover) and writes the monthly schedule, in one transaction. Refused for a
lease that is not Draft, has no asset, an asset with no payment row, a
currency other than the base currency, or a Skipped payment no opening
balance holds.`,
  output: rows.lease.pick({ leaseId: true }).meta({ table: "lease" }),
  input: z.object({ leaseId: z.string() }),
  permission: { "purchasing.leases": "Edit" },

  async run(ctx, { leaseId }) {
    const refused = await service.postLease(
      ctx,
      { type: "activate", leaseId },
      "Failed to activate lease"
    );
    return refused ?? { leaseId };
  }
});

export const cancelLease = defineServiceFn({
  publish: "destructive",
  title: "Cancel an Active lease",
  description: `Undoes an activation: voids its commencement or opening journal and deletes
the schedule. Refused for a Draft (delete it instead), and for a lease with
a Modify, Terminate or Purchase, an invoiced payment, or a posted or held
lease run month.`,
  output: rows.lease.pick({ leaseId: true }).meta({ table: "lease" }),
  input: z.object({ leaseId: z.string() }),
  permission: { "purchasing.leases": "Edit" },

  async run(ctx, { leaseId }) {
    const refused = await service.postLease(
      ctx,
      { type: "cancel", leaseId },
      "Failed to cancel lease"
    );
    return refused ?? { leaseId };
  }
});

export const modifyLease = defineServiceFn({
  publish: true,
  title: "Modify an Active lease from an effective date",
  description: `Updates the term, rate, frequency and escalation, cuts each active asset's
remaining payments again at the payment in \`lines\`, remeasures each
capitalized asset, posts the adjustment and rewrites the unposted schedule,
in one transaction. The effective date must start a lease month and a
payment period, after every posted lease run month.`,
  output: rows.lease.pick({ leaseId: true }).meta({ table: "lease" }),
  input: leaseModifyValidator.safeExtend({ leaseId: z.string() }),
  permission: { "purchasing.leases": "Edit" },

  async run(ctx, { leaseId, notes, ...terms }) {
    const refused = await service.postLease(
      ctx,
      { type: "modify", leaseId, ...terms, notes: notes ?? null },
      "Failed to modify lease"
    );
    return refused ?? { leaseId };
  }
});

export const terminateLeaseLine = defineServiceFn({
  publish: "destructive",
  title: "Terminate one leased asset early",
  description: `Deletes its Pending payments after the date, adds a Termination Penalty
payment of \`penaltyAmount\`, posts the derecognition with its gain or loss,
and sets the asset Terminated; the lease ends with its last asset. The
date must end a payment period, on or after the commencement.`,
  output: z.object({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  input: leaseTerminateValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: { "purchasing.leases": "Edit" },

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

export const purchaseLeaseLine = defineServiceFn({
  publish: true,
  title: "Exercise a leased asset's purchase option",
  description: `Posts the purchase, adds an Active fixed asset of \`fixedAssetClassId\` at
the asset's location, and sets the leased asset Purchased. Refused for a
Short-Term asset, and one with neither a purchase option nor ownership
transfer.`,
  output: z.object({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  input: leasePurchaseValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: { "purchasing.leases": "Edit" },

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
export const overrideLeaseLineClassification = defineServiceFn({
  publish: true,
  title: "Override a Draft lease asset's classification",
  description: `Sets the asset Operating or Finance whatever the five tests say, with the
reason; activation keeps it. Only while the lease is Draft. Audit logged.`,
  output: z.object({
    leaseLineId: z.string(),
    classification: z.enum(["Finance", "Operating"])
  }),
  input: leaseClassificationValidator.extend({
    leaseId: z.string(),
    leaseLineId: z.string()
  }),
  permission: { "accounting.leases": "Edit" },

  async run(ctx, { leaseId, leaseLineId, classification, reason }) {
    const refused = await service.writeClassificationOverride(ctx, {
      leaseId,
      leaseLineId,
      override: { classification, reason }
    });
    return refused ?? { leaseLineId, classification };
  }
});

export const removeLeaseLineClassificationOverride = defineServiceFn({
  publish: true,
  title: "Remove a Draft lease asset's classification override",
  description: `The five tests decide the classification again. Only while the lease is
Draft. Audit logged.`,
  output: z.object({
    leaseLineId: z.string()
  }),
  input: z.object({ leaseId: z.string(), leaseLineId: z.string() }),
  permission: { "accounting.leases": "Edit" },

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

export const updatePurchaseOrders = defineServiceFn({
  publish: true,
  title: "Change one field of purchase orders",
  description: `The purchase order properties panel's edit; \`value\` null clears the field
(an empty \`supplierId\` changes nothing). A new \`supplierId\` on one order
takes the supplier's currency and today's rate; a new \`currencyCode\` takes
today's rate (refused when there is none). \`receiptRequestedDate\`,
\`receiptPromisedDate\`, \`locationId\` and \`deliveryDate\` are the delivery's;
a new date also moves the lines still on the order's previous one. Refused
on an order in Needs Approval, Completed or Closed, except for
\`deliveryDate\`; \`supplierId\` and \`currencyCode\` are also refused on a
released order. \`receiptPromisedDate\` is refused once the order is fully
received (To Invoice, Completed or Closed). A new \`exchangeRate\` on a
released order that takes it above its approved amount sends it back to
Needs Approval.`,
  output: z.object({
    ids: z.array(z.string())
  }),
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
  permission: { "purchasing.purchaseOrders": "Edit" },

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
        if (statuses instanceof CarbonError) return statuses;
        const refusal = statuses
          .map(purchaseOrderPromisedDateRefusal)
          .find((message) => message !== null);
        if (refusal) return ctx.error("rule", refusal);
      } else if (field !== "deliveryDate") {
        const statuses = await service.statusesOf(ctx, "purchaseOrder", ids);
        if (statuses instanceof CarbonError) return statuses;
        const refusal = statuses
          .map((status) =>
            purchaseOrderEditRefusal(status, {
              changesSupplierOrCurrency:
                field === "supplierId" || field === "currencyCode"
            })
          )
          .find((message) => message !== null);
        if (refusal) return ctx.error("rule", refusal);
      }

      const failed = (error: unknown) =>
        ctx.error("internal", "Failed to update the purchase order", error);

      if (isPurchaseOrderDateField(field)) {
        // One transaction: the lines compare against the order's previous date,
        // so they are written before the delivery row changes it.
        const saved = await ctx
          .transaction(async (tx) => {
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
          })
          .catch(failed);
        return saved instanceof CarbonError ? saved : { ids };
      }

      if ((purchaseOrderDeliveryFields as readonly string[]).includes(field)) {
        const delivery = await client
          .from("purchaseOrderDelivery")
          .update(unchecked({ [field]: value, ...stamp() }))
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
              return ctx.error("rule", rate.error.message, rate.error);
            patch = { ...patch, currencyCode, exchangeRate: rate.data };
          }
        }
      } else if (field === "currencyCode" && value) {
        const rate = await getExchangeRate(client, companyId, value);
        if (rate.error)
          return ctx.error("rule", rate.error.message, rate.error);
        patch = { currencyCode: value, exchangeRate: rate.data };
      } else {
        patch = unchecked({ [field]: value ? value : null });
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
      const priorVersions = await service
        .getPurchaseOrderVersions(ctx.asSystem.pg, companyId, amendableIds)
        .catch((error: unknown) => failed(error));
      if (priorVersions instanceof CarbonError) return priorVersions;

      const update = await client
        .from("purchaseOrder")
        .update({ ...patch, ...stamp() })
        .in("id", ids)
        .eq("companyId", companyId);
      if (update.error) return failed(update.error);

      for (const order of before?.data?.values() ?? []) {
        if (!isPurchaseOrderAmendable(order.status)) continue;
        await service
          .settlePurchaseOrderAmendment(
            ctx.asSystem.pg,
            ctx.asSystem.supabase,
            {
              companyId,
              userId: ctx.auditUserId,
              purchaseOrderId: order.id,
              previousTotal: order.total,
              priorVersion: priorVersions.get(order.id)
            }
          )
          .catch((error) =>
            logger.error(
              "Failed to settle the approval of an edited purchase order",
              { companyId, purchaseOrderId: order.id, error }
            )
          );
      }
      return { ids };
    });
  }
});

export const updatePurchaseOrderLineDate = defineServiceFn({
  publish: true,
  title: "Change one date of a purchase order line",
  description: `The requested date is refused once the order is released, the promised date
once the line or the order is received; the delivery date can always be
corrected.`,
  output: z.object({
    lineId: z.string()
  }),
  input: z.object({
    lineId: z.string().min(1).describe("The purchase order line's id."),
    field: z
      .enum(purchaseOrderLineDateFields)
      .describe(
        "Which date: `requiredDate`, `promisedDate` or `receivedDate`."
      ),
    value: z
      .string()
      .refine(isIsoDate, "Use a YYYY-MM-DD date")
      .nullable()
      .describe("The date, `YYYY-MM-DD`, or null to clear it.")
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },

  async run(ctx, { lineId, field, value }) {
    const companyId = ctx.company.id;
    const db = ctx.asSystem.pg;
    const failed = (error: unknown) =>
      ctx.error("internal", "Failed to update the purchase order line", error);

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
      .executeTakeFirst()
      .catch(failed);
    if (line instanceof CarbonError) return line;
    if (!line) return ctx.error("notFound", "Purchase order line not found");

    const refusal = purchaseOrderLineDateRefusal(field, line);
    if (refusal) return ctx.error("rule", refusal);

    const updated = await db
      .updateTable("purchaseOrderLine")
      .set({
        [field]: value,
        updatedBy: ctx.auditUserId,
        updatedAt: datetime.timestamp()
      })
      .where("id", "=", lineId)
      .where("companyId", "=", companyId)
      .execute()
      .catch(failed);
    return updated instanceof CarbonError ? updated : { lineId };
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
    customFields: z.record(z.string(), z.unknown()).optional()
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },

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
      const saved = await ctx
        .transaction(async (tx) => {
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
        })
        .catch((error: unknown) =>
          ctx.error(
            "internal",
            "Failed to update purchase order delivery",
            error
          )
        );
      return saved instanceof CarbonError ? saved : { id };
    });
  }
});

export const deletePurchaseOrders = defineServiceFn({
  publish: "destructive",
  title: "Delete purchase orders",
  description: `Deletes the Draft and Planned orders, and the Needs Approval orders the
caller requested (their pending approval requests are cancelled first),
and skips the rest: an approver rejects an order instead of deleting it.
Refused, with the first order's reason, when none could be deleted.

Returns \`purchaseOrderIds\`, the orders deleted, and \`skipped\`, how many were not.`,
  output: z.object({
    purchaseOrderIds: z.array(z.string()),
    skipped: z.number()
  }),
  input: z.object({ purchaseOrderIds: z.array(z.string()).min(1) }),
  permission: { "purchasing.purchaseOrders": "Full" },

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
      return ctx.error(
        "internal",
        "Failed to read the purchase orders",
        orders.error
      );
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
      return ctx.error(
        "internal",
        "Failed to read the approval requests",
        pending.error
      );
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
      if (!refused) return ctx.error("notFound", "Purchase order not found");
      if (refused.refusal === "status") {
        return ctx.error(
          "rule",
          `Cannot delete purchase order with status "${refused.status ?? "unknown"}". Only Draft, Planned, or Needs Approval (if you're the requester) purchase orders can be deleted.`
        );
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
      return ctx.error(
        "forbidden",
        isApprover
          ? "Please reject the approval request instead of deleting"
          : "You do not have permission to delete this purchase order"
      );
    }

    // Each order is deleted only in the status it was checked in: one sent
    // for approval since it was read as a Draft stays, with its request.
    const deletableByStatus = groupBy(
      orders.data.filter((order) => deletable.includes(order.id)),
      (order) => order.status!
    );
    // One transaction: a delete that fails (an invoice line still names the
    // order) must leave its approval requests pending.
    const removed = await ctx
      .transaction(async (tx) => {
        const rows = await tx.asSystem.pg
          .deleteFrom("purchaseOrder")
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
      })
      .catch((err) =>
        ctx.error("internal", "Failed to delete purchase orders", err)
      );
    if (removed instanceof CarbonError) return removed;
    const deleted = (removed.data ?? []).map((order) => order.id);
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
 * an Admin, give a reason and type the order's number. Nothing is deleted
 * here: the request and its `approvalRequest` (type
 * `purchaseOrderForceDelete`) are opened, and the other Admins are notified.
 * Another Admin approves it with `decidePurchaseOrderForceDelete`, which also
 * reverses the order's receipts. Refused while a shipment, invoice or
 * prepayment still names the order (`purchaseOrderForceDeleteBlockerMessage`),
 * while a receipt is being posted, or when stock a receipt brought in was
 * since used (it cannot be un-received). One open request per order.
 *
 * @returns `requestId`, the new request.
 */
export const requestPurchaseOrderForceDelete = defineServiceFn({
  input: z.object({
    purchaseOrderId: z.string().min(1),
    reason: z
      .string()
      .trim()
      .min(PURCHASE_ORDER_FORCE_DELETE_MIN_REASON_LENGTH),
    confirmation: z.string()
  }),
  permission: { "purchasing.purchaseOrders": "Full" },

  async run(ctx, { purchaseOrderId, reason, confirmation }) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    if (!(await isCompanyAdmin(ctx.asSystem.supabase, companyId, userId))) {
      return ctx.error("forbidden", NOT_ADMIN_FORCE_DELETE);
    }

    const order = await db
      .selectFrom("purchaseOrder")
      .select(["id", "purchaseOrderId", "status"])
      .where("id", "=", purchaseOrderId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!order) return ctx.error("notFound", "Purchase order not found");

    if (
      !isPurchaseOrderForceDeleteConfirmed(confirmation, order.purchaseOrderId)
    ) {
      return ctx.error(
        "validation",
        `Type ${order.purchaseOrderId} to confirm the force delete`
      );
    }

    const blocked = purchaseOrderForceDeleteBlockerMessage(
      await service.getPurchaseOrderForceDeleteBlockers(db, {
        companyId,
        purchaseOrderId
      })
    );
    if (blocked) return ctx.error("rule", blocked);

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
    if (receiptRefusal) return ctx.error("rule", receiptRefusal);

    let requestId: string;
    try {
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
            createdBy: userId
          })
          .execute();
        return request;
      });
      if (!opened.data) {
        return ctx.error("internal", "Failed to request the force delete");
      }
      requestId = opened.data.id;
    } catch (err) {
      return isUniqueViolation(err)
        ? ctx.error(
            "conflict",
            "A force delete of this purchase order is already waiting for approval"
          )
        : ctx.error("internal", "Failed to request the force delete", err);
    }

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
      requestedBy: userId
    });

    return { requestId };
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
  permission: { "purchasing.purchaseOrders": "Full" },

  async run(ctx, { requestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const isAdmin = await isCompanyAdmin(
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
    if (!isAdmin) return ctx.error("forbidden", NOT_ADMIN_FORCE_DELETE);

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
      const claimed = await service.claimPurchaseOrderForceDeleteRequest(
        system,
        { companyId, requestId, userId }
      );
      const pending = await system
        .selectFrom("purchaseOrderForceDeleteRequest")
        .select(["status", "requestedBy", "purchaseOrderId"])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .executeTakeFirst();
      if (!pending) {
        return ctx.error("notFound", "Force delete request not found");
      }
      if (!claimed) {
        return ctx.error(
          "rule",
          purchaseOrderForceDeleteApprovalRefusal({
            status: pending.status,
            requestedBy: pending.requestedBy,
            userId,
            isAdmin
          }) ?? "This force delete request can no longer be approved"
        );
      }

      try {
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
              ? ctx.error(
                  "rule",
                  `${receipt.readableId} could not be reversed: ${voided.error.message}`
                )
              : ctx.error(
                  "internal",
                  `Failed to reverse ${receipt.readableId}`,
                  voided.error
                );
          }
        }
        reversal = await service.resolveForceDeleteReversalAccounting(system, {
          companyId,
          userId
        });
      } catch (error) {
        await release();
        throw error;
      }
    }

    const settled = await ctx
      .transaction(async (tx) => {
        const db = tx.asSystem.pg;
        const request = await db
          .selectFrom("purchaseOrderForceDeleteRequest")
          .select([
            "id",
            "status",
            "requestedBy",
            "purchaseOrderId",
            "purchaseOrderReadableId",
            "decidedBy"
          ])
          .where("id", "=", requestId)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        if (!request) {
          return ctx.error("notFound", "Force delete request not found");
        }
        if (decision === "approve") {
          if (request.status !== "Approving" || request.decidedBy !== userId) {
            return ctx.error(
              "conflict",
              "This force delete request is no longer being approved by you"
            );
          }
        } else {
          const refusal = purchaseOrderForceDeleteApprovalRefusal({
            status: request.status,
            requestedBy: request.requestedBy,
            userId,
            isAdmin
          });
          if (refusal) return ctx.error("rule", refusal);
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
          return ctx.error(
            "conflict",
            "This force delete request is no longer waiting for approval"
          );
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
            return ctx.error(
              "conflict",
              "This purchase order no longer exists"
            );
          }

          // Step 2: reverse what the void left, and delete the drafts.
          if (!reversal)
            throw new Error("Force delete accounting not resolved");
          await assertPostingStatusUnchanged(
            db,
            companyId,
            reversal.accounting.postingStatus
          );
          const receipts = await service.getPurchaseOrderForceDeleteReceipts(
            db,
            {
              companyId,
              purchaseOrderId,
              lock: true
            }
          );
          const reversible = await service.forceDeleteReceiptRefusal(db, {
            companyId,
            receipts,
            afterVoid: true
          });
          if (reversible.refusal !== null) {
            return ctx.error("rule", reversible.refusal);
          }
          const plan = reversible.plan;
          try {
            await service.reverseReceiptsByAdjustment(db, {
              companyId,
              userId,
              purchaseOrderId,
              purchaseOrderReadableId: request.purchaseOrderReadableId,
              receipts: receipts.filter(
                (receipt) => receipt.status === "Posted"
              ),
              removals: plan.removals,
              reversal
            });
          } catch (error) {
            // A stock rule raised by the database (held stock, a picked Put
            // Away): a refusal in words for the person, as the void gives it.
            const raised = raisedMessage(error);
            if (raised) {
              return ctx.error("rule", `Cannot force delete: ${raised}`);
            }
            if (error instanceof InvalidInputError) {
              return ctx.error("rule", error.message);
            }
            throw error;
          }
          const drafts = receipts.filter(
            (receipt) => receipt.status === "Draft"
          );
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
          if (blocked) return ctx.error("rule", blocked);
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
          .execute();

        if (decision === "approve" && request.purchaseOrderId) {
          await service.cancelPendingApprovals(db, {
            companyId,
            userId,
            purchaseOrderIds: [request.purchaseOrderId]
          });
          await db
            .deleteFrom("purchaseOrder")
            .where("id", "=", request.purchaseOrderId)
            .where("companyId", "=", companyId)
            .execute();
        }
        return request;
      })
      .catch(async (error: unknown) => {
        await release();
        throw error;
      });
    if (settled.error) {
      await release();
      return settled.error;
    }
    const request = settled.data;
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
  permission: { "purchasing.purchaseOrders": "Full" },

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
        return ctx.error("notFound", "Force delete request not found");
      }
      const refusal = purchaseOrderForceDeleteWithdrawRefusal({
        intent: "cancel",
        status: request.status,
        requestedBy: request.requestedBy,
        userId,
        isAdmin
      });
      if (refusal) return ctx.error(isAdmin ? "rule" : "forbidden", refusal);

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
        .execute();
      await db
        .updateTable("approvalRequest")
        .set({ status: "Cancelled", updatedBy: userId, updatedAt: now })
        .where("documentType", "=", "purchaseOrderForceDelete")
        .where("documentId", "=", requestId)
        .where("companyId", "=", companyId)
        .where("status", "=", "Pending")
        .execute();
      return request;
    });
    if (settled.error) return settled.error;

    await service.auditForceDelete(ctx, {
      purchaseOrderId: settled.data.purchaseOrderId ?? requestId,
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
export const reopenPurchaseOrder = defineServiceFn({
  publish: true,
  title: "Reopen a purchase order",
  description: `Moves the order back to Draft (from the order page) or Planned (from the
planning pages: Draft is not MRP supply). Reopening a released order needs
Full on Purchase Orders. Pending approval requests are cancelled; an order
that needs approval can be reopened only by its requester or an approver.
With \`createRevision\`, a released order is reopened as its next revision
(refused for an order never released). Reopening to Planned runs MRP for
the order unless it already was supply.`,
  output: z.object({
    purchaseOrderId: z.string(),
    status: z.enum(["Draft", "Planned"]),
    revision: z.boolean()
  }),
  input: z.object({
    purchaseOrderId: z.string(),
    status: z.enum(PURCHASE_ORDER_REOPEN_STATUSES),
    createRevision: z.boolean().default(false)
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },

  async run(ctx, { purchaseOrderId, status, createRevision }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const current = await ctx.asCaller.supabase
      .from("purchaseOrder")
      .select("status, orderDate")
      .eq("id", purchaseOrderId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (current.error) {
      return ctx.error(
        "internal",
        "Failed to read the purchase order",
        current.error
      );
    }
    if (!current.data) return ctx.error("notFound", "Purchase order not found");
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
      return ctx.error("rule", "Only a released purchase order can be revised");
    }
    if (
      isPurchaseOrderLocked(currentStatus) &&
      !ctx.can({ "purchasing.purchaseOrders": "Full" })
    ) {
      return ctx.error(
        "forbidden",
        "Reopening a released purchase order needs permission to delete purchase orders"
      );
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
        return ctx.error(
          "internal",
          "Failed to read the approval requests",
          latest.error
        );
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
        return ctx.error(
          "forbidden",
          "You do not have permission to reopen this purchase order"
        );
      }
    }
    // One transaction: a reopen that fails leaves the requests pending.
    const reopened = await ctx
      .transaction(async (tx) => {
        if (currentStatus === "Needs Approval" || currentStatus === "Closed") {
          await service.cancelPendingApprovals(tx.asSystem.pg, {
            companyId,
            userId,
            purchaseOrderIds: [purchaseOrderId]
          });
        }
        if (!createRevision) {
          await service.setPurchaseOrderStatus(tx.asSystem.pg, {
            id: purchaseOrderId,
            companyId,
            status,
            assignee: undefined,
            updatedBy: userId
          });
          return false;
        }
        const rows = await service.reopenPurchaseOrderAsRevision(
          tx.asSystem.pg,
          { id: purchaseOrderId, companyId, updatedBy: userId, status }
        );
        return rows === 0
          ? tx.error(
              "conflict",
              "Only a released purchase order can be revised"
            )
          : true;
      })
      .catch((err) =>
        ctx.error(
          "internal",
          createRevision
            ? "Failed to create revision"
            : "Failed to update purchasing order status",
          err
        )
      );
    if (reopened instanceof CarbonError) return reopened;
    if (reopened.error) return reopened.error;
    if (reopened.data) return { purchaseOrderId, status, revision: true };

    // Planned makes the lines MRP supply. An order that already was supply
    // changes nothing MRP reads, so the reopen does not wait on a run.
    if (status === "Planned" && !MRP_SUPPLY_STATUSES.has(currentStatus ?? "")) {
      await runMRP(ctx.asSystem.supabase, ctx.asSystem.pg, {
        type: "purchaseOrder",
        id: purchaseOrderId,
        companyId,
        userId
      });
    }
    return { purchaseOrderId, status, revision: false };
  }
});

export const closePurchaseOrderAndApprovals = defineServiceFn({
  publish: "destructive",
  title: "Close a purchase order",
  description: `Sets the order Closed and clears its assignee; nothing more is received or
invoiced against it. Its pending approval requests are cancelled. Needs
permission to update and to delete purchase orders.`,
  output: rows.purchaseOrder
    .pick({ purchaseOrderId: true })
    .meta({ table: "purchaseOrder" }),
  input: z.object({ purchaseOrderId: z.string() }),
  // The status write runs as the system: update is what RLS demanded of it.
  permission: { "purchasing.purchaseOrders": "Full" },

  async run(ctx, { purchaseOrderId }) {
    const owned = await refuseUnlessOwned(ctx, "purchaseOrder", {
      id: purchaseOrderId
    });
    if (owned) return owned;

    // One transaction: a close that fails leaves the requests pending.
    const closed = await ctx
      .transaction(async (tx) => {
        const requests = await service.cancelPendingApprovals(tx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          purchaseOrderIds: [purchaseOrderId]
        });
        await service.setPurchaseOrderStatus(tx.asSystem.pg, {
          id: purchaseOrderId,
          companyId: ctx.company.id,
          status: "Closed",
          assignee: null,
          updatedBy: ctx.auditUserId
        });
        return requests.length;
      })
      .catch((err) =>
        ctx.error("internal", "Failed to update purchasing order status", err)
      );
    if (closed instanceof CarbonError) return closed;
    if (closed.data) {
      logger.info("Cancelled pending approval requests when closing", {
        companyId: ctx.company.id,
        purchaseOrderId,
        count: closed.data
      });
    }
    return { purchaseOrderId };
  }
});
const purchaseOrderNotification = {
  notification: z.enum(["Email", "None"]).optional(),
  supplierContact: z.string().optional(),
  cc: z.array(z.string()).optional(),
  /** The PDF's and email's locale (BCP 47); en-US when absent. */
  locale: z.string().optional()
};

export const finalizePurchaseOrderAndNotify = defineServiceFn({
  publish: true,
  title: "Finalize a purchase order",
  description: `Refused when the company requires a reachable supplier contact and the
supplier has none, or requires approved suppliers and this one is not
Active. The order gets its status from its lines and today's order date.
When the company's approval rule covers its total (a planning order skips
it if the company allows), it goes to Needs Approval instead: an approval
request is opened and the approvers notified, and nothing else happens
until it is approved. Otherwise the supplier prices are updated (when the
company does that on finalize), the PDF is stored as a document, and with
\`notification\` Email the supplier contact gets it with the interaction's
files and the default attachments (refused over the attachment limit).
Every line charged to a project is checked against the project's budget
as a new commitment: a Block project refuses the finalize, a Warn project
finalizes and the overrun comes back as \`budgetWarning\`.`,
  output: z.object({
    purchaseOrderId: z.string(),
    needsApproval: z.boolean(),
    budgetWarning: z.string().nullable()
  }),
  input: z
    .object({ purchaseOrderId: z.string(), ...purchaseOrderNotification })
    .refine((d) => (d.notification === "Email" ? !!d.supplierContact : true), {
      message: "Supplier contact is required for email",
      path: ["supplierContact"]
    }),
  // Submitting for approval writes as the system: update is what RLS
  // demanded of that status write.
  permission: { "purchasing.purchaseOrders": "Edit" },

  async run(
    ctx,
    { purchaseOrderId, notification, supplierContact, cc, locale }
  ) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const purchaseOrder = await service.getPurchaseOrder(
      system,
      purchaseOrderId
    );
    if (purchaseOrder.error) {
      return ctx.error(
        "internal",
        "Failed to get purchase order",
        purchaseOrder.error
      );
    }
    if (purchaseOrder.data.companyId !== companyId) {
      return ctx.error("notFound", "Purchase order not found");
    }

    const line = await ctx.asSystem.pg
      .selectFrom("purchaseOrderLine")
      .select("id")
      .where("companyId", "=", companyId)
      .where("purchaseOrderId", "=", purchaseOrderId)
      .limit(1)
      .executeTakeFirst();
    if (!line) {
      return ctx.error(
        "rule",
        "Add at least one line before you finalize this purchase order."
      );
    }

    if (notification === "Email" && !supplierContact) {
      return ctx.error("validation", "Supplier contact is required for email");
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
      return ctx.error(
        "validation",
        "The supplier contact has no email address. Pick another contact, or send without email."
      );
    }

    const contactRule = await checkPartyContactRequirement(
      ctx.asCaller.supabase,
      companyId,
      { kind: "supplier", id: purchaseOrder.data.supplierId }
    );
    if (contactRule) return ctx.error("rule", contactRule);

    const promisedDateRule = await service.requiredPromisedDateRefusal(
      ctx,
      purchaseOrderId
    );
    if (promisedDateRule) return ctx.error("rule", promisedDateRule);

    if (
      purchaseOrder.data.supplierId &&
      (await isApprovalRequired(system, "supplier", companyId))
    ) {
      const supplier = await service.getSupplier(
        system,
        purchaseOrder.data.supplierId
      );
      if (supplier.data?.status !== "Active") {
        return ctx.error(
          "rule",
          "Cannot finalize: supplier is not approved (Active)"
        );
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
    const budget = await checkProjectBudget(
      ctx.asSystem.pg,
      ctx.asCaller.supabase,
      {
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
      }
    );
    if (budget.status === "block") return ctx.error("rule", budget.message);
    const budgetWarning = budget.status === "warn" ? budget.message : null;

    // The PDF, the email and the prices wait for the approval. The order is
    // never released first: the status and the request are one transaction,
    // so it cannot be left released with no approval.
    if (approvalRequired) {
      const orderDate = datetime
        .today(await getCompanyTimeZone(system, companyId))
        .toString();
      const submitted = await ctx
        .transaction((tx) =>
          service.submitPurchaseOrderForApproval(tx.asSystem.pg, {
            id: purchaseOrderId,
            companyId,
            userId,
            amount,
            orderDate
          })
        )
        .catch((err) =>
          ctx.error(
            "internal",
            "Failed to submit the purchase order for approval",
            err
          )
        );
      if (submitted instanceof CarbonError) return submitted;
      trackWorkEvent(
        "purchase_order_finalized",
        { companyId, userId, purchaseOrderId, stage: "gated" },
        { discriminator: "gated" }
      );

      if (submitted.data) {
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
          }).catch((e) =>
            logger.error("Failed to trigger approval notification", {
              error: e
            })
          );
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
      return ctx.error(
        "internal",
        "Failed to finalize purchase order",
        finalize.error
      );
    }
    trackWorkEvent(
      "purchase_order_finalized",
      { companyId, userId, purchaseOrderId, stage: "committed" },
      { discriminator: "committed" }
    );

    await service.updatePricesOnFinalize(ctx, purchaseOrderId);

    const pdf = await service.attachPurchaseOrderPdf(ctx, {
      purchaseOrder: purchaseOrder.data,
      locale: locale ?? "en-US"
    });
    if (pdf instanceof CarbonError) return pdf;

    if (notification === "Email" && supplierContact) {
      try {
        const email = await service.purchaseOrderEmail(ctx, {
          purchaseOrderId,
          supplierContactId: supplierContact,
          locale: locale ?? "en-US"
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
              defaults.map((file) => ({ filename: file.name, path: file.path }))
            ))
          ];
          const totalKb = attachments.length
            ? pdf.size + defaults.reduce((sum, r) => sum + (r.size ?? 0), 0)
            : 0;
          if (totalKb > PO_EMAIL_ATTACHMENT_LIMIT_MB * 1024) {
            return ctx.error(
              "rule",
              `Total attachments exceed ${PO_EMAIL_ATTACHMENT_LIMIT_MB} MB limit`
            );
          }
          await trigger("send-email", {
            document: true,
            to: email.to,
            cc: cc?.length ? cc : undefined,
            from: email.from,
            subject: email.subject,
            html: email.html,
            text: email.text,
            attachments: attachments.length ? attachments : undefined,
            companyId
          });
        }
      } catch (err) {
        return ctx.error("internal", "Failed to send email", err);
      }
    }
    return { purchaseOrderId, needsApproval: false, budgetWarning };
  }
});

export const decidePurchaseOrderApproval = defineServiceFn({
  publish: true,
  title: "Approve or reject a purchase order's pending approval request",
  description: `Only an approver whose tier covers the order's amount may decide. The
requester is notified, and so are the approvers of every lower tier. An
approved order is released: the supplier prices are updated (when the
company does that on finalize), the PDF is stored as a document, and with
\`notification\` Email the supplier contact gets it. Those follow-ups are
logged when they fail; the decision stands. Rejecting the request for an
edit of a released order puts back the version that was approved; when
that version can no longer be written, the order is left Rejected with the
edited values and \`warning\` says so.`,
  output: z.object({
    purchaseOrderId: z.string(),
    decision: z.enum(["Approved", "Rejected"]),
    warning: z.string().nullable()
  }),
  input: z
    .object({
      purchaseOrderId: z.string(),
      approvalRequestId: z.string().min(1),
      decision: z.enum(["Approved", "Rejected"]),
      ...purchaseOrderNotification
    })
    .refine((d) => (d.notification === "Email" ? !!d.supplierContact : true), {
      message: "Supplier contact is required for email",
      path: ["supplierContact"]
    }),
  permission: { "purchasing.purchaseOrders": "Edit" },

  async run(ctx, input) {
    const { purchaseOrderId, approvalRequestId, decision } = input;
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const request = await getLatestApprovalRequestForDocument(
      system,
      "purchaseOrder",
      purchaseOrderId
    );
    // The request must be this order's pending one AND this company's.
    if (
      !request.data ||
      request.data.id !== approvalRequestId ||
      request.data.companyId !== companyId
    ) {
      return ctx.error("notFound", "Approval request not found");
    }
    const canApprove = await canApproveRequest(
      system,
      {
        amount: request.data.amount,
        documentType: request.data.documentType,
        companyId
      },
      userId
    );
    if (!canApprove) {
      return ctx.error(
        "forbidden",
        "You do not have permission to approve this request"
      );
    }

    // The date can be cleared while the order waits for approval.
    if (decision === "Approved") {
      const promisedDateRule = await service.requiredPromisedDateRefusal(
        ctx,
        purchaseOrderId
      );
      if (promisedDateRule) return ctx.error("rule", promisedDateRule);
    }

    if (
      decision === "Approved" &&
      input.notification === "Email" &&
      !input.supplierContact
    ) {
      return ctx.error("validation", "Supplier contact is required for email");
    }

    if (
      decision === "Approved" &&
      input.notification === "Email" &&
      input.supplierContact &&
      !(await service.supplierContactHasEmail(
        system,
        input.supplierContact,
        companyId
      ))
    ) {
      return ctx.error(
        "validation",
        "The supplier contact has no email address. Pick another contact, or send without email."
      );
    }

    // An edit's rejection puts back the version that was approved.
    const rejected =
      decision === "Rejected"
        ? await service.rejectPurchaseOrderApproval(ctx.asSystem.pg, {
            approvalRequestId,
            purchaseOrderId,
            companyId,
            userId
          })
        : null;
    const decided =
      rejected ??
      (await approveRequest(ctx.asSystem.pg, approvalRequestId, userId));
    if (decided.error && "code" in decided.error) {
      return ctx.error("validation", decided.error.message);
    }
    if (decided.error) {
      return ctx.error(
        "internal",
        decided.error.message ?? "Failed to process approval decision",
        decided.error
      );
    }

    const event =
      decision === "Approved"
        ? NotificationEvent.ApprovalApproved
        : NotificationEvent.ApprovalRejected;
    const requestedBy = request.data.requestedBy;
    if (requestedBy && requestedBy !== userId) {
      await trigger("notify", {
        event,
        companyId,
        documentId: purchaseOrderId,
        documentType: "purchaseOrder",
        recipient: { type: "user", userId: requestedBy },
        from: userId
      }).catch((e) =>
        logger.error("Failed to trigger approval decision notification", {
          error: e
        })
      );
    }
    // The approvers of every lower tier see spend that bypassed their tier.
    try {
      const lowerTier = await getLowerTierApproverUserIds(
        system,
        "purchaseOrder",
        companyId,
        request.data.amount ?? undefined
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
    } catch (e) {
      logger.error(
        "Failed to trigger lower-tier spend notification for purchase order",
        { error: e }
      );
    }

    if (decision === "Approved") {
      await service.releaseApprovedPurchaseOrder(ctx, input);
    }
    // The rejection stands; the order is Rejected with the edit's values, and
    // someone has to correct the lines or reopen it.
    const warning =
      rejected?.data?.versionKept && !rejected.data.restored
        ? "Rejected, but the approved version could not be put back, so the order is Rejected with the edited values. Correct the lines, or reopen it."
        : null;
    return { purchaseOrderId, decision, warning };
  }
});
export const confirmReturnOrder = defineServiceFn({
  publish: true,
  title: "Confirm a purchase return order",
  description: `Moves a Draft return to To Ship after checking, under row locks, that no
line returns more than its source received, ordered or was invoiced. Then
stores the return's PDF as a document; when that fails the return stays
confirmed and \`warning\` says so.`,
  output: z.union([
    z.object({
      purchaseReturnOrderId: z.string(),
      warning: z.string()
    }),
    z.object({
      purchaseReturnOrderId: z.string(),
      warning: z.null()
    }),
    z.null()
  ]),
  input: z.object({
    purchaseReturnOrderId: z.string(),
    /** The PDF's locale (BCP 47); en-US when absent. */
    locale: z.string().optional()
  }),
  permission: { "purchasing.returns": "Edit" },

  async run(ctx, { purchaseReturnOrderId, locale }) {
    const system = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const order = await service.getPurchaseReturnOrder(
      system,
      purchaseReturnOrderId
    );
    if (order.error) {
      return ctx.error(
        "internal",
        "Failed to load purchase return order",
        order.error
      );
    }
    if (order.data.companyId !== companyId) {
      return ctx.error("notFound", "Purchase return order not found");
    }

    try {
      await service.confirmPurchaseReturnOrder(
        ctx.asSystem.pg,
        { id: purchaseReturnOrderId, companyId },
        userId
      );
    } catch (err) {
      return service.refusedBy(ctx, err, "Failed to confirm return order");
    }

    try {
      const pdf = await renderPurchaseReturnOrderPdf(ctx.asCaller.supabase, {
        companyId,
        companyGroupId: ctx.company.groupId,
        purchaseReturnOrderId,
        locale: locale ?? "en-US"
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
    } catch (err) {
      logger.error("Failed to attach the return order PDF", {
        companyId,
        purchaseReturnOrderId,
        error: err
      });
      return {
        purchaseReturnOrderId,
        warning: "Return order confirmed, but the PDF could not be generated"
      };
    }
    return { purchaseReturnOrderId, warning: null };
  }
});

export const orderPlannedPurchases = defineServiceFn({
  publish: true,
  title: "Order purchasing suggestions at a location",
  description: `The purchasing planning page's Order. Each suggested order with a supplier
and a period becomes a line on a Planned purchase order: one order per
supplier per week (\`planningPurchaseOrderWeek\`), reusing the supplier's open
Draft / Planned order at the location that covers only that week in the
supplier's currency, else a new one. An order for an item the purchase
order already has on the same date adds to that line. The quantity is
raised to the supplier part's minimum; the price is the supplier part's,
converted at today's rate (refused for a currency with no rate); the tax is
the supplier's. An item whose purchasing is blocked is skipped. An order
with a date that is not a real \`YYYY-MM-DD\` day is named in \`errors\`. An
order that starts (its order date, else its due date less the item's lead
time) before the location's today is refused and listed in \`refusedOrders\`
(item, segment and its index in the item's \`orders\`); the item's other
orders are still placed. An order joins an existing line only
when the line has the same conversion factor. The orders
raised keep their planning approval bypass, the supply forecast is
recorded, and the Order suggestions they answer are settled. The same
settle converts the Buy planned orders the new lines stand for: an order
with a \`plannedOrderId\` converts that planned order while it is still
Planned or Firm for the same item, location and segment; any other order
converts one of its week's planned orders by quantity.

Existing lines are changed with \`purchasing_updatePlanningPurchaseOrderLine\` or
\`purchasing_applyPlanningActions\`, never here. Refused when nothing could be
ordered; otherwise the problems are listed in \`errors\`.`,
  output: z.object({
    message: z.string(),
    processedItems: z.number(),
    totalItems: z.number(),
    purchaseOrders: z.array(
      z.object({
        id: z.string(),
        readableId: z.string()
      })
    ),
    refusedOrders: z.array(
      z.object({
        itemId: z.string(),
        planningSegmentId: z.string(),
        index: z.number()
      })
    ),
    warnings: z.array(z.string()),
    errors: z.array(z.string()).nullable()
  }),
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
      .describe(
        "One entry per planning row (item and netting segment), with the orders to place. An order's `plannedOrderId` names the Buy planned order it stands for (from the suggested orders); leave it out for an order the planner added."
      )
  }),
  permission: { "purchasing.purchaseOrders": "Create" },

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
      return ctx.error(
        "validation",
        "Existing orders are changed from the Open Orders list"
      );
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

    // Weeks are counted from the location's today, as the planning grid's are.
    const asOf = datetime.today(
      await getLocationTimeZone(client, locationId, companyId)
    );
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
      return ctx.error("notFound", "Item not found");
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
      return ctx.error("notFound", "Project not found");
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
      return ctx.error(
        "internal",
        "Failed to retrieve supplier information from database",
        suppliers.error
      );
    }
    if (supplierParts.error) {
      return ctx.error(
        "internal",
        "Failed to retrieve supplier part information from database",
        supplierParts.error
      );
    }
    if (company.error) {
      return ctx.error(
        "internal",
        "Failed to retrieve company information from database",
        company.error
      );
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
      return ctx.error(
        "internal",
        "Failed to retrieve supplier tax codes from database",
        supplierTaxes.error ?? taxCodes.error
      );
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
      return ctx.error(
        "internal",
        "Failed to retrieve open purchase orders from database",
        openPurchaseOrders.error
      );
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
        const week = planningPurchaseOrderWeek(entry.order.dueDate, asOf);
        ordersByWeek.set(week, [...(ordersByWeek.get(week) ?? []), entry]);
      }

      for (const [week, ordersInGroup] of ordersByWeek) {
        let purchaseOrder = findPlanningPurchaseOrder(
          candidatePurchaseOrders,
          { supplierId, currencyCode, week },
          asOf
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
      return ctx.error(
        "rule",
        problems.length === 0
          ? "There were no orders to place"
          : nothingOrderedMessage("orders", problems, errors.length === 0)
      );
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

export const updatePlanningPurchaseOrderLine = defineServiceFn({
  publish: true,
  title:
    "Change the quantity or due date of a purchase order line from planning",
  description: `The planning drawer's Open Orders cell. Only a line at \`locationId\`, on a
Draft or Planned order (not in approval, not sent), and for a due date only
when the supplier has promised none. The tax pair is restated with the
quantity.`,
  output: z.object({
    message: z.string()
  }),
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
  permission: { "purchasing.purchaseOrders": "Edit" },

  async run(ctx, { locationId, line }) {
    const companyId = ctx.company.id;
    const committed = () =>
      ctx.error(
        "conflict",
        "This purchase order is in approval or has been sent to the supplier. Change it on the order."
      );

    const target = await ctx.asSystem.supabase
      .from("purchaseOrderLine")
      .select(
        "id, locationId, promisedDate, purchaseOrder!purchaseOrderLine_purchaseOrderId_fkey!inner(id, status, purchaseOrderDelivery(receiptPromisedDate))"
      )
      .eq("id", line.id)
      .eq("companyId", companyId)
      .maybeSingle();
    if (target.error || !target.data) {
      return ctx.error(
        "notFound",
        "Purchase order line not found",
        target.error
      );
    }
    // The drawer lists one location's orders; a request for another
    // location's line did not come from it.
    if (target.data.locationId !== locationId) {
      return ctx.error(
        "conflict",
        "This purchase order line is for another location."
      );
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
      return ctx.error(
        "conflict",
        "The supplier has promised a date for this line. Change it on the order."
      );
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
      return ctx.error(
        "internal",
        "Failed to update purchase order line",
        saved.error
      );
    }
    // Sent or put in approval after the status check above.
    if (!saved.updated) return committed();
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

export const applyPlanningActions = defineServiceFn({
  publish: true,
  title: "Apply MRP's suggestions to their purchase order lines",
  description: `Each Open planning action is applied as it was suggested (the type, line,
quantity and date come from the stored action, never the caller):
Expedite and Defer move the line's required date, Increase and Decrease
its quantity, Cancel deletes the line (needs Full on Purchase Orders). \`type\`
\`apply\` takes any of them; the others only their own. An action on a Buy
planned order edits that order instead: Expedite / Defer set its due date
(the release date moves by the same days), Increase / Decrease its
quantity, and the order becomes Firm; Cancel deletes it; when any such
action applied, MRP runs once the batch is written. An action whose
order is in approval or sent, or whose date the supplier promised, is
listed in \`requiresManualAction\` to review on the order. With \`apply\`, an
Open Transfer or Borrow creates a Draft project stock transfer
(\`applyTransferPlanningActions\`, which needs Edit on Projects), returned
in \`transfers\`. The PO lines are written in one transaction, the planned
orders in another. Needs Edit on Purchase Orders or on Purchasing →
Material Planning; an action on a PO line needs the first, one on a
planned order the second, else it is listed in \`errors\`. Every read comes
before the first write, so once something is applied a later failure is
listed in \`errors\` and the answer still names what was applied. \`success\`
is false when an action failed or nothing could be applied.`,
  output: z.object({
    success: z.boolean(),
    message: z.string(),
    applied: z.array(z.string()),
    transfers: z.array(
      z.object({
        id: z.string(),
        projectStockTransferId: z.string()
      })
    ),
    requiresManualAction: z.array(
      z.object({
        id: z.string(),
        purchaseOrderId: z.string().nullable()
      })
    ),
    errors: z.array(z.string()).nullable()
  }),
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
        return ctx.error(
          "internal",
          "Failed to read planning actions",
          actionRows.error
        );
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
      let lineById: Map<string, PlanningLine>;
      try {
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
        lineById = new Map(lines.map((line) => [line.id, line]));
      } catch (err) {
        return ctx.error(
          "internal",
          "Failed to read the planning actions' purchase order lines",
          err
        );
      }

      const mayDeleteLines = ctx.can({ "purchasing.purchaseOrders": "Full" });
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
        canEditProjects: ctx.can({ "projects.projects": "Edit" })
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
      try {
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
      } catch (err) {
        logger.error(
          "Failed to apply planning actions to purchase order lines",
          {
            companyId,
            planningActionIds: toClaim.map((a) => a.planningActionId),
            error: err
          }
        );
        errors.push(
          `Failed to apply planning actions: ${
            err instanceof Error ? err.message : "unknown error"
          }`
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
export const dismissPurchasingPlanningActions = defineServiceFn({
  publish: true,
  title: "Dismiss purchasing suggestions",
  description: `Hides Open Buy planning actions from the worklist until their need changes
materially. An action applied or changed since it was read is skipped;
refused when none changed.`,
  output: z.object({
    changed: z.number(),
    message: z.string()
  }),
  input: z.object({ planningActionIds }),
  permission: { "purchasing.materialPlanning": "Edit" },

  async run(ctx, { planningActionIds: ids }) {
    const result = await dismissPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to dismiss planning actions",
        result.error
      );
    }
    return service.worklistChange(
      ctx,
      "Dismissed",
      result.data?.length ?? 0,
      ids.length
    );
  }
});

export const reopenPurchasingPlanningActions = defineServiceFn({
  publish: true,
  title: "Reopen dismissed purchasing suggestions",
  description: `Puts dismissed Buy planning actions back on the worklist. An action that
changed since it was read is skipped; refused when none changed.`,
  output: z.object({
    changed: z.number(),
    message: z.string()
  }),
  input: z.object({ planningActionIds }),
  permission: { "purchasing.materialPlanning": "Edit" },

  async run(ctx, { planningActionIds: ids }) {
    const result = await reopenDismissedPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to reopen planning actions",
        result.error
      );
    }
    return service.worklistChange(
      ctx,
      "Reopened",
      result.data?.length ?? 0,
      ids.length
    );
  }
});

export const assignPurchasingPlanningActions = defineServiceFn({
  publish: true,
  title: "Assign purchasing suggestions to a person",
  description: `Sets the owner of Buy planning actions, which MRP then keeps; no
\`assignee\` clears it. The assignee must be an active employee of the
company. An action that changed since it was read is skipped; refused when
none changed.`,
  output: z.object({
    changed: z.number(),
    message: z.string()
  }),
  input: z.object({ planningActionIds, assignee: z.string().optional() }),
  permission: { "purchasing.materialPlanning": "Edit" },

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
      return ctx.error("validation", "Choose an employee of this company");
    }
    const result = await assignPlanningActions(ctx.asSystem.pg, {
      ids,
      companyId,
      assignee: assignee || null,
      userId: ctx.auditUserId,
      kind: "Buy"
    });
    if (result.error) {
      return ctx.error(
        "internal",
        "Failed to assign planning actions",
        result.error
      );
    }
    return service.worklistChange(
      ctx,
      "Assigned",
      result.data?.length ?? 0,
      ids.length
    );
  }
});
export const convertSupplierQuoteToOrder = defineServiceFn({
  publish: true,
  title: "Convert supplier quote to order",
  description: `Refused while supplier approval is on and the quote's supplier is not
Active.`,
  output: z.union([
    z.object({
      id: z.string(),
      convertedId: z.null().optional()
    }),
    z.object({
      convertedId: z.string(),
      id: z.null().optional()
    }),
    z.null()
  ]),
  input: z.looseObject({
    id: z.string(),
    selectedLines: z.record(z.string(), z.unknown())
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
      return ctx.error(
        "internal",
        "Failed to read the supplier quote",
        quote.error
      );
    }
    if (
      quote.data?.supplierId &&
      (await isApprovalRequired(system, "supplier", companyId))
    ) {
      const supplier = await service.getSupplier(system, quote.data.supplierId);
      if (supplier.data?.status !== "Active") {
        return ctx.error(
          "rule",
          "Cannot convert to order: supplier is not approved (Active)"
        );
      }
    }
    return unwrap(
      ctx,
      await service.convertSupplierQuoteToOrder(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        payload(ctx, input).withUser().forUpdate() as never
      )
    );
  }
});

export const deletePurchaseOrderLine = defineServiceFn({
  publish: "destructive",
  title: "Delete purchase order line",
  description: `Refused in Needs Approval, Completed and Closed, on a released order (lower
the line's quantity instead), and for a line with anything received or
invoiced.`,
  output: z.array(
    rows.purchaseOrderLine
      .pick({ id: true })
      .meta({ table: "purchaseOrderLine" })
  ),
  input: z.looseObject({ purchaseOrderLineId: z.string() }),
  permission: { "purchasing.purchaseOrders": "Full" },
  async run(ctx, input) {
    const line = await service.getPurchaseOrderLineForAmendment(
      ctx,
      input.purchaseOrderLineId
    );
    if (line.error) {
      return ctx.error(
        "internal",
        "Failed to read the purchase order line",
        line.error
      );
    }
    if (!line.data) {
      return ctx.error("notFound", "Purchase order line not found");
    }
    return service.amendPurchaseOrder(
      ctx,
      line.data.purchaseOrderId,
      async () =>
        unwrap(
          ctx,
          await service.deletePurchaseOrderLine(
            ctx.asCaller.supabase,
            input.purchaseOrderLineId
          )
        ),
      { line: { ...line.data, purchaseQuantity: null }, restatesStatus: true }
    );
  }
});

export const duplicatePurchaseOrder = defineServiceFn({
  publish: true,
  title: "Duplicate purchase order",
  output: rows.purchaseOrder
    .pick({ id: true, purchaseOrderId: true })
    .meta({ table: "purchaseOrder" }),
  input: z.looseObject({ sourcePurchaseOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.duplicatePurchaseOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert() as never
      )
    );
  }
});

export const deleteSupplier = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier",
  output: z.array(rows.supplier.pick({ id: true }).meta({ table: "supplier" })),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplier(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const deleteSupplierContact = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier contact",
  output: rows.supplierContact
    .pick({ contactId: true })
    .meta({ table: "supplierContact" }),
  input: z.looseObject({
    supplierId: z.string(),
    supplierContactId: z.string()
  }),
  permission: { "purchasing.suppliers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierContact(
        ctx.asCaller.supabase,
        input.supplierId as never,
        input.supplierContactId as never
      )
    );
  }
});

export const deleteSupplierLocation = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier location",
  output: z.array(
    rows.supplierLocation.pick({ id: true }).meta({ table: "supplierLocation" })
  ),
  input: z.looseObject({
    supplierId: z.string(),
    supplierLocationId: z.string()
  }),
  permission: { "purchasing.suppliers": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierLocation(
        ctx.asCaller.supabase,
        input.supplierId as never,
        input.supplierLocationId as never
      )
    );
  }
});

export const deleteSupplierBankAccount = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier bank account",
  output: z.array(
    rows.supplierBankAccount
      .pick({ id: true })
      .meta({ table: "supplierBankAccount" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "accounting.bankAccounts": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierBankAccount(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const getSupplierBankAccounts = defineServiceFn({
  publish: "read",
  title: "Lists a supplier's bank accounts",
  output: z.array(
    rows.supplierBankAccount
      .pick({
        accountHolderName: true,
        accountNumber: true,
        active: true,
        bankAddress: true,
        bankCode: true,
        bankName: true,
        companyId: true,
        countryCode: true,
        createdAt: true,
        createdBy: true,
        currencyCode: true,
        id: true,
        isPrimary: true,
        name: true,
        notes: true,
        supplierId: true,
        swiftBic: true,
        tags: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "supplierBankAccount" })
  ),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "accounting.bankAccounts": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierBankAccounts(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const createSupplierBankAccount = defineServiceFn({
  publish: true,
  title: "Create a supplier bank account",
  description: "Upsert supplier bank account",
  output: rows.supplierBankAccount
    .pick({ id: true })
    .meta({ table: "supplierBankAccount" }),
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
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "accounting.bankAccounts": "Create" },
  async run(ctx, input) {
    return await service.upsertSupplierBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate() as never
    );
  }
});

export const updateSupplierBankAccount = defineServiceFn({
  publish: true,
  title: "Update a supplier bank account",
  description: "Upsert supplier bank account",
  output: rows.supplierBankAccount
    .pick({ id: true })
    .meta({ table: "supplierBankAccount" }),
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
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "accounting.bankAccounts": "Edit" },
  async run(ctx, input) {
    return await service.upsertSupplierBankAccount(
      ctx.asSystem.pg,
      payload(ctx, input).forUpdate() as never
    );
  }
});

export const deleteSupplierProcess = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier process",
  output: z.array(
    rows.supplierProcess.pick({ id: true }).meta({ table: "supplierProcess" })
  ),
  input: z.looseObject({ supplierProcessId: z.string() }),
  permission: { "resources.processes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierProcess(
        ctx.asCaller.supabase,
        input.supplierProcessId as never
      )
    );
  }
});

export const deleteSupplierQuote = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier quote",
  output: z.array(
    rows.supplierQuote.pick({ id: true }).meta({ table: "supplierQuote" })
  ),
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: { "purchasing.supplierQuotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId as never
      )
    );
  }
});

export const deleteSupplierQuoteLine = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier quote line",
  output: z.array(
    rows.supplierQuoteLine
      .pick({ id: true })
      .meta({ table: "supplierQuoteLine" })
  ),
  input: z.looseObject({ id: z.string() }),
  permission: { "purchasing.supplierQuotes": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierQuoteLine(
        ctx.asCaller.supabase,
        input.id as never
      )
    );
  }
});

export const deleteSupplierType = defineServiceFn({
  publish: "destructive",
  title: "Delete supplier type",
  output: z.array(
    rows.supplierType.pick({ id: true }).meta({ table: "supplierType" })
  ),
  input: z.looseObject({ supplierTypeId: z.string() }),
  permission: { "purchasing.types": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSupplierType(
        ctx.asCaller.supabase,
        input.supplierTypeId as never
      )
    );
  }
});

export const getPurchaseOrder = defineServiceFn({
  publish: "read",
  title: "Get purchase order",
  output: z
    .object({
      accountManagerEmail: z.string().nullable(),
      accountManagerFullName: z.string().nullable(),
      accountManagerPhone: z.string().nullable(),
      assignee: z.string().nullable(),
      assigneeEmail: z.string().nullable(),
      assigneeFullName: z.string().nullable(),
      assigneePhone: z.string().nullable(),
      closedAt: z.string().nullable(),
      closedBy: z.string().nullable(),
      companyId: z.string().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      createdByEmail: z.string().nullable(),
      createdByFullName: z.string().nullable(),
      createdByPhone: z.string().nullable(),
      currencyCode: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      deliveryDate: z.string().nullable(),
      dropShipment: z.boolean().nullable(),
      exchangeRate: z.number().nullable(),
      exchangeRateUpdatedAt: z.string().nullable(),
      expectedReceiptDate: z.string().nullable(),
      externalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string().nullable(),
      incoterm: z
        .enum([
          "CFR",
          "CIF",
          "CIP",
          "CPT",
          "DAP",
          "DDP",
          "DPU",
          "EXW",
          "FAS",
          "FCA",
          "FOB"
        ])
        .nullable(),
      incotermLocation: z.string().nullable(),
      internalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      itemType: z
        .enum(["Consumable", "Fixture", "Material", "Part", "Service", "Tool"])
        .nullable(),
      jobId: z.string().nullable(),
      jobReadableId: z.string().nullable(),
      locationId: z.string().nullable(),
      orderDate: z.string().nullable(),
      orderTotal: z.number().nullable(),
      paymentTermId: z.string().nullable(),
      purchaseOrderId: z.string().nullable(),
      purchaseOrderType: z
        .enum(["Outside Processing", "Purchase", "Return"])
        .nullable(),
      receiptPromisedDate: z.string().nullable(),
      receiptRequestedDate: z.string().nullable(),
      receivableQuantity: z.number().nullable(),
      receivedQuantity: z.number().nullable(),
      revisionId: z.number().nullable(),
      shippedDate: z.string().nullable(),
      shippingMethodId: z.string().nullable(),
      shippingTermId: z.string().nullable(),
      status: z
        .enum([
          "Closed",
          "Completed",
          "Draft",
          "Needs Approval",
          "Planned",
          "Rejected",
          "To Invoice",
          "To Receive",
          "To Receive and Invoice",
          "To Review"
        ])
        .nullable(),
      supplierContactId: z.string().nullable(),
      supplierId: z.string().nullable(),
      supplierInteractionId: z.string().nullable(),
      supplierLocationId: z.string().nullable(),
      supplierReference: z.string().nullable(),
      supplierShippingCost: z.number().nullable(),
      tags: z.array(z.string()).nullable(),
      thumbnailPath: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "purchaseOrder" }),
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrder(
        ctx.asCaller.supabase,
        input.purchaseOrderId as never
      )
    );
  }
});

export const getPurchaseOrderApproval = defineServiceFn({
  publish: "read",
  title: "Get who approved a purchase order and when",
  description: `Reads the order's latest approval request that was not cancelled. When it
is Approved, answers the approver (\`approvedBy\` is the name, \`approvedById\`
the user id) and \`approvedDate\`, the business day of the decision in the
company's timezone. All three are null when the order was never approved,
is waiting on a decision, or its latest request was rejected.`,
  output: z.object({
    purchaseOrderId: z.string(),
    approvedBy: z.string().nullable(),
    approvedById: z.string().nullable(),
    approvedDate: z.string().nullable()
  }),
  input: z.object({
    purchaseOrderId: z
      .string()
      .min(1)
      .describe("The purchase order's id (`po_…`), not its number.")
  }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, { purchaseOrderId }) {
    // approvalRequest has no RLS policies: prove the caller can see the order.
    const order = await ctx.asCaller.supabase
      .from("purchaseOrder")
      .select("id")
      .eq("id", purchaseOrderId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (order.error) {
      return ctx.error(
        "internal",
        "Failed to load purchase order",
        order.error
      );
    }
    if (!order.data) {
      return ctx.error("notFound", "Purchase order not found");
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

export const getPurchaseOrders = defineServiceFn({
  publish: "read",
  title: "Get purchase orders",
  output: z.array(
    z
      .object({
        assignee: z.string().nullable(),
        assigneeFullName: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        createdByFullName: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        deliveryDate: z.string().nullable(),
        dropShipment: z.boolean().nullable(),
        expectedReceiptDate: z.string().nullable(),
        id: z.string().nullable(),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        orderDate: z.string().nullable(),
        orderTotal: z.number().nullable(),
        paymentTermId: z.string().nullable(),
        purchaseOrderId: z.string().nullable(),
        receiptPromisedDate: z.string().nullable(),
        receiptRequestedDate: z.string().nullable(),
        receivableQuantity: z.number().nullable(),
        receivedQuantity: z.number().nullable(),
        revisionId: z.number().nullable(),
        shippedDate: z.string().nullable(),
        shippingMethodId: z.string().nullable(),
        status: z
          .enum([
            "Closed",
            "Completed",
            "Draft",
            "Needs Approval",
            "Planned",
            "Rejected",
            "To Invoice",
            "To Receive",
            "To Receive and Invoice",
            "To Review"
          ])
          .nullable(),
        supplierId: z.string().nullable(),
        supplierReference: z.string().nullable(),
        thumbnailPath: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "purchaseOrder" })
  ),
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
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchaseOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getPurchaseOrderDelivery = defineServiceFn({
  publish: "read",
  title: "Get purchase order delivery",
  output: z
    .object({
      companyId: z.string(),
      customerId: z.string().nullable(),
      customerLocationId: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      deliveryDate: z.string().nullable(),
      dropShipment: z.boolean(),
      expectedReceiptDate: z.string().nullable(),
      id: z.string(),
      incoterm: z
        .enum([
          "CFR",
          "CIF",
          "CIP",
          "CPT",
          "DAP",
          "DDP",
          "DPU",
          "EXW",
          "FAS",
          "FCA",
          "FOB"
        ])
        .nullable(),
      incotermLocation: z.string().nullable(),
      locationId: z.string().nullable(),
      notes: z.string().nullable(),
      receiptPromisedDate: z.string().nullable(),
      receiptRequestedDate: z.string().nullable(),
      shippedDate: z.string().nullable(),
      shippingMethodId: z.string().nullable(),
      shippingTermId: z.string().nullable(),
      supplierShippingCost: z.number(),
      tags: z.array(z.string()).nullable(),
      trackingNumber: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "purchaseOrderDelivery" }),
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderDelivery(
        ctx.asCaller.supabase,
        input.purchaseOrderId as never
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
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, { purchaseOrderId }) {
    return service.getPurchaseOrderForceDeleteReceipts(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      purchaseOrderId
    });
  }
});

export const getPurchaseOrderPayment = defineServiceFn({
  publish: "read",
  title: "Get purchase order payment",
  output: rows.purchaseOrderPayment
    .pick({
      companyId: true,
      id: true,
      invoiceSupplierContactId: true,
      invoiceSupplierId: true,
      invoiceSupplierLocationId: true,
      paymentComplete: true,
      paymentTermId: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "purchaseOrderPayment" }),
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderPayment(
        ctx.asCaller.supabase,
        input.purchaseOrderId as never
      )
    );
  }
});

export const getPurchaseOrderLines = defineServiceFn({
  publish: "read",
  title: "Get purchase order lines",
  output: z.array(
    z
      .object({
        accountId: z.string().nullable(),
        accountName: z.string().nullable(),
        assetId: z.string().nullable(),
        assetName: z.string().nullable(),
        assetReadableId: z.string().nullable(),
        autodeskUrn: z.string().nullable(),
        companyId: z.string().nullable(),
        conversionFactor: z.number().nullable(),
        costCenterId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        description: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        extendedPrice: z.number().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        inventoryUnitOfMeasureCode: z.string().nullable(),
        invoicedComplete: z.boolean().nullable(),
        itemDescription: z.string().nullable(),
        itemId: z.string().nullable(),
        itemName: z.string().nullable(),
        itemReadableId: z.string().nullable(),
        jobId: z.string().nullable(),
        jobOperationDescription: z.string().nullable(),
        jobOperationId: z.string().nullable(),
        locationId: z.string().nullable(),
        modelId: z.string().nullable(),
        modelName: z.string().nullable(),
        modelPath: z.string().nullable(),
        modelSize: z.number().nullable(),
        modelUploadId: z.string().nullable(),
        ownerId: z.string().nullable(),
        partNumberDisplay: z
          .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
          .nullable(),
        planningGroupId: z.string().nullable(),
        projectElementId: z.string().nullable(),
        projectId: z.string().nullable(),
        promisedDate: z.string().nullable(),
        purchaseOrderId: z.string().nullable(),
        purchaseOrderLineType: z
          .enum([
            "Comment",
            "Consumable",
            "Fixed Asset",
            "Fixture",
            "G/L Account",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        purchaseQuantity: z.number().nullable(),
        purchaseUnitOfMeasureCode: z.string().nullable(),
        quantityInvoiced: z.number().nullable(),
        quantityReceived: z.number().nullable(),
        quantityShipped: z.number().nullable(),
        quantityToInvoice: z.number().nullable(),
        quantityToReceive: z.number().nullable(),
        receivedComplete: z.boolean().nullable(),
        receivedDate: z.string().nullable(),
        requiredDate: z.string().nullable(),
        setupPrice: z.number().nullable(),
        shippingCost: z.number().nullable(),
        sortOrder: z.number().nullable(),
        storageUnitId: z.string().nullable(),
        supplierExtendedPrice: z.number().nullable(),
        supplierPartId: z.string().nullable(),
        supplierPartIdFromSupplier: z.string().nullable(),
        supplierShippingCost: z.number().nullable(),
        supplierTaxAmount: z.number().nullable(),
        supplierUnitPrice: z.number().nullable(),
        tags: z.array(z.string()).nullable(),
        taxAmount: z.number().nullable(),
        taxCodeId: z.string().nullable(),
        taxPercent: z.number().nullable(),
        thumbnailPath: z.string().nullable(),
        unitCost: z.number().nullable(),
        unitPrice: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .meta({ table: "purchaseOrderLine" })
  ),
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderLines(
        ctx.asCaller.supabase,
        input.purchaseOrderId as never
      )
    );
  }
});

export const getPurchaseOrderLine = defineServiceFn({
  publish: "read",
  title: "Get purchase order line",
  output: z
    .object({
      accountId: z.string().nullable(),
      accountName: z.string().nullable(),
      assetId: z.string().nullable(),
      assetName: z.string().nullable(),
      assetReadableId: z.string().nullable(),
      autodeskUrn: z.string().nullable(),
      companyId: z.string().nullable(),
      conversionFactor: z.number().nullable(),
      costCenterId: z.string().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      description: z.string().nullable(),
      exchangeRate: z.number().nullable(),
      extendedPrice: z.number().nullable(),
      externalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      id: z.string().nullable(),
      internalNotes: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      inventoryUnitOfMeasureCode: z.string().nullable(),
      invoicedComplete: z.boolean().nullable(),
      itemDescription: z.string().nullable(),
      itemId: z.string().nullable(),
      itemName: z.string().nullable(),
      itemReadableId: z.string().nullable(),
      jobId: z.string().nullable(),
      jobOperationDescription: z.string().nullable(),
      jobOperationId: z.string().nullable(),
      locationId: z.string().nullable(),
      modelId: z.string().nullable(),
      modelName: z.string().nullable(),
      modelPath: z.string().nullable(),
      modelSize: z.number().nullable(),
      modelUploadId: z.string().nullable(),
      ownerId: z.string().nullable(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      planningGroupId: z.string().nullable(),
      projectElementId: z.string().nullable(),
      projectId: z.string().nullable(),
      promisedDate: z.string().nullable(),
      purchaseOrderId: z.string().nullable(),
      purchaseOrderLineType: z
        .enum([
          "Comment",
          "Consumable",
          "Fixed Asset",
          "Fixture",
          "G/L Account",
          "Material",
          "Part",
          "Service",
          "Tool"
        ])
        .nullable(),
      purchaseQuantity: z.number().nullable(),
      purchaseUnitOfMeasureCode: z.string().nullable(),
      quantityInvoiced: z.number().nullable(),
      quantityReceived: z.number().nullable(),
      quantityShipped: z.number().nullable(),
      quantityToInvoice: z.number().nullable(),
      quantityToReceive: z.number().nullable(),
      receivedComplete: z.boolean().nullable(),
      receivedDate: z.string().nullable(),
      requiredDate: z.string().nullable(),
      setupPrice: z.number().nullable(),
      shippingCost: z.number().nullable(),
      sortOrder: z.number().nullable(),
      storageUnitId: z.string().nullable(),
      supplierExtendedPrice: z.number().nullable(),
      supplierPartId: z.string().nullable(),
      supplierPartIdFromSupplier: z.string().nullable(),
      supplierShippingCost: z.number().nullable(),
      supplierTaxAmount: z.number().nullable(),
      supplierUnitPrice: z.number().nullable(),
      tags: z.array(z.string()).nullable(),
      taxAmount: z.number().nullable(),
      taxCodeId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      thumbnailPath: z.string().nullable(),
      unitCost: z.number().nullable(),
      unitPrice: z.number().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "purchaseOrderLine" }),
  input: z.looseObject({ purchaseOrderLineId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseOrderLine(
        ctx.asCaller.supabase,
        input.purchaseOrderLineId as never
      )
    );
  }
});

export const getPurchasingDocumentsAssignedToMe = defineServiceFn({
  publish: "read",
  title: "Get purchasing documents assigned to me",
  description:
    "Only the document types the caller can view: purchase orders, supplier quotes and purchase invoices.",
  output: z.array(
    z.union([
      z.object({
        type: z.string(),
        assignee: z.string().nullable(),
        closedAt: z.string().nullable(),
        closedBy: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        createdFromPlanning: z.boolean(),
        currencyCode: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        id: z.string(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        jobId: z.string().nullable(),
        jobReadableId: z.string().nullable(),
        orderDate: z.string().nullable(),
        purchaseOrderId: z.string(),
        purchaseOrderType: z.enum(["Outside Processing", "Purchase", "Return"]),
        revisionId: z.number(),
        status: z.enum([
          "Closed",
          "Completed",
          "Draft",
          "Needs Approval",
          "Planned",
          "Rejected",
          "To Invoice",
          "To Receive",
          "To Receive and Invoice",
          "To Review"
        ]),
        supplierContactId: z.string().nullable(),
        supplierId: z.string(),
        supplierInteractionId: z.string(),
        supplierLocationId: z.string().nullable(),
        supplierReference: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      }),
      z.object({
        type: z.string(),
        assignee: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        currencyCode: z.string().nullable(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalLinkId: z.string().nullable(),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        id: z.string(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        quotedDate: z.string(),
        revisionId: z.number(),
        sharedFilePaths: z.array(z.string()),
        status: z.enum(["Active", "Cancelled", "Declined", "Draft", "Expired"]),
        supplierContactId: z.string().nullable(),
        supplierId: z.string(),
        supplierInteractionId: z.string(),
        supplierLocationId: z.string().nullable(),
        supplierQuoteId: z.string(),
        supplierQuoteType: z.enum(["Outside Processing", "Purchase", "Return"]),
        supplierReference: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      }),
      z.object({
        type: z.string(),
        assignee: z.string().nullable(),
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        currencyCode: z.string(),
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        dateDue: z.string().nullable(),
        dateIssued: z.string().nullable(),
        datePaid: z.string().nullable(),
        exchangeRate: z.number(),
        exchangeRateUpdatedAt: z.string().nullable(),
        id: z.string(),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        invoiceId: z.string(),
        invoiceSupplierContactId: z.string().nullable(),
        invoiceSupplierId: z.string().nullable(),
        invoiceSupplierLocationId: z.string().nullable(),
        locationId: z.string().nullable(),
        paymentTermId: z.string().nullable(),
        postingDate: z.string().nullable(),
        status: z.enum([
          "Debit Note Issued",
          "Draft",
          "Open",
          "Overdue",
          "Paid",
          "Partially Paid",
          "Pending",
          "Return",
          "Voided"
        ]),
        subtotal: z.number(),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string(),
        supplierReference: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        totalAmount: z.number(),
        totalDiscount: z.number(),
        totalTax: z.number(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ])
  ),
  input: z.record(z.string(), z.unknown()),
  permission: {
    anyOf: [
      { "purchasing.purchaseOrders": "View" },
      { "purchasing.supplierQuotes": "View" },
      { "invoicing.purchaseInvoices": "View" }
    ]
  } as const,
  async run(ctx) {
    const docs = await service.getPurchasingDocumentsAssignedToMe(
      ctx.asCaller.supabase,
      ctx.auditUserId,
      ctx.company.id
    );
    // RLS reads the whole module, so each type checks its own page.
    const can = {
      purchaseOrder: ctx.can({ "purchasing.purchaseOrders": "View" }),
      supplierQuote: ctx.can({ "purchasing.supplierQuotes": "View" }),
      purchaseInvoice: ctx.can({ "invoicing.purchaseInvoices": "View" })
    };
    return docs.filter((doc) => can[doc.type as keyof typeof can]);
  }
});

export const getPurchasingPlanning = defineServiceFn({
  publish: "read",
  title: "Get purchasing planning",
  output: z
    .array(
      z.object({
        active: z.boolean(),
        conversionFactor: z.number(),
        defaultSupplierId: z.string(),
        demandAccumulationPeriod: z.number(),
        demandAccumulationSafetyStock: z.number(),
        firstNegativeDate: z.string(),
        id: z.string(),
        itemPostingGroupId: z.string(),
        itemTrackingType: z.enum([
          "Batch",
          "Inventory",
          "Non-Inventory",
          "Serial"
        ]),
        latestOrderDate: z.string(),
        leadTime: z.number(),
        lotSize: z.number(),
        maximumInventoryQuantity: z.number(),
        maximumOrderQuantity: z.number(),
        minimumOrderQuantity: z.number(),
        minimumReserveQuantity: z.number(),
        name: z.string(),
        orderMultiple: z.number(),
        orderQuantity: z.number(),
        planningHorizonDays: z.number(),
        planningSegmentId: z.string(),
        preferredSupplierId: z.string(),
        purchasingBlocked: z.boolean(),
        purchasingUnitOfMeasureCode: z.string(),
        quantityOnHand: z.number(),
        quantityToOrder: z.number(),
        readableIdWithRevision: z.string(),
        reorderingPolicy: z.enum([
          "Demand-Based Reorder",
          "Fixed Reorder Quantity",
          "Manual Reorder",
          "Maximum Quantity"
        ]),
        reorderPoint: z.number(),
        reorderQuantity: z.number(),
        replenishmentSystem: z.enum(["Buy", "Buy and Make", "Make"]),
        supersessionMode: z.string(),
        suppliers: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        thumbnailPath: z.string(),
        timeFenceDate: z.string(),
        type: z.enum([
          "Consumable",
          "Fixture",
          "Material",
          "Part",
          "Service",
          "Tool"
        ]),
        unitOfMeasureCode: z.string(),
        week1: z.number(),
        week10: z.number(),
        week11: z.number(),
        week12: z.number(),
        week13: z.number(),
        week14: z.number(),
        week15: z.number(),
        week16: z.number(),
        week17: z.number(),
        week18: z.number(),
        week19: z.number(),
        week2: z.number(),
        week20: z.number(),
        week21: z.number(),
        week22: z.number(),
        week23: z.number(),
        week24: z.number(),
        week25: z.number(),
        week26: z.number(),
        week27: z.number(),
        week28: z.number(),
        week29: z.number(),
        week3: z.number(),
        week30: z.number(),
        week31: z.number(),
        week32: z.number(),
        week33: z.number(),
        week34: z.number(),
        week35: z.number(),
        week36: z.number(),
        week37: z.number(),
        week38: z.number(),
        week39: z.number(),
        week4: z.number(),
        week40: z.number(),
        week41: z.number(),
        week42: z.number(),
        week43: z.number(),
        week44: z.number(),
        week45: z.number(),
        week46: z.number(),
        week47: z.number(),
        week48: z.number(),
        week49: z.number(),
        week5: z.number(),
        week50: z.number(),
        week51: z.number(),
        week52: z.number(),
        week6: z.number(),
        week7: z.number(),
        week8: z.number(),
        week9: z.number()
      })
    )
    .nullable(),
  input: z.looseObject({
    locationId: z.string().describe("The location to plan."),
    periods: z
      .array(z.string())
      .describe(
        "The weekly period ids, earliest first, from `shared_getPlanningPeriods` for the same location."
      ),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    asOf: z.string().describe("The location's today (YYYY-MM-DD)."),
    actionTypes: z.array(z.string()).optional(),
    actionAssignees: z.array(z.string()).optional()
  }),
  permission: { "purchasing.materialPlanning": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchasingPlanning(
        ctx.asCaller.supabase,
        input.locationId as never,
        ctx.company.id,
        payload(ctx, input.periods).build() as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSupplier = defineServiceFn({
  publish: "read",
  title: "Get supplier",
  output: z
    .object({
      accountManagerId: z.string().nullable(),
      assignee: z.string().nullable(),
      companyId: z.string().nullable(),
      createdAt: z.string().nullable(),
      createdBy: z.string().nullable(),
      currencyCode: z.string().nullable(),
      customFields: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      defaultCc: z.array(z.string()).nullable(),
      embedding: z.unknown(),
      eori: z.string().nullable(),
      externalId: z
        .union([
          z.record(
            z.string(),
            z
              .union([
                z.array(
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.record(z.string(), z.unknown()),
                z.string()
              ])
              .nullable()
          ),
          z.array(
            z
              .union([
                z.record(
                  z.string(),
                  z
                    .union([
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.record(z.string(), z.unknown()),
                      z.string()
                    ])
                    .nullable()
                ),
                z.array(
                  z
                    .union([
                      z.record(z.string(), z.unknown()),
                      z.array(z.unknown()),
                      z.boolean(),
                      z.number(),
                      z.string()
                    ])
                    .nullable()
                ),
                z.boolean(),
                z.number(),
                z.string()
              ])
              .nullable()
          ),
          z.boolean(),
          z.number(),
          z.string()
        ])
        .nullable(),
      fax: z.string().nullable(),
      id: z.string().nullable(),
      logo: z.string().nullable(),
      name: z.string().nullable(),
      orderCount: z.number().nullable(),
      partCount: z.number().nullable(),
      partNumberDisplay: z
        .enum(["Ours First", "Ours Only", "Theirs First", "Theirs Only"])
        .nullable(),
      phone: z.string().nullable(),
      purchasingContactId: z.string().nullable(),
      readableId: z.string().nullable(),
      stage: z.string().nullable(),
      status: z.enum(["Active", "Inactive", "Pending", "Rejected"]).nullable(),
      supplierStageId: z.string().nullable(),
      supplierTypeId: z.string().nullable(),
      tags: z.array(z.string()).nullable(),
      taxId: z.string().nullable(),
      taxPercent: z.number().nullable(),
      type: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      vatNumber: z.string().nullable(),
      website: z.string().nullable()
    })
    .meta({ table: "supplier" }),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplier(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierContact = defineServiceFn({
  publish: "read",
  title: "Get supplier contact",
  output: rows.supplierContact
    .pick({
      companyId: true,
      contactId: true,
      id: true,
      supplierId: true,
      supplierLocationId: true,
      tags: true,
      userId: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      contact: z.object({
        id: z.string(),
        firstName: z.string().nullable(),
        lastName: z.string().nullable(),
        email: z.string().nullable(),
        mobilePhone: z.string().nullable(),
        homePhone: z.string().nullable(),
        workPhone: z.string().nullable(),
        fax: z.string().nullable(),
        title: z.string().nullable(),
        notes: z.string().nullable()
      })
    })
    .meta({ table: "supplierContact" }),
  input: z.looseObject({ supplierContactId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierContact(
        ctx.asCaller.supabase,
        input.supplierContactId as never,
        ctx.company.id
      )
    );
  }
});

export const getSupplierContacts = defineServiceFn({
  publish: "read",
  title: "Get supplier contacts",
  output: z.array(
    rows.supplierContact
      .pick({
        companyId: true,
        contactId: true,
        id: true,
        supplierId: true,
        supplierLocationId: true,
        tags: true,
        userId: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        contact: z.object({
          id: z.string(),
          fullName: z.string().nullable(),
          firstName: z.string().nullable(),
          lastName: z.string().nullable(),
          email: z.string().nullable(),
          mobilePhone: z.string().nullable(),
          homePhone: z.string().nullable(),
          workPhone: z.string().nullable(),
          fax: z.string().nullable(),
          title: z.string().nullable(),
          notes: z.string().nullable()
        }),
        user: z
          .object({
            id: z.string(),
            active: z.boolean().nullable()
          })
          .nullable()
      })
      .meta({ table: "supplierContact" })
  ),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierContacts(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierInteraction = defineServiceFn({
  publish: "read",
  title: "Get supplier interaction",
  output: z.object({
    id: z.string(),
    companyId: z.string(),
    purchasingRfq: z
      .object({
        assignee: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        employeeId: z.string().nullable(),
        expirationDate: z.string().nullable(),
        favorite: z.boolean().nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        locationId: z.string().nullable(),
        locationName: z.string().nullable(),
        notes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown().nullable()),
                  z.array(z.unknown().nullable()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        revisionId: z.number().nullable(),
        rfqDate: z.string().nullable(),
        rfqId: z.string().nullable(),
        status: z.enum(["Closed", "Draft", "Requested"]).nullable(),
        supplierCount: z.number().nullable(),
        supplierIds: z.array(z.string()).nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
      .nullable(),
    supplierQuotes: z.array(
      z.object({
        assignee: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        expirationDate: z.string().nullable(),
        externalLinkId: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        quotedDate: z.string().nullable(),
        revisionId: z.number().nullable(),
        status: z
          .enum(["Active", "Cancelled", "Declined", "Draft", "Expired"])
          .nullable(),
        supplierContactId: z.string().nullable(),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string().nullable(),
        supplierLocationId: z.string().nullable(),
        supplierQuoteId: z.string().nullable(),
        supplierQuoteType: z
          .enum(["Outside Processing", "Purchase", "Return"])
          .nullable(),
        supplierReference: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        thumbnailPath: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    purchaseOrders: z.array(
      z.object({
        accountManagerEmail: z.string().nullable(),
        accountManagerFullName: z.string().nullable(),
        accountManagerPhone: z.string().nullable(),
        assignee: z.string().nullable(),
        assigneeEmail: z.string().nullable(),
        assigneeFullName: z.string().nullable(),
        assigneePhone: z.string().nullable(),
        closedAt: z.string().nullable(),
        closedBy: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        createdByEmail: z.string().nullable(),
        createdByFullName: z.string().nullable(),
        createdByPhone: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        deliveryDate: z.string().nullable(),
        dropShipment: z.boolean().nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        expectedReceiptDate: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        incoterm: z
          .enum([
            "CFR",
            "CIF",
            "CIP",
            "CPT",
            "DAP",
            "DDP",
            "DPU",
            "EXW",
            "FAS",
            "FCA",
            "FOB"
          ])
          .nullable(),
        incotermLocation: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        jobId: z.string().nullable(),
        jobReadableId: z.string().nullable(),
        locationId: z.string().nullable(),
        orderDate: z.string().nullable(),
        orderTotal: z.number().nullable(),
        paymentTermId: z.string().nullable(),
        purchaseOrderId: z.string().nullable(),
        purchaseOrderType: z
          .enum(["Outside Processing", "Purchase", "Return"])
          .nullable(),
        receiptPromisedDate: z.string().nullable(),
        receiptRequestedDate: z.string().nullable(),
        receivableQuantity: z.number().nullable(),
        receivedQuantity: z.number().nullable(),
        revisionId: z.number().nullable(),
        shippedDate: z.string().nullable(),
        shippingMethodId: z.string().nullable(),
        shippingTermId: z.string().nullable(),
        status: z
          .enum([
            "Closed",
            "Completed",
            "Draft",
            "Needs Approval",
            "Planned",
            "Rejected",
            "To Invoice",
            "To Receive",
            "To Receive and Invoice",
            "To Review"
          ])
          .nullable(),
        supplierContactId: z.string().nullable(),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string().nullable(),
        supplierLocationId: z.string().nullable(),
        supplierReference: z.string().nullable(),
        supplierShippingCost: z.number().nullable(),
        tags: z.array(z.string()).nullable(),
        thumbnailPath: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    purchaseInvoices: z.array(
      z.object({
        assignee: z.string().nullable(),
        balance: z.number().nullable(),
        baseStatus: z
          .enum([
            "Debit Note Issued",
            "Draft",
            "Open",
            "Overdue",
            "Paid",
            "Partially Paid",
            "Pending",
            "Return",
            "Voided"
          ])
          .nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        dateDue: z.string().nullable(),
        dateIssued: z.string().nullable(),
        datePaid: z.string().nullable(),
        exchangeRate: z.number().nullable(),
        exchangeRateUpdatedAt: z.string().nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        invoiceId: z.string().nullable(),
        invoiceSupplierContactId: z.string().nullable(),
        invoiceSupplierId: z.string().nullable(),
        invoiceSupplierLocationId: z.string().nullable(),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        locationId: z.string().nullable(),
        orderTotal: z.number().nullable(),
        paymentTermId: z.string().nullable(),
        paymentTermName: z.string().nullable(),
        postingDate: z.string().nullable(),
        purchaseOrderIds: z.array(z.string()).nullable(),
        purchaseOrderReadableIds: z.array(z.string()).nullable(),
        status: z.string().nullable(),
        subtotal: z.number().nullable(),
        supplierId: z.string().nullable(),
        supplierInteractionId: z.string().nullable(),
        supplierReference: z.string().nullable(),
        thumbnailPath: z.string().nullable(),
        totalAmount: z.number().nullable(),
        totalDiscount: z.number().nullable(),
        totalTax: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    )
  }),
  input: z.looseObject({ opportunityId: z.string().nullable() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierInteraction(
        ctx.asCaller.supabase,
        input.opportunityId as never
      )
    );
  }
});

export const getSupplierInteractionDocuments = defineServiceFn({
  publish: "read",
  title: "Get supplier interaction documents",
  output: z.array(
    z.object({
      bucket: z.string(),
      name: z.string(),
      id: z.string().nullable(),
      updated_at: z.string().nullable(),
      created_at: z.string().nullable(),
      last_accessed_at: z.string().nullable(),
      metadata: z
        .object({
          eTag: z.string(),
          size: z.number(),
          mimetype: z.string(),
          cacheControl: z.string(),
          lastModified: z.string(),
          contentLength: z.number(),
          httpStatusCode: z.number()
        })
        .nullable(),
      bucket_id: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      buckets: z
        .object({
          id: z.string(),
          type: z
            .union([
              z.unknown(),
              z.literal("STANDARD"),
              z.literal("ANALYTICS"),
              z.null()
            ])
            .optional(),
          name: z.string(),
          owner: z.string(),
          file_size_limit: z.number().nullable().optional(),
          allowed_mime_types: z.array(z.string()).nullable().optional(),
          created_at: z.string(),
          updated_at: z.string(),
          public: z.boolean(),
          versioning_status: z
            .enum(["DISABLED", "ENABLED", "SUSPENDED"])
            .nullable()
            .optional()
        })
        .nullable()
        .optional(),
      version: z.string().nullable().optional(),
      archived_at: z.string().nullable().optional(),
      is_delete_marker: z.boolean().nullable().optional(),
      is_versioned: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({ interactionId: z.string() }),
  // Read for an invoice too: a cross-module reader.
  permission: {
    anyOf: [
      { "purchasing.purchaseOrders": "View" },
      { "invoicing.purchaseInvoices": "View" }
    ]
  },
  async run(ctx, input) {
    return await service.getSupplierInteractionDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.interactionId as never
    );
  }
});

export const getSupplierInteractionLineDocuments = defineServiceFn({
  publish: "read",
  title: "Get supplier interaction line documents",
  output: z.array(
    z.object({
      bucket: z.string(),
      name: z.string(),
      id: z.string().nullable(),
      updated_at: z.string().nullable(),
      created_at: z.string().nullable(),
      last_accessed_at: z.string().nullable(),
      metadata: z
        .object({
          eTag: z.string(),
          size: z.number(),
          mimetype: z.string(),
          cacheControl: z.string(),
          lastModified: z.string(),
          contentLength: z.number(),
          httpStatusCode: z.number()
        })
        .nullable(),
      bucket_id: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      buckets: z
        .object({
          id: z.string(),
          type: z
            .union([
              z.unknown(),
              z.literal("STANDARD"),
              z.literal("ANALYTICS"),
              z.null()
            ])
            .optional(),
          name: z.string(),
          owner: z.string(),
          file_size_limit: z.number().nullable().optional(),
          allowed_mime_types: z.array(z.string()).nullable().optional(),
          created_at: z.string(),
          updated_at: z.string(),
          public: z.boolean(),
          versioning_status: z
            .enum(["DISABLED", "ENABLED", "SUSPENDED"])
            .nullable()
            .optional()
        })
        .nullable()
        .optional(),
      version: z.string().nullable().optional(),
      archived_at: z.string().nullable().optional(),
      is_delete_marker: z.boolean().nullable().optional(),
      is_versioned: z.boolean().nullable().optional()
    })
  ),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return await service.getSupplierInteractionLineDocuments(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.lineId as never
    );
  }
});

export const getSupplierLocations = defineServiceFn({
  publish: "read",
  title: "Get supplier locations",
  output: z.array(
    rows.supplierLocation
      .pick({
        addressId: true,
        companyId: true,
        id: true,
        name: true,
        supplierId: true,
        tags: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        address: z.object({
          id: z.string(),
          addressLine1: z.string().nullable(),
          addressLine2: z.string().nullable(),
          city: z.string().nullable(),
          stateProvince: z.string().nullable(),
          country: z
            .object({
              alpha2: z.string(),
              name: z.string()
            })
            .nullable(),
          postalCode: z.string().nullable()
        })
      })
      .meta({ table: "supplierLocation" })
  ),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierLocations(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierLocation = defineServiceFn({
  publish: "read",
  title: "Get supplier location",
  output: rows.supplierLocation
    .pick({
      addressId: true,
      companyId: true,
      id: true,
      name: true,
      supplierId: true,
      tags: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      address: z.object({
        id: z.string(),
        addressLine1: z.string().nullable(),
        addressLine2: z.string().nullable(),
        city: z.string().nullable(),
        stateProvince: z.string().nullable(),
        country: z
          .object({
            alpha2: z.string(),
            name: z.string()
          })
          .nullable(),
        postalCode: z.string().nullable()
      })
    })
    .meta({ table: "supplierLocation" }),
  input: z.looseObject({ supplierContactId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierLocation(
        ctx.asCaller.supabase,
        input.supplierContactId as never
      )
    );
  }
});

export const getSupplierPayment = defineServiceFn({
  publish: "read",
  title: "Get supplier payment",
  output: rows.supplierPayment
    .pick({
      companyId: true,
      invoiceSupplierContactId: true,
      invoiceSupplierId: true,
      invoiceSupplierLocationId: true,
      paymentTermId: true,
      supplierId: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierPayment" }),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierPayment(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierProcessesByProcess = defineServiceFn({
  publish: "read",
  title: "Get supplier processes by process",
  output: z.array(
    rows.supplierProcesses
      .pick({
        companyId: true,
        createdAt: true,
        createdBy: true,
        id: true,
        leadTime: true,
        minimumCost: true,
        processId: true,
        processName: true,
        supplierId: true,
        tags: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "supplierProcess" })
  ),
  input: z.looseObject({ processId: z.string() }),
  permission: { "resources.processes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierProcessesByProcess(
        ctx.asCaller.supabase,
        input.processId as never
      )
    );
  }
});

export const getSupplierProcessesBySupplier = defineServiceFn({
  publish: "read",
  title: "Get supplier processes by supplier",
  output: z.array(
    rows.supplierProcesses
      .pick({
        companyId: true,
        createdAt: true,
        createdBy: true,
        id: true,
        leadTime: true,
        minimumCost: true,
        processId: true,
        processName: true,
        supplierId: true,
        tags: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "supplierProcess" })
  ),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierProcessesBySupplier(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierQuote = defineServiceFn({
  publish: "read",
  title: "Get supplier quote",
  output: rows.supplierQuotes
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      exchangeRate: true,
      exchangeRateUpdatedAt: true,
      expirationDate: true,
      externalLinkId: true,
      id: true,
      itemType: true,
      quotedDate: true,
      revisionId: true,
      status: true,
      supplierContactId: true,
      supplierId: true,
      supplierInteractionId: true,
      supplierLocationId: true,
      supplierQuoteId: true,
      supplierQuoteType: true,
      supplierReference: true,
      tags: true,
      thumbnailPath: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierQuote" }),
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId as never
      )
    );
  }
});

export const getSupplierQuoteByExternalLinkId = defineServiceFn({
  publish: "read",
  title: "Get supplier quote by external link id",
  output: rows.supplierQuote
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      exchangeRate: true,
      exchangeRateUpdatedAt: true,
      expirationDate: true,
      externalLinkId: true,
      id: true,
      quotedDate: true,
      revisionId: true,
      sharedFilePaths: true,
      status: true,
      supplierContactId: true,
      supplierId: true,
      supplierInteractionId: true,
      supplierLocationId: true,
      supplierQuoteId: true,
      supplierQuoteType: true,
      supplierReference: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierQuote" }),
  input: z.looseObject({ externalLinkId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteByExternalLinkId(
        ctx.asCaller.supabase,
        input.externalLinkId as never
      )
    );
  }
});

export const getSupplierQuotes = defineServiceFn({
  publish: "read",
  title: "Get supplier quotes",
  output: z
    .array(
      rows.supplierQuotes
        .pick({
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          currencyCode: true,
          exchangeRate: true,
          exchangeRateUpdatedAt: true,
          expirationDate: true,
          externalLinkId: true,
          id: true,
          itemType: true,
          quotedDate: true,
          revisionId: true,
          status: true,
          supplierContactId: true,
          supplierId: true,
          supplierInteractionId: true,
          supplierLocationId: true,
          supplierQuoteId: true,
          supplierQuoteType: true,
          supplierReference: true,
          tags: true,
          thumbnailPath: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          externalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          internalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "supplierQuote" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSupplierQuotes(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSupplierQuoteLine = defineServiceFn({
  publish: "read",
  title: "Get supplier quote line",
  output: rows.supplierQuoteLines
    .pick({
      accountId: true,
      accountName: true,
      companyId: true,
      conversionFactor: true,
      costCenterId: true,
      createdBy: true,
      description: true,
      id: true,
      inventoryUnitOfMeasureCode: true,
      itemId: true,
      itemReadableId: true,
      itemType: true,
      ownerId: true,
      purchaseUnitOfMeasureCode: true,
      quantity: true,
      requiredDate: true,
      sortOrder: true,
      supplierPartId: true,
      supplierPartRevision: true,
      supplierQuoteId: true,
      supplierQuoteLineType: true,
      supplierQuoteRevisionId: true,
      tags: true,
      thumbnailPath: true,
      unitCost: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierQuoteLine" }),
  input: z.looseObject({ supplierQuoteLineId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLine(
        ctx.asCaller.supabase,
        input.supplierQuoteLineId as never
      )
    );
  }
});

export const getSupplierQuoteLines = defineServiceFn({
  publish: "read",
  title: "Get supplier quote lines",
  output: z.array(
    rows.supplierQuoteLines
      .pick({
        accountId: true,
        accountName: true,
        companyId: true,
        conversionFactor: true,
        costCenterId: true,
        createdBy: true,
        description: true,
        id: true,
        inventoryUnitOfMeasureCode: true,
        itemId: true,
        itemReadableId: true,
        itemType: true,
        ownerId: true,
        purchaseUnitOfMeasureCode: true,
        quantity: true,
        requiredDate: true,
        sortOrder: true,
        supplierPartId: true,
        supplierPartRevision: true,
        supplierQuoteId: true,
        supplierQuoteLineType: true,
        supplierQuoteRevisionId: true,
        tags: true,
        thumbnailPath: true,
        unitCost: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "supplierQuoteLine" })
  ),
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLines(
        ctx.asCaller.supabase,
        input.supplierQuoteId as never
      )
    );
  }
});

export const getSupplierQuoteLinePrices = defineServiceFn({
  publish: "read",
  title: "Get supplier quote line prices",
  output: z.array(rows.supplierQuoteLinePrice),
  input: z.looseObject({ supplierQuoteLineId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLinePrices(
        ctx.asCaller.supabase,
        input.supplierQuoteLineId as never
      )
    );
  }
});

export const getSupplierQuoteLinePricesByQuoteId = defineServiceFn({
  publish: "read",
  title: "Get supplier quote line prices by quote id",
  output: z.array(rows.supplierQuoteLinePrice),
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuoteLinePricesByQuoteId(
        ctx.asCaller.supabase,
        input.supplierQuoteId as never
      )
    );
  }
});

export const getSupplierShipping = defineServiceFn({
  publish: "read",
  title: "Get supplier shipping",
  output: rows.supplierShipping
    .pick({
      companyId: true,
      incoterm: true,
      incotermLocation: true,
      shippingMethodId: true,
      shippingSupplierContactId: true,
      shippingSupplierId: true,
      shippingSupplierLocationId: true,
      shippingTermId: true,
      supplierId: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierShipping" }),
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierShipping(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const getSupplierReportContacts = defineServiceFn({
  publish: "read",
  title: "Get supplier report contacts",
  output: z.array(
    z.union([
      z.array(
        z.object({
          id: z.string(),
          purchasingContact: z
            .object({
              contact: z.object({
                fullName: z.string().nullable(),
                email: z.string().nullable(),
                workPhone: z.string().nullable()
              })
            })
            .nullable()
        })
      ),
      z.array(
        z.object({
          supplierId: z.string(),
          invoiceContact: z
            .object({
              contact: z.object({
                fullName: z.string().nullable(),
                email: z.string().nullable(),
                workPhone: z.string().nullable()
              })
            })
            .nullable(),
          invoiceLocation: z
            .object({
              address: z.object({
                addressLine1: z.string().nullable(),
                addressLine2: z.string().nullable(),
                city: z.string().nullable(),
                stateProvince: z.string().nullable(),
                postalCode: z.string().nullable(),
                country: z
                  .object({
                    name: z.unknown()
                  })
                  .nullable()
              })
            })
            .nullable()
        })
      ),
      z.array(
        z.object({
          supplierId: z.string(),
          shippingContact: z
            .object({
              contact: z.object({
                fullName: z.string().nullable(),
                email: z.string().nullable(),
                workPhone: z.string().nullable()
              })
            })
            .nullable(),
          shippingLocation: z
            .object({
              address: z.object({
                addressLine1: z.string().nullable(),
                addressLine2: z.string().nullable(),
                city: z.string().nullable(),
                stateProvince: z.string().nullable(),
                postalCode: z.string().nullable(),
                country: z
                  .object({
                    name: z.unknown()
                  })
                  .nullable()
              })
            })
            .nullable()
        })
      ),
      z.null()
    ])
  ),
  input: z.looseObject({ supplierIds: z.array(z.string()) }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      ...(await service.getSupplierReportContacts(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.supplierIds).build() as never
      ))
    );
  }
});

export const getSuppliers = defineServiceFn({
  publish: "read",
  title: "Get suppliers",
  output: z.array(
    z
      .object({
        accountManagerId: z.string().nullable(),
        companyId: z.string().nullable(),
        createdAt: z.string().nullable(),
        createdBy: z.string().nullable(),
        currencyCode: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        fax: z.string().nullable(),
        id: z.string().nullable(),
        name: z.string().nullable(),
        phone: z.string().nullable(),
        readableId: z.string().nullable(),
        stage: z.string().nullable(),
        status: z
          .enum(["Active", "Inactive", "Pending", "Rejected"])
          .nullable(),
        supplierStageId: z.string().nullable(),
        supplierTypeId: z.string().nullable(),
        tags: z.array(z.string()).nullable(),
        type: z.string().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable(),
        website: z.string().nullable()
      })
      .meta({ table: "supplier" })
  ),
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
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSuppliers(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSuppliersList = defineServiceFn({
  publish: "read",
  title: "Get suppliers list",
  output: z.array(
    rows.supplier.pick({ id: true, name: true }).meta({ table: "supplier" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSuppliersList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const getSupplierType = defineServiceFn({
  publish: "read",
  title: "Get supplier type",
  output: rows.supplierType
    .pick({
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      name: true,
      protected: true,
      tags: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "supplierType" }),
  input: z.looseObject({ supplierTypeId: z.string() }),
  permission: { "purchasing.types": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierType(
        ctx.asCaller.supabase,
        input.supplierTypeId as never
      )
    );
  }
});

export const getSupplierTypes = defineServiceFn({
  publish: "read",
  title: "Get supplier types",
  output: z
    .array(
      rows.supplierType
        .pick({
          companyId: true,
          createdAt: true,
          createdBy: true,
          id: true,
          name: true,
          protected: true,
          tags: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "supplierType" })
    )
    .nullable(),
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
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSupplierTypesList = defineServiceFn({
  publish: "read",
  title: "Get supplier types list",
  output: z.array(
    rows.supplierType
      .pick({ id: true, name: true })
      .meta({ table: "supplierType" })
  ),
  input: z.record(z.string(), z.unknown()),
  permission: { "purchasing.types": "View" },
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSupplierTypesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const insertSupplierContact = defineServiceFn({
  publish: true,
  title: "Insert supplier contact",
  output: rows.supplierContact
    .pick({ id: true })
    .meta({ table: "supplierContact" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierContact(
        ctx.asSystem.pg,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const insertSupplierLocation = defineServiceFn({
  publish: true,
  title: "Insert supplier location",
  output: rows.supplierLocation
    .pick({ id: true })
    .meta({ table: "supplierLocation" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const updatePurchaseOrderExchangeRate = defineServiceFn({
  publish: true,
  title: "Update purchase order exchange rate",
  output: z.array(
    rows.purchaseOrder.pick({ id: true }).meta({ table: "purchaseOrder" })
  ),
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, input) {
    return service.amendPurchaseOrder(ctx, input.id, async () =>
      unwrap(
        ctx,
        await service.updatePurchaseOrderExchangeRate(
          ctx.asCaller.supabase,
          payload(ctx, input).forUpdate() as never
        )
      )
    );
  }
});

export const updatePurchaseOrderFavorite = defineServiceFn({
  publish: true,
  title: "Mark or unmark a purchase order as one of the caller's favorites",
  description:
    "Changes only the caller's own favorites list; the record is unchanged.",
  output: z.null(),
  input: z.looseObject({ id: z.string(), favorite: z.boolean() }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchaseOrderFavorite(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().build() as never
      )
    );
  }
});

export const updateSupplierContact = defineServiceFn({
  publish: true,
  title: "Update supplier contact",
  output: rows.supplierContact
    .pick({ id: true })
    .meta({ table: "supplierContact" }),
  input: z.looseObject({
    contactId: z.string(),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierContact(ctx.asCaller.supabase, {
        ...payload(ctx, input).forUpdate(),
        companyId: ctx.company.id
      } as never)
    );
  }
});

export const updateSupplierLocation = defineServiceFn({
  publish: true,
  title: "Update supplier location",
  output: rows.supplierLocation
    .pick({ id: true })
    .meta({ table: "supplierLocation" }),
  input: z.looseObject({
    addressId: z.string(),
    name: z.string(),
    address: z.looseObject({
      addressLine1: z.string().optional(),
      addressLine2: z.string().optional(),
      city: z.string().optional(),
      stateProvince: z.string().optional(),
      countryCode: z.string().optional(),
      postalCode: z.string().optional()
    }),
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierLocation(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSupplierPayment = defineServiceFn({
  publish: true,
  title: "Update supplier payment",
  output: z.null(),
  input: z.looseObject({
    supplierId: z.string().min(1),
    invoiceSupplierId: z.string().optional(),
    invoiceSupplierLocationId: z.string().optional(),
    invoiceSupplierContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierPayment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSupplierQuoteExchangeRate = defineServiceFn({
  publish: true,
  title: "Update supplier quote exchange rate",
  output: z.array(
    rows.supplierQuote.pick({ id: true }).meta({ table: "supplierQuote" })
  ),
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: { "purchasing.supplierQuotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuoteExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSupplierQuoteStatus = defineServiceFn({
  publish: true,
  title: "Update supplier quote status",
  output: z.array(
    rows.supplierQuote.pick({ id: true }).meta({ table: "supplierQuote" })
  ),
  input: z.looseObject({
    id: z.string(),
    status: z.enum(["Draft", "Active", "Expired", "Declined", "Cancelled"]),
    assignee: z.null().optional()
  }),
  permission: { "purchasing.supplierQuotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuoteStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSupplierShipping = defineServiceFn({
  publish: true,
  title: "Update supplier shipping",
  output: z.null(),
  input: z.looseObject({
    supplierId: z.string().min(1),
    shippingSupplierId: z.string().optional(),
    shippingSupplierLocationId: z.string().optional(),
    shippingSupplierContactId: z.string().optional(),
    shippingMethodId: z.string().optional(),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierShipping(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const getSupplierTax = defineServiceFn({
  publish: "read",
  title: "Get supplier tax",
  output: rows.supplierTax,
  input: z.looseObject({ supplierId: z.string() }),
  permission: { "purchasing.suppliers": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierTax(
        ctx.asCaller.supabase,
        input.supplierId as never
      )
    );
  }
});

export const updateSupplierTax = defineServiceFn({
  publish: true,
  title: "Update supplier tax",
  output: z.null(),
  input: z.looseObject({
    supplierId: z.string().min(1),
    taxId: z.string().optional(),
    vatNumber: z.string().optional(),
    eori: z.string().optional(),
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
    taxExemptionCertificateNumber: z.string().optional(),
    taxExemptionCertificatePath: z.string().nullable().optional(),
    taxCodeId: z.string().optional()
  }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierTax(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const assignSupplierTaxCode = defineServiceFn({
  publish: true,
  title: "Assign a tax code to suppliers",
  description: `Sets the tax code (\`supplierTax.taxCodeId\`) of each supplier to one active
tax code of the company. New purchase lines for these suppliers default to
it.`,
  output: z.object({
    ids: z.array(z.string())
  }),
  input: z.object({
    ids: z.array(z.string()).describe("The suppliers to update."),
    taxCodeId: z
      .string()
      .min(1, { message: "Select a tax code" })
      .describe("An active tax code of the company.")
  }),
  permission: { "purchasing.suppliers": "Edit" },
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
      return ctx.error("internal", taxCode.error.message, taxCode.error);
    }
    if (!taxCode.data) return ctx.error("notFound", "Tax code not found");
    if (suppliers.error) {
      return ctx.error("internal", suppliers.error.message, suppliers.error);
    }
    const supplierIds = suppliers.data.map((supplier) => supplier.id);
    if (supplierIds.length === 0) {
      return ctx.error("notFound", "No suppliers found");
    }

    const upsert = await service.upsertSupplierTaxCodes(ctx.asSystem.supabase, {
      supplierIds,
      taxCodeId: taxCode.data.id,
      companyId,
      userId: ctx.auditUserId
    });
    if (upsert.error) {
      return ctx.error("internal", upsert.error.message, upsert.error);
    }
    return { ids: supplierIds };
  }
});

export const insertPurchaseOrder = defineServiceFn({
  publish: true,
  title:
    "Create a new purchase order with all business logic - generates sequence, creates supplier interaction, resolves payment/shipping defaults from supplier",
  description: `Create a new purchase order with all business logic - generates sequence, creates supplier interaction, resolves payment/shipping defaults from supplier. LLM can create a PO with just supplierId.
A supplier contact or location that is not sent is filled from the supplier's defaults (send null to leave it empty): its purchasing contact, and its shipping location when that is one of the supplier's own, else its only location.
The order starts as Draft (or Planned): finalize it to release it, through approval when a rule applies.`,
  output: z.object({
    id: z.string(),
    purchaseOrderId: z.string(),
    exchangeRate: z.number()
  }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertPurchaseOrder(ctx.asCaller.supabase, {
        ...(payload(ctx, input).withGroup().forUpsert() as object),
        // A contact or location the caller leaves out takes the supplier's.
        defaultSupplierParty: true
      } as never)
    );
  }
});

export const updatePurchaseOrder = defineServiceFn({
  publish: true,
  title: "Update a purchase order's header",
  description: `The supplier, its contact and location, the supplier reference, the type,
the order date, the currency (its exchange rate is read again), internal
notes and custom fields. Refused in Needs Approval, Completed and Closed,
and a new supplier or currency is refused on a released order. The status
changes only through finalize, approval, reopen and close.`,
  output: rows.purchaseOrder
    .pick({ id: true })
    .meta({ table: "purchaseOrder" }),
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
    customFields: z.record(z.string(), z.unknown()).optional()
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },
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
            customFields: customFields as Json | undefined,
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

export const upsertPurchaseOrderDelivery = defineServiceFn({
  publish: true,
  title: "Upsert purchase order delivery",
  output: rows.purchaseOrderDelivery
    .pick({ id: true })
    .meta({ table: "purchaseOrderDelivery" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },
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
          payload(ctx, input).forUpdate() as never
        )
      )
    );
  }
});

export const createPurchaseOrderLine = defineServiceFn({
  publish: true,
  title: "Create a purchase order line",
  description: `Upsert purchase order line. A line sent with no \`taxCodeId\` takes the
supplier's tax code at the order date; an empty \`taxCodeId\` keeps the sent
percent with no code. A sent code sets the rate (its rate on the order
date), and a Reverse Charge code refuses a supplier tax amount. A
non-taxable item carries no tax, whatever was sent.`,
  output: rows.purchaseOrderLine
    .pick({ id: true })
    .meta({ table: "purchaseOrderLine" }),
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
        "Applied when creating; on update a field left out keeps its value."
      ),
    taxCodeId: z
      .string()
      .optional()
      .describe(
        "Omit to take the supplier's tax code; an empty string keeps the sent percent with no code."
      ),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, { id: _id, ...fields }) {
    // Always a new line: an `id` would turn the write into an update of a
    // line on another order, past that order's own gate.
    const held = await service.unreleasedChangeOrderRefusal(ctx, fields.itemId);
    if (held) return held;
    const jobId = await service.lineOperationJob(ctx, fields);
    if (jobId instanceof CarbonError) return jobId;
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
    if (tax.error !== null) return ctx.error("validation", tax.error);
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
            }).forCreate() as never
          )
        ),
      {
        restatesStatus: true,
        setsPartNumberDisplay: input.partNumberDisplay !== undefined
      }
    );
  }
});

export const updatePurchaseOrderLine = defineServiceFn({
  publish: true,
  title: "Update a purchase order line",
  description: `Upsert purchase order line. A non-taxable item carries no tax, whatever was
sent. A sent code (or the stored one, when only a percent is sent) sets
the rate; an empty \`taxCodeId\` clears the code. A Reverse Charge code
refuses a supplier tax amount.`,
  output: rows.purchaseOrderLine
    .pick({ id: true })
    .meta({ table: "purchaseOrderLine" }),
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
        .describe(
          "Applied when creating; on update a field left out keeps its value."
        )
        .optional(),
      taxCodeId: z.string().optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, fields) {
    const jobId = fields.jobOperationId
      ? await service.lineOperationJob(ctx, fields)
      : null;
    if (jobId instanceof CarbonError) return jobId;
    const input = jobId ? { ...fields, jobId } : fields;
    const line = await service.getPurchaseOrderLineForAmendment(ctx, input.id);
    if (line.error) {
      return ctx.error(
        "internal",
        "Failed to read the purchase order line",
        line.error
      );
    }
    if (!line.data || line.data.purchaseOrderId !== input.purchaseOrderId) {
      return ctx.error("notFound", "Purchase order line not found");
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
    if (tax.error !== null) return ctx.error("validation", tax.error);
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
          } as never)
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

export const updatePurchaseOrderLineOrder = defineServiceFn({
  publish: true,
  title: "Update purchase order line order",
  input: z.looseObject({
    purchaseOrderId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, input) {
    return await service.updatePurchaseOrderLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.purchaseOrderId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const shortClosePurchaseOrderLine = defineServiceFn({
  publish: true,
  title:
    'Short-close ("stop receiving") or reopen a purchase order line whose remaining quantity will never arrive. Only on a released order (To Receive, To Receive and Invoice, To Invoice, Completed): the header status is recomputed from the line flags, so on an unreleased order this would stand in for approval',
  output: z.object({
    purchaseOrderId: z.string(),
    lineId: z.string(),
    status: z
      .enum([
        "Closed",
        "Completed",
        "Draft",
        "Needs Approval",
        "Planned",
        "Rejected",
        "To Invoice",
        "To Receive",
        "To Receive and Invoice",
        "To Review"
      ])
      .nullable()
  }),
  input: z.object({
    lineId: z.string(),
    purchaseOrderId: z.string(),
    intent: z
      .enum(purchaseOrderLineReceivingIntents)
      .describe(
        "`close` stops receiving the line's remainder; `reopen` resumes it"
      )
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, { lineId, purchaseOrderId, intent }) {
    const result = await service.shortClosePurchaseOrderLine(ctx.asSystem.pg, {
      lineId,
      purchaseOrderId,
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      intent
    });
    if (!result.found) {
      return ctx.error("notFound", "Purchase order line not found");
    }
    if (result.refusal) return ctx.error("rule", result.refusal);
    return { purchaseOrderId, lineId, status: result.status };
  }
});

export const upsertPurchaseOrderPayment = defineServiceFn({
  publish: true,
  title: "Upsert purchase order payment",
  output: rows.purchaseOrderPayment
    .pick({ id: true })
    .meta({ table: "purchaseOrderPayment" }),
  input: z.looseObject({
    id: z.string(),
    invoiceSupplierId: z.string().optional(),
    invoiceSupplierLocationId: z.string().optional(),
    invoiceSupplierContactId: z.string().optional(),
    paymentTermId: z.string().optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.purchaseOrders": "Edit" },
  async run(ctx, input) {
    return service.amendPurchaseOrder(
      ctx,
      input.id,
      async () =>
        unwrap(
          ctx,
          await service.upsertPurchaseOrderPayment(
            ctx.asCaller.supabase,
            payload(ctx, input).forUpdate() as never
          )
        ),
      { settle: false }
    );
  }
});

export const createSupplier = defineServiceFn({
  publish: true,
  title: "Create a supplier",
  description: "Upsert supplier",
  output: rows.supplier.pick({ id: true }).meta({ table: "supplier" }),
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
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "purchasing.suppliers": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplier(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSupplier = defineServiceFn({
  publish: true,
  title: "Update a supplier",
  description: "Upsert supplier",
  output: rows.supplier.pick({ id: true }).meta({ table: "supplier" }),
  input: z
    .looseObject({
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
          "Which part numbers this supplier's new purchase order lines print. Null clears the supplier's choice, so the company default applies."
        )
        .nullable()
        .optional(),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "purchasing.suppliers": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplier(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createSupplierProcess = defineServiceFn({
  publish: true,
  title: "Create a supplier process",
  description: "Upsert supplier process",
  output: rows.supplierProcess
    .pick({ id: true })
    .meta({ table: "supplierProcess" }),
  input: z.looseObject({
    supplierId: z.string().min(1),
    processId: z.string().min(1),
    minimumCost: z.number().min(0),
    leadTime: z.number().min(0),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "resources.processes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierProcess(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSupplierProcess = defineServiceFn({
  publish: true,
  title: "Update a supplier process",
  description: "Upsert supplier process",
  output: rows.supplierProcess
    .pick({ id: true })
    .meta({ table: "supplierProcess" }),
  input: z
    .looseObject({
      supplierId: z.string().min(1),
      processId: z.string().min(1),
      minimumCost: z.number().min(0),
      leadTime: z.number().min(0),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "resources.processes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierProcess(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const insertSupplierQuote = defineServiceFn({
  publish: true,
  title:
    "Create a new supplier quote with all business logic - generates sequence, creates supplier interaction, sets up external link",
  description:
    "Create a new supplier quote with all business logic - generates sequence, creates supplier interaction, sets up external link. LLM can create a quote with just supplierId.",
  output: rows.supplierQuote
    .pick({ id: true, supplierQuoteId: true })
    .meta({ table: "supplierQuote" }),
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
    customFields: z.unknown().optional(),
    quotedDate: z.string().optional(),
    supplierReference: z.string().optional(),
    supplierQuoteType: z.enum(["Purchase", "Outside Processing"]).optional()
  }),
  permission: { "purchasing.supplierQuotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSupplierQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert() as never
      )
    );
  }
});

export const updateSupplierQuote = defineServiceFn({
  publish: true,
  title:
    "Update an existing supplier quote - handles exchange rate updates when currency changes",
  output: rows.supplierQuote
    .pick({ id: true })
    .meta({ table: "supplierQuote" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.supplierQuotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSupplierQuote(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const createSupplierQuoteLine = defineServiceFn({
  publish: true,
  title: "Create a supplier quote line",
  description: "Upsert supplier quote line",
  output: rows.supplierQuoteLine
    .pick({ id: true })
    .meta({ table: "supplierQuoteLine" }),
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
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "purchasing.supplierQuotes": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierQuoteLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSupplierQuoteLine = defineServiceFn({
  publish: true,
  title: "Update a supplier quote line",
  description: "Upsert supplier quote line",
  output: rows.supplierQuoteLine
    .pick({ id: true })
    .meta({ table: "supplierQuoteLine" }),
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
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "purchasing.supplierQuotes": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierQuoteLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updateSupplierQuoteLineOrder = defineServiceFn({
  publish: true,
  title: "Update supplier quote line order",
  input: z.looseObject({
    supplierQuoteId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "purchasing.supplierQuotes": "Edit" },
  async run(ctx, input) {
    return await service.updateSupplierQuoteLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.supplierQuoteId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const createSupplierType = defineServiceFn({
  publish: true,
  title: "Create a supplier type",
  description: "Upsert supplier type",
  output: z.union([
    z.object({
      id: z.string()
    }),
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.null()
  ]),
  input: z.looseObject({
    name: z.string().min(1),
    customFields: z.unknown().optional(),
    id: z
      .string()
      .describe("Send to update that record; omit to create a new one.")
      .optional()
  }),
  permission: { "purchasing.types": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierType(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updateSupplierType = defineServiceFn({
  publish: true,
  title: "Update a supplier type",
  description: "Upsert supplier type",
  output: z.union([
    z.object({
      id: z.string()
    }),
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.null()
  ]),
  input: z
    .looseObject({
      name: z.string().min(1),
      customFields: z.unknown().optional(),
      id: z
        .string()
        .describe("Send to update that record; omit to create a new one.")
        .optional()
    })
    .required({ id: true }),
  permission: { "purchasing.types": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSupplierType(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const deletePurchasingRFQ = defineServiceFn({
  publish: "destructive",
  title: "Delete purchasing r f q",
  output: z.array(
    rows.purchasingRfq.pick({ id: true }).meta({ table: "purchasingRfq" })
  ),
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: { "purchasing.rfqs": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchasingRFQ(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never
      )
    );
  }
});

export const deletePurchasingRFQLine = defineServiceFn({
  publish: "destructive",
  title: "Delete purchasing r f q line",
  output: z.array(
    rows.purchasingRfqLine
      .pick({ id: true })
      .meta({ table: "purchasingRfqLine" })
  ),
  input: z.looseObject({ purchasingRfqLineId: z.string() }),
  permission: { "purchasing.rfqs": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchasingRFQLine(
        ctx.asCaller.supabase,
        input.purchasingRfqLineId as never
      )
    );
  }
});

export const getPurchasingRFQ = defineServiceFn({
  publish: "read",
  title: "Get purchasing r f q",
  output: rows.purchasingRfqs
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      employeeId: true,
      expirationDate: true,
      favorite: true,
      id: true,
      locationId: true,
      locationName: true,
      revisionId: true,
      rfqDate: true,
      rfqId: true,
      status: true,
      supplierCount: true,
      supplierIds: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      notes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "purchasingRfq" }),
  input: z.looseObject({ id: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQ(ctx.asCaller.supabase, input.id as never)
    );
  }
});

export const getPurchasingRFQs = defineServiceFn({
  publish: "read",
  title: "Get purchasing r f qs",
  output: z
    .array(
      rows.purchasingRfqs
        .pick({
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          employeeId: true,
          expirationDate: true,
          favorite: true,
          id: true,
          locationId: true,
          locationName: true,
          revisionId: true,
          rfqDate: true,
          rfqId: true,
          status: true,
          supplierCount: true,
          supplierIds: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          internalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          notes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "purchasingRfq" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchasingRFQs(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getPurchasingRFQLine = defineServiceFn({
  publish: "read",
  title: "Get purchasing r f q line",
  output: rows.purchasingRfqLines
    .pick({
      companyId: true,
      conversionFactor: true,
      createdAt: true,
      createdBy: true,
      description: true,
      id: true,
      inventoryUnitOfMeasureCode: true,
      itemId: true,
      itemName: true,
      itemReadableId: true,
      itemType: true,
      modelPath: true,
      order: true,
      purchaseUnitOfMeasureCode: true,
      purchasingRfqId: true,
      quantity: true,
      thumbnailPath: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "purchasingRfqLine" }),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const getPurchasingRFQLines = defineServiceFn({
  publish: "read",
  title: "Get purchasing r f q lines",
  output: z.array(
    rows.purchasingRfqLines
      .pick({
        companyId: true,
        conversionFactor: true,
        createdAt: true,
        createdBy: true,
        description: true,
        id: true,
        inventoryUnitOfMeasureCode: true,
        itemId: true,
        itemName: true,
        itemReadableId: true,
        itemType: true,
        modelPath: true,
        order: true,
        purchaseUnitOfMeasureCode: true,
        purchasingRfqId: true,
        quantity: true,
        thumbnailPath: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        externalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        internalNotes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
      .meta({ table: "purchasingRfqLine" })
  ),
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQLines(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never
      )
    );
  }
});

export const upsertPurchasingRFQ = defineServiceFn({
  publish: true,
  title: "Upsert purchasing r f q",
  output: rows.purchasingRfq
    .pick({ id: true })
    .meta({ table: "purchasingRfq" }),
  input: z.looseObject({
    id: z.string().optional(),
    rfqId: z.string(),
    rfqDate: z.string(),
    expirationDate: z.string().optional(),
    locationId: z.string().optional(),
    employeeId: z.string().optional(),
    status: z.enum(["Draft", "Requested", "Closed"]).optional(),
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQ(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const createPurchasingRFQLine = defineServiceFn({
  publish: true,
  title: "Create a purchasing rfqline",
  description: "Upsert purchasing r f q line",
  output: rows.purchasingRfqLine
    .pick({ id: true })
    .meta({ table: "purchasingRfqLine" }),
  input: z.looseObject({
    purchasingRfqId: z.string(),
    itemId: z.string(),
    description: z.string().optional().describe(rfqLineDescriptionNote),
    quantity: z.array(z.number()),
    purchaseUnitOfMeasureCode: z.string(),
    inventoryUnitOfMeasureCode: z.string(),
    conversionFactor: z.number().optional(),
    order: z.number(),
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.rfqs": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forCreate() as never
      )
    );
  }
});

export const updatePurchasingRFQLine = defineServiceFn({
  publish: true,
  title: "Update a purchasing rfqline",
  description: "Upsert purchasing r f q line",
  output: rows.purchasingRfqLine
    .pick({ id: true })
    .meta({ table: "purchasingRfqLine" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQLine(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const updatePurchasingRFQLineOrder = defineServiceFn({
  publish: true,
  title: "Update purchasing r f q line order",
  input: z.looseObject({
    purchasingRfqId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: { "purchasing.rfqs": "Edit" },
  async run(ctx, input) {
    return await service.updatePurchasingRFQLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.purchasingRfqId as never,
      payload(ctx, input.updates).forUpdate() as never
    );
  }
});

export const upsertPurchasingRFQSuppliers = defineServiceFn({
  publish: "destructive",
  title: "Upsert purchasing r f q suppliers",
  output: z.union([
    z.array(z.unknown()),
    z.array(
      z.object({
        id: z.string()
      })
    ),
    z.null()
  ]),
  input: z.looseObject({
    purchasingRfqId: z.string(),
    supplierIds: z.array(z.string())
  }),
  permission: { "purchasing.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertPurchasingRFQSuppliers(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never,
        payload(ctx, input.supplierIds).forUpsert() as never,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

export const updatePurchasingRFQStatus = defineServiceFn({
  publish: true,
  title: "Update purchasing r f q status",
  output: rows.purchasingRfq
    .pick({ id: true })
    .meta({ table: "purchasingRfq" }),
  input: z.looseObject({
    id: z.string(),
    status: z.enum(["Draft", "Requested", "Closed"]),
    assignee: z.string().nullable().optional()
  }),
  permission: { "purchasing.rfqs": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchasingRFQStatus(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const getLinkedSupplierQuotes = defineServiceFn({
  publish: "read",
  title: "Get linked supplier quotes",
  output: z.array(
    z.object({
      supplierQuoteId: z.string(),
      supplierQuote: z.unknown()
    })
  ),
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLinkedSupplierQuotes(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never
      )
    );
  }
});

export const getSiblingQuotesForQuote = defineServiceFn({
  publish: "read",
  title: "Get sibling quotes for quote",
  output: z.array(
    z.object({
      supplierQuoteId: z.string(),
      supplierQuote: z.unknown()
    })
  ),
  input: z.looseObject({ supplierQuoteId: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSiblingQuotesForQuote(
        ctx.asCaller.supabase,
        input.supplierQuoteId as never
      )
    );
  }
});

export const getSupplierQuotesForComparison = defineServiceFn({
  publish: "read",
  title: "Get supplier quotes for comparison",
  output: z.object({
    quotes: z.array(z.unknown()),
    lines: z.array(
      z.object({
        accountId: z.string().nullable(),
        accountName: z.string().nullable(),
        companyId: z.string().nullable(),
        conversionFactor: z.number().nullable(),
        costCenterId: z.string().nullable(),
        createdBy: z.string().nullable(),
        customFields: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        description: z.string().nullable(),
        externalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        id: z.string().nullable(),
        internalNotes: z
          .union([
            z.record(
              z.string(),
              z
                .union([
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.record(z.string(), z.unknown()),
                  z.string()
                ])
                .nullable()
            ),
            z.array(
              z
                .union([
                  z.record(z.string(), z.unknown()),
                  z.array(z.unknown()),
                  z.boolean(),
                  z.number(),
                  z.string()
                ])
                .nullable()
            ),
            z.boolean(),
            z.number(),
            z.string()
          ])
          .nullable(),
        inventoryUnitOfMeasureCode: z.string().nullable(),
        itemId: z.string().nullable(),
        itemReadableId: z.string().nullable(),
        itemType: z
          .enum([
            "Consumable",
            "Fixture",
            "Material",
            "Part",
            "Service",
            "Tool"
          ])
          .nullable(),
        ownerId: z.string().nullable(),
        purchaseUnitOfMeasureCode: z.string().nullable(),
        quantity: z.array(z.number()).nullable(),
        requiredDate: z.string().nullable(),
        sortOrder: z.number().nullable(),
        supplierPartId: z.string().nullable(),
        supplierPartRevision: z.string().nullable(),
        supplierQuoteId: z.string().nullable(),
        supplierQuoteLineType: z.string().nullable(),
        supplierQuoteRevisionId: z.number().nullable(),
        tags: z.array(z.string()).nullable(),
        thumbnailPath: z.string().nullable(),
        unitCost: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    ),
    prices: z.array(
      z.object({
        companyId: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
        exchangeRate: z.number().nullable(),
        extendedPrice: z.number().nullable(),
        leadTime: z.number(),
        quantity: z.number(),
        shippingCost: z.number().nullable(),
        supplierExtendedPrice: z.number().nullable(),
        supplierQuoteId: z.string(),
        supplierQuoteLineId: z.string(),
        supplierShippingCost: z.number(),
        supplierTaxAmount: z.number(),
        supplierUnitPrice: z.number(),
        taxAmount: z.number().nullable(),
        taxCodeId: z.string().nullable(),
        taxPercent: z.number().nullable(),
        unitPrice: z.number().nullable(),
        updatedAt: z.string().nullable(),
        updatedBy: z.string().nullable()
      })
    )
  }),
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: { "purchasing.supplierQuotes": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSupplierQuotesForComparison(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never
      )
    );
  }
});

export const getPurchasingRFQSuppliersWithLinks = defineServiceFn({
  publish: "read",
  title: "Get purchasing r f q suppliers with links",
  output: z.array(z.unknown()),
  input: z.looseObject({ purchasingRfqId: z.string() }),
  permission: { "purchasing.rfqs": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchasingRFQSuppliersWithLinks(
        ctx.asCaller.supabase,
        input.purchasingRfqId as never
      )
    );
  }
});

export const getDefaultAttachmentsForPO = defineServiceFn({
  publish: "read",
  title: "Get default attachments for p o",
  output: z.array(
    z.object({
      source: z.enum(["company", "item", "supplier"]),
      name: z.string(),
      size: z.number().nullable(),
      path: z.string()
    })
  ),
  input: z.looseObject({
    supplierId: z.string().nullable(),
    itemIds: z.array(z.string())
  }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, input) {
    return await service.getDefaultAttachmentsForPO(
      ctx.asCaller.supabase,
      payload(ctx, input).build() as never
    );
  }
});

export const getPurchaseReturnOrders = defineServiceFn({
  publish: "read",
  title: "Get purchase return orders",
  output: z
    .array(
      rows.purchaseReturnOrders
        .pick({
          assignee: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          currencyCode: true,
          exchangeRate: true,
          expirationDate: true,
          id: true,
          linesCount: true,
          locationId: true,
          orderDate: true,
          purchaseOrderId: true,
          purchaseReturnOrderId: true,
          quantityAuthorized: true,
          quantityCredited: true,
          quantityShipped: true,
          replacementPurchaseOrderId: true,
          status: true,
          supplierContactId: true,
          supplierId: true,
          supplierLocationId: true,
          supplierReference: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          externalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ]),
          internalNotes: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "purchaseReturnOrder" })
    )
    .nullable(),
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
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchaseReturnOrders(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getPurchaseReturnOrder = defineServiceFn({
  publish: "read",
  title: "Get purchase return order",
  output: rows.purchaseReturnOrders
    .pick({
      assignee: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      exchangeRate: true,
      expirationDate: true,
      id: true,
      linesCount: true,
      locationId: true,
      orderDate: true,
      purchaseOrderId: true,
      purchaseReturnOrderId: true,
      quantityAuthorized: true,
      quantityCredited: true,
      quantityShipped: true,
      replacementPurchaseOrderId: true,
      status: true,
      supplierContactId: true,
      supplierId: true,
      supplierLocationId: true,
      supplierReference: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      externalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ]),
      internalNotes: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "purchaseReturnOrder" }),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrder(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never
      )
    );
  }
});

export const getPurchaseReturnOrderLines = defineServiceFn({
  publish: "read",
  title: "Get purchase return order lines",
  output: z.array(
    rows.purchaseReturnOrderLine
      .pick({
        closedComplete: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        id: true,
        itemId: true,
        lineNumber: true,
        purchaseInvoiceLineId: true,
        purchaseOrderLineId: true,
        purchaseReturnOrderId: true,
        quantity: true,
        quantityShipped: true,
        receiptLineId: true,
        restockFeePercent: true,
        returnReasonId: true,
        unitOfMeasureCode: true,
        unitPrice: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        customFields: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        returnReason: z
          .object({
            name: z.string()
          })
          .nullable(),
        item: z.object({
          name: z.string(),
          readableIdWithRevision: z.string().nullable(),
          itemTrackingType: z.enum([
            "Batch",
            "Inventory",
            "Non-Inventory",
            "Serial"
          ]),
          thumbnailPath: z.string().nullable()
        })
      })
      .meta({ table: "purchaseReturnOrderLine" })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLines(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getPurchaseReturnOrderLine = defineServiceFn({
  publish: "read",
  title: "Get purchase return order line",
  output: rows.purchaseReturnOrderLine
    .pick({
      closedComplete: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      id: true,
      itemId: true,
      lineNumber: true,
      purchaseInvoiceLineId: true,
      purchaseOrderLineId: true,
      purchaseReturnOrderId: true,
      quantity: true,
      quantityShipped: true,
      receiptLineId: true,
      restockFeePercent: true,
      returnReasonId: true,
      unitOfMeasureCode: true,
      unitPrice: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "purchaseReturnOrderLine" }),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const getPurchaseReturnOrderLineTrackedEntities = defineServiceFn({
  publish: "read",
  title: "Get purchase return order line tracked entities",
  output: z.array(
    rows.purchaseReturnOrderLine
      .pick({
        companyId: true,
        createdAt: true,
        createdBy: true,
        quantity: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        purchaseReturnOrderLineId: z.string(),
        trackedEntityId: z.string(),
        trackedEntity: z.object({
          id: z.string(),
          readableId: z.string().nullable(),
          status: z.enum([
            "Available",
            "Consumed",
            "On Hold",
            "Rejected",
            "Reserved",
            "Scrapped"
          ]),
          quantity: z.number()
        })
      })
      .meta({ table: "purchaseReturnOrderLine" })
  ),
  input: z.looseObject({ lineIds: z.array(z.string()) }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderLineTrackedEntities(
        ctx.asCaller.supabase,
        payload(ctx, input.lineIds).build() as never
      )
    );
  }
});

export const insertPurchaseReturnOrder = defineServiceFn({
  publish: true,
  title: "Insert purchase return order",
  output: rows.purchaseReturnOrder
    .pick({ id: true, purchaseReturnOrderId: true })
    .meta({ table: "purchaseReturnOrder" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.returns": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertPurchaseReturnOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert() as never
      )
    );
  }
});

export const deletePurchaseReturnOrder = defineServiceFn({
  publish: "destructive",
  title: "Delete purchase return order",
  output: z.array(
    rows.purchaseReturnOrder
      .pick({ id: true })
      .meta({ table: "purchaseReturnOrder" })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchaseReturnOrder(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never
      )
    );
  }
});

export const deletePurchaseReturnOrderLine = defineServiceFn({
  publish: "destructive",
  title: "Delete purchase return order line",
  output: z.array(
    rows.purchaseReturnOrderLine
      .pick({ id: true })
      .meta({ table: "purchaseReturnOrderLine" })
  ),
  input: z.looseObject({ lineId: z.string() }),
  permission: { "purchasing.returns": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePurchaseReturnOrderLine(
        ctx.asCaller.supabase,
        input.lineId as never
      )
    );
  }
});

export const getPurchaseReturnOrderShipments = defineServiceFn({
  publish: "read",
  title: "Get purchase return order shipments",
  output: z.array(
    rows.shipment
      .pick({
        id: true,
        shipmentId: true,
        status: true,
        postingDate: true,
        createdAt: true
      })
      .meta({ table: "shipment" })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderShipments(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getPurchaseReturnOrderCredits = defineServiceFn({
  publish: "read",
  title: "Get purchase return order credits",
  output: z.array(
    z.object({
      id: z.string(),
      memoId: z.string(),
      status: z.enum(["Draft", "Posted", "Voided"]),
      amount: z.number(),
      currencyCode: z.string(),
      memoDate: z.string(),
      postingDate: z.string().nullable()
    })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderCredits(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const getPurchaseReturnOrderIssues = defineServiceFn({
  publish: "read",
  title: "Get purchase return order issues",
  output: z.array(
    z.object({
      id: z.string(),
      purchaseReturnOrderLineId: z.string(),
      nonConformance: z.object({
        id: z.string(),
        nonConformanceId: z.string(),
        name: z.string(),
        status: z.enum(["Closed", "In Progress", "Registered"])
      })
    })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseReturnOrderIssues(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const shortClosePurchaseReturnOrderLine = defineServiceFn({
  publish: true,
  title:
    'Short-close ("stop expecting") a supplier return line — the shortClosePurchaseOrderLine mechanic',
  input: z.looseObject({
    lineId: z.string(),
    purchaseReturnOrderId: z.string(),
    intent: z.enum(["close", "reopen"])
  }),
  permission: { "purchasing.returns": "Edit" },
  async run(ctx, input) {
    return await service.shortClosePurchaseReturnOrderLine(
      ctx.asSystem.pg,
      payload(ctx, input).withUser().build() as never
    );
  }
});

export const getReturnableLinesForSupplier = defineServiceFn({
  publish: "read",
  title:
    "Returnable receipt lines for a supplier, searched + paginated in the database via the get_returnable_receipt_lines RPC",
  output: z.array(
    z.object({
      alreadyReturned: z.number(),
      itemId: z.string(),
      itemName: z.string(),
      itemReadableId: z.string(),
      itemTrackingType: z.string(),
      purchaseOrderLineId: z.string(),
      purchaseOrderReadableId: z.string(),
      receiptLineId: z.string(),
      receiptReadableId: z.string(),
      receivedQuantity: z.number(),
      returnableQuantity: z.number(),
      totalCount: z.number(),
      unitOfMeasureCode: z.string(),
      unitPrice: z.number()
    })
  ),
  input: z.looseObject({
    supplierId: z.string(),
    purchaseOrderId: z.string().optional(),
    search: z.string().optional(),
    limit: z.number().optional(),
    offset: z.number().optional()
  }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableLinesForSupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.supplierId as never,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getReturnableEntitiesForSupplier = defineServiceFn({
  publish: "read",
  title:
    "Entity picker source for supplier return lines: serials/batches on hand that were received from this supplier",
  output: z.union([
    z.array(z.unknown()),
    z.array(
      z.object({
        id: z.string(),
        readableId: z.string().nullable(),
        quantity: z.number(),
        status: z.enum([
          "Available",
          "Consumed",
          "On Hold",
          "Rejected",
          "Reserved",
          "Scrapped"
        ]),
        attributes: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ])
      })
    ),
    z.null()
  ]),
  input: z.looseObject({ supplierId: z.string(), itemId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReturnableEntitiesForSupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.supplierId as never,
        input.itemId as never
      )
    );
  }
});

export const getCreditableQuantitiesForPurchaseReturn = defineServiceFn({
  publish: "read",
  title: "Per-line creditable pool = shipped − already credited",
  output: z.array(
    z.object({
      purchaseReturnOrderLineId: z.string(),
      lineNumber: z.number(),
      quantityShipped: z.number(),
      quantityCredited: z.number(),
      creditableQuantity: z.number(),
      unitPrice: z.number(),
      restockFeePercent: z.number()
    })
  ),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.returns": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCreditableQuantitiesForPurchaseReturn(
        ctx.asCaller.supabase,
        input.purchaseReturnOrderId as never,
        ctx.company.id
      )
    );
  }
});

export const createPurchaseReturnOrderCredit = defineServiceFn({
  publish: true,
  title:
    "Issue supplier credit: one AP memo + per-line purchaseReturnOrderCreditLine breakdown",
  output: z.string(),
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
  permission: { "invoicing.supplierCredits": "Create" },
  async run(ctx, input) {
    return await service.createPurchaseReturnOrderCredit(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      payload(ctx, input).withGroup().withUser().forUpsert() as never
    );
  }
});

export const createReplacementPurchaseOrder = defineServiceFn({
  publish: true,
  title:
    "Create a replacement purchase order from a supplier return: a Draft order of the return lines, priced from the linked order line, else the supplier part",
  description: "One replacement per return.",
  output: rows.purchaseOrder
    .pick({ id: true })
    .meta({ table: "purchaseOrder" }),
  input: z.looseObject({ purchaseReturnOrderId: z.string() }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createReplacementPurchaseOrder(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().withUser().forUpsert() as never,
        ctx.asSystem.supabase
      )
    );
  }
});

export const createSupplierInteractionDocumentUploadUrl = defineServiceFn({
  publish: true,
  title:
    "Create a presigned upload URL for a supplier interaction (purchase order/supplier quote/RFQ) document",
  output: z.object({
    signedUrl: z.string(),
    token: z.string(),
    path: z.string()
  }),
  input: z.looseObject({ interactionId: z.string(), name: z.string() }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSupplierInteractionDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const getSupplierInteractionDocumentDownloadUrl = defineServiceFn({
  publish: "read",
  title:
    "Get a signed download URL for a supplier interaction (purchase order/supplier quote/RFQ) document",
  description: `A signed link to a file on the supplier interaction's Files tab, valid for an
hour (\`expiresIn\`, in seconds). The response carries the link, never the
file. \`name\` is the file's name as
\`purchasing_getSupplierInteractionDocuments\` lists it, or the name given to
\`purchasing_createSupplierInteractionDocumentUploadUrl\` (an image converted on upload, such as HEIC,
is listed as \`.jpg\` or \`.webp\`). A file that is not
there is not found.`,
  output: z.object({
    path: z.string(),
    signedUrl: z.string(),
    expiresIn: z.number()
  }),
  input: z.object({
    interactionId: z.string().min(1),
    name: z.string().min(1)
  }),
  // Read for an invoice too: a cross-module reader.
  permission: {
    anyOf: [
      { "purchasing.purchaseOrders": "View" },
      { "invoicing.purchaseInvoices": "View" }
    ]
  },
  async run(ctx, { interactionId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "supplier-interaction",
      entityId: interactionId,
      name
    });
  }
});

export const createSupplierInteractionLineDocumentUploadUrl = defineServiceFn({
  publish: true,
  title:
    "Create a presigned upload URL for a supplier interaction LINE document",
  output: z.object({
    signedUrl: z.string(),
    token: z.string(),
    path: z.string()
  }),
  input: z.looseObject({ lineId: z.string(), name: z.string() }),
  permission: { "purchasing.purchaseOrders": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSupplierInteractionLineDocumentUploadUrl(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const getSupplierInteractionLineDocumentDownloadUrl = defineServiceFn({
  publish: "read",
  title: "Get a signed download URL for a supplier interaction LINE document",
  description: `A signed link to a file on the line's Files tab, valid for an hour
(\`expiresIn\`, in seconds). The response carries the link, never the file.
\`name\` is the file's name as \`purchasing_getSupplierInteractionLineDocuments\`
lists it, or the name given to
\`purchasing_createSupplierInteractionLineDocumentUploadUrl\` (an image converted on upload, such as HEIC,
is listed as \`.jpg\` or \`.webp\`). A file that is
not there is not found.`,
  output: z.object({
    path: z.string(),
    signedUrl: z.string(),
    expiresIn: z.number()
  }),
  input: z.object({ lineId: z.string().min(1), name: z.string().min(1) }),
  permission: { "purchasing.purchaseOrders": "View" },
  async run(ctx, { lineId, name }) {
    return signRecordFileUrl(ctx, {
      folder: "supplier-interaction-line",
      entityId: lineId,
      name
    });
  }
});

export const getLeases = defineServiceFn({
  publish: "read",
  title: "Get leases",
  output: z
    .array(
      rows.leases
        .pick({
          activatedAt: true,
          annualEscalationPercent: true,
          assetCount: true,
          assignee: true,
          classification: true,
          closedAt: true,
          commencementDate: true,
          commencementJournalId: true,
          companyId: true,
          createdAt: true,
          createdBy: true,
          currencyCode: true,
          currentLiability: true,
          description: true,
          discountRate: true,
          endDate: true,
          endRemindedFor: true,
          id: true,
          invoiceFromDate: true,
          leaseId: true,
          locationId: true,
          name: true,
          nextDueDate: true,
          noticeDate: true,
          noticeRemindedFor: true,
          paymentAmount: true,
          paymentFrequency: true,
          paymentTiming: true,
          status: true,
          supplierContactId: true,
          supplierId: true,
          supplierLocationId: true,
          supplierName: true,
          updatedAt: true,
          updatedBy: true
        })
        .extend({
          customFields: z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        })
        .meta({ table: "lease" })
    )
    .nullable(),
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getLeases(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getLease = defineServiceFn({
  publish: "read",
  title: "Get lease",
  output: rows.leases
    .pick({
      activatedAt: true,
      annualEscalationPercent: true,
      assetCount: true,
      assignee: true,
      classification: true,
      closedAt: true,
      commencementDate: true,
      commencementJournalId: true,
      companyId: true,
      createdAt: true,
      createdBy: true,
      currencyCode: true,
      currentLiability: true,
      description: true,
      discountRate: true,
      endDate: true,
      endRemindedFor: true,
      id: true,
      invoiceFromDate: true,
      leaseId: true,
      locationId: true,
      name: true,
      nextDueDate: true,
      noticeDate: true,
      noticeRemindedFor: true,
      paymentAmount: true,
      paymentFrequency: true,
      paymentTiming: true,
      status: true,
      supplierContactId: true,
      supplierId: true,
      supplierLocationId: true,
      supplierName: true,
      updatedAt: true,
      updatedBy: true
    })
    .extend({
      customFields: z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.record(
          z.string(),
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(z.string(), z.unknown()),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.array(
          z.union([
            z.string(),
            z.number(),
            z.boolean(),
            z.record(
              z.string(),
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.array(
              z.union([
                z.string(),
                z.number(),
                z.boolean(),
                z.record(z.string(), z.unknown()),
                z.array(z.unknown()),
                z.null()
              ])
            ),
            z.null()
          ])
        ),
        z.null()
      ])
    })
    .meta({ table: "lease" }),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLease(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const insertLease = defineServiceFn({
  publish: true,
  title: "Create a lease",
  description: `The caller supplies \`leaseId\`, the readable LSE number. The app draws it from
the sequence.`,
  output: rows.lease.pick({ id: true, leaseId: true }).meta({ table: "lease" }),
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
    customFields: z.unknown().optional()
  }),
  permission: { "purchasing.leases": "Create" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertLease(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

export const updateLeaseDetails = defineServiceFn({
  publish: true,
  title: "Update a lease's details",
  description: `The details are its name, notes, owner and notice date (\`leaseDetailFields\`).
They stay editable in every status, because nothing is measured from them.`,
  output: rows.lease.pick({ id: true }).meta({ table: "lease" }),
  input: z.looseObject({
    id: z.string(),
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    assignee: z.string().nullable().optional(),
    noticeDate: z.string().nullable().optional()
  }),
  permission: { "purchasing.leases": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateLeaseDetails(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate() as never
      )
    );
  }
});

export const deleteLease = defineServiceFn({
  publish: "destructive",
  title: "Only a Draft lease can be deleted; cancel an active one",
  output: z.array(rows.lease.pick({ id: true }).meta({ table: "lease" })),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLease(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const getLeaseLines = defineServiceFn({
  publish: "read",
  title: "The lease's assets in their order",
  output: z.array(
    rows.leaseLine
      .pick({
        classificationOverride: true,
        classificationOverrideReason: true,
        companyId: true,
        createdAt: true,
        createdBy: true,
        description: true,
        economicLifeMonths: true,
        fairValue: true,
        fixedAssetId: true,
        id: true,
        initialLiability: true,
        initialRouAsset: true,
        leaseId: true,
        lesseeClassification: true,
        locationId: true,
        ownershipTransfers: true,
        paymentAmount: true,
        purchaseOptionAmount: true,
        purchaseOptionReasonablyCertain: true,
        rouAssetCost: true,
        serialNumber: true,
        sortOrder: true,
        specializedAsset: true,
        status: true,
        updatedAt: true,
        updatedBy: true
      })
      .extend({
        classificationInputs: z.union([
          z.string(),
          z.number(),
          z.boolean(),
          z.record(
            z.string(),
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.array(
            z.union([
              z.string(),
              z.number(),
              z.boolean(),
              z.record(z.string(), z.unknown()),
              z.array(z.unknown()),
              z.null()
            ])
          ),
          z.null()
        ]),
        fixedAsset: z
          .object({
            item: z
              .object({
                thumbnailPath: z.string().nullable()
              })
              .nullable()
          })
          .nullable()
      })
      .meta({ table: "leaseLine" })
  ),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseLines(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const getLeasePayments = defineServiceFn({
  publish: "read",
  title:
    "Every payment row of every asset: a long lease of many assets runs past PostgREST's 1,000-row page",
  output: z.array(rows.leasePayment),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeasePayments(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const deleteLeaseLine = defineServiceFn({
  publish: "destructive",
  title: "Removes an asset, and its payment rows with it, from a Draft lease",
  output: z.array(
    rows.leaseLine.pick({ id: true }).meta({ table: "leaseLine" })
  ),
  input: z.looseObject({ leaseId: z.string(), leaseLineId: z.string() }),
  permission: { "purchasing.leases": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLeaseLine(
        ctx.asCaller.supabase,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const upsertLeasePayment = defineServiceFn({
  publish: true,
  title:
    "Add or change one payment row of a Draft lease's asset (a rent holiday, an irregular step)",
  output: rows.leasePayment.pick({ id: true }).meta({ table: "leasePayment" }),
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
  permission: { "purchasing.leases": "Edit" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertLeasePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).withUser().forUpdate() as never
      )
    );
  }
});

export const deleteLeasePayment = defineServiceFn({
  publish: "destructive",
  title: "Delete lease payment",
  output: z.array(
    rows.leasePayment.pick({ id: true }).meta({ table: "leasePayment" })
  ),
  input: z.looseObject({ leaseId: z.string(), paymentId: z.string() }),
  permission: { "purchasing.leases": "Full" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteLeasePayment(
        ctx.asCaller.supabase,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getLeaseSchedule = defineServiceFn({
  publish: "read",
  title:
    "The monthly schedule of every asset, each line with whether its lease run rows have posted: a long lease of many assets runs past PostgREST's 1,000-row page",
  output: z.array(
    z.object({
      closingLiability: z.number(),
      closingRouAsset: z.number(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      id: z.string(),
      interestAmount: z.number(),
      journalId: z.string().nullable(),
      leaseCost: z.number(),
      leaseId: z.string(),
      leaseLineId: z.string(),
      openingLiability: z.number(),
      paymentAmount: z.number(),
      periodDate: z.string(),
      postedAt: z.string().nullable(),
      principalAmount: z.number(),
      rouAmortization: z.number(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable(),
      rows: z.array(
        z.object({
          id: z.string(),
          type: z.enum([
            "Accrual",
            "Amortization",
            "Cost Relief",
            "Deferral",
            "Interest",
            "Loss Provision"
          ]),
          status: z.enum(["Planned", "Posted"]),
          journalId: z.string().nullable()
        })
      )
    })
  ),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseSchedule(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const getLeaseEvents = defineServiceFn({
  publish: "read",
  title: "Get lease events",
  output: z.array(rows.leaseEvent),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseEvents(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const getLeaseRelatedDocuments = defineServiceFn({
  publish: "read",
  title:
    "The purchase invoices that bill the lease, and the journals that name it",
  output: z.object({
    purchaseInvoices: z.array(
      z.object({
        id: z.string(),
        invoiceId: z.string(),
        status: z.enum([
          "Debit Note Issued",
          "Draft",
          "Open",
          "Overdue",
          "Paid",
          "Partially Paid",
          "Pending",
          "Return",
          "Voided"
        ]),
        dateIssued: z.string().nullable()
      })
    ),
    journals: z.array(
      z.object({
        id: z.string(),
        journalEntryId: z.string(),
        postingDate: z.string(),
        status: z.enum([
          "Draft",
          "Posted",
          "Provisional",
          "Reversed",
          "Superseded"
        ]),
        sourceType: z
          .enum([
            "Asset Depreciation",
            "Asset Disposal",
            "Asset Transfer",
            "Burden",
            "Charge",
            "Credit Memo",
            "Debit Memo",
            "Inbound Inspection",
            "Inventory Adjustment",
            "Job Close",
            "Job Consumption",
            "Job Receipt",
            "Lease",
            "Lease Run",
            "Maintenance Event",
            "Manual",
            "Non-Conformance",
            "Opening Balance",
            "Payment",
            "Production Event",
            "Production Order",
            "Project Close",
            "Project Expense",
            "Project Issue",
            "Project Transfer",
            "Purchase Invoice",
            "Purchase Receipt",
            "Purchase Return",
            "Purchase Return Shipment",
            "Reimbursement",
            "Revenue Recognition",
            "Sales Invoice",
            "Sales Return",
            "Sales Return Receipt",
            "Sales Return Shipment",
            "Sales Shipment",
            "Service Job",
            "Service Order",
            "Timesheet",
            "Transfer Receipt"
          ])
          .nullable()
      })
    )
  }),
  input: z.looseObject({ leaseId: z.string() }),
  permission: { "purchasing.leases": "View" },
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getLeaseRelatedDocuments(
        ctx.asCaller.supabase,
        input.leaseId as never,
        ctx.company.id
      )
    );
  }
});

export const getSupplierStage = defineServiceFn({
  publish: "read",
  title: "Get a supplier stage",
  output: z
    .object({
      color: z.string().nullable(),
      companyId: z.string(),
      createdAt: z.string(),
      createdBy: z.string(),
      id: z.string(),
      name: z.string(),
      updatedAt: z.string().nullable(),
      updatedBy: z.string().nullable()
    })
    .meta({ table: "supplierStage" }),
  input: z.object({ supplierStageId: z.string() }),
  permission: { "purchasing.supplierStages": "View" },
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

export const getSupplierStages = defineServiceFn({
  publish: "read",
  title: "Get supplier stages",
  output: z.array(
    z
      .object({
        color: z.string().nullable(),
        id: z.string(),
        name: z.string()
      })
      .meta({ table: "supplierStage" })
  ),
  input: z.object({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: { "purchasing.supplierStages": "View" },
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSupplierStages(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

export const getSupplierStagesList = defineServiceFn({
  publish: "read",
  title: "Get supplier stages list",
  output: z.array(
    z
      .object({
        color: z.string().nullable(),
        id: z.string(),
        name: z.string()
      })
      .meta({ table: "supplierStage" })
  ),
  input: z.object({}),
  permission: "employee",
  async run(ctx) {
    return unwrap(
      ctx,
      await service.getSupplierStagesList(ctx.asCaller.supabase, ctx.company.id)
    );
  }
});

export const createSupplierStage = defineServiceFn({
  publish: true,
  title: "Create a supplier stage",
  output: z.array(
    z
      .object({
        id: z.string()
      })
      .meta({ table: "supplierStage" })
  ),
  input: z.object({
    name: z.string().trim().min(1),
    color: z.enum(colorNames).nullish()
  }),
  permission: { "purchasing.supplierStages": "Create" },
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

export const updateSupplierStage = defineServiceFn({
  publish: true,
  title: "Update a supplier stage",
  output: z.array(
    z
      .object({
        id: z.string()
      })
      .meta({ table: "supplierStage" })
  ),
  input: z.object({
    id: z.string(),
    name: z.string().trim().min(1),
    color: z
      .enum(colorNames)
      .nullish()
      .describe(
        "A badge color. Leave out to keep the stage's color; null clears it."
      )
  }),
  permission: { "purchasing.supplierStages": "Edit" },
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

export const deleteSupplierStage = defineServiceFn({
  publish: "destructive",
  title:
    "Delete a supplier stage. Its suppliers keep their Supplier Status and lose the stage",
  output: z.array(
    z
      .object({
        id: z.string()
      })
      .meta({ table: "supplierStage" })
  ),
  input: z.object({ supplierStageId: z.string() }),
  permission: { "purchasing.supplierStages": "Full" },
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

export const getRequestQuoteRows = defineServiceFn({
  publish: true,
  title: "Get the parts an item's Request Quote offers",
  description: `The item, and the parts to buy for one of it from its Active make method,
or its latest version without one; a row's \`quantity\` is for one of the
item, in the part's inventory unit. Each has a supplier to start from
(\`defaultSupplierId\`): the preferred supplier, else the only supplier with
a supplier part. purchasing_requestQuoteFromItem takes the rows chosen as
its \`lines\`. Also needs View on the item's own page.`,
  output: z.object({
    item: z.object({
      id: z.string(),
      readableId: z.string(),
      name: z.string(),
      replenishmentSystem: z.enum(["Buy", "Buy and Make", "Make"]),
      defaultSupplierId: z.string().nullable()
    }),
    rows: z.array(
      z.object({
        itemId: z.string(),
        itemReadableId: z.string(),
        description: z.string(),
        unitOfMeasureCode: z.string().nullable(),
        quantity: z.number(),
        usedIn: z.array(z.string()),
        defaultSupplierId: z.string().nullable()
      })
    )
  }),
  input: z.object({
    itemId: z.string().min(1).describe("The item the quote is for.")
  }),
  // The item's own page is checked in `run`: a row rule cannot sit beside a page.
  permission: { "purchasing.rfqs": "View" },

  async run(ctx, { itemId }) {
    const refused = await refusalOf(ctx, itemRule("View", { id: "itemId" }), {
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
    if (item.error) return ctx.error("notFound", "Item not found");

    const methods = await client
      .from("makeMethod")
      .select("id, status, version")
      .eq("itemId", itemId)
      .eq("companyId", companyId)
      .order("version", { ascending: false });
    if (methods.error) {
      return ctx.error("internal", "Failed to read the methods", methods.error);
    }
    const method =
      methods.data.find((m) => m.status === "Active") ?? methods.data[0];

    let lines: RfqLineFromMethod[] = [];
    if (method) {
      const tree = await getMethodTreeArray(client, method.id);
      if (tree.error) {
        return ctx.error(
          "internal",
          "Failed to read the Bill of Material",
          tree.error
        );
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
      return ctx.error(
        "internal",
        "Failed to read the suppliers",
        replenishment.error ?? supplierParts.error
      );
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

export const requestQuoteFromItem = defineServiceFn({
  publish: true,
  title:
    "Creates the Draft RFQs for an item or its Bill of Material, one per set of suppliers, in one transaction. Nothing goes to a supplier until each RFQ is finalized",
  description: "Returns `rfqs`, the id and number of each new RFQ.",
  output: z.object({
    rfqs: z.array(
      z.object({
        id: z.string(),
        rfqId: z.string()
      })
    )
  }),
  input: requestQuoteValidator,
  permission: { "purchasing.rfqs": "Create" },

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
    if (rfqs instanceof CarbonError) return rfqs;
    return { rfqs };
  }
});
