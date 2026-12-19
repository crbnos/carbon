// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The grant write without the Permissions plan, which the community edition
// never has: a move that keeps the grants needs none; changing them, or a move
// that comes with a grant set, does.

import { writeAccessGrants } from "@carbon/ee/permissions.server";
import { USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("without the Permissions plan a person moves type keeping their grants, and nobody changes the grants or moves them with a grant set", async ({
  company,
  db
}) => {
  const person = `${company.companyId}-person`;
  const [from, to] = [`${company.companyId}-from`, `${company.companyId}-to`];
  await db.transaction().execute(async (trx) => {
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
  expect(changed.error).toMatchObject({
    code: "entitlement",
    message: "Upgrade your plan to enable this feature."
  });
  expect(await held()).toEqual(kept);

  // The person's own grants, unchanged, cannot carry a move onto a broader role.
  const moved = await write(
    { set: [{ module: "Sales", page: null, level: "View" }] },
    from
  );
  expect(moved.error?.code).toBe("entitlement");
  expect(await held()).toEqual(kept);
});

test("without the Permissions plan a person's settings can be taken away, never added or raised", async ({
  company,
  db
}) => {
  const person = `${company.companyId}-person`;
  const role = `${company.companyId}-role`;
  await db.transaction().execute(async (trx) => {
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
      .values({ id: role, name: role, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: person,
        companyId: company.companyId,
        employeeTypeId: role,
        active: true
      })
      .execute();
    await trx
      .insertInto("permission")
      .values(
        (["Purchasing", "Sales"] as const).map((module) => ({
          companyId: company.companyId,
          userId: person,
          module,
          level:
            module === "Purchasing" ? ("Edit" as const) : ("View" as const),
          createdBy: USER
        }))
      )
      .execute();
  });
  const write = (
    change: Parameters<typeof writeAccessGrants>[2]["change"],
    subject: Parameters<typeof writeAccessGrants>[2]["subject"] = {
      userId: person
    }
  ) =>
    writeAccessGrants({} as never, db, {
      companyId: company.companyId,
      subject,
      change,
      actorId: USER
    });
  const held = () =>
    db
      .selectFrom("permission")
      .select(["module", "page", "level"])
      .where("companyId", "=", company.companyId)
      .where("userId", "=", person)
      .execute();

  expect(
    (await write({ remove: { module: "Sales", page: null } })).error
  ).toBeNull();
  const raised = await write({
    set: [{ module: "Purchasing", page: null, level: "Full" }]
  });
  expect(raised.error?.code).toBe("entitlement");
  expect(await held()).toEqual([
    { module: "Purchasing", page: null, level: "Edit" }
  ]);
  expect((await write({ set: [] })).error).toBeNull();
  expect(await held()).toEqual([]);
  expect((await write({ set: [] }, { employeeTypeId: role })).error?.code).toBe(
    "entitlement"
  );
});
