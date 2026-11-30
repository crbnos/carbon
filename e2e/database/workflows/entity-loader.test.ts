// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The records a workflow's dot-paths read, through PostgREST as the service
// role: the loader's own company filter keeps another's rows out.
import {
  createWorkflowCatalog,
  entityValue,
  type RuntimeContext,
  resolveRef
} from "@carbon/ee/workflows";
import { type TwoCompanies } from "@e2e/helpers/callers";
import { type Company, seed } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { createEntityLoader } from "@packages/jobs/src/workflows/engine/loader";
import { sql } from "kysely";

const loader = (t: TwoCompanies) =>
  createEntityLoader({
    client: t.client,
    companyId: t.company.companyId,
    cache: new Map()
  });

/** A user of `members`' companies. */
async function person(name: string, members: [Company, ...Company[]]) {
  const [f] = members;
  const id = `${f.prefix}-${name}`;
  await seed({ db: fixtureDatabase(f.db) }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values({
        id,
        email: `${id}@example.com`,
        firstName: "Ada",
        lastName: name
      })
      .execute();
    await trx
      .insertInto("userToCompany")
      .values(
        members.map(({ companyId }) => ({
          userId: id,
          companyId,
          role: "employee" as const
        }))
      )
      .execute();
  });
  return id;
}

test("reads a user of the company, though the user table has no companyId", async ({
  companies,
  company,
  otherCompany
}) => {
  const id = await person("both", [company, otherCompany]);
  const row = await loader(companies).load("user", id);
  expect(row).toMatchObject({ id, email: `${id}@example.com` });
  expect(Object.keys(row ?? {})).not.toContain("userToCompany");
});

test("does not read a user who belongs only to another company", async ({
  companies,
  otherCompany
}) => {
  const id = await person("elsewhere", [otherCompany]);
  expect(await loader(companies).load("user", id)).toBeNull();
});

test("reads a record of the company, and no other's", async ({
  companies,
  company,
  otherCompany
}) => {
  expect(await loader(companies).load("item", company.partId)).toMatchObject({
    id: company.partId
  });
  expect(await loader(companies).load("item", otherCompany.partId)).toBeNull();
});

test("resolves a moment's user output to the user's name", async ({
  as,
  companies,
  company
}) => {
  const id = await person("named", [company]);
  const ctx = {
    catalog: createWorkflowCatalog(),
    loader: loader(companies),
    outputs: { trigger: { overriddenBy: entityValue("user", id) } }
  } as unknown as RuntimeContext;

  expect(
    await resolveRef(
      {
        kind: "ref",
        nodeId: "trigger",
        output: "overriddenBy",
        path: ["fullName"]
      },
      ctx
    )
  ).toEqual({
    ok: true,
    value: { kind: "primitive", of: "string", value: "Ada named" }
  });
});
