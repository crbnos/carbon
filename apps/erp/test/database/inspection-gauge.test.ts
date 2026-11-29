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
import { describe, expect } from "vitest";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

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

const gaugeTest = (name: string, fn: (t: Lots) => Promise<void>) =>
  databaseTest(name, () =>
    inRolledBackTransaction(async ({ db }) => fn(await lotsIn(db)))
  );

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

    gaugeTest(
      "records a gauge of the feature's required type, stamped now()",
      async (t) => {
        const { record, planRow } = await lot(t);
        const result = await record(t.id("caliper"));
        expect(result).toEqual({
          data: { inspectionFeatureId: t.id("ftr"), gaugeId: t.id("caliper") },
          error: null
        });
        expect(await planRow()).toEqual({
          gaugeId: t.id("caliper"),
          recorded: true,
          recordedNow: true,
          updatedBy: "system",
          updatedNow: true
        });
      }
    );

    gaugeTest("refuses a gauge of a different type", async (t) => {
      const { record, planRow } = await lot(t);
      const result = await record(t.id("mic"));
      expect(result.error?.message).toBe(
        "Gauge is not of the type this feature requires"
      );
      expect((await planRow()).gaugeId).toBeNull();
    });

    gaugeTest("accepts any type when the feature names none", async (t) => {
      const { record, planRow } = await lot(t);
      const result = await record(t.id("mic"), {
        inspectionFeatureId: t.id("ftr-any")
      });
      expect(result.error).toBeNull();
      expect((await planRow(t.id("plan-any"))).gaugeId).toBe(t.id("mic"));
    });

    gaugeTest("refuses an inactive gauge", async (t) => {
      const { record, planRow } = await lot(t);
      const result = await record(t.id("retired"));
      expect(result.error?.message).toBe("Gauge is inactive");
      expect((await planRow()).gaugeId).toBeNull();
    });

    gaugeTest("refuses another company's gauge", async (t) => {
      const { record, planRow } = await lot(t);
      const result = await record(t.id("caliper-b"));
      expect(result.error?.message).toBe("Gauge not found");
      expect((await planRow()).gaugeId).toBeNull();
    });

    gaugeTest("refuses another company's lot", async (t) => {
      const { record, planRow } = await lot(t);
      const result = await record(t.id("caliper"), {
        inspectionId: t.id("lot-b")
      });
      expect(result.error?.message).toBe("Inspection not found");
      expect((await planRow(t.id("plan-b"))).gaugeId).toBeNull();
    });

    gaugeTest(
      "refuses a plan row that belongs to another company",
      async (t) => {
        const { record, planRow, plan } = await lot(t);
        await t.db
          .updateTable("inspectionSamplingPlan")
          .set({ companyId: t.companyB })
          .where("id", "=", plan)
          .execute();
        const result = await record(t.id("caliper"));
        expect(result.error?.message).toBe("Inspection feature not found");
        expect((await planRow()).gaugeId).toBeNull();
      }
    );

    for (const status of ["Passed", "Failed", "Partial"]) {
      gaugeTest(`refuses a ${status} (closed) lot`, async (t) => {
        const { record, planRow } = await lot(t, status);
        const result = await record(t.id("caliper"));
        expect(result.error?.message).toBe("Inspection is closed");
        expect((await planRow()).gaugeId).toBeNull();
      });
    }

    gaugeTest("clears the gauge and its recorded time", async (t) => {
      const { record, planRow } = await lot(t);
      await record(t.id("caliper"));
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
      gaugeTest(`is refused when the lot is ${status}`, async (t) => {
        const deleteGauge = await recordedOn(t, status);
        await expect(deleteGauge()).rejects.toMatchObject({ code: "23503" });
      });
    }

    gaugeTest("clears the gauge from an open lot", async (t) => {
      const deleteGauge = await recordedOn(t, "In Progress");
      await deleteGauge();
      const row = await t.db
        .selectFrom("inspectionSamplingPlan")
        .select("gaugeId")
        .where("id", "=", t.id("plan"))
        .executeTakeFirstOrThrow();
      expect(row.gaugeId).toBeNull();
    });

    gaugeTest("lets a company wipe through", async (t) => {
      const deleteGauge = await recordedOn(t, "Passed");
      await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(t.db);
      await expect(deleteGauge()).resolves.toEqual({ numDeletedRows: BigInt(1) });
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

    gaugeTest(
      "lists a Job Operation lot's work-center gauges, most recent use first",
      async (t) => {
        const { recent } = await history(t);
        expect(await recent("lot")).toEqual([t.id("g-old"), t.id("g-new")]);
      }
    );

    gaugeTest("treats every receipt lot as one station", async (t) => {
      const { recent } = await history(t);
      expect(await recent("receipt-lot")).toEqual([t.id("g-receipt")]);
    });

    gaugeTest(
      "has no history for an operation without a work center",
      async (t) => {
        const { recent } = await history(t);
        expect(await recent("nowc")).toEqual([]);
      }
    );

    gaugeTest(
      "has no station for a lot whose operation is another company's",
      async (t) => {
        const { recent } = await history(t);
        expect(await recent("cross-op")).toEqual([]);
      }
    );

    gaugeTest("returns nothing for another company's lot", async (t) => {
      const { recent } = await history(t);
      expect(await recent("receipt-b")).toEqual([]);
      expect(await recent("lot-b")).toEqual([]);
    });

    gaugeTest("keeps the newest gauges up to the limit", async (t) => {
      const { recent, used } = await history(t);
      const days = Array.from(
        { length: RECENT_INSPECTION_GAUGE_LIMIT + 2 },
        (_, i) => 10 + i
      );
      await t.insert(
        "inspectionSamplingPlan",
        days.map((day) =>
          used("receipt", `g-${day}`, `2026-09-${day}T08:00:00Z`)
        )
      );
      expect(await recent("receipt-lot")).toEqual(
        days
          .slice(-RECENT_INSPECTION_GAUGE_LIMIT)
          .reverse()
          .map((day) => t.id(`g-${day}`))
      );
    });
  });
});
