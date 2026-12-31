// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The Paperless Parts job, run whole: a quote.sent event makes a quote from
// the Paperless Parts quote it names. An import that cannot finish leaves no
// quote and no mapping, and reports why; replaying the event once the quote
// can be imported imports it; replaying a finished import reports it exists.
// Only Paperless Parts' API is stood in for, by the quote number it is asked
// for: every write is the job's own, to the test's database.

import { paperlessPartsFunction } from "@carbon/jobs/paperless-parts";
import { InngestTestEngine } from "@inngest/test";
import { type Company, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeAll, vi } from "vitest";

/** The quotes Paperless Parts answers with, by quote number. */
const paperlessQuotes = new Map<number, unknown>();

beforeAll(() => {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const quoteNumber = /^\/quotes\/public\/(\d+)$/.exec(url.pathname)?.[1];
    if (url.hostname !== "api.paperlessparts.com") return network(input, init);
    const quote = quoteNumber && paperlessQuotes.get(Number(quoteNumber));
    return quote
      ? Response.json(quote)
      : Response.json({ message: "Not found" }, { status: 404 });
  }) satisfies typeof fetch);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** Larger than NUMERIC(10, 2) holds once the import turns minutes into seconds. */
const OVERFLOWING_MINUTES = 2_000_000;

/** The Paperless Parts account every test quote's contact belongs to. */
const ACCOUNT_ID = 9001;

/** The company's Paperless Parts integration: quotes keep Paperless Parts'
 *  number, so the test needs no quote sequence. The account is the company's
 *  customer, as an earlier import would have mapped it. */
const connectPaperlessParts = (company: Company) =>
  seedBatch(company, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "paperless-parts",
        companyId: company.companyId,
        active: true,
        metadata: { usePaperlessOrderNumber: true }
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "customer",
        entityId: company.customerId,
        integration: "paperlessPartsId",
        externalId: String(ACCOUNT_ID),
        companyId: company.companyId
      })
      .execute();
  });

/** A Paperless Parts quote for one made bracket, its contact on an account,
 *  the bracket's cutting operation taking `setupMinutes` to set up. */
function paperlessQuote(
  company: Company,
  { number, setupMinutes }: { number: number; setupMinutes: number }
) {
  return {
    uuid: `${company.prefix}-quote-${number}`,
    number,
    contact: {
      id: number,
      first_name: "Pat",
      last_name: "Buyer",
      email: `pat-${number}@${company.prefix}.invalid`,
      account: { id: ACCOUNT_ID, name: "Buyer" }
    },
    quote_items: [
      {
        type: "automatic",
        export_controlled: true,
        components: [
          {
            id: "1",
            part_uuid: `${company.prefix}-bracket-${number}`,
            part_number: `${company.prefix}-BRACKET-${number}`,
            part_name: "Bracket",
            is_root_component: true,
            export_controlled: true,
            type: "manufactured",
            quantities: [{ quantity: 10, unit_price: 12.5, lead_time: 10 }],
            shop_operations: [
              {
                category: "operation",
                name: `${company.prefix} Cut`,
                setup_time: setupMinutes,
                runtime: 2,
                position: 1
              }
            ]
          }
        ]
      }
    ]
  };
}

/** Runs the job on the quote.sent event for quote `number`. */
async function sendQuote(company: Company, number: number) {
  const { result, error } = await new InngestTestEngine({
    function: paperlessPartsFunction
  }).execute({
    events: [
      {
        name: "carbon/paperless-parts",
        data: {
          apiKey: "test",
          companyId: company.companyId,
          payload: {
            type: "quote.sent",
            created: "2026-12-28T00:00:00Z",
            object: "quote",
            data: {
              uuid: `${company.prefix}-quote-${number}`,
              number,
              status: "outstanding",
              created: "2026-12-28T00:00:00Z",
              expired: false,
              due_date: null,
              erp_code: null,
              metadata: {},
              priority: null,
              tax_rate: null,
              estimator: null,
              sent_date: "2026-12-28T00:00:00Z",
              contact_id: number,
              rfq_number: null,
              quote_items: [],
              quote_notes: null,
              salesperson: null,
              expired_date: null,
              private_notes: null,
              revision_number: null,
              supporting_files: [],
              export_controlled: true,
              send_from_facility: "",
              request_for_quote_id: null,
              digital_last_viewed_on: null,
              manual_rfq_received_date: null,
              authenticated_pdf_quote_url: null
            }
          }
        }
      }
    ]
  });
  if (error) throw error;
  return result;
}

/** The quote with Paperless Parts' number, with its line count and mapping. */
async function importedQuote(company: Company, number: number) {
  const quotes = await company.db
    .selectFrom("quote")
    .select(["id"])
    .where("quoteId", "=", String(number))
    .where("companyId", "=", company.companyId)
    .execute();
  const lines = await company.db
    .selectFrom("quoteLine")
    .innerJoin("quote", "quote.id", "quoteLine.quoteId")
    .select("quoteLine.id")
    .where("quote.quoteId", "=", String(number))
    .where("quote.companyId", "=", company.companyId)
    .execute();
  const mappings = await company.db
    .selectFrom("externalIntegrationMapping")
    .select("metadata")
    .where("entityType", "=", "quote")
    .where("externalId", "=", `${company.prefix}-quote-${number}`)
    .where("companyId", "=", company.companyId)
    .execute();
  return {
    quotes: quotes.length,
    lines: lines.length,
    mappings: mappings.map((mapping) => mapping.metadata)
  };
}

test("a quote import that cannot finish leaves no quote and no mapping, and its replay imports it", async ({
  company
}) => {
  await connectPaperlessParts(company);
  paperlessQuotes.set(
    7001,
    paperlessQuote(company, { number: 7001, setupMinutes: OVERFLOWING_MINUTES })
  );

  const failed = await sendQuote(company, 7001);

  expect({ result: failed, left: await importedQuote(company, 7001) }).toEqual({
    result: {
      success: false,
      message: expect.stringMatching(
        /^Failed to insert quote lines: .*numeric field overflow/
      )
    },
    left: { quotes: 0, lines: 0, mappings: [] }
  });

  // Paperless Parts' quote is fixed, and the event replayed.
  paperlessQuotes.set(
    7001,
    paperlessQuote(company, { number: 7001, setupMinutes: 30 })
  );

  const replayed = await sendQuote(company, 7001);

  expect({
    result: replayed,
    imported: await importedQuote(company, 7001)
  }).toEqual({
    result: {
      success: true,
      message: "Quote sent event processed successfully"
    },
    imported: { quotes: 1, lines: 1, mappings: [{ import: "finished" }] }
  });
});

test("replaying a finished quote import reports it exists, and imports nothing more", async ({
  company
}) => {
  await connectPaperlessParts(company);
  paperlessQuotes.set(
    7002,
    paperlessQuote(company, { number: 7002, setupMinutes: 30 })
  );
  await sendQuote(company, 7002);

  const replayed = await sendQuote(company, 7002);

  expect({
    result: replayed,
    imported: await importedQuote(company, 7002)
  }).toEqual({
    result: { success: true, message: "Quote already exists" },
    imported: { quotes: 1, lines: 1, mappings: [{ import: "finished" }] }
  });
});
