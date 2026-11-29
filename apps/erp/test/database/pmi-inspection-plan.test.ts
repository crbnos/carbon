// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { randomUUID } from "node:crypto";
import type { KyselyDatabase } from "@carbon/database/client";
import {
  createPmiInspectionPlan,
  deleteUnusedPmiInspectionPlans,
  type PmiPlanCharacteristic
} from "@carbon/database/quality";
import { type Kysely, sql } from "kysely";
import { describe, expect } from "vitest";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// Fixtures are inserted with `session_replication_role = replica` (foreign
// keys and triggers off); the partial unique index
// `inspectionDocument_part_model_key` still holds, which is what makes a
// second plan for one item and model a no-op.

const characteristics: PmiPlanCharacteristic[] = [
  {
    pmiItemId: "d1",
    label: "1",
    description: "Diameter ⌀10 ±0.05",
    nominalValue: "10",
    tolerancePlus: "0.05",
    toleranceMinus: "0.05",
    unit: "mm"
  },
  {
    pmiItemId: "t1",
    label: "2",
    description: "Flatness ⏥ | 0.02",
    nominalValue: "0",
    tolerancePlus: "0.02",
    toleranceMinus: "0",
    unit: "mm"
  }
];

async function plansIn(db: Kysely<KyselyDatabase>) {
  await sql`SET LOCAL session_replication_role = replica`.execute(db);
  const run = randomUUID().slice(0, 8);
  const id = (name: string) => `t-${run}-${name}`;
  const companyId = id("company");
  const model = id("model");

  return {
    db,
    id,
    companyId,
    model,
    insertItem: (itemId: string, readableId: string) =>
      db
        .insertInto("item")
        .values({
          id: itemId,
          companyId,
          readableId,
          name: "Bracket",
          type: "Part",
          itemTrackingType: "Inventory",
          createdBy: "system"
        })
        .execute(),
    insertPlan: (planId: string, partId: string, name: string) =>
      db
        .insertInto("inspectionDocument")
        .values({ id: planId, companyId, partId, name, createdBy: "system" })
        .execute(),
    createPlan: (itemId: string) =>
      db.transaction().execute((trx) =>
        createPmiInspectionPlan(trx, {
          companyId,
          itemId,
          modelUploadId: model,
          characteristics,
          createdBy: "system"
        })
      )
  };
}

const planTest = (
  name: string,
  fn: (t: Awaited<ReturnType<typeof plansIn>>) => Promise<void>
) =>
  databaseTest(name, () =>
    inRolledBackTransaction(async ({ db }) => fn(await plansIn(db)))
  );

describe("PMI inspection plans against a migrated database", () => {
  planTest(
    "makes one plan per item and model, with a feature per characteristic",
    async (t) => {
      await t.insertItem(t.id("item"), t.id("BRK"));

      const planId = await t.createPlan(t.id("item"));
      expect(planId).not.toBeNull();
      // A second event for the same item and model (a re-optimise) makes none.
      expect(await t.createPlan(t.id("item"))).toBeNull();

      const plans = await t.db
        .selectFrom("inspectionDocument")
        .select(["name", "storagePath"])
        .where("companyId", "=", t.companyId)
        .where("partId", "=", t.id("item"))
        .where("modelUploadId", "=", t.model)
        .execute();
      expect(plans).toEqual([{ name: t.id("BRK"), storagePath: null }]);

      const features = await t.db
        .selectFrom("inspectionFeature")
        .select(["label", "pmiItemId", "pageNumber", "type", "nominalValue"])
        .where("inspectionDocumentId", "=", planId!)
        .orderBy("label")
        .execute();
      expect(features).toEqual([
        {
          label: "1",
          pmiItemId: "d1",
          pageNumber: 1,
          type: "Measurement",
          nominalValue: "10"
        },
        {
          label: "2",
          pmiItemId: "t1",
          pageNumber: 1,
          type: "Measurement",
          nominalValue: "0"
        }
      ]);
    }
  );

  planTest(
    "suffixes a drawing number another plan already holds",
    async (t) => {
      await t.insertItem(t.id("item"), t.id("BRK"));
      await t.insertPlan(t.id("pdf-plan"), t.id("item"), t.id("BRK"));

      const planId = await t.createPlan(t.id("item"));
      const plan = await t.db
        .selectFrom("inspectionDocument")
        .select("name")
        .where("id", "=", planId!)
        .executeTakeFirstOrThrow();
      expect(plan.name).toBe(`${t.id("BRK")} (1)`);
    }
  );

  planTest(
    "deletes the items' unused PMI plans before an item delete, and keeps the rest",
    async (t) => {
      const { db, id, companyId } = t;
      await t.insertItem(id("item"), id("BRK"));
      const unused = await t.createPlan(id("item"));
      await t.insertItem(id("item-used"), id("BRK-USED"));
      const used = await t.createPlan(id("item-used"));
      await db
        .insertInto("inspection")
        .values({
          id: id("lot"),
          companyId,
          inspectionId: id("lot"),
          itemId: id("item-used"),
          lotSize: 1,
          samplingStandard: "ANSI_Z1_4",
          samplingPlanType: "All",
          sampleSize: 1,
          acceptanceNumber: 0,
          rejectionNumber: 1,
          sourceDocument: "Receipt",
          sourceDocumentId: id("receipt"),
          inspectionDocumentId: used,
          createdBy: "system"
        })
        .execute();
      // A plan made by hand (no model) is never touched.
      await t.insertPlan(id("manual"), id("item"), "Manual");

      const deleted = await db.transaction().execute((trx) =>
        deleteUnusedPmiInspectionPlans(trx, {
          companyId,
          itemIds: [id("item"), id("item-used")]
        })
      );
      expect(deleted).toBe(1);

      const left = await db
        .selectFrom("inspectionDocument")
        .select("id")
        .where("companyId", "=", companyId)
        .execute();
      expect(left.map((row) => row.id).sort()).toEqual(
        [used, id("manual")].sort()
      );
      expect(left.map((row) => row.id)).not.toContain(unused);
    }
  );
});
