// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A workflow's Update step, through PostgREST as the service role: the step's
// own checks are what keep it inside the company.
import {
  type CatalogAction,
  createWorkflowCatalog,
  CUSTOM_FIELD_PREFIX,
  entityValue,
  nullValue,
  primitiveValue,
  type RuntimeValue
} from "@carbon/ee/workflows";
import {
  clientRefusingWritesTo,
  type TwoCompanies
} from "@e2e/helpers/callers";
import { type Company, seed, USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { runUpdateAction } from "@packages/jobs/src/workflows/actions/update";
import { sql } from "kysely";

const action = (id: string) =>
  createWorkflowCatalog().getAction(id) as CatalogAction;

const jobId = (company: Company) => `${company.prefix}-job`;
const person = (company: Company) => `${company.prefix}-person`;
const NOTE = `${CUSTOM_FIELD_PREFIX}note`;
const BUYER = `${CUSTOM_FIELD_PREFIX}buyer`;

/** A job and a person in each company. */
async function rows(t: TwoCompanies) {
  for (const f of [t.company, t.otherCompany]) {
    await seed({ db: fixtureDatabase(f.db) }, async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("job")
        .values({
          id: jobId(f),
          jobId: jobId(f),
          itemId: f.partId,
          unitOfMeasureCode: "EA",
          locationId: f.locationId,
          deadlineType: "ASAP",
          dueDate: "2026-01-01",
          customFields: JSON.stringify({ note: "old", kept: "kept" }),
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("user")
        .values({
          id: person(f),
          email: `${person(f)}@example.com`,
          firstName: "Pat",
          lastName: "Doe"
        })
        .execute();
      await trx
        .insertInto("userToCompany")
        .values({
          userId: person(f),
          companyId: f.companyId,
          role: "employee"
        })
        .execute();
      await trx
        .insertInto("customerType")
        .values({
          id: `${f.prefix}-type`,
          name: "Retail",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
  }
}

const jobOf = (company: Company) =>
  company.db
    .selectFrom("job")
    .select([
      "dueDate",
      "deadlineType",
      "assignee",
      "customFields",
      "updatedBy"
    ])
    .where("id", "=", jobId(company))
    .executeTakeFirstOrThrow();

function update(
  t: TwoCompanies,
  inputs: Record<string, RuntimeValue>,
  { entity = "job", client = t.client } = {}
) {
  const declared = action(`${entity}.update`);
  return runUpdateAction({
    client,
    companyId: t.company.companyId,
    ownerId: person(t.company),
    entity,
    action: {
      ...declared,
      inputs: {
        ...declared.inputs,
        [NOTE]: { type: { kind: "primitive", of: "string" }, required: false },
        [BUYER]: { type: { kind: "entity", of: "user" }, required: false }
      }
    },
    inputs
  });
}

const ourJob = (t: TwoCompanies) => entityValue("job", jobId(t.company));
const text = (value: string) => primitiveValue("string", value);

/** A refusal, with neither company's job changed. */
async function expectRefused(
  t: TwoCompanies,
  inputs: Record<string, RuntimeValue>,
  error: string
) {
  const before = [await jobOf(t.company), await jobOf(t.otherCompany)];
  expect(await update(t, inputs)).toEqual({ ok: false, error });
  expect([await jobOf(t.company), await jobOf(t.otherCompany)]).toEqual(before);
}

test("writes the fields, stamped with the owner", async ({
  companies,
  company,
  otherCompany
}) => {
  await rows(companies);
  const theirs = await jobOf(otherCompany);
  expect(
    await update(companies, {
      job: ourJob(companies),
      dueDate: primitiveValue("date", "2026-08-01T00:00:00.000Z"),
      assignee: entityValue("user", person(company)),
      [NOTE]: text("new")
    })
  ).toEqual({
    ok: true,
    outputs: {
      record: { kind: "entity", of: "job", id: jobId(company) }
    },
    summary: "Updated 3 field(s)."
  });
  expect(await jobOf(company)).toEqual({
    dueDate: "2026-08-01",
    deadlineType: "ASAP",
    assignee: person(company),
    // Only the field named: one written beside it stays.
    customFields: { note: "new", kept: "kept" },
    updatedBy: person(company)
  });
  expect(await jobOf(otherCompany)).toEqual(theirs);
});

test("refuses another company's record", async ({
  companies,
  otherCompany
}) => {
  await rows(companies);
  for (const id of [jobId(otherCompany), "missing"]) {
    await expectRefused(
      companies,
      { job: entityValue("job", id), deadlineType: text("Hard Deadline") },
      "That job could not be read."
    );
  }
});

test("refuses a reference to another company's row", async ({
  companies,
  company,
  otherCompany
}) => {
  await rows(companies);
  const theirs = entityValue("user", person(otherCompany));
  await expectRefused(
    companies,
    { job: ourJob(companies), assignee: theirs },
    "The assignee you chose is not in this company."
  );
  // A custom field that names a user is a reference like any other.
  await expectRefused(
    companies,
    { job: ourJob(companies), [BUYER]: theirs },
    `The ${BUYER} you chose is not in this company.`
  );
  expect(
    await update(companies, {
      job: ourJob(companies),
      [BUYER]: entityValue("user", person(company))
    })
  ).toMatchObject({ ok: true });
});

// A customer's type is a plain string in the catalog, and its foreign key
// names the id alone: Postgres would take another company's.
test("refuses a reference the catalog types as text, to another company's row", async ({
  companies,
  company,
  otherCompany
}) => {
  await rows(companies);
  const customer = entityValue("customer", company.customerId);
  const typeOf = async () =>
    (
      await company.db
        .selectFrom("customer")
        .select("customerTypeId")
        .where("id", "=", company.customerId)
        .executeTakeFirstOrThrow()
    ).customerTypeId;

  expect(
    await update(
      companies,
      { customer, customerTypeId: text(`${otherCompany.prefix}-type`) },
      { entity: "customer" }
    )
  ).toEqual({
    ok: false,
    error: "The customerTypeId you chose is not in this company."
  });
  expect(await typeOf()).toBeNull();

  expect(
    await update(
      companies,
      { customer, customerTypeId: text(`${company.prefix}-type`) },
      { entity: "customer" }
    )
  ).toMatchObject({ ok: true });
  expect(await typeOf()).toBe(`${company.prefix}-type`);
});

test("refuses a value the column does not allow", async ({ companies }) => {
  await rows(companies);
  await expectRefused(
    companies,
    { job: ourJob(companies), deadlineType: text("Whenever") },
    '"Whenever" is not a valid deadlineType.'
  );
});

test("needs a record to update", async ({ companies }) => {
  await rows(companies);
  await expectRefused(
    companies,
    { job: nullValue(), deadlineType: text("Hard Deadline") },
    "This step needs a record to update."
  );
});

test("a value that resolves to nothing clears a column that can be empty, and leaves one that cannot", async ({
  companies,
  company
}) => {
  await rows(companies);
  expect(
    await update(companies, {
      job: ourJob(companies),
      dueDate: nullValue(),
      deadlineType: nullValue(),
      [NOTE]: nullValue()
    })
  ).toMatchObject({ ok: true, summary: "Updated 2 field(s)." });
  expect(await jobOf(company)).toMatchObject({
    dueDate: null,
    deadlineType: "ASAP",
    customFields: { note: null, kept: "kept" }
  });
});

test("answers a refused write as it comes back", async ({ companies }) => {
  await rows(companies);
  expect(
    await update(
      companies,
      { job: ourJob(companies), deadlineType: text("Hard Deadline") },
      { client: clientRefusingWritesTo("job") }
    )
  ).toEqual({ ok: false, error: "refused" });
  expect(
    await update(
      companies,
      { job: ourJob(companies), [NOTE]: text("new") },
      { client: clientRefusingWritesTo("rpc/workflow_merge_custom_fields") }
    )
  ).toEqual({ ok: false, error: "refused" });
});
