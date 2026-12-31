// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { anyOfRule, rowRule } from "@carbon/api/permissions";
import { backdatedPostingDateInput } from "@carbon/api/postings";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, run, unwrap } from "@carbon/api/service-tools.server";
import { Permissions } from "@carbon/database/access";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import { classify } from "@carbon/database/database-error";
import {
  SALES_INVOICE_SEND_VIAS,
  salesInvoiceSendsViaStripe
} from "@carbon/database/invoice-automation";
import {
  assertPostingStatusUnchanged,
  journalPostingStatus
} from "@carbon/database/journal-posting-status";
import {
  approvalRequestStatus,
  forceDeleteRequestStatus,
  purchaseInvoiceStatus,
  salesInvoiceStatus
} from "@carbon/database/lifecycle";
import * as paymentRequests from "@carbon/database/payment-requests";
import { Result } from "@carbon/database/postgrest";
import { deriveRate } from "@carbon/database/precision";
import { getAdminApprovers, isCompanyAdmin } from "@carbon/ee/approvals.server";
import {
  linkFinancingPayment,
  markFinancingRequestsPaid,
  reopenFinancingRequests
} from "@carbon/ee/contract-financing.server";
import {
  getRampBillLinkOptions,
  linkRampBillToInvoice,
  unlinkRampBillFromInvoice
} from "@carbon/ee/ramp.server";
import {
  dedupeViolations,
  evaluateSalesRulesForSalesDocument,
  isBlocked,
  resolveSalesInvoiceShipTo,
  resolveSalesOrderShipTo
} from "@carbon/ee/rules.server";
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
import { storage } from "@carbon/files";
import { checkPartyContactRequirement } from "@carbon/lib/party-contact.server";
import { trackWorkEvent } from "@carbon/lib/telemetry";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import { indexByMapped, pluckUnique } from "@carbon/utils/arrays";
import { datetime } from "@carbon/utils/datetime";
import { getErrorMessage } from "@carbon/utils/errors";
import { taxableBase } from "@carbon/utils/tax";
import { sql } from "kysely";
import { z } from "zod";
import * as accountingPostings from "~/modules/accounting/accounting.service";
import {
  lineTaxForUpsert,
  updatedTaxCodeId
} from "~/modules/accounting/accounting.utils";
import { upsertDocument } from "~/modules/documents/documents.service";
import {
  resolveItemIdFromExtractedText,
  upsertPart
} from "~/modules/items/items.service";
import {
  chargeNumberError,
  chargeNumbersError
} from "~/modules/projects/projects.service";
import {
  deletePurchaseInvoiceLineReleasingLeases,
  deletePurchaseInvoiceReleasingLeases,
  purchaseOrderFundsGate,
  resolvePurchaseLineTax
} from "~/modules/purchasing/purchasing.service";
import * as purchasingPostings from "~/modules/purchasing/purchasing.service";
import {
  deleteRentalCreditMemoReleasingPeriods,
  deleteSalesInvoiceLineReleasingRentals,
  deleteSalesInvoiceReleasingRentals,
  recalculateSalesDocumentTaxes,
  recordSalesRuleOutcome,
  resolveSalesLineTax
} from "~/modules/sales/sales.service";
import {
  getCompanySettings,
  getNextSequence
} from "~/modules/settings/settings.service";
import {
  FORCE_DELETE_MIN_REASON_LENGTH,
  FORCE_DELETE_NO_APPROVER_MESSAGE,
  FORCE_DELETE_UNKNOWN_APPROVER_MESSAGE,
  forceDeleteNotifiedApproverIds,
  forceDeleteApprovalRefusal,
  forceDeleteDocumentLabel,
  forceDeleteStatusRefusal,
  forceDeleteDocumentTypes,
  forceDeleteWithdrawRefusal,
  isForceDeleteConfirmed
} from "~/modules/shared/shared.models";
import {
  refuseStripeSendInSandbox,
  refuseUnlessOwned,
  refuseWithoutEmailDelivery
} from "~/modules/shared/shared.service";
import {
  designatedApproverId,
  invokePosting
} from "~/modules/shared/shared.service";
import { stripSpecialCharacters } from "~/utils/string";
import {
  importOpenPayablesValidator,
  importOpenReceivablesValidator,
  isMemoLocked,
  isPurchaseInvoiceLocked,
  paymentRequestStatusTypes,
  paymentRequestValidator,
  paymentUpdateValidator,
  paymentValidator,
  purchaseInvoiceValidator,
  reimbursementLinesValidator,
  reimbursementPaymentValidator,
  reimbursementUpdateValidator,
  salesInvoiceLineValidator,
  salesInvoicePostOptionsValidator
} from "./invoicing.models";
import type { SalesRuleCheck, StripeSendContext } from "./invoicing.service";
import * as service from "./invoicing.service";

const logger = getLogger("erp", "invoicing");

// --- Shared -------------------------------------------------------------------

const customFieldValues = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()])
);
// --- Sales invoices -----------------------------------------------------------
const salesInvoiceFields = [
  "invoiceCustomerId",
  "customerId",
  "dateIssued",
  "paymentTermId",
  "currencyCode",
  "invoiceCustomerContactId",
  "invoiceCustomerLocationId",
  "locationId",
  "customerReference",
  "exchangeRate",
  "dateDue",
  "datePaid"
] as const;

/**
 * Set one field on one or more sales invoices.
 *
 * @remarks
 * Refused when any of the invoices is posted, except for the issue, due and
 * paid dates. A new invoice customer brings its currency at today's rate
 * (a customer with none keeps the invoice's) and clears the invoice contact
 * and address. A new customer clears the ship-to of each invoice whose
 * customer changes; the customer, the invoice customer and the issue date
 * cannot be cleared. A new issue date or payment term recomputes the due
 * date, so it takes one invoice at a time. A new currency brings today's
 * exchange rate. An empty value clears any other field. A customer, contact,
 * location or payment term must be the company's. Refused when none of the
 * invoices is the company's.
 *
 * @param ids - The sales invoices to change. See invoicing_getSalesInvoices.
 * @param field - The field to set.
 * @param value - The new value: an id, text, a number or a date (YYYY-MM-DD). Empty or null clears the field.
 *
 * @mcp
 */
export const updateSalesInvoiceField = defineServiceFn({
  input: service.fieldUpdate(salesInvoiceFields),
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, { ids, field, value }) {
    if (field === "customerId") {
      // The panel's customer field is required, as the column is.
      if (!value)
        return new ValidationError({ message: "Customer is required" });
      // A customer's company never changes, so this read needs no lock.
      const refused = await refuseUnlessOwned(ctx, "customer", { id: value });
      if (refused) return refused;
      return service.changeSalesInvoiceCustomer(ctx, {
        ids,
        customerId: value
      });
    }
    return service.updateInvoiceField(ctx, "salesInvoice", {
      ids,
      field,
      value
    });
  }
});
const salesInvoiceLineInput = salesInvoiceLineValidator.safeExtend({
  customFields: customFieldValues.optional(),
  acknowledged: z.boolean().default(false)
});

/**
 * Add a line to a sales invoice.
 *
 * @remarks
 * Refused while the invoice is posted. `discountPercent` is in percent points
 * (0–100). A line with an item is first checked against the sales rules at
 * the invoice's ship-to (none is assumed when the invoice has none): an
 * error, or a warning not `acknowledged`, returns `violations` and adds
 * nothing.
 *
 * @mcp
 */
export const createSalesInvoiceLine = defineServiceFn({
  // A plain string, not the form validator's text field: the route sends
  // "" for a code the user cleared, which must not read as "not sent".
  input: salesInvoiceLineInput.safeExtend({
    taxCodeId: z.string().optional()
  }),
  permission: Permissions.Invoicing.SalesInvoices.Create,

  async run(ctx, { id: _id, acknowledged, customFields, ...input }) {
    const line = service.salesInvoiceLineRow(input);
    // Only service job invoicing writes a Service line with no item.
    if (line.invoiceLineType === "Service" && !line.itemId) {
      return new ValidationError({ message: "Item is required" });
    }
    const locked = await service.unlockedSalesInvoice(
      ctx,
      line.invoiceId,
      "Cannot modify a locked sales invoice. Reopen it first."
    );
    if (locked) return locked;

    let check: SalesRuleCheck = { violations: [], ruleNames: {} };
    if (line.itemId) {
      // A standalone line has no order, so the invoice's own ship-to.
      const shipTo = await resolveSalesInvoiceShipTo(
        ctx.asSystem.supabase,
        line.invoiceId,
        ctx.company.id
      );
      const gate = await service.salesInvoiceLineGate(ctx, {
        invoiceId: line.invoiceId,
        lineId: null,
        itemId: line.itemId,
        quantity: line.quantity ?? 1,
        shipTo,
        acknowledged
      });
      if (gate.blocked) return gate.blocked;
      check = gate.check;
    }

    // A caller that sends no tax code (the API, MCP) takes the resolved tax;
    // a non-taxable item carries none.
    const tax = await resolveSalesLineTax(
      ctx.asCaller.supabase,
      ctx.company.id,
      {
        document: "salesInvoice",
        documentId: line.invoiceId,
        lineId: null,
        itemId: line.itemId,
        taxCodeId: line.taxCodeId,
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return new ValidationError({ message: tax.error });

    const created = await service.upsertSalesInvoiceLine(
      ctx.asCaller.supabase,
      {
        ...line,
        ...lineTaxForUpsert(tax.data),
        companyId: ctx.company.id,
        createdBy: ctx.auditUserId,
        customFields
      }
    );
    if (created.error) {
      return new InternalError({
        message: "Failed to create sales invoice line.",
        cause: created.error
      });
    }

    if (line.itemId && check.violations.length > 0) {
      await service.recordSalesInvoiceLineOutcome(
        ctx,
        {
          invoiceId: line.invoiceId,
          lineId: created.data.id,
          itemId: line.itemId
        },
        "acknowledged",
        check
      );
    }
    return { salesInvoiceLineId: created.data.id };
  }
});

/**
 * Change a sales invoice line.
 *
 * @remarks
 * Refused while the invoice is posted, and for a line that is not on
 * `invoiceId`. A line with an item is first checked against the sales rules
 * (see `createSalesInvoiceLine`); a line converted from a sales order is
 * checked at that order's ship-to.
 *
 * @mcp
 */
export const updateSalesInvoiceLine = defineServiceFn({
  input: salesInvoiceLineInput.safeExtend({ id: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Create,

  async run(ctx, { id, acknowledged, customFields, ...input }) {
    const line = service.salesInvoiceLineRow(input);
    const refused = await refuseUnlessOwned(ctx, "salesInvoiceLine", {
      id,
      invoiceId: line.invoiceId
    });
    if (refused) return refused;
    const locked = await service.unlockedSalesInvoice(
      ctx,
      line.invoiceId,
      "Cannot modify a locked sales invoice. Reopen it first."
    );
    if (locked) return locked;

    // A Service line saved with no item must have had none: a service job's
    // labor or fixed price line. A line with an item keeps one.
    if (line.invoiceLineType === "Service" && !line.itemId) {
      const stored = await ctx.asSystem.supabase
        .from("salesInvoiceLine")
        .select("itemId")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .single();
      if (stored.error) {
        return new InternalError({
          message: "Failed to load the sales invoice line",
          cause: stored.error
        });
      }
      if (stored.data.itemId) {
        return new ValidationError({ message: "Item is required" });
      }
    }

    let check: SalesRuleCheck = { violations: [], ruleNames: {} };
    if (line.itemId) {
      const serviceRole = ctx.asSystem.supabase;
      const existing = await serviceRole
        .from("salesInvoiceLine")
        .select("salesOrderId")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (existing.error) {
        // A failed read must not evaluate the wrong destination.
        return new InternalError({
          message: "Failed to load the sales invoice line",
          cause: existing.error
        });
      }
      // An order's line ships where the order does (drop-ship included).
      const shipTo = existing.data?.salesOrderId
        ? await resolveSalesOrderShipTo(
            serviceRole,
            existing.data.salesOrderId,
            ctx.company.id
          )
        : await resolveSalesInvoiceShipTo(
            serviceRole,
            line.invoiceId,
            ctx.company.id
          );
      const gate = await service.salesInvoiceLineGate(ctx, {
        invoiceId: line.invoiceId,
        lineId: id,
        itemId: line.itemId,
        quantity: line.quantity ?? 1,
        shipTo,
        acknowledged
      });
      if (gate.blocked) return gate.blocked;
      check = gate.check;
    }

    // A non-taxable item carries no tax, and a code sets the rate.
    const tax = await resolveSalesLineTax(
      ctx.asCaller.supabase,
      ctx.company.id,
      {
        document: "salesInvoice",
        documentId: line.invoiceId,
        lineId: id,
        itemId: line.itemId,
        taxCodeId: updatedTaxCodeId(line),
        taxPercent: line.taxPercent
      }
    );
    if (tax.error !== null) return new ValidationError({ message: tax.error });

    const updated = await service.upsertSalesInvoiceLine(
      ctx.asCaller.supabase,
      {
        id,
        ...line,
        ...lineTaxForUpsert(tax.data),
        updatedBy: ctx.auditUserId,
        customFields
      }
    );
    if (updated.error) {
      return new InternalError({
        message: "Failed to update sales invoice line",
        cause: updated.error
      });
    }

    if (line.itemId && check.violations.length > 0) {
      await service.recordSalesInvoiceLineOutcome(
        ctx,
        { invoiceId: line.invoiceId, lineId: id, itemId: line.itemId },
        "acknowledged",
        check
      );
    }
    return { salesInvoiceLineId: id };
  }
});

/**
 * Delete a line of a Draft sales invoice.
 *
 * @remarks
 * Refused while the invoice is posted. A line that billed a rental period, a
 * rental charge or a contract schedule line releases it in the same
 * transaction, so the next invoice run bills it again.
 *
 * @mcp destructive
 */
export const deleteDraftSalesInvoiceLine = defineServiceFn({
  input: z.object({ invoiceId: z.string(), lineId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Full,

  async run(ctx, { invoiceId, lineId }) {
    const locked = await service.unlockedSalesInvoice(
      ctx,
      invoiceId,
      "Cannot delete lines on a locked sales invoice."
    );
    if (locked) return locked;
    const deleted = await Result.tryPromise({
      try: () =>
        deleteSalesInvoiceLineReleasingRentals(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          invoiceId,
          salesInvoiceLineId: lineId,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to delete sales invoice line",
          cause
        })
    });
    if (deleted.isErr()) return deleted.error;
    return { invoiceId, lineId };
  }
});

/**
 * Recalculate the tax of every line on a sales invoice.
 *
 * @remarks
 * Refused while the invoice is posted. Each line takes the tax decision for
 * its item at the invoice's ship-to (`recalculateSalesDocumentTaxes`): run
 * it after the ship-to or the customer's tax code changed. Rental and
 * contract lines keep the tax of their agreement or contract.
 *
 * @mcp
 */
export const recalculateSalesInvoiceTaxes = defineServiceFn({
  input: z.object({ invoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, { invoiceId }) {
    const locked = await service.unlockedSalesInvoice(
      ctx,
      invoiceId,
      "Cannot modify a locked sales invoice. Reopen it first."
    );
    if (locked) return locked;
    const result = await recalculateSalesDocumentTaxes(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        document: "salesInvoice",
        documentId: invoiceId
      }
    );
    if (result.refused) return new RuleError({ message: result.error });
    if (result.error !== null) {
      return new InternalError({
        message: "Failed to recalculate taxes",
        cause: result.error
      });
    }
    return { invoiceId, updated: result.data.updated };
  }
});

/**
 * Delete a Draft sales invoice.
 *
 * @remarks
 * Refused once the invoice is posted. An invoice that billed rental periods,
 * rental charges or contract schedule lines releases them in the same
 * transaction, so the next invoice run bills them again.
 *
 * @mcp destructive
 */
export const deleteDraftSalesInvoice = defineServiceFn({
  input: z.object({ invoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Full,

  async run(ctx, { invoiceId }) {
    const locked = await service.unlockedSalesInvoice(
      ctx,
      invoiceId,
      "Only a Draft sales invoice can be deleted."
    );
    if (locked) return locked;
    const deleted = await Result.tryPromise({
      try: () =>
        deleteSalesInvoiceReleasingRentals(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          invoiceId,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to delete sales invoice",
          cause
        })
    });
    if (deleted.isErr()) return deleted.error;
    return { invoiceId };
  }
});

/**
 * Void a posted sales invoice.
 *
 * @remarks
 * Refused for an invoice that was never posted, is already voided, or has a
 * payment applied (reverse the payment first). The `post-sales-invoice`
 * server function reverses its journal, its stock and its order and shipment
 * updates; its refusal is returned as it is. An invoice dated before the
 * accounting cutover voids only when it booked revenue and tax alone and its
 * receivable is still what it opened with: its posting is built again and
 * negated today.
 *
 * @mcp destructive
 */
export const voidSalesInvoice = defineServiceFn({
  input: z.object({ invoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, { invoiceId }) {
    const invoice = await ctx.asCaller.supabase
      .from("salesInvoice")
      .select("status, postingDate")
      .eq("id", invoiceId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (invoice.error) {
      return new InternalError({
        message: "Failed to void sales invoice",
        cause: invoice.error
      });
    }
    if (!invoice.data)
      return new NotFoundError({ message: "Sales invoice not found" });
    if (!invoice.data.postingDate) {
      return new RuleError({ message: "Can only void posted invoices" });
    }
    if (invoice.data.status === "Voided") {
      return new RuleError({ message: "Sales invoice is already voided" });
    }
    if (
      service.isPaidStatus(invoice.data.status) ||
      (await service.invoiceHasPostedSettlement(
        ctx.asSystem.pg,
        "sales",
        ctx.company.id,
        invoiceId
      ))
    ) {
      return new RuleError({
        message: service.SALES_INVOICE_SETTLED_VOID_ERROR
      });
    }

    const voided = await invokePosting(
      ctx,
      "post-sales-invoice",
      {
        type: "void",
        invoiceId
      },
      service.postSalesInvoice
    );
    if (voided.error) {
      return withFailureMessage(voided.error, "Failed to void sales invoice");
    }
    return { invoiceId };
  }
});

/**
 * Send a posted sales invoice that was not sent, or whose send failed
 *
 * @remarks
 * Refused for an invoice that is not posted, is voided, was already sent, or
 * is being sent: a send queued less than 15 minutes ago may still go out.
 * The invoice reads "Sending…" until the send ends. Without `via`, it goes the
 * way its last send went; never sent, through Stripe when its contract or
 * rental agreement sends via Stripe, else by email.
 * A contact or CC for an invoice sent via Stripe is refused unless `via` is
 * "Email", so a send never switches a Stripe customer to email by accident.
 * Refused when the company has no Email set up for an email send, and in a
 * sandbox for a Stripe send.
 *
 * @param via - "Email" or "Stripe" to choose the channel; absent: the invoice's own.
 * @param customerContact - The customer contact to email, else the invoice's contact. It must have an email address. Not for a send via Stripe.
 * @param cc - Who else gets a copy, instead of the default CC. Absent: the default CC and the receivables mailbox. Not for a send via Stripe.
 * @param bcc - Who gets a copy the others don't see, instead of the default BCC; recorded in the invoice's sent-to. Absent: the company's default BCC. Not for a send via Stripe.
 *
 * @mcp
 */
export const sendSalesInvoice = defineServiceFn({
  input: z.object({
    invoiceId: z.string(),
    via: z.enum(SALES_INVOICE_SEND_VIAS).optional(),
    customerContact: z.string().optional(),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional()
  }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, { invoiceId, via, customerContact, cc, bcc }) {
    const companyId = ctx.company.id;
    const read = await ctx.asCaller.supabase
      .from("salesInvoice")
      .select(
        "id, status, postingDate, sentAt, sendVia, customerId, invoiceCustomerId, invoiceCustomerContactId"
      )
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (read.error) {
      return new InternalError({
        message: "Failed to load sales invoice",
        cause: read.error
      });
    }
    const invoice = read.data;
    if (!invoice) {
      return new NotFoundError({ message: "Sales invoice not found" });
    }

    // Posted, as the header reads it: has a posting date and is not voided.
    if (!invoice.postingDate || invoice.status === "Voided") {
      return new RuleError({ message: "Only a posted invoice can be sent" });
    }
    if (invoice.sentAt) {
      return new RuleError({ message: service.SALES_INVOICE_ALREADY_SENT });
    }

    let viaStripe = via === "Stripe";
    if (via === undefined) {
      const sendsViaStripe = await Result.tryPromise({
        try: () =>
          salesInvoiceSendsViaStripe(ctx.asSystem.supabase, companyId, invoice),
        catch: (cause) =>
          new InternalError({
            message: "Failed to read how the invoice is sent",
            cause
          })
      });
      if (sendsViaStripe.isErr()) return sendsViaStripe.error;
      viaStripe = sendsViaStripe.value;
    }
    // A contact would switch a customer who pays through Stripe to an emailed
    // PDF with no payment link: only an explicit "Email" does that.
    if (
      viaStripe &&
      (customerContact !== undefined || cc !== undefined || bcc !== undefined)
    ) {
      return via === "Stripe"
        ? new ValidationError({
            message:
              "A send via Stripe goes to the Stripe customer: it takes no contact, CC or BCC"
          })
        : new RuleError({
            message:
              'This invoice is sent via Stripe. To email it to a contact instead, send it with via "Email"'
          });
    }
    // Refuse here what the job could not send, so Send never reads as done
    // when nothing will go out.
    const cannotSend = viaStripe
      ? await refuseStripeSendInSandbox(ctx)
      : await refuseWithoutEmailDelivery(ctx);
    if (cannotSend) return cannotSend;

    const queueArgs = {
      companyId,
      invoiceId,
      senderUserId: ctx.auditUserId
    };
    if (viaStripe) {
      const refused = await service.queueSalesInvoiceSend(ctx, {
        ...queueArgs,
        via: "Stripe"
      });
      return refused ?? { invoiceId };
    }

    const customerContactId =
      customerContact ?? invoice.invoiceCustomerContactId;
    if (!customerContactId) {
      return new RuleError({
        message: "Choose a contact to email the invoice to"
      });
    }
    const unemailable = await service.refuseUnemailableInvoiceContact(
      ctx.asSystem.supabase,
      {
        companyId,
        customerContactId,
        billingCustomerId: invoice.invoiceCustomerId ?? invoice.customerId
      }
    );
    if (unemailable) return unemailable;
    const refused = await service.queueSalesInvoiceSend(ctx, {
      ...queueArgs,
      via: "Email",
      customerContactId,
      cc: cc ?? null,
      bcc: bcc ?? null
    });
    return refused ?? { invoiceId };
  }
});
/**
 * Check whether a sales invoice can post on a date, without posting.
 *
 * @remarks
 * Whether the sales invoice can post on `postingDate`, without posting.
 * With accounting enabled, the date must be in an open period. A past
 * date also needs accounting enabled, Edit on Journal
 * Entries, a date on or after the accounting cutover in an open period, and
 * an invoice that bills sales order lines and nothing that keeps today's
 * date (stock it ships, a fixed asset, a rental, a service job, a project or
 * a customer contract), and its lines rated on that day's tax components. A
 * refusal is returned as an error with its reason. On success, returns the
 * posting date and due date using the invoice's current payment term. The
 * post makes every check again.
 *
 * @param invoiceId - The sales invoice id.
 * @param postingDate - The date to check, YYYY-MM-DD.
 *
 * @mcp read
 */
export const checkSalesInvoicePostingDate = defineServiceFn({
  input: z.object({
    invoiceId: z.string(),
    postingDate: z.iso.date()
  }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    const refused = await refuseUnlessOwned(ctx, "salesInvoice", {
      id: input.invoiceId
    });
    if (refused) return refused;
    return run(ctx, "check-sales-invoice-posting-date", () =>
      service.previewSalesInvoicePostingDate(ctx, input)
    );
  }
});
/**
 * Post a Draft sales invoice, then send it.
 *
 * @remarks
 * In order, before anything is written: the customer must have a reachable
 * contact when the company requires one; the sales-rule gate re-checks every
 * line (an error, or a warning not `acknowledged`, returns `violations` and
 * posts nothing); for `notification` Stripe, the Stripe customer the user
 * confirmed (`stripeCustomerAction`) is resolved and linked. Then the invoice
 * is claimed (Draft to Pending, refused when it is no longer a Draft) and
 * posted by the `post-sales-invoice` server function; a failed post returns
 * the invoice to Draft. After the post: the PDF is filed and, with Email, it
 * is emailed to `customerContact` (and `cc`), or with Stripe the invoice is
 * sent through the connected account. A failure after the post keeps the
 * invoice posted, stamps the send error on it and returns `warning`.
 *
 * @param postingDate - The day to post on (YYYY-MM-DD). Left out, today, in the company's time zone. Refused after today. A past date needs Edit on Journal Entries. Once accounting is enabled, a past date is the day an invoice of sales order lines was issued: on or after the accounting cutover, in an open period, it books the revenue journal on that day and sets the date issued to it, with the due date from the payment term and the tax components in force on that day (a line rated on another day is refused). That invoice may not ship stock, sell a fixed asset, or bill a rental, a service job, a project or a customer contract, or defer revenue. `invoicing_checkSalesInvoicePostingDate` returns the same check without posting. Before accounting is enabled, a past date loads an open invoice: it may not move stock, dispose of a fixed asset, or bill an order line, a rental, a service job, a project or a customer contract, or defer revenue, and the invoice keeps its date issued (this date when it has none, or a later one) and due date.
 * @param locale - Ignored: a document prints in the language and formats of the company, its template or the document itself.
 * @param expectedDueDate - The due date confirmed in the preview. If the current payment term gives a different due date at posting, the invoice stays a draft and the refusal names the new date.
 *
 * @mcp
 */
export const postSalesInvoice = defineServiceFn({
  input: salesInvoicePostOptionsValidator.safeExtend({
    invoiceId: z.string(),
    acknowledged: z.boolean().default(false),
    /** Accepted so a caller that still sends one is not refused. */
    locale: z.string().optional(),
    postingDate: backdatedPostingDateInput,
    expectedDueDate: z.iso.date().optional()
  }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, input) {
    const { invoiceId, notification, customerContact } = input;
    const cannotSend =
      notification === "Email"
        ? await refuseWithoutEmailDelivery(ctx)
        : notification === "Stripe"
          ? await refuseStripeSendInSandbox(ctx)
          : null;
    if (cannotSend) return cannotSend;
    const client = ctx.asCaller.supabase;
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // Everything below reads and writes through the service role, so the
    // invoice must be this company's before anything happens.
    const refused = await refuseUnlessOwned(ctx, "salesInvoice", {
      id: invoiceId
    });
    if (refused) return refused;

    // A date the post would refuse is refused before anything is written:
    // the Stripe link, the claim. The post checks it again.
    // Before accounting is enabled the opening-invoice rules of the post
    // decide a past date; the preview covers the order invoice after it.
    if (
      input.postingDate &&
      (await journalPostingStatus(ctx.asSystem.pg, companyId)) === "Posted"
    ) {
      const { postingDate } = input;
      const dateCheck = await run(ctx, "check-sales-invoice-posting-date", () =>
        service.previewSalesInvoicePostingDate(ctx, {
          invoiceId,
          postingDate,
          expectedDueDate: input.expectedDueDate
        })
      );
      if (isServiceError(dateCheck)) return dateCheck;
    }

    // Off by default: only for a company that asked for the policy. The read
    // fails CLOSED: a party with no id is not checked at all.
    const invoiceCustomer = await client
      .from("salesInvoice")
      .select("customerId, invoiceCustomerId")
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (invoiceCustomer.error || !invoiceCustomer.data) {
      return new InternalError({
        message: "Failed to post sales invoice",
        cause: invoiceCustomer.error
      });
    }
    const contactRequired = await checkPartyContactRequirement(
      client,
      companyId,
      { kind: "customer", id: invoiceCustomer.data.customerId }
    );
    if (contactRequired) return new RuleError({ message: contactRequired });

    // The revenue checkpoint, and the only gate a standalone invoice passes:
    // lines arrive from convert, the API and MCP without the per-line check.
    // Before the claim below, or a blocked post strands the invoice Pending.
    const evaluated = await Result.tryPromise({
      try: () =>
        evaluateSalesRulesForSalesDocument({
          client: serviceRole,
          companyId,
          userId,
          documentType: "salesInvoice",
          documentId: invoiceId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Invoice not posted — sales rule evaluation failed",
          cause
        })
    });
    if (evaluated.isErr()) return evaluated.error;
    const found: SalesRuleCheck = evaluated.value;
    const check = {
      violations: dedupeViolations(found.violations),
      ruleNames: found.ruleNames
    };
    if (
      check.violations.length > 0 &&
      isBlocked(check.violations, input.acknowledged)
    ) {
      await recordSalesRuleOutcome(serviceRole, {
        companyId,
        userId,
        documentType: "salesInvoice",
        documentId: invoiceId,
        outcome: "blocked",
        ...check
      });
      return check;
    }

    if (notification === "Email") {
      if (!customerContact) {
        return new RuleError({
          message: "Invoice not posted. Choose a contact to email it to."
        });
      }
      const unemailable = await service.refuseUnemailableInvoiceContact(
        serviceRole,
        {
          companyId,
          customerContactId: customerContact,
          billingCustomerId:
            invoiceCustomer.data.invoiceCustomerId ??
            invoiceCustomer.data.customerId
        }
      );
      if (unemailable instanceof RuleError) {
        return new RuleError({
          message: `Invoice not posted. ${unemailable.message}.`
        });
      }
      if (unemailable) return unemailable;
    }

    let stripeSend: StripeSendContext | null = null;
    if (notification === "Stripe") {
      const preflighted = await Result.tryPromise({
        try: () =>
          service.preflightStripeSend(ctx, {
            invoiceId,
            customerContact,
            stripeCustomerAction: input.stripeCustomerAction,
            stripeCustomerId: input.stripeCustomerId,
            stripeContactEmail: input.stripeContactEmail
          }),
        catch: (error) => error
      });
      const preflight = preflighted.match({
        ok: (value) => value,
        err: (error) =>
          ({
            ok: false,
            message: getErrorMessage(error, "the Stripe preflight failed")
          }) as const
      });
      if (!preflight.ok) {
        return new RuleError({
          message: `Invoice not posted — ${preflight.message}`
        });
      }
      stripeSend = preflight.context;
    }

    // Claim: only a Draft. Invoice automation's own claim IS a Pending row,
    // so re-claiming Pending here could post twice.
    const claimed = await client
      .from("salesInvoice")
      .update({ status: "Pending" })
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .in("status", salesInvoiceStatus.from("Pending", ["Draft"]))
      .select("id")
      .maybeSingle();
    if (claimed.error) {
      return new InternalError({
        message: "Failed to update sales invoice status",
        cause: claimed.error
      });
    }
    if (!claimed.data) {
      return new ConflictError({
        message: "This invoice is no longer a draft — it may be posting already"
      });
    }

    const posted = await invokePosting(
      ctx,
      "post-sales-invoice",
      {
        invoiceId,
        postingDate: input.postingDate,
        expectedDueDate: input.expectedDueDate
      },
      service.postSalesInvoice
    );
    if (posted.error) {
      // Put back OUR claim only: a failed response can still have posted, so
      // a bare reset to Draft could un-post a posted invoice.
      const released = await client
        .from("salesInvoice")
        .update({ status: "Draft" })
        .eq("id", invoiceId)
        .eq("companyId", companyId)
        .in("status", salesInvoiceStatus.from("Draft", ["Pending"]));
      if (released.error) {
        logger.error("Failed to release a failed post", {
          companyId,
          invoiceId,
          error: released.error
        });
      }
      return withFailureMessage(posted.error, "Failed to post sales invoice");
    }

    // Override evidence only once the post has committed.
    if (check.violations.length > 0) {
      await recordSalesRuleOutcome(serviceRole, {
        companyId,
        userId,
        documentType: "salesInvoice",
        documentId: invoiceId,
        outcome: "acknowledged",
        ...check
      });
    }

    // Below the rollback above: a post returned to Draft fires no workflow.
    await raiseMoment("invoicing.salesInvoicePosted", {
      outputs: { salesInvoice: { id: invoiceId }, postedBy: { id: userId } },
      companyId,
      actorId: userId
    });
    trackWorkEvent("sales_invoice_posted", {
      companyId,
      userId,
      salesInvoiceId: invoiceId
    });

    const sentVia =
      notification === "Email" || notification === "Stripe"
        ? notification
        : null;
    const warning = await service.sendPostedSalesInvoice(ctx, {
      invoiceId,
      notification: sentVia,
      customerContact,
      cc: input.cc,
      bcc: input.bcc,
      stripeSend,
      stripeDueDate: input.stripeDueDate
    });
    return { invoiceId, sentVia, warning };
  }
});
// --- Purchase invoices --------------------------------------------------------
/**
 * Create a purchase invoice.
 *
 * @remarks
 * The invoice is created with its supplier interaction and delivery, and the
 * supplier's payment and shipping defaults. Then, optionally: one line per
 * extracted `lines` entry that has a part number or description (an item
 * when its text matches one directly, otherwise a Comment line), with the
 * whole `taxAmount` on the first line; and the file at `documentPath` (an
 * extraction upload) copied onto the supplier interaction as a document. A
 * failed line or copy does not fail the invoice.
 *
 * @mcp
 */
export const createPurchaseInvoice = defineServiceFn({
  input: purchaseInvoiceValidator.safeExtend({
    customFields: customFieldValues.optional(),
    lines: z
      .array(
        z.object({
          partNumber: z.coerce.string<string>().nullish(),
          description: z.coerce.string<string>().nullish(),
          quantity: z.coerce.number<number>().nullish(),
          unitPrice: z.coerce.number<number>().nullish()
        })
      )
      .default([]),
    taxAmount: z.number().default(0),
    documentPath: z.string().optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Create,

  async run(
    ctx,
    { id: _id, lines, taxAmount, documentPath, customFields, ...invoice }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const result = await service.insertPurchaseInvoice(client, {
      ...invoice,
      invoiceId: invoice.invoiceId || undefined,
      companyId,
      companyGroupId: ctx.company.groupId,
      createdBy: userId,
      customFields
    });
    if (result.error || !result.data) {
      return new InternalError({
        message: "Failed to insert purchase invoice",
        cause: result.error
      });
    }
    const id = result.data.id;

    const work: Promise<unknown>[] = [];
    let taxApplied = false;
    for (const line of lines) {
      if (!line.description && !line.partNumber) continue;

      // The document's whole tax lands on the first line. The AMOUNT is what
      // the supplier charged; the rate is derived from it, held inside the
      // 0..1 fraction the validator requires. No shipping: it is 0 here.
      const lineTax = taxApplied ? 0 : taxAmount;
      taxApplied = true;
      const subtotal = taxableBase(line.unitPrice || 0, line.quantity || 1, 0);
      const taxPercent = Math.min(1, deriveRate(lineTax, subtotal));

      // Map the line when its text directly matches an item; the rest stay
      // comments for the review modal.
      const itemId = await resolveItemIdFromExtractedText(
        client,
        companyId,
        { type: "supplier", id: invoice.supplierId },
        [line.partNumber, line.description]
      );
      work.push(
        service.upsertPurchaseInvoiceLine(client, {
          invoiceId: id,
          invoiceLineType: itemId ? "Part" : "Comment",
          itemId: itemId ?? undefined,
          description: line.partNumber || line.description || "Line Item",
          quantity: line.quantity || 1,
          supplierUnitPrice: line.unitPrice || 0,
          supplierShippingCost: 0,
          supplierTaxAmount: lineTax,
          taxPercent,
          locationId: invoice.locationId,
          companyId,
          createdBy: userId,
          customFields: {}
        })
      );
    }

    if (documentPath) {
      work.push(
        (async () => {
          const created = await service.getPurchaseInvoice(client, id);
          const interactionId = created.data?.supplierInteractionId;
          if (!interactionId) return;
          const basename =
            documentPath.split("/").pop() || "Extracted_Invoice.pdf";
          const originalFilename = basename.includes("_")
            ? basename.split("_").slice(1).join("_")
            : basename;
          const newStoragePath = `${companyId}/supplier-interaction/${interactionId}/${stripSpecialCharacters(originalFilename)}`;
          const copied = await storage(client)
            .company(companyId)
            .copy(documentPath, newStoragePath);
          if (copied.error) return;
          await upsertDocument(client, {
            path: newStoragePath,
            name: originalFilename,
            size: 0,
            sourceDocument: "Purchase Invoice",
            sourceDocumentId: id,
            readGroups: [userId],
            writeGroups: [userId],
            createdBy: userId,
            companyId
          });
        })()
      );
    }
    await Promise.all(work);

    return { id, invoiceId: result.data.invoiceId };
  }
});

const purchaseInvoiceFields = [
  "invoiceSupplierId",
  "supplierId",
  "dateIssued",
  "paymentTermId",
  "currencyCode",
  "invoiceSupplierContactId",
  "invoiceSupplierLocationId",
  "locationId",
  "supplierReference",
  "exchangeRate",
  "dateDue",
  "datePaid"
] as const;

/**
 * Set one field on one or more purchase invoices.
 *
 * @remarks
 * Refused when any of the invoices is posted, except for the issue, due and
 * paid dates. A new invoice supplier brings its currency at today's rate
 * (a supplier with none keeps the invoice's) and clears the invoice contact
 * and address; the invoice supplier and the issue date cannot be cleared. A
 * new issue date or payment term recomputes the due date, so it takes one
 * invoice at a time.
 * A new currency brings today's exchange rate. An empty value clears any
 * other field. A supplier, contact, location or payment term must be the
 * company's. Refused when none of the invoices is the company's.
 *
 * @param ids - The purchase invoices to change. See invoicing_getPurchaseInvoices.
 * @param field - The field to set.
 * @param value - The new value: an id, text, a number or a date (YYYY-MM-DD). Empty or null clears the field.
 *
 * @mcp
 */
export const updatePurchaseInvoiceField = defineServiceFn({
  input: service.fieldUpdate(purchaseInvoiceFields),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,

  async run(ctx, { ids, field, value }) {
    return service.updateInvoiceField(ctx, "purchaseInvoice", {
      ids,
      field,
      value
    });
  }
});

/**
 * Check a posting date for a purchase invoice, without posting.
 *
 * @remarks
 * Today is accepted when its accounting period is open. A past date also
 * needs accounting enabled, Edit on Journal Entries, a date on or after the
 * accounting cutover in an open period, and an invoice with nothing that
 * keeps today's date (a line with no purchase order line that receives
 * stock, a price that differs from the receipt, a receipt posted after the
 * date, a fixed asset, a lease or a project). Goods on a purchase order line,
 * received at the invoice's price or not yet received, may take the date. A
 * refusal is returned as an error with its reason. On
 * success, returns `postingDate`, the day the post would take. The post makes
 * every check again.
 *
 * @param invoiceId - The purchase invoice id.
 * @param postingDate - The date to check, YYYY-MM-DD.
 * @param ifDateRefused - `today`: a refused past date is not an error. The answer is today's date with `refusedDate`: its `reason` and its `rule` (`date`, `line`, `permission` or `disabled`).
 *
 * @mcp read
 */
export const checkPurchaseInvoicePostingDate = defineServiceFn({
  input: z.object({
    invoiceId: z.string(),
    postingDate: z.iso.date(),
    ifDateRefused: z.enum(["today"]).optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
      id: input.invoiceId
    });
    if (refused) return refused;
    return run(ctx, "check-purchase-invoice-posting-date", () =>
      service.previewPurchaseInvoicePostingDate(ctx, input)
    );
  }
});

/**
 * Post a Draft purchase invoice.
 *
 * @remarks
 * The supplier must have a reachable contact when the company requires one.
 * The invoice is claimed (Draft to Pending; refused once posted or while
 * another post holds it) and posted by the `post-purchase-invoice` server
 * function, which receives its lines; with `skipReceiptPost` the receipt is
 * created but not posted, for tracked items, and its id is returned as
 * `receiptId`; goods on no purchase order then need a location. When the
 * company updates purchase prices on invoice post, they are updated next. A
 * failed post returns the invoice to Draft; a failed price update is logged
 * and leaves the posted invoice Open. After the post it may queue a Ramp
 * payment-request push (when the post made a Ready request) and fires the
 * purchase-invoice-posted workflow. Returns `postingDate`, the day it posted
 * on.
 *
 * @param postingDate - The day to post on (YYYY-MM-DD). Left out, today, in the company's time zone. Refused after today. A past date needs Edit on Journal Entries. Once accounting is enabled, a past date is the day the supplier issued the invoice: on or after the accounting cutover, in an open period, it books the journal on that day. Goods on a purchase order line may take that date when they are not yet received, or were received at the invoice's price on or before it. That invoice may not receive stock on a line with no purchase order line, differ in price from its receipt, buy a fixed asset, pay a lease or charge a project; those post today. `invoicing_checkPurchaseInvoicePostingDate` returns the same check without posting. Before accounting is enabled, a past date loads an open invoice: it may not move stock, bill an order line, lease or project, or change a fixed asset. Either way the invoice keeps its due date and its date issued (this date when it has none; before accounting is enabled, also when this date is later).
 * @param ifDateRefused - `today`: when `postingDate` cannot be used, post today instead of refusing. The result's `refusedDate` gives the `reason` and the `rule` (`date`, `line`, `permission` or `disabled`). Before accounting is enabled a past date then posts today and loads no open invoice.
 *
 * @mcp
 */
export const postPurchaseInvoice = defineServiceFn({
  input: z.object({
    invoiceId: z.string(),
    skipReceiptPost: z.boolean().default(false),
    postingDate: backdatedPostingDateInput,
    ifDateRefused: z.enum(["today"]).optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,

  async run(ctx, { invoiceId, skipReceiptPost, postingDate, ifDateRefused }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
      id: invoiceId
    });
    if (refused) return refused;

    // A supplier with no reachable contact cannot be created as a vendor at
    // a spend platform, so the invoice would be rejected there hours later.
    // The read fails CLOSED: a party with no id is not checked at all.
    const invoiceSupplier = await client
      .from("purchaseInvoice")
      .select("supplierId")
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (invoiceSupplier.error || !invoiceSupplier.data) {
      return new InternalError({
        message: "Failed to post purchase invoice",
        cause: invoiceSupplier.error
      });
    }
    const contactRequired = await checkPartyContactRequirement(
      client,
      companyId,
      { kind: "supplier", id: invoiceSupplier.data.supplierId }
    );
    if (contactRequired) return new RuleError({ message: contactRequired });

    // The funds gate (approved, released orders within their approved
    // amounts) runs in the posting itself, so Ramp's bill sync and every
    // other caller of `post-purchase-invoice` get the same refusal.

    // Claim: only a Draft, as the sales invoice does. A Pending invoice is
    // held by another post (a second click, Ramp's bill sync), and
    // re-claiming it would run the posting twice.
    const claimed = await client
      .from("purchaseInvoice")
      .update({ status: "Pending" })
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .in("status", purchaseInvoiceStatus.from("Pending", ["Draft"]))
      .select("id");
    if (claimed.error) {
      return new InternalError({
        message: "Failed to post purchase invoice",
        cause: claimed.error
      });
    }
    if (!claimed.data.length) {
      return new ConflictError({
        message:
          "This purchase invoice is no longer a draft — it may be posting already"
      });
    }

    // Only from Pending: an invoice the post left Open keeps its journal, so
    // it must not go back to Draft and be posted again.
    const backToDraft = async () => {
      const reverted = await client
        .from("purchaseInvoice")
        .update({ status: "Draft" })
        .eq("id", invoiceId)
        .eq("companyId", companyId)
        .in("status", purchaseInvoiceStatus.from("Draft", ["Pending"]));
      if (reverted.error) {
        logger.error("Failed to return a purchase invoice to Draft", {
          companyId,
          invoiceId,
          error: reverted.error
        });
      }
    };

    const posting = await Result.tryPromise({
      try: async () => {
        const posted = await invokePosting(
          ctx,
          "post-purchase-invoice",
          {
            invoiceId,
            skipReceiptPost,
            postingDate,
            ifDateRefused
          },
          service.postPurchaseInvoice
        );
        if (posted.error) {
          await backToDraft();
          logger.error("Failed to post purchase invoice", {
            companyId,
            invoiceId,
            error: posted.error
          });
          // A refusal the user can act on (a 4xx, such as a Reverse Charge
          // line that still carries a tax amount) says what to fix; anything
          // else stays generic.
          return {
            refusal: withFailureMessage(
              posted.error,
              "Failed to post purchase invoice"
            )
          };
        }

        const settings = await getCompanySettings(
          ctx.asSystem.supabase,
          companyId
        );
        const timing = settings.data?.purchasePriceUpdateTiming;
        if (!timing || timing === "Purchase Invoice Post") {
          const prices = await invokePosting(
            ctx,
            "update-purchased-prices",
            {
              invoiceId,
              source: "purchaseInvoice",
              updatePrices: true,
              updateLeadTimes: false
            },
            purchasingPostings.updatePurchasedPrices
          );
          // The post has committed: the invoice stays Open with its journal.
          if (prices.error) {
            logger.error("Failed to update purchased prices on invoice post", {
              companyId,
              invoiceId,
              error: prices.error
            });
          }
        }
        return {
          refusal: null,
          receiptIds: posted.data?.receiptIds,
          postedOn: posted.data?.postingDate,
          refusedDate: posted.data?.refusedDate
        };
      },
      catch: (error) => error
    });
    if (posting.isErr()) {
      await backToDraft();
      return new InternalError({
        message: "Failed to post purchase invoice",
        cause: posting.error
      });
    }
    if (posting.value.refusal) return posting.value.refusal;
    const receiptIds: string[] | undefined = posting.value.receiptIds;
    const postedOn: string | undefined = posting.value.postedOn;
    const refusedDate: service.RefusedPurchasePostingDate | undefined =
      posting.value.refusedDate;

    // The posting may have created a Ready automatic request.
    await service.queueRampPaymentRequestPush(ctx, {
      purchaseInvoiceId: invoiceId
    });

    // Below the rollback: a post returned to Draft fires no workflow.
    await raiseMoment("invoicing.purchaseInvoicePosted", {
      outputs: { purchaseInvoice: { id: invoiceId }, postedBy: { id: userId } },
      companyId,
      actorId: userId
    });
    trackWorkEvent("purchase_invoice_posted", {
      companyId,
      userId,
      purchaseInvoiceId: invoiceId
    });

    return {
      invoiceId,
      receiptId: (skipReceiptPost && receiptIds?.[0]) || null,
      postingDate: postedOn,
      ...(refusedDate ? { refusedDate } : {})
    };
  }
});

/**
 * Void a posted purchase invoice.
 *
 * @remarks
 * Refused for an invoice that was never posted, is already voided, or has a
 * payment applied (reverse the payment first). The `post-purchase-invoice`
 * server function reverses its journal and its receipts, those posted later
 * on their own included; it refuses when the stock of such a receipt has left
 * where it was received. Its refusal is returned as it is. A Draft receipt of
 * the invoice stays, and can only be deleted.
 *
 * @mcp destructive
 */
export const voidPurchaseInvoice = defineServiceFn({
  input: z.object({ invoiceId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,

  async run(ctx, { invoiceId }) {
    const invoice = await ctx.asCaller.supabase
      .from("purchaseInvoice")
      .select("status, postingDate")
      .eq("id", invoiceId)
      .eq("companyId", ctx.company.id)
      .maybeSingle();
    if (invoice.error) {
      return new InternalError({
        message: "Failed to void purchase invoice",
        cause: invoice.error
      });
    }
    if (!invoice.data) {
      return new NotFoundError({ message: "Purchase invoice not found" });
    }
    const { status, postingDate } = invoice.data;
    if (!postingDate) {
      return new RuleError({
        message: "Can only void posted purchase invoices"
      });
    }
    if (status === "Voided") {
      return new RuleError({ message: "Purchase invoice is already voided" });
    }
    if (
      service.isPaidStatus(status) ||
      (await service.invoiceHasPostedSettlement(
        ctx.asSystem.pg,
        "purchase",
        ctx.company.id,
        invoiceId
      ))
    ) {
      return new RuleError({
        message: service.PURCHASE_INVOICE_SETTLED_VOID_ERROR
      });
    }

    const voided = await invokePosting(
      ctx,
      "post-purchase-invoice",
      {
        type: "void",
        invoiceId
      },
      service.postPurchaseInvoice
    );
    if (voided.error) {
      return withFailureMessage(
        voided.error,
        "Failed to void purchase invoice"
      );
    }
    return { invoiceId };
  }
});

/**
 * Delete a Draft purchase invoice.
 *
 * @remarks
 * Refused once the invoice is posted. An invoice that billed lease payment
 * rows returns them to Pending in the same transaction, so the next lease
 * run bills them again.
 *
 * @mcp destructive
 */
export const deleteDraftPurchaseInvoice = defineServiceFn({
  input: z.object({ invoiceId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.Full,

  async run(ctx, { invoiceId }) {
    const locked = await service.unlockedPurchaseInvoice(
      ctx,
      invoiceId,
      "Only a Draft purchase invoice can be deleted."
    );
    if (locked) return locked;
    const deleted = await Result.tryPromise({
      try: () =>
        deletePurchaseInvoiceReleasingLeases(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          invoiceId,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to delete purchase invoice",
          cause
        })
    });
    if (deleted.isErr()) return deleted.error;
    return { invoiceId };
  }
});

/**
 * Delete a line of a Draft purchase invoice.
 *
 * @remarks
 * Refused while the invoice is posted. A Lease line returns the payment row
 * it billed to Pending in the same transaction.
 *
 * @mcp destructive
 */
export const deleteDraftPurchaseInvoiceLine = defineServiceFn({
  input: z.object({ invoiceId: z.string(), lineId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.Full,

  async run(ctx, { invoiceId, lineId }) {
    const locked = await service.unlockedPurchaseInvoice(
      ctx,
      invoiceId,
      "Cannot delete lines on a confirmed purchase invoice."
    );
    if (locked) return locked;
    const deleted = await Result.tryPromise({
      try: () =>
        deletePurchaseInvoiceLineReleasingLeases(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          invoiceId,
          purchaseInvoiceLineId: lineId,
          userId: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({
          message: "Failed to delete purchase invoice line",
          cause
        })
    });
    if (deleted.isErr()) return deleted.error;
    return { invoiceId, lineId };
  }
});

/**
 * Map a purchase invoice's extracted Comment lines to items.
 *
 * @remarks
 * Refused once the invoice is posted. Every line must be on the invoice and
 * every named item the company's.
 * `map` sets the line's item; `create` first reuses the item whose part
 * number is `createName` (or the description), or creates it as a bought
 * part; `ignore` skips the line. A mapped line becomes a Part line.
 * `failed` counts the lines that could not be mapped.
 *
 * @mcp
 */
export const mapPurchaseInvoiceLines = defineServiceFn({
  input: z.object({
    invoiceId: z.string(),
    mappings: z.array(
      z.object({
        lineId: z.string(),
        action: z.enum(["map", "create", "ignore"]),
        itemId: z.string().nullish(),
        createName: z.string().nullish(),
        description: z.string().nullish()
      })
    )
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,

  async run(ctx, { invoiceId, mappings }) {
    // A mapped Comment line gains an item and a price, which a posted
    // invoice's journal never booked. Read here so a posted invoice creates
    // no parts; the write below decides under the invoice's lock.
    const locked = await service.unlockedPurchaseInvoice(
      ctx,
      invoiceId,
      service.POSTED_PURCHASE_INVOICE_ERROR
    );
    if (locked) return locked;

    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    // Every line and item id is the caller's: prove each line is on this
    // invoice and each item this company's before any write.
    const active = mappings.filter((map) => map.action !== "ignore");
    const lineIds = [...new Set(active.map((map) => map.lineId))];
    const itemIds = [
      ...new Set(active.flatMap((map) => (map.itemId ? [map.itemId] : [])))
    ];
    if (lineIds.length > 0) {
      const lines = await serviceRole
        .from("purchaseInvoiceLine")
        .select("id")
        .eq("invoiceId", invoiceId)
        .eq("companyId", companyId)
        .in("id", lineIds);
      if (lines.error || lines.data.length !== lineIds.length) {
        logger.error("Invoice lines not found for mapping", {
          companyId,
          invoiceId,
          lineIds,
          error: lines.error
        });
        return new NotFoundError({ message: "Invoice line not found" });
      }
    }
    if (itemIds.length > 0) {
      const items = await serviceRole
        .from("item")
        .select("id")
        .eq("companyId", companyId)
        .in("id", itemIds);
      if (items.error || items.data.length !== itemIds.length) {
        logger.error("Items not found for invoice line mapping", {
          companyId,
          invoiceId,
          itemIds,
          error: items.error
        });
        return new NotFoundError({ message: "Item not found" });
      }
    }

    // Reuse an item with that part number rather than fail on the unique
    // constraint or create a duplicate. One read for every new name.
    const newNames = pluckUnique(active, (map) =>
      map.action === "create"
        ? (map.createName || map.description || "").trim() || null
        : null
    );
    // Kysely, not PostgREST: free-text names in an `.in()` URL break on a quote
    // or the gateway's URL limit. Lowest revision first (by length, so 10 sorts
    // after 9 and AA after Z), so the highest wins.
    const existing =
      newNames.length > 0
        ? await ctx.asSystem.pg
            .selectFrom("item")
            .select(["id", "readableId"])
            .where("companyId", "=", companyId)
            .where("readableId", "in", newNames)
            .orderBy(sql`length("revision")`)
            .orderBy("revision")
            .orderBy("createdAt")
            .execute()
        : [];
    const existingByName = indexByMapped(
      existing,
      (item) => item.readableId,
      (item) => item.id
    );

    let failed = 0;
    const itemByLine = new Map<string, string>();
    for (const map of active) {
      let itemId = map.itemId;

      if (map.action === "create") {
        const name = (map.createName || map.description || "").trim();
        if (!name) continue;

        const existingId = existingByName.get(name);
        if (existingId) {
          itemId = existingId;
        } else {
          // The service role: the invoicing-scoped client cannot insert items.
          const created = await upsertPart(serviceRole, {
            id: name,
            name,
            revision: "0",
            description: map.description || undefined,
            replenishmentSystem: "Buy",
            defaultMethodType: "Pull from Inventory",
            itemTrackingType: "Inventory",
            unitOfMeasureCode: "EA",
            shelfLifeCalculateFromBom: false,
            companyId,
            createdBy: userId
          });
          if (created.error || !created.data?.id) {
            failed++;
            logger.error("Failed to create part for invoice line", {
              companyId,
              invoiceId,
              lineId: map.lineId,
              readableId: name,
              error: created.error
            });
          } else {
            itemId = created.data.id;
            existingByName.set(name, created.data.id);
          }
        }
      }
      if (itemId) itemByLine.set(map.lineId, itemId);
    }

    // Each line's item, and Comment lines promoted to Part lines, at once.
    if (itemByLine.size > 0) {
      const mapped = await run(ctx, "map-purchase-invoice-lines", () =>
        service.mapDraftPurchaseInvoiceLines(ctx.asSystem.pg, {
          companyId,
          invoiceId,
          userId,
          itemByLine
        })
      );
      if (isServiceError(mapped)) return mapped;
    }

    return { failed };
  }
});

// --- Payments -----------------------------------------------------------------
/**
 * Create a Draft payment.
 *
 * @remarks
 * A deposit (`salesOrderId` / `rentalAgreementId` / `customerContractId`)
 * must name this company's and this customer's document, and a supplier
 * prepayment (`purchaseOrderId`) this supplier's purchase order; a new one
 * needs an open document. That refusal is a `validation` error. The currency must be
 * configured for the company. Without a `paymentId` the next number is used.
 * A contract deposit made from a financing request (`financingRequestId`)
 * receives that request; a failed link is logged and the payment kept. Then
 * one application is seeded per `seedInvoiceIds` invoice of the payment's
 * party in the payment's currency, for its full open balance less any
 * early-payment discount as of the payment date. When seeding fails the
 * payment is kept and `warning` says so.
 *
 * @mcp
 */
export const createPayment = defineServiceFn({
  input: paymentValidator.safeExtend({
    customFields: customFieldValues.optional(),
    seedInvoiceIds: z.array(z.string()).default([]),
    financingRequestId: z.string().optional()
  }),
  permission: Permissions.Invoicing.Payments.Create,

  async run(
    ctx,
    { id: _id, seedInvoiceIds, customFields, financingRequestId, ...payment }
  ) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const draft = await service.validatePaymentDraft(
      client,
      companyId,
      payment
    );
    if (isServiceError(draft)) return draft;

    let paymentId = payment.paymentId;
    if (!paymentId) {
      const next = await getNextSequence(client, "payment", companyId);
      if (next.error || !next.data) {
        return new InternalError({
          message: "Failed to allocate payment id",
          cause: next.error
        });
      }
      paymentId = next.data;
    }

    const inserted = await service.upsertPayment(client, {
      ...payment,
      paymentId,
      companyId,
      createdBy: ctx.auditUserId,
      customFields
    });
    if (inserted.error || !inserted.data) {
      return new InternalError({
        message: "Failed to create payment",
        cause: inserted.error
      });
    }
    const id = inserted.data.id;

    // A payment made from a contract financing request receives that request.
    if (financingRequestId && payment.customerContractId) {
      const customerContractId = payment.customerContractId;
      const linked = await Result.tryPromise({
        try: () =>
          linkFinancingPayment(ctx.asSystem.pg, {
            companyId,
            userId: ctx.auditUserId,
            customerContractId,
            requestId: financingRequestId,
            paymentId: id
          }),
        catch: (error) => error
      });
      if (linked.isErr()) {
        logger.error("Failed to link the payment to the financing request", {
          companyId,
          financingRequestId,
          error: linked.error
        });
      }
    }

    let warning: string | null = null;
    if (seedInvoiceIds.length > 0) {
      const seeded = await Result.tryPromise({
        try: () =>
          service.seedPaymentApplications(ctx, {
            id,
            ...payment,
            seedInvoiceIds
          }),
        catch: (error) => error
      });
      if (seeded.isErr()) {
        // A Draft with no applications is valid; they are applied by hand.
        logger.error("Failed to seed payment applications", {
          companyId,
          paymentId: id,
          error: seeded.error
        });
        warning = "Payment created, but applying it to the invoices failed";
      }
    }
    return { id, paymentId, warning };
  }
});
/**
 * Post a Draft payment.
 *
 * @remarks
 * The `post-payment` server function books the payment's journal and its
 * applications; its refusal is returned as it is. The contract financing
 * requests the payment receives are then Paid (a failure is logged, the
 * payment stays posted).
 *
 * @param paymentId - The payment id.
 * @param postingDate - Optional backdated posting date (YYYY-MM-DD) permitted
 *   only while `accountingCutoverDate IS NULL` (pre-cutover migration). Left
 *   out, the payment posts on its payment date. Refused once accounting is
 *   enabled, refused after today, and requires Edit on Journal Entries when
 *   dated before today.
 *
 * @mcp
 */
export const postPayment = defineServiceFn({
  input: z.object({
    paymentId: z.string(),
    postingDate: backdatedPostingDateInput
  }),
  permission: Permissions.Invoicing.Payments.Edit,

  async run(ctx, { paymentId, postingDate }) {
    const refused = await refuseUnlessOwned(ctx, "payment", { id: paymentId });
    if (refused) return refused;
    const posted = await invokePosting(
      ctx,
      "post-payment",
      {
        type: "post",
        paymentId,
        postingDate
      },
      service.postPayment
    );
    if (posted.error) {
      return withFailureMessage(posted.error, "Failed to post payment");
    }
    // A contract deposit can receive a financing request: it is now Paid.
    const markedPaid = await Result.tryPromise({
      try: () =>
        markFinancingRequestsPaid(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          paymentId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (markedPaid.isErr()) {
      logger.error("Failed to mark the financing request paid", {
        companyId: ctx.company.id,
        paymentId,
        error: markedPaid.error
      });
    }
    return { paymentId };
  }
});

/**
 * Void a posted payment.
 *
 * @remarks
 * The `post-payment` server function reverses the payment's journal and its
 * applications; its refusal is returned as it is. The reversal posts today,
 * or on `postingDate`: not after today, not before the accounting cutover or
 * the day the payment posted, in an Open period, and a past date needs Edit
 * on Journal Entries. Before accounting is enabled a void reverses the
 * payment on its own date and refuses a past date. `voidedAt` is always the
 * moment of the void.
 *
 * @param paymentId - The payment id.
 * @param postingDate - The day the reversal posts on, YYYY-MM-DD. Defaults
 *   to today.
 *
 * @mcp destructive
 */
export const voidPayment = defineServiceFn({
  input: z.object({
    paymentId: z.string(),
    postingDate: z.iso.date().optional()
  }),
  permission: Permissions.Invoicing.Payments.Edit,

  async run(ctx, { paymentId, postingDate }) {
    const refused = await refuseUnlessOwned(ctx, "payment", { id: paymentId });
    if (refused) return refused;
    const voided = await invokePosting(
      ctx,
      "post-payment",
      {
        type: "void",
        paymentId,
        postingDate
      },
      service.postPayment
    );
    if (voided.error) {
      return withFailureMessage(voided.error, "Failed to void payment");
    }
    const reopened = await Result.tryPromise({
      try: () =>
        reopenFinancingRequests(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          paymentId,
          userId: ctx.auditUserId
        }),
      catch: (error) => error
    });
    if (reopened.isErr()) {
      logger.error("Failed to reopen the voided payment's financing request", {
        companyId: ctx.company.id,
        paymentId,
        error: reopened.error
      });
    }
    return { paymentId };
  }
});

// --- Memos and charges ---------------------------------------------------------

/**
 * Post a Draft credit or debit memo.
 *
 * @remarks
 * The `post-memo` server function books its journal; its refusal is
 * returned as it is. A memo already posted on another date than `postingDate`
 * is refused.
 *
 * @param postingDate - A past date to post on (YYYY-MM-DD), to load an open memo before the accounting cutover. Left out, today. Refused after today, and for a past date once accounting is enabled. A past date needs Edit on Journal Entries, and the memo may not credit a return order, rental or customer contract. The memo keeps its memo date.
 *
 * @mcp
 */
export const postMemo = defineServiceFn({
  input: z.object({
    memoId: z.string(),
    postingDate: backdatedPostingDateInput
  }),
  permission: rowRule("memo", "Edit", { id: "memoId" }),

  async run(ctx, { memoId, postingDate }) {
    const refused = await refuseUnlessOwned(ctx, "memo", { id: memoId });
    if (refused) return refused;
    const posted = await invokePosting(
      ctx,
      "post-memo",
      {
        type: "post",
        memoId,
        postingDate
      },
      service.postMemo
    );
    if (posted.error) {
      return withFailureMessage(posted.error, "Failed to post memo");
    }
    return { memoId };
  }
});

/**
 * Void a posted credit or debit memo.
 *
 * @remarks
 * The `post-memo` server function reverses its journal; its refusal is
 * returned as it is.
 *
 * @mcp destructive
 */
export const voidMemo = defineServiceFn({
  input: z.object({ memoId: z.string() }),
  permission: rowRule("memo", "Edit", { id: "memoId" }),

  async run(ctx, { memoId }) {
    const refused = await refuseUnlessOwned(ctx, "memo", { id: memoId });
    if (refused) return refused;
    const voided = await invokePosting(
      ctx,
      "post-memo",
      {
        type: "void",
        memoId
      },
      service.postMemo
    );
    if (voided.error) {
      return withFailureMessage(voided.error, "Failed to void memo");
    }
    return { memoId };
  }
});

/**
 * Delete a Draft credit or debit memo.
 *
 * @remarks
 * Refused once the memo is posted. A rental early-return credit returns the
 * billing periods it credits to Pending in the same transaction, so the next
 * invoice run credits them again. `party` says which list the memo was on.
 *
 * @mcp destructive
 */
export const deleteDraftMemo = defineServiceFn({
  input: z.object({ memoId: z.string() }),
  permission: rowRule("memo", "Full", { id: "memoId" }),

  async run(ctx, { memoId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const memo = await service.getMemo(client, memoId, companyId);
    if (memo.error) {
      return new InternalError({
        message: "Failed to delete memo",
        cause: memo.error
      });
    }
    if (!memo.data) return new NotFoundError({ message: "Memo not found" });
    if (isMemoLocked(memo.data.status)) {
      return new RuleError({ message: "Only a Draft memo can be deleted" });
    }
    const party = memo.data.supplierId ? "supplier" : "customer";

    if (memo.data.rentalAgreementId) {
      const deleted = await Result.tryPromise({
        try: () =>
          deleteRentalCreditMemoReleasingPeriods(ctx.asSystem.pg, {
            companyId,
            memoId,
            userId: ctx.auditUserId
          }),
        catch: (cause) =>
          new InternalError({ message: "Failed to delete memo", cause })
      });
      if (deleted.isErr()) return deleted.error;
      return { memoId, party };
    }

    const removed = await service.deleteMemo(client, memoId, companyId);
    if (removed.error) {
      return new InternalError({
        message: "Failed to delete memo",
        cause: removed.error
      });
    }
    return { memoId, party };
  }
});

/**
 * Void a posted card charge.
 *
 * @remarks
 * The `post-charge` server function posts the reversing journal; its refusal
 * (an already voided charge, a Draft one) is returned as it is.
 *
 * @mcp destructive
 */
export const voidCharge = defineServiceFn({
  input: z.object({ chargeId: z.string() }),
  permission: Permissions.Invoicing.Charges.Edit,

  async run(ctx, { chargeId }) {
    const refused = await refuseUnlessOwned(ctx, "charge", { id: chargeId });
    if (refused) return refused;
    const voided = await invokePosting(
      ctx,
      "post-charge",
      {
        type: "void",
        chargeId
      },
      accountingPostings.postCharge
    );
    if (voided.error) {
      return withFailureMessage(voided.error, "Failed to void charge");
    }
    return { chargeId };
  }
});

// --- Receivables and payables ------------------------------------------------
const adjustInput = z.object({ asOfDate: z.string().optional() });

/**
 * Create a Draft journal entry for the receivables tie-out variance.
 *
 * @remarks
 * Refused before the accounting cutover, and when there is no variance as
 * of `asOfDate` (default: today). The variance is recomputed here. When the
 * subledger is above the GL, receivables is debited; otherwise it is
 * credited; the rounding account takes the other side. When the lines
 * cannot be written the Draft entry is kept and `warning` says so.
 *
 * @mcp
 */
export const adjustReceivables = defineServiceFn({
  input: adjustInput,
  permission: Permissions.Accounting.JournalEntries.Create,
  run: (ctx, { asOfDate }) => service.adjustTieOut(ctx, "receivables", asOfDate)
});

/**
 * Create a Draft journal entry for the payables tie-out variance.
 *
 * @remarks
 * Refused before the accounting cutover, and when there is no variance as
 * of `asOfDate` (default: today). The variance is recomputed here. When the
 * subledger is above the GL, payables is credited; otherwise it is debited;
 * the rounding account takes the other side. When the lines cannot be
 * written the Draft entry is kept and `warning` says so.
 *
 * @mcp
 */
export const adjustPayables = defineServiceFn({
  input: adjustInput,
  permission: Permissions.Accounting.JournalEntries.Create,
  run: (ctx, { asOfDate }) => service.adjustTieOut(ctx, "payables", asOfDate)
});

// --- Reimbursements -------------------------------------------------------------
const REIMBURSEMENT_UNBALANCED_MESSAGE =
  "The coding lines must sum to the reimbursement amount before posting";
const reimbursementInput = reimbursementUpdateValidator.safeExtend({
  customFields: customFieldValues.optional(),
  lines: reimbursementLinesValidator
});

/**
 * Change a Draft reimbursement and replace its coding lines.
 *
 * @remarks
 * Refused once the reimbursement is posted, and when a line's charge number
 * is not this company's project or an element of it. The header is updated,
 * then the lines are replaced as sent (each with its dimension pairs).
 * Currency and exchange rate are the source transaction's facts and are not
 * changed.
 *
 * @mcp
 */
export const saveReimbursement = defineServiceFn({
  input: reimbursementInput,
  permission: Permissions.Invoicing.Reimbursements.Edit,

  async run(ctx, { lines, customFields, ...header }) {
    // Each line's charge number: the company's project, and an element of it.
    const chargeError = await chargeNumbersError(
      ctx.asCaller.supabase,
      ctx.company.id,
      lines
    );
    if (chargeError) return new ValidationError({ message: chargeError });

    const existing = await service.loadReimbursement(ctx, header.id);
    if (existing instanceof Error) return existing;
    // A readable refusal beats the raw 55000 the draft guard trigger raises.
    if (existing.status !== "Draft") {
      return new RuleError({
        message: "A posted reimbursement cannot be edited"
      });
    }

    const updated = await service.updateReimbursement(ctx.asCaller.supabase, {
      ...header,
      companyId: ctx.company.id,
      updatedBy: ctx.auditUserId,
      customFields
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to update reimbursement",
        cause: updated.error
      });
    }

    const savedLines = await Result.tryPromise({
      try: () =>
        service.upsertReimbursementLines(ctx.asSystem.pg, {
          reimbursementId: header.id,
          companyId: ctx.company.id,
          createdBy: ctx.auditUserId,
          lines
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to save coding lines", cause })
    });
    if (savedLines.isErr()) return savedLines.error;
    return { reimbursementId: header.id };
  }
});

/**
 * Change a Draft reimbursement, replace its coding lines, then post it.
 *
 * @remarks
 * Before anything is written, the lines must sum to the amount. Then as
 * `saveReimbursement`, then as `postReimbursement`. When the post fails
 * the changes are kept.
 *
 * @mcp
 */
export const saveAndPostReimbursement = defineServiceFn({
  input: reimbursementInput,
  permission: Permissions.Invoicing.Reimbursements.Edit,

  async run(ctx, input) {
    if (
      !service.linesBalanceHeader(
        input.amount,
        input.lines.map((line) => line.amount)
      )
    ) {
      return new RuleError({ message: REIMBURSEMENT_UNBALANCED_MESSAGE });
    }
    const updated = await saveReimbursement(ctx, input);
    if (updated.isErr()) return updated.error;
    const posted = await postReimbursement(ctx, { reimbursementId: input.id });
    if (posted.isErr()) return posted.error;
    return { reimbursementId: input.id };
  }
});

/**
 * Post a Draft reimbursement.
 *
 * @remarks
 * Refused unless the reimbursement is a Draft whose coding lines sum to its
 * amount. The `post-reimbursement` server function books its journal; its
 * refusal is returned as it is.
 *
 * @mcp
 */
export const postReimbursement = defineServiceFn({
  input: z.object({ reimbursementId: z.string() }),
  permission: Permissions.Invoicing.Reimbursements.Edit,

  async run(ctx, { reimbursementId }) {
    const reimbursement = await service.loadReimbursement(ctx, reimbursementId);
    if (reimbursement instanceof Error) return reimbursement;
    if (reimbursement.status !== "Draft") {
      return new RuleError({
        message: "Only a Draft reimbursement can be posted"
      });
    }
    // Checked here, with a readable message, before the server function.
    const lines = reimbursement.reimbursementLine ?? [];
    if (
      !service.linesBalanceHeader(
        Number(reimbursement.amount),
        lines.map((line) => Number(line.amount))
      )
    ) {
      return new RuleError({ message: REIMBURSEMENT_UNBALANCED_MESSAGE });
    }

    const posted = await invokePosting(
      ctx,
      "post-reimbursement",
      {
        type: "post",
        reimbursementId
      },
      accountingPostings.postReimbursement
    );
    if (posted.error) {
      return withFailureMessage(posted.error, "Failed to post reimbursement");
    }
    return { reimbursementId };
  }
});

/**
 * Void a posted reimbursement.
 *
 * @remarks
 * The `post-reimbursement` server function reverses whatever was posted; its
 * refusal is returned as it is.
 *
 * @mcp destructive
 */
export const voidReimbursement = defineServiceFn({
  input: z.object({ reimbursementId: z.string() }),
  permission: Permissions.Invoicing.Reimbursements.Edit,

  async run(ctx, { reimbursementId }) {
    const refused = await refuseUnlessOwned(ctx, "reimbursement", {
      id: reimbursementId
    });
    if (refused) return refused;
    const voided = await invokePosting(
      ctx,
      "post-reimbursement",
      {
        type: "void",
        reimbursementId
      },
      accountingPostings.postReimbursement
    );
    if (voided.error) {
      return withFailureMessage(voided.error, "Failed to void reimbursement");
    }
    return { reimbursementId };
  }
});

/**
 * Pay a posted reimbursement to the employee.
 *
 * @remarks
 * Refused unless the reimbursement is Posted, has a balance due, and
 * `amount` (in its currency) is at most that balance, read again here. The
 * currency must be configured for the company. Creates a disbursement to
 * the employee at the reimbursement's own exchange rate, applies it to the
 * reimbursement, and posts it with `post-payment`. When the application or
 * the post fails, the Draft payment is kept and `warning` says so.
 *
 * @mcp
 */
export const payReimbursement = defineServiceFn({
  input: reimbursementPaymentValidator.safeExtend({
    reimbursementId: z.string()
  }),
  permission: Permissions.Invoicing.Payments.Create,

  async run(ctx, { reimbursementId, amount, paymentDate, bankAccount }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    const reimbursement = await service.loadReimbursement(ctx, reimbursementId);
    if (reimbursement instanceof Error) return reimbursement;
    if (reimbursement.status !== "Posted") {
      return new RuleError({
        message: "Only a posted reimbursement can be paid"
      });
    }

    // The modal's default came from a loader that may be minutes old, and
    // a second payout must not overdraw the payable.
    const open = await service.getOpenReimbursementsForEmployee(
      client,
      companyId,
      reimbursement.employeeId,
      reimbursement.currencyCode
    );
    if (open.error) {
      return new InternalError({
        message: "Failed to load the balance due",
        cause: open.error
      });
    }
    const balance = (open.data ?? []).find((r) => r.id === reimbursementId);
    if (!balance) {
      return new RuleError({ message: "This reimbursement is fully paid" });
    }
    if (amount > balance.remainingDocument) {
      return new RuleError({
        message: "The amount exceeds the reimbursement's balance due"
      });
    }

    const currency = await service.validatePaymentCurrency(
      client,
      companyId,
      reimbursement.currencyCode
    );
    if (isServiceError(currency)) return currency;

    const next = await getNextSequence(client, "payment", companyId);
    if (next.error || !next.data) {
      return new InternalError({
        message: "Failed to allocate payment id",
        cause: next.error
      });
    }

    // Paid at the reimbursement's own rate: no revaluation nobody asked for.
    const exchangeRate = Number(reimbursement.exchangeRate);
    const payment = await service.upsertPayment(client, {
      paymentId: next.data,
      paymentType: "Disbursement",
      employeeId: reimbursement.employeeId,
      paymentDate,
      currencyCode: reimbursement.currencyCode,
      exchangeRate,
      totalAmount: amount,
      bankAccount,
      companyId,
      createdBy: ctx.auditUserId
    });
    if (payment.error || !payment.data) {
      return new InternalError({
        message: "Failed to create the payment",
        cause: payment.error
      });
    }
    const paymentId = payment.data.id;

    // The employee arm here is the authority on party, currency, Posted
    // status and the balance ceiling.
    const applied = await Result.tryPromise({
      try: () =>
        service.replaceInvoiceSettlements(ctx.asSystem.pg, {
          paymentId,
          companyId,
          createdBy: ctx.auditUserId,
          applications: [
            {
              targetReimbursementId: reimbursementId,
              sourceAmount: amount,
              appliedAmount: toBaseAmount(amount, exchangeRate),
              discountAmount: 0,
              writeOffAmount: 0,
              targetExchangeRate: exchangeRate,
              sourceExchangeRate: exchangeRate,
              appliedDate: paymentDate
            }
          ]
        }),
      catch: (error) => error
    });
    if (applied.isErr()) {
      logger.error("Failed to apply a reimbursement payout", {
        companyId,
        reimbursementId,
        paymentId,
        error: applied.error
      });
      return {
        paymentId,
        warning: "Payment created, but applying it to the reimbursement failed"
      };
    }

    const posted = await invokePosting(
      ctx,
      "post-payment",
      {
        type: "post",
        paymentId
      },
      service.postPayment
    );
    if (posted.error) {
      logger.error("Failed to post a reimbursement payout", {
        companyId,
        reimbursementId,
        paymentId,
        error: posted.error
      });
      return {
        paymentId,
        warning: posted.error.message || "Failed to post the payment"
      };
    }
    return { paymentId, warning: null };
  }
});
/**
 * Create a purchase invoice from a purchase order.
 *
 * @remarks
 * Copies the order's lines, payment terms and delivery terms onto the new
 * invoice and returns its `id`. Refused unless the purchase order is
 * approved and released (or since closed) and within its approved amount.
 *
 * @mcp
 */
export const createPurchaseInvoiceFromPurchaseOrder = defineServiceFn({
  input: z.looseObject({ purchaseOrderId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.Create,
  async run(ctx, input) {
    // As the system: approval requests have no API read policy.
    const refused = await purchaseOrderFundsGate(
      ctx,
      input.purchaseOrderId as string,
      { intent: "invoice" }
    );
    if (refused) return refused;
    return unwrap(
      ctx,
      await service.createPurchaseInvoiceFromPurchaseOrder(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.purchaseOrderId,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Create a sales invoice from a sales order.
 *
 * @remarks
 * Copies the order's lines, payment terms and shipment terms onto the new
 * invoice and returns its `id`.
 *
 * @mcp
 */
export const createSalesInvoiceFromSalesOrder = defineServiceFn({
  input: z.looseObject({ salesOrderId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSalesInvoiceFromSalesOrder(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.salesOrderId,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Create a sales invoice for the shipped lines of a shipment.
 *
 * @remarks
 * Bills the quantities shipped on the shipment, summed by sales order line,
 * and any fixed assets it shipped.
 *
 * @mcp
 */
export const createSalesInvoiceFromShipment = defineServiceFn({
  input: z.looseObject({ shipmentId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.createSalesInvoiceFromShipment(
        ctx.asCaller.supabase,
        ctx.asSystem.pg,
        input.shipmentId,
        ctx.company.id,
        ctx.auditUserId
      )
    );
  }
});

/**
 * Return a purchase invoice header, without its lines or delivery.
 *
 * @mcp read
 */
export const getPurchaseInvoice = defineServiceFn({
  input: z.looseObject({ purchaseInvoiceId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseInvoice(
        ctx.asCaller.supabase,
        input.purchaseInvoiceId
      )
    );
  }
});

/**
 * List purchase invoices; filter by supplier or search text.
 *
 * @mcp read
 */
export const getPurchaseInvoices = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPurchaseInvoices(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return a purchase invoice's delivery: location, shipping method and term, shipping cost and incoterm.
 *
 * @mcp read
 */
export const getPurchaseInvoiceDelivery = defineServiceFn({
  input: z.looseObject({ purchaseInvoiceId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseInvoiceDelivery(
        ctx.asCaller.supabase,
        input.purchaseInvoiceId
      )
    );
  }
});

/**
 * List the lines of one purchase invoice.
 *
 * @mcp read
 */
export const getPurchaseInvoiceLines = defineServiceFn({
  input: z.looseObject({ purchaseInvoiceId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseInvoiceLines(
        ctx.asCaller.supabase,
        input.purchaseInvoiceId
      )
    );
  }
});

/**
 * Return one purchase invoice line with its item, quantity, price and tax.
 *
 * @mcp read
 */
export const getPurchaseInvoiceLine = defineServiceFn({
  input: z.looseObject({ purchaseInvoiceLineId: z.string() }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPurchaseInvoiceLine(
        ctx.asCaller.supabase,
        input.purchaseInvoiceLineId
      )
    );
  }
});

/**
 * Return a sales invoice header, without its lines or shipment.
 *
 * @mcp read
 */
export const getSalesInvoice = defineServiceFn({
  input: z.looseObject({ salesInvoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesInvoice(ctx.asCaller.supabase, input.salesInvoiceId)
    );
  }
});

/**
 * List sales invoices; filter by customer or search text.
 *
 * @mcp read
 */
export const getSalesInvoices = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    customerId: z.string().nullable().optional()
  }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getSalesInvoices(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return a sales invoice's shipment: location, shipping method and term, shipping cost and incoterm.
 *
 * @mcp read
 */
export const getSalesInvoiceShipment = defineServiceFn({
  input: z.looseObject({ salesInvoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesInvoiceShipment(
        ctx.asCaller.supabase,
        input.salesInvoiceId
      )
    );
  }
});

/**
 * List the lines of one sales invoice.
 *
 * @mcp read
 */
export const getSalesInvoiceLines = defineServiceFn({
  input: z.looseObject({ salesInvoiceId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesInvoiceLines(
        ctx.asCaller.supabase,
        input.salesInvoiceId
      )
    );
  }
});

/**
 * Return one sales invoice line with its item, quantity, price and tax.
 *
 * @mcp read
 */
export const getSalesInvoiceLine = defineServiceFn({
  input: z.looseObject({ salesInvoiceLineId: z.string() }),
  permission: Permissions.Invoicing.SalesInvoices.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getSalesInvoiceLine(
        ctx.asCaller.supabase,
        input.salesInvoiceLineId
      )
    );
  }
});

/**
 * Set the exchange rate of a Draft purchase invoice.
 *
 * @remarks
 * Changes `exchangeRate` of the purchase invoice `id` and stamps when it was
 * set. Refused once the invoice is posted.
 *
 * @mcp
 */
export const updatePurchaseInvoiceExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updatePurchaseInvoiceExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Set the exchange rate of a sales invoice.
 *
 * @remarks
 * Changes `exchangeRate` of the sales invoice `id` and stamps when it was
 * set. Fails when no invoice has that id.
 *
 * @mcp
 */
export const updateSalesInvoiceExchangeRate = defineServiceFn({
  input: z.looseObject({ id: z.string(), exchangeRate: z.number() }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.updateSalesInvoiceExchangeRate(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Change the header of a purchase invoice.
 *
 * @remarks
 * Changes the purchase invoice `id`. Once the invoice is posted, a different
 * supplier, currency or exchange rate is refused. A header change that sends
 * one of those on a Draft is written only while the invoice is still a
 * Draft. Header changes cannot change the invoice's status. Use
 * `postPurchaseInvoice` to post it.
 *
 * @param datePaid - The Date Paid value shown in Properties. Null clears it.
 *
 * @mcp
 */
export const updatePurchaseInvoice = defineServiceFn({
  input: z.strictObject({
    id: z.string(),
    invoiceId: z.string().optional(),
    supplierId: z.string().optional(),
    supplierReference: z.string().nullable().optional(),
    paymentTermId: z.string().nullable().optional(),
    currencyCode: z.string().optional(),
    locationId: z.string().optional(),
    invoiceSupplierId: z.string().nullable().optional(),
    invoiceSupplierContactId: z.string().nullable().optional(),
    invoiceSupplierLocationId: z.string().nullable().optional(),
    dateIssued: z.string().nullable().optional(),
    dateDue: z.string().nullable().optional(),
    datePaid: z.string().nullable().optional(),
    exchangeRate: z.number().optional(),
    exchangeRateUpdatedAt: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    // A posted invoice keeps its supplier, currency and exchange rate: the
    // posting booked that supplier's payable at that amount, and an accounting
    // provider finds its copy of the bill by number and supplier, so a change
    // would make a retried push create a second bill under the new one.
    let draftOnly = false;
    if (
      input.supplierId !== undefined ||
      input.currencyCode !== undefined ||
      input.exchangeRate !== undefined
    ) {
      const current = await ctx.asCaller.supabase
        .from("purchaseInvoice")
        .select("status, supplierId, currencyCode, exchangeRate")
        .eq("id", input.id)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (current.error) {
        return new InternalError({
          message: "Failed to load the purchase invoice",
          cause: current.error
        });
      }
      if (current.data && isPurchaseInvoiceLocked(current.data.status)) {
        const { supplierId, currencyCode, exchangeRate } = current.data;
        if ((input.supplierId ?? supplierId) !== supplierId) {
          return new RuleError({
            message:
              "Cannot change the supplier of a confirmed purchase invoice."
          });
        }
        if (
          (input.currencyCode ?? currencyCode) !== currencyCode ||
          (input.exchangeRate ?? exchangeRate) !== exchangeRate
        ) {
          return new RuleError({
            message: service.POSTED_PURCHASE_INVOICE_ERROR
          });
        }
      } else {
        // Refused if it is posted between this read and the write.
        draftOnly = true;
      }
    }

    return unwrap(
      ctx,
      await service.updatePurchaseInvoice(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate(),
        { draftOnly }
      )
    );
  }
});

/**
 * Change the delivery of a Draft purchase invoice.
 *
 * @remarks
 * Changes the delivery of the purchase invoice `id`: location, shipping
 * method and term, shipping cost and incoterm. The delivery is created with
 * the invoice, so this never creates one. Refused once the invoice is not a
 * Draft: the shipping cost is part of the invoice's amount.
 *
 * @mcp
 */
export const upsertPurchaseInvoiceDelivery = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    locationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    shippingTermId: z.string().optional(),
    supplierShippingCost: z.number().optional(),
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
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    // The shipping cost is part of the invoice's amount: refused once the
    // invoice is not a Draft (see the service).
    return run(ctx, "update-purchase-invoice-delivery", () =>
      service.updateDraftPurchaseInvoiceDelivery(ctx.asSystem.pg, {
        ...(payload(
          ctx,
          input
        ).forUpdate() as unknown as service.DraftPurchaseInvoiceDeliveryUpdate),
        companyId: ctx.company.id
      })
    );
  }
});

/**
 * Add a line to a Draft purchase invoice, or change one when `id` is sent.
 *
 * @remarks
 * Adds the line after the invoice's last line. With `id`, changes that line
 * instead; it must be on `invoiceId`. Refused once the invoice is not a
 * Draft, and when the purchase order the line bills is not approved and
 * released or the line would exceed its approved amount. A line sent with no
 * `taxCodeId` takes the supplier's tax code at the invoice date; an empty
 * `taxCodeId` keeps the sent percent with no code. A sent code sets the rate
 * (its rate on the invoice date), and a Reverse Charge code refuses a
 * supplier tax amount. A non-taxable item carries no tax, whatever was sent.
 *
 * @mcp
 */
export const createPurchaseInvoiceLine = defineServiceFn({
  input: z.strictObject({
    invoiceId: z.string().min(1),
    invoiceLineType: z.enum([
      "Part",
      "Material",
      "Tool",
      "Consumable",
      "Service",
      "Fixture",
      "G/L Account",
      "Fixed Asset",
      "Lease",
      "Comment"
    ]),
    purchaseOrderId: z.string().optional(),
    purchaseOrderLineId: z.string().optional(),
    itemId: z.string().optional(),
    accountId: z.string().optional(),
    costCenterId: z.string().optional(),
    projectId: z.string().optional(),
    projectElementId: z.string().optional(),
    assetId: z.string().optional(),
    leaseId: z.string().optional(),
    leasePaymentId: z.string().optional(),
    description: z.string().optional(),
    quantity: z.number().optional(),
    purchaseUnitOfMeasureCode: z.string().optional(),
    inventoryUnitOfMeasureCode: z.string().optional(),
    conversionFactor: z.number().optional(),
    supplierUnitPrice: z.number().optional(),
    supplierShippingCost: z
      .number()
      .default(0)
      .describe(
        "Applied when creating; on update a field left out keeps its value."
      ),
    supplierTaxAmount: z
      .number()
      .optional()
      .describe(
        "Omit to restate it from the tax code's rate (0 with no code). Refused on a Reverse Charge code."
      ),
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
    requiredDate: z.string().optional(),
    locationId: z.string().optional(),
    storageUnitId: z.string().optional(),
    exchangeRate: z.number().optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Send the id of an existing line on `invoiceId` to change it instead; omit to add a new line."
      )
      .optional()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Create,
  async run(ctx, input) {
    if (input.id) {
      const refused = await refuseUnlessOwned(ctx, "purchaseInvoiceLine", {
        id: input.id,
        invoiceId: input.invoiceId
      });
      if (refused) return refused;
    }

    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    // The charge number: the company's project, and an element of it.
    const chargeError = await chargeNumberError(client, companyId, input);
    if (chargeError)
      return new ValidationError({ message: chargeError.message });

    const refused = await purchaseOrderFundsGate(ctx, input.purchaseOrderId, {
      intent: "invoice",
      purchaseOrderLineIds: [input.purchaseOrderLineId]
    });
    if (refused) return refused;
    // A new line takes the tax the form would have opened with: the
    // supplier's code when none is sent, and none for a non-taxable item.
    const tax = await resolvePurchaseLineTax(client, {
      companyId,
      companyGroupId: ctx.company.groupId,
      document: "purchaseInvoice",
      documentId: input.invoiceId,
      lineId: input.id ?? null,
      sent: {
        itemId: input.itemId,
        unitPrice: input.supplierUnitPrice ?? 0,
        quantity: input.quantity ?? 0,
        shippingCost: input.supplierShippingCost,
        taxCodeId: input.taxCodeId,
        taxPercent: input.taxPercent,
        supplierTaxAmount: input.supplierTaxAmount
      }
    });
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    // A posted invoice's lines are what its journal booked: the write is
    // refused once the invoice is not a Draft (see the service).
    const line = payload(ctx, {
      ...input,
      supplierTaxAmount: input.supplierTaxAmount ?? 0,
      ...tax.data
    }).forCreate() as unknown as service.DraftPurchaseInvoiceLineInsert;
    return run(ctx, "create-purchase-invoice-line", () =>
      input.id
        ? service.updateDraftPurchaseInvoiceLine(ctx.asSystem.pg, {
            ...line,
            id: input.id
          })
        : service.insertDraftPurchaseInvoiceLine(ctx.asSystem.pg, line)
    );
  }
});

/**
 * Change a line of a Draft purchase invoice.
 *
 * @remarks
 * Changes the line `id`, which must be on `invoiceId`. Refused once the
 * invoice is not a Draft, and when the purchase order the line bills (sent,
 * or the stored one) is not approved and released or the line would exceed
 * its approved amount. A charge number (`projectId`, `projectElementId`)
 * must name this company's project and an element of it. A non-taxable item
 * carries no tax, whatever was sent. A sent code (or the stored one, when
 * only a percent is sent) sets the rate; an empty `taxCodeId` clears the
 * code. A Reverse Charge code refuses a supplier tax amount.
 *
 * @mcp
 */
export const updatePurchaseInvoiceLine = defineServiceFn({
  input: z
    .strictObject({
      invoiceId: z.string().min(1),
      invoiceLineType: z.enum([
        "Part",
        "Material",
        "Tool",
        "Consumable",
        "Service",
        "Fixture",
        "G/L Account",
        "Fixed Asset",
        "Lease",
        "Comment"
      ]),
      purchaseOrderId: z.string().optional(),
      purchaseOrderLineId: z.string().optional(),
      itemId: z.string().optional(),
      accountId: z.string().optional(),
      costCenterId: z.string().optional(),
      projectId: z.string().optional(),
      projectElementId: z.string().optional(),
      assetId: z.string().optional(),
      leaseId: z.string().optional(),
      leasePaymentId: z.string().optional(),
      description: z.string().optional(),
      quantity: z.number().optional(),
      purchaseUnitOfMeasureCode: z.string().optional(),
      inventoryUnitOfMeasureCode: z.string().optional(),
      conversionFactor: z.number().optional(),
      supplierUnitPrice: z.number().optional(),
      supplierShippingCost: z
        .number()
        .describe("A field left out keeps its stored value.")
        .optional(),
      supplierTaxAmount: z
        .number()
        .describe("A field left out keeps its stored value.")
        .optional(),
      taxPercent: z
        .number()
        .min(0)
        .max(1)
        .describe("A field left out keeps its stored value.")
        .optional(),
      taxCodeId: z.string().optional(),
      requiredDate: z.string().optional(),
      locationId: z.string().optional(),
      storageUnitId: z.string().optional(),
      exchangeRate: z.number().optional(),
      customFields: customFieldValues.optional(),
      id: z
        .string()
        .describe("The line to change. It must be on `invoiceId`.")
        .optional()
    })
    .required({ id: true }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    // The line must be on the invoice named, so the invoice the write locks
    // is the line's own.
    const refusedLine = await refuseUnlessOwned(ctx, "purchaseInvoiceLine", {
      id: input.id,
      invoiceId: input.invoiceId
    });
    if (refusedLine) return refusedLine;

    const client = ctx.asCaller.supabase;
    // The charge number: the company's project, and an element of it.
    const chargeError = await chargeNumberError(client, ctx.company.id, input);
    if (chargeError)
      return new ValidationError({ message: chargeError.message });

    // An update that leaves an order reference out keeps the stored one, so
    // the gate reads it: a price edit still bills the order's line, and an
    // edit that sends only the line still bills the stored order.
    let { purchaseOrderId, purchaseOrderLineId } = input;
    if (purchaseOrderId === undefined || purchaseOrderLineId === undefined) {
      const stored = await ctx.asCaller.supabase
        .from("purchaseInvoiceLine")
        .select("purchaseOrderId, purchaseOrderLineId")
        .eq("id", input.id)
        .eq("companyId", ctx.company.id)
        .maybeSingle();
      if (stored.error) {
        return new InternalError({
          message: "Failed to read the purchase invoice line",
          cause: stored.error
        });
      }
      if (!stored.data) {
        return new NotFoundError({
          message: "Purchase invoice line not found"
        });
      }
      purchaseOrderId ??= stored.data.purchaseOrderId ?? undefined;
      purchaseOrderLineId ??= stored.data.purchaseOrderLineId ?? undefined;
    }
    const refused = await purchaseOrderFundsGate(ctx, purchaseOrderId, {
      intent: "invoice",
      purchaseOrderLineIds: [purchaseOrderLineId]
    });
    if (refused) return refused;
    // A non-taxable item carries no tax, a code its rate, and a Reverse
    // Charge code no supplier tax. A field left out keeps its stored value.
    const tax = await resolvePurchaseLineTax(client, {
      companyId: ctx.company.id,
      companyGroupId: ctx.company.groupId,
      document: "purchaseInvoice",
      documentId: input.invoiceId,
      lineId: input.id,
      sent: {
        itemId: input.itemId,
        unitPrice: input.supplierUnitPrice,
        quantity: input.quantity,
        shippingCost: input.supplierShippingCost,
        taxCodeId: updatedTaxCodeId(input),
        taxPercent: input.taxPercent,
        supplierTaxAmount: input.supplierTaxAmount
      }
    });
    if (tax.error !== null) return new ValidationError({ message: tax.error });
    // Refused once the invoice is not a Draft (see the service).
    const line = payload(ctx, {
      ...input,
      ...tax.data
    }).forUpdate() as unknown as service.DraftPurchaseInvoiceLineUpdate;
    return run(ctx, "update-purchase-invoice-line", () =>
      service.updateDraftPurchaseInvoiceLine(ctx.asSystem.pg, line)
    );
  }
});

/**
 * Reorder the lines of a purchase invoice.
 *
 * @remarks
 * Sets the `sortOrder` of each line in `updates`, matched on `invoiceId`, in
 * one statement.
 *
 * @mcp
 */
export const updatePurchaseInvoiceLineOrder = defineServiceFn({
  input: z.looseObject({
    invoiceId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    return await service.updatePurchaseInvoiceLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.invoiceId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Create a Draft sales invoice for a customer.
 *
 * @remarks
 * Takes the next invoice number unless `invoiceId` is sent, and creates the
 * invoice's opportunity and shipment rows. Payment term, shipping method and
 * term, incoterm and invoice customer come from the customer unless sent.
 * The currency is USD unless `currencyCode` is sent; a sent `currencyCode`
 * brings today's exchange rate. `dateIssued` defaults to today in the
 * company's time zone and `locationId` to the creator's location. Returns
 * `id` and `invoiceId`.
 *
 * @mcp destructive
 */
export const insertSalesInvoice = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    invoiceId: z.string().optional(),
    customerReference: z.string().optional(),
    paymentTermId: z.string().optional(),
    currencyCode: z.string().optional(),
    locationId: z.string().optional(),
    invoiceCustomerId: z.string().optional(),
    invoiceCustomerContactId: z.string().optional(),
    invoiceCustomerLocationId: z.string().optional(),
    dateIssued: z.string().optional(),
    dateDue: z.string().optional(),
    exchangeRate: z.number().optional(),
    exchangeRateUpdatedAt: z.string().optional(),
    customFields: customFieldValues.optional()
  }),
  permission: Permissions.Invoicing.SalesInvoices.Create,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertSalesInvoice(
        ctx.asCaller.supabase,
        payload(ctx, input).withGroup().forUpsert(),
        // Sales owns the invoice's opportunity: written as the system, after
        // this function's permission, for this company only.
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Change the shipment of a sales invoice.
 *
 * @remarks
 * Changes the shipment of the sales invoice `id`: location, customer
 * location, shipping method and term, shipping cost and incoterm. The
 * shipment is created with the invoice, so this never creates one.
 *
 * @mcp
 */
export const upsertSalesInvoiceShipment = defineServiceFn({
  input: z.looseObject({
    id: z.string(),
    locationId: z.string().optional(),
    customerLocationId: z.string().optional(),
    shippingMethodId: z.string().optional(),
    shippingTermId: z.string().optional(),
    shippingCost: z.number().optional(),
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
  permission: Permissions.Invoicing.SalesInvoices.Edit,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSalesInvoiceShipment(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpdate()
      )
    );
  }
});

/**
 * Reorder the lines of a sales invoice.
 *
 * @remarks
 * Sets the `sortOrder` of each line in `updates`, matched on `invoiceId`, in
 * one statement.
 *
 * @mcp
 */
export const updateSalesInvoiceLineOrder = defineServiceFn({
  input: z.looseObject({
    invoiceId: z.string(),
    updates: z.array(z.looseObject({ id: z.string(), sortOrder: z.number() }))
  }),
  permission: Permissions.Invoicing.SalesInvoices.Edit,
  async run(ctx, input) {
    return await service.updateSalesInvoiceLineOrder(
      ctx.asSystem.pg,
      ctx.company.id,
      ctx.auditUserId,
      input.invoiceId,
      payload(ctx, input.updates).forUpdate()
    );
  }
});

/**
 * Return one payment with its party, date, currency, amount, bank account and status.
 *
 * @mcp read
 */
export const getPayment = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getPayment(ctx.asCaller.supabase, input.id, ctx.company.id)
    );
  }
});

/**
 * List payments; filter by type, status, customer, supplier or search text.
 *
 * @mcp read
 */
export const getPayments = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    paymentType: z.enum(["Receipt", "Disbursement"]).nullable().optional(),
    status: z.enum(["Draft", "Posted", "Voided"]).nullable().optional(),
    customerId: z.string().nullable().optional(),
    supplierId: z.string().nullable().optional(),
    counterpartyIds: z.array(z.string()).nullable().optional()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getPayments(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one card charge with its coding lines.
 *
 * @mcp read
 */
export const getCharge = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Invoicing.Charges.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getCharge(ctx.asCaller.supabase, ctx.company.id, input.id)
    );
  }
});

/**
 * List card charges; filter by type, status or search text.
 *
 * @mcp read
 */
export const getCharges = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    type: z
      .enum(["Charge", "Credit", "Payment", "Cashback", "Repayment"])
      .nullable()
      .optional(),
    status: z.enum(["Draft", "Posted", "Voided"]).nullable().optional()
  }),
  permission: Permissions.Invoicing.Charges.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCharges(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Return one reimbursement with its coding lines and their dimensions.
 *
 * @mcp read
 */
export const getReimbursement = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Invoicing.Reimbursements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getReimbursement(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.id
      )
    );
  }
});

/**
 * List reimbursements; filter by status, employee or search text.
 *
 * @mcp read
 */
export const getReimbursements = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    status: z.enum(["Draft", "Posted", "Voided"]).nullable().optional(),
    employeeId: z.string().nullable().optional()
  }),
  permission: Permissions.Invoicing.Reimbursements.View,
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getReimbursements(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * List the payments that settle a reimbursement.
 *
 * @remarks
 * Each payment is listed once, even when it carries several settlement rows.
 *
 * @mcp read
 */
export const getReimbursementRelatedItems = defineServiceFn({
  input: z.looseObject({ reimbursementId: z.string() }),
  permission: Permissions.Invoicing.Reimbursements.View,
  async run(ctx, input) {
    return await service.getReimbursementRelatedItems(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.reimbursementId
    );
  }
});

/**
 * List what a payment is applied to: invoices, memos and reimbursements.
 *
 * @param paymentId - The payment whose settlements to list.
 *
 * @mcp read
 */
export const getInvoiceSettlements = defineServiceFn({
  input: z.looseObject({ paymentId: z.string() }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInvoiceSettlements(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.paymentId
      )
    );
  }
});

/**
 * List the payments and memos applied to one invoice.
 *
 * @remarks
 * Lists posted payments and memos applied to the invoice, and the
 * applications of Draft payments with `pending: true`. A pending row pays
 * nothing until its payment posts, so leave it out of what is paid.
 *
 * @mcp read
 */
export const getInvoiceSettlementsForInvoice = defineServiceFn({
  input: z.looseObject({
    side: z.enum(["sales", "purchase"]),
    invoiceId: z.string()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getInvoiceSettlementsForInvoice(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.side,
        input.invoiceId
      )
    );
  }
});

/**
 * List what a memo has been applied to: invoices, memos and reimbursements.
 *
 * @mcp read
 */
export const getMemoApplications = defineServiceFn({
  input: z.looseObject({ memoId: z.string() }),
  permission: rowRule("memo", "View", { id: "memoId" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMemoApplications(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.memoId
      )
    );
  }
});

/**
 * List a customer's open sales invoices that still have a balance.
 *
 * @remarks
 * Narrowed to one currency when `currencyCode` is sent.
 *
 * @mcp read
 */
export const getOpenSalesInvoicesForCustomer = defineServiceFn({
  input: z.looseObject({
    customerId: z.string(),
    currencyCode: z.string().optional()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenSalesInvoicesForCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.customerId,
        input.currencyCode
      )
    );
  }
});

/**
 * List a supplier's open purchase invoices that still have a balance.
 *
 * @remarks
 * Narrowed to one currency when `currencyCode` is sent.
 *
 * @mcp read
 */
export const getOpenPurchaseInvoicesForSupplier = defineServiceFn({
  input: z.looseObject({
    supplierId: z.string(),
    currencyCode: z.string().optional()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenPurchaseInvoicesForSupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.supplierId,
        input.currencyCode
      )
    );
  }
});

/**
 * Posted reimbursements an employee is still owed money on.
 *
 * @remarks
 * Each row carries its remaining balance. A read only: posting a payment
 * locks and checks the reimbursements again.
 *
 * @mcp read
 */
export const getOpenReimbursementsForEmployee = defineServiceFn({
  input: z.looseObject({
    employeeId: z.string(),
    currencyCode: z.string().optional()
  }),
  permission: Permissions.Invoicing.Reimbursements.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getOpenReimbursementsForEmployee(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.employeeId,
        input.currencyCode
      )
    );
  }
});

/**
 * Return the company's base currency and the decimal places of a currency.
 *
 * @remarks
 * Fails when the company's currency setup is missing or the currency is not
 * configured for the company group.
 *
 * @mcp read
 */
export const getPaymentCurrencyConfiguration = defineServiceFn({
  input: z.looseObject({ currencyCode: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getPaymentCurrencyConfiguration(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.currencyCode
    );
  }
});

/**
 * List the payments a party can draw on, and the on-account credit available in a currency.
 *
 * @remarks
 * `sources` keeps deposits, each with its `scope`. `availableDocumentAmount`
 * and `availableBaseAmount` total the on-account credit only, which any
 * invoice can draw on.
 *
 * @param party - The payee: `paymentType` Receipt with `customerId`, or Disbursement with `supplierId`.
 *
 * @mcp read
 */
export const getAvailableOnAccountCreditSources = defineServiceFn({
  input: z.looseObject({
    party: z.union([
      z.looseObject({
        paymentType: z.literal("Receipt"),
        customerId: z.string()
      }),
      z.looseObject({
        paymentType: z.literal("Disbursement"),
        supplierId: z.string()
      })
    ]),
    currencyCode: z.string()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    // Invoicing staff can use deposits without access to the underlying journals.
    return unwrap(
      ctx,
      await service.getAvailableOnAccountCreditSources(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.party).build(),
        input.currencyCode,
        ctx.asSystem.supabase
      )
    );
  }
});

/**
 * Change a payment's party, date, currency, amount and bank account.
 *
 * @remarks
 * Changes the Draft payment `id` and clears its last post error. A party or
 * deposit document (sales order, rental agreement, customer contract,
 * purchase order) that is not sent is cleared. A new deposit needs an open
 * document of the same party. A saved deposit may stay after it closes.
 * The currency must be configured. An omitted exchange rate keeps its saved
 * value in the same currency. Switching to the company's base currency sets
 * the rate to 1. Switching to a foreign currency requires a positive rate.
 * An omitted payment method or check number is preserved. Switching away
 * from Check clears the number. This operation does not post the payment.
 * To edit custom fields on a posted payment, use
 * `settings_setRecordCustomFields` with the same Edit permission.
 *
 * @mcp
 */
export const updatePayment = defineServiceFn({
  input: paymentUpdateValidator
    .safeExtend({
      id: z.string().describe("The payment to change."),
      customFields: customFieldValues.optional()
    })
    .strict(),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const saved = unwrap(
      ctx,
      await service.getPayment(client, input.id, companyId)
    );
    if (isServiceError(saved)) return saved;
    const draft = await service.validatePaymentDraft(
      client,
      companyId,
      input,
      saved
    );
    if (isServiceError(draft)) return draft;
    const updated = await service.upsertPayment(client, {
      ...payload(ctx, input).forUpdate(),
      exchangeRate: draft.exchangeRate,
      expectedCurrencyCode: saved.currencyCode
    });
    if (updated.error) return refusal(updated.error);
    return (
      updated.data ??
      new ConflictError({
        message: "The payment changed. Reload it before saving."
      })
    );
  }
});

/**
 * Delete a Draft payment.
 *
 * @remarks
 * Nothing is deleted unless the payment is a Draft. Its settlements go with
 * it, and the integration mappings that name it (its provider payment and
 * the Ramp card transactions it claimed) are removed.
 *
 * @mcp destructive
 */
export const deletePayment = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: Permissions.Invoicing.Payments.Full,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deletePayment(ctx.asSystem.pg, input.id, ctx.company.id)
    );
  }
});

/**
 * Replace the applications staged on a Draft payment.
 *
 * @remarks
 * Deletes the payment's settlements and writes `applications` in their
 * place; an empty list removes them all. Refused unless the payment is a
 * Draft. A payment targets invoices on its own side, a refund targets
 * reducing memos, and an employee payment targets reimbursements only, with
 * no discount or write-off. The funding source and any exchange gain or loss
 * are set by the server, so a `memoId` is refused, and `sourceExchangeRate`
 * must equal the payment's rate.
 *
 * @mcp destructive
 */
export const replaceInvoiceSettlements = defineServiceFn({
  input: z.looseObject({
    paymentId: z.string(),
    applications: z.array(
      z.looseObject({
        memoId: z.string().optional(),
        targetSalesInvoiceId: z.string().optional(),
        targetPurchaseInvoiceId: z.string().optional(),
        targetMemoId: z.string().optional(),
        targetReimbursementId: z.string().optional(),
        sourceAmount: z.number().min(0).optional(),
        appliedAmount: z.number().min(0).default(0),
        discountAmount: z.number().min(0).default(0),
        writeOffAmount: z.number().min(0).default(0),
        targetExchangeRate: z.number().gt(0),
        sourceExchangeRate: z.number().gt(0),
        appliedDate: z.string().min(1)
      })
    )
  }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, input) {
    return await service.replaceInvoiceSettlements(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate()
    );
  }
});

/**
 * Return one credit or debit memo with its party, date, currency, amount and status.
 *
 * @mcp read
 */
export const getMemo = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: rowRule("memo", "View", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getMemo(ctx.asCaller.supabase, input.id, ctx.company.id)
    );
  }
});

/**
 * List credit and debit memos; filter by direction, status, party or search text.
 *
 * @mcp read
 */
export const getMemos = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    direction: z.enum(["Credit", "Debit"]).nullable().optional(),
    status: z.enum(["Draft", "Posted", "Voided"]).nullable().optional(),
    counterpartyIds: z.array(z.string()).nullable().optional(),
    party: z.enum(["customer", "supplier"]).nullable().optional()
  }),
  permission: anyOfRule("memo", "View"),
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getMemos(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Create a credit or debit memo.
 *
 * @remarks
 * Creates the memo for the customer or supplier named. Its amount is
 * `netAmount` plus the tax from `taxCodeId` on the memo date, or `amount`
 * for a memo with no tax. Returns the memo's `id` and `memoId`.
 *
 * @param memoId - Omit to take the next credit or debit memo number.
 *
 * @mcp
 */
export const createMemo = defineServiceFn({
  input: z.strictObject({
    direction: z.enum(["Credit", "Debit"]),
    customerId: z.string().optional(),
    supplierId: z.string().optional(),
    memoDate: z.string().min(1),
    currencyCode: z.string().min(1),
    exchangeRate: z
      .number()
      .gt(0)
      .default(1)
      .describe("The exchange rate of the memo currency. Defaults to 1."),
    netAmount: z
      .number()
      .gt(0)
      .describe(
        "The amount before tax. The tax is computed from `taxCodeId` on the memo date; the memo's amount is net plus tax."
      )
      .optional(),
    taxCodeId: z.string().optional(),
    amount: z
      .number()
      .gt(0)
      .describe(
        "A gross with no tax, when `netAmount` is not sent. Refused on a memo that carries tax."
      )
      .optional(),
    reference: z.string().optional(),
    notes: z.string().optional(),
    memoId: z.string().optional(),
    customFields: customFieldValues.optional(),
    id: z
      .string()
      .describe(
        "Creates the memo with this id when sent; omit to have one generated."
      )
      .optional()
  }),
  permission: anyOfRule("memo", "Create"),
  async run(ctx, input) {
    const client = ctx.asCaller.supabase;
    let memoId = input.memoId;
    if (!memoId) {
      const next = await getNextSequence(
        client,
        input.direction === "Credit" ? "creditMemo" : "debitMemo",
        ctx.company.id
      );
      if (next.error || !next.data) {
        return new InternalError({
          message: "Failed to allocate memo id",
          cause: next.error
        });
      }
      memoId = next.data;
    }
    return unwrap(
      ctx,
      await service.upsertMemo(client, {
        ...payload(ctx, input).forCreate(),
        memoId,
        companyGroupId: ctx.company.groupId
      })
    );
  }
});

/**
 * Change a credit or debit memo.
 *
 * @remarks
 * Changes the Draft memo `id`. Takes the same fields as `createMemo`. The memo
 * keeps the tax it already stores unless its tax code changes.
 * To edit custom fields on a posted memo, use
 * `settings_setRecordCustomFields` with the same Edit permission.
 *
 * @mcp
 */
export const updateMemo = defineServiceFn({
  input: z
    .strictObject({
      direction: z.enum(["Credit", "Debit"]),
      customerId: z.string().optional(),
      supplierId: z.string().optional(),
      memoDate: z.string().min(1),
      currencyCode: z.string().min(1),
      exchangeRate: z
        .number()
        .gt(0)
        .describe("The exchange rate of the memo currency.")
        .optional(),
      netAmount: z
        .number()
        .gt(0)
        .describe(
          "The amount before tax. The tax is computed from `taxCodeId` on the memo date; the memo's amount is net plus tax."
        )
        .optional(),
      taxCodeId: z.string().optional(),
      amount: z
        .number()
        .gt(0)
        .describe(
          "A gross with no tax, when `netAmount` is not sent. Refused on a memo that carries tax."
        )
        .optional(),
      reference: z.string().optional(),
      notes: z.string().optional(),
      memoId: z.string().optional(),
      customFields: customFieldValues.optional(),
      id: z.string().describe("The memo to change.").optional()
    })
    .required({ id: true }),
  permission: rowRule("memo", "Edit", { id: "id" }),
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertMemo(ctx.asCaller.supabase, {
        ...payload(ctx, input).forUpdate(),
        companyGroupId: ctx.company.groupId
      })
    );
  }
});

/**
 * List a customer's or supplier's memo credits that still have an unapplied balance.
 *
 * @remarks
 * `excludePaymentId` ignores the credits that payment has staged, so they
 * count as available.
 *
 * @param party - The party: `side` sales with `customerId`, or `side` purchase with `supplierId`.
 *
 * @mcp read
 */
export const getAvailableCreditsForParty = defineServiceFn({
  input: z.looseObject({
    party: z.union([
      z.looseObject({ side: z.literal("sales"), customerId: z.string() }),
      z.looseObject({ side: z.literal("purchase"), supplierId: z.string() })
    ]),
    excludePaymentId: z.string().optional(),
    currencyCode: z.string().optional()
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getAvailableCreditsForParty(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input.party).build(),
        input.excludePaymentId,
        input.currencyCode
      )
    );
  }
});

/**
 * Whether any memo credit has an unapplied balance on the sales or purchase side.
 *
 * @remarks
 * Returns false when the credits cannot be read.
 *
 * @mcp read
 */
export const getCompanyHasOpenCredits = defineServiceFn({
  input: z.looseObject({ side: z.enum(["sales", "purchase"]) }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return await service.getCompanyHasOpenCredits(
      ctx.asCaller.supabase,
      ctx.company.id,
      input.side
    );
  }
});

/**
 * List the memo credits staged on a payment, each with its memo, invoice and amount.
 *
 * @mcp read
 */
export const getStagedCreditsForPayment = defineServiceFn({
  input: z.looseObject({
    paymentId: z.string(),
    side: z.enum(["sales", "purchase"])
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getStagedCreditsForPayment(
        ctx.asCaller.supabase,
        input.paymentId,
        input.side,
        ctx.company.id
      )
    );
  }
});

/**
 * Replace the memo credits staged on a Draft payment.
 *
 * @remarks
 * Deletes the credits staged through the payment and writes `applications`
 * in their place, each applying the posted memo `memoId` to `invoiceId`; an
 * empty list removes them all. Refused unless the payment is a Draft, the
 * memo is posted and reduces this side's invoices, and the memo and payment
 * share a party and currency. The memo and the invoice must have the same
 * exchange rate. Books no journal: the memos posted their own.
 *
 * @mcp destructive
 */
export const applyCreditsToInvoices = defineServiceFn({
  input: z.looseObject({
    paymentId: z.string(),
    appliedDate: z.string(),
    side: z.enum(["sales", "purchase"]),
    applications: z.array(
      z.looseObject({
        memoId: z.string(),
        invoiceId: z.string(),
        amount: z.number(),
        sourceAmount: z.number().optional()
      })
    )
  }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, input) {
    return await service.applyCreditsToInvoices(
      ctx.asSystem.pg,
      payload(ctx, input).forCreate()
    );
  }
});

/**
 * Compare the receivables subledger with the general ledger as of a date.
 *
 * @mcp read
 */
export const getArTieOut = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Invoicing.Receivables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getArTieOut(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate
      )
    );
  }
});

/**
 * Compare the payables subledger with the general ledger as of a date.
 *
 * @mcp read
 */
export const getApTieOut = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Invoicing.Payables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getApTieOut(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate
      )
    );
  }
});

/**
 * List open receivables by customer as of a date.
 *
 * @mcp read
 */
export const getArOpenByCustomer = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Invoicing.Receivables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getArOpenByCustomer(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate
      )
    );
  }
});

/**
 * List open payables by supplier as of a date.
 *
 * @mcp read
 */
export const getApOpenBySupplier = defineServiceFn({
  input: z.looseObject({ asOfDate: z.string() }),
  permission: Permissions.Invoicing.Payables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getApOpenBySupplier(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate
      )
    );
  }
});

const bucketDay = z.number().int().positive();
const agingOptions = z.object({
  agingMethod: z.enum(["dueDate", "documentDate"]).optional(),
  bucketDays: z.tuple([bucketDay, bucketDay, bucketDay]).optional()
});

/**
 * Return receivables aging as of a date, in buckets.
 *
 * @param options - `agingMethod` is `dueDate` (default) or `documentDate`. `bucketDays` is three bucket boundaries in days; the default is 30, 60, 90.
 *
 * @mcp read
 */
export const getArAging = defineServiceFn({
  input: z.looseObject({
    asOfDate: z.string(),
    options: agingOptions.optional()
  }),
  permission: Permissions.Invoicing.Receivables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getArAging(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate,
        payload(ctx, input.options).build()
      )
    );
  }
});

/**
 * Return payables aging as of a date, in buckets.
 *
 * @param options - `agingMethod` is `dueDate` (default) or `documentDate`. `bucketDays` is three bucket boundaries in days; the default is 30, 60, 90.
 *
 * @mcp read
 */
export const getApAging = defineServiceFn({
  input: z.looseObject({
    asOfDate: z.string(),
    options: agingOptions.optional()
  }),
  permission: Permissions.Invoicing.Payables.View,
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getApAging(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.asOfDate,
        payload(ctx, input.options).build()
      )
    );
  }
});

// --- Admin force delete: invoices, receipts and payments -----------------------

const NOT_ADMIN_DOCUMENT_FORCE_DELETE = "Only an Admin can force delete";

const forceDeleteDocumentType = z.enum(forceDeleteDocumentTypes);

/** Who may run a force delete of each document type: Full on its page. */
const forceDeleteRule = {
  by: "documentType",
  rules: {
    purchaseInvoice: Permissions.Invoicing.PurchaseInvoices.Full,
    salesInvoice: Permissions.Invoicing.SalesInvoices.Full,
    payment: Permissions.Invoicing.Payments.Full,
    receipt: Permissions.Inventory.Receipts.Full
  }
} as const;

/**
 * Ask to force delete a purchase invoice, sales invoice, receipt or payment.
 *
 * @remarks
 * An Admin override for a document the normal delete refuses (anything past
 * Draft). The caller must be an Admin, give a reason and type the document's
 * number. The request and its `approvalRequest` (type `documentForceDelete`)
 * are opened and the other Admins notified; when the caller is the only Admin
 * who can approve, it is approved at once. Approving
 * (`decideDocumentForceDelete`)
 * unapplies what is applied to the document, voids it (or reverses it by
 * journal when the void refuses) and deletes it. Refused while the document is
 * being posted, and for a receipt that brought in a purchase invoice's goods
 * on its own: force delete the invoice. One open request per document.
 *
 * @returns `requestId`, `status` (Pending, or Executed when approved at once)
 * and `documentReadableId`.
 */
export const requestDocumentForceDelete = defineServiceFn({
  input: z.object({
    documentType: forceDeleteDocumentType,
    documentId: z.string().min(1),
    reason: z.string().trim().min(FORCE_DELETE_MIN_REASON_LENGTH),
    confirmation: z.string(),
    approverId: z.string().optional()
  }),
  permission: forceDeleteRule,

  async run(
    ctx,
    { documentType, documentId, reason, confirmation, approverId }
  ) {
    const db = ctx.asSystem.pg;
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;

    const { approverIds, isAdmin } = await getAdminApprovers(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    if (!isAdmin) {
      return new ForbiddenError({ message: NOT_ADMIN_DOCUMENT_FORCE_DELETE });
    }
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

    const document = await service.getForceDeleteDocument(db, {
      companyId,
      documentType,
      documentId
    });
    if (!document) {
      return new NotFoundError({
        message: `The ${forceDeleteDocumentLabel[documentType]} was not found`
      });
    }
    if (!isForceDeleteConfirmed(confirmation, document.readableId)) {
      return new ValidationError({
        message: `Type ${document.readableId} to confirm the force delete`
      });
    }

    const refusal =
      forceDeleteStatusRefusal(document.status, document.readableId) ??
      (await service.getForceDeleteRefusal(db, { companyId, document }));
    if (refusal) return new RuleError({ message: refusal });

    const opened = await ctx.transaction(async (tx) => {
      const request = await tx.asSystem.pg
        .insertInto("forceDeleteRequest")
        .values({
          companyId,
          documentType,
          documentId,
          documentReadableId: document.readableId,
          documentStatus: document.status,
          reason,
          requestedBy: userId,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await tx.asSystem.pg
        .insertInto("approvalRequest")
        .values({
          documentType: "documentForceDelete",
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
            message: `A force delete of ${document.readableId} is already waiting for approval`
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

    await service.auditDocumentForceDelete(ctx, {
      documentType,
      documentId,
      requestId,
      operation: "INSERT",
      diff: {
        status: { old: null, new: "Pending" },
        reason: { old: null, new: reason },
        documentStatus: { old: null, new: document.status }
      }
    });
    await service.notifyDocumentForceDelete(ctx, {
      event: "Requested",
      documentType,
      documentId,
      requestId,
      requestedBy: userId,
      approverIds: notified
    });

    if (notified[0] === userId) {
      const decided = await decideDocumentForceDelete(ctx, {
        documentType,
        requestId,
        decision: "approve"
      });
      return decided.isErr() ? decided.error : decided.value;
    }

    return {
      requestId,
      status: "Pending" as const,
      documentReadableId: document.readableId
    };
  }
});

/**
 * Approve or reject a document force delete.
 *
 * @remarks
 * Admins only, and never the Admin who asked. Approving:
 *
 * 1. A posted document is voided through its own void, which reverses its
 *    postings exactly; its refusal stops the approval and the request stays
 *    Pending. A purchase order receipt whose void refused only because its
 *    stock moved, or because it predates the accounting cutover, is left
 *    for step 2. The void commits on its own: if step 2 refuses, the
 *    document stays voided and approving again picks up from there.
 * 2. One transaction: the request, its approval and the document are
 *    locked, what holds the document is read again
 *    (`getForceDeleteRefusal`), and the document is deleted
 *    (`deleteForceDeleteDocument`, which adjusts a receipt left by step 1
 *    out). The approval and request are marked Approved / Executed.
 *
 * Rejecting marks both Rejected. The requester is notified either way.
 *
 * @returns `status`: Executed (the document was deleted) or Rejected.
 */
export const decideDocumentForceDelete = defineServiceFn({
  input: z.object({
    documentType: forceDeleteDocumentType,
    requestId: z.string().min(1),
    decision: z.enum(["approve", "reject"]),
    notes: z.string().optional()
  }),
  permission: forceDeleteRule,

  async run(ctx, { documentType, requestId, decision, notes }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const system = ctx.asSystem.pg;
    const { approverIds, isAdmin } = await getAdminApprovers(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    // A claim an approval left for ten minutes is given back first.
    if (decision === "reject")
      await service.releaseExpiredForceDeleteClaim(ctx.asSystem.pg, {
        companyId,
        requestId
      });
    if (!isAdmin)
      return new ForbiddenError({ message: NOT_ADMIN_DOCUMENT_FORCE_DELETE });

    const readRequest = (db: typeof system, lock: boolean) => {
      const query = db
        .selectFrom("forceDeleteRequest")
        .select([
          "id",
          "status",
          "requestedBy",
          "documentType",
          "documentId",
          "documentReadableId",
          "decidedBy",
          designatedApproverId("documentForceDelete", "forceDeleteRequest.id")
        ])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where("documentType", "=", documentType);
      return (lock ? query.forUpdate() : query).executeTakeFirst();
    };

    // Approving claims the request first (Approving), so a cancel or reject
    // cannot run while step 1's void commits on its own. Any refusal or
    // failure after the claim gives it back (Pending) for another try.
    if (decision === "approve") {
      const pending = await readRequest(system, false);
      if (!pending) {
        return new NotFoundError({
          message: "Force delete request not found"
        });
      }
      const refusal = forceDeleteApprovalRefusal({
        status: "Pending",
        requestedBy: pending.requestedBy,
        approverId: pending.approverId,
        userId,
        approverIds
      });
      if (refusal) return new RuleError({ message: refusal });
      const claimed = await service.claimForceDeleteRequest(system, {
        companyId,
        requestId,
        documentType,
        userId
      });
      if (!claimed) {
        const request = await readRequest(system, false);
        if (!request) {
          return new NotFoundError({
            message: "Force delete request not found"
          });
        }
        return new RuleError({
          message:
            forceDeleteApprovalRefusal({
              status: request.status,
              requestedBy: request.requestedBy,
              approverId: request.approverId,
              userId,
              approverIds
            }) ?? "This force delete request can no longer be approved"
        });
      }
    }
    const release = async () => {
      if (decision !== "approve") return;
      await service.releaseForceDeleteClaim(system, {
        companyId,
        requestId,
        userId
      });
    };

    // Step 1 (approve), each part committing on its own (a void opens its
    // own transaction), so approving again after a refusal resumes:
    //   a. what is applied to the document is unapplied, and a sales
    //      invoice's recognized revenue taken back;
    //   b. a posted document is voided. When its void refuses, step 2
    //      reverses it by journal instead.
    let reversal: purchasingPostings.ForceDeleteReversalAccounting | null =
      null;
    let adjustOut = false;
    let byJournal = false;
    if (decision === "approve") {
      const stepOne = await Result.tryPromise({
        try: async () => {
          const pending = await readRequest(system, false);
          const document = pending
            ? await service.getForceDeleteDocument(system, {
                companyId,
                documentType,
                documentId: pending.documentId
              })
            : null;
          if (document) {
            const blocked = await service.getForceDeleteRefusal(system, {
              companyId,
              document
            });
            if (blocked) {
              await release();
              return new RuleError({ message: blocked });
            }
            reversal =
              await purchasingPostings.resolveForceDeleteReversalAccounting(
                system,
                { companyId, userId }
              );
            await service.unapplyForceDeleteSettlements(system, {
              companyId,
              userId,
              document,
              accounting: reversal
            });
            await service.reverseRecognizedRevenue(system, {
              companyId,
              userId,
              document,
              reversal
            });
            if (document.step === "void") {
              const voided = await service.voidForceDeleteDocument(
                ctx,
                document
              );
              if (voided.refusal !== null) {
                // The postings report refusals as server errors too, so any
                // void failure falls back to the reversal by journal; a real
                // fault fails that step as well, and the claim is released.
                logger.warning(
                  "Force delete: the void refused, reversing by journal",
                  {
                    documentId: document.id,
                    refusal: voided.refusal,
                    error: "internal" in voided ? voided.internal : undefined
                  }
                );
                byJournal = true;
              } else {
                adjustOut = voided.adjustOut;
              }
            }
          }
          return null;
        },
        catch: (error) => error
      });
      if (stepOne.isErr()) {
        await release();
        if (
          isServiceError(stepOne.error) &&
          stepOne.error.category === "validation"
        ) {
          return new RuleError({ message: stepOne.error.message });
        }
        return new InternalError({
          message: "Cannot force delete",
          cause: stepOne.error
        });
      }
      if (stepOne.value) return stepOne.value;
    }

    const settled = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg;
      const request = await readRequest(db, true);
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
        const refusal = forceDeleteApprovalRefusal({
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
        .where("documentType", "=", "documentForceDelete")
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

      if (decision === "approve") {
        const document = await service.getForceDeleteDocument(db, {
          companyId,
          documentType,
          documentId: request.documentId,
          lock: true
        });
        if (!document) {
          return new ConflictError({
            message: `${request.documentReadableId} no longer exists`
          });
        }
        const blocked = await service.getForceDeleteRefusal(db, {
          companyId,
          document
        });
        if (blocked) return new RuleError({ message: blocked });
        if (reversal) {
          await assertPostingStatusUnchanged(
            db,
            companyId,
            reversal.accounting.postingStatus
          );
        }
        const deleted = await Result.tryPromise({
          try: async () => {
            // Its void refused: its postings, stock and sources come back
            // by journal (`reverseDocumentByJournal`), then it is deleted.
            const reversedByJournal =
              byJournal && document.step === "void" && reversal !== null;
            if (reversedByJournal && reversal) {
              await service.reverseDocumentByJournal(db, {
                companyId,
                userId,
                document,
                reversal
              });
            }
            await service.deleteForceDeleteDocument(db, {
              companyId,
              userId,
              document,
              reversal: adjustOut ? reversal : null,
              reversedByJournal
            });
          },
          catch: (error) => error
        });
        if (deleted.isErr()) {
          // A rule raised by the database (held stock, a picked Put Away):
          // a refusal in words for the person.
          if (
            isServiceError(deleted.error) &&
            deleted.error.category === "validation"
          ) {
            return new RuleError({ message: deleted.error.message });
          }
          return new InternalError({
            message: "Cannot force delete",
            cause: deleted.error
          });
        }
      }

      const now = datetime.timestamp();
      const approvalTo = decision === "approve" ? "Approved" : "Rejected";
      await db
        .updateTable("approvalRequest")
        .set({
          status: approvalTo,
          decisionBy: userId,
          decisionAt: now,
          decisionNotes: notes || null,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", approval.id)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          approvalRequestStatus.from(approvalTo, ["Pending"])
        )
        .execute();
      const requestTo = decision === "approve" ? "Executed" : "Rejected";
      await db
        .updateTable("forceDeleteRequest")
        .set({
          status: requestTo,
          decidedBy: userId,
          decidedAt: now,
          decisionNotes: notes || null,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where("status", "in", forceDeleteRequestStatus.from(requestTo))
        .execute();
      return request;
    });
    if (settled.isErr()) {
      await release();
      return settled.error;
    }
    const request = settled.value;
    const status = decision === "approve" ? "Executed" : "Rejected";

    await service.auditDocumentForceDelete(ctx, {
      documentType,
      documentId: request.documentId,
      requestId,
      operation: status === "Executed" ? "DELETE" : "UPDATE",
      diff: { status: { old: "Pending", new: status } }
    });
    await service.notifyDocumentForceDelete(ctx, {
      event: decision === "approve" ? "Approved" : "Rejected",
      documentType,
      documentId: request.documentId,
      requestId,
      requestedBy: request.requestedBy
    });

    return {
      requestId,
      status,
      documentReadableId: request.documentReadableId
    };
  }
});

/**
 * Cancel a document force delete.
 *
 * @remarks
 * Only the Admin who asked, while it is Pending; its approval request is
 * cancelled with it. Other Admins reject it instead.
 */
export const cancelDocumentForceDelete = defineServiceFn({
  input: z.object({
    documentType: forceDeleteDocumentType,
    requestId: z.string().min(1)
  }),
  permission: forceDeleteRule,

  async run(ctx, { documentType, requestId }) {
    const companyId = ctx.company.id;
    const userId = ctx.auditUserId;
    const isAdmin = await isCompanyAdmin(
      ctx.asSystem.supabase,
      companyId,
      userId
    );
    // A claim an approval left for ten minutes is given back first.
    await service.releaseExpiredForceDeleteClaim(ctx.asSystem.pg, {
      companyId,
      requestId
    });

    const settled = await ctx.transaction(async (tx) => {
      const db = tx.asSystem.pg;
      const request = await db
        .selectFrom("forceDeleteRequest")
        .select(["id", "status", "requestedBy", "documentId"])
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where("documentType", "=", documentType)
        .forUpdate()
        .executeTakeFirst();
      if (!request) {
        return new NotFoundError({
          message: "Force delete request not found"
        });
      }
      const why = forceDeleteWithdrawRefusal({
        intent: "cancel",
        status: request.status,
        requestedBy: request.requestedBy,
        userId,
        isAdmin
      });
      if (why) return refusal(isAdmin ? "rule" : "forbidden", { message: why });

      const now = datetime.timestamp();
      await db
        .updateTable("forceDeleteRequest")
        .set({
          status: "Cancelled",
          decidedBy: userId,
          decidedAt: now,
          updatedBy: userId,
          updatedAt: now
        })
        .where("id", "=", requestId)
        .where("companyId", "=", companyId)
        .where("status", "in", forceDeleteRequestStatus.from("Cancelled"))
        .execute();
      await db
        .updateTable("approvalRequest")
        .set({ status: "Cancelled", updatedBy: userId, updatedAt: now })
        .where("documentType", "=", "documentForceDelete")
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

    await service.auditDocumentForceDelete(ctx, {
      documentType,
      documentId: settled.value.documentId,
      requestId,
      operation: "UPDATE",
      diff: { status: { old: "Pending", new: "Cancelled" } }
    });
    return { requestId, status: "Cancelled" as const };
  }
});

/**
 * Change the GL account of a posted sales invoice line.
 *
 * @remarks
 * Posts one journal, dated on the invoice's posting date in its accounting
 * period, that moves the line's posted revenue from the account it is on to
 * `accountId` (an active Revenue account that is not a group), with the
 * line's dimensions, and records the new account on the line. Only a line
 * whose revenue posted to the Sales account can change: deferred, contract,
 * rental, service job and fixed asset lines cannot. Refused while the period
 * is Locked or Closed (the refusal names it), for an invoice dated before the
 * accounting cutover, and for a voided invoice. A void of the invoice
 * reverses the change with the posting. Needs Edit on Sales Invoices and
 * Journal Entries.
 *
 * @param accountId - The Revenue account the line's revenue moves to.
 *
 * @mcp
 */
export const changeSalesInvoiceLineAccount = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    lineId: z.string().min(1),
    accountId: z.string().min(1)
  }),
  permission: Permissions.all(
    Permissions.Invoicing.SalesInvoices.Edit,
    Permissions.Accounting.JournalEntries.Edit
  ),
  async run(ctx, input) {
    return run(ctx, "change-invoice-line-account", () =>
      service.changeInvoiceLineAccount(ctx, { side: "sales", ...input })
    );
  }
});

/**
 * Change the GL account of a posted purchase invoice line.
 *
 * @remarks
 * Posts one journal, dated on the invoice's posting date in its accounting
 * period, that moves the line's posted cost from the account it is on to
 * `accountId` (an active Asset, Liability, Equity or Expense account that
 * is not a group), with the
 * line's dimensions, and records the new account on the line. Only a G/L
 * Account line can change, and not one charged to a project. Refused while
 * the period is Locked or Closed (the refusal names it), for an invoice dated
 * before the accounting cutover, and for a voided invoice. A void of the
 * invoice reverses the change with the posting. Needs Edit on Purchase
 * Invoices and Journal Entries.
 *
 * @param accountId - The Asset, Liability, Equity or Expense account the
 *   line's cost moves to.
 *
 * @mcp
 */
export const changePurchaseInvoiceLineAccount = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    lineId: z.string().min(1),
    accountId: z.string().min(1)
  }),
  permission: Permissions.all(
    Permissions.Invoicing.PurchaseInvoices.Edit,
    Permissions.Accounting.JournalEntries.Edit
  ),
  async run(ctx, input) {
    return run(ctx, "change-invoice-line-account", () =>
      service.changeInvoiceLineAccount(ctx, { side: "purchase", ...input })
    );
  }
});

/**
 * Adjust a purchase invoice's total for rounding.
 *
 * @remarks
 * Brings the invoice total to `targetTotal`, the amount the supplier actually
 * charged (for example a card charge a cent off the computed total), with a
 * single G/L Account line described "Rounding" on the company's default
 * Rounding Account; other lines on that account are left alone. The other
 * lines, inventory lines included, keep their prices, so receipts and
 * purchase orders are untouched. Calling again with another total replaces
 * the adjustment; a total the other lines already match removes it.
 *
 * On a posted invoice it also posts the change: one journal dated on the
 * invoice's posting date, debiting the Rounding Account and crediting the
 * invoice's Accounts Payable (the reverse for a lower total), so balances
 * and payments read the new total and a void reverses it. That needs
 * Edit on Journal Entries too, and is refused when the period is Locked
 * or Closed, for an invoice dated before the accounting cutover, and for a
 * lower total than is already paid.
 *
 * Refused for a Pending or Voided invoice, when no Rounding Account is set,
 * and when the difference is more than 100 minor units of the invoice's
 * currency (1.00 USD). Returns the rounding line's amount in the invoice's
 * currency, and on a posted invoice the journal it posted.
 *
 * @param targetTotal - The invoice total to reach, in the invoice's currency.
 *
 * @mcp
 */
export const adjustPurchaseInvoiceRounding = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    targetTotal: z.number().finite()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    return run(ctx, "adjust-purchase-invoice-rounding", () =>
      service.adjustPurchaseInvoiceRounding(ctx, input)
    );
  }
});

/**
 * Move a posted purchase invoice to another posting date.
 *
 * @remarks
 * For an invoice that posted on the wrong day: posted late, or a bill from
 * Ramp that fell back to today. Nothing is voided. One journal takes the
 * invoice's lines off the day it is on and another books them on the new
 * day, with its tax ledger rows, so the old day nets to zero. The invoice
 * keeps its number, status, due date, date issued, payments, payment
 * requests and Ramp bill.
 *
 * The date passes the checks of a post on that date
 * (`invoicing_checkPurchaseInvoicePostingDate`): not after today, on or after
 * the accounting cutover, no line that keeps today's date. Both the period
 * the invoice is in and the period it moves to must be Open. Needs Edit on
 * Journal Entries too. Refused for a Draft, Pending or Voided invoice, the
 * date the invoice is already on, an invoice that moved stock or cost or
 * charged a project, one an intercompany elimination reads, and a date after
 * the invoice was first paid. Returns `previousPostingDate` and
 * `postingDate`.
 *
 * @param invoiceId - The purchase invoice id.
 * @param postingDate - The day to move to, YYYY-MM-DD.
 *
 * @mcp
 */
export const changePurchaseInvoicePostingDate = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    postingDate: z.iso.date()
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
      id: input.invoiceId
    });
    if (refused) return refused;
    return run(ctx, "change-purchase-invoice-posting-date", () =>
      service.changePurchaseInvoicePostingDate(ctx, input)
    );
  }
});

/**
 * Read what can be done about a purchase invoice's Ramp bill link.
 *
 * @remarks
 * `canLink`: Ramp sends its bills to Carbon, the invoice is posted and it has
 * no Ramp bill, so `linkPurchaseInvoiceToRampBill` applies. `canUnlink`: its
 * link was made by hand and the Ramp sync has not accepted it yet, so
 * `unlinkPurchaseInvoiceFromRampBill` applies. Both false for an invoice of
 * another company.
 *
 * @mcp
 */
export const getPurchaseInvoiceRampBillLinkOptions = defineServiceFn({
  input: z.object({ invoiceId: z.string().min(1) }),
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, { invoiceId }) {
    return getRampBillLinkOptions(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      invoiceId
    });
  }
});

/**
 * Link a posted purchase invoice to its Ramp bill.
 *
 * @remarks
 * For an invoice entered in Carbon whose bill is also in Ramp: Carbon never
 * pairs the two by supplier and reference alone. After the link, the next
 * Ramp sync checks the bill's supplier, currency, invoice number and total
 * against the invoice, confirms the bill to Ramp without posting anything,
 * and Ramp's payment then pays the invoice; a difference is reported in Sync
 * Activity and nothing is confirmed. Starts a Ramp sync. Refused unless Ramp
 * is installed and sends its bills to Carbon, for an invoice that is not
 * posted, for an invoice that already has a Ramp bill, and for a bill already
 * linked to another invoice. Linking the same pair again changes nothing.
 * Returns the Ramp bill id as `billId`, and `linked`: whether this call made
 * the link.
 *
 * @param rampBill - The Ramp bill's id, or its URL in Ramp (`https://app.ramp.com/bill-pay/bills/<id>`).
 *
 * @mcp
 */
export const linkPurchaseInvoiceToRampBill = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    rampBill: z.string().min(1)
  }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, { invoiceId, rampBill }) {
    const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
      id: invoiceId
    });
    if (refused) return refused;
    const linked = await run(
      ctx,
      "link-ramp-bill-to-invoice",
      () =>
        linkRampBillToInvoice(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          invoiceId,
          rampBill
        }),
      422
    );
    if (isServiceError(linked)) return linked;
    // The link has committed. A repeat queues again: the first may be lost.
    await service.queueRampPaymentRequestPush(ctx);
    return linked;
  }
});

/**
 * Remove a purchase invoice's link to a Ramp bill made by hand.
 *
 * @remarks
 * Undoes a wrong `linkPurchaseInvoiceToRampBill`. Allowed only until the Ramp
 * sync accepts the pair: after that Ramp holds the bill as synced to this
 * invoice. Refused for a bill Carbon sent to Ramp and for a bill the sync
 * brought in. An invoice with no Ramp bill changes nothing. Returns
 * `unlinked`: whether this call removed a link.
 *
 * @mcp destructive
 */
export const unlinkPurchaseInvoiceFromRampBill = defineServiceFn({
  input: z.object({ invoiceId: z.string().min(1) }),
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, { invoiceId }) {
    const refused = await refuseUnlessOwned(ctx, "purchaseInvoice", {
      id: invoiceId
    });
    if (refused) return refused;
    return run(
      ctx,
      "unlink-ramp-bill-from-invoice",
      () =>
        unlinkRampBillFromInvoice(ctx.asSystem.pg, {
          companyId: ctx.company.id,
          invoiceId
        }),
      422
    );
  }
});

/**
 * Preview posting a pre-cutover purchase invoice to the GL.
 *
 * @remarks
 * What `postPurchaseInvoiceToLedger` would post for the invoice on
 * `postingDate`, one line per account and description, with debits and
 * credits. Writes nothing. Refused, with the reason, for an invoice it does
 * not apply to. When part of the invoice is value the opening balance holds
 * and no offset account is given or set as the Migration Clearing default,
 * answers `offsetAccountRequired` with no lines: preview again with one.
 *
 * @param postingDate - The journal's date, on or after the accounting cutover.
 * @param openingOffsetAccountId - The account for value the opening balance
 * already holds; the Migration Clearing account when left out.
 *
 * @mcp read
 */
export const previewPurchaseInvoiceLedgerPosting = defineServiceFn({
  input: service.purchaseInvoiceLedgerPostingInput,
  permission: Permissions.Invoicing.PurchaseInvoices.View,
  async run(ctx, input) {
    return run(ctx, "preview-purchase-invoice-ledger-posting", () =>
      service.previewPurchaseInvoiceLedgerPosting(ctx, input)
    );
  }
});

/**
 * Post a pre-cutover purchase invoice to the GL.
 *
 * @remarks
 * For an Open invoice posted before the accounting cutover whose amount
 * never reached the GL (priced after the cutover), so its payments are
 * refused for want of a payable. Posts one journal on `postingDate` (on or
 * after the cutover, in an Open period) with what Carbon's invoice posting
 * books for each line given the receipts and cost layers as they are now:
 * GR/IR cleared at receipt cost, the variance on units still on hand into
 * inventory with a write-up of their cost layers, the rest to purchase price
 * variance, a fixed asset's cost to its class's asset account, and value the
 * opening balance already holds to the offset account. It credits Accounts
 * Payable keyed to the invoice. A line with no quantity and no amount is left
 * out. The invoice itself does not change.
 *
 * Needs Edit on Journal Entries. Refused for an invoice with a payment
 * applied, one after the cutover, one the cutover recorded as settled, one
 * whose payable is already in the GL (also once what settled it before the
 * cutover is reversed), and for lines it does not handle: a tax code, a lease,
 * a project charge, outside processing, an asset received before the cutover,
 * goods on no purchase order of an item with no stock at the cutover, unless
 * the invoice brought them in, or two lines on one purchase order line.
 *
 * @param postingDate - The journal's date, on or after the accounting cutover.
 * @param openingOffsetAccountId - The account for value the opening balance
 * already holds; the Migration Clearing account when left out.
 *
 * @mcp
 */
export const postPurchaseInvoiceToLedger = defineServiceFn({
  input: service.purchaseInvoiceLedgerPostingInput,
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,
  async run(ctx, input) {
    return run(ctx, "post-purchase-invoice-to-ledger", () =>
      service.postPurchaseInvoiceToLedger(ctx, input)
    );
  }
});

/** Get the account a posted sales invoice line's revenue is on now (not the
 *  line's own account, which sales posting does not read). */
export const getSalesInvoiceLinePostedAccount = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    lineId: z.string().min(1)
  }),
  permission: Permissions.all(
    Permissions.Invoicing.SalesInvoices.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return run(ctx, "invoice-line-posted-account", () =>
      service.getInvoiceLinePostedAccount(ctx, { side: "sales", ...input })
    );
  }
});

/** Get the account a posted purchase invoice line's cost is on now. */
export const getPurchaseInvoiceLinePostedAccount = defineServiceFn({
  input: z.object({
    invoiceId: z.string().min(1),
    lineId: z.string().min(1)
  }),
  permission: Permissions.all(
    Permissions.Invoicing.PurchaseInvoices.View,
    Permissions.Accounting.JournalEntries.View
  ),
  async run(ctx, input) {
    return run(ctx, "invoice-line-posted-account", () =>
      service.getInvoiceLinePostedAccount(ctx, { side: "purchase", ...input })
    );
  }
});

// --- Payment requests -----------------------------------------------------------
// The rules live in
// @carbon/database/payment-requests (building blocks); these operations set the transaction
// boundary and turn a refusal into a `rule` error.

const paymentRequestTarget = z
  .object({
    purchaseInvoiceId: z.string().min(1).optional(),
    purchaseOrderId: z.string().min(1).optional()
  })
  .refine((t) => Boolean(t.purchaseInvoiceId) !== Boolean(t.purchaseOrderId), {
    message: "Give one purchaseInvoiceId or one purchaseOrderId"
  });

/**
 * List payment requests, by default the Planned and Ready ones still to pay.
 *
 * @remarks
 * Lists the company's payment requests with their document and supplier.
 * Without a status filter it lists Planned and Ready requests, earliest due
 * first: what is still to pay. Pages by offset.
 *
 * @mcp read
 */
export const getPaymentRequests = defineServiceFn({
  input: z.object({
    status: z.array(z.enum(paymentRequestStatusTypes)).optional(),
    supplierId: z.string().optional(),
    dueBefore: z.string().optional(),
    limit: z.number().int().min(1).max(500).default(100),
    offset: z.number().int().min(0).default(0)
  }),
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    const companyId = ctx.company.id;
    const status: (typeof paymentRequestStatusTypes)[number][] = input.status
      ?.length
      ? input.status
      : ["Planned", "Ready"];
    const supplierId = sql<string>`COALESCE(pi."supplierId", po."supplierId")`;
    let query = ctx.asSystem.pg
      .selectFrom("paymentRequest as r")
      .leftJoin("purchaseInvoice as pi", (join) =>
        join
          .onRef("pi.id", "=", "r.purchaseInvoiceId")
          .onRef("pi.companyId", "=", "r.companyId")
      )
      .leftJoin("purchaseOrder as po", (join) =>
        join
          .onRef("po.id", "=", "r.purchaseOrderId")
          .onRef("po.companyId", "=", "r.companyId")
      )
      .leftJoin("supplier as s", (join) =>
        join
          .on(sql<boolean>`s."id" = COALESCE(pi."supplierId", po."supplierId")`)
          .onRef("s.companyId", "=", "r.companyId")
      )
      .select([
        "r.id",
        "r.purchaseInvoiceId",
        "r.purchaseOrderId",
        "r.requestNumber",
        "r.status",
        "r.amount",
        "r.currencyCode",
        "r.dueDate",
        "r.description",
        "r.isAutomatic",
        "pi.invoiceId as invoiceReadableId",
        "po.purchaseOrderId as purchaseOrderReadableId",
        "s.id as supplierId",
        "s.name as supplierName"
      ])
      .where("r.companyId", "=", companyId)
      .where("r.status", "in", status);
    if (input.supplierId)
      query = query.where(supplierId, "=", input.supplierId);
    if (input.dueBefore)
      query = query.where("r.dueDate", "<=", input.dueBefore);
    // (companyId, status, dueDate) serves the filter and the order.
    const [rows, sendsToRamp] = await Promise.all([
      query
        .orderBy(sql`r."dueDate" ASC NULLS LAST`)
        .orderBy("r.id")
        .limit(input.limit + 1)
        .offset(input.offset)
        .execute(),
      paymentRequests.sendsPaymentRequestsToRamp(ctx.asSystem.pg, companyId)
    ]);
    return {
      requests: rows.slice(0, input.limit),
      hasMore: rows.length > input.limit,
      sendsToRamp
    };
  }
});

/**
 * Get the payment requests of one invoice or purchase order
 *
 * @remarks
 * Returns the requests in number order with the document's open balance,
 * the amount its open requests hold, the Planned total and the allowance a
 * new request may still use. The card and the form show these as they are.
 *
 * @mcp read
 */
export const getPaymentRequestsForDocument = defineServiceFn({
  input: paymentRequestTarget,
  permission: Permissions.Invoicing.Payments.View,
  async run(ctx, input) {
    return paymentRequests.getPaymentRequestsForDocument(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      target: service.asPaymentRequestTarget(input)
    });
  }
});

/**
 * Create a payment request
 *
 * @remarks
 * Adds a Planned or Ready request to a purchase invoice, or a deposit request
 * to a purchase order. The amount may not exceed the document's allowance
 * (`getPaymentRequestsForDocument`). A Ready request needs an amount and a
 * due date. A repeated `idempotencyKey` returns the first request.
 *
 * @mcp
 */
export const createPaymentRequest = defineServiceFn({
  input: paymentRequestValidator,
  permission: Permissions.Invoicing.Payments.Create,
  async run(ctx, input) {
    const result = await service.inPaymentRequestTx(ctx, async (db) => {
      const { request, replayed } = await paymentRequests.createPaymentRequest(
        db,
        {
          companyId: ctx.company.id,
          userId: ctx.auditUserId,
          target: service.asPaymentRequestTarget(input),
          status: input.status,
          amount: input.amount,
          dueDate: input.dueDate,
          description: input.description,
          idempotencyKey: input.idempotencyKey
        }
      );
      return { ...request, replayed };
    });
    return service.afterPaymentRequestWrite(ctx, result);
  }
});

/**
 * Update a payment request
 *
 * @remarks
 * Edits the amount, due date, description and status (Planned or Ready) of a
 * Planned or Ready request. A field left out keeps its value; null clears it.
 * Refused once Ramp holds the bill. The amount may not exceed the allowance
 * the other requests leave.
 *
 * @mcp
 */
export const updatePaymentRequest = defineServiceFn({
  input: z.object({
    id: z.string().min(1),
    amount: z.number().positive().nullable().optional(),
    dueDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    description: z.string().max(500).nullable().optional(),
    status: z.enum(["Planned", "Ready"])
  }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, { id, ...input }) {
    const result = await service.inPaymentRequestTx(ctx, (db) =>
      paymentRequests.updatePaymentRequest(db, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        requestId: id,
        ...input
      })
    );
    return service.afterPaymentRequestWrite(ctx, result);
  }
});

/**
 * Mark a payment request Ready
 *
 * @remarks
 * Planned to Ready: the request is due and goes to Ramp at the next sync.
 * Requires an amount and a due date, and the amount must still fit the
 * document's allowance.
 *
 * @mcp
 */
export const markPaymentRequestReady = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, { id }) {
    const result = await service.inPaymentRequestTx(ctx, (db) =>
      paymentRequests.markPaymentRequestReady(db, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        requestId: id
      })
    );
    return service.afterPaymentRequestWrite(ctx, result);
  }
});

/**
 * Mark a payment request Planned
 *
 * @remarks
 * Ready to Planned: only while Ramp does not hold the request's bill.
 *
 * @mcp
 */
export const markPaymentRequestPlanned = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, { id }) {
    return service.inPaymentRequestTx(ctx, (db) =>
      paymentRequests.markPaymentRequestPlanned(db, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        requestId: id
      })
    );
  }
});

/**
 * Cancel a payment request
 *
 * @remarks
 * Planned, Ready or Sent to Cancelled. When Ramp holds the request's draft bill
 * (always once Sent, and for a request changed while it was being sent)
 * `warning` says to discard it in Ramp by hand; a payment Ramp still makes on
 * it is applied all the same.
 *
 * @mcp destructive
 */
export const cancelPaymentRequest = defineServiceFn({
  input: z.object({ id: z.string().min(1) }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, { id }) {
    return service.inPaymentRequestTx(ctx, async (db) => {
      const before = await db
        .selectFrom("paymentRequest")
        .select("status")
        .where("id", "=", id)
        .where("companyId", "=", ctx.company.id)
        .executeTakeFirst();
      if (!before)
        return new NotFoundError({ message: "Payment request not found" });
      const request = await paymentRequests.transitionPaymentRequest(db, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        requestId: id,
        from: [before.status],
        to: "Cancelled"
      });
      const handedOff = await paymentRequests.isPaymentRequestHandedOff(
        db,
        ctx.company.id,
        id
      );
      return {
        ...request,
        warning: handedOff
          ? "Ramp still has this request's draft bill. Discard it in Ramp."
          : null
      };
    });
  }
});

/**
 * Link a payment to a payment request
 *
 * @remarks
 * Records that a Posted payment the user entered by hand settled the request,
 * and sets it Paid. The payment must be to the document's supplier; a deposit
 * request takes a prepayment on its own purchase order.
 *
 * @mcp
 */
export const linkPaymentRequestPayment = defineServiceFn({
  input: z.object({ id: z.string().min(1), paymentId: z.string().min(1) }),
  permission: Permissions.Invoicing.Payments.Edit,
  async run(ctx, { id, paymentId }) {
    return service.inPaymentRequestTx(ctx, async (db) => {
      const request = await paymentRequests.settlePaymentRequest(db, {
        companyId: ctx.company.id,
        userId: ctx.auditUserId,
        requestId: id,
        paymentId
      });
      return { id, paymentId, alreadyLinked: request === null };
    });
  }
});

/**
 * Preview or commit a pre-cutover batch of open accounts receivable documents.
 *
 * @remarks
 * Pre-cutover bulk loader (`accountingCutoverDate IS NULL`, 1 to 200 rows per
 * batch, up to 1 MiB) creating posted open AR invoices (each with a newly
 * minted `opportunityId`), credit/debit memos, unapplied customer payments,
 * customer deposits, and optional dated pre-cutover partial settlements.
 * Preview and commit require Sales Invoices Edit. Cash and partial settlements
 * also require Payments Edit. Both memo directions require Credit Memos Edit.
 *
 * Set `dryRun: true` for a side-effect-free preview returning row dispositions,
 * projected base totals, and an HMAC `confirmationToken`. Set `dryRun: false`
 * to commit atomically under the company settings lock and migration advisory
 * lock with outbound sync suppression (`withMigrationSyncSuppression`) and
 * idempotent `externalIntegrationMapping` (`entityType = "openReceivable"`).
 * Identical replays return `status: "unchanged"` with zero duplicate rows.
 * Refused with `AlreadyActivated` once accounting cutover is active.
 *
 * @param sourceSystem - Source ERP slug (letters, digits, `.`, `_`, `-`).
 * @param sourceCompanyId - Source ERP company id preserved verbatim as text.
 * @param snapshotId - Frozen source snapshot identifier.
 * @param batchId - Optional batch identifier for checkpoint correlation.
 * @param sourceRevision - Optional batch-level source revision (defaults to `"1"`).
 * @param extractedAt - Optional ISO extraction timestamp from the source snapshot.
 * @param cutoverDate - Optional planned cutover date (YYYY-MM-DD); every row date must precede it.
 * @param dryRun - True for side-effect-free preview; false for atomic commit.
 * @param confirmationToken - Optional HMAC preview token verified under lock.
 * @param rows - 1 to 200 open receivable document rows.
 *
 * @mcp
 */
export const importOpenReceivables = defineServiceFn({
  input: importOpenReceivablesValidator,
  permission: Permissions.Invoicing.SalesInvoices.Edit,

  async run(ctx, input) {
    return service.stageOpenReceivablesBatch(ctx, input);
  }
});

/**
 * Preview or commit a pre-cutover batch of open accounts payable documents.
 *
 * @remarks
 * Pre-cutover bulk loader (`accountingCutoverDate IS NULL`, 1 to 200 rows per
 * batch, up to 1 MiB) creating posted open AP invoices, credit/debit memos,
 * unapplied supplier payments, supplier prepayments, and optional dated
 * pre-cutover partial settlements.
 * Preview and commit require Purchase Invoices Edit. Cash and partial settlements
 * also require Payments Edit. Both memo directions require Supplier Credits Edit.
 *
 * Set `dryRun: true` for a side-effect-free preview returning row dispositions,
 * projected base totals, and an HMAC `confirmationToken`. Set `dryRun: false`
 * to commit atomically under the company settings lock and migration advisory
 * lock with outbound sync suppression (`withMigrationSyncSuppression`) and
 * idempotent `externalIntegrationMapping` (`entityType = "openPayable"`).
 * Identical replays return `status: "unchanged"` with zero duplicate rows.
 * Refused with `AlreadyActivated` once accounting cutover is active.
 *
 * @param sourceSystem - Source ERP slug (letters, digits, `.`, `_`, `-`).
 * @param sourceCompanyId - Source ERP company id preserved verbatim as text.
 * @param snapshotId - Frozen source snapshot identifier.
 * @param batchId - Optional batch identifier for checkpoint correlation.
 * @param sourceRevision - Optional batch-level source revision (defaults to `"1"`).
 * @param extractedAt - Optional ISO extraction timestamp from the source snapshot.
 * @param cutoverDate - Optional planned cutover date (YYYY-MM-DD); every row date must precede it.
 * @param dryRun - True for side-effect-free preview; false for atomic commit.
 * @param confirmationToken - Optional HMAC preview token verified under lock.
 * @param rows - 1 to 200 open payable document rows.
 *
 * @mcp
 */
export const importOpenPayables = defineServiceFn({
  input: importOpenPayablesValidator,
  permission: Permissions.Invoicing.PurchaseInvoices.Edit,

  async run(ctx, input) {
    return service.stageOpenPayablesBatch(ctx, input);
  }
});
