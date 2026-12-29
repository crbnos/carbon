// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A console operator pins in at MES consoles with a 4-digit PIN, stored only as
// a hash. An admin may choose the PIN, but not an easy one. A PIN write is made
// to fail with `withRefusedWrites` on a connection of its own, so
// `set_employee_pin` is first planned with the refusing view in place.

import { verifyEmployeePin } from "@carbon/ee/console.server";
import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as users from "~/modules/users/users.server";

// The operator rows are written outside RLS, so adding one also needs the
// account and employee pages.
const OPERATORS = {
  "users.operators": "all",
  "users.accounts": "all",
  "people.employees": "all"
} as const;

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
  // The PIN comes back to the caller, who can then act as the operator: the
  // type may hold no more than the caller does.
  test("refuses an operator whose type holds more than the caller, and adds none", async ({
    as,
    company
  }) => {
    const typeId = await operatorType(company);
    await seedBatch(company, (trx) =>
      trx
        .insertInto("permission")
        .values({
          module: "Accounting",
          page: null,
          level: "Full",
          employeeTypeId: typeId,
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute()
    );

    const result = await users.addConsoleOperator(
      as.employee(OPERATORS),
      operator(company)
    );

    expect(result).toBeRefused({ category: "forbidden" });
    expect(await operatorsOf(company, typeId)).toEqual([]);
  });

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

describe("adding a console operator with a chosen PIN", () => {
  test("pins them in with that PIN", async ({ as, company }) => {
    await operatorType(company);

    const result = await users.addConsoleOperator(as.employee(OPERATORS), {
      ...operator(company),
      pin: "4821"
    });

    expect(result).toBeOk({
      userId: expect.any(String),
      name: "Otto Operator",
      pin: "4821"
    });
    expect(
      await verifyEmployeePin(company.db, {
        employeeId: result.unwrap()!.userId,
        companyId: company.companyId,
        pin: "4821"
      })
    ).toEqual({ hasPin: true, valid: true });
  });

  test("refuses an easy PIN, and adds no operator", async ({ as, company }) => {
    const typeId = await operatorType(company);

    const result = await users.addConsoleOperator(as.employee(OPERATORS), {
      ...operator(company),
      pin: "1234"
    });

    expect(result).toBeRefused({ category: "validation" });
    expect(await operatorsOf(company, typeId)).toEqual([]);
  });
});

/** An operator added through the operation, and the PIN it answered. */
async function added(company: Company, as: TwoCompanies["as"], pin?: string) {
  await operatorType(company);
  const result = await users.addConsoleOperator(as.employee(OPERATORS), {
    ...operator(company),
    pin
  });
  return result.unwrap()!;
}

/** Whether `pin` pins the person in. */
const pinsIn = async (company: Company, employeeId: string, pin: string) =>
  (
    await verifyEmployeePin(company.db, {
      employeeId,
      companyId: company.companyId,
      pin
    })
  ).valid;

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

describe("resetting a PIN to a chosen one", () => {
  test("signs them in with it, and the old PIN stops working", async ({
    as,
    company
  }) => {
    const { userId } = await added(company, as, "3907");

    const result = await users.resetConsoleOperatorPin(as.employee(OPERATORS), {
      operatorId: userId,
      pin: "4821"
    });

    expect(result).toBeOk({ pin: "4821" });
    expect({
      chosen: await pinsIn(company, userId, "4821"),
      old: await pinsIn(company, userId, "3907")
    }).toEqual({ chosen: true, old: false });
  });

  test("refuses an easy PIN, and the old PIN still works", async ({
    as,
    company
  }) => {
    const { userId } = await added(company, as, "3907");

    const result = await users.resetConsoleOperatorPin(as.employee(OPERATORS), {
      operatorId: userId,
      pin: "1234"
    });

    expect(result).toBeRefused({ category: "validation" });
    expect(await pinsIn(company, userId, "3907")).toBe(true);
  });
});
