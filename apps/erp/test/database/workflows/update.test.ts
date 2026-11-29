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
import { sql } from "kysely";
import { expect } from "vitest";
import { runUpdateAction } from "@packages/jobs/src/workflows/actions/update";
import { type Fixture, seed, USER } from "../fixtures/always-post";
import {
  clientRefusingWritesTo,
  type TwoCompanies,
  twoCompanyTest
} from "../two-companies";

const action = (id: string) =>
  createWorkflowCatalog().getAction(id) as CatalogAction;

const jobId = (f: Fixture) => `${f.prefix}-job`;
const person = (f: Fixture) => `${f.prefix}-person`;
const NOTE = `${CUSTOM_FIELD_PREFIX}note`;
const BUYER = `${CUSTOM_FIELD_PREFIX}buyer`;

/** A job and a person in each company. */
async function rows(t: TwoCompanies) {
  for (const f of [t.ours, t.theirs]) {
    await seed(f, async (trx) => {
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

const jobOf = (f: Fixture) =>
  f.db
    .selectFrom("job")
    .select(["dueDate", "deadlineType", "assignee", "customFields", "updatedBy"])
    .where("id", "=", jobId(f))
    .executeTakeFirstOrThrow();

function update(
  t: TwoCompanies,
  inputs: Record<string, RuntimeValue>,
  { entity = "job", client = t.client } = {}
) {
  const declared = action(`${entity}.update`);
  return runUpdateAction({
    client,
    companyId: t.ours.companyId,
    ownerId: person(t.ours),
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

const ourJob = (t: TwoCompanies) => entityValue("job", jobId(t.ours));
const text = (value: string) => primitiveValue("string", value);

/** A refusal, with neither company's job changed. */
async function expectRefused(
  t: TwoCompanies,
  inputs: Record<string, RuntimeValue>,
  error: string
) {
  const before = [await jobOf(t.ours), await jobOf(t.theirs)];
  expect(await update(t, inputs)).toEqual({ ok: false, error });
  expect([await jobOf(t.ours), await jobOf(t.theirs)]).toEqual(before);
}

twoCompanyTest("writes the fields, stamped with the owner", async (t) => {
  await rows(t);
  const theirs = await jobOf(t.theirs);
  expect(
    await update(t, {
      job: ourJob(t),
      dueDate: primitiveValue("date", "2026-08-01T00:00:00.000Z"),
      assignee: entityValue("user", person(t.ours)),
      [NOTE]: text("new")
    })
  ).toEqual({
    ok: true,
    outputs: { record: { kind: "entity", of: "job", id: jobId(t.ours) } },
    summary: "Updated 3 field(s)."
  });
  expect(await jobOf(t.ours)).toEqual({
    dueDate: "2026-08-01",
    deadlineType: "ASAP",
    assignee: person(t.ours),
    // Only the field named: one written beside it stays.
    customFields: { note: "new", kept: "kept" },
    updatedBy: person(t.ours)
  });
  expect(await jobOf(t.theirs)).toEqual(theirs);
});

twoCompanyTest("refuses another company's record", async (t) => {
  await rows(t);
  for (const id of [jobId(t.theirs), "missing"]) {
    await expectRefused(
      t,
      { job: entityValue("job", id), deadlineType: text("Hard Deadline") },
      "That job could not be read."
    );
  }
});

twoCompanyTest("refuses a reference to another company's row", async (t) => {
  await rows(t);
  const theirs = entityValue("user", person(t.theirs));
  await expectRefused(
    t,
    { job: ourJob(t), assignee: theirs },
    "The assignee you chose is not in this company."
  );
  // A custom field that names a user is a reference like any other.
  await expectRefused(
    t,
    { job: ourJob(t), [BUYER]: theirs },
    `The ${BUYER} you chose is not in this company.`
  );
  expect(
    await update(t, {
      job: ourJob(t),
      [BUYER]: entityValue("user", person(t.ours))
    })
  ).toMatchObject({ ok: true });
});

// A customer's type is a plain string in the catalog, and its foreign key
// names the id alone: Postgres would take another company's.
twoCompanyTest(
  "refuses a reference the catalog types as text, to another company's row",
  async (t) => {
    await rows(t);
    const customer = entityValue("customer", t.ours.customerId);
    const typeOf = async () =>
      (
        await t.ours.db
          .selectFrom("customer")
          .select("customerTypeId")
          .where("id", "=", t.ours.customerId)
          .executeTakeFirstOrThrow()
      ).customerTypeId;

    expect(
      await update(
        t,
        { customer, customerTypeId: text(`${t.theirs.prefix}-type`) },
        { entity: "customer" }
      )
    ).toEqual({
      ok: false,
      error: "The customerTypeId you chose is not in this company."
    });
    expect(await typeOf()).toBeNull();

    expect(
      await update(
        t,
        { customer, customerTypeId: text(`${t.ours.prefix}-type`) },
        { entity: "customer" }
      )
    ).toMatchObject({ ok: true });
    expect(await typeOf()).toBe(`${t.ours.prefix}-type`);
  }
);

twoCompanyTest("refuses a value the column does not allow", async (t) => {
  await rows(t);
  await expectRefused(
    t,
    { job: ourJob(t), deadlineType: text("Whenever") },
    '"Whenever" is not a valid deadlineType.'
  );
});

twoCompanyTest("needs a record to update", async (t) => {
  await rows(t);
  await expectRefused(
    t,
    { job: nullValue(), deadlineType: text("Hard Deadline") },
    "This step needs a record to update."
  );
});

twoCompanyTest(
  "a value that resolves to nothing clears a column that can be empty, and leaves one that cannot",
  async (t) => {
    await rows(t);
    expect(
      await update(t, {
        job: ourJob(t),
        dueDate: nullValue(),
        deadlineType: nullValue(),
        [NOTE]: nullValue()
      })
    ).toMatchObject({ ok: true, summary: "Updated 2 field(s)." });
    expect(await jobOf(t.ours)).toMatchObject({
      dueDate: null,
      deadlineType: "ASAP",
      customFields: { note: null, kept: "kept" }
    });
  }
);

twoCompanyTest("answers a refused write as it comes back", async (t) => {
  await rows(t);
  expect(
    await update(
      t,
      { job: ourJob(t), deadlineType: text("Hard Deadline") },
      { client: clientRefusingWritesTo("job") }
    )
  ).toEqual({ ok: false, error: "refused" });
  expect(
    await update(
      t,
      { job: ourJob(t), [NOTE]: text("new") },
      { client: clientRefusingWritesTo("rpc/workflow_merge_custom_fields") }
    )
  ).toEqual({ ok: false, error: "refused" });
});
