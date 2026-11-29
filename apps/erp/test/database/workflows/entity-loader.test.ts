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
import { sql } from "kysely";
import { expect } from "vitest";
import { createEntityLoader } from "@packages/jobs/src/workflows/engine/loader";
import { type Fixture, seed } from "../fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

const loader = (t: TwoCompanies) =>
  createEntityLoader({
    client: t.client,
    companyId: t.ours.companyId,
    cache: new Map()
  });

/** A user of `members`' companies. */
async function person(name: string, members: [Fixture, ...Fixture[]]) {
  const [f] = members;
  const id = `${f.prefix}-${name}`;
  await seed(f, async (trx) => {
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

twoCompanyTest(
  "reads a user of the company, though the user table has no companyId",
  async (t) => {
    const id = await person("both", [t.ours, t.theirs]);
    const row = await loader(t).load("user", id);
    expect(row).toMatchObject({ id, email: `${id}@example.com` });
    expect(Object.keys(row ?? {})).not.toContain("userToCompany");
  }
);

twoCompanyTest(
  "does not read a user who belongs only to another company",
  async (t) => {
    const id = await person("elsewhere", [t.theirs]);
    expect(await loader(t).load("user", id)).toBeNull();
  }
);

twoCompanyTest("reads a record of the company, and no other's", async (t) => {
  expect(await loader(t).load("item", t.ours.partId)).toMatchObject({
    id: t.ours.partId
  });
  expect(await loader(t).load("item", t.theirs.partId)).toBeNull();
});

twoCompanyTest(
  "resolves a moment's user output to the user's name",
  async (t) => {
    const id = await person("named", [t.ours]);
    const ctx = {
      catalog: createWorkflowCatalog(),
      loader: loader(t),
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
  }
);
