// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A console operator pins in at MES consoles with a 4-digit PIN, stored only as
// a hash. An admin may choose the PIN, but not an easy one or one another
// active person has. A PIN write is made to fail with `withRefusedWrites` on a
// connection of its own, so `set_employee_pin` is first planned with the
// refusing view in place.

import { setEmployeePin, verifyEmployeePin } from "@carbon/ee/console.server";
import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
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

/** An operator added through the operation, and the PIN it answered. The
 *  company needs its Console Operator type first (`operatorType`). */
async function addOperator(
  company: Company,
  as: TwoCompanies["as"],
  pin?: string
) {
  const result = await users.addConsoleOperator(as.employee(OPERATORS), {
    ...operator(company),
    pin
  });
  return result.unwrap()!;
}

/** The company's first operator, with its Console Operator type. */
async function added(company: Company, as: TwoCompanies["as"], pin?: string) {
  await operatorType(company);
  return addOperator(company, as, pin);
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

// The PIN signs in as its person, so no two active people share one. The
// refusal never says who has it.
describe("a PIN someone else has", () => {
  const TAKEN = "Someone else already has this PIN";

  test("is refused for a new operator, and no operator is added", async ({
    as,
    company
  }) => {
    const typeId = await operatorType(company);
    const first = await addOperator(company, as, "3907");

    const result = await users.addConsoleOperator(as.employee(OPERATORS), {
      ...operator(company),
      pin: "3907"
    });

    expect(result).toBeRefused({ category: "conflict", message: TAKEN });
    expect(await operatorsOf(company, typeId)).toEqual([
      { id: first.userId, isConsoleOperator: true }
    ]);
  });

  test("is refused on a reset, and the old PIN still works", async ({
    as,
    company
  }) => {
    await operatorType(company);
    await addOperator(company, as, "3907");
    const second = await addOperator(company, as, "4821");

    const result = await users.resetConsoleOperatorPin(as.employee(OPERATORS), {
      operatorId: second.userId,
      pin: "3907"
    });

    expect(result).toBeRefused({ category: "conflict", message: TAKEN });
    expect(await pinsIn(company, second.userId, "4821")).toBe(true);
  });

  test("a person may be given their own PIN again", async ({ as, company }) => {
    const { userId } = await added(company, as, "3907");

    const result = await users.resetConsoleOperatorPin(as.employee(OPERATORS), {
      operatorId: userId,
      pin: "3907"
    });

    expect(result).toBeOk({ pin: "3907" });
  });

  test("is free when only a deactivated person has it", async ({
    as,
    company
  }) => {
    const { userId } = await added(company, as, "3907");
    await seedBatch(company, (trx) =>
      trx
        .updateTable("employee")
        .set({ active: false })
        .where("id", "=", userId)
        .where("companyId", "=", company.companyId)
        .execute()
    );

    const result = await users.addConsoleOperator(as.employee(OPERATORS), {
      ...operator(company),
      pin: "3907"
    });

    expect(result).toBeOk({
      userId: expect.any(String),
      name: "Otto Operator",
      pin: "3907"
    });
  });

  test("is skipped when Carbon generates a PIN", async ({ as, company }) => {
    await operatorType(company);
    await addOperator(company, as, "3907");
    const second = await addOperator(company, as, "4821");
    const draws = [3907, 5173];

    const set = await setEmployeePin(company.db, {
      employeeId: second.userId,
      companyId: company.companyId,
      updatedBy: second.userId,
      draw: () => draws.shift()!
    });

    expect(set).toEqual({ pin: "5173" });
  });

  test("two admins who choose it at once: the second waits, then is refused", async ({
    as,
    company,
    connect
  }) => {
    await operatorType(company);
    const first = await addOperator(company, as, "3907");
    const second = await addOperator(company, as, "4821");
    const [holder, waiter] = await Promise.all([connect(), connect()]);
    const waiterPid = await backendPid(waiter);
    let finished = false;
    let raced: ReturnType<typeof setEmployeePin> | undefined;

    await holder.transaction().execute(async (trx) => {
      await setEmployeePin(trx, {
        employeeId: first.userId,
        companyId: company.companyId,
        pin: "5173",
        updatedBy: first.userId
      });
      raced = setEmployeePin(waiter, {
        employeeId: second.userId,
        companyId: company.companyId,
        pin: "5173",
        updatedBy: second.userId
      }).finally(() => {
        finished = true;
      });
      await waitUntilBlocked(
        company.db,
        await backendPid(trx),
        waiterPid,
        () => finished
      );
    });

    expect(await raced).toEqual({ taken: true });
    expect(await pinsIn(company, second.userId, "4821")).toBe(true);
  });
});
