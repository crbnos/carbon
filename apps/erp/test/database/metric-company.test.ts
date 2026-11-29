// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  applyDatasetTiers,
  DATASETS,
  resolveCompanyTimeZone
} from "@carbon/database/datasets";
import { unitOfMeasureCatalog } from "@carbon/database/units-of-measure";
import { sql } from "kysely";
import type { PoolClient } from "pg";
import { expect } from "vitest";
import { seedCompanyReferenceData } from "@packages/database/src/datasets/bootstrap";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

const USER = "system";

const IMPERIAL_CODES = unitOfMeasureCatalog
  .filter((unit) => unit.group === "Imperial")
  .map((unit) => unit.code);

databaseTest(
  "a demo dataset turns on the imperial units it uses in a metric company, and adds back a deleted one",
  () =>
    inRolledBackTransaction(async ({ db, client }) => {
      const pg = client as unknown as PoolClient;
      await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(db);

      const { companyId } = await seedCompanyReferenceData(pg, {
        userId: USER,
        companyName: "Metric Dataset Check"
      });
      // A metric company holds the imperial units inactive; this one has
      // also deleted Inch.
      await db
        .updateTable("unitOfMeasure")
        .set({ active: false })
        .where("companyId", "=", companyId)
        .where("code", "in", IMPERIAL_CODES)
        .execute();
      await db
        .deleteFrom("unitOfMeasure")
        .where("companyId", "=", companyId)
        .where("code", "=", "INCH")
        .execute();

      await applyDatasetTiers(pg, {
        companyId,
        userId: USER,
        dataset: DATASETS.satellite,
        timeZone: await resolveCompanyTimeZone(pg, companyId)
      });

      const units = await db
        .selectFrom("unitOfMeasure")
        .select(["code", "active"])
        .where("companyId", "=", companyId)
        .execute();
      const active = new Map(units.map((row) => [row.code, row.active]));
      // The satellite dataset buys stock by the pound and measures in inches.
      expect(active.get("LB")).toBe(true);
      expect(active.get("INCH")).toBe(true);
      // An imperial unit it does not use stays off.
      expect(active.get("OZ")).toBe(false);
      const items = await db
        .selectFrom("item")
        .select("id")
        .where("companyId", "=", companyId)
        .where("unitOfMeasureCode", "=", "LB")
        .execute();
      expect(items.length).toBeGreaterThan(0);
    })
);
