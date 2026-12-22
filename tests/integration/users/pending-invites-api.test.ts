// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The API sees invited people as the Users pages do. No policy lets a caller
// read `invite`, which holds invite codes, so these reads run as the system.

import { type callersOf, keyCaller } from "@tests/helpers/callers";
import { type Company, USER } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import * as users from "~/modules/users/users.server";

/** A person the company invited, whose invite is still pending. */
async function invitee(f: Company) {
  const id = `${f.prefix}-invitee`;
  const email = `${id}@example.com`;
  const typeId = `${f.prefix}-welder`;
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("user")
      .values({ id, email, firstName: "Pat", lastName: "Invitee" })
      .execute();
    await trx
      .insertInto("employeeType")
      .values({ id: typeId, name: "Welder", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("group")
      .values({ id: typeId, name: "Welder", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id,
        employeeTypeId: typeId,
        companyId: f.companyId,
        active: false
      })
      .execute();
    await trx
      .insertInto("invite")
      .values({
        id,
        code: id,
        email,
        role: "employee",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { id, email };
}

type Ctx = Parameters<typeof users.getEmployees>[0];

/** An API key RLS holds to View on `page`, and nothing else. */
const viewerOf = async (
  as: ReturnType<typeof callersOf>,
  company: Company,
  page: "users.accounts" | "people.employees"
) =>
  as.apiKey(
    { [page]: ["view"] },
    { caller: await keyCaller(company, { [page]: "View" }) }
  );

test("an accounts viewer lists an invited employee as Invited", async ({
  as,
  company,
  otherCompany
}) => {
  const invited = await invitee(company);
  const elsewhere = await invitee(otherCompany);

  const read = await users.getEmployees(
    await viewerOf(as, company, "users.accounts"),
    {}
  );
  const rows = read.isOk() ? read.value.rows : [];
  expect(
    rows
      .filter((row) => [invited.id, elsewhere.id].includes(row.id ?? ""))
      .map(({ id, email, status }) => ({ id, email, status }))
  ).toEqual([{ id: invited.id, email: invited.email, status: "Invited" }]);
});

test("an accounts viewer reads an invited employee's record as Invited", async ({
  as,
  company
}) => {
  const invited = await invitee(company);

  const read = await users.getEmployee(
    await viewerOf(as, company, "users.accounts"),
    { id: invited.id }
  );
  expect(
    read.isOk() && {
      id: read.value.id,
      email: read.value.email,
      status: read.value.status
    }
  ).toEqual({ id: invited.id, email: invited.email, status: "Invited" });
});

test("an accounts viewer reads the company's pending invites and no other's", async ({
  as,
  company,
  otherCompany
}) => {
  const invited = await invitee(company);
  await invitee(otherCompany);

  const read = await users.getUnrevokedInviteEmails(
    await viewerOf(as, company, "users.accounts"),
    {}
  );
  expect(read.isOk() && read.value.map(({ email }) => email)).toEqual([
    invited.email
  ]);
});

test.for([
  ["employee list", (ctx: Ctx) => users.getEmployees(ctx, {})],
  ["employee record", (ctx: Ctx) => users.getEmployee(ctx, { id: USER })],
  ["pending invite list", (ctx: Ctx) => users.getUnrevokedInviteEmails(ctx, {})]
] as const)(
  "a key without Users Accounts View is refused the %s",
  async ([, read], { as, company }) => {
    expect(
      await read(await viewerOf(as, company, "people.employees"))
    ).toBeRefused({ category: "forbidden", status: 403 });
  }
);
