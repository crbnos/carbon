// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import { round } from "@carbon/database/precision";
import { createMappingService } from "@carbon/ee/accounting";
import {
  isPostedRampBill,
  RAMP_VOIDED_BILL_ENTITY,
  rampBillMatchesInvoice
} from "@carbon/ee/ramp.server";
import { type Insertable, type Kysely, sql } from "kysely";
import { buildRampBillPurchaseOrderLines } from "./ramp-sync-bill-po";

export type RampBillLine = {
  /** Null on an order line whose type takes no account. */
  accountId: string | null;
  costCenterId: string | null;
  projectId: string | null;
  projectElementId?: string | null;
  amount: number;
  description: string | null;
  purchaseOrderLineId?: string;
  quantity?: number;
};

export type RampBillDraft = {
  companyId: string;
  sourceId: string;
  supplierId: string;
  supplierReference: string;
  currencyCode: string;
  exchangeRate: number;
  decimals: number;
  totalAmount: number;
  dateIssued: string | null;
  dateDue: string | null;
  lines: RampBillLine[];
  purchaseOrderId?: string;
  memo?: string;
  /** The bill's remote id, when it is not a payment request's. */
  carbonBornInvoiceId?: string | null;
  /** What the bill's mapping remembers once this invoice is the bill's. */
  mappingMetadata?: Record<string, unknown>;
};

/**
 * The source lock protects the entire Draft, including its mapping, not merely
 * the final insert. The reference lock also prevents two distinct Ramp ids from
 * claiming the same legacy invoice. External posting happens AFTER this commit.
 */
export async function stageOrResumeRampBill(
  db: Kysely<KyselyDatabase>,
  args: RampBillDraft
) {
  if (
    !args.lines.length ||
    !Number.isFinite(args.totalAmount) ||
    args.totalAmount <= 0
  ) {
    throw new Error("Ramp bill requires coded lines and a positive total");
  }
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ramp:bill:${args.companyId}:${args.sourceId}`}, 0))`.execute(
      tx
    );
    if (args.supplierReference) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ramp:bill-reference:${args.companyId}:${args.supplierId}:${args.supplierReference}`}, 0))`.execute(
        tx
      );
    }
    const mapping = createMappingService(tx, args.companyId);
    const invoiceOf = (id: string | null | undefined) =>
      id
        ? tx
            .selectFrom("purchaseInvoice")
            .selectAll()
            .where("id", "=", id)
            .where("companyId", "=", args.companyId)
            .forUpdate()
            .executeTakeFirst()
        : undefined;
    let mappedId = await mapping.getEntityId("ramp", args.sourceId, "bill");
    let existing = await invoiceOf(mappedId);
    // Only a Draft can be deleted, so a mapping to a missing invoice names a
    // deleted Draft: release it, and the bill stages again.
    if (mappedId && !existing) {
      await mapping.unlink("bill", mappedId, "ramp");
      mappedId = null;
    }
    // Whoever creates a bill writes its remote id. It names a Carbon invoice
    // only when this company has one with that id; any other value came from
    // another system, and the bill is staged like one entered in Ramp.
    const carbonBorn = mappedId
      ? undefined
      : await invoiceOf(args.carbonBornInvoiceId);
    existing ??= carbonBorn;
    const explicitId = mappedId ?? carbonBorn?.id;
    if (!existing && args.supplierReference) {
      const candidates = await tx
        .selectFrom("purchaseInvoice")
        .selectAll()
        .where("companyId", "=", args.companyId)
        .where("supplierId", "=", args.supplierId)
        .where("supplierReference", "=", args.supplierReference)
        // An invoice voided because this bill changed is not the bill's.
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom("externalIntegrationMapping as voided")
                .select("voided.id")
                .whereRef("voided.entityId", "=", "purchaseInvoice.id")
                .whereRef("voided.companyId", "=", "purchaseInvoice.companyId")
                .where("voided.integration", "=", "ramp")
                .where("voided.entityType", "=", RAMP_VOIDED_BILL_ENTITY)
                .where("voided.externalId", "=", args.sourceId)
            )
          )
        )
        .limit(2)
        .forUpdate()
        .execute();
      if (candidates.length > 1)
        throw new Error(
          "Ambiguous legacy Ramp bill invoices; reconcile manually"
        );
      existing = candidates[0];
    }
    if (existing) {
      if (!explicitId && existing.status !== "Draft") {
        throw new Error(
          `${existing.invoiceId} already has this bill's number. If it is the same invoice, open it and choose Link to Ramp bill. If it is not, correct the number on one of them.`
        );
      }
      if (existing.status !== "Draft" && !isPostedRampBill(existing.status)) {
        throw new Error(
          `Ramp bill invoice is ${existing.status}, not safely postable`
        );
      }
      const differs = [
        existing.supplierId !== args.supplierId && "supplier",
        existing.currencyCode !== args.currencyCode && "currency",
        !rampBillMatchesInvoice(
          {
            supplierReference: existing.supplierReference,
            invoiceNumber: existing.invoiceId
          },
          args.supplierReference
        ) && "invoice number"
      ].filter(Boolean);
      if (differs.length > 0) {
        throw new Error(
          `Existing Ramp bill invoice identity or currency does not match: its ${differs.join(", ")} differs from the Ramp bill`
        );
      }
      const otherSource = await mapping.getExternalId(
        "bill",
        existing.id,
        "ramp"
      );
      if (otherSource && otherSource !== args.sourceId)
        throw new Error("Invoice is already linked to a different Ramp bill");
      if (
        !mappedId &&
        existing.status === "Draft" &&
        (existing.createdBy !== "system" || existing.postingDate || carbonBorn)
      ) {
        throw new Error(
          `Draft ${existing.invoiceId} already has this bill's number. Post it and link it to the Ramp bill, or delete it.`
        );
      }
      const delivery = await tx
        .selectFrom("purchaseInvoiceDelivery")
        .selectAll()
        .where("id", "=", existing.id)
        .where("companyId", "=", args.companyId)
        .executeTakeFirst();
      const lines = await tx
        .selectFrom("purchaseInvoiceLine")
        .selectAll()
        .where("invoiceId", "=", existing.id)
        .where("companyId", "=", args.companyId)
        .orderBy("sortOrder")
        .execute();
      const total = lines.reduce(
        (sum, line) =>
          sum +
          Number(line.quantity) * Number(line.supplierUnitPrice) +
          Number(line.supplierShippingCost) +
          Number(line.supplierTaxAmount),
        Number(delivery?.supplierShippingCost ?? 0)
      );
      if (
        !delivery ||
        !lines.length ||
        round(total, args.decimals) !== args.totalAmount
      ) {
        throw new Error(
          "Existing Ramp bill invoice is incomplete or its total differs from Ramp"
        );
      }
      if (existing.status === "Draft") {
        const reconciled = args.purchaseOrderId
          ? await buildRampBillPurchaseOrderLines(tx, args, existing.id)
          : undefined;
        // A legacy Draft is adopted only if its complete coded/provenance shape
        // matches this source. Never select an arbitrary Draft attached to a PO.
        if (
          Number(delivery.supplierShippingCost) !== 0 ||
          lines.length !== args.lines.length ||
          lines.some((line, index) => {
            const expected = args.lines[index]!;
            const poLine = reconciled?.lines[index];
            const provenance = [
              "itemId",
              "assetId",
              "locationId",
              "storageUnitId",
              "jobOperationId",
              "purchaseUnitOfMeasureCode",
              "inventoryUnitOfMeasureCode"
            ] as const;
            return (
              line.accountId !== expected.accountId ||
              line.costCenterId !== expected.costCenterId ||
              line.projectId !== expected.projectId ||
              line.invoiceLineType !==
                (poLine?.invoiceLineType ?? "G/L Account") ||
              round(Number(line.quantity)) !==
                round(Number(poLine?.quantity ?? 1)) ||
              line.conversionFactor !==
                (poLine?.invoiceLineType ? poLine.conversionFactor : 1) ||
              provenance.some(
                (field) => line[field] !== (poLine?.[field] ?? null)
              ) ||
              line.purchaseOrderId !==
                (args.purchaseOrderId && expected.purchaseOrderLineId
                  ? args.purchaseOrderId
                  : null) ||
              line.purchaseOrderLineId !==
                (expected.purchaseOrderLineId ?? null) ||
              round(
                Number(line.quantity) * Number(line.supplierUnitPrice),
                args.decimals
              ) !== expected.amount ||
              Number(line.supplierTaxAmount) !== 0 ||
              Number(line.supplierShippingCost) !== 0
            );
          })
        )
          throw new Error(
            "Existing Draft does not match the complete Ramp bill lines"
          );
      }
      // This link replaces the mapping's metadata. A link made by hand loses
      // its marker here, so it cannot be removed once the sync accepts it
      // (`unlinkRampBillFromInvoice`).
      await mapping.link("bill", existing.id, "ramp", args.sourceId, {
        createdBy: "system",
        metadata: args.mappingMetadata
      });
      return {
        invoiceRowId: existing.id,
        status: existing.status,
        created: false
      };
    }

    // Stage only covered PO lines, reproducing the converter's provenance in
    // this transaction. Calling the convert edge here cannot atomically persist
    // the source mapping and would leave an unidentifiable Draft after a crash.
    const po = args.purchaseOrderId
      ? await buildRampBillPurchaseOrderLines(tx, args)
      : undefined;
    const interaction = await tx
      .insertInto("supplierInteraction")
      .values({ companyId: args.companyId, supplierId: args.supplierId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const sequence = await sql<{
      value: string;
    }>`SELECT get_next_sequence('purchaseInvoice', ${args.companyId}) as value`.execute(
      tx
    );
    const invoiceId = sequence.rows[0]?.value;
    if (!invoiceId) throw new Error("Failed to generate Ramp invoice number");
    const invoice = await tx
      .insertInto("purchaseInvoice")
      .values({
        ...po?.header,
        invoiceId,
        status: "Draft",
        supplierId: args.supplierId,
        supplierReference: args.supplierReference,
        currencyCode: args.currencyCode,
        exchangeRate: args.exchangeRate,
        dateIssued: args.dateIssued,
        dateDue: args.dateDue,
        supplierInteractionId: interaction.id,
        companyId: args.companyId,
        createdBy: "system",
        ...(args.memo
          ? { internalNotes: JSON.stringify({ content: args.memo }) }
          : {})
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await tx
      .insertInto("purchaseInvoiceDelivery")
      .values({
        ...po?.delivery,
        id: invoice.id,
        companyId: args.companyId,
        supplierShippingCost: 0
      })
      .execute();
    const rows: Insertable<KyselyDatabase["purchaseInvoiceLine"]>[] =
      args.lines.map((line, index) => ({
        ...po?.lines[index],
        invoiceId: invoice.id,
        companyId: args.companyId,
        createdBy: "system",
        invoiceLineType: po?.lines[index]?.invoiceLineType ?? "G/L Account",
        accountId: line.accountId,
        costCenterId: line.costCenterId,
        projectId: line.projectId,
        projectElementId: line.projectElementId ?? null,
        description: line.description,
        quantity: po?.lines[index]?.quantity ?? 1,
        supplierUnitPrice: po?.lines[index]?.supplierUnitPrice ?? line.amount,
        supplierShippingCost: 0,
        supplierTaxAmount: 0,
        taxPercent: 0,
        exchangeRate: args.exchangeRate,
        sortOrder: index + 1
      }));
    await tx.insertInto("purchaseInvoiceLine").values(rows).execute();
    const total = await sql<{
      amount: string;
    }>`SELECT sum("quantity" * "supplierUnitPrice") AS amount
      FROM "purchaseInvoiceLine" WHERE "invoiceId" = ${invoice.id} AND "companyId" = ${args.companyId}`.execute(
      tx
    );
    if (
      round(Number(total.rows[0]?.amount), args.decimals) !== args.totalAmount
    ) {
      throw new Error(
        "Staged invoice does not exactly reconcile to the Ramp bill total"
      );
    }
    await mapping.link("bill", invoice.id, "ramp", args.sourceId, {
      createdBy: "system",
      metadata: args.mappingMetadata
    });
    return {
      invoiceRowId: invoice.id,
      status: "Draft" as const,
      created: true
    };
  });
}
