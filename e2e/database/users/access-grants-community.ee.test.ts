// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The grant write without the Permissions plan, which the community edition
// never has: a move that keeps the grants needs none, changing them does.

import { writeAccessGrants } from "@carbon/ee/permissions.server";
import { USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";

test("without the Permissions plan a person moves type keeping their grants, and nobody changes the grants", async ({
  company,
  db
}) => {
  const person = `${company.companyId}-person`;
  const [from, to] = [`${company.companyId}-from`, `${company.companyId}-to`];
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      // The bare fixture company has no groups for the sync triggers.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("user")
        .values({
          id: person,
          email: `${person}@carbon.ms`,
          firstName: "Grants",
          lastName: "Test"
        })
        .execute();
      await trx
        .insertInto("employeeType")
        .values(
          [from!, to!].map((id) => ({
            id,
            name: id,
            companyId: company.companyId
          }))
        )
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id: person,
          companyId: company.companyId,
          employeeTypeId: from!,
          active: true
        })
        .execute();
      await trx
        .insertInto("permission")
        .values({
          companyId: company.companyId,
          userId: person,
          module: "Sales",
          level: "View",
          createdBy: USER
        })
        .execute();
    });
  const write = (
    change: Parameters<typeof writeAccessGrants>[2]["change"],
    employeeType?: string
  ) =>
    writeAccessGrants({} as never, db, {
      companyId: company.companyId,
      subject: { userId: person },
      change,
      employeeType,
      actorId: USER
    });
  const held = () =>
    db
      .selectFrom("employee")
      .innerJoin("permission", (join) =>
        join
          .onRef("permission.userId", "=", "employee.id")
          .onRef("permission.companyId", "=", "employee.companyId")
      )
      .select(["employee.employeeTypeId", "module", "page", "level"])
      .where("employee.id", "=", person)
      .execute();
  const kept = [
    { employeeTypeId: to, module: "Sales", page: null, level: "View" }
  ];

  expect((await write({ keep: true }, to)).error).toBeNull();
  expect(await held()).toEqual(kept);

  const changed = await write({
    set: [{ module: "Sales", page: null, level: "Full" }]
  });
  expect(changed.error).not.toBeNull();
  expect(await held()).toEqual(kept);
});
