// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { getCarbonServiceRole } from "@carbon/auth/client.server";
import type { Database } from "@carbon/database";
import { classify } from "@carbon/database/database-error";
import {
  isReminderItemStatus,
  NotificationEmail,
  type ReminderItemStatus,
  WeeklyReminderEmail
} from "@carbon/documents/email";
import { ERP_URL } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import {
  type NotificationDetail,
  NotificationEvent,
  type RecurringInvoicingDocumentType
} from "@carbon/notifications";
import { NonRetriableError } from "inngest";

const logger = getLogger("jobs", "notify");

type ApprovalDocumentType = Database["public"]["Enums"]["approvalDocumentType"];
/** The approvable document of an Approval* event, or what a Recurring
 *  invoicing notification lists. */
type NotificationDocumentType =
  | ApprovalDocumentType
  | RecurringInvoicingDocumentType;

/**
 * The ERP's /api/link route resolves event + documentId to the right page
 * (switching the user's active company first) — route shapes never leak here.
 */
export function buildNotificationLink(
  event: NotificationEvent,
  documentId: string,
  companyId: string,
  documentType?: NotificationDocumentType
): string {
  const params = new URLSearchParams({ event, documentId, companyId });
  if (documentType) params.set("documentType", documentType);
  return `${ERP_URL}/api/link?${params.toString()}`;
}

/**
 * Routed through /api/link so the company-switch flow runs before landing on
 * the settings page.
 */
export function buildNotificationSettingsLink(companyId: string): string {
  const params = new URLSearchParams({
    page: "notification-settings",
    companyId
  });
  return `${ERP_URL}/api/link?${params.toString()}`;
}

/**
 * One document inside a digest-shaped notification. documentId + description
 * drive the in-app child rows; the rest renders in the digest email.
 */
export type DigestItem = {
  documentId: string;
  // Full sentence for the in-app child row.
  description: string;
  title: string;
  status?: ReminderItemStatus;
  detail?: string;
  url?: string;
  // Recurrence period ("2026", "Q3-2026") — scopes delivery tracking so the
  // cap resets each period. Absent for one-shot documents (frequency "Once").
  period?: string;
};

export type NotificationContent = {
  // Full sentence ("Job J00105 assigned to you") — subject / in-app / Slack.
  description: string;
  // Bare record id ("J00105") rendered prominently in the email body.
  // Undefined for events with no clean readable id (the description names
  // them instead).
  reference?: string;
  details: NotificationDetail[];
  // Present when the notification covers multiple documents: email renders a
  // digest template, in-app writes an expandable Digest parent + child rows.
  digest?: {
    items: DigestItem[];
  };
};

/**
 * Format an ISO date column for a detail row ("Aug 14, 2026"). Returns null for
 * missing/invalid values so the row is dropped rather than shown blank.
 */
export function formatDetailDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  // Date-only columns parse as UTC midnight; format in UTC so the rendered
  // date never shifts a day based on the server's local timezone.
  return date.toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric"
  });
}

/** Format a monetary amount for a detail row using the document's currency. */
export function formatDetailAmount(
  amount: number | null | undefined,
  currencyCode: string | null | undefined
): string | null {
  if (amount === null || amount === undefined) return null;
  try {
    return new Intl.NumberFormat("en-US", {
      currency: currencyCode || "USD",
      style: "currency"
    }).format(amount);
  } catch {
    return amount.toLocaleString("en-US", { minimumFractionDigits: 2 });
  }
}

/**
 * Build a details array, dropping any row whose value is missing/empty so the
 * email/slack/in-app never render a label with a blank value.
 */
export function buildDetails(
  rows: Array<{ label: string; value: string | null | undefined }>
): NotificationDetail[] {
  const details: NotificationDetail[] = [];
  for (const row of rows) {
    if (row.value) details.push({ label: row.label, value: row.value });
  }
  return details;
}

// Per-event description + detail rows, shared by email, Slack, and in-app.
// EventContentOptions carries the digest document set and the recipient needed
// to resolve per-document state.
type EventContentOptions = {
  companyId: string;
  // Which approvable document an Approval* event is about.
  documentType?: NotificationDocumentType;
  documentIds?: string[];
  userId?: string;
  // Workflow-authored text, carried on the payload instead of read from a document.
  title?: string;
  body?: string;
};

// PGRST116: `.single()` matched no row — the document was deleted, or the id
// does not belong to this company. Retrying cannot change either, so fail the
// notify step for good instead of burning every Inngest retry on it. Any other
// error (network, timeout) is returned unchanged and retried as before.
function documentLookupError(error: { code?: string; message: string }) {
  if (classify(error)?.kind === "notFound") {
    return new NonRetriableError(
      `Notification document not found in this company: ${error.message}`,
      { cause: error }
    );
  }
  return error;
}

function changeNoticeStageDescription(
  type: NotificationEvent,
  readableId: string
): string {
  switch (type) {
    case NotificationEvent.ChangeNoticeStarted:
      return `Change notice ${readableId} has started`;
    case NotificationEvent.ChangeNoticeImplementation:
      return `Change notice ${readableId} has moved to implementation`;
    default:
      return `Change notice ${readableId} is complete`;
  }
}

async function buildEventContent(
  client: ReturnType<typeof getCarbonServiceRole>,
  type: NotificationEvent,
  documentId: string,
  opts: EventContentOptions
): Promise<NotificationContent | null> {
  switch (type) {
    case NotificationEvent.SalesRfqReady:
    case NotificationEvent.SalesRfqAssignment: {
      const salesRfq = await client
        .from("salesRfq")
        .select("*, customer(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (salesRfq.error) {
        logger.error("Failed to get salesRfq", { error: salesRfq.error });
        throw documentLookupError(salesRfq.error);
      }

      const baseDetails = [
        { label: "Customer", value: salesRfq.data?.customer?.name },
        { label: "Customer ref", value: salesRfq.data?.customerReference },
        {
          label: "Expires",
          value: formatDetailDate(salesRfq.data?.expirationDate)
        }
      ];

      if (type === NotificationEvent.SalesRfqReady) {
        // No Status row — the notification already says it's ready for quote.
        return {
          description: `RFQ ${salesRfq?.data?.rfqId} is ready for quote`,
          reference: salesRfq?.data?.rfqId ?? undefined,
          details: buildDetails(baseDetails)
        };
      } else if (type === NotificationEvent.SalesRfqAssignment) {
        return {
          description: `RFQ ${salesRfq?.data?.rfqId} assigned to you`,
          reference: salesRfq?.data?.rfqId ?? undefined,
          details: buildDetails([
            ...baseDetails,
            { label: "Status", value: salesRfq.data?.status }
          ])
        };
      }
      return null;
    }

    case NotificationEvent.QuoteAssignment: {
      const quote = await client
        .from("quote")
        .select("*, customer(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();
      if (quote.error) {
        logger.error("Failed to get quote", { error: quote.error });
        throw documentLookupError(quote.error);
      }
      return {
        description: `Quote ${quote?.data?.quoteId} assigned to you`,
        reference: quote?.data?.quoteId ?? undefined,
        details: buildDetails([
          { label: "Customer", value: quote.data?.customer?.name },
          { label: "Customer ref", value: quote.data?.customerReference },
          {
            label: "Expires",
            value: formatDetailDate(quote.data?.expirationDate)
          },
          { label: "Status", value: quote.data?.status }
        ])
      };
    }

    case NotificationEvent.QuoteExpired: {
      const expiredQuote = await client
        .from("quote")
        .select("*, customer(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();
      if (expiredQuote.error) {
        logger.error("Failed to get quote", { error: expiredQuote.error });
        throw documentLookupError(expiredQuote.error);
      }
      return {
        description: `Quote ${expiredQuote?.data?.quoteId} has expired`,
        reference: expiredQuote?.data?.quoteId ?? undefined,
        details: buildDetails([
          { label: "Customer", value: expiredQuote.data?.customer?.name },
          {
            label: "Customer ref",
            value: expiredQuote.data?.customerReference
          },
          {
            label: "Expired",
            value: formatDetailDate(expiredQuote.data?.expirationDate)
          }
        ])
      };
    }

    case NotificationEvent.SalesOrderAssignment: {
      const salesOrder = await client
        .from("salesOrder")
        .select("*, customer(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (salesOrder.error) {
        logger.error("Failed to get salesOrder", { error: salesOrder.error });
        throw documentLookupError(salesOrder.error);
      }

      return {
        description: `Sales Order ${salesOrder?.data?.salesOrderId} assigned to you`,
        reference: salesOrder?.data?.salesOrderId ?? undefined,
        details: buildDetails([
          { label: "Customer", value: salesOrder.data?.customer?.name },
          {
            label: "Customer ref",
            value: salesOrder.data?.customerReference
          },
          {
            label: "Order date",
            value: formatDetailDate(salesOrder.data?.orderDate)
          },
          { label: "Status", value: salesOrder.data?.status }
        ])
      };
    }

    case NotificationEvent.MaintenanceDispatchCreated: {
      const maintenanceDispatchCreated = await client
        .from("maintenanceDispatch")
        .select("*, workCenter(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (maintenanceDispatchCreated.error) {
        logger.error("Failed to get maintenanceDispatchCreated", {
          error: maintenanceDispatchCreated.error
        });
        throw documentLookupError(maintenanceDispatchCreated.error);
      }

      return {
        description: `New maintenance dispatch ${maintenanceDispatchCreated?.data?.maintenanceDispatchId} created`,
        reference:
          maintenanceDispatchCreated?.data?.maintenanceDispatchId ?? undefined,
        details: buildDetails([
          {
            label: "Work center",
            value: maintenanceDispatchCreated.data?.workCenter?.name
          },
          {
            label: "Priority",
            value: maintenanceDispatchCreated.data?.priority
          },
          {
            label: "Severity",
            value: maintenanceDispatchCreated.data?.severity
          },
          { label: "Status", value: maintenanceDispatchCreated.data?.status }
        ])
      };
    }

    case NotificationEvent.MaintenanceDispatchAssignment: {
      const maintenanceDispatch = await client
        .from("maintenanceDispatch")
        .select("*, workCenter(id, name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (maintenanceDispatch.error) {
        logger.error("Failed to get maintenanceDispatch", {
          error: maintenanceDispatch.error
        });
        throw documentLookupError(maintenanceDispatch.error);
      }

      const workCenterName =
        maintenanceDispatch.data?.workCenter?.name ?? "Unknown";
      const dispatchId =
        maintenanceDispatch.data?.maintenanceDispatchId ?? documentId;
      return {
        description: `Maintenance dispatch ${dispatchId} for ${workCenterName} assigned to you`,
        reference: dispatchId,
        details: buildDetails([
          { label: "Priority", value: maintenanceDispatch.data?.priority },
          { label: "Severity", value: maintenanceDispatch.data?.severity },
          { label: "Status", value: maintenanceDispatch.data?.status }
        ])
      };
    }

    case NotificationEvent.NonConformanceAssignment: {
      const nonConformance = await client
        .from("nonConformance")
        .select("*, location(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (nonConformance.error) {
        logger.error("Failed to get nonConformance", {
          error: nonConformance.error
        });
        throw documentLookupError(nonConformance.error);
      }

      return {
        description: `Issue ${nonConformance?.data?.nonConformanceId} assigned to you`,
        reference: nonConformance?.data?.nonConformanceId ?? undefined,
        details: buildDetails([
          { label: "Priority", value: nonConformance.data?.priority },
          { label: "Status", value: nonConformance.data?.status },
          {
            label: "Due",
            value: formatDetailDate(nonConformance.data?.dueDate)
          },
          { label: "Location", value: nonConformance.data?.location?.name }
        ])
      };
    }

    case NotificationEvent.JobAssignment: {
      const job = await client
        .from("job")
        .select(
          "*, customer!job_customerId_fkey(name), item!job_itemId_fkey(readableId, name)"
        )
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (job.error) {
        logger.error("Failed to get job", { error: job.error });
        throw documentLookupError(job.error);
      }

      return {
        description: `Job ${job?.data?.jobId} assigned to you`,
        reference: job?.data?.jobId ?? undefined,
        details: buildDetails([
          {
            label: "Part",
            value: job.data?.item?.readableId ?? job.data?.item?.name
          },
          { label: "Quantity", value: job.data?.quantity?.toString() },
          { label: "Due", value: formatDetailDate(job.data?.dueDate) },
          { label: "Customer", value: job.data?.customer?.name }
        ])
      };
    }

    case NotificationEvent.JobCompleted: {
      const completedJob = await client
        .from("job")
        .select(
          "*, customer!job_customerId_fkey(name), item!job_itemId_fkey(readableId, name)"
        )
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (completedJob.error) {
        logger.error("Failed to get job", { error: completedJob.error });
        throw documentLookupError(completedJob.error);
      }

      return {
        description: `Job ${completedJob?.data?.jobId} is complete!`,
        reference: completedJob?.data?.jobId ?? undefined,
        details: buildDetails([
          {
            label: "Part",
            value:
              completedJob.data?.item?.readableId ??
              completedJob.data?.item?.name
          },
          {
            label: "Completed",
            value: completedJob.data?.quantityComplete?.toString()
          },
          { label: "Customer", value: completedJob.data?.customer?.name }
        ])
      };
    }

    case NotificationEvent.JobsProjectedLate: {
      // One digest covering the recipient's jobs that a regen flipped to
      // projected-late (payload.documentIds = the job ids). The reason that
      // triggered the regen is carried on the payload body.
      const ids = opts?.documentIds?.length ? opts.documentIds : [documentId];
      const jobs = await client
        .from("job")
        .select("id, jobId, dueDate, projectedCompletionAt")
        .in("id", ids)
        .eq("companyId", opts.companyId);
      if (jobs.error) {
        logger.error("Failed to get jobs", { error: jobs.error });
        throw documentLookupError(jobs.error);
      }
      const rows = jobs.data ?? [];
      if (rows.length === 0) return null;

      const n = rows.length;
      const readable = rows.map((r) => r.jobId).filter(Boolean) as string[];
      const CAP = 10;
      const shown = readable.slice(0, CAP).join(", ");
      const overflow = readable.length - CAP;
      const list = overflow > 0 ? `${shown}, +${overflow} more` : shown;

      return {
        description: `${n} job${n === 1 ? "" : "s"} newly projected late`,
        details: buildDetails([
          { label: "Jobs", value: list },
          { label: "Reason", value: opts?.body }
        ])
      };
    }

    case NotificationEvent.JobOperationAssignment:
    case NotificationEvent.JobOperationMessage: {
      const [, operationId] = documentId.split(":");
      const jobOperation = await client
        .from("jobOperation")
        .select("*, job(id, jobId), workCenter(name)")
        .eq("id", operationId!)
        .eq("companyId", opts.companyId)
        .single();

      if (jobOperation.error) {
        logger.error("Failed to get jobOperation", {
          error: jobOperation.error
        });
        throw documentLookupError(jobOperation.error);
      }

      const details = buildDetails([
        { label: "Work center", value: jobOperation.data?.workCenter?.name },
        { label: "Due", value: formatDetailDate(jobOperation.data?.dueDate) },
        { label: "Status", value: jobOperation.data?.status }
      ]);

      if (type === NotificationEvent.JobOperationAssignment) {
        return {
          description: `New job operation assigned to you on ${jobOperation?.data?.job?.jobId}`,
          reference: jobOperation?.data?.job?.jobId ?? undefined,
          details
        };
      } else if (type === NotificationEvent.JobOperationMessage) {
        return {
          description: `New message on ${jobOperation?.data?.job?.jobId} operation: ${jobOperation?.data?.description}`,
          reference: jobOperation?.data?.job?.jobId ?? undefined,
          details: buildDetails([
            { label: "Message", value: opts.body },
            ...details
          ])
        };
      }
      return null;
    }

    case NotificationEvent.ProcedureAssignment: {
      const procedure = await client
        .from("procedure")
        .select("name, version, status, process(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (procedure.error) {
        logger.error("Failed to get procedure", { error: procedure.error });
        throw documentLookupError(procedure.error);
      }

      return {
        description: `Procedure ${procedure?.data?.name} version ${procedure?.data?.version} assigned to you`,
        reference: procedure.data?.name ?? undefined,
        details: buildDetails([
          {
            label: "Version",
            value:
              procedure.data?.version != null
                ? `v${procedure.data.version}`
                : null
          },
          { label: "Status", value: procedure.data?.status },
          { label: "Process", value: procedure.data?.process?.name }
        ])
      };
    }

    case NotificationEvent.DigitalQuoteResponse: {
      const digitalQuote = await client
        .from("quote")
        .select("*, customer(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (digitalQuote.error) {
        logger.error("Failed to get digital quote", {
          error: digitalQuote.error
        });
        throw documentLookupError(digitalQuote.error);
      }

      // The email body renders the reference (quote id), so the outcome must
      // be a detail row — otherwise accepted vs rejected is only visible in
      // the subject line.
      const response = digitalQuote.data.digitalQuoteAcceptedBy
        ? `Completed by ${digitalQuote.data.digitalQuoteAcceptedBy}`
        : digitalQuote.data.digitalQuoteRejectedBy
          ? `Rejected by ${digitalQuote.data.digitalQuoteRejectedBy}`
          : "Accepted";

      const details = buildDetails([
        { label: "Response", value: response },
        { label: "Customer", value: digitalQuote.data?.customer?.name },
        {
          label: "Customer ref",
          value: digitalQuote.data?.customerReference
        },
        {
          label: "Expires",
          value: formatDetailDate(digitalQuote.data?.expirationDate)
        },
        { label: "Status", value: digitalQuote.data?.status }
      ]);
      const reference = digitalQuote?.data?.quoteId ?? undefined;

      if (digitalQuote.data.digitalQuoteAcceptedBy) {
        return {
          description: `Digital Quote ${digitalQuote?.data?.quoteId} was completed by ${digitalQuote.data.digitalQuoteAcceptedBy}`,
          reference,
          details
        };
      }

      if (digitalQuote.data.digitalQuoteRejectedBy) {
        return {
          description: `Digital Quote ${digitalQuote?.data?.quoteId} was rejected by ${digitalQuote.data.digitalQuoteRejectedBy}`,
          reference,
          details
        };
      }

      return {
        description: `Digital Quote ${digitalQuote?.data?.quoteId} was accepted`,
        reference,
        details
      };
    }

    case NotificationEvent.GaugeCalibrationExpired: {
      // documentId is a `gauge` row id (see scheduled/cleanup.ts), NOT a
      // gaugeCalibrationRecord id — query the gauge for its readable id and
      // calibration dates.
      const gauge = await client
        .from("gauge")
        .select(
          "gaugeId, description, gaugeCalibrationStatus, lastCalibrationDate, nextCalibrationDate"
        )
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (gauge.error) {
        logger.error("Failed to get gauge", { error: gauge.error });
        throw documentLookupError(gauge.error);
      }

      return {
        description: `Gauge ${gauge.data?.gaugeId} is out of calibration`,
        reference: gauge.data?.gaugeId ?? undefined,
        details: buildDetails([
          { label: "Description", value: gauge.data?.description },
          {
            label: "Last calibrated",
            value: formatDetailDate(gauge.data?.lastCalibrationDate)
          },
          {
            label: "Due",
            value: formatDetailDate(gauge.data?.nextCalibrationDate)
          },
          { label: "Status", value: gauge.data?.gaugeCalibrationStatus }
        ])
      };
    }

    case NotificationEvent.SalesRuleViolation: {
      // Compound documentId (same pattern as JobOperation*):
      // "<quote|salesOrder|salesInvoice>:<documentId>:<blocked|acknowledged>"
      const [docType, docId, outcome] = documentId.split(":");
      if (!docId) return null;
      // Service-role lookups below — scope by companyId so a stale or
      // mangled compound id can never surface another company's document.
      const { companyId } = opts;

      const phrase =
        outcome === "blocked"
          ? "blocked by sales rules"
          : "flagged by sales rules and acknowledged";
      const outcomeLabel = outcome === "blocked" ? "Blocked" : "Acknowledged";

      if (docType === "salesInvoice") {
        // salesInvoice has two FKs to customer (customerId and
        // invoiceCustomerId), so the embed must name the one it means.
        const salesInvoice = await client
          .from("salesInvoice")
          .select("invoiceId, customer!salesInvoice_customerId_fkey(name)")
          .eq("id", docId)
          .eq("companyId", companyId)
          .single();

        if (salesInvoice.error) {
          logger.error("Failed to get salesInvoice", {
            error: salesInvoice.error
          });
          throw documentLookupError(salesInvoice.error);
        }

        return {
          description: `A line on Sales Invoice ${salesInvoice.data?.invoiceId} was ${phrase}`,
          reference: salesInvoice.data?.invoiceId ?? undefined,
          details: buildDetails([
            { label: "Customer", value: salesInvoice.data?.customer?.name },
            { label: "Outcome", value: outcomeLabel }
          ])
        };
      }

      if (docType === "salesOrder") {
        const salesOrder = await client
          .from("salesOrder")
          .select("salesOrderId, customer(name)")
          .eq("id", docId)
          .eq("companyId", companyId)
          .single();

        if (salesOrder.error) {
          logger.error("Failed to get salesOrder", { error: salesOrder.error });
          throw documentLookupError(salesOrder.error);
        }

        return {
          description: `A line on Sales Order ${salesOrder.data?.salesOrderId} was ${phrase}`,
          reference: salesOrder.data?.salesOrderId ?? undefined,
          details: buildDetails([
            { label: "Customer", value: salesOrder.data?.customer?.name },
            { label: "Outcome", value: outcomeLabel }
          ])
        };
      }

      const quote = await client
        .from("quote")
        .select("quoteId, customer(name)")
        .eq("id", docId)
        .eq("companyId", companyId)
        .single();

      if (quote.error) {
        logger.error("Failed to get quote", { error: quote.error });
        throw documentLookupError(quote.error);
      }

      return {
        description: `A line on Quote ${quote.data?.quoteId} was ${phrase}`,
        reference: quote.data?.quoteId ?? undefined,
        details: buildDetails([
          { label: "Customer", value: quote.data?.customer?.name },
          { label: "Outcome", value: outcomeLabel }
        ])
      };
    }

    case NotificationEvent.StockTransferAssignment: {
      const stockTransfer = await client
        .from("stockTransfer")
        .select("*, location(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (stockTransfer.error) {
        logger.error("Failed to get stockTransfer", {
          error: stockTransfer.error
        });
        throw documentLookupError(stockTransfer.error);
      }

      // Number of line items to move — the header only has one location, so the
      // count is the most useful "how big is this transfer" signal.
      const { count: lineCount } = await client
        .from("stockTransferLine")
        .select("id", { count: "exact", head: true })
        .eq("stockTransferId", documentId)
        .eq("companyId", opts.companyId);

      return {
        description: `Stock Transfer ${stockTransfer?.data?.stockTransferId} assigned to you`,
        reference: stockTransfer?.data?.stockTransferId ?? undefined,
        details: buildDetails([
          { label: "Location", value: stockTransfer.data?.location?.name },
          {
            label: "Items",
            value: lineCount != null ? String(lineCount) : null
          },
          { label: "Status", value: stockTransfer.data?.status }
        ])
      };
    }

    case NotificationEvent.PickingListAssignment: {
      const pickingList = await client
        .from("pickingList")
        .select("*, location(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (pickingList.error) {
        logger.error("Failed to get pickingList", { error: pickingList.error });
        throw documentLookupError(pickingList.error);
      }

      return {
        description: `Picking List ${pickingList?.data?.pickingListId} assigned to you`,
        reference: pickingList?.data?.pickingListId ?? undefined,
        details: buildDetails([
          { label: "Location", value: pickingList.data?.location?.name },
          { label: "Due", value: formatDetailDate(pickingList.data?.dueDate) },
          { label: "Status", value: pickingList.data?.status }
        ])
      };
    }

    case NotificationEvent.TrainingAssignment: {
      const trainingAssignment = await client
        .from("trainingAssignment")
        .select("*, training(id, name, type, frequency, estimatedDuration)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (trainingAssignment.error) {
        logger.error("Failed to get trainingAssignment", {
          error: trainingAssignment.error
        });
        throw documentLookupError(trainingAssignment.error);
      }

      // Assigned-to-you training (vs ResourceTrainingAssignment, which
      // announces a newly available one).
      const trainingName = trainingAssignment?.data?.training?.name;
      return {
        description: `Training "${trainingName}" assigned to you`,
        reference: trainingName ?? undefined,
        details: buildDetails([
          { label: "Type", value: trainingAssignment.data?.training?.type },
          {
            label: "Frequency",
            value: trainingAssignment.data?.training?.frequency
          },
          {
            label: "Duration",
            value: trainingAssignment.data?.training?.estimatedDuration
          }
        ])
      };
    }

    case NotificationEvent.TrainingReminder: {
      // One digest-shaped notification covering all of the recipient's
      // outstanding trainings (payload.documentIds).
      const ids = opts?.documentIds?.length ? opts.documentIds : [documentId];

      const assignments = await client
        .from("trainingAssignment")
        .select("id, training(id, name, type, frequency, estimatedDuration)")
        .in("id", ids)
        .eq("companyId", opts.companyId);

      if (assignments.error) {
        logger.error("Failed to get trainingAssignments", {
          error: assignments.error
        });
        throw documentLookupError(assignments.error);
      }
      const rows = assignments.data ?? [];
      if (rows.length === 0) return null;

      // Status from the same RPC the weekly job uses; a missing row (e.g.
      // completed in flight) renders without a status label.
      const statusByAssignment = new Map<string, ReminderItemStatus>();
      const periodByAssignment = new Map<string, string>();
      if (opts?.userId) {
        // p_employee_id (migration 20260702205625) scopes the RPC to this
        // recipient; drop the cast once db:migrate regenerates the DB types.
        const rpcArgs = {
          p_company_id: opts.companyId,
          p_employee_id: opts.userId
        } as unknown as { p_company_id: string };
        const status = await client.rpc(
          "get_training_assignment_status",
          rpcArgs
        );
        if (status.error) {
          logger.error("Failed to get training assignment status", {
            error: status.error
          });
        } else {
          for (const row of status.data ?? []) {
            if (row.employeeId !== opts.userId) continue;
            if (!ids.includes(row.trainingAssignmentId)) continue;
            if (row.currentPeriod) {
              periodByAssignment.set(
                row.trainingAssignmentId,
                row.currentPeriod
              );
            }
            if (!isReminderItemStatus(row.status)) continue;
            // Overdue always wins; Pending only fills an empty slot.
            if (
              row.status === "Overdue" ||
              !statusByAssignment.has(row.trainingAssignmentId)
            ) {
              statusByAssignment.set(row.trainingAssignmentId, row.status);
            }
          }
        }
      }

      const items: DigestItem[] = rows.map((assignment) => {
        const title = assignment.training?.name ?? "Training";
        return {
          description: `Training "${title}" is still outstanding`,
          detail: [
            assignment.training?.type,
            assignment.training?.frequency,
            assignment.training?.estimatedDuration
          ]
            .filter(Boolean)
            .join(" · "),
          documentId: assignment.id,
          period: periodByAssignment.get(assignment.id),
          status: statusByAssignment.get(assignment.id),
          title,
          url: buildNotificationLink(
            NotificationEvent.TrainingReminder,
            assignment.id,
            opts.companyId
          )
        };
      });

      const count = items.length;
      return {
        description: `You have ${count} outstanding training${
          count === 1 ? "" : "s"
        }`,
        details: buildDetails(
          items.map((item) => ({
            label: item.title,
            value: item.status ?? "Outstanding"
          }))
        ),
        digest: { items }
      };
    }

    case NotificationEvent.ResourceTrainingAssignment: {
      const training = await client
        .from("training")
        .select("name, type, status, version")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (training.error) {
        logger.error("Failed to get training", { error: training.error });
        throw documentLookupError(training.error);
      }

      // A newly available training (vs TrainingAssignment, which is a training
      // assigned to a specific person/group to complete).
      return {
        description: `New training available: "${training?.data?.name}"`,
        reference: training.data?.name ?? undefined,
        details: buildDetails([
          { label: "Type", value: training.data?.type },
          { label: "Status", value: training.data?.status },
          {
            label: "Version",
            value:
              training.data?.version != null
                ? `v${training.data.version}`
                : null
          }
        ])
      };
    }

    case NotificationEvent.PurchaseOrderAssignment: {
      const purchaseOrder = await client
        .from("purchaseOrder")
        .select("*, supplier(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (purchaseOrder.error) {
        logger.error("Failed to get purchaseOrder", {
          error: purchaseOrder.error
        });
        throw documentLookupError(purchaseOrder.error);
      }

      return {
        description: `Purchase Order ${purchaseOrder?.data?.purchaseOrderId} assigned to you`,
        reference: purchaseOrder?.data?.purchaseOrderId ?? undefined,
        details: buildDetails([
          { label: "Supplier", value: purchaseOrder.data?.supplier?.name },
          {
            label: "Supplier ref",
            value: purchaseOrder.data?.supplierReference
          },
          {
            label: "Order date",
            value: formatDetailDate(purchaseOrder.data?.orderDate)
          },
          { label: "Status", value: purchaseOrder.data?.status }
        ])
      };
    }

    case NotificationEvent.PurchaseInvoiceAssignment: {
      const purchaseInvoice = await client
        .from("purchaseInvoice")
        .select("*, supplier!purchaseInvoice_supplierId_fkey(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (purchaseInvoice.error) {
        logger.error("Failed to get purchaseInvoice", {
          error: purchaseInvoice.error
        });
        throw documentLookupError(purchaseInvoice.error);
      }

      return {
        description: `Purchase Invoice ${purchaseInvoice?.data?.invoiceId} assigned to you`,
        reference: purchaseInvoice?.data?.invoiceId ?? undefined,
        details: buildDetails([
          { label: "Supplier", value: purchaseInvoice.data?.supplier?.name },
          {
            label: "Amount",
            value: formatDetailAmount(
              purchaseInvoice.data?.totalAmount,
              purchaseInvoice.data?.currencyCode
            )
          },
          { label: "Status", value: purchaseInvoice.data?.status }
        ])
      };
    }

    case NotificationEvent.SuggestionResponse: {
      const suggestion = await client
        .from("suggestion")
        .select("*, user(id, fullName)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (suggestion.error) {
        logger.error("Failed to get suggestion", { error: suggestion.error });
        throw documentLookupError(suggestion.error);
      }

      const submittedBy = suggestion.data.user?.fullName || "Anonymous";
      return {
        description: `New suggestion submitted by ${submittedBy}`,
        details: buildDetails([
          { label: "Suggestion", value: suggestion.data?.suggestion },
          { label: "Page", value: suggestion.data?.path }
        ])
      };
    }

    case NotificationEvent.RiskAssignment: {
      const risk = await client
        .from("riskRegister")
        .select("title, type, source, status, severity, likelihood")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (risk.error) {
        logger.error("Failed to get risk", { error: risk.error });
        throw documentLookupError(risk.error);
      }

      return {
        description: `Risk "${risk?.data?.title}" assigned to you`,
        reference: risk.data?.title ?? undefined,
        details: buildDetails([
          { label: "Type", value: risk.data?.type },
          { label: "Source", value: risk.data?.source },
          {
            label: "Severity",
            value:
              risk.data?.severity != null ? `${risk.data.severity} / 5` : null
          },
          {
            label: "Likelihood",
            value:
              risk.data?.likelihood != null
                ? `${risk.data.likelihood} / 5`
                : null
          },
          { label: "Status", value: risk.data?.status }
        ])
      };
    }

    case NotificationEvent.PurchasingRfqAssignment: {
      const purchasingRfq = await client
        .from("purchasingRfq")
        .select("*")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (purchasingRfq.error) {
        logger.error("Failed to get purchasing RFQ", {
          error: purchasingRfq.error
        });
        throw documentLookupError(purchasingRfq.error);
      }

      return {
        description: `Purchasing RFQ ${purchasingRfq?.data?.rfqId} assigned to you`,
        reference: purchasingRfq?.data?.rfqId ?? undefined,
        details: buildDetails([
          {
            label: "RFQ date",
            value: formatDetailDate(purchasingRfq.data?.rfqDate)
          },
          {
            label: "Expires",
            value: formatDetailDate(purchasingRfq.data?.expirationDate)
          },
          { label: "Status", value: purchasingRfq.data?.status }
        ])
      };
    }

    case NotificationEvent.SupplierQuoteAssignment: {
      const supplierQuoteAssignment = await client
        .from("supplierQuote")
        .select("*, supplier(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (supplierQuoteAssignment.error) {
        logger.error("Failed to get supplier quote", {
          error: supplierQuoteAssignment.error
        });
        throw documentLookupError(supplierQuoteAssignment.error);
      }

      return {
        description: `Supplier Quote ${supplierQuoteAssignment?.data?.supplierQuoteId} assigned to you`,
        reference: supplierQuoteAssignment?.data?.supplierQuoteId ?? undefined,
        details: buildDetails([
          {
            label: "Supplier",
            value: supplierQuoteAssignment.data?.supplier?.name
          },
          {
            label: "Expires",
            value: formatDetailDate(
              supplierQuoteAssignment.data?.expirationDate
            )
          },
          { label: "Status", value: supplierQuoteAssignment.data?.status }
        ])
      };
    }

    case NotificationEvent.SupplierQuoteResponse: {
      const supplierQuote = await client
        .from("supplierQuote")
        .select("*, supplier(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();

      if (supplierQuote.error) {
        logger.error("Failed to get supplier quote", {
          error: supplierQuote.error
        });
        throw documentLookupError(supplierQuote.error);
      }

      const externalNotes = supplierQuote.data.externalNotes as Record<
        string,
        unknown
      > | null;
      const respondedBy =
        (externalNotes?.lastSubmittedBy as string | undefined) || "Supplier";
      return {
        description: `Supplier Quote ${supplierQuote?.data?.supplierQuoteId} was submitted by ${respondedBy}`,
        reference: supplierQuote?.data?.supplierQuoteId ?? undefined,
        // No Status row — a submitted supplier quote is always "Active", so it
        // adds nothing to a "was submitted" notification. "Submitted by" is a
        // row because the email body shows the reference, not the sentence.
        details: buildDetails([
          { label: "Submitted by", value: respondedBy },
          { label: "Supplier", value: supplierQuote.data?.supplier?.name },
          {
            label: "Supplier ref",
            value: supplierQuote.data?.supplierReference
          },
          {
            label: "Expires",
            value: formatDetailDate(supplierQuote.data?.expirationDate)
          }
        ])
      };
    }

    case NotificationEvent.ApprovalRequested:
    case NotificationEvent.ApprovalApproved:
    case NotificationEvent.ApprovalRejected: {
      // One shape for all three approval outcomes: the same document details,
      // only the action phrasing differs. The actor ("Requested/Approved/
      // Rejected by") is appended later by getNotificationContent.
      const outcome =
        type === NotificationEvent.ApprovalRequested
          ? "requested"
          : type === NotificationEvent.ApprovalApproved
            ? "approved"
            : "rejected";
      const poPhrase =
        outcome === "requested" ? "requires your approval" : `was ${outcome}`;
      const docPhrase = poPhrase;

      if (opts.documentType === "purchaseOrder") {
        const po = await client
          .from("purchaseOrder")
          .select("purchaseOrderId, supplierReference, status, supplier(name)")
          .eq("id", documentId)
          .eq("companyId", opts.companyId)
          .single();

        if (po.error || !po.data) {
          logger.error(
            "Failed to retrieve purchase order for approval notification",
            { error: po.error }
          );
          return {
            description: `Purchase order ${poPhrase}`,
            details: []
          };
        }

        return {
          description: `Purchase order ${po.data.purchaseOrderId} ${poPhrase}`,
          reference: po.data.purchaseOrderId ?? undefined,
          details: buildDetails([
            { label: "Supplier", value: po.data.supplier?.name },
            { label: "Supplier ref", value: po.data.supplierReference },
            { label: "Status", value: po.data.status }
          ])
        };
      }

      if (opts.documentType === "qualityDocument") {
        const qd = await client
          .from("qualityDocument")
          .select("name, status, version")
          .eq("id", documentId)
          .eq("companyId", opts.companyId)
          .single();

        if (qd.error || !qd.data) {
          logger.error(
            "Failed to retrieve quality document for approval notification",
            { error: qd.error }
          );
          return {
            description: `Quality document ${docPhrase}`,
            details: []
          };
        }

        return {
          description: `Quality document "${
            qd.data.name ?? "Untitled"
          }" ${docPhrase}`,
          details: buildDetails([
            {
              label: "Version",
              value: qd.data.version != null ? `v${qd.data.version}` : null
            },
            { label: "Status", value: qd.data.status }
          ])
        };
      }

      if (opts.documentType === "documentForceDelete") {
        // The document id is "<documentType>:<documentId>:<requestId>": the
        // request outlives the document, so it is read by its own id.
        const requestId = documentId.split(":").pop() ?? documentId;
        const request = await client
          .from("forceDeleteRequest")
          .select("documentType, documentReadableId, documentStatus, reason")
          .eq("id", requestId)
          .eq("companyId", opts.companyId)
          .single();

        const fallback =
          outcome === "requested"
            ? "A force delete requires your approval"
            : `Your force delete was ${outcome}`;
        if (request.error || !request.data) {
          logger.error(
            "Failed to retrieve force delete request for approval notification",
            { error: request.error }
          );
          return { description: fallback, details: [] };
        }

        const label = {
          purchaseInvoice: "purchase invoice",
          salesInvoice: "sales invoice",
          receipt: "receipt",
          payment: "payment"
        }[request.data.documentType];
        const readableId = request.data.documentReadableId;
        return {
          description:
            outcome === "requested"
              ? `Force delete of ${label} ${readableId} requires your approval`
              : outcome === "approved"
                ? `Force delete of ${label} ${readableId} was approved: it was deleted`
                : `Force delete of ${label} ${readableId} was rejected`,
          reference: readableId,
          details: buildDetails([
            { label: "Reason", value: request.data.reason },
            {
              label: "Status when requested",
              value: request.data.documentStatus
            },
            {
              label: "What approving does",
              value:
                outcome === "requested"
                  ? `An Admin asked to permanently delete this ${label}, which its normal delete refuses. Approving it from the ${label}'s page unapplies any payments, voids it if it is posted (reversing its postings), then deletes it. It cannot be undone. If it should only be reversed, reject the request and void the ${label} instead.`
                  : null
            }
          ])
        };
      }

      if (opts.documentType === "purchaseOrderForceDelete") {
        // The document id is "<purchaseOrderId>:<requestId>": the request
        // outlives the order, so it is read by its own id.
        const requestId = documentId.split(":").pop() ?? documentId;
        const request = await client
          .from("purchaseOrderForceDeleteRequest")
          .select(
            "purchaseOrderId, purchaseOrderReadableId, purchaseOrderStatus, reason"
          )
          .eq("id", requestId)
          .eq("companyId", opts.companyId)
          .single();

        const fallback =
          outcome === "requested"
            ? "A purchase order force delete requires your approval"
            : `Your purchase order force delete was ${outcome}`;
        if (request.error || !request.data) {
          logger.error(
            "Failed to retrieve force delete request for approval notification",
            { error: request.error }
          );
          return { description: fallback, details: [] };
        }

        const order = request.data.purchaseOrderId
          ? await client
              .from("purchaseOrder")
              .select("supplier(name)")
              .eq("id", request.data.purchaseOrderId)
              .eq("companyId", opts.companyId)
              .maybeSingle()
          : null;
        const readableId = request.data.purchaseOrderReadableId;
        return {
          description:
            outcome === "requested"
              ? `Force delete of purchase order ${readableId} requires your approval`
              : outcome === "approved"
                ? `Force delete of purchase order ${readableId} was approved: the order was deleted`
                : `Force delete of purchase order ${readableId} was rejected`,
          reference: readableId,
          details: buildDetails([
            { label: "Reason", value: request.data.reason },
            { label: "Supplier", value: order?.data?.supplier?.name },
            {
              label: "Status when requested",
              value: request.data.purchaseOrderStatus
            },
            {
              label: "What approving does",
              value:
                outcome === "requested"
                  ? "An Admin asked to permanently delete this purchase order and its lines, which its normal delete refuses. Approving it from the order's page reverses its receipts, then deletes it. It cannot be undone. If it should only be stopped, reject the request and close the order instead."
                  : null
            }
          ])
        };
      }

      if (opts.documentType === "projectChangeRequest") {
        // The document id is "<projectId>:<changeRequestId>", so the link can
        // open the page; a bare change request id reads too.
        const changeRequestId = documentId.split(":").pop() ?? documentId;
        const cr = await client
          .from("projectChangeRequest")
          .select("readableId, title, status")
          .eq("id", changeRequestId)
          .eq("companyId", opts.companyId)
          .single();

        if (cr.error || !cr.data) {
          logger.error(
            "Failed to retrieve change request for approval notification",
            { error: cr.error }
          );
          return {
            description: `Project change request ${docPhrase}`,
            details: []
          };
        }

        return {
          description: `${cr.data.readableId}: ${cr.data.title} ${docPhrase}`,
          reference: cr.data.readableId,
          details: buildDetails([{ label: "Status", value: cr.data.status }])
        };
      }

      if (opts.documentType === "methodRelease") {
        const version = await client
          .from("makeMethod")
          .select(
            "version, versionLabel, releaseNote, item(readableIdWithRevision)"
          )
          .eq("id", documentId)
          .eq("companyId", opts.companyId)
          .maybeSingle();

        if (version.error || !version.data) {
          logger.error(
            "Failed to retrieve method version for approval notification",
            { error: version.error }
          );
          return {
            description: `Method release ${docPhrase}`,
            details: []
          };
        }

        const item = version.data.item?.readableIdWithRevision ?? "";
        const label = version.data.versionLabel
          ? `v${version.data.versionLabel}`
          : `version ${version.data.version}`;
        return {
          description: `Release of ${item} ${label} ${docPhrase}`.replace(
            /\s+/g,
            " "
          ),
          reference: item || undefined,
          details: buildDetails([
            { label: "Release note", value: version.data.releaseNote }
          ])
        };
      }

      if (opts.documentType === "methodChangeRequest") {
        // The document id is "<rootType>:<rootId>:<requestId>", so the link
        // can open the method; the request is read by its own id.
        const requestId = documentId.split(":").pop() ?? documentId;
        const request = await client
          .from("methodChangeRequest")
          .select("readableId, message, status")
          .eq("id", requestId)
          .eq("companyId", opts.companyId)
          .single();

        if (request.error || !request.data) {
          logger.error(
            "Failed to retrieve method change request for approval notification",
            { error: request.error }
          );
          return {
            description: `Method change ${docPhrase}`,
            details: []
          };
        }

        // Both come back Returned: an approval of some rows (the rest are
        // the author's again), and a conflict, which is sent as a rejection.
        const phrase =
          request.data.status !== "Returned"
            ? docPhrase
            : outcome === "approved"
              ? "was partly approved: the rest came back to you"
              : "was returned: it conflicts with the current method";
        return {
          description: `Method change ${request.data.readableId} ${phrase}`,
          reference: request.data.readableId,
          details: buildDetails([
            { label: "Message", value: request.data.message }
          ])
        };
      }

      if (opts.documentType === "changeOrder") {
        const co = await client
          .from("changeOrder")
          .select("changeOrderId, name, status")
          .eq("id", documentId)
          .eq("companyId", opts.companyId)
          .single();

        if (co.error || !co.data) {
          logger.error(
            "Failed to retrieve change notice for approval notification",
            { error: co.error }
          );
          return {
            description: `Change notice ${docPhrase}`,
            details: []
          };
        }

        return {
          description: `Change notice ${co.data.changeOrderId} ${docPhrase}`,
          reference: co.data.changeOrderId ?? undefined,
          details: buildDetails([
            { label: "Name", value: co.data.name },
            { label: "Status", value: co.data.status }
          ])
        };
      }

      return {
        description:
          outcome === "requested"
            ? "Approval requested"
            : `Your approval request was ${outcome}`,
        details: []
      };
    }

    case NotificationEvent.ChangeNoticeStarted:
    case NotificationEvent.ChangeNoticeImplementation:
    case NotificationEvent.ChangeNoticeDone: {
      // Company-scope both lookups: readable ids (ECO-…) repeat across tenants.
      const { companyId } = opts;

      // documentId may be the row id (co_…) or the readable id (ECO-…) — try both.
      const changeNoticeColumns =
        "changeOrderId, name, type, priority, status, dueDate, assignee";
      const rowLookup = await client
        .from("changeOrder")
        .select(changeNoticeColumns)
        .eq("id", documentId)
        .eq("companyId", companyId)
        .maybeSingle();
      if (rowLookup.error) {
        logger.error("Failed to get changeOrder", { error: rowLookup.error });
        throw documentLookupError(rowLookup.error);
      }

      let changeNoticeData = rowLookup.data;
      if (!changeNoticeData) {
        const readableIdLookup = await client
          .from("changeOrder")
          .select(changeNoticeColumns)
          .eq("changeOrderId", documentId)
          .eq("companyId", companyId)
          .maybeSingle();
        if (readableIdLookup.error) {
          logger.error("Failed to get changeOrder", {
            error: readableIdLookup.error
          });
          throw documentLookupError(readableIdLookup.error);
        }
        changeNoticeData = readableIdLookup.data;
      }

      if (!changeNoticeData) {
        throw new NonRetriableError(
          `Change notice not found for documentId ${documentId}`
        );
      }

      const readableId = changeNoticeData.changeOrderId;
      const description = changeNoticeStageDescription(type, readableId);

      let assigneeName: string | null = null;
      if (changeNoticeData.assignee) {
        const assignee = await client
          .from("user")
          .select("fullName")
          .eq("id", changeNoticeData.assignee)
          .maybeSingle();
        if (assignee.error) {
          logger.error("Failed to get change notice assignee", {
            error: assignee.error
          });
        }
        assigneeName = assignee.data?.fullName ?? null;
      }

      return {
        description,
        reference: readableId ?? undefined,
        details: buildDetails([
          { label: "Name", value: changeNoticeData.name },
          { label: "Type", value: changeNoticeData.type },
          { label: "Priority", value: changeNoticeData.priority },
          { label: "Due", value: formatDetailDate(changeNoticeData.dueDate) },
          { label: "Status", value: changeNoticeData.status },
          { label: "Assignee", value: assigneeName }
        ])
      };
    }

    // The only kinds whose text comes from the payload — they read nothing.
    case NotificationEvent.Workflow: {
      return {
        description: opts?.title ?? "A workflow ran",
        details: opts?.body ? [{ label: "Message", value: opts.body }] : []
      };
    }

    // Payload-carried like Workflow: documentId is a provider id (e.g.
    // "rillet"), not a readable document, so there is nothing to look up.
    case NotificationEvent.IntegrationSync: {
      return {
        description: opts?.title ?? "Accounting sync needs attention",
        details: opts?.body ? [{ label: "Detail", value: opts.body }] : []
      };
    }

    // Payload-carried like IntegrationSync: the table-export job writes the
    // outcome as `title` and the row count as `body`; documentId is the export
    // id, not a record, so there is nothing to look up.
    case NotificationEvent.TableExport: {
      return {
        description: opts?.title ?? "Your export is ready",
        details: opts?.body ? [{ label: "Detail", value: opts.body }] : []
      };
    }

    // Payload-carried like TableExport: the bulk-action job writes the outcome
    // and the counts as `title`; documentId is the run id, not a record.
    case NotificationEvent.TableBulkAction: {
      return {
        description: opts?.title ?? "Your bulk action is done",
        details: opts?.body ? [{ label: "Detail", value: opts.body }] : []
      };
    }

    // The recurring-billing job says which date is coming up in `body`
    // ("notice must be given by Jun 30, 2027"); the lease names the rest.
    case NotificationEvent.LeaseCriticalDate: {
      const lease = await client
        .from("lease")
        .select("leaseId, name, noticeDate, endDate, supplier(name)")
        .eq("id", documentId)
        .eq("companyId", opts.companyId)
        .single();
      if (lease.error) {
        logger.error("Failed to get lease", { error: lease.error });
        throw documentLookupError(lease.error);
      }
      return {
        description: opts?.body
          ? `Lease ${lease.data.leaseId}: ${opts.body}`
          : `Lease ${lease.data.leaseId} has a date coming up`,
        reference: lease.data.leaseId ?? undefined,
        details: buildDetails([
          { label: "Lease", value: lease.data.name },
          { label: "Supplier", value: lease.data.supplier?.name },
          {
            label: "Notice by",
            value: formatDetailDate(lease.data.noticeDate)
          },
          { label: "Ends", value: formatDetailDate(lease.data.endDate) }
        ])
      };
    }

    // Payload-carried digest: the recurring-billing job sends the counts as
    // `body`; documentIds are the invoices it touched, but nothing is read.
    case NotificationEvent.RecurringInvoicing: {
      return {
        description: opts?.body
          ? `Recurring invoicing: ${opts.body}`
          : "Recurring invoicing",
        details: []
      };
    }

    // Payload-carried: the recurring-billing job sends the notice as `title`
    // and the funding figures as `body`; documentId is the contract.
    case NotificationEvent.ContractFundingThreshold: {
      return {
        description: opts?.title ?? "Contract funding notice",
        details: opts?.body ? [{ label: "Funding", value: opts.body }] : []
      };
    }

    // Payload-carried: the digital quote acceptance sends the order as `title`
    // and why it was not emailed as `body`; documentId is the sales order.
    case NotificationEvent.SalesOrderNotEmailed: {
      return {
        description: opts?.title ?? "Order not emailed",
        details: opts?.body ? [{ label: "Why", value: opts.body }] : []
      };
    }

    // Payload-carried: the daily missing-time check sends the text as `body`;
    // documentId is the missed date, so there is nothing to read.
    case NotificationEvent.TimesheetMissing: {
      return {
        description: opts?.body ?? "No time entered",
        details: []
      };
    }

    // Payload-carried: the timesheet budget check sends "Budget exceeded on
    // <project>" as `title` and the overruns as `body`; documentId is the
    // project.
    case NotificationEvent.ProjectBudgetExceeded: {
      return {
        description: opts?.title ?? "Budget exceeded",
        details: opts?.body ? [{ label: "Overrun", value: opts.body }] : []
      };
    }

    default:
      return null;
  }
}

// The label for the "who did this" detail row, derived from the event. Every
// `*-assignment` event is "Assigned by"; approvals name the actor by the action
// they took. Returns null for events where the sender isn't worth surfacing
// (the description already names them, e.g. suggestions).
// Events where `from` is the assigner. Deliberately explicit: TrainingReminder
// is a system nudge and must NOT inherit "Assigned by".
const assignmentEvents = new Set<NotificationEvent>([
  NotificationEvent.JobAssignment,
  NotificationEvent.JobOperationAssignment,
  NotificationEvent.MaintenanceDispatchAssignment,
  NotificationEvent.NonConformanceAssignment,
  NotificationEvent.PickingListAssignment,
  NotificationEvent.ProcedureAssignment,
  NotificationEvent.PurchaseInvoiceAssignment,
  NotificationEvent.PurchaseOrderAssignment,
  NotificationEvent.QuoteAssignment,
  NotificationEvent.ResourceTrainingAssignment,
  NotificationEvent.RiskAssignment,
  NotificationEvent.SalesOrderAssignment,
  NotificationEvent.SalesRfqAssignment,
  NotificationEvent.StockTransferAssignment,
  NotificationEvent.SupplierQuoteAssignment,
  NotificationEvent.TrainingAssignment
]);

export function getActorLabel(type: NotificationEvent): string | null {
  if (assignmentEvents.has(type)) return "Assigned by";
  switch (type) {
    case NotificationEvent.ApprovalRequested:
      return "Requested by";
    case NotificationEvent.ApprovalApproved:
      return "Approved by";
    case NotificationEvent.ApprovalRejected:
      return "Rejected by";
    case NotificationEvent.MaintenanceDispatchCreated:
      return "Created by";
    case NotificationEvent.SalesRuleViolation:
      return "Submitted by";
    default:
      return null;
  }
}

/**
 * Adds the "who did this" row (from = assigner/requester/approver/rejecter).
 * The sender is filtered out of recipients upstream.
 */
export async function getNotificationContent(
  client: ReturnType<typeof getCarbonServiceRole>,
  type: NotificationEvent,
  documentId: string,
  from: string | undefined,
  opts: EventContentOptions
): Promise<NotificationContent | null> {
  const content = await buildEventContent(client, type, documentId, opts);
  if (!content) return content;

  const actorLabel = getActorLabel(type);
  if (from && actorLabel) {
    const actor = await client
      .from("user")
      .select("fullName")
      .eq("id", from)
      .single();
    if (actor.data?.fullName) {
      content.details.push({
        label: actorLabel,
        value: actor.data.fullName
      });
    }
  }

  return content;
}

/**
 * Template dispatch: add a case to give a notification type its own email;
 * everything else renders the generic NotificationEmail card.
 */
export function getNotificationEmailComponent(args: {
  companyId: string;
  content: NotificationContent;
  ctaLabel: string;
  ctaUrl: string;
  event: NotificationEvent;
  heading: string;
  recipientName?: string;
}) {
  switch (args.event) {
    case NotificationEvent.TrainingReminder:
      return WeeklyReminderEmail({
        // Per-item links are the actions; suppress the bottom CTA.
        ctaUrl: "",
        heading: "Your weekly reminders",
        items: args.content.digest?.items ?? [],
        message: `${args.content.description} to complete.`,
        preview: args.content.description,
        recipientName: args.recipientName
      });
    default:
      return NotificationEmail({
        ctaLabel: args.ctaLabel,
        ctaUrl: args.ctaUrl,
        details: args.content.details,
        // Only a link on our own origin is rendered as an anchor; anything else in a
        // customer-authored body stays literal text.
        erpUrl: ERP_URL,
        heading: args.heading,
        message: args.content.description,
        preview: args.heading,
        recipientName: args.recipientName,
        reference: args.content.reference,
        settingsUrl: buildNotificationSettingsLink(args.companyId)
      });
  }
}
