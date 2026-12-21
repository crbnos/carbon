// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The journal is booked as the system, past RLS, so the function itself refuses a target
// outside the group, and in one transaction, so a refused write takes no journal number.
import { Permissions } from "@carbon/database/access";
import { type callersOf, keyCaller } from "@tests/helpers/callers";
import { type Company, insertCompany, seed } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import * as accounting from "~/modules/accounting/accounting.server";

/** A second company in the company's group, to book against. */
async function partnerOf(company: Company) {
  const id = `${company.prefix}-company-2`;
  await seed(company, (trx) =>
    insertCompany(
      trx,
      {
        prefix: `${company.prefix}-2`,
        companyId: id,
        groupId: company.groupId
      },
      { joinsGroup: true }
    )
  );
  return id;
}

const intercompanyInput = (
  company: Company,
  targetCompanyId: string,
  description: string
) => ({
  targetCompanyId,
  amount: 125,
  currencyCode: "USD",
  description,
  debitAccountId: company.account("receivables"),
  creditAccountId: company.account("sales"),
  postingDate: company.today
});

async function nextJournalNumber(company: Company) {
  const row = await company.db
    .selectFrom("sequence")
    .select("next")
    .where("table", "=", "journalEntry")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.next);
}

async function journalsNamed(
  company: Company,
  targetCompanyId: string,
  description: string
) {
  return company.db
    .selectFrom("journal")
    .select(["id", "companyId", "journalEntryId"])
    .where("description", "=", `IC: ${description}`)
    .where("companyId", "in", [company.companyId, targetCompanyId])
    .execute();
}

/** An employee holding Intercompany Create and nothing else, whose client
 *  RLS holds to that page: it cannot write `journal`. */
async function intercompanyOnly(
  as: ReturnType<typeof callersOf>,
  company: Company
) {
  return as.employee(
    { "accounting.intercompany": ["view", "create"] },
    {
      caller: await keyCaller(
        company,
        Permissions.Accounting.Intercompany.Create
      )
    }
  );
}

test("a user with only Intercompany Create saves a transaction and takes one journal number", async ({
  as,
  company
}) => {
  const target = await partnerOf(company);
  const before = await nextJournalNumber(company);

  const result = await accounting.createIntercompanyTransaction(
    await intercompanyOnly(as, company),
    // A source another caller sends is ignored: it books in the current company.
    { ...intercompanyInput(company, target, "saved"), sourceCompanyId: target }
  );

  expect(result).toBeOk();
  expect(await nextJournalNumber(company)).toBe(before + 1);
  const journals = await journalsNamed(company, target, "saved");
  expect(journals).toHaveLength(1);
  expect(journals[0]!.companyId).toBe(company.companyId);
  const saved = await company.db
    .selectFrom("intercompanyTransaction")
    .select(["sourceCompanyId", "targetCompanyId", "status"])
    .where("id", "=", result.unwrap().id)
    .where("companyGroupId", "=", company.groupId)
    .executeTakeFirstOrThrow();
  expect(saved).toEqual({
    sourceCompanyId: company.companyId,
    targetCompanyId: target,
    status: "Unmatched"
  });

  // Natural-signed: a debit to an Asset and a credit to Revenue are both +125.
  const lines = await company.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journals[0]!.id)
    .where("companyId", "=", company.companyId)
    .orderBy("accountId")
    .execute();
  expect(
    Object.fromEntries(lines.map((row) => [row.accountId, Number(row.amount)]))
  ).toEqual({
    [company.account("receivables")]: 125,
    [company.account("sales")]: 125
  });
  const control = await company.db
    .selectFrom("intercompanyEliminationLine")
    .select(["accountId", "amount"])
    .where("intercompanyTransactionId", "=", result.unwrap().id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(control.map((row) => [row.accountId, Number(row.amount)])).toEqual([
    [company.account("receivables"), 125]
  ]);
});

type Override = (
  company: Company,
  other: Company
) => Partial<ReturnType<typeof intercompanyInput>>;

test.for<[string, "validation" | "notFound", Override]>([
  [
    "the current company as the target",
    "validation",
    (company) => ({ targetCompanyId: company.companyId })
  ],
  [
    "the same account on both lines",
    "validation",
    (company) => ({ creditAccountId: company.account("receivables") })
  ],
  [
    "an account of another company group",
    "notFound",
    (_, other) => ({ debitAccountId: other.account("bank") })
  ],
  [
    "a target company of another group",
    "notFound",
    (_, other) => ({ targetCompanyId: other.companyId })
  ]
])(
  "refuses %s and takes no number",
  async ([name, category, override], { as, company, otherCompany }) => {
    const target = await partnerOf(company);
    const before = await nextJournalNumber(company);
    const description = `refused ${name}`;

    const result = await accounting.createIntercompanyTransaction(
      await intercompanyOnly(as, company),
      {
        ...intercompanyInput(company, target, description),
        ...override(company, otherCompany)
      }
    );

    expect(result).toBeRefused({ category });
    expect(await nextJournalNumber(company)).toBe(before);
    expect(await journalsNamed(company, target, description)).toEqual([]);
  }
);

test("a write refused part-way leaves no journal and takes no number", async ({
  as,
  company,
  db
}) => {
  const target = await partnerOf(company);
  const ctx = await intercompanyOnly(as, company);
  const before = await nextJournalNumber(company);

  // The last write, after the journal and its number, is refused.
  const result = await withRefusedWrites(
    db,
    "intercompanyEliminationLine",
    sql`"companyId" = ${sql.lit(company.companyId)}`,
    () =>
      accounting.createIntercompanyTransaction(
        ctx,
        intercompanyInput(company, target, "rolled back")
      )
  );

  expect(result).toBeRefused({
    cause: expect.objectContaining({ code: "44000" })
  });
  expect(await nextJournalNumber(company)).toBe(before);
  expect(await journalsNamed(company, target, "rolled back")).toEqual([]);
});
