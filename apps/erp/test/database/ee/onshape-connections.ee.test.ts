// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. A company has at most one
// live Onshape sync connection and one live panel grant, or a job's choice of
// Onshape tenant would be arbitrary.

// Not in the package's server exports.
import {
  getConflictingOnshapeConnection,
  getOnshapePanelIntegration
} from "@packages/ee/src/onshape/lib/connection";
import { createCompany, type Company } from "../fixtures/company";
import { type Db } from "../fixtures/database";
import { expect, test } from "../test";

type Id =
  | "onshape"
  | "onshape-government"
  | "onshape-v2"
  | "onshape-v2-government";

async function twoCompanies(
  db: Db,
  run: (ours: Company, theirs: Company) => Promise<void>
) {
  const fixtures = await Promise.all([createCompany(db), createCompany(db)]);
  await run(...(fixtures as [Company, Company]));
}

const install = (
  company: Company,
  id: Id,
  active: boolean,
  updatedAt?: string
) =>
  company.db
    .insertInto("companyIntegration")
    .values({
      id,
      companyId: company.companyId,
      metadata: JSON.stringify({
        baseUrl: "https://cad.onshape.com",
        clientId: "client",
        credentials: { type: "oauth2" }
      }),
      active,
      ...(updatedAt ? { updatedAt } : {})
    })
    .onConflict((oc) => oc.columns(["id", "companyId"]).doUpdateSet({ active }))
    .execute();

test("only the company's other active connection of the same pair conflicts", ({
  client,
  db
}) =>
  twoCompanies(db, async (ours, theirs) => {
    const conflictOf = (id: Id) =>
      getConflictingOnshapeConnection(client, ours.companyId, id);
    const pairs: [Id, Id][] = [
      ["onshape", "onshape-government"],
      ["onshape-v2", "onshape-v2-government"]
    ];
    for (const [one, other] of pairs) {
      await install(theirs, other, true);
      await install(ours, other, false);
      await install(ours, one, true);
      expect(await conflictOf(one)).toBeNull();
      expect(await conflictOf(other)).toBe(one);
    }
  }));

test("a failed lookup is not read as no conflict", async ({ client }) => {
  const failing = client.schema("unexposed" as never) as never;
  for (const id of ["onshape-government", "onshape-v2-government"] as const) {
    await expect(
      getConflictingOnshapeConnection(failing, "company", id)
    ).rejects.toThrow("Failed to read the company's Onshape connections");
  }
});

test("the panel connection is the company's active one, else its newest, and never an uninstalled one for a read", ({
  client,
  db
}) =>
  twoCompanies(db, async (ours, theirs) => {
    const panel = async (activeOnly?: boolean) =>
      (
        await getOnshapePanelIntegration(client, ours.companyId, {
          activeOnly
        })
      ).data?.id;

    await install(theirs, "onshape-v2", true);
    await install(ours, "onshape", true);
    expect(await panel()).toBeUndefined();

    await install(ours, "onshape-v2", false, "2026-01-01T00:00:00Z");
    await install(ours, "onshape-v2-government", false, "2026-02-01T00:00:00Z");
    expect(await panel()).toBe("onshape-v2-government");
    expect(await panel(true)).toBeUndefined();

    await install(ours, "onshape-v2", true);
    expect(await panel()).toBe("onshape-v2");
    expect(await panel(true)).toBe("onshape-v2");
  }));
