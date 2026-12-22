// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Ready payment requests → Ramp draft bills, one bill per request.
 *
 * Selection is by status, not by a posting-date window, so a request on an old
 * (even pre-cutover) invoice still goes out. The bill has ONE line coded to a
 * balance-sheet account: the AP control account for an invoice request (it pays
 * a liability Carbon already booked), the supplier prepayment account for a
 * deposit request. So the push needs no posted journal. A push-only install can
 * code an invoice request from the invoice's posted journal instead
 * (`bill-coding.ts`).
 *
 * Retry safety (Ramp documents no idempotency window on bill create):
 *   1. a request already mapped skips straight to step 4;
 *   2. otherwise Ramp is asked for a draft or bill with this `remote_id`;
 *   3. only when it has neither is the draft created;
 *   4. the mapping and Ready → Sent commit in one transaction.
 * A run that stops between 3 and 4 finds its bill at step 2 next time, and
 * Ramp itself refuses a second draft with the same `remote_id`
 * (`409 DEVELOPER_7153`, verified live 2026-09-27).
 *
 * A request can still be edited, cancelled or moved back to Planned while its
 * draft is being created: nothing maps it until step 4. So the mapping keeps
 * the amount and due date the draft holds, and step 4 locks the request and
 * marks it Sent only while it is Ready and still asks for exactly those.
 * Otherwise it reports the difference, every run, until someone acts on it.
 */

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import {
  findPaymentRequestsOverBalance,
  PAYMENT_REQUEST_MAPPING_ENTITY,
  transitionPaymentRequest
} from "@carbon/database/payment-requests";
import { sql } from "kysely";
import { createMappingService } from "../../accounting/core/external-mapping";
import {
  loadBillPushLines,
  loadPushedCoding,
  type SpendPushedCoding
} from "../../spend/bill-source";
import {
  describeMissingVendorFields,
  loadSpendVendorParties
} from "../../spend/parties";
import {
  buildRequestBillLines,
  RAMP_BILL_CODING_OFF,
  type RampBillCoding,
  type RampInvoiceCoding
} from "./bill-coding";
import { buildRampIdempotencyKey, type RampClient } from "./client";
import {
  prepareRampVendorResolution,
  resolveOrCreateRampSpendVendor
} from "./spend";

/** The mapping a pushed request keeps: request id → Ramp draft bill id. */
export const RAMP_PAYMENT_REQUEST_ENTITY = PAYMENT_REQUEST_MAPPING_ENTITY;

export type ReadyPaymentRequest = {
  id: string;
  requestNumber: number;
  amount: string;
  currencyCode: string;
  dueDate: string;
  description: string | null;
  supplierId: string;
  /** "invoice" pays part of a posted invoice; "order" is a deposit. */
  kind: "invoice" | "order";
  purchaseInvoiceId: string | null;
  readableId: string;
  supplierReference: string | null;
  issuedAt: string | null;
  purchaseOrderReadableIds: string[];
  accountId: string | null;
  /** The supplier prepayment account an invoice's applied deposits are released from. */
  prepaymentAccountId: string | null;
  draftBillId: string | null;
  /** What the mapped draft asks Ramp to pay, as recorded when it was mapped. */
  draftTerms: DraftTerms | null;
};

/** The amount and due date a Ramp draft bill holds. */
type DraftTerms = { amount: string; dueDate: string };

function draftTermsOf(metadata: unknown): DraftTerms | null {
  if (!metadata || typeof metadata !== "object") return null;
  const { amount, dueDate } = metadata as Record<string, unknown>;
  return amount != null && typeof dueDate === "string"
    ? { amount: String(amount), dueDate }
    : null;
}

/**
 * Why the request no longer matches the draft Ramp holds, or null when it can
 * be marked Sent.
 */
function draftMismatch(
  terms: DraftTerms,
  current: { status: string; amount: unknown; dueDate: unknown } | undefined
): string | null {
  if (!current) return "the request no longer exists";
  if (current.status !== "Ready") return `the request is ${current.status}`;
  if (Number(current.amount) !== Number(terms.amount)) {
    return `the request now asks for ${Number(current.amount)}`;
  }
  const dueDate = String(current.dueDate).slice(0, 10);
  if (dueDate !== terms.dueDate) return `the request is now due ${dueDate}`;
  return null;
}

/** Ramp's `invoice_number` must differ per bill: the supplier's (or Carbon's) number plus `-R{n}`. */
export function paymentRequestInvoiceNumber(r: {
  supplierReference: string | null;
  readableId: string;
  requestNumber: number;
}) {
  return `${(r.supplierReference ?? "").trim() || r.readableId}-R${r.requestNumber}`;
}

/** `APV-000500 · PO-000300 · request 2`: a human trace back to Carbon. */
export function paymentRequestMemo(r: {
  readableId: string;
  purchaseOrderReadableIds: string[];
  requestNumber: number;
  description: string | null;
}) {
  return [
    r.readableId,
    ...r.purchaseOrderReadableIds.filter((id) => id !== r.readableId),
    `request ${r.requestNumber}`,
    r.description?.trim() || null
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Every Ready request with what its bill needs, in one read. */
export async function loadReadyPaymentRequests(
  db: Kysely<KyselyDatabase>,
  companyId: string
): Promise<ReadyPaymentRequest[]> {
  const rows = await db
    .selectFrom("paymentRequest as r")
    .leftJoin("purchaseInvoice as pi", "pi.id", "r.purchaseInvoiceId")
    .leftJoin("purchaseOrder as po", (join) =>
      join
        .onRef("po.id", "=", "r.purchaseOrderId")
        .onRef("po.companyId", "=", "r.companyId")
    )
    .leftJoin("accountDefault as ad", "ad.companyId", "r.companyId")
    .leftJoin("externalIntegrationMapping as m", (join) =>
      join
        .onRef("m.entityId", "=", "r.id")
        .onRef("m.companyId", "=", "r.companyId")
        .on("m.integration", "=", "ramp")
        .on("m.entityType", "=", RAMP_PAYMENT_REQUEST_ENTITY)
    )
    .select([
      "r.id",
      "r.requestNumber",
      "r.amount",
      "r.currencyCode",
      "r.dueDate",
      "r.description",
      "r.purchaseInvoiceId",
      "pi.invoiceId as invoiceReadableId",
      "po.purchaseOrderId as orderReadableId",
      sql<string>`COALESCE(pi."supplierId", po."supplierId")`.as("supplierId"),
      sql<
        string | null
      >`COALESCE(pi."supplierReference", po."supplierReference")`.as(
        "supplierReference"
      ),
      "pi.dateIssued",
      sql<string | null>`CASE WHEN r."purchaseInvoiceId" IS NOT NULL
        THEN ad."payablesAccount" ELSE ad."supplierPrepaymentAccount" END`.as(
        "accountId"
      ),
      "ad.supplierPrepaymentAccount as prepaymentAccountId",
      sql<string[] | null>`(
        SELECT array_agg(DISTINCT o."purchaseOrderId" ORDER BY o."purchaseOrderId")
        FROM "purchaseInvoiceLine" l
        JOIN "purchaseOrder" o ON o."id" = l."purchaseOrderId"
        WHERE l."invoiceId" = r."purchaseInvoiceId"
      )`.as("invoiceOrderIds"),
      "m.externalId as draftBillId",
      "m.metadata as draftMetadata"
    ])
    .where("r.companyId", "=", companyId)
    .where("r.status", "=", "Ready")
    // An invoice's requests go out once it is posted, and never for a void.
    .where((eb) =>
      eb.or([
        eb("r.purchaseInvoiceId", "is", null),
        eb("pi.status", "not in", ["Draft", "Pending", "Voided"])
      ])
    )
    .orderBy("r.dueDate")
    .orderBy("r.id")
    .execute();

  return rows.map((row) => {
    const isInvoice = Boolean(row.purchaseInvoiceId);
    return {
      id: row.id,
      requestNumber: row.requestNumber,
      amount: String(row.amount),
      currencyCode: row.currencyCode,
      dueDate: String(row.dueDate).slice(0, 10),
      description: row.description,
      supplierId: row.supplierId,
      kind: isInvoice ? "invoice" : "order",
      purchaseInvoiceId: row.purchaseInvoiceId,
      readableId:
        (isInvoice ? row.invoiceReadableId : row.orderReadableId) ?? row.id,
      supplierReference: row.supplierReference,
      issuedAt: row.dateIssued ? String(row.dateIssued).slice(0, 10) : null,
      purchaseOrderReadableIds: isInvoice
        ? (row.invoiceOrderIds ?? [])
        : row.orderReadableId
          ? [row.orderReadableId]
          : [],
      accountId: row.accountId,
      prepaymentAccountId: row.prepaymentAccountId,
      draftBillId: row.draftBillId,
      draftTerms: row.draftBillId ? draftTermsOf(row.draftMetadata) : null
    };
  });
}

export type PaymentRequestPushResult = {
  sent: Array<{ id: string; draftBillId: string }>;
  failed: Array<{ id: string; message: string }>;
  /**
   * The requests whose invoice no longer owes their amount: a Ready one that
   * was not sent (also in `failed`), and a Sent one whose draft Ramp holds.
   */
  overBalance: Array<{ id: string; message: string }>;
  /** The requests with an over-balance warning that no longer applies. */
  coveredAgain: string[];
};

/** The Sync Activity code of an over-balance warning. */
export const RAMP_PAYMENT_REQUEST_OVER_BALANCE = "RAMP_REQUEST_OVER_BALANCE";

const NOT_OWED =
  "The invoice no longer owes this request's amount. Cancel the request or lower its amount.";
const DRAFT_FOR_PAID_INVOICE =
  "Ramp holds a draft bill for an invoice that is already paid. Discard it in Ramp.";

/**
 * Sends every Ready request to Ramp and marks it Sent. One request's failure
 * is reported and does not stop the others. A request for more than its
 * invoice still owes is not sent: the invoice was paid another way.
 */
export async function pushReadyPaymentRequests(args: {
  db: Kysely<KyselyDatabase>;
  ramp: RampClient;
  companyId: string;
  userId: string;
  /** The integration whose coding options Ramp shows (see `RampProvider`). */
  codingIdentityIntegrationId?: string;
  /** The push-only coding settings (`readRampBillCoding`); off when omitted. */
  billCoding?: RampBillCoding;
}): Promise<PaymentRequestPushResult> {
  const { db, ramp, companyId } = args;
  const result: PaymentRequestPushResult = {
    sent: [],
    failed: [],
    overBalance: [],
    coveredAgain: []
  };
  const over = await findPaymentRequestsOverBalance(db, companyId);
  const notOwed = new Set<string>();
  for (const { id, status } of over) {
    if (status === "Sent") {
      result.overBalance.push({ id, message: DRAFT_FOR_PAID_INVOICE });
    } else notOwed.add(id);
  }
  const requests = (await loadReadyPaymentRequests(db, companyId)).filter(
    (request) => {
      if (!notOwed.has(request.id)) return true;
      const refusal = { id: request.id, message: NOT_OWED };
      result.failed.push(refusal);
      result.overBalance.push(refusal);
      return false;
    }
  );
  const overBalance = new Set(result.overBalance.map((item) => item.id));
  const warned = await db
    .selectFrom("accountingSyncOperation")
    .select("entityId")
    .where("companyId", "=", companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", RAMP_PAYMENT_REQUEST_ENTITY)
    .where("errorCode", "=", RAMP_PAYMENT_REQUEST_OVER_BALANCE)
    .where("status", "=", "Warning")
    .execute();
  result.coveredAgain = warned
    .map((row) => row.entityId)
    .filter((id) => !overBalance.has(id));
  if (requests.length === 0) return result;

  const mapping = createMappingService(db, companyId);
  const delegatedTo = args.codingIdentityIntegrationId;
  const billCoding = args.billCoding ?? RAMP_BILL_CODING_OFF;
  const unsent = requests.filter((r) => !r.draftBillId);
  // One read per invoice, however many of its requests this run sends.
  const invoiceSources = new Map<string, Promise<InvoiceCodingSource>>();
  // Vendors, their resolution and the coding options: once per run.
  const parties = unsent.length
    ? await loadSpendVendorParties(db, companyId, [
        ...new Set(unsent.map((r) => r.supplierId))
      ])
    : new Map();
  const [resolution, pushed] = unsent.length
    ? await Promise.all([
        prepareRampVendorResolution(mapping, ramp, [...parties.values()], {
          accountingIntegration: delegatedTo
        }),
        loadPushedCoding(mapping, delegatedTo ?? "ramp", {
          useExternalIds: Boolean(delegatedTo)
        })
      ])
    : [null, null];

  for (const request of requests) {
    try {
      const draftBillId =
        request.draftBillId ??
        (await ramp.findBillIdByRemoteId(request.id)) ??
        (await createDraft(request));
      // A draft this run created or found holds the request as this run read
      // it. One found in Ramp but never mapped was made by a run that stopped
      // before step 4; Carbon has no record of its terms but these.
      const terms = request.draftTerms ?? {
        amount: request.amount,
        dueDate: request.dueDate
      };
      const mismatch = await db.transaction().execute(async (tx) => {
        await createMappingService(tx, companyId).link(
          RAMP_PAYMENT_REQUEST_ENTITY,
          request.id,
          "ramp",
          draftBillId,
          { createdBy: args.userId, metadata: terms }
        );
        // An edit that committed first shows here. One that comes later
        // waits for this lock, then finds the request Sent and mapped.
        const current = await tx
          .selectFrom("paymentRequest")
          .select(["status", "amount", "dueDate"])
          .where("id", "=", request.id)
          .where("companyId", "=", companyId)
          .forUpdate()
          .executeTakeFirst();
        const mismatch = draftMismatch(terms, current);
        if (mismatch) return mismatch;
        await transitionPaymentRequest(tx, {
          companyId,
          userId: args.userId,
          requestId: request.id,
          from: ["Ready"],
          to: "Sent"
        });
        return null;
      });
      if (mismatch) {
        result.failed.push({
          id: request.id,
          message: `Ramp holds draft bill ${draftBillId} for ${Number(terms.amount)} ${request.currencyCode} due ${terms.dueDate}, but ${mismatch}. Carbon did not mark the request Sent. Discard the draft in Ramp unless it should be paid as it is.`
        });
        continue;
      }
      result.sent.push({ id: request.id, draftBillId });
    } catch (err) {
      result.failed.push({
        id: request.id,
        message: err instanceof Error ? err.message : String(err)
      });
    }
  }
  return result;

  async function createDraft(request: ReadyPaymentRequest): Promise<string> {
    const supplier = parties.get(request.supplierId);
    if (!supplier || !resolution || !pushed) {
      throw new Error(`Supplier ${request.supplierId} not found`);
    }
    // Before the vendor, so a request its invoice cannot code changes nothing in Ramp.
    // Ramp's options are the seat holder's, and only Carbon's integration with
    // that system knows their ids: without it every line would arrive uncoded.
    // A deposit's bill is not coded from an invoice, so it is sent as before.
    const fromInvoice =
      billCoding.fromInvoice && Boolean(request.purchaseInvoiceId);
    if (fromInvoice && !delegatedTo) {
      throw new Error(
        `Cannot code ${request.readableId} request ${request.requestNumber}: "Code bills from the invoice" needs Carbon connected to the accounting system that holds Ramp's connection. Connect it, or turn the setting off.`
      );
    }
    const { lineItems, uncodedAccountIds } = buildRequestBillLines({
      request: {
        amount: Number(request.amount),
        description: request.description,
        accountId: request.accountId
      },
      invoice: await loadInvoiceCoding(request),
      pushed,
      defaults: billCoding.defaults
    });
    // The other system books the payable from this bill alone, and a draft is
    // never updated: an uncoded line could not be put right later.
    if (fromInvoice && uncodedAccountIds.length) {
      throw new Error(
        `Cannot code ${request.readableId} request ${request.requestNumber}: Carbon has no mapping to the accounting system that holds Ramp's connection for ${await describeAccounts(db, companyId, uncodedAccountIds)}. Map ${uncodedAccountIds.length === 1 ? "it" : "them"} on the Account Mapping tab of that system's integration in Carbon, then retry.`
      );
    }
    const vendorId = await resolveOrCreateRampSpendVendor(
      mapping,
      ramp,
      supplier,
      companyId,
      resolution,
      { surfaceCreateError: true }
    );
    if (!vendorId) {
      throw new Error(
        `Cannot send ${request.readableId} request ${request.requestNumber} to Ramp: ${describeMissingVendorFields(supplier)}`
      );
    }
    const created = await ramp.createDraftBill<{ id?: string }>(
      {
        vendor_id: vendorId,
        remote_id: request.id,
        invoice_number: paymentRequestInvoiceNumber(request),
        invoice_currency: request.currencyCode,
        due_at: request.dueDate,
        ...(request.issuedAt ? { issued_at: request.issuedAt } : {}),
        memo: paymentRequestMemo(request),
        line_items: lineItems
      },
      buildRampIdempotencyKey({
        companyId,
        operation: "createPaymentRequestBill",
        scope: request.id
      })
    );
    if (!created?.id) {
      throw new Error(
        `Ramp did not return a draft bill for ${request.readableId} request ${request.requestNumber}`
      );
    }
    return created.id;
  }

  /**
   * What an invoice request's bill is coded from when the install codes bills
   * from the invoice, else null. An invoice with no posted journal throws, as
   * the whole-invoice push did: coding it to payables instead is the booking
   * this setting exists to stop.
   */
  async function loadInvoiceCoding(
    request: ReadyPaymentRequest
  ): Promise<RampInvoiceCoding | null> {
    const invoiceId = request.purchaseInvoiceId;
    if (!billCoding.fromInvoice || !invoiceId || !pushed) return null;
    let source = invoiceSources.get(invoiceId);
    if (!source) {
      source = loadInvoiceCodingSource(db, companyId, invoiceId, pushed);
      invoiceSources.set(invoiceId, source);
    }
    const { lines, currencyCode, decimalPlaces, prepaid, requests } =
      await source;
    if (currencyCode !== request.currencyCode) {
      throw new Error(
        `Cannot code ${request.readableId} request ${request.requestNumber} from its invoice: the request is in ${request.currencyCode} and the invoice in ${currencyCode}`
      );
    }
    return {
      lines,
      decimalPlaces,
      prepayment: { amount: prepaid, accountId: request.prepaymentAccountId },
      requestedBefore: requests
        .filter((r) => r.requestNumber < request.requestNumber)
        .reduce((sum, r) => sum + r.amount, 0)
    };
  }
}

type InvoiceCodingSource = Awaited<ReturnType<typeof loadBillPushLines>> & {
  /** The deposits applied to the invoice, in its currency. */
  prepaid: number;
  requests: Array<{ requestNumber: number; amount: number }>;
};

async function loadInvoiceCodingSource(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  invoiceId: string,
  pushed: SpendPushedCoding
): Promise<InvoiceCodingSource> {
  const [costed, deposits, requests] = await Promise.all([
    loadBillPushLines(db, { companyId, billId: invoiceId, pushed }),
    // A deposit is a payment on a purchase order. Summed as the invoice's
    // balance sums its settlements, so it matches the requests' amounts.
    db
      .selectFrom("invoiceSettlement as s")
      .innerJoin("payment as via", (join) =>
        join
          .onRef("via.id", "=", "s.paymentId")
          .onRef("via.companyId", "=", "s.companyId")
      )
      .innerJoin("payment as deposit", (join) =>
        join
          .onRef("deposit.id", "=", "s.sourcePaymentId")
          .onRef("deposit.companyId", "=", "s.companyId")
      )
      .select(
        sql<string>`COALESCE(SUM(COALESCE(s."sourceAmount", s."appliedAmount")), 0)`.as(
          "prepaid"
        )
      )
      .where("s.companyId", "=", companyId)
      .where("s.targetPurchaseInvoiceId", "=", invoiceId)
      .where("via.status", "=", "Posted")
      .where("deposit.purchaseOrderId", "is not", null)
      .executeTakeFirst(),
    db
      .selectFrom("paymentRequest")
      .select(["requestNumber", "amount"])
      .where("companyId", "=", companyId)
      .where("purchaseInvoiceId", "=", invoiceId)
      .where("status", "!=", "Cancelled")
      .execute()
  ]);
  return {
    ...costed,
    prepaid: Number(deposits?.prepaid ?? 0),
    requests: requests.map((r) => ({
      requestNumber: r.requestNumber,
      amount: Number(r.amount ?? 0)
    }))
  };
}

/** `1300 Inventory Clearing, 1410 Supplier Prepayments`: the accounts as a person knows them. */
async function describeAccounts(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  accountIds: Array<string | null>
): Promise<string> {
  const ids = accountIds.filter((id): id is string => Boolean(id));
  const rows = ids.length
    ? await db
        .selectFrom("account as a")
        .innerJoin("company as c", "c.companyGroupId", "a.companyGroupId")
        .select(["a.id", "a.number", "a.name"])
        .where("c.id", "=", companyId)
        .where("a.id", "in", ids)
        .execute()
    : [];
  const labels = new Map(
    rows.map((row) => [
      row.id,
      [row.number, row.name].filter(Boolean).join(" ") || row.id
    ])
  );
  return accountIds
    .map((id) =>
      id
        ? (labels.get(id) ?? id)
        : "a line with no account (an Accounting default is not set)"
    )
    .join(", ");
}
