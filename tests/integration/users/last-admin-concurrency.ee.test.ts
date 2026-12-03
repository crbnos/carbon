// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A move off Admin and a deactivation each lock every Admin row before the person's own,
// so two racing on a company with two Admins leave one, never none.
import { createServiceContext, NO_ORIGIN } from "@carbon/api/service-fn.server";
import { deactivateEmployee, deactivateUser } from "@carbon/auth/users.server";
import { LAST_ADMIN_MESSAGE } from "@carbon/database/access-write";
import { writeAccessGrants } from "@carbon/ee/permissions.server";
import { insertCompany } from "@tests/helpers/company";
import { type Connect, type Db, testId } from "@tests/helpers/database";
import { backendPid } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { deactivateUsers } from "~/modules/users/users.server";

type Outcome = { committed: boolean; message: string | null };
type Ids = Awaited<ReturnType<typeof twoAdmins>>;

/** A company with two active Admins (`a` sorts first) and a role to move them to. */
async function twoAdmins(db: Db) {
  const prefix = testId();
  const ids = {
    company: `${prefix}-company`,
    group: `${prefix}-group`,
    adminType: `${prefix}-admin-type`,
    otherType: `${prefix}-other-type`,
    a: `${prefix}-a`,
    b: `${prefix}-b`
  };
  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values(
        [ids.a, ids.b].map((id) => ({
          id,
          email: `${id}@carbon.ms`,
          firstName: "Last",
          lastName: "Admin"
        }))
      )
      .execute();
    await insertCompany(trx, {
      prefix,
      companyId: ids.company,
      groupId: ids.group
    });
    await trx
      .insertInto("employeeType")
      .values([
        {
          id: ids.adminType,
          name: `${prefix}-admin`,
          companyId: ids.company,
          systemType: "Admin"
        },
        { id: ids.otherType, name: prefix, companyId: ids.company }
      ])
      .execute();
    await trx
      .insertInto("employee")
      .values(
        [ids.a, ids.b].map((id) => ({
          id,
          companyId: ids.company,
          employeeTypeId: ids.adminType,
          active: true
        }))
      )
      .execute();
    await trx
      .insertInto("userToCompany")
      .values(
        [ids.a, ids.b].map((userId) => ({
          userId,
          companyId: ids.company,
          role: "employee" as const
        }))
      )
      .execute();
  });
  return ids;
}

/** The ids of the company's active Admins, as the last-admin lock counts them. */
async function activeAdmins(db: Db, ids: Ids) {
  const rows = await db
    .selectFrom("employee")
    .innerJoin("userToCompany", (join) =>
      join
        .onRef("userToCompany.userId", "=", "employee.id")
        .onRef("userToCompany.companyId", "=", "employee.companyId")
    )
    .select("employee.id")
    .where("employee.companyId", "=", ids.company)
    .where("employee.employeeTypeId", "=", ids.adminType)
    .where("employee.active", "=", true)
    .execute();
  return rows.map((row) => row.id);
}

/** Starts the writes in order, each once the one before waits, while another connection
 *  holds Admin `held`'s row, then releases it: each reads the Admins before either commits unless it locks them. */
async function raceBehindAdminRow(
  monitor: Db,
  connect: Connect,
  ids: Ids,
  held: string,
  writes: Array<() => Promise<Outcome>>
) {
  const holder = await connect();
  const holderPid = await backendPid(holder);
  const started: Promise<Outcome>[] = [];
  let settled = 0;
  const waitForWaiters = async (expected: number) => {
    const deadline = performance.now() + 15_000;
    while (performance.now() < deadline) {
      // A second waiter on a row queues behind the first, not the holder.
      const { rows } = await sql<{ count: number }>`
        SELECT count(*)::int AS count FROM pg_stat_activity waiter
        WHERE ${holderPid} = ANY(pg_blocking_pids(waiter.pid))
           OR EXISTS (
             SELECT 1 FROM unnest(pg_blocking_pids(waiter.pid)) AS ahead(pid)
             WHERE ${holderPid} = ANY(pg_blocking_pids(ahead.pid))
           )`.execute(monitor);
      if (rows[0]!.count + settled >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("The writes never waited on the Admin lock");
  };
  try {
    await holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("employee")
        .select("id")
        .where("id", "=", held)
        .where("companyId", "=", ids.company)
        .forUpdate()
        .execute();
      for (const write of writes) {
        started.push(
          write().finally(() => {
            settled++;
          })
        );
        await waitForWaiters(started.length);
      }
    });
    return await Promise.all(started);
  } finally {
    await Promise.allSettled(started);
  }
}

const moveOffAdmin = async (
  db: Db,
  ids: Ids,
  userId: string
): Promise<Outcome> => {
  const result = await writeAccessGrants({} as never, db, {
    companyId: ids.company,
    subject: { userId },
    change: { keep: true },
    employeeType: ids.otherType,
    actor: { type: "system", onBehalfOf: ids.a },
    actorId: ids.a
  });
  return {
    committed: result.error === null,
    message: result.error?.message ?? null
  };
};

const deactivate = async (
  db: Db,
  ids: Ids,
  userId: string
): Promise<Outcome> => {
  const result = await deactivateEmployee(db, userId, ids.company, ids.a);
  return {
    committed: result.success,
    message: result.success ? null : (result.message ?? null)
  };
};

const refused = { committed: false, message: LAST_ADMIN_MESSAGE };

describe("the last active Admin", () => {
  test("survives two moves off Admin at once", async ({ db, connect }) => {
    const ids = await twoAdmins(db);
    const [first, second] = await Promise.all([connect(), connect()]);

    const outcomes = await raceBehindAdminRow(db, connect, ids, ids.a, [
      () => moveOffAdmin(first, ids, ids.a),
      () => moveOffAdmin(second, ids, ids.b)
    ]);

    expect(outcomes).toEqual(
      expect.arrayContaining([{ committed: true, message: null }, refused])
    );
    expect(await activeAdmins(db, ids)).toHaveLength(1);
  });

  // The move of `a` waits on held `b`; only the deactivation's own Admin lock makes it
  // wait for that move and see `b` as the last Admin.
  test("survives a deactivation that starts while a move off Admin waits", async ({
    db,
    connect
  }) => {
    const ids = await twoAdmins(db);
    const [mover, deactivator] = await Promise.all([connect(), connect()]);

    const outcomes = await raceBehindAdminRow(db, connect, ids, ids.b, [
      () => moveOffAdmin(mover, ids, ids.a),
      () => deactivate(deactivator, ids, ids.b)
    ]);

    expect(outcomes).toEqual([{ committed: true, message: null }, refused]);
    expect(await activeAdmins(db, ids)).toEqual([ids.b]);
  });

  test("refuses to deactivate the only active Admin, who stays a member", async ({
    db,
    client
  }) => {
    const ids = await twoAdmins(db);
    expect(await deactivate(db, ids, ids.b)).toEqual({
      committed: true,
      message: null
    });

    const result = await deactivateUser(client, db, ids.a, ids.company, ids.a);

    expect(result).toMatchObject({
      success: false,
      message: LAST_ADMIN_MESSAGE,
      refused: true
    });
    expect(await activeAdmins(db, ids)).toEqual([ids.a]);

    // The service function reports it as a refusal, never a server error.
    const ctx = createServiceContext({
      actor: { type: "system", onBehalfOf: ids.b },
      company: { id: ids.company, groupId: ids.group },
      origin: NO_ORIGIN,
      caller: client as never,
      system: () => client as never,
      pg: () => db as never,
      kv: () => {
        throw new Error("No kv in a database test");
      }
    });
    const refused = await deactivateUsers(ctx, { userIds: [ids.a] });
    expect(refused.error).toMatchObject({
      category: "forbidden",
      message: LAST_ADMIN_MESSAGE
    });
    expect(await activeAdmins(db, ids)).toEqual([ids.a]);
  });
});
