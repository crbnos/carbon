// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Supplier stages: who
// reads them, and what deleting one leaves behind.

import { expectOk } from "@carbon/testing/result";
import { testId } from "@tests/helpers/database";
import { type Buyer, createBuyer } from "@tests/helpers/purchasing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

// community edition the other tests run (vitest.config.ts).

const purchasing = await import("~/modules/purchasing/purchasing.server");

// Rolled back: sets the role and JWT the app's real caller has, so RLS applies.
async function asUser<T>(
  f: Buyer,
  userId: string,
  read: (trx: typeof f.db) => Promise<T>
) {
  let result: T | undefined;
  await f.db
    .transaction()
    .execute(async (trx) => {
      await sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: "authenticated" })}, true)`.execute(
        trx
      );
      await sql`SET LOCAL ROLE authenticated`.execute(trx);
      result = await read(trx);
      throw new Error("rollback");
    })
    .catch((error: Error) => {
      if (error.message !== "rollback") throw error;
    });
  return result as T;
}

test("only an employee of the company reads its stages", async ({ db }) => {
  const buyer = await createBuyer(db);
  const portalUser = crypto.randomUUID();
  const employee = crypto.randomUUID();
  const ownEmployee = crypto.randomUUID();

  await sql`
      INSERT INTO "supplierStage" (id, name, "companyId", "createdBy")
      VALUES (${`${buyer.ids.supplier}-stage`}, 'Sampling', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      INSERT INTO "user" (id, email, "firstName", "lastName") VALUES
        (${portalUser}, ${`${testId()}@example.test`}, 'Portal', 'User'),
        (${employee}, ${`${testId()}@example.test`}, 'Other', 'Employee'),
        (${ownEmployee}, ${`${testId()}@example.test`}, 'Own', 'Employee')
    `.execute(db);
  await sql`
      INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
        (${portalUser}, ${buyer.companyId}, 'supplier'),
        (${employee}, ${buyer.otherCompanyId}, 'employee'),
        (${ownEmployee}, ${buyer.companyId}, 'employee')
    `.execute(db);

  const stages = (trx: typeof buyer.db) =>
    trx
      .selectFrom("supplierStage")
      .select("id")
      .where("companyId", "=", buyer.companyId)
      .execute();

  // The positive read proves the policies exist and the caller is applied:
  // with no policy, or no user, every read is empty.
  expect(await asUser(buyer, ownEmployee, stages)).toEqual([
    { id: `${buyer.ids.supplier}-stage` }
  ]);
  expect(await asUser(buyer, portalUser, stages)).toEqual([]);
  expect(await asUser(buyer, employee, stages)).toEqual([]);
});

test("deleting a stage clears it and leaves the supplier status", async ({
  db
}) => {
  const buyer = await createBuyer(db);
  const stage = `${buyer.ids.supplier}-stage`;
  await sql`
      INSERT INTO "supplierStage" (id, name, "companyId", "createdBy")
      VALUES (${stage}, 'Sampling', ${buyer.companyId}, 'system')
    `.execute(db);
  await sql`
      UPDATE "supplier" SET "supplierStageId" = ${stage}, "supplierStatus" = 'Pending'
      WHERE id = ${buyer.ids.supplier}
    `.execute(db);

  await sql`DELETE FROM "supplierStage" WHERE id = ${stage}`.execute(db);

  const supplier = await db
    .selectFrom("supplier")
    .select(["supplierStageId", "supplierStatus", "companyId"])
    .where("id", "=", buyer.ids.supplier)
    .executeTakeFirst();
  expect(supplier).toEqual({
    supplierStageId: null,
    supplierStatus: "Pending",
    companyId: buyer.companyId
  });
});

test("a supplier cannot take another company's stage", async ({ db }) => {
  const buyer = await createBuyer(db);
  const stage = `${buyer.ids.supplier}-other-stage`;
  await sql`
      INSERT INTO "supplierStage" (id, name, "companyId", "createdBy")
      VALUES (${stage}, 'Sampling', ${buyer.otherCompanyId}, 'system')
    `.execute(db);

  await expect(
    sql`
        UPDATE "supplier" SET "supplierStageId" = ${stage} WHERE id = ${buyer.ids.supplier}
      `.execute(db)
  ).rejects.toMatchObject({
    code: "23503",
    cause: { constraint: "supplier_supplierStageId_fkey" }
  });
});

test("renaming a stage keeps its color, and null clears it", async ({ db }) => {
  const buyer = await createBuyer(db);
  const stage = `${buyer.ids.supplier}-colored-stage`;
  await sql`
      INSERT INTO "supplierStage" (id, name, color, "companyId", "createdBy")
      VALUES (${stage}, 'Sampling', 'green', ${buyer.companyId}, 'system')
    `.execute(db);
  const colorOf = async () =>
    (
      await db
        .selectFrom("supplierStage")
        .select("color")
        .where("id", "=", stage)
        .executeTakeFirstOrThrow()
    ).color;

  const renamed = await purchasing.updateSupplierStage(
    buyer.contextAs("system"),
    {
      id: stage,
      name: "Trial"
    }
  );
  expectOk(renamed);
  expect(await colorOf()).toBe("green");

  const cleared = await purchasing.updateSupplierStage(
    buyer.contextAs("system"),
    {
      id: stage,
      name: "Trial",
      color: null
    }
  );
  expectOk(cleared);
  expect(await colorOf()).toBeNull();
});
