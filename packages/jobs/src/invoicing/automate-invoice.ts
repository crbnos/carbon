// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Invoice automation: post a drafted recurring invoice unattended, then email
// it or send it through Stripe. Source-agnostic — rental agreements and AR
// contracts — so a source only drafts invoices and declares its holds;
// posting, sending and the sent stamps happen here.
// Spec: `.ai/specs/implemented/2026-09-22-revenue-recognition-rentals-and-contracts.md` Part II,
// `.ai/specs/implemented/2026-09-22-revenue-recognition-rentals-and-contracts.md` Part III

import { posting } from "@carbon/api/postings.server";
import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import {
  getInvoiceContractId,
  getInvoiceRentalAgreementId,
  resolveInvoiceAutomation
} from "@carbon/database/invoice-automation";
import { salesInvoiceStatus } from "@carbon/database/lifecycle";
import {
  endSalesInvoiceSendQueue,
  markSalesInvoiceSendFailed,
  markSalesInvoiceSent,
  SALES_INVOICE_SEND_FAILED,
  type SalesInvoiceSendVia,
  waitForSalesInvoiceSendLock
} from "@carbon/database/sales-invoice-send";
import { SalesInvoiceEmail } from "@carbon/documents/email";
import { createMappingService } from "@carbon/ee/accounting";
import {
  dedupeViolations,
  evaluateSalesRulesForSalesDocument
} from "@carbon/ee/rules.server";
import { getDocumentType, isStoredDocumentPdf, storage } from "@carbon/files";
import { checkPartyContactRequirement } from "@carbon/lib/party-contact.server";
import {
  loadSalesInvoiceDocument,
  renderSalesInvoicePdf,
  type SalesInvoiceDocument
} from "@carbon/lib/sales-invoice-document.server";
import { raiseMoment } from "@carbon/lib/workflows";
import { getLogger } from "@carbon/logger";
import {
  getLinkedStripeCustomerId,
  getStripeConnectAccountId,
  STRIPE_CONNECT_INTEGRATION,
  sendPostedSalesInvoiceViaStripe
} from "@carbon/stripe/send-sales-invoice.server";
import { datetime } from "@carbon/utils/datetime";
import {
  INVOICE_SEND_NOT_CONFIGURED,
  STRIPE_SEND_SANDBOX_BLOCKED
} from "@carbon/utils/invoice-send";
import type { InvoiceAutomation } from "@carbon/utils/rental-invoice-plan";
import { invoiceAutomationPosts } from "@carbon/utils/rental-invoice-plan";
import { stripSpecialCharacters } from "@carbon/utils/string";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { render } from "react-email";
import { sendCompanyEmail } from "../email/company-email";
import { sandboxSendRecord } from "../email/outbound";

const logger = getLogger("jobs", "invoice-automation");

type Client = SupabaseClient<Database>;
type SalesInvoiceStatus = Database["public"]["Enums"]["salesInvoiceStatus"];

export const INVOICE_SEND_NO_EMAIL = "The invoice contact has no email";
export { INVOICE_SEND_NOT_CONFIGURED, resolveInvoiceAutomation };
export const INVOICE_SEND_NO_STRIPE = "No Stripe customer is linked";
export const INVOICE_SEND_STRIPE_NOT_CONNECTED = "Stripe is not connected";
export const INVOICE_POST_INTERRUPTED =
  "Posting was interrupted — the invoice is still Pending";

/** A posted invoice: anything past Draft/Pending that was not voided. */
export function isPostedSalesInvoice(status: SalesInvoiceStatus | null) {
  return (
    status !== null &&
    status !== "Draft" &&
    status !== "Pending" &&
    status !== "Voided"
  );
}

export type PostOutcome =
  | { outcome: "skipped"; reason: string }
  | { outcome: "held"; reason: string }
  | { outcome: "posted" };

export type EmailOutcome =
  | { emailed: true; sentTo: string }
  | { emailed: false; sendError?: string };

/** A drafted recurring invoice that invoice automation still has to run. */
export type InvoiceToAutomate = {
  invoiceId: string;
  /** The rental agreement or customer contract it was drafted from. */
  sourceId: string;
  mode: InvoiceAutomation;
};

/**
 * Every invoice the daily recurring-billing job drafted that automation has
 * not finished with: the company's Draft (or Pending — a claim left by a
 * crashed post, reported as held) invoices created by the job (`system`),
 * with no hold, from a recurring source whose effective mode is not Draft
 * Only. A person's early rental invoice joins them on its `automateOn` day,
 * and never before it, whoever drafted it: an API or
 * MCP caller is `system` too. Read from the database rather than from the drafting step's result,
 * so drafts from an earlier attempt — a retried step drafts nothing new, a
 * failed one returns nothing — are still automated. A posted or held invoice
 * leaves the set, so each is automated once.
 */
export async function findInvoicesToAutomate(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  /** The company's today: an early invoice is automated from its `automateOn`. */
  today: string
): Promise<InvoiceToAutomate[]> {
  const invoices = await db
    .selectFrom("salesInvoice as si")
    .leftJoin("customerContracts as cc", (join) =>
      join
        .onRef("cc.id", "=", "si.customerContractId")
        .on("cc.companyId", "=", companyId)
    )
    .select((eb) => [
      "si.id",
      "si.customerContractId",
      "cc.effectiveInvoiceAutomation as contractMode",
      // An invoice bills one agreement; the contract wins when both are set,
      // as in resolveInvoiceAutomation.
      eb
        .selectFrom("salesInvoiceLine as sil")
        .select("sil.rentalAgreementId")
        .whereRef("sil.invoiceId", "=", "si.id")
        .where("sil.companyId", "=", companyId)
        .where("sil.rentalAgreementId", "is not", null)
        .orderBy("sil.rentalAgreementId")
        .limit(1)
        .as("rentalAgreementId")
    ])
    .where("si.companyId", "=", companyId)
    .where("si.status", "in", ["Draft", "Pending"])
    .where("si.automationHoldReason", "is", null)
    .where((eb) =>
      eb.or([
        eb.and([
          eb("si.automateOn", "is", null),
          eb("si.createdBy", "=", "system"),
          // The retry / catch-up window only. An older draft was left for
          // review (Draft Only or Manual at the time, or a person's choice)
          // and is not posted just because the source's mode has changed since.
          eb("si.createdAt", ">=", sql<string>`now() - interval '3 days'`)
        ]),
        eb("si.automateOn", "<=", today)
      ])
    )
    .orderBy("si.id")
    .execute();

  const agreementIds = [
    ...new Set(
      invoices
        .filter((i) => !i.customerContractId && i.rentalAgreementId)
        .map((i) => i.rentalAgreementId as string)
    )
  ];
  const agreements =
    agreementIds.length > 0
      ? await db
          .selectFrom("rentalAgreements")
          .select(["id", "effectiveInvoiceAutomation"])
          .where("companyId", "=", companyId)
          .where("id", "in", agreementIds)
          .execute()
      : [];
  const agreementMode = new Map(
    agreements.map((a) => [a.id, a.effectiveInvoiceAutomation])
  );

  const result: InvoiceToAutomate[] = [];
  for (const invoice of invoices) {
    const sourceId = invoice.customerContractId ?? invoice.rentalAgreementId;
    if (!sourceId) continue;
    const mode = invoice.customerContractId
      ? invoice.contractMode
      : agreementMode.get(sourceId);
    if (!mode || !invoiceAutomationPosts(mode)) continue;
    result.push({ invoiceId: invoice.id, sourceId, mode });
  }
  return result;
}

async function holdInvoice(
  client: Client,
  companyId: string,
  invoiceId: string,
  reason: string
) {
  const held = await client
    .from("salesInvoice")
    .update({ automationHoldReason: reason })
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .eq("status", "Draft");
  if (held.error) {
    logger.error("Failed to record an invoice hold", {
      companyId,
      invoiceId,
      error: held.error
    });
  }
}

/**
 * Posts a Draft invoice the way the ERP's post route does — the party-contact
 * requirement, then the sales rules, then the post-sales-invoice server function — but with
 * no one to ask: anything the route would stop on becomes a hold
 * (`automationHoldReason`) and the invoice stays Draft for a person. Safe to
 * retry: an already-posted invoice is reported as posted, and only a Draft
 * can be claimed.
 */
export async function postSalesInvoiceUnattended(args: {
  client: Client;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
}): Promise<PostOutcome> {
  const { client, db, companyId, invoiceId } = args;

  const invoice = await client
    .from("salesInvoice")
    .select("status, automationHoldReason, customerId")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (invoice.error) throw new Error(invoice.error.message);
  if (!invoice.data) return { outcome: "skipped", reason: "Invoice not found" };
  if (isPostedSalesInvoice(invoice.data.status)) return { outcome: "posted" };
  // A claim nobody finished: a poster crashed between claiming the invoice
  // and posting it (or is still posting it). Never re-claimed here — that
  // could post twice — but reported, so a person looks at it.
  if (invoice.data.status === "Pending") {
    return { outcome: "held", reason: INVOICE_POST_INTERRUPTED };
  }
  if (invoice.data.status !== "Draft") {
    return {
      outcome: "skipped",
      reason: `Invoice is ${invoice.data.status}`
    };
  }
  if (invoice.data.automationHoldReason) {
    return { outcome: "held", reason: invoice.data.automationHoldReason };
  }

  const contactError = await checkPartyContactRequirement(client, companyId, {
    kind: "customer",
    id: invoice.data.customerId
  });
  if (contactError) {
    await holdInvoice(client, companyId, invoiceId, contactError);
    return { outcome: "held", reason: contactError };
  }

  let ruleHold: string | null = null;
  try {
    const result = await evaluateSalesRulesForSalesDocument({
      client,
      companyId,
      userId: "system",
      documentType: "salesInvoice",
      documentId: invoiceId
    });
    const violations = dedupeViolations(result.violations);
    if (violations.length > 0) {
      ruleHold = `Sales rule: ${violations.map((v) => v.message).join("; ")}`;
    }
  } catch (error) {
    logger.error("Sales rule evaluation failed", {
      companyId,
      invoiceId,
      error
    });
    ruleHold = `Sales rule evaluation failed: ${
      error instanceof Error ? error.message : String(error)
    }`;
  }
  if (ruleHold) {
    await holdInvoice(client, companyId, invoiceId, ruleHold);
    return { outcome: "held", reason: ruleHold };
  }

  // Claim: only one poster wins a Draft.
  const claimed = await client
    .from("salesInvoice")
    .update({ status: "Pending" })
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .in("status", salesInvoiceStatus.from("Pending", ["Draft"]))
    .select("id")
    .maybeSingle();
  if (claimed.error) throw new Error(claimed.error.message);
  if (!claimed.data) {
    return { outcome: "skipped", reason: "Invoice is no longer Draft" };
  }

  // No user is behind an automated post: the job is the system actor.
  let postError: string | undefined;
  try {
    const posted = await posting(
      "post-sales-invoice",
      { db, companyId, userId: "system" },
      { invoiceId }
    );
    if (posted.error) postError = posted.error.message || "Posting failed";
  } catch (error) {
    postError = error instanceof Error ? error.message : String(error);
  }

  // The stored status is the truth: a lost response can still have posted.
  const observed = await client
    .from("salesInvoice")
    .select("status")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (isPostedSalesInvoice(observed.data?.status ?? null)) {
    await raiseMoment("invoicing.salesInvoicePosted", {
      outputs: { salesInvoice: { id: invoiceId }, postedBy: { id: "system" } },
      companyId,
      actorId: null
    });
    return { outcome: "posted" };
  }

  // Not posted. The server function resets a failed post to Draft itself; put
  // back a claim it left Pending too, and say why on the invoice.
  // `||`: a refused connection throws an AggregateError with an empty message.
  const reason = postError || observed.error?.message || "Posting failed";
  logger.error("Unattended posting failed", { companyId, invoiceId, reason });
  const released = await client
    .from("salesInvoice")
    .update({ status: "Draft", automationHoldReason: reason })
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .in("status", salesInvoiceStatus.from("Draft", ["Pending", "Draft"]));
  if (released.error) {
    logger.error("Failed to release a failed post", {
      companyId,
      invoiceId,
      error: released.error
    });
  }
  return { outcome: "held", reason };
}

/** BCC: the person's chosen BCC (none chosen: the company's default BCC),
 *  then the sender's own copy, as a person's send always gave them;
 *  de-duplicated, never repeating a To or CC address. */
export function invoiceEmailBcc(args: {
  to: string;
  cc: string[];
  chosen?: string[] | null;
  senderEmail?: string | null;
}): string[] {
  const seen = new Set([args.to, ...args.cc].map((e) => e.toLowerCase()));
  return [
    ...(args.chosen ?? []),
    ...(args.senderEmail ? [args.senderEmail] : [])
  ]
    .map((email) => email.trim())
    .filter((email) => {
      const key = email.toLowerCase();
      if (!email || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** CC: the person's chosen CC alone when set; else the customer's default
 *  CC, else the company's, plus the receivables mailbox — de-duplicated,
 *  never repeating the recipient. */
export function invoiceEmailCc(args: {
  to: string;
  customerDefaultCc: string[] | null;
  companyDefaultCc: string[] | null;
  receivablesEmail: string | null;
  chosen?: string[] | null;
}): string[] {
  const base =
    args.customerDefaultCc && args.customerDefaultCc.length > 0
      ? args.customerDefaultCc
      : (args.companyDefaultCc ?? []);
  const all = (
    args.chosen
      ? args.chosen
      : [...base, ...(args.receivablesEmail ? [args.receivablesEmail] : [])]
  )
    .map((email) => email.trim())
    .filter(Boolean);
  const seen = new Set([args.to.toLowerCase()]);
  return all.filter((email) => {
    const key = email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A storage-safe file name: no path separators or reserved characters. */
function storageFileName(fileName: string) {
  // A company name can hold `/` (a folder in the key), `:` or `*` (refused by
  // Windows on download) or any character storage refuses ("Müller GmbH").
  return stripSpecialCharacters(fileName.replace(/[\\/:*]/g, "")).trim();
}

/** The send error for an invoice that went out but whose sent stamp failed. */
export const invoiceSentStampFailed = (sentTo: string, error: string) =>
  `Sent to ${sentTo}, but recording the send failed: ${error}`;

/** What a failed send says on the invoice, never empty: an empty send error
 *  reads as no error, so the invoice would show neither "Not sent" nor Send.
 *  A refused connection is an AggregateError whose own message is empty: one
 *  inner error per address tried says why. */
export function sendErrorText(error: unknown): string {
  const message =
    error instanceof AggregateError && !error.message
      ? error.errors.map(sendErrorText).join("; ")
      : error instanceof Error
        ? error.message
        : String(error ?? "");
  return message.trim() || SALES_INVOICE_SEND_FAILED;
}

async function stampSendError(
  client: Client,
  companyId: string,
  invoiceId: string,
  sendError: string,
  /** The queue this send ends: a newer one, queued since, owns the invoice's state. */
  queuedAt?: string
): Promise<EmailOutcome> {
  sendError = sendErrorText(sendError);
  const error = await markSalesInvoiceSendFailed(
    client,
    { companyId, invoiceId },
    { sendError, queuedAt }
  );
  if (error) {
    logger.error("Failed to record an invoice send error", {
      companyId,
      invoiceId,
      error
    });
  }
  return { emailed: false, sendError };
}

/** Records a send that went out. A failed stamp is a send error, not a clean
 *  send: without `sentAt` the invoice reads as unsent and a Send would send it
 *  again, so it must show in Needs Review. */
async function stampSent(
  client: Client,
  companyId: string,
  invoiceId: string,
  sent: { sentTo: string; sendVia: SalesInvoiceSendVia },
  queuedAt?: string
): Promise<EmailOutcome> {
  const error = await markSalesInvoiceSent(
    client,
    { companyId, invoiceId },
    { ...sent, sentAt: datetime.timestamp() }
  );
  if (!error) return { emailed: true, sentTo: sent.sentTo };
  logger.error("Invoice sent but the sent stamp failed", {
    companyId,
    invoiceId,
    sendVia: sent.sendVia,
    error
  });
  return stampSendError(
    client,
    companyId,
    invoiceId,
    invoiceSentStampFailed(sent.sentTo, error.message),
    queuedAt
  );
}

/** The recurring source's owner — the contract's or agreement's salesperson,
 *  else its creator. Best-effort: only a Reply-To fallback, so a failed read
 *  is null rather than a failed send. */
async function getInvoiceOwnerEmail(
  client: Client,
  companyId: string,
  invoiceId: string
): Promise<string | null> {
  try {
    return await readInvoiceOwnerEmail(client, companyId, invoiceId);
  } catch (error) {
    logger.error("Failed to read the invoice owner", {
      companyId,
      invoiceId,
      error
    });
    return null;
  }
}

async function readInvoiceOwnerEmail(
  client: Client,
  companyId: string,
  invoiceId: string
): Promise<string | null> {
  const ownerId = await readInvoiceOwnerId(client, companyId, invoiceId);
  return ownerId ? readUserEmail(client, ownerId) : null;
}

async function readUserEmail(
  client: Client,
  userId: string
): Promise<string | null> {
  const user = await client
    .from("user")
    .select("email")
    .eq("id", userId)
    .maybeSingle();
  if (user.error) throw user.error;
  return user.data?.email || null;
}

/** The email of the person who sent the invoice. Best-effort, as the owner's. */
async function getSenderEmail(
  client: Client,
  companyId: string,
  invoiceId: string,
  userId: string
): Promise<string | null> {
  try {
    return await readUserEmail(client, userId);
  } catch (error) {
    logger.error("Failed to read the invoice sender", {
      companyId,
      invoiceId,
      error
    });
    return null;
  }
}

/** Whether the invoice has its PDF filed: a post that failed to file it has none. */
async function hasFiledInvoicePdf(
  client: Client,
  companyId: string,
  invoiceId: string,
  /** The invoice's number, which names its PDF. */
  readableId: string | null
): Promise<boolean> {
  if (!readableId) return false;
  const filed = await client
    .from("document")
    .select("name")
    .eq("companyId", companyId)
    .eq("sourceDocument", "Sales Invoice")
    .eq("sourceDocumentId", invoiceId);
  if (filed.error) throw new Error(filed.error.message);
  // Only the invoice's own PDF, not a file a person attached: a Post files
  // it as `storedDocumentPdfName`, this job as `<company> - <number>.pdf`.
  return filed.data.some(
    ({ name }) =>
      isStoredDocumentPdf(name, [readableId]) ||
      name.endsWith(` - ${readableId}.pdf`)
  );
}

/** The recurring source's owner as a user id — the contract's or agreement's
 *  salesperson, else its creator. Null without a source or a real user. */
async function readInvoiceOwnerId(
  client: Client,
  companyId: string,
  invoiceId: string
): Promise<string | null> {
  const customerContractId = await getInvoiceContractId(
    client,
    companyId,
    invoiceId
  );
  let source: { salesPersonId: string | null; createdBy: string } | null = null;
  if (customerContractId) {
    const contract = await client
      .from("customerContract")
      .select("salesPersonId, createdBy")
      .eq("id", customerContractId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (contract.error) throw contract.error;
    source = contract.data;
  } else {
    const rentalAgreementId = await getInvoiceRentalAgreementId(
      client,
      companyId,
      invoiceId
    );
    if (!rentalAgreementId) return null;
    const agreement = await client
      .from("rentalAgreement")
      .select("salesPersonId, createdBy")
      .eq("id", rentalAgreementId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (agreement.error) throw agreement.error;
    source = agreement.data;
  }
  const ownerId = source?.salesPersonId ?? source?.createdBy;
  return ownerId && ownerId !== "system" ? ownerId : null;
}

/** Loads a posted invoice's document and renders its PDF, filing nothing. */
async function renderInvoicePdf(args: {
  client: Client;
  companyId: string;
  companyGroupId: string;
  invoiceId: string;
  locale: string;
}): Promise<{ document: SalesInvoiceDocument; pdf: Buffer }> {
  const { client, companyId, companyGroupId, invoiceId, locale } = args;
  const document = await loadSalesInvoiceDocument({
    client,
    taxClient: client,
    companyId,
    companyGroupId,
    invoiceId,
    locale
  });
  const pdf = await renderSalesInvoicePdf(document.pdfProps);
  return { document, pdf };
}

/**
 * Renders a posted invoice's PDF and files it on the invoice, as a manual
 * Post does: in the company bucket under the invoice's opportunity (the
 * folder its Files card lists), with a `document` row. The path is the
 * invoice's own — company name and invoice number — so a retry overwrites
 * the file and the row is recorded once. Returns the PDF for a send.
 */
async function fileInvoicePdf(args: {
  client: Client;
  companyId: string;
  companyGroupId: string;
  invoiceId: string;
  opportunityId: string | null;
  locale: string;
}) {
  const { client, companyId, companyGroupId, invoiceId, opportunityId } = args;

  const { document, pdf } = await renderInvoicePdf({
    client,
    companyId,
    companyGroupId,
    invoiceId,
    locale: args.locale
  });

  const path = `${companyId}/${
    opportunityId
      ? `opportunity/${opportunityId}`
      : `sales-invoice/${invoiceId}`
  }/${storageFileName(document.fileName)}`;
  const upload = await storage(client)
    .company(companyId)
    .upload(path, pdf, { contentType: "application/pdf", upsert: true });
  if (upload.error) throw new Error(upload.error.message);

  // Whoever owns the recurring source reads the PDF in Documents, as the
  // poster does on a manual Post; with no owner it is the system's alone.
  let ownerId: string | null = null;
  try {
    ownerId = await readInvoiceOwnerId(client, companyId, invoiceId);
  } catch (error) {
    logger.error("Failed to read the invoice owner", {
      companyId,
      invoiceId,
      error
    });
  }
  const groups = ownerId ? [ownerId] : ["system"];

  const existing = await client
    .from("document")
    .select("id, readGroups")
    .eq("companyId", companyId)
    .eq("path", path)
    .limit(1);
  const existingRow = existing.data?.[0];
  if (existingRow && ownerId && !existingRow.readGroups?.includes(ownerId)) {
    // Filed before it had an owner to file it for (or by an older run).
    const regrouped = await client
      .from("document")
      .update({ readGroups: groups, writeGroups: groups })
      .eq("companyId", companyId)
      .eq("path", path);
    if (regrouped.error) {
      logger.error("Failed to share the invoice PDF with its owner", {
        companyId,
        invoiceId,
        error: regrouped.error
      });
    }
  } else if (!existing.error && !existingRow) {
    const documentRow = await client.from("document").insert({
      path,
      name: document.fileName,
      size: Math.round(pdf.byteLength / 1024),
      type: getDocumentType(document.fileName),
      sourceDocument: "Sales Invoice",
      sourceDocumentId: invoiceId,
      readGroups: groups,
      writeGroups: groups,
      createdBy: "system",
      companyId
    });
    if (documentRow.error) {
      // The file is in place; only its row on the invoice is missing.
      logger.error("Failed to record the invoice PDF", {
        companyId,
        invoiceId,
        error: documentRow.error
      });
    }
  } else if (existing.error) {
    logger.error("Failed to read the invoice PDF's document row", {
      companyId,
      invoiceId,
      error: existing.error
    });
  }

  return { document, pdf };
}

/**
 * Files a posted invoice's PDF on it whatever the invoicing mode — a Post
 * that sends nothing still leaves the invoice with its PDF, as a manual Post
 * does. Never throws: the invoice is already posted, and a missing PDF must
 * not stop the send that follows (which renders its own if need be).
 */
export async function attachPostedInvoicePdf(args: {
  client: Client;
  companyId: string;
  invoiceId: string;
}): Promise<{ attached: boolean; error?: string }> {
  const { client, companyId, invoiceId } = args;
  try {
    const invoice = await client
      .from("salesInvoice")
      .select("status, opportunityId")
      .eq("id", invoiceId)
      .eq("companyId", companyId)
      .maybeSingle();
    if (invoice.error) throw new Error(invoice.error.message);
    if (!invoice.data || !isPostedSalesInvoice(invoice.data.status)) {
      return { attached: false };
    }
    const company = await client
      .from("company")
      .select("companyGroupId")
      .eq("id", companyId)
      .single();
    if (company.error) throw new Error(company.error.message);
    if (!company.data.companyGroupId) {
      throw new Error("The company has no company group");
    }
    await fileInvoicePdf({
      client,
      companyId,
      companyGroupId: company.data.companyGroupId,
      invoiceId,
      opportunityId: invoice.data.opportunityId,
      // An unattended run has no person's locale.
      locale: "en-US"
    });
    return { attached: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Failed to file the posted invoice's PDF", {
      companyId,
      invoiceId,
      error
    });
    return { attached: false, error: message };
  }
}

/**
 * Emails a posted invoice to its invoice contact, or the contact a person
 * chose, with the PDF attached, From the company's name at the platform
 * address and Reply-To the receivables mailbox (else the agreement's owner,
 * else the person who sent it, who also gets a blind copy).
 * Stamps `sentAt`/`sentTo` on success and `sendError` on any failure, so a
 * failed send shows in Needs Review; either way it clears `sendQueuedAt`, so
 * the invoice stops reading "Sending…".
 * Idempotent: an invoice with `sentAt` is never sent twice, and the send
 * runs under the invoice's send lock (`waitForSalesInvoiceSendLock`), so of
 * two callers at once the second waits, then finds the invoice sent.
 *
 * @param args.recipient - The contact, CC and BCC a person chose. The CC
 *   replaces the default CC and the receivables mailbox; the BCC is recorded
 *   in `sentTo` beside them.
 * @param args.senderUserId - The person who posted or sent it.
 * @param args.queuedAt - The `sendQueuedAt` this send ends; a failure leaves
 *   a newer queue alone.
 * @param args.locale - The person's locale for the PDF and email; an
 *   unattended run has none and formats in en-US.
 */
export async function emailPostedInvoice(args: {
  client: Client;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
  /** The person's choice; absent = the invoice's stored contact and the default CC. */
  recipient?: {
    customerContactId: string;
    cc: string[] | null;
    /** Null or absent: the company's default BCC. */
    bcc?: string[] | null;
  };
  locale?: string;
  senderUserId?: string;
  queuedAt?: string;
}): Promise<EmailOutcome> {
  return waitForSalesInvoiceSendLock(args.db, args, () =>
    emailLockedInvoice(args)
  );
}

/** `emailPostedInvoice` under the send lock: reads `sentAt` under it. */
async function emailLockedInvoice(args: {
  client: Client;
  companyId: string;
  invoiceId: string;
  recipient?: {
    customerContactId: string;
    cc: string[] | null;
    /** Null or absent: the company's default BCC. */
    bcc?: string[] | null;
  };
  locale?: string;
  senderUserId?: string;
  queuedAt?: string;
}): Promise<EmailOutcome> {
  const { client, companyId, invoiceId } = args;
  const locale = args.locale ?? "en-US";
  const fail = (sendError: string) =>
    stampSendError(client, companyId, invoiceId, sendError, args.queuedAt);

  const invoice = await client
    .from("salesInvoice")
    .select(
      "sentAt, status, invoiceCustomerContactId, customerId, opportunityId, invoiceId"
    )
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (invoice.error) throw new Error(invoice.error.message);
  if (!invoice.data || invoice.data.sentAt) return { emailed: false };
  if (!isPostedSalesInvoice(invoice.data.status)) return { emailed: false };

  const customerContactId =
    args.recipient?.customerContactId ?? invoice.data.invoiceCustomerContactId;
  const contact = customerContactId
    ? await client
        .from("customerContact")
        .select("contact(email, firstName, lastName)")
        .eq("id", customerContactId)
        .eq("companyId", companyId)
        .maybeSingle()
    : null;
  const recipient = contact?.data?.contact;
  if (!recipient?.email) return fail(INVOICE_SEND_NO_EMAIL);

  try {
    const [company, settings, customer, ownerEmail, senderEmail, filed] =
      await Promise.all([
        client
          .from("company")
          .select("name, companyGroupId")
          .eq("id", companyId)
          .single(),
        client
          .from("companySettings")
          .select(
            "accountsReceivableEmail, defaultCustomerCc, defaultInvoiceBcc"
          )
          .eq("id", companyId)
          .single(),
        client
          .from("customer")
          .select("defaultCc")
          .eq("id", invoice.data.customerId)
          .eq("companyId", companyId)
          .maybeSingle(),
        getInvoiceOwnerEmail(client, companyId, invoiceId),
        args.senderUserId
          ? getSenderEmail(client, companyId, invoiceId, args.senderUserId)
          : null,
        hasFiledInvoicePdf(client, companyId, invoiceId, invoice.data.invoiceId)
      ]);
    if (company.error) throw new Error(company.error.message);
    if (!company.data.companyGroupId) {
      throw new Error("The company has no company group");
    }

    // Filed once, by the post or an earlier run: an unfiled one is filed here.
    const { document, pdf } = filed
      ? await renderInvoicePdf({
          client,
          companyId,
          companyGroupId: company.data.companyGroupId,
          invoiceId,
          locale
        })
      : await fileInvoicePdf({
          client,
          companyId,
          companyGroupId: company.data.companyGroupId,
          invoiceId,
          opportunityId: invoice.data.opportunityId,
          locale
        });

    const receivablesEmail = settings.data?.accountsReceivableEmail || null;
    const replyTo = receivablesEmail ?? ownerEmail ?? senderEmail ?? undefined;
    const cc = invoiceEmailCc({
      to: recipient.email,
      customerDefaultCc: customer.data?.defaultCc ?? null,
      companyDefaultCc: settings.data?.defaultCustomerCc ?? null,
      receivablesEmail,
      chosen: args.recipient?.cc ?? null
    });
    // The chosen BCC is recorded in sentTo; the sender's own copy is not.
    const chosenBcc = invoiceEmailBcc({
      to: recipient.email,
      cc,
      chosen: args.recipient?.bcc ?? settings.data?.defaultInvoiceBcc ?? null
    });
    const bcc = invoiceEmailBcc({
      to: recipient.email,
      cc,
      chosen: chosenBcc,
      senderEmail
    });

    const template = SalesInvoiceEmail({
      ...document.email,
      locale,
      recipient: {
        email: recipient.email,
        firstName: recipient.firstName ?? undefined,
        lastName: recipient.lastName ?? undefined
      },
      sender: {
        email: replyTo ?? "",
        firstName: company.data.name,
        lastName: ""
      }
    });
    const html = await render(template);
    const text = await render(template, { plainText: true });

    // A failed read of the company's Email settings is a send error like any other.
    const sent = await sendCompanyEmail(client, companyId, {
      document: true,
      to: recipient.email,
      cc: cc.length > 0 ? cc : undefined,
      // The sender's own copy, as a person's send always gave them.
      bcc: bcc.length > 0 ? bcc : undefined,
      replyTo,
      subject: `Invoice ${document.invoiceReadableId} from ${company.data.name}`,
      html,
      text,
      attachments: [
        { filename: document.fileName, content: pdf.toString("base64") }
      ]
    }).catch((error: unknown) => ({
      data: null,
      error: error instanceof Error ? error : new Error(String(error))
    }));
    if (sent.error) return fail(sendErrorText(sent.error));
    // A sandbox delivers only to its own people: record who got it.
    const sandbox = "sandbox" in sent ? sent.sandbox : undefined;
    // As outside a sandbox, the sender's own copy is not a recipient to record.
    const chosen = new Set(chosenBcc);
    const ownCopy = new Set(
      bcc.filter((email) => !chosen.has(email)).map((e) => e.toLowerCase())
    );
    const sandboxRecord = sandbox
      ? sandboxSendRecord({
          ...sandbox,
          deliveredTo: sandbox.deliveredTo.filter(
            (email) => !ownCopy.has(email.toLowerCase())
          )
        })
      : null;
    if (sandboxRecord && "sendError" in sandboxRecord) {
      return fail(sandboxRecord.sendError);
    }
    // No transport: nothing left the building, so it is not "sent".
    if (!sent.data) return fail(INVOICE_SEND_NOT_CONFIGURED);

    return stampSent(
      client,
      companyId,
      invoiceId,
      {
        sentTo: sandboxRecord
          ? sandboxRecord.sentTo
          : [recipient.email, ...cc, ...chosenBcc].join(", "),
        sendVia: "Email"
      },
      args.queuedAt
    );
  } catch (error) {
    logger.error("Emailing a posted invoice failed", {
      companyId,
      invoiceId,
      error
    });
    return fail(sendErrorText(error));
  }
}

/**
 * Sends a posted invoice through the company's connected Stripe account to
 * the billing customer's linked Stripe customer, which emails it with a
 * payment link. Stamps `sentAt`/`sentTo: "Stripe"` on success and
 * `sendError` on any failure, so a failed send shows in Needs Review.
 * Idempotent: an invoice with `sentAt`, or already linked to a Stripe
 * invoice, is never sent twice. The send runs under the invoice's send lock
 * (`waitForSalesInvoiceSendLock`), so of two callers at once only one creates
 * a Stripe invoice; the Stripe create also carries an idempotency key per
 * invoice, so a retried step replays the first create. An invoice totalling
 * zero or less has nothing to collect: it is left unsent with no send error.
 */
export async function sendPostedInvoiceViaStripe(args: {
  client: Client;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
  /** A person's Send: the queue this send ends. */
  queuedAt?: string;
}): Promise<EmailOutcome> {
  return waitForSalesInvoiceSendLock(args.db, args, () =>
    sendLockedInvoiceViaStripe(args)
  );
}

/** `sendPostedInvoiceViaStripe` under the send lock: reads `sentAt` and the
 *  Stripe invoice link under it. */
async function sendLockedInvoiceViaStripe(args: {
  client: Client;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  invoiceId: string;
  queuedAt?: string;
}): Promise<EmailOutcome> {
  const { client, db, companyId, invoiceId } = args;
  const fail = (sendError: string) =>
    stampSendError(client, companyId, invoiceId, sendError, args.queuedAt);
  const sentViaStripe = () =>
    stampSent(
      client,
      companyId,
      invoiceId,
      { sentTo: "Stripe", sendVia: "Stripe" },
      args.queuedAt
    );

  // The view, for its `totalAmount`; `baseStatus` is the stored status.
  const invoice = await client
    .from("salesInvoices")
    .select("sentAt, baseStatus, customerId, invoiceCustomerId, totalAmount")
    .eq("id", invoiceId)
    .eq("companyId", companyId)
    .maybeSingle();
  if (invoice.error) throw new Error(invoice.error.message);
  if (!invoice.data || invoice.data.sentAt) return { emailed: false };
  if (!isPostedSalesInvoice(invoice.data.baseStatus)) return { emailed: false };
  // Nothing to collect: Stripe cannot send a zero (or credit) invoice, and
  // trying would hold a correctly posted invoice in Needs Review. Not sent,
  // with no send error — the digest counts it as posted.
  if ((invoice.data.totalAmount ?? 0) <= 0) return { emailed: false };

  try {
    // A Stripe invoice already linked means an earlier attempt sent it and
    // only the stamp was lost: a second send would bill the customer twice.
    const linked = await client
      .from("externalIntegrationMapping")
      .select("externalId")
      .eq("entityType", "salesInvoice")
      .eq("entityId", invoiceId)
      .eq("integration", STRIPE_CONNECT_INTEGRATION)
      .eq("companyId", companyId)
      .maybeSingle();
    if (linked.error) throw new Error(linked.error.message);
    if (linked.data?.externalId) return sentViaStripe();

    const stripeAccountId = await getStripeConnectAccountId(client, companyId);
    if (!stripeAccountId) {
      return fail(INVOICE_SEND_STRIPE_NOT_CONNECTED);
    }

    // The view types every column nullable; the table's `customerId` is not.
    const billingCustomerId =
      invoice.data.invoiceCustomerId ?? invoice.data.customerId;
    const stripeCustomerId = billingCustomerId
      ? await getLinkedStripeCustomerId(client, companyId, billingCustomerId)
      : null;
    if (!stripeCustomerId) {
      return fail(INVOICE_SEND_NO_STRIPE);
    }

    await sendPostedSalesInvoiceViaStripe({
      serviceRole: client,
      companyId,
      userId: "system",
      invoiceId,
      stripeAccountId,
      stripeCustomerId,
      linkStripeInvoice: (stripeInvoiceId, metadata) =>
        createMappingService(db, companyId).link(
          "salesInvoice",
          invoiceId,
          STRIPE_CONNECT_INTEGRATION,
          stripeInvoiceId,
          { metadata }
        )
    });
    return sentViaStripe();
  } catch (error) {
    // A sandbox's block is the intended outcome, not a failure to look into.
    if (
      error instanceof Error &&
      error.message === STRIPE_SEND_SANDBOX_BLOCKED
    ) {
      logger.info("A sandbox invoice was not sent through Stripe", {
        companyId,
        invoiceId
      });
    } else {
      logger.error("Sending a posted invoice via Stripe failed", {
        companyId,
        invoiceId,
        error
      });
    }
    return fail(sendErrorText(error));
  }
}

/**
 * The Inngest step tools a run needs: a finished step's output is kept, and a
 * retry of the run gets it back without running the step again. `run` returns
 * `any` because Inngest wraps the result in `Jsonify<T>`; call sites annotate it.
 */
export type InvoiceAutomationSteps = {
  run: (id: string, fn: () => unknown) => Promise<any>;
};

/**
 * One `invoice-automate` run: posts a drafted invoice per its source's mode
 * (or `mode`), files its PDF, and emails it or sends it through Stripe. A
 * person's Send (`queuedAt`) ends its own queue whatever happened, or a run
 * that sent nothing (a zero invoice, one not posted) would read "Sending…"
 * until it timed out.
 */
export async function automateInvoice(
  args: {
    client: Client;
    db: Kysely<KyselyDatabase>;
    companyId: string;
    invoiceId: string;
    /** Absent: the invoice's recurring source's effective mode. */
    mode?: InvoiceAutomation;
    locale?: string;
    senderUserId?: string;
    queuedAt?: string;
  },
  step: InvoiceAutomationSteps
) {
  const { client, db, companyId, invoiceId, queuedAt } = args;
  const result = await automateOnce();
  if (queuedAt) {
    await step.run("end-send-queue", async () => {
      const error = await endSalesInvoiceSendQueue(
        client,
        { companyId, invoiceId },
        queuedAt
      );
      if (error) {
        logger.error("Failed to end an invoice send queue", {
          companyId,
          invoiceId,
          error
        });
      }
    });
  }
  return result;

  async function automateOnce() {
    const mode: InvoiceAutomation | null =
      args.mode ??
      (await step.run("resolve-mode", () =>
        resolveInvoiceAutomation(client, companyId, invoiceId)
      ));
    if (!mode || !invoiceAutomationPosts(mode)) {
      return { mode, outcome: "skipped" };
    }

    const posted: PostOutcome = await step.run("post", () =>
      postSalesInvoiceUnattended({ client, db, companyId, invoiceId })
    );
    // Every posted invoice gets its PDF, as a manual Post files one — also
    // under a mode that sends nothing.
    if (posted.outcome === "posted") {
      await step.run("pdf", () =>
        attachPostedInvoicePdf({ client, companyId, invoiceId })
      );
    }
    if (posted.outcome === "posted" && mode === "Post and Send via Stripe") {
      const sent: EmailOutcome = await step.run("stripe", () =>
        sendPostedInvoiceViaStripe({
          client,
          db,
          companyId,
          invoiceId,
          queuedAt
        })
      );
      return { mode, posted, sent };
    }
    if (posted.outcome !== "posted" || mode !== "Post and Email") {
      logger.info("Invoice automation finished", { invoiceId, ...posted });
      return { mode, posted };
    }
    const emailed: EmailOutcome = await step.run("email", () =>
      emailPostedInvoice({
        client,
        db,
        companyId,
        invoiceId,
        locale: args.locale,
        senderUserId: args.senderUserId,
        queuedAt
      })
    );
    return { mode, posted, emailed };
  }
}
