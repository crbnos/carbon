// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomUUID } from "node:crypto";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  endSensorMachineTime,
  recordManualMachinePress
} from "@carbon/database/machine-time";
import { parseAbsolute } from "@internationalized/date";
import { type Kysely, sql } from "kysely";
import { describe, expect } from "vitest";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// Fixtures are inserted with `session_replication_role = replica` (foreign
// keys and triggers off), so a Machine event needs no job behind it.

type Row = Record<string, unknown>;

const before = "2026-10-13T08:00:00.000Z";
const at = "2026-10-13T09:00:00.000Z";
const after = "2026-10-13T09:30:00.000Z";

/** The test's own work center and its events, in `db`'s transaction. */
async function stationIn(db: Kysely<KyselyDatabase>) {
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  const run = randomUUID().slice(0, 8);
  const id = (name: string) => `t-${run}-${name}`;
  const companyId = id("company");
  const workCenterId = id("wc");
  const operator = id("operator");

  const insert = (
    table: "productionEvent" | "unattributedMachineTime" | "workCenterDevice",
    given: Row
  ) =>
    db
      .insertInto(table)
      .values({ companyId, createdBy: "system", ...given } as never)
      .execute();

  return {
    id,
    operator,
    otherWorkCenterId: id("wc-other"),
    /** Gives the work center a device. */
    device: () =>
      insert("workCenterDevice", {
        id: id("device"),
        workCenterId,
        integration: "sense",
        externalDeviceId: id("station"),
        deviceName: "Station"
      }),
    machineEvent: (rowId: string, given: Row = {}) =>
      insert("productionEvent", {
        id: id(rowId),
        jobOperationId: id("op"),
        workCenterId,
        type: "Machine",
        startTime: before,
        ...given
      }),
    unattributed: (rowId: string, given: Row = {}) =>
      insert("unattributedMachineTime", {
        id: id(rowId),
        workCenterId,
        startTime: before,
        ...given
      }),
    press: (args: { pressedAt?: string; userId?: string } = {}) =>
      db.transaction().execute((trx) =>
        recordManualMachinePress(trx, {
          workCenterId,
          companyId,
          userId: operator,
          ...args
        })
      ),
    endSensorTime: () =>
      db.transaction().execute((trx) =>
        endSensorMachineTime(trx, {
          workCenterId,
          companyId,
          userId: operator,
          at
        })
      ),
    /** The device's recorded presses. */
    async presses() {
      const { rows } = await sql<Row>`
        SELECT "lastManualChangeAt" = ${after}::timestamptz AS "latest",
               "unplannedPressAt" = ${before}::timestamptz AS "earliest"
        FROM "workCenterDevice" WHERE "id" = ${id("device")}`.execute(db);
      return rows[0];
    },
    /** Whether the row ended exactly at `at`, or is still open (null). */
    async endedAt(
      table: "productionEvent" | "unattributedMachineTime",
      rowId: string
    ) {
      const { rows } = await sql<{ open: boolean; atPress: boolean | null }>`
        SELECT "endTime" IS NULL AS open,
               "endTime" = ${at}::timestamptz AS "atPress"
        FROM ${sql.table(table)} WHERE "id" = ${id(rowId)}`.execute(db);
      const row = rows[0]!;
      return row.open ? null : row.atPress;
    }
  };
}

const stationTest = (
  name: string,
  fn: (t: Awaited<ReturnType<typeof stationIn>>) => Promise<void>
) =>
  databaseTest(name, () =>
    inRolledBackTransaction(async ({ db }) => fn(await stationIn(db)))
  );

describe("machine time against a migrated database", () => {
  describe("recordManualMachinePress", () => {
    stationTest(
      "ends open unattributed time at the press, so it is not counted twice",
      async (t) => {
        await t.device();
        await t.unattributed("running");
        await t.unattributed("later", { startTime: after });
        await t.unattributed("other-wc", { workCenterId: t.otherWorkCenterId });

        const result = await t.press({ pressedAt: at });

        expect(result.mapped).toBe(true);
        expect(await t.endedAt("unattributedMachineTime", "running")).toBe(
          true
        );
        // Started after the press: the sync still owns it.
        expect(await t.endedAt("unattributedMachineTime", "later")).toBeNull();
        expect(
          await t.endedAt("unattributedMachineTime", "other-wc")
        ).toBeNull();
      }
    );

    stationTest(
      "records the press: never earlier than the last one, and keeps the earliest unplanned one",
      async (t) => {
        await t.device();
        // A late press with an earlier time must not move the latest back.
        await t.press({ pressedAt: at });
        await t.press({ pressedAt: after });
        await t.press({ pressedAt: before });

        expect(await t.presses()).toEqual({ latest: true, earliest: true });
      }
    );

    stationTest(
      "takes the press time under the lock when none is given",
      async (t) => {
        await t.device();
        const result = await t.press();
        expect(() => parseAbsolute(result.pressedAt, "UTC")).not.toThrow();
      }
    );

    stationTest("ends another operator's Machine event", async (t) => {
      await t.device();
      await t.machineEvent("operator", { createdBy: t.operator });

      await t.press({ userId: t.id("other-operator"), pressedAt: at });

      expect(await t.endedAt("productionEvent", "operator")).toBe(true);
    });

    stationTest(
      "does not end an event that starts after the press",
      async (t) => {
        await t.device();
        await t.machineEvent("later", { startTime: after });

        await t.press({ pressedAt: at });

        expect(await t.endedAt("productionEvent", "later")).toBeNull();
      }
    );

    stationTest(
      "ends Machine events on a work center with no device",
      async (t) => {
        await t.machineEvent("running");

        const result = await t.press({ pressedAt: at });

        expect(result.mapped).toBe(false);
        expect(await t.endedAt("productionEvent", "running")).toBe(true);
      }
    );

    stationTest(
      "leaves unattributed time on a work center with no device",
      async (t) => {
        await t.unattributed("running");

        const result = await t.press({ pressedAt: at });

        expect(result.mapped).toBe(false);
        expect(
          await t.endedAt("unattributedMachineTime", "running")
        ).toBeNull();
      }
    );
  });

  describe("endSensorMachineTime", () => {
    stationTest(
      "ends the sensor's open time and leaves the operator's",
      async (t) => {
        await t.device();
        await t.machineEvent("sensor");
        await t.machineEvent("operator", { createdBy: t.operator });
        await t.machineEvent("other-wc", { workCenterId: t.otherWorkCenterId });
        await t.unattributed("running");
        await t.unattributed("stopped", { endTime: before });

        const result = await t.endSensorTime();

        // The caller posts exactly the events it ended.
        expect(result.endedEventIds).toEqual([t.id("sensor")]);
        expect(await t.endedAt("productionEvent", "sensor")).toBe(true);
        expect(await t.endedAt("productionEvent", "operator")).toBeNull();
        expect(await t.endedAt("productionEvent", "other-wc")).toBeNull();
        expect(await t.endedAt("unattributedMachineTime", "running")).toBe(
          true
        );
        // Already stopped: its end stays where the sync put it.
        expect(await t.endedAt("unattributedMachineTime", "stopped")).toBe(
          false
        );
      }
    );
  });
});
