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
import { describe } from "vitest";
import { expect, test } from "../../helpers/test";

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

describe("machine time against a migrated database", () => {
  describe("recordManualMachinePress", () => {
    test("ends open unattributed time at the press, so it is not counted twice", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      await station.unattributed("running");
      await station.unattributed("later", { startTime: after });
      await station.unattributed("other-wc", {
        workCenterId: station.otherWorkCenterId
      });

      const result = await station.press({ pressedAt: at });

      expect(result.mapped).toBe(true);
      expect(await station.endedAt("unattributedMachineTime", "running")).toBe(
        true
      );
      // Started after the press: the sync still owns it.
      expect(
        await station.endedAt("unattributedMachineTime", "later")
      ).toBeNull();
      expect(
        await station.endedAt("unattributedMachineTime", "other-wc")
      ).toBeNull();
    });

    test("records the press: never earlier than the last one, and keeps the earliest unplanned one", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      // A late press with an earlier time must not move the latest back.
      await station.press({ pressedAt: at });
      await station.press({ pressedAt: after });
      await station.press({ pressedAt: before });

      expect(await station.presses()).toEqual({ latest: true, earliest: true });
    });

    test("takes the press time under the lock when none is given", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      const result = await station.press();
      expect(() => parseAbsolute(result.pressedAt, "UTC")).not.toThrow();
    });

    test("ends another operator's Machine event", async ({ transaction }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      await station.machineEvent("operator", { createdBy: station.operator });

      await station.press({
        userId: station.id("other-operator"),
        pressedAt: at
      });

      expect(await station.endedAt("productionEvent", "operator")).toBe(true);
    });

    test("does not end an event that starts after the press", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      await station.machineEvent("later", { startTime: after });

      await station.press({ pressedAt: at });

      expect(await station.endedAt("productionEvent", "later")).toBeNull();
    });

    test("ends Machine events on a work center with no device", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.machineEvent("running");

      const result = await station.press({ pressedAt: at });

      expect(result.mapped).toBe(false);
      expect(await station.endedAt("productionEvent", "running")).toBe(true);
    });

    test("leaves unattributed time on a work center with no device", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.unattributed("running");

      const result = await station.press({ pressedAt: at });

      expect(result.mapped).toBe(false);
      expect(
        await station.endedAt("unattributedMachineTime", "running")
      ).toBeNull();
    });
  });

  describe("endSensorMachineTime", () => {
    test("ends the sensor's open time and leaves the operator's", async ({
      transaction
    }) => {
      const station = await stationIn(transaction.db);
      await station.device();
      await station.machineEvent("sensor");
      await station.machineEvent("operator", { createdBy: station.operator });
      await station.machineEvent("other-wc", {
        workCenterId: station.otherWorkCenterId
      });
      await station.unattributed("running");
      await station.unattributed("stopped", { endTime: before });

      const result = await station.endSensorTime();

      // The caller posts exactly the events it ended.
      expect(result.endedEventIds).toEqual([station.id("sensor")]);
      expect(await station.endedAt("productionEvent", "sensor")).toBe(true);
      expect(await station.endedAt("productionEvent", "operator")).toBeNull();
      expect(await station.endedAt("productionEvent", "other-wc")).toBeNull();
      expect(await station.endedAt("unattributedMachineTime", "running")).toBe(
        true
      );
      // Already stopped: its end stays where the sync put it.
      expect(await station.endedAt("unattributedMachineTime", "stopped")).toBe(
        false
      );
    });
  });
});
