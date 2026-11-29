// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. A company has at most one
// live Onshape sync connection and one live panel grant, or a job's choice of
// Onshape tenant would be arbitrary.

import { expect } from "vitest";
// Not in the package's server exports.
import {
  getConflictingOnshapeConnection,
  getOnshapePanelIntegration
} from "@packages/ee/src/onshape/lib/connection";
import { alwaysPostFixture, type Fixture } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

type Id =
  | "onshape"
  | "onshape-government"
  | "onshape-v2"
  | "onshape-v2-government";

async function twoCompanies(
  run: (ours: Fixture, theirs: Fixture) => Promise<void>
) {
  const fixtures = await Promise.all([
    alwaysPostFixture(),
    alwaysPostFixture()
  ]);
  try {
    await run(...(fixtures as [Fixture, Fixture]));
  } finally {
    for (const f of fixtures) await f.cleanup();
  }
}

const install = (f: Fixture, id: Id, active: boolean, updatedAt?: string) =>
  f.db
    .insertInto("companyIntegration")
    .values({
      id,
      companyId: f.companyId,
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

postgrestTest(
  "only the company's other active connection of the same pair conflicts",
  (client) =>
    twoCompanies(async (ours, theirs) => {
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
    })
);

postgrestTest(
  "a failed lookup is not read as no conflict",
  async (client) => {
    const failing = client.schema("unexposed" as never) as never;
    for (const id of ["onshape-government", "onshape-v2-government"] as const) {
      await expect(
        getConflictingOnshapeConnection(failing, "company", id)
      ).rejects.toThrow("Failed to read the company's Onshape connections");
    }
  }
);

postgrestTest(
  "the panel connection is the company's active one, else its newest, and never an uninstalled one for a read",
  (client) =>
    twoCompanies(async (ours, theirs) => {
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
      await install(
        ours,
        "onshape-v2-government",
        false,
        "2026-02-01T00:00:00Z"
      );
      expect(await panel()).toBe("onshape-v2-government");
      expect(await panel(true)).toBeUndefined();

      await install(ours, "onshape-v2", true);
      expect(await panel()).toBe("onshape-v2");
      expect(await panel(true)).toBe("onshape-v2");
    })
);
