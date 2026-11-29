// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Saving a tax code never rewrites another code's component: an id the code
// does not own is inserted as a new component.

import { expect } from "vitest";
import { upsertTaxCode } from "~/modules/accounting/accounting.service";
import { alwaysPostFixture, type Fixture, USER } from "./fixtures/always-post";
import { databaseTest } from "./fixtures/local-database";

const taxCode = (id: string | undefined, name: string) => ({
  id,
  name,
  calculationType: "Normal" as const,
  reportingCategory: "Standard" as const,
  taxesShipping: false,
  active: true
});

const component = (
  id: string | undefined,
  name: string,
  taxPercent: number
) => ({
  id,
  name,
  taxPercent,
  recoverablePercent: 0,
  sequence: 1,
  isCompound: false
});

/** A code of `f`'s company with one component. */
async function savedCode(f: Fixture, name: string, taxPercent: number) {
  const saved = await upsertTaxCode(f.db, {
    companyId: f.companyId,
    companyGroupId: f.groupId,
    userId: USER,
    taxCode: taxCode(undefined, name),
    components: [component(undefined, `${name} state`, taxPercent)]
  });
  expect(saved.error).toBeNull();
  const [first] = await componentsOf(f, saved.data!.id);
  return { id: saved.data!.id, component: first! };
}

const componentsOf = (f: Fixture, taxCodeId: string) =>
  f.db
    .selectFrom("taxCodeComponent")
    .select(["id", "companyId", "taxCodeId", "name", "taxPercent"])
    .where("taxCodeId", "=", taxCodeId)
    .orderBy("name")
    .execute();

databaseTest(
  "saving a code with another code's component id inserts a new component",
  async () => {
    const f = await alwaysPostFixture();
    const other = await alwaysPostFixture();
    try {
      const a = await savedCode(f, "A", 0.05);
      const b = await savedCode(f, "B", 0.07);
      const theirs = await savedCode(other, "C", 0.09);

      // Save A, keeping its own component and naming B's and another company's.
      const saved = await upsertTaxCode(f.db, {
        companyId: f.companyId,
        companyGroupId: f.groupId,
        userId: USER,
        taxCode: taxCode(a.id, "A"),
        components: [
          component(a.component.id, "A state", 0.06),
          component(b.component.id, "A city", 0.01),
          component(theirs.component.id, "A county", 0.02)
        ]
      });
      expect(saved.error).toBeNull();

      // B's component and the other company's are untouched.
      expect(await componentsOf(f, b.id)).toEqual([b.component]);
      expect(await componentsOf(other, theirs.id)).toEqual([theirs.component]);
      // A updated its own and inserted the others as new.
      const after = await componentsOf(f, a.id);
      expect(after.map((c) => [c.name, Number(c.taxPercent)])).toEqual([
        ["A city", 0.01],
        ["A county", 0.02],
        ["A state", 0.06]
      ]);
      const idOf = (name: string) => after.find((c) => c.name === name)?.id;
      expect(idOf("A state")).toBe(a.component.id);
      expect(idOf("A city")).not.toBe(b.component.id);
      expect(idOf("A county")).not.toBe(theirs.component.id);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);
