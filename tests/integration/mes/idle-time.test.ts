// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  endAbandonedIdleTime,
  endOperatorIdleTime,
  recordOperatorActivity
} from "@carbon/database/idle-time";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

// Each test runs in one rolled-back transaction: the sweep reads every
// company, so its rows must never reach another test. Foreign keys and
// triggers are off, so an event needs no job behind it.

const minutesAgo = (n: number) =>
  sql<string>`now() - make_interval(mins => ${n})`;

async function shopIn(db: Db, timeoutMinutes: number | null = 10) {
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  const run = testId();
  const id = (name: string) => `${run}-${name}`;
  const companyId = id("company");
  await db
    .insertInto("companySettings")
    .values({
      id: companyId,
      operationIdleTimeoutMinutes: timeoutMinutes
    } as never)
    .execute();

  return {
    id,
    companyId,
    event: (
      name: string,
      given: { employeeId: string; type: string; startedMinutesAgo: number }
    ) =>
      db
        .insertInto("productionEvent")
        .values({
          id: id(name),
          companyId,
          jobOperationId: id(`op-${name}`),
          employeeId: given.employeeId,
          type: given.type,
          startTime: minutesAgo(given.startedMinutesAgo),
          createdBy: "system"
        } as never)
        .execute(),
    seen: (employeeId: string, minutes: number) =>
      db
        .insertInto("operatorActivity")
        .values({ companyId, employeeId, lastActiveAt: minutesAgo(minutes) })
        .execute(),
    /** Minutes before now the event ended; null while it runs. */
    async endedMinutesAgo(name: string) {
      const { rows } = await sql<{ ago: number | null }>`
        SELECT round(extract(epoch FROM now() - "endTime") / 60)::int AS ago
        FROM "productionEvent" WHERE "id" = ${id(name)}`.execute(db);
      return rows[0]!.ago;
    }
  };
}

describe("idle time against a migrated database", () => {
  test("ends the operator's own Setup and Labor at their last heartbeat, once", async ({
    transaction: { db }
  }) => {
    const shop = await shopIn(db);
    const me = shop.id("me");
    await shop.event("labor", {
      employeeId: me,
      type: "Labor",
      startedMinutesAgo: 60
    });
    await shop.event("setup", {
      employeeId: me,
      type: "Setup",
      startedMinutesAgo: 60
    });
    await shop.event("machine", {
      employeeId: me,
      type: "Machine",
      startedMinutesAgo: 60
    });
    await shop.event("theirs", {
      employeeId: shop.id("them"),
      type: "Labor",
      startedMinutesAgo: 60
    });
    // Started after the operator was last seen: ends at its own start.
    await shop.event("late", {
      employeeId: me,
      type: "Labor",
      startedMinutesAgo: 5
    });
    await shop.seen(me, 12);

    const ended = await endOperatorIdleTime(db, {
      companyId: shop.companyId,
      employeeId: me
    });

    expect(ended.map((e) => e.id).sort()).toEqual(
      [shop.id("labor"), shop.id("late"), shop.id("setup")].sort()
    );
    expect(await shop.endedMinutesAgo("labor")).toBe(12);
    expect(await shop.endedMinutesAgo("late")).toBe(5);
    expect(await shop.endedMinutesAgo("machine")).toBeNull();
    expect(await shop.endedMinutesAgo("theirs")).toBeNull();
    expect(
      await endOperatorIdleTime(db, {
        companyId: shop.companyId,
        employeeId: me
      })
    ).toEqual([]);
  });

  test("ends nothing while the company has the check off", async ({
    transaction: { db }
  }) => {
    const shop = await shopIn(db, null);
    const me = shop.id("me");
    await shop.event("labor", {
      employeeId: me,
      type: "Labor",
      startedMinutesAgo: 60
    });

    expect(
      await endOperatorIdleTime(db, {
        companyId: shop.companyId,
        employeeId: me
      })
    ).toEqual([]);
    expect(await endAbandonedIdleTime(db)).toEqual([]);
    expect(await shop.endedMinutesAgo("labor")).toBeNull();
  });

  test("the sweep ends only operators silent past the timeout and its slack", async ({
    transaction: { db }
  }) => {
    const shop = await shopIn(db, 10);
    const gone = shop.id("gone");
    const answering = shop.id("answering");
    const silent = shop.id("never-seen");
    await shop.event("gone", {
      employeeId: gone,
      type: "Labor",
      startedMinutesAgo: 120
    });
    await shop.seen(gone, 90);
    // Past the timeout but inside the slack: their screen still gets to ask.
    await shop.event("answering", {
      employeeId: answering,
      type: "Labor",
      startedMinutesAgo: 120
    });
    await shop.seen(answering, 12);
    await shop.event("never-seen", {
      employeeId: silent,
      type: "Setup",
      startedMinutesAgo: 30
    });

    const ended = await endAbandonedIdleTime(db);

    expect(ended.map((e) => e.id).sort()).toEqual(
      [shop.id("gone"), shop.id("never-seen")].sort()
    );
    expect(ended.every((e) => e.companyId === shop.companyId)).toBe(true);
    expect(await shop.endedMinutesAgo("gone")).toBe(90);
    expect(await shop.endedMinutesAgo("never-seen")).toBe(30);
    expect(await shop.endedMinutesAgo("answering")).toBeNull();
  });

  test("a heartbeat moves the operator's one row to the database's clock", async ({
    transaction: { db }
  }) => {
    const shop = await shopIn(db);
    const me = shop.id("me");
    await shop.seen(me, 30);
    await recordOperatorActivity(db, {
      companyId: shop.companyId,
      employeeId: me
    });
    await recordOperatorActivity(db, {
      companyId: shop.companyId,
      employeeId: me
    });

    const { rows } = await sql<{ rows: number; current: boolean }>`
      SELECT count(*)::int AS rows, bool_and("lastActiveAt" = now()) AS current
      FROM "operatorActivity" WHERE "employeeId" = ${me}`.execute(db);
    expect(rows[0]).toEqual({ rows: 1, current: true });
  });
});
