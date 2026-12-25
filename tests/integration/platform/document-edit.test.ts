// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Saving a document's edits, carrying them to a quote revision, who may
// preview a template on a record, and what a template route refuses.
//
import {
  type CollectedValues,
  DEFAULT_DOCUMENT_SETTINGS,
  type DocumentBlock,
  type DocumentSettings,
  resolveTemplate
} from "@packages/documents/src/template";
import {
  getDocumentEdit,
  getPrintedDocument
} from "@packages/lib/src/document-edit.server";
import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { callRoute } from "@tests/helpers/route";
import { employeeSession } from "@tests/helpers/session";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";
import {
  type GetMethodResult,
  getMethod
} from "~/modules/production/production.service";
import {
  saveDocumentEdit,
  saveDocumentTemplate
} from "~/modules/settings/settings.server";
// The ERP as it runs: a refused loader answers 403 in place (`loadersRefuseInPlace`).
import "~/modules/carbon.server";
import { saveDocumentEditRow } from "~/modules/settings/settings.service";
import { action as templatePreview } from "~/routes/x+/templates+/$type.preview";
import { loader as templateValues } from "~/routes/x+/templates+/$type.values";

// The gateway knows the local stack's anonymous key, not the stub the app holds.
beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("apikey") === "test") {
      headers.set("apikey", localEnv().SUPABASE_ANON_KEY!);
    }
    return network(input, { ...init, headers });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const titled = (title: string) => ({
  blocks: {},
  settings: { text: { title } }
});

test("a locked record refuses a save and keeps what it had", async ({
  company,
  db
}) => {
  const { jobId } = await createJob(company);
  const key = {
    companyId: company.companyId,
    documentType: "jobTraveler" as const,
    documentId: jobId,
    userId: USER
  };
  const notes = { type: "doc", content: [] };

  expect(
    await saveDocumentEditRow(db, { ...key, edit: titled("Open"), notes })
  ).toBe("saved");

  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Cancelled" })
      .where("id", "=", jobId)
      .execute()
  );
  expect(
    await saveDocumentEditRow(db, {
      ...key,
      edit: titled("After the lock"),
      notes: { type: "doc", content: [{ type: "paragraph" }] }
    })
  ).toBe("locked");

  const edit = await db
    .selectFrom("documentEdit")
    .select("settings")
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", jobId)
    .executeTakeFirstOrThrow();
  const job = await db
    .selectFrom("job")
    .select("notes")
    .where("id", "=", jobId)
    .executeTakeFirstOrThrow();
  expect(edit.settings).toEqual({ text: { title: "Open" } });
  expect(job.notes).toEqual(notes);

  expect(
    await saveDocumentEditRow(db, {
      ...key,
      documentId: "no-such-job",
      edit: titled("Gone")
    })
  ).toBe("notFound");
});

test("a save on a locked record is refused as locked, before validation", async ({
  as,
  company
}) => {
  const { jobId } = await createJob(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Cancelled" })
      .where("id", "=", jobId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  const traveler = resolveTemplate("jobTraveler", null);
  const operations = traveler.blocks.find((b) => b.id === "operations")!;

  // An added built-in block alone would be refused as invalid: the lock answers first.
  const result = await saveDocumentEdit(
    as.employee({ "production.jobs": "all" }),
    {
      documentType: "jobTraveler",
      documentId: jobId,
      blocks: [...traveler.blocks, { ...operations, id: "moreOperations" }],
      settings: traveler.settings
    }
  );

  expect(result).toBeRefused({
    category: "rule",
    message: "This document is locked."
  });
});

test("a template stores no text that equals its default", async ({
  as,
  company,
  db
}) => {
  const traveler = resolveTemplate("jobTraveler", null);
  const blocks = traveler.blocks.map((block) =>
    block.id === "jobDetails"
      ? { ...block, text: { jobId: "Job ID:", partId: "Part:" } }
      : block
  );

  const result = await saveDocumentTemplate(
    as.employee({ "settings.documentTemplates": "all" }),
    {
      documentType: "jobTraveler",
      blocks,
      theme: traveler.theme,
      settings: {
        ...traveler.settings,
        text: { title: "Job Traveler", salesOrderPrefix: "" }
      }
    }
  );

  expect(result).toBeOk({ documentType: "jobTraveler" });
  const stored = await db
    .selectFrom("documentTemplate")
    .select(["blocks", "settings"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "jobTraveler")
    .executeTakeFirstOrThrow();
  expect(
    (stored.blocks as DocumentBlock[]).find((b) => b.id === "jobDetails")?.text
  ).toEqual({ partId: "Part:" });
  // An empty text prints nothing, which is not the default.
  expect((stored.settings as DocumentSettings).text).toEqual({
    salesOrderPrefix: ""
  });
});

test("a document keeps its added section, order and header parts, and prints them", async ({
  company,
  client,
  db
}) => {
  const { jobId } = await createJob(company);
  const key = {
    companyId: company.companyId,
    documentType: "jobTraveler" as const,
    documentId: jobId
  };
  const order = ["header", "added", "jobDetails", "operations", "notes"];
  const edit = {
    blocks: {},
    settings: {
      added: [
        {
          id: "added",
          type: "richText" as const,
          visible: true,
          content: { type: "doc", content: [] }
        }
      ],
      order,
      headerOptions: { showLogo: false }
    }
  };
  expect(await saveDocumentEditRow(db, { ...key, edit, userId: USER })).toBe(
    "saved"
  );

  expect(await getDocumentEdit(client, key)).toEqual(edit);
  const { template: printed } = await getPrintedDocument(client, key);
  expect(printed.blocks.map((block) => block.id)).toEqual(order);
  expect(printed.settings.headerOptions).toEqual({ showLogo: false });
});

test("a document prints with its company's formats until its template or the document sets its own", async ({
  company,
  client,
  db
}) => {
  const { jobId } = await createJob(company);
  const key = {
    companyId: company.companyId,
    documentType: "jobTraveler" as const,
    documentId: jobId
  };
  const printed = async () => (await getPrintedDocument(client, key)).formats;

  expect(await printed()).toEqual({
    language: "en",
    dateFormat: "MMM d, yyyy",
    numberFormat: "1,234.56"
  });

  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({
        language: "de",
        dateFormat: "dd.MM.yyyy",
        numberFormat: "1.234,56"
      })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .insertInto("documentTemplate")
      .values({
        companyId: company.companyId,
        documentType: "jobTraveler",
        settings: JSON.stringify({
          ...DEFAULT_DOCUMENT_SETTINGS,
          formats: { language: "fr", dateFormat: "yyyy-MM-dd" }
        }),
        createdBy: USER
      })
      .execute();
  });
  expect(
    await saveDocumentEditRow(db, {
      ...key,
      edit: { blocks: {}, settings: { formats: { language: "en" } } },
      userId: USER
    })
  ).toBe("saved");

  expect(await printed()).toEqual({
    language: "en",
    dateFormat: "yyyy-MM-dd",
    numberFormat: "1.234,56"
  });
});

test("a revision keeps each line's changed values, even on identical lines", async ({
  company,
  db
}) => {
  const quoteId = `${company.prefix}-quote`;
  const lineIds = [`${company.prefix}-line-a`, `${company.prefix}-line-b`];
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("sequence")
      .values({
        table: "quote",
        name: "Quote",
        prefix: "Q-",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: company.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    for (const id of lineIds) {
      await trx
        .insertInto("quoteLine")
        .values({
          id,
          quoteId,
          itemId: company.partId,
          itemType: "Part",
          description: "Same words on both lines",
          methodType: "Pull from Inventory",
          unitOfMeasureCode: "EA",
          quantity: [1],
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  const valueEdits = {
    rows: {
      [`line:${lineIds[0]}`]: { "line.description": "First" },
      [`line:${lineIds[1]}`]: { "line.description": "Second" }
    }
  };
  await saveDocumentEditRow(db, {
    companyId: company.companyId,
    documentType: "quote",
    documentId: quoteId,
    userId: USER,
    edit: { blocks: {}, settings: { valueEdits } }
  });

  const copy = async (targetId: string) => {
    const copied = await getMethod(company.service, {
      sourceId: quoteId,
      targetId,
      type: "quoteToQuote"
    });
    return (copied as GetMethodResult).newQuoteId!;
  };

  const revision = await copy(quoteId);
  const lines = await db
    .selectFrom("quoteLine")
    .select("id")
    .where("quoteId", "=", revision)
    .execute();
  const edit = await db
    .selectFrom("documentEdit")
    .select("settings")
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "quote")
    .where("documentId", "=", revision)
    .executeTakeFirstOrThrow();
  const rows = (
    edit.settings as {
      valueEdits: { rows: Record<string, Record<string, string>> };
    }
  ).valueEdits.rows;
  expect(Object.keys(rows).sort()).toEqual(
    lines.map((line) => `line:${line.id}`).sort()
  );
  expect(
    Object.values(rows)
      .map((row) => row["line.description"])
      .sort()
  ).toEqual(["First", "Second"]);

  const newQuote = await copy("");
  expect(
    await db
      .selectFrom("documentEdit")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("documentId", "=", newQuote)
      .executeTakeFirst()
  ).toBeUndefined();
});

/** A sales order of the company: a document type the preview picker offers. */
async function createSalesOrder(company: Company) {
  const id = `${company.prefix}-so`;
  const readableId = `${company.prefix}-SO-1`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id,
        salesOrderId: readableId,
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id, companyId: company.companyId })
      .execute();
  });
  return { id, readableId };
}

const templateEditGrant = {
  module: "Settings",
  page: "settings.documentTemplates",
  level: "Edit"
} as const;

/** What the preview values route answers: the printed order number, or the redirect it threw. */
async function previewValues(
  headers: Record<string, string>,
  previewId: string | null
) {
  const search = previewId ? `?previewId=${previewId}` : "";
  try {
    const result = (await callRoute(
      templateValues,
      new Request(`http://localhost/x/templates/salesOrder/values${search}`, {
        headers
      }),
      { params: { type: "salesOrder" } }
    )) as { data: { data: CollectedValues } };
    return { orderNumber: result.data.data.document["order.number"] };
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    return {
      status: thrown.status,
      location: thrown.headers.get("Location")
    };
  }
}

// A draft can reword or hide anything, so printing one on a record is editing
// that record's document.
test("a template preview on a record needs Edit on the record's own page", async ({
  company
}) => {
  const order = await createSalesOrder(company);
  const { headers } = await employeeSession(company, [templateEditGrant]);

  expect(await previewValues(headers, order.id)).toEqual({
    status: 403,
    location: null
  });
  // The sample needs no record permission.
  expect(await previewValues(headers, null)).toEqual({
    orderNumber: "SO-001042"
  });
});

test("a template preview prints the picked record for who may edit its document", async ({
  company
}) => {
  const order = await createSalesOrder(company);
  const { headers } = await employeeSession(company, [
    templateEditGrant,
    { module: "Sales", page: "sales.salesOrders", level: "Edit" }
  ]);

  expect(await previewValues(headers, order.id)).toEqual({
    orderNumber: order.readableId
  });
});

/** The status a route answered with, returned or thrown. */
async function answeredStatus(run: () => Promise<unknown>) {
  try {
    const result = await run();
    return (result as { init?: ResponseInit | null }).init?.status ?? 200;
  } catch (thrown) {
    if (!(thrown instanceof Response)) throw thrown;
    return thrown.status;
  }
}

test("a template route answers 404 for a document type that does not exist", async ({
  company
}) => {
  const { headers } = await employeeSession(company, [templateEditGrant]);

  expect(
    await answeredStatus(() =>
      callRoute(
        templateValues,
        new Request("http://localhost/x/templates/notADocument/values", {
          headers
        }),
        { params: { type: "notADocument" } }
      )
    )
  ).toBe(404);
});

test("a template preview refuses a draft whose blocks are missing or not JSON", async ({
  company
}) => {
  const { headers } = await employeeSession(company, [templateEditGrant]);
  const { theme, settings } = resolveTemplate("salesOrder", null);
  const preview = (blocks: string | null) => {
    const form = new FormData();
    if (blocks !== null) form.set("blocks", blocks);
    form.set("theme", JSON.stringify(theme));
    form.set("settings", JSON.stringify(settings));
    return answeredStatus(() =>
      callRoute(
        templatePreview,
        new Request("http://localhost/x/templates/salesOrder/preview", {
          method: "POST",
          headers,
          body: form
        }),
        { params: { type: "salesOrder" } }
      )
    );
  };

  expect(await preview(null)).toBe(422);
  expect(await preview("{not json")).toBe(422);
});
