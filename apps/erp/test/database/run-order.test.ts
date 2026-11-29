// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import {
  newestRunSaves,
  utcInstant
} from "@packages/planning/src/run-order";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// The decision compares the database's text as strings, which orders as the
// instants do only if utcInstant keeps every microsecond in one UTC form.
describe("utcInstant against the database", () => {
  databaseTest(
    "orders instants a microsecond apart in any session time zone",
    () =>
      inRolledBackTransaction(async ({ db }) => {
        await sql`SET LOCAL TimeZone = 'Asia/Kolkata'`.execute(db);
        const { rows } = await sql<{ earlier: string; later: string }>`
        SELECT
          ${utcInstant(sql`'2026-11-25 05:00:00.999999-05'::timestamptz`)} AS "earlier",
          ${utcInstant(sql`'2026-11-25 11:01:00.000000+01'::timestamptz`)} AS "later"
      `.execute(db);
        expect(rows[0]).toEqual({
          earlier: "2026-11-25T10:00:00.999999Z",
          later: "2026-11-25T10:01:00.000000Z"
        });
        expect(newestRunSaves(rows[0]!.earlier, rows[0]!.later)).toBe(false);
      })
  );

  databaseTest("reads back the same instant it is written as", () =>
    inRolledBackTransaction(async ({ db }) => {
      const { rows } = await sql<{ roundTrip: boolean }>`
        SELECT ${utcInstant(sql`now()`)}::timestamptz = now() AS "roundTrip"
      `.execute(db);
      expect(rows[0]).toEqual({ roundTrip: true });
    })
  );
});
