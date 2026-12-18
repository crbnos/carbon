// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rental agreement's invoice edit, against the live database: the sample
// invoice its editor prints, keyed by unit so a saved wording finds the unit,
// and the copy each drafted invoice takes of it.

import { seed } from "@tests/helpers/company";
import { createRental, type Rental } from "@tests/helpers/rental";
import { expect, test } from "@tests/helpers/test";
import {
  createRentalInvoices,
  draftEarlyRentalInvoice,
  getRentalAgreementSampleInvoiceLines,
  previewEarlyRentalInvoice
} from "~/modules/sales/sales.service";
import { invokePosting } from "~/modules/shared/shared.service";

const WORDING = "Monthly rental, includes servicing";

/** Save the agreement's invoice edit: `row` on the given unit's rent line. */
async function saveAgreementEdit(
  f: Pick<Rental, "db" | "companyId">,
  agreementId: string,
  lineId: string,
  row: Record<string, string> = { "line.description": WORDING },
  document?: Record<string, string>
) {
  await f.db
    .insertInto("documentEdit")
    .values({
      companyId: f.companyId,
      documentType: "rentalAgreementInvoice",
      documentId: agreementId,
      settings: {
        valueEdits: { document, rows: { [`line:${lineId}`]: row } }
      },
      createdBy: "system"
    })
    .onConflict((oc) =>
      oc
        .columns(["companyId", "documentType", "documentId"])
        .doUpdateSet((eb) => ({ settings: eb.ref("excluded.settings") }))
    )
    .execute();
}

/** The settings of a drafted invoice's own edit, or undefined with none. */
async function invoiceEditOf(f: Rental, invoiceId: string) {
  const row = await f.db
    .selectFrom("documentEdit")
    .select("settings")
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "salesInvoice")
    .where("documentId", "=", invoiceId)
    .executeTakeFirst();
  return row?.settings;
}

/** A drafted invoice's lines in print order. */
function linesOf(f: Rental, invoiceId: string) {
  return f.db
    .selectFrom("salesInvoiceLine")
    .select(["id", "rentalAgreementLineId", "rentalLineType", "description"])
    .where("companyId", "=", f.companyId)
    .where("invoiceId", "=", invoiceId)
    .orderBy("sortOrder")
    .execute();
}

/** The daily run on 2026-10-05: bills October. Returns the one invoice id. */
async function runDaily(f: Rental) {
  const result = await invokePosting(
    f.ctx,
    "create-rental-invoices",
    { asOf: "2026-10-05" },
    createRentalInvoices
  );
  expect(result.error).toBeNull();
  expect(result.data!.failures).toEqual([]);
  expect(result.data!.invoices).toHaveLength(1);
  return result.data!.invoices[0]!.invoiceId;
}

test("the sample invoice has one rent line per unit, keyed by the unit, with its next period", async ({
  db
}) => {
  const f = await createRental(db, { units: 2, endDate: "2026-12-31" });

  const sample = await getRentalAgreementSampleInvoiceLines(f.db, {
    companyId: f.companyId,
    rentalAgreementId: f.agreementId
  });

  // September is invoiced; October is each unit's earliest Pending period.
  expect(sample).toEqual({
    asOf: "2026-10-01",
    lines: [
      {
        id: f.lineIds[0],
        rentalAgreementLineId: f.lineIds[0],
        rentalLineType: "Rent",
        description:
          "Oct 1, 2026 – Oct 31, 2026 · 31 days — Scissor lift 1 SN-1",
        periodText: "Oct 1, 2026 – Oct 31, 2026 · 31 days",
        unitPrice: 300,
        taxPercent: 0,
        taxCodeId: null
      },
      {
        id: f.lineIds[1],
        rentalAgreementLineId: f.lineIds[1],
        rentalLineType: "Rent",
        description:
          "Oct 1, 2026 – Oct 31, 2026 · 31 days — Scissor lift 2 SN-2",
        periodText: "Oct 1, 2026 – Oct 31, 2026 · 31 days",
        unitPrice: 300,
        taxPercent: 0,
        taxCodeId: null
      }
    ]
  });
});

test("the daily run drafts an invoice whose Unit A rent line prints the agreement's wording with its period (not the unit again) below, and Unit B prints Carbon's text", async ({
  db
}) => {
  const f = await createRental(db, { units: 2 });
  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!);

  const invoiceId = await runDaily(f);
  const unitA = (await linesOf(f, invoiceId)).find(
    (line) => line.rentalAgreementLineId === f.lineIds[0]
  );

  expect(await invoiceEditOf(f, invoiceId)).toEqual({
    valueEdits: {
      rows: {
        [`line:${unitA!.id}`]: {
          "line.description": WORDING,
          "line.details": "Oct 1, 2026 – Oct 31, 2026 · 31 days"
        }
      }
    }
  });
});

test("an early invoice of 3 periods puts the wording on each of Unit A's rent lines, each with its own period", async ({
  db
}) => {
  const f = await createRental(db, { endDate: "2026-12-31" });
  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!);

  const args = {
    companyId: f.companyId,
    userId: "system",
    today: "2026-10-05",
    rentalAgreementId: f.agreementId,
    periods: 3
  };
  const preview = await previewEarlyRentalInvoice(f.db, args);
  const drafted = await draftEarlyRentalInvoice(f.db, {
    ...args,
    fromPeriodStart: preview.firstPeriodStart,
    creditMemoRefusal: () => null
  });
  const lines = await linesOf(f, drafted.invoiceId!);
  expect(lines).toHaveLength(3);

  const periods = [
    "Oct 1, 2026 – Oct 31, 2026 · 31 days",
    "Nov 1, 2026 – Nov 30, 2026 · 30 days",
    "Dec 1, 2026 – Dec 31, 2026 · 31 days"
  ];
  expect(await invoiceEditOf(f, drafted.invoiceId!)).toEqual({
    valueEdits: {
      rows: Object.fromEntries(
        lines.map((line, i) => [
          `line:${line.id}`,
          { "line.description": WORDING, "line.details": periods[i] }
        ])
      )
    }
  });
});

// Each invoice prints every saved row value; its dates are its own.
test("the daily run copies every saved row value, keeps the user's Line Details and drops a saved Issue Date and Due Date", async ({
  db
}) => {
  const f = await createRental(db);
  const row = {
    "line.description": WORDING,
    "line.details": "Site 4",
    "line.customerPartId": "CUST-01"
  };
  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!, row, {
    "invoice.dateIssued": "Sep 1, 2026",
    "invoice.dateDue": "Sep 30, 2026",
    "invoice.customerReference": "PO 77"
  });

  const invoiceId = await runDaily(f);
  const [unitA] = await linesOf(f, invoiceId);

  expect(await invoiceEditOf(f, invoiceId)).toEqual({
    valueEdits: {
      document: { "invoice.customerReference": "PO 77" },
      rows: { [`line:${unitA!.id}`]: row }
    }
  });
});

test("a charge line keeps Carbon's text", async ({ db }) => {
  const f = await createRental(db, {
    charges: [{ chargeDate: "2026-10-03", amount: 50 }]
  });
  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!);

  const invoiceId = await runDaily(f);
  const lines = await linesOf(f, invoiceId);
  expect(lines.map((line) => line.rentalLineType)).toEqual(["Rent", "Charge"]);

  const settings = (await invoiceEditOf(f, invoiceId)) as {
    valueEdits: { rows: Record<string, unknown> };
  };
  expect(Object.keys(settings.valueEdits.rows)).toEqual([
    `line:${lines[0]!.id}`
  ]);
});

test("an agreement with no edit drafts an invoice with no edit", async ({
  db
}) => {
  const f = await createRental(db);

  const invoiceId = await runDaily(f);

  expect(await invoiceEditOf(f, invoiceId)).toBeUndefined();
});

test("changing the agreement's edit leaves an invoice already drafted as it was", async ({
  db
}) => {
  const f = await createRental(db);
  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!);
  const invoiceId = await runDaily(f);
  const before = await invoiceEditOf(f, invoiceId);

  await saveAgreementEdit(f, f.agreementId, f.lineIds[0]!, {
    "line.description": "Weekly rental"
  });

  expect(await invoiceEditOf(f, invoiceId)).toEqual(before);
});

test("deleting the agreement deletes its invoice edit", async ({ db }) => {
  const f = await createRental(db);
  const draftId = `${f.agreementId}-draft`;
  await seed(f, (trx) =>
    trx
      .insertInto("rentalAgreement")
      .values({
        id: draftId,
        rentalAgreementId: "RA-DRAFT",
        customerId: f.customerId,
        locationId: f.locationId,
        currencyCode: "USD",
        discountRate: 0,
        startDate: "2026-09-01",
        billingCycle: "Calendar Month",
        billingTiming: "Advance",
        status: "Draft",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute()
  );
  await saveAgreementEdit(f, draftId, "any-unit");

  await seed(f, (trx) =>
    trx
      .deleteFrom("rentalAgreement")
      .where("id", "=", draftId)
      .where("companyId", "=", f.companyId)
      .execute()
  );

  const left = await f.db
    .selectFrom("documentEdit")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "rentalAgreementInvoice")
    .where("documentId", "=", draftId)
    .execute();
  expect(left).toEqual([]);
});

test("changing a line's unit drops that line's wording, and keeps the other lines'", async ({
  db
}) => {
  const f = await createRental(db, { units: 2 });
  const [lineA, lineB] = f.lineIds;
  await f.db
    .insertInto("documentEdit")
    .values({
      companyId: f.companyId,
      documentType: "rentalAgreementInvoice",
      documentId: f.agreementId,
      settings: {
        valueEdits: {
          rows: {
            [`line:${lineA}`]: { "line.description": WORDING },
            [`line:${lineB}`]: { "line.description": "Weekly rental" }
          }
        }
      },
      createdBy: "system"
    })
    .execute();
  const unit = await f.db
    .selectFrom("fixedAsset")
    .select(["fixedAssetClassId", "locationId", "itemId"])
    .where("id", "=", f.fixedAssetIds[0]!)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const swapped = `${f.fixedAssetIds[0]}-swapped`;
  await seed(f, (trx) =>
    trx
      .insertInto("fixedAsset")
      .values({
        ...unit,
        id: swapped,
        fixedAssetId: `${f.fixedAssetReadableIds[0]}-S`,
        name: "Scissor lift swapped",
        status: "Active",
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute()
  );

  await f.db
    .updateTable("rentalAgreementLine")
    .set({ fixedAssetId: swapped })
    .where("id", "=", lineA!)
    .where("companyId", "=", f.companyId)
    .execute();

  const edit = await f.db
    .selectFrom("documentEdit")
    .select("settings")
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "rentalAgreementInvoice")
    .where("documentId", "=", f.agreementId)
    .executeTakeFirstOrThrow();
  expect(edit.settings).toEqual({
    valueEdits: {
      rows: { [`line:${lineB}`]: { "line.description": "Weekly rental" } }
    }
  });
});
