// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomUUID } from "node:crypto";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  getRecentInspectionGauges,
  RECENT_INSPECTION_GAUGE_LIMIT,
  recordInspectionGauge
} from "@carbon/database/quality";
import { type Kysely, sql } from "kysely";
import { describe } from "vitest";
import { expect, test } from "../../helpers/test";

// Fixtures are inserted with `session_replication_role = replica` (foreign
// keys and triggers off), so a lot needs no job, item or document behind it;
// the engine's own queries then run on real Postgres.

type Row = Record<string, unknown>;

/** The test's own ids and company pair, in `db`'s transaction. */
async function lotsIn(db: Kysely<KyselyDatabase>) {
  // The tables' ids are globally unique, so every id is unique to this test.
  const run = randomUUID().slice(0, 8);
  const id = (name: string) => `t-${run}-${name}`;

  // The NOT NULL columns each fixture table needs that the tests don't vary.
  const required = {
    inspection: (rowId: string): Row => ({
      inspectionId: rowId,
      itemId: id("item"),
      lotSize: 1,
      samplingStandard: "ANSI_Z1_4",
      samplingPlanType: "All",
      sampleSize: 1,
      acceptanceNumber: 0,
      rejectionNumber: 1,
      sourceDocumentId: id("document")
    }),
    inspectionSamplingPlan: (): Row => ({
      sampleSize: 1,
      acceptanceNumber: 0,
      rejectionNumber: 1
    }),
    inspectionFeature: (rowId: string): Row => ({
      inspectionDocumentId: id("drawing"),
      pageNumber: 1,
      label: rowId
    }),
    gauge: (rowId: string): Row => ({ gaugeId: rowId }),
    jobOperation: (): Row => ({ jobId: id("job"), processId: id("process") })
  };

  async function insert(table: keyof typeof required, rows: Row[]) {
    for (const given of rows) {
      await db
        .insertInto(table)
        .values({
          ...required[table](String(given.id)),
          createdBy: "system",
          ...given
        } as never)
        .execute();
    }
  }

  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  return {
    db,
    id,
    insert,
    companyA: id("company-a"),
    companyB: id("company-b")
  };
}

type Lots = Awaited<ReturnType<typeof lotsIn>>;

describe("inspection gauges against a migrated database", () => {
  // ─── recordInspectionGauge ────────────────────────────────────────────────

  describe("recordInspectionGauge", () => {
    async function lot(t: Lots, status = "In Progress") {
      const { db, id, insert, companyA, companyB } = t;
      const lot = id("lot");
      const plan = id("plan");
      await insert("inspectionFeature", [
        { id: id("ftr"), companyId: companyA, gaugeTypeId: id("gt-caliper") },
        { id: id("ftr-any"), companyId: companyA, gaugeTypeId: null }
      ]);
      await insert("inspection", [
        { id: lot, companyId: companyA, status, sourceDocument: "Receipt" },
        {
          id: id("lot-b"),
          companyId: companyB,
          status: "In Progress",
          sourceDocument: "Receipt"
        }
      ]);
      await insert("inspectionSamplingPlan", [
        {
          id: plan,
          inspectionId: lot,
          inspectionFeatureId: id("ftr"),
          companyId: companyA
        },
        {
          id: id("plan-any"),
          inspectionId: lot,
          inspectionFeatureId: id("ftr-any"),
          companyId: companyA
        },
        {
          id: id("plan-b"),
          inspectionId: id("lot-b"),
          inspectionFeatureId: id("ftr"),
          companyId: companyB
        }
      ]);
      await insert("gauge", [
        {
          id: id("caliper"),
          companyId: companyA,
          gaugeTypeId: id("gt-caliper")
        },
        {
          id: id("mic"),
          companyId: companyA,
          gaugeTypeId: id("gt-micrometer")
        },
        {
          id: id("retired"),
          companyId: companyA,
          gaugeTypeId: id("gt-caliper"),
          gaugeStatus: "Inactive"
        },
        {
          id: id("caliper-b"),
          companyId: companyB,
          gaugeTypeId: id("gt-caliper")
        }
      ]);

      return {
        plan,
        record: (
          gaugeId: string | null,
          args: { inspectionId?: string; inspectionFeatureId?: string } = {}
        ) =>
          recordInspectionGauge(db, {
            inspectionId: args.inspectionId ?? lot,
            inspectionFeatureId: args.inspectionFeatureId ?? id("ftr"),
            gaugeId,
            companyId: companyA,
            userId: "system"
          }),
        // now() is the outer transaction's start, so "stamped by the
        // database" reads as equal to it.
        async planRow(planId = plan) {
          const { rows } = await sql<Row>`
            SELECT "gaugeId",
                   "gaugeRecordedAt" IS NOT NULL AS "recorded",
                   "gaugeRecordedAt" = now() AS "recordedNow",
                   "updatedBy",
                   "updatedAt" = now() AS "updatedNow"
            FROM "inspectionSamplingPlan" WHERE id = ${planId}`.execute(db);
          return rows[0]!;
        }
      };
    }

    test("records a gauge of the feature's required type, stamped now()", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("caliper"));
      expect(result).toEqual({
        data: {
          inspectionFeatureId: lots.id("ftr"),
          gaugeId: lots.id("caliper")
        },
        error: null
      });
      expect(await planRow()).toEqual({
        gaugeId: lots.id("caliper"),
        recorded: true,
        recordedNow: true,
        updatedBy: "system",
        updatedNow: true
      });
    });

    test("refuses a gauge of a different type", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("mic"));
      expect(result.error?.message).toBe(
        "Gauge is not of the type this feature requires"
      );
      expect((await planRow()).gaugeId).toBeNull();
    });

    test("accepts any type when the feature names none", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("mic"), {
        inspectionFeatureId: lots.id("ftr-any")
      });
      expect(result.error).toBeNull();
      expect((await planRow(lots.id("plan-any"))).gaugeId).toBe(lots.id("mic"));
    });

    test("refuses an inactive gauge", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("retired"));
      expect(result.error?.message).toBe("Gauge is inactive");
      expect((await planRow()).gaugeId).toBeNull();
    });

    test("refuses another company's gauge", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("caliper-b"));
      expect(result.error?.message).toBe("Gauge not found");
      expect((await planRow()).gaugeId).toBeNull();
    });

    test("refuses another company's lot", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      const result = await record(lots.id("caliper"), {
        inspectionId: lots.id("lot-b")
      });
      expect(result.error?.message).toBe("Inspection not found");
      expect((await planRow(lots.id("plan-b"))).gaugeId).toBeNull();
    });

    test("refuses a plan row that belongs to another company", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow, plan } = await lot(lots);
      await lots.db
        .updateTable("inspectionSamplingPlan")
        .set({ companyId: lots.companyB })
        .where("id", "=", plan)
        .execute();
      const result = await record(lots.id("caliper"));
      expect(result.error?.message).toBe("Inspection feature not found");
      expect((await planRow()).gaugeId).toBeNull();
    });

    for (const status of ["Passed", "Failed", "Partial"]) {
      test(`refuses a ${status} (closed) lot`, async ({ transaction }) => {
        const lots = await lotsIn(transaction.db);
        const { record, planRow } = await lot(lots, status);
        const result = await record(lots.id("caliper"));
        expect(result.error?.message).toBe("Inspection is closed");
        expect((await planRow()).gaugeId).toBeNull();
      });
    }

    test("clears the gauge and its recorded time", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { record, planRow } = await lot(lots);
      await record(lots.id("caliper"));
      const result = await record(null);
      expect(result.error).toBeNull();
      expect(await planRow()).toMatchObject({ gaugeId: null, recorded: false });
    });
  });

  // ─── Deleting a recorded gauge (20261001022340) ───────────────────────────

  describe("deleting a gauge recorded on a lot", () => {
    // The delete's ON DELETE SET NULL re-checks every foreign key of a plan
    // row inserted in this transaction, so these fixtures need a company and
    // feature behind them.
    async function recordedOn(t: Lots, status: string) {
      const { db, id, insert, companyA: companyId } = t;
      const gauge = id("recorded");
      await db
        .insertInto("company")
        .values({
          id: companyId,
          name: companyId,
          companyGroupId: companyId,
          baseCurrencyCode: "USD",
          timezone: "UTC"
        })
        .execute();
      await insert("inspectionFeature", [{ id: id("ftr"), companyId }]);
      await insert("inspection", [
        { id: id("lot"), companyId, status, sourceDocument: "Receipt" }
      ]);
      await insert("inspectionSamplingPlan", [
        {
          id: id("plan"),
          inspectionId: id("lot"),
          inspectionFeatureId: id("ftr"),
          companyId,
          gaugeId: gauge
        }
      ]);
      await insert("gauge", [
        { id: gauge, companyId, gaugeTypeId: id("gt-caliper") }
      ]);
      // Fixtures go in with triggers off; the delete must run with them on.
      await sql`SET LOCAL session_replication_role = origin`.execute(db);
      return () =>
        db
          .deleteFrom("gauge")
          .where("id", "=", gauge)
          .executeTakeFirstOrThrow();
    }

    for (const status of ["Passed", "Failed", "Partial"]) {
      test(`is refused when the lot is ${status}`, async ({ transaction }) => {
        const lots = await lotsIn(transaction.db);
        const deleteGauge = await recordedOn(lots, status);
        await expect(deleteGauge()).rejects.toMatchObject({ code: "23503" });
      });
    }

    test("clears the gauge from an open lot", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const deleteGauge = await recordedOn(lots, "In Progress");
      await deleteGauge();
      const row = await lots.db
        .selectFrom("inspectionSamplingPlan")
        .select("gaugeId")
        .where("id", "=", lots.id("plan"))
        .executeTakeFirstOrThrow();
      expect(row.gaugeId).toBeNull();
    });

    test("lets a company wipe through", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const deleteGauge = await recordedOn(lots, "Passed");
      await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(lots.db);
      await expect(deleteGauge()).resolves.toEqual({
        numDeletedRows: BigInt(1)
      });
    });
  });

  // ─── getRecentInspectionGauges ────────────────────────────────────────────

  describe("getRecentInspectionGauges", () => {
    async function history(t: Lots) {
      const { db, id, insert, companyA, companyB } = t;
      const lathe = id("wc-lathe");
      const mill = id("wc-mill");

      let planSeq = 0;
      const used = (
        inspection: string,
        gauge: string | null,
        gaugeRecordedAt: string | null,
        companyId = companyA
      ): Row => {
        planSeq++;
        return {
          id: id(`isp-${planSeq}`),
          inspectionId: id(inspection),
          inspectionFeatureId: id(`ftr-${planSeq}`),
          companyId,
          gaugeId: gauge && id(gauge),
          gaugeRecordedAt
        };
      };

      const lot = (
        name: string,
        companyId: string,
        sourceDocument: "Job Operation" | "Receipt",
        line: string
      ): Row => ({
        id: id(name),
        companyId,
        sourceDocument,
        sourceDocumentLineId: id(line)
      });

      await insert("jobOperation", [
        { id: id("op-lot"), companyId: companyA, workCenterId: lathe },
        { id: id("op-lathe"), companyId: companyA, workCenterId: lathe },
        { id: id("op-mill"), companyId: companyA, workCenterId: mill },
        { id: id("op-nowc"), companyId: companyA, workCenterId: null },
        // Another company's operations naming the same work center.
        { id: id("op-b"), companyId: companyB, workCenterId: lathe },
        { id: id("op-b2"), companyId: companyB, workCenterId: lathe }
      ]);
      await insert("inspection", [
        lot("lot", companyA, "Job Operation", "op-lot"),
        lot("lathe", companyA, "Job Operation", "op-lathe"),
        lot("mill", companyA, "Job Operation", "op-mill"),
        lot("nowc", companyA, "Job Operation", "op-nowc"),
        lot("receipt-lot", companyA, "Receipt", "rl-1"),
        lot("receipt", companyA, "Receipt", "rl-2"),
        lot("lot-b", companyB, "Job Operation", "op-b"),
        lot("receipt-b", companyB, "Receipt", "rl-3"),
        // Our lot, on another company's lathe operation.
        lot("cross-op", companyA, "Job Operation", "op-b2")
      ]);
      await insert("inspectionSamplingPlan", [
        // Same work center: g-old was used first AND last, so it leads only
        // when ordered by its most recent use.
        used("lathe", "g-old", "2026-09-01T08:00:00Z"),
        used("lathe", "g-new", "2026-09-03T08:00:00Z"),
        used("lot", "g-old", "2026-09-04T08:00:00Z"),
        used("lathe", null, null),
        // Other stations.
        used("mill", "g-mill", "2026-09-05T08:00:00Z"),
        used("receipt", "g-receipt", "2026-09-06T08:00:00Z"),
        used("nowc", "g-nowc", "2026-09-02T08:00:00Z"),
        // Another company's plan row, on its own lathe lot.
        used("lot-b", "g-b-plan", "2026-09-07T08:00:00Z", companyB),
        // Our plan row, on another company's lathe lot.
        used("lot-b", "g-b-lot", "2026-09-08T08:00:00Z"),
        // Our lot whose operation is another company's lathe operation.
        used("cross-op", "g-cross-op", "2026-09-09T08:00:00Z")
      ]);

      return {
        used,
        async recent(name: string) {
          const result = await getRecentInspectionGauges(db, {
            inspectionId: id(name),
            companyId: companyA
          });
          expect(result.error).toBeNull();
          return result.data;
        }
      };
    }

    test("lists a Job Operation lot's work-center gauges, most recent use first", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { recent } = await history(lots);
      expect(await recent("lot")).toEqual([lots.id("g-old"), lots.id("g-new")]);
    });

    test("treats every receipt lot as one station", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { recent } = await history(lots);
      expect(await recent("receipt-lot")).toEqual([lots.id("g-receipt")]);
    });

    test("has no history for an operation without a work center", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { recent } = await history(lots);
      expect(await recent("nowc")).toEqual([]);
    });

    test("has no station for a lot whose operation is another company's", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { recent } = await history(lots);
      expect(await recent("cross-op")).toEqual([]);
    });

    test("returns nothing for another company's lot", async ({
      transaction
    }) => {
      const lots = await lotsIn(transaction.db);
      const { recent } = await history(lots);
      expect(await recent("receipt-b")).toEqual([]);
      expect(await recent("lot-b")).toEqual([]);
    });

    test("keeps the newest gauges up to the limit", async ({ transaction }) => {
      const lots = await lotsIn(transaction.db);
      const { recent, used } = await history(lots);
      const days = Array.from(
        { length: RECENT_INSPECTION_GAUGE_LIMIT + 2 },
        (_, i) => 10 + i
      );
      await lots.insert(
        "inspectionSamplingPlan",
        days.map((day) =>
          used("receipt", `g-${day}`, `2026-09-${day}T08:00:00Z`)
        )
      );
      expect(await recent("receipt-lot")).toEqual(
        days
          .slice(-RECENT_INSPECTION_GAUGE_LIMIT)
          .reverse()
          .map((day) => lots.id(`g-${day}`))
      );
    });
  });
});
