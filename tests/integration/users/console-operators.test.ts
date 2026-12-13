// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A console operator pins in at MES consoles with a 4-digit PIN, stored only as
// a hash. A PIN write is made to fail with `withRefusedWrites` on a connection
// of its own, so `set_employee_pin` is first planned with the refusing view in
// place.

import { verifyEmployeePin } from "@carbon/ee/console.server";
import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as users from "~/modules/users/users.server";

const OPERATORS = { "users.operators": "all" } as const;

/** The company's Console Operator employee type, with the group its
 *  employees join, as a company's seed makes them. */
async function operatorType(company: Company) {
  const id = `${company.prefix}-operators`;
  await seedBatch(company, async (trx) => {
    // No triggers: the type's interceptor wants the groups a company's seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("employeeType")
      .values({
        id,
        name: "Console Operator",
        systemType: "Console Operator",
        protected: true,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("group")
      .values({
        id,
        name: "Console Operator",
        isEmployeeTypeGroup: true,
        companyId: company.companyId
      })
      .execute();
  });
  return id;
}

const operatorsOf = (company: Company, employeeTypeId: string) =>
  company.db
    .selectFrom("employee")
    .innerJoin("user", "user.id", "employee.id")
    .select(["employee.id", "user.isConsoleOperator"])
    .where("employee.companyId", "=", company.companyId)
    .where("employee.employeeTypeId", "=", employeeTypeId)
    .execute();

const pinHashOf = async (company: Company, employeeId: string) =>
  (
    await company.db
      .selectFrom("employeePin")
      .select("pinHash")
      .where("employeeId", "=", employeeId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).pinHash;

const operator = (company: Company) => ({
  firstName: "Otto",
  lastName: "Operator",
  locationId: company.locationId
});

describe("adding a console operator", () => {
  test("gives them the Console Operator type and a PIN that signs them in", async ({
    as,
    company
  }) => {
    const typeId = await operatorType(company);

    const result = await users.addConsoleOperator(
      as.employee(OPERATORS),
      operator(company)
    );

    expect(result).toBeOk({
      userId: expect.any(String),
      name: "Otto Operator",
      pin: expect.stringMatching(/^\d{4}$/)
    });
    const { userId, pin } = result.unwrap()!;
    expect(await operatorsOf(company, typeId)).toEqual([
      { id: userId, isConsoleOperator: true }
    ]);
    expect(
      await verifyEmployeePin(company.db, {
        employeeId: userId,
        companyId: company.companyId,
        pin
      })
    ).toEqual({ hasPin: true, valid: true });
  });

  test("keeps the operator, and says to reset the PIN, when the PIN cannot be set", async ({
    as,
    company,
    connect
  }) => {
    const typeId = await operatorType(company);
    const pg = await connect();

    const result = await withRefusedWrites(pg, "employeePin", sql`true`, () =>
      users.addConsoleOperator(
        as.employee(OPERATORS, { pg }),
        operator(company)
      )
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Operator created, but the PIN could not be set. Use Reset PIN."
    });
    const operators = await operatorsOf(company, typeId);
    expect(operators).toEqual([
      { id: expect.any(String), isConsoleOperator: true }
    ]);
    expect(
      await verifyEmployeePin(company.db, {
        employeeId: operators[0]!.id,
        companyId: company.companyId
      })
    ).toEqual({ hasPin: false, valid: false });
  });
});

/** An operator added through the operation, and the PIN it answered. */
async function added(company: Company, as: TwoCompanies["as"]) {
  await operatorType(company);
  const result = await users.addConsoleOperator(
    as.employee(OPERATORS),
    operator(company)
  );
  return result.unwrap()!;
}

describe("resetting a console operator's PIN", () => {
  test("replaces the old PIN with a new one that signs them in", async ({
    as,
    company
  }) => {
    const { userId } = await added(company, as);
    const oldHash = await pinHashOf(company, userId);

    const result = await users.resetConsoleOperatorPin(as.employee(OPERATORS), {
      operatorId: userId
    });

    expect(result).toBeOk({ pin: expect.stringMatching(/^\d{4}$/) });
    expect(await pinHashOf(company, userId)).not.toBe(oldHash);
    expect(
      await verifyEmployeePin(company.db, {
        employeeId: userId,
        companyId: company.companyId,
        pin: result.unwrap()!.pin
      })
    ).toEqual({ hasPin: true, valid: true });
  });

  test("keeps the old PIN when the new one cannot be stored", async ({
    as,
    company,
    connect
  }) => {
    const { userId, pin } = await added(company, as);
    const pg = await connect();

    const result = await withRefusedWrites(pg, "employeePin", sql`true`, () =>
      users.resetConsoleOperatorPin(as.employee(OPERATORS, { pg }), {
        operatorId: userId
      })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to reset PIN"
    });
    expect(
      await verifyEmployeePin(company.db, {
        employeeId: userId,
        companyId: company.companyId,
        pin
      })
    ).toEqual({ hasPin: true, valid: true });
  });
});
