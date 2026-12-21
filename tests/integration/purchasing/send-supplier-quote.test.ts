// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sending a supplier quote gives it a share link and stamps it sent before
// the email goes out: an email that cannot be queued is reported, and the
// quote stays sent.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  USER,
  seedBatch,
  withEmail
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sendSupplierQuoteToSupplier } from "~/modules/purchasing/purchasing.server";

/** A supplier quote for the part, a supplier contact with an email address,
 *  the buyer who sends it, and Email set up to send it with. */
async function quoteToSend(company: Company) {
  const { prefix, companyId } = company;
  const ids = {
    quote: `${prefix}-sq`,
    sender: `${prefix}-buyer`,
    contact: `${prefix}-contact`,
    supplierContact: `${prefix}-supplier-contact`
  };
  const emails = {
    sender: `${prefix}-buyer@example.com`,
    contact: `${prefix}-sam@example.com`
  };
  await withoutTriggers(company.db, (trx) =>
    trx
      .insertInto("user")
      .values({
        id: ids.sender,
        email: emails.sender,
        firstName: "Bea",
        lastName: "Buyer",
        active: true
      })
      .execute()
  );
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("contact")
      .values({
        id: ids.contact,
        firstName: "Sam",
        email: emails.contact,
        companyId
      })
      .execute();
    await trx
      .insertInto("supplierContact")
      .values({
        id: ids.supplierContact,
        supplierId: company.supplierId,
        contactId: ids.contact,
        companyId
      })
      .execute();
    await trx
      .insertInto("supplierQuote")
      .values({
        id: ids.quote,
        supplierQuoteId: "SQ-1",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplierQuoteLine")
      .values({
        supplierQuoteId: ids.quote,
        itemId: company.partId,
        description: "Bracket",
        companyId,
        createdBy: USER
      })
      .execute();
  });
  await withEmail(company);
  return { ids, emails };
}

type QuoteToSend = Awaited<ReturnType<typeof quoteToSend>>;

const PURCHASING = { purchasing: "all" } as const;

const send = (ctx: ServiceContext, { ids }: QuoteToSend) =>
  sendSupplierQuoteToSupplier(ctx, {
    supplierQuoteId: ids.quote,
    notification: "Email",
    supplierContact: ids.supplierContact
  });

const stampOf = (company: Company, { ids }: QuoteToSend) =>
  company.db
    .selectFrom("supplierQuote")
    .select(["externalLinkId", "updatedBy"])
    .where("id", "=", ids.quote)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

const emailsOf = (company: Company) =>
  receivedEvents({ companyId: company.companyId })
    .filter((event) => event.name === "carbon/send-email")
    .map((event) => event.data.to);

test("an emailed quote is sent to the contact and the sender, with its share link", async ({
  as,
  company
}) => {
  const quote = await quoteToSend(company);

  const result = await send(
    as.employee(PURCHASING, { userId: quote.ids.sender }),
    quote
  );

  expect(result).toBeOk({ supplierQuoteId: quote.ids.quote });
  expect(await stampOf(company, quote)).toEqual({
    externalLinkId: expect.any(String),
    updatedBy: quote.ids.sender
  });
  expect(emailsOf(company)).toEqual([
    [quote.emails.sender, quote.emails.contact]
  ]);
});

test("an emailed quote copies the CC and blind-copies the BCC", async ({
  as,
  company
}) => {
  const quote = await quoteToSend(company);

  const result = await sendSupplierQuoteToSupplier(
    as.employee(PURCHASING, { userId: quote.ids.sender }),
    {
      supplierQuoteId: quote.ids.quote,
      notification: "Email",
      supplierContact: quote.ids.supplierContact,
      cc: ["buyer@ours.test"],
      bcc: ["records@ours.test"]
    }
  );

  expect(result).toBeOk({ supplierQuoteId: quote.ids.quote });
  expect(
    receivedEvents({ companyId: company.companyId })
      .filter((event) => event.name === "carbon/send-email")
      .map(({ data }) => ({ cc: data.cc, bcc: data.bcc }))
  ).toEqual([{ cc: ["buyer@ours.test"], bcc: ["records@ours.test"] }]);
});

test("an email that cannot be queued is refused, and the quote stays sent", async ({
  as,
  company
}) => {
  const quote = await quoteToSend(company);

  const result = await refusingEvents({ companyId: company.companyId }, () =>
    send(as.employee(PURCHASING, { userId: quote.ids.sender }), quote)
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to send email"
  });
  expect(await stampOf(company, quote)).toEqual({
    externalLinkId: expect.any(String),
    updatedBy: quote.ids.sender
  });
  expect(emailsOf(company)).toEqual([]);
});
