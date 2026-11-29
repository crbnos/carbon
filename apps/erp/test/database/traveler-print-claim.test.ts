// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL) and its PostgREST;
// skipped without one.

// A picking list's travelers print once: the first pick or status change to
// claim the print has it.

import {
  claimTravelerPrint,
  releaseTravelerPrintClaim
} from "@carbon/database/travelers";
import { sql } from "kysely";
import { vi } from "vitest";
import { createCompany, type Company, USER } from "./fixtures/company";
import { type Db } from "./fixtures/database";
import { backendPid } from "./fixtures/row-lock-race";
import { expect, test } from "./test";

const AT = "2026-11-12T10:00:00+00:00";

type Status = "Draft" | "In Progress" | "Completed" | "Partial" | "Cancelled";

async function pickingList(company: Company, status: Status = "In Progress") {
  const id = `${company.prefix}-list-${status}`;
  await company.db
    .insertInto("pickingList")
    .values({
      id,
      pickingListId: id,
      status,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const claim = { pickingListId: id, companyId: company.companyId, at: AT };
  const isPrinted = async () => {
    const { rows } = await sql<{ printed: boolean }>`
      SELECT "travelersPrintedAt" IS NOT NULL AS "printed"
      FROM "pickingList" WHERE "id" = ${id}`.execute(company.db);
    return rows[0]!.printed;
  };
  return { claim, isPrinted };
}

async function withCompany(db: Db, test: (f: Company) => Promise<void>) {
  const f = await createCompany(db);
  await test(f);
}

test("two picks at the same moment print once", ({ connect, client, db }) =>
  withCompany(db, async (f) => {
    const { claim, isPrinted } = await pickingList(f);
    const holder = await connect();
    const monitor = await connect();
    const pid = await backendPid(holder);
    const claims = await holder.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM "pickingList" WHERE "id" = ${claim.pickingListId} FOR UPDATE`.execute(
        trx
      );
      const started = Promise.all([
        claimTravelerPrint(client, claim),
        claimTravelerPrint(client, claim)
      ]);
      // Both have read the list before either writes: the second waits for
      // the first, which waits for this transaction.
      await vi.waitUntil(
        async () => {
          const { rows } = await sql<{ count: number }>`
            WITH waiting AS (
              SELECT pid FROM pg_stat_activity
              WHERE ${pid} = ANY(pg_blocking_pids(pid))
            )
            SELECT count(*)::int AS count FROM pg_stat_activity a
            WHERE a.pid IN (SELECT pid FROM waiting)
              OR pg_blocking_pids(a.pid) && (SELECT array_agg(pid) FROM waiting)
          `.execute(monitor);
          return rows[0]!.count === 2;
        },
        { timeout: 10_000 }
      );
      return { started };
    });
    const results = await claims.started;

    expect(results.map((r) => r.error)).toEqual([null, null]);
    const claimed = results.filter((r) => r.claimed);
    expect(claimed).toEqual([
      { claimed: true, locationId: f.locationId, error: null }
    ]);
    expect(await isPrinted()).toBe(true);
  }));

for (const [status, claimed] of [
  ["In Progress", true],
  ["Completed", true],
  ["Partial", true],
  ["Draft", false],
  ["Cancelled", false]
] as const) {
  test(`${claimed ? "claims" : "does not claim"} a ${status} list`, ({
    client,
    db
  }) =>
    withCompany(db, async (f) => {
      const { claim, isPrinted } = await pickingList(f, status);
      expect((await claimTravelerPrint(client, claim)).claimed).toBe(claimed);
      expect(await isPrinted()).toBe(claimed);
    }));
}

test("claims, and gives back, only its own company's list and its own claim", ({
  client,
  db
}) =>
  withCompany(db, (f) =>
    withCompany(db, async (other) => {
      const { claim, isPrinted } = await pickingList(f);
      const theirs = { ...claim, companyId: other.companyId };
      expect(await claimTravelerPrint(client, theirs)).toEqual({
        claimed: false,
        locationId: null,
        error: null
      });
      expect(await isPrinted()).toBe(false);

      await claimTravelerPrint(client, claim);
      await releaseTravelerPrintClaim(client, theirs);
      // another call's claim, at another time
      await releaseTravelerPrintClaim(client, {
        ...claim,
        at: "2026-11-12T10:00:01+00:00"
      });
      expect(await isPrinted()).toBe(true);

      await releaseTravelerPrintClaim(client, claim);
      expect(await isPrinted()).toBe(false);
    })
  ));
