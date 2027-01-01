// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertBalanced, EPSILON, round } from "../../precision.ts";
import { journalReference } from "../../utils.ts";
import { workdayBefore } from "../dates.ts";
import {
  insertId,
  insertMaybe,
  insertRow,
  need,
  nextJournalEntryId,
  rows
} from "../sql.ts";
import type { AccountClass, Ctx } from "../types.ts";
import {
  consumeFifo,
  type DefaultPostingRole,
  memoJournal,
  movementJournal,
  POSTING_ROLE_CLASS,
  type PostingJournal,
  paymentJournal,
  postingImbalance,
  purchaseInvoiceJournal,
  receiptJournal,
  salesInvoiceJournal,
  scrapJournal,
  serviceJobTimeJournal,
  shipmentJournal,
  voidJournal
} from "./posting-journals.ts";

/**
 * Writes the GL (and cost layers) the posting functions leave behind for the
 * documents tiers 04/05/09 seeded as posted.
 */

export type AccountingPeriodRange = {
  id: string;
  startDate: string;
  endDate: string;
};

export type PostingContext = {
  defaults: Record<DefaultPostingRole, string>;
  classById: Map<string, AccountClass>;
  periods: AccountingPeriodRange[];
};

export async function loadPostingContext(
  ctx: Ctx,
  periods: AccountingPeriodRange[]
): Promise<PostingContext> {
  const roles = Object.keys(POSTING_ROLE_CLASS) as DefaultPostingRole[];
  const [row] = await rows<Record<string, string | null>>(
    ctx.client,
    `SELECT ${roles.map((r) => `"${r}"`).join(", ")}
     FROM "accountDefault" WHERE "companyId" = $1`,
    [ctx.companyId]
  );
  if (!row) throw new Error("Seed: this company has no accountDefault row");
  // account is companyGroup-scoped; only active posting accounts may be booked.
  const accounts = await rows<{ id: string; class: AccountClass }>(
    ctx.client,
    `SELECT id, class FROM account
     WHERE "companyGroupId" = $1 AND "isGroup" = false AND active = true`,
    [ctx.companyGroupId]
  );
  const classById = new Map(accounts.map((a) => [a.id, a.class]));
  const defaults = {} as Record<DefaultPostingRole, string>;
  for (const role of roles) {
    const id = row[role];
    if (!id || classById.get(id) !== POSTING_ROLE_CLASS[role]) {
      throw new Error(
        `Seed: accountDefault.${role} must be an active ${POSTING_ROLE_CLASS[role]} posting account`
      );
    }
    defaults[role] = id;
  }
  return { defaults, classById, periods };
}

export function periodFor(posting: PostingContext, date: string): string {
  const period = posting.periods.find(
    (p) => p.startDate <= date && date <= p.endDate
  );
  if (!period) {
    throw new Error(`Seed: no seeded accounting period contains ${date}`);
  }
  return period.id;
}

export const SEED_STOCK_TAG = "Demo inventory";

export async function insertPostingJournal(
  ctx: Ctx,
  posting: PostingContext,
  args: {
    journal: PostingJournal;
    documentId: string;
    postingDate: string;
    reasonAccountId?: string;
    stock?: boolean;
    /** A void keeps its original's journalLineReferences. */
    referencePrefix?: string;
  }
): Promise<{ id: string; journalEntryId: string }> {
  const { journal } = args;
  assertBalanced(
    postingImbalance(journal),
    0,
    EPSILON,
    `${journal.description} journal`
  );
  const journalEntryId = await nextJournalEntryId(ctx);
  const id = await insertId(ctx, "journal", {
    journalEntryId,
    accountingPeriodId: periodFor(posting, args.postingDate),
    description: journal.description,
    postingDate: args.postingDate,
    tags: args.stock ? [SEED_STOCK_TAG] : undefined,
    sourceType: journal.sourceType,
    status: "Posted",
    postedAt: `${args.postingDate}T17:00:00Z`,
    postedBy: ctx.userId
  });
  for (const line of journal.lines) {
    let accountId: string;
    if (line.role === "reasonAccount") {
      if (!args.reasonAccountId) {
        throw new Error(`Seed: ${journal.description} has no reason account`);
      }
      accountId = args.reasonAccountId;
    } else {
      accountId = posting.defaults[line.role];
    }
    await insertRow(ctx, "journalLine", {
      journalId: id,
      accountId,
      description: line.description,
      amount: line.amount,
      quantity: line.quantity,
      documentType: line.documentType,
      documentId: args.documentId,
      documentLineReference: line.documentLineReference ?? undefined,
      journalLineReference: `${args.referencePrefix ?? journalEntryId}-${line.group + 1}`,
      accrual: line.accrual
    });
  }
  return { id, journalEntryId };
}

/** post-sales-invoice for every non-Draft invoice; a Voided one also gets its void journal. */
export async function postSalesInvoices(
  ctx: Ctx,
  posting: PostingContext
): Promise<void> {
  const invoices = await rows<{
    id: string;
    invoiceId: string;
    status: string;
    postingDate: string | null;
  }>(
    ctx.client,
    `SELECT id, "invoiceId", status, "postingDate"::text AS "postingDate"
     FROM "salesInvoice" WHERE "companyId" = $1 AND status <> 'Draft'
     ORDER BY "postingDate", "invoiceId"`,
    [ctx.companyId]
  );
  if (invoices.length === 0) return;
  const lines = await rows<{
    invoiceId: string;
    quantity: string;
    unitPrice: string;
    salesOrderLineId: string | null;
    invoiceLineType: string;
  }>(
    ctx.client,
    `SELECT "invoiceId", quantity, "unitPrice", "salesOrderLineId", "invoiceLineType"
     FROM "salesInvoiceLine"
     WHERE "companyId" = $1 AND "invoiceId" = ANY($2::text[])
     ORDER BY "createdAt", id`,
    [ctx.companyId, invoices.map((i) => i.id)]
  );
  for (const invoice of invoices) {
    if (!invoice.postingDate) {
      throw new Error(
        `Seed: sales invoice ${invoice.invoiceId} has no postingDate`
      );
    }
    const own = lines.filter((l) => l.invoiceId === invoice.id);
    const journal = salesInvoiceJournal({
      invoiceReadableId: invoice.invoiceId,
      documentId: invoice.id,
      lines: own.map((l) => {
        if (l.invoiceLineType !== "Part" || !l.salesOrderLineId) {
          throw new Error(
            `Seed: sales invoice ${invoice.invoiceId} has a line the seeded posting shape does not cover`
          );
        }
        return {
          quantity: Number(l.quantity),
          unitPrice: Number(l.unitPrice),
          salesOrderLineId: l.salesOrderLineId
        };
      })
    });
    ctx.log(`journal — ${journal.description}`);
    const posted = await insertPostingJournal(ctx, posting, {
      journal,
      documentId: invoice.id,
      postingDate: invoice.postingDate
    });
    if (invoice.status === "Voided") {
      await insertPostingJournal(ctx, posting, {
        journal: voidJournal(journal, invoice.invoiceId),
        documentId: invoice.id,
        postingDate: invoice.postingDate,
        referencePrefix: posted.journalEntryId
      });
    }
  }
}

type PostedReceiptLine = {
  receiptId: string;
  receiptReadableId: string;
  postingDate: string;
  supplierId: string | null;
  externalDocumentId: string | null;
  purchaseOrderLineId: string;
  itemId: string;
  receivedQuantity: number;
  unitPrice: number;
  itemTrackingType: string | null;
  replenishmentSystem: string | null;
};

async function postedReceiptLines(ctx: Ctx): Promise<PostedReceiptLine[]> {
  const found = await rows<{
    receiptId: string;
    receiptReadableId: string;
    postingDate: string | null;
    supplierId: string | null;
    externalDocumentId: string | null;
    purchaseOrderLineId: string | null;
    itemId: string | null;
    receivedQuantity: string;
    unitPrice: string | null;
    itemTrackingType: string | null;
    replenishmentSystem: string | null;
  }>(
    ctx.client,
    `SELECT r.id AS "receiptId", r."receiptId" AS "receiptReadableId",
            r."postingDate"::text AS "postingDate", r."supplierId", r."externalDocumentId",
            rl."lineId" AS "purchaseOrderLineId", rl."itemId", rl."receivedQuantity",
            rl."unitPrice", i."itemTrackingType", i."replenishmentSystem"
     FROM receipt r
     JOIN "receiptLine" rl ON rl."receiptId" = r.id AND rl."companyId" = r."companyId"
     JOIN item i ON i.id = rl."itemId" AND i."companyId" = r."companyId"
     WHERE r."companyId" = $1 AND r.status = 'Posted'
       AND r."sourceDocument" = 'Purchase Order' AND rl."receivedQuantity" > 0
     ORDER BY r."postingDate", r."receiptId", rl."createdAt", rl.id`,
    [ctx.companyId]
  );
  return found.map((r) => {
    if (!r.postingDate || !r.purchaseOrderLineId || !r.itemId) {
      throw new Error(
        `Seed: posted receipt ${r.receiptReadableId} is incomplete`
      );
    }
    return {
      receiptId: r.receiptId,
      receiptReadableId: r.receiptReadableId,
      postingDate: r.postingDate,
      supplierId: r.supplierId,
      externalDocumentId: r.externalDocumentId,
      purchaseOrderLineId: r.purchaseOrderLineId,
      itemId: r.itemId,
      receivedQuantity: Number(r.receivedQuantity),
      unitPrice: Number(r.unitPrice),
      itemTrackingType: r.itemTrackingType,
      replenishmentSystem: r.replenishmentSystem
    };
  });
}

/** post-purchase-invoice for every non-Draft invoice. */
export async function postPurchaseInvoices(
  ctx: Ctx,
  posting: PostingContext
): Promise<void> {
  const invoices = await rows<{
    id: string;
    invoiceId: string;
    status: string;
    postingDate: string | null;
    exchangeRate: string | null;
  }>(
    ctx.client,
    `SELECT id, "invoiceId", status, "postingDate"::text AS "postingDate", "exchangeRate"
     FROM "purchaseInvoice" WHERE "companyId" = $1 AND status <> 'Draft'
     ORDER BY "postingDate", "invoiceId"`,
    [ctx.companyId]
  );
  if (invoices.length === 0) return;
  const lines = await rows<{
    invoiceId: string;
    quantity: string;
    supplierUnitPrice: string;
    purchaseOrderLineId: string | null;
  }>(
    ctx.client,
    `SELECT "invoiceId", quantity, "supplierUnitPrice", "purchaseOrderLineId"
     FROM "purchaseInvoiceLine"
     WHERE "companyId" = $1 AND "invoiceId" = ANY($2::text[])
     ORDER BY "createdAt", id`,
    [ctx.companyId, invoices.map((i) => i.id)]
  );
  const receipts = await postedReceiptLines(ctx);
  for (const invoice of invoices) {
    const postingDate = invoice.postingDate;
    if (!postingDate) {
      throw new Error(
        `Seed: purchase invoice ${invoice.invoiceId} has no postingDate`
      );
    }
    if (Number(invoice.exchangeRate ?? 1) !== 1) {
      throw new Error(
        `Seed: purchase invoice ${invoice.invoiceId} is not base currency — seeded GL is USD only`
      );
    }
    const journal = purchaseInvoiceJournal({
      invoiceReadableId: invoice.invoiceId,
      lines: lines
        .filter((l) => l.invoiceId === invoice.id)
        .map((l) => {
          const poLineId = l.purchaseOrderLineId;
          if (!poLineId) {
            throw new Error(
              `Seed: purchase invoice ${invoice.invoiceId} has a line with no purchase order line`
            );
          }
          const received = receipts.filter(
            (r) =>
              r.purchaseOrderLineId === poLineId && r.postingDate <= postingDate
          );
          return {
            quantity: Number(l.quantity),
            unitCost: Number(l.supplierUnitPrice),
            purchaseOrderLineId: poLineId,
            receivedQuantity: received.reduce(
              (sum, r) => sum + r.receivedQuantity,
              0
            ),
            receiptUnitCost: received[0]?.unitPrice ?? null
          };
        })
    });
    ctx.log(`journal — ${journal.description}`);
    const posted = await insertPostingJournal(ctx, posting, {
      journal,
      documentId: invoice.id,
      postingDate
    });
    if (invoice.status === "Voided") {
      await insertPostingJournal(ctx, posting, {
        journal: voidJournal(journal, invoice.invoiceId),
        documentId: invoice.id,
        postingDate,
        referencePrefix: posted.journalEntryId
      });
    }
  }
}

/**
 * Replay every stock movement in posting order. Receipts and opening stock
 * share the FIFO queue that shipments, returns and consumption draw from.
 */
export async function postInventoryDocuments(
  ctx: Ctx,
  posting: PostingContext
): Promise<void> {
  const receipts = await postedReceiptLines(ctx);
  const shipments = await rows<{
    shipmentId: string;
    shipmentReadableId: string;
    postingDate: string;
    shipmentLineId: string;
    itemId: string;
    shippedQuantity: string;
    itemTrackingType: string | null;
    replenishmentSystem: string | null;
    unitCost: string | null;
  }>(
    ctx.client,
    `SELECT s.id AS "shipmentId", s."shipmentId" AS "shipmentReadableId",
            s."postingDate"::text AS "postingDate", sl.id AS "shipmentLineId",
            sl."itemId", sl."shippedQuantity", i."itemTrackingType",
            i."replenishmentSystem", ic."unitCost"
     FROM shipment s
     JOIN "shipmentLine" sl ON sl."shipmentId" = s.id AND sl."companyId" = s."companyId"
     JOIN item i ON i.id = sl."itemId" AND i."companyId" = s."companyId"
     JOIN "itemCost" ic ON ic."itemId" = i.id AND ic."companyId" = s."companyId"
     WHERE s."companyId" = $1 AND s.status = 'Posted'
       AND s."sourceDocument" = 'Sales Order' AND sl."shippedQuantity" > 0
     ORDER BY s."postingDate", s."shipmentId", sl."createdAt", sl.id`,
    [ctx.companyId]
  );
  type Movement = {
    itemLedgerId: string;
    itemId: string;
    projectId: string | null;
    documentId: string | null;
    documentLineId: string | null;
    documentType:
      | Parameters<typeof movementJournal>[0]["documentType"]
      | "Project Transfer"
      | "Scrap";
    entryType: string;
    postingDate: string;
    quantity: string;
    comment: string | null;
    itemTrackingType: string | null;
    replenishmentSystem: string | null;
    unitCost: string;
    projectCost: string | null;
  };
  const movements = await rows<Movement>(
    ctx.client,
    `SELECT il.id AS "itemLedgerId", il."postingDate"::text AS "postingDate",
            il."itemId", il."projectId", il."documentType", il."entryType",
            il."documentId", il."documentLineId", il.quantity::text, il.comment,
            i."itemTrackingType", i."replenishmentSystem",
            ic."unitCost"::text, cl.cost::text AS "projectCost"
     FROM "itemLedger" il
     JOIN item i ON i.id = il."itemId" AND i."companyId" = il."companyId"
     JOIN "itemCost" ic ON ic."itemId" = i.id AND ic."companyId" = il."companyId"
     LEFT JOIN "costLedger" cl ON cl."companyId" = il."companyId"
       AND cl."projectId" = il."projectId" AND cl."itemId" = il."itemId"
       AND cl."documentId" = il.id AND cl."documentType" = 'Inventory Receipt'
     WHERE il."companyId" = $1 AND il.id = ANY($2::text[])
     ORDER BY il."postingDate", il."entryNumber"`,
    [ctx.companyId, ctx.refs.stockMovements]
  );

  type Layer = { quantity: number; cost: number; remaining: number };
  const layersByItem = new Map<string, Layer[]>();
  const layers: (Layer & { line: PostedReceiptLine })[] = [];
  const priced: (Layer & { movement: Movement })[] = [];
  const addLayer = (itemId: string, layer: Layer) => {
    const queue = layersByItem.get(itemId);
    if (queue) queue.push(layer);
    else layersByItem.set(itemId, [layer]);
  };
  const events = [
    ...receipts.map((line) => ({
      kind: "receipt" as const,
      date: line.postingDate,
      inbound: true,
      line
    })),
    ...shipments.map((row) => ({
      kind: "shipment" as const,
      date: row.postingDate,
      inbound: false,
      row
    })),
    ...movements.map((movement) => ({
      kind: "movement" as const,
      date: movement.postingDate,
      inbound: Number(movement.quantity) > 0,
      movement
    }))
  ].sort((a, b) =>
    a.date === b.date
      ? Number(b.inbound) - Number(a.inbound)
      : a.date < b.date
        ? -1
        : 1
  );
  const shipmentCosts = new Map<string, number>();
  for (const event of events) {
    if (event.kind === "movement") {
      const { movement } = event;
      if (movement.itemTrackingType === "Non-Inventory") continue;
      const quantity = Number(movement.quantity);
      const unitCost = Number(movement.unitCost);
      const cost = event.inbound
        ? quantity * unitCost
        : -consumeFifo(
            layersByItem.get(movement.itemId) ?? [],
            -quantity,
            unitCost
          );
      // A project's own opening layer never feeds common stock.
      const layer = {
        movement,
        quantity,
        cost:
          movement.projectCost == null
            ? round(cost)
            : Number(movement.projectCost),
        remaining: event.inbound ? quantity : 0
      };
      if (event.inbound && !movement.projectId)
        addLayer(movement.itemId, layer);
      priced.push(layer);
      continue;
    }
    if (event.kind === "receipt") {
      const { line } = event;
      if (line.itemTrackingType === "Non-Inventory") continue;
      const layer = {
        line,
        quantity: line.receivedQuantity,
        cost: line.receivedQuantity * line.unitPrice,
        remaining: line.receivedQuantity
      };
      layers.push(layer);
      addLayer(line.itemId, layer);
      continue;
    }
    const { row } = event;
    if (row.itemTrackingType === "Non-Inventory") continue;
    shipmentCosts.set(
      row.shipmentLineId,
      consumeFifo(
        layersByItem.get(row.itemId) ?? [],
        Number(row.shippedQuantity),
        Number(row.unitCost ?? 0)
      )
    );
  }

  for (const layer of layers) {
    await insertRow(ctx, "costLedger", {
      itemLedgerType: "Purchase",
      costLedgerType: "Direct Cost",
      adjustment: false,
      documentType: "Purchase Receipt",
      documentId: layer.line.receiptId,
      externalDocumentId: layer.line.externalDocumentId ?? undefined,
      itemId: layer.line.itemId,
      quantity: round(layer.quantity),
      nominalCost: round(layer.cost),
      cost: round(layer.cost),
      remainingQuantity: round(layer.remaining),
      supplierId: layer.line.supplierId ?? undefined,
      postingDate: layer.line.postingDate
    });
  }
  const receiptIds = [...new Set(receipts.map((r) => r.receiptId))];
  for (const receiptId of receiptIds) {
    const own = receipts.filter((r) => r.receiptId === receiptId);
    const first = own[0]!;
    const journal = receiptJournal({
      receiptReadableId: first.receiptReadableId,
      lines: own.map((r) => ({
        quantity: r.receivedQuantity,
        cost: r.receivedQuantity * r.unitPrice,
        purchaseOrderLineId: r.purchaseOrderLineId,
        replenishmentSystem: r.replenishmentSystem,
        itemTrackingType: r.itemTrackingType
      }))
    });
    ctx.log(`journal — ${journal.description}`);
    await insertPostingJournal(ctx, posting, {
      journal,
      documentId: receiptId,
      stock: true,
      postingDate: first.postingDate
    });
  }

  // One Sale row per item, not per line, as post-shipment writes.
  const shipmentIds = [...new Set(shipments.map((s) => s.shipmentId))];
  for (const shipmentId of shipmentIds) {
    const own = shipments.filter(
      (s) =>
        s.shipmentId === shipmentId && s.itemTrackingType !== "Non-Inventory"
    );
    if (own.length === 0) continue;
    const postingDate = own[0]!.postingDate;
    const byItem = new Map<string, { quantity: number; cost: number }>();
    for (const s of own) {
      const item = s.itemId;
      const prior = byItem.get(item) ?? { quantity: 0, cost: 0 };
      byItem.set(item, {
        quantity: prior.quantity + Number(s.shippedQuantity),
        cost: prior.cost + (shipmentCosts.get(s.shipmentLineId) ?? 0)
      });
    }
    for (const [itemId, total] of byItem) {
      await insertRow(ctx, "costLedger", {
        itemLedgerType: "Sale",
        costLedgerType: "Direct Cost",
        adjustment: false,
        documentType: "Sales Shipment",
        documentId: shipmentId,
        itemId,
        quantity: round(-total.quantity),
        cost: round(-total.cost),
        remainingQuantity: 0,
        postingDate
      });
    }
    const journal = shipmentJournal({
      shipmentReadableId: own[0]!.shipmentReadableId,
      lines: own.map((s) => ({
        quantity: Number(s.shippedQuantity),
        cost: shipmentCosts.get(s.shipmentLineId) ?? 0,
        shipmentLineId: s.shipmentLineId,
        replenishmentSystem: s.replenishmentSystem,
        itemTrackingType: s.itemTrackingType
      }))
    });
    ctx.log(`journal — ${journal.description}`);
    await insertPostingJournal(ctx, posting, {
      journal,
      documentId: shipmentId,
      stock: true,
      postingDate
    });
  }

  const hasOpeningJournal = ctx.dataset.accounting.journalEntries.some(
    (entry) => entry.sourceType === "Opening Balance"
  );
  for (const { movement, cost, quantity, remaining } of priced) {
    const { documentType, itemId, postingDate } = movement;
    // seedProjectStock wrote both transfer legs. Only the FIFO draw was missing.
    if (documentType === "Project Transfer") continue;
    const documentId = movement.documentId ?? movement.itemLedgerId;
    if (movement.projectCost == null) {
      await insertRow(ctx, "costLedger", {
        itemLedgerType:
          documentType === "Sales Return Receipt"
            ? "Sale"
            : documentType === "Purchase Return Shipment"
              ? "Purchase"
              : movement.entryType,
        costLedgerType: "Direct Cost",
        adjustment: false,
        documentType,
        documentId,
        itemId,
        quantity: round(quantity),
        nominalCost: cost,
        cost,
        remainingQuantity: round(remaining),
        postingDate
      });
    }
    // Common opening stock is already in the authored opening journal.
    if (
      documentType === "Inventory Receipt" &&
      !movement.projectId &&
      hasOpeningJournal
    )
      continue;
    if (!cost && (quantity >= 0 || documentType === "Scrap")) continue;
    const journal =
      documentType === "Scrap"
        ? scrapJournal({
            ...movement,
            description: movement.comment?.trim()
              ? `Scrap — ${movement.comment.trim()}`
              : "Scrap",
            quantity: -quantity,
            cost: -cost
          })
        : movementJournal({
            ...movement,
            documentType,
            documentLineReference:
              documentType === "Sales Return Receipt" && movement.documentLineId
                ? journalReference.to.receipt(movement.documentLineId)
                : documentType === "Purchase Return Shipment"
                  ? journalReference.to.shipment(documentId)
                  : undefined,
            quantity,
            cost
          });
    ctx.log(`journal — ${journal.description}`);
    await insertPostingJournal(ctx, posting, {
      journal,
      documentId,
      stock: true,
      postingDate
    });
  }
}

/** post-memo for every Posted memo still without a journal (tier 09's and the return credits). */
export async function postMemos(
  ctx: Ctx,
  posting: PostingContext
): Promise<void> {
  const memos = await rows<{
    id: string;
    memoId: string;
    direction: "Credit" | "Debit";
    customerId: string | null;
    amount: string;
    exchangeRate: string;
    postingDate: string | null;
    reasonAccount: string | null;
  }>(
    ctx.client,
    `SELECT id, "memoId", direction, "customerId", amount, "exchangeRate",
            "postingDate"::text AS "postingDate", "reasonAccount"
     FROM memo
     WHERE "companyId" = $1 AND status = 'Posted' AND "journalId" IS NULL
     ORDER BY "postingDate", "memoId"`,
    [ctx.companyId]
  );
  for (const memo of memos) {
    const reasonClass = memo.reasonAccount
      ? posting.classById.get(memo.reasonAccount)
      : undefined;
    if (!memo.postingDate || !memo.reasonAccount || !reasonClass) {
      throw new Error(
        `Seed: posted memo ${memo.memoId} needs a posting date and an active reason account`
      );
    }
    if (Number(memo.exchangeRate) !== 1) {
      throw new Error(`Seed: memo ${memo.memoId} is not base currency`);
    }
    const journal = memoJournal({
      memoReadableId: memo.memoId,
      documentId: memo.id,
      direction: memo.direction,
      isAR: memo.customerId !== null,
      amount: Number(memo.amount),
      reasonAccountClass: reasonClass
    });
    ctx.log(`journal — ${journal.description}`);
    const { id } = await insertPostingJournal(ctx, posting, {
      journal,
      documentId: memo.id,
      postingDate: memo.postingDate,
      reasonAccountId: memo.reasonAccount
    });
    await ctx.client.query(
      `UPDATE memo SET "journalId" = $1, "updatedBy" = $2
       WHERE id = $3 AND "companyId" = $4`,
      [id, ctx.userId, memo.id, ctx.companyId]
    );
  }
}

/** post-payment's journal for one Posted payment. */
export async function postPayment(
  ctx: Ctx,
  posting: PostingContext,
  args: {
    paymentId: string;
    paymentReadableId: string;
    type: "Receipt" | "Disbursement";
    amount: number;
    postingDate: string;
    applies: { targetId: string; amount: number }[];
  }
): Promise<void> {
  const journal = paymentJournal({
    paymentReadableId: args.paymentReadableId,
    documentId: args.paymentId,
    type: args.type,
    amount: args.amount,
    applies: args.applies
  });
  const { id } = await insertPostingJournal(ctx, posting, {
    journal,
    documentId: args.paymentId,
    postingDate: args.postingDate
  });
  await ctx.client.query(
    `UPDATE payment SET "journalId" = $1, "updatedBy" = $2
     WHERE id = $3 AND "companyId" = $4`,
    [id, ctx.userId, args.paymentId, ctx.companyId]
  );
}

/**
 * post-service-job `post-time` for every time entry tier 04 seeded (all are
 * closed): one Posted 'Service Job' journal per entry on the entry's day, Dr
 * the coverage account (Warranty: warrantyExpenseAccount; else
 * costOfServiceAccount, falling back to costOfGoodsSoldAccount) / Cr
 * laborAbsorptionAccount at hours × the cost rate. Each line names the entry
 * (`journalReference.to.serviceJobTime`) and carries the job's location when
 * a Location dimension is active.
 */
export async function postServiceJobTime(
  ctx: Ctx,
  posting: PostingContext
): Promise<void> {
  const jobs = ctx.dataset.sales.serviceJobs.filter(
    (job) => job.time.length > 0
  );
  if (jobs.length === 0) return;
  const [defaults] = await rows<{
    costOfServiceAccount: string | null;
    costOfGoodsSoldAccount: string | null;
    warrantyExpenseAccount: string | null;
    laborAbsorptionAccount: string | null;
  }>(
    ctx.client,
    `SELECT "costOfServiceAccount", "costOfGoodsSoldAccount",
            "warrantyExpenseAccount", "laborAbsorptionAccount"
     FROM "accountDefault" WHERE "companyId" = $1`,
    [ctx.companyId]
  );
  const expenseAccount = (
    accountId: string | null | undefined,
    role: string
  ) => {
    if (!accountId || posting.classById.get(accountId) !== "Expense") {
      throw new Error(
        `Seed: accountDefault.${role} must be an active Expense posting account`
      );
    }
    return accountId;
  };
  const [location] = await rows<{ id: string }>(
    ctx.client,
    `SELECT id FROM dimension
     WHERE "companyGroupId" = $1 AND active = true AND "entityType" = 'Location'
     ORDER BY id LIMIT 1`,
    [ctx.companyGroupId]
  );
  const unitCost = ctx.dataset.sales.serviceLaborRates.cost;
  const locationId = ctx.refs.locations.Plant ?? ctx.locationId;
  const laborAbsorption = expenseAccount(
    defaults?.laborAbsorptionAccount,
    "laborAbsorptionAccount"
  );

  for (const spec of jobs) {
    const jobId = need(ctx.refs.documents, `sj:${spec.key}`, "service job");
    const accountIds = {
      coverage:
        spec.coverage === "Warranty"
          ? expenseAccount(
              defaults?.warrantyExpenseAccount,
              "warrantyExpenseAccount"
            )
          : expenseAccount(
              defaults?.costOfServiceAccount ??
                defaults?.costOfGoodsSoldAccount,
              "costOfServiceAccount"
            ),
      laborAbsorption
    };
    for (const [index, entry] of spec.time.entries()) {
      const entryId = need(
        ctx.refs.misc,
        `sjt:${spec.key}:${index}`,
        "service job time"
      );
      const journal = serviceJobTimeJournal({
        serviceJobReadableId: need(ctx.refs.misc, `sj-readable:${spec.key}`),
        coverage: spec.coverage,
        unitCost,
        hours: entry.hours
      });
      if (journal.lines.length === 0) continue;
      assertBalanced(
        round(journal.lines.reduce((net, line) => net + line.amount, 0)),
        0,
        EPSILON,
        `${journal.description} journal`
      );
      const postingDate = workdayBefore(ctx.anchor, entry.workdaysBack);
      ctx.log(`journal — ${journal.description} (${postingDate})`);
      const journalEntryId = await nextJournalEntryId(ctx);
      const journalId = await insertId(ctx, "journal", {
        journalEntryId,
        accountingPeriodId: periodFor(posting, postingDate),
        description: journal.description,
        postingDate,
        sourceType: "Service Job",
        status: "Posted",
        postedAt: `${postingDate}T17:00:00Z`,
        postedBy: ctx.userId
      });
      for (const line of journal.lines) {
        const lineId = await insertId(ctx, "journalLine", {
          journalId,
          accountId: accountIds[line.account],
          description: line.description,
          amount: line.amount,
          quantity: 1,
          documentType: "Service Job",
          documentId: jobId,
          documentLineReference: journalReference.to.serviceJobTime(entryId),
          journalLineReference: `${journalEntryId}-1`
        });
        if (location) {
          await insertMaybe(ctx, "journalLineDimension", {
            journalLineId: lineId,
            dimensionId: location.id,
            valueId: locationId
          });
        }
      }
    }
  }
}
