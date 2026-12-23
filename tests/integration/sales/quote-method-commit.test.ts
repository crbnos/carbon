// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A quote's method changes only while the quote is Draft: a sent quote's
// price was quoted from that method (.ai/specs/2026-12-09-methods-editor-redesign.md).

import type { Database } from "@carbon/database";
import { type Company, seed, USER } from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { commitMethodRows } from "~/modules/items/items.service";

type QuoteStatus = Database["public"]["Enums"]["quoteStatus"];

/** A quote in `status` whose line's method has one operation. */
async function quoteMethod(company: Company, key: string, status: QuoteStatus) {
  const id = (part: string) => `${company.prefix}-${key}-${part}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id: id("quote"),
        quoteId: `Q-${company.prefix}-${key}`,
        customerId: company.customerId,
        status,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: id("line"),
        quoteId: id("quote"),
        itemId: company.assemblyId,
        description: "Assembly",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteMakeMethod")
      .values({
        id: id("method"),
        quoteId: id("quote"),
        quoteLineId: id("line"),
        itemId: company.assemblyId,
        companyId: company.companyId,
        createdBy: USER
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: id("process"),
        name: `Cut ${company.prefix} ${key}`,
        defaultStandardFactor: "Hours/Piece",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const { id: quoteMakeMethodId } = await company.db
    .selectFrom("quoteMakeMethod")
    .select("id")
    .where("quoteLineId", "=", id("line"))
    .executeTakeFirstOrThrow();
  await seed(company, (trx) =>
    trx
      .insertInto("quoteOperation")
      .values({
        id: id("operation"),
        quoteId: id("quote"),
        quoteLineId: id("line"),
        quoteMakeMethodId,
        processId: id("process"),
        description: "Cut",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );

  const ctx = systemServiceOf(
    { db: company.db, companyId: company.companyId, userId: USER },
    company.companyId
  );
  return {
    rename: (description: string) =>
      commitMethodRows(ctx, {
        type: "quote",
        on: { entity: "operation", id: id("operation") },
        changes: [
          {
            op: "update",
            entity: "operation",
            id: id("operation"),
            fields: { description }
          }
        ],
        message: "Rename operation"
      }),
    revisions: () =>
      company.db
        .selectFrom("methodRevision")
        .select("revision")
        .where("companyId", "=", company.companyId)
        .where("quoteMakeMethodId", "=", quoteMakeMethodId)
        .execute()
  };
}

test("a write to a sent quote's method is refused and makes no revision", async ({
  company
}) => {
  const quote = await quoteMethod(company, "sent", "Sent");

  const result = await quote.rename("Saw");

  expect(result).toMatchObject({
    category: "rule",
    cause: { ok: false, error: "method_not_editable" }
  });
  expect(await quote.revisions()).toEqual([]);
});

test("a write to a draft quote's method makes its first revision", async ({
  company
}) => {
  const quote = await quoteMethod(company, "draft", "Draft");

  const result = await quote.rename("Saw");

  expect(result).toMatchObject({ ok: true, revision: 1 });
  expect(await quote.revisions()).toEqual([{ revision: 1 }]);
});
