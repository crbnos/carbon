// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Deleting a role: who still holds it is named, deactivated people too, and a
// delete that removes nothing says so instead of reporting success.

import { deleteEmployeeType } from "@carbon/ee/permissions.server";
import { NotFoundError, ValidationError } from "@carbon/errors";
import type { Company } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

async function employeeType(
  company: Company,
  name: string,
  values: { protected?: boolean } = {}
): Promise<string> {
  const id = `${company.prefix}-${name}`;
  await withoutTriggers(company.db, (trx) =>
    trx
      .insertInto("employeeType")
      .values({ id, name: id, companyId: company.companyId, ...values })
      .execute()
  );
  return id;
}

async function member(
  company: Company,
  employeeTypeId: string,
  { lastName, active }: { lastName: string; active: boolean }
) {
  const id = `${company.prefix}-${lastName}`;
  await withoutTriggers(company.db, async (trx) => {
    await trx
      .insertInto("user")
      .values({ id, email: `${id}@example.com`, firstName: "Pat", lastName })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id, companyId: company.companyId, employeeTypeId, active })
      .execute();
  });
}

describe("deleteEmployeeType", () => {
  test("refuses a role a deactivated person still holds, and names them", async ({
    client,
    company
  }) => {
    const id = await employeeType(company, "held");
    await member(company, id, { lastName: "Gone", active: false });

    const result = await deleteEmployeeType(client, {
      companyId: company.companyId,
      id
    });

    expect(result).toEqual({
      error: new ValidationError({
        message:
          "Move these people to another employee type first: Pat Gone (Inactive)."
      })
    });
  });

  // A role held by many people keeps the message short.
  test("names the first five holders and counts the rest", async ({
    client,
    company
  }) => {
    const id = await employeeType(company, "crowded");
    for (const lastName of ["A", "B", "C", "D", "E", "F"]) {
      await member(company, id, { lastName, active: true });
    }

    const result = await deleteEmployeeType(client, {
      companyId: company.companyId,
      id
    });

    expect(result).toEqual({
      error: new ValidationError({
        message:
          "Move these people to another employee type first: Pat A, Pat B, Pat C, Pat D, Pat E and 1 more."
      })
    });
  });

  // Nobody holds the role, so naming people would point the admin nowhere.
  test("refuses the SCIM connection's default role and says where to change it", async ({
    client,
    company
  }) => {
    const id = await employeeType(company, "scim-default");
    await withoutTriggers(company.db, (trx) =>
      trx
        .insertInto("scimConnection")
        .values({
          id: `${company.prefix}-scim`,
          companyId: company.companyId,
          defaultEmployeeTypeId: id,
          defaultLocationId: company.locationId,
          createdBy: company.ctx.userId
        })
        .execute()
    );

    const result = await deleteEmployeeType(client, {
      companyId: company.companyId,
      id
    });

    expect(result).toEqual({
      error: new ValidationError({
        message:
          "SCIM provisioning gives new people this employee type. Choose another default type in SCIM settings first."
      })
    });
  });

  test("deletes a role nobody holds", async ({ client, company }) => {
    const id = await employeeType(company, "unused");

    const result = await deleteEmployeeType(client, {
      companyId: company.companyId,
      id
    });

    expect(result).toEqual({ error: null });
    const left = await company.db
      .selectFrom("employeeType")
      .select("id")
      .where("id", "=", id)
      .execute();
    expect(left).toEqual([]);
  });

  test("a protected role, or another company's, is not found and stays", async ({
    client,
    company,
    otherCompany
  }) => {
    const protectedId = await employeeType(company, "protected", {
      protected: true
    });
    const theirsId = await employeeType(otherCompany, "theirs");

    for (const id of [protectedId, theirsId]) {
      expect(
        await deleteEmployeeType(client, { companyId: company.companyId, id })
      ).toEqual({
        error: new NotFoundError({ message: "Employee type not found" })
      });
    }
    const left = await company.db
      .selectFrom("employeeType")
      .select("id")
      .where("id", "in", [protectedId, theirsId])
      .orderBy("id")
      .execute();
    expect(left.map((row) => row.id).toSorted()).toEqual(
      [protectedId, theirsId].toSorted()
    );
  });
});
