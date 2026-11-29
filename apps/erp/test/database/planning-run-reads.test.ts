// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.

// What an MRP run reads for its planning actions: the nettable stock of each
// netting segment, and who owns an action.

import type { KyselyDatabase } from "@carbon/database/client";
import { COMMON_SEGMENT } from "@carbon/database/mrp-engine";
import type { Transaction } from "kysely";
import { afterEach, beforeEach, describe, expect } from "vitest";
import { itemLocationSegmentKey } from "@packages/planning/src/mrp/open-supply-orders";
import { loadSegmentOnHand } from "@packages/planning/src/mrp/planning-actions";
import { loadResponsibleEmployeeResolver } from "@packages/planning/src/mrp/responsible-employee";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "./fixtures/always-post";
import { databaseTest, hasLocalDatabase } from "./fixtures/local-database";

let f: Fixture;
let other: Fixture;

const project = (key: string) => `${f.prefix}-project-${key}`;

type ProjectRow = {
  key: string;
  projectStock: boolean;
  ownerId?: string;
  companyId?: string;
};

const insertProjects = (
  trx: Transaction<KyselyDatabase>,
  rows: ProjectRow[]
) =>
  trx
    .insertInto("project")
    .values(
      rows.map(({ key, ...row }) => ({
        id: project(key),
        name: key,
        companyId: f.companyId,
        createdBy: USER,
        ...row
      }))
    )
    .execute();

describe.skipIf(!hasLocalDatabase)("an MRP run's reads", () => {
  beforeEach(async () => {
    f = await alwaysPostFixture();
    other = await alwaysPostFixture();
  });

  afterEach(async () => {
    await other.cleanup();
    await f.cleanup();
  });

  databaseTest(
    "segment stock is the company's nettable stock, each project stripe in its own segment or in common",
    async () => {
      const quarantine = `${f.prefix}-quarantine`;
      await seed(f, async (trx) => {
        await insertProjects(trx, [
          { key: "stocked", projectStock: true },
          // its stock was turned off: the stripe nets in common
          { key: "off", projectStock: false }
        ]);
        await trx
          .insertInto("storageUnit")
          .values({
            id: quarantine,
            name: "Quarantine",
            locationId: f.locationId,
            nettable: false,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        const stock = (
          quantity: number,
          overrides: {
            projectId?: string;
            storageUnitId?: string;
            companyId?: string;
          } = {}
        ) => ({
          entryType: "Positive Adjmt." as const,
          documentType: "Inventory Receipt" as const,
          itemId: f.partId,
          locationId: f.locationId,
          quantity,
          companyId: f.companyId,
          createdBy: USER,
          ...overrides
        });
        await trx
          .insertInto("itemLedger")
          .values([
            stock(5),
            stock(2, { projectId: project("off") }),
            stock(3, { projectId: project("stocked") }),
            stock(40, { storageUnitId: quarantine }),
            stock(600, { companyId: other.companyId })
          ])
          .execute();
      });

      const key = (segment: string) =>
        itemLocationSegmentKey(f.partId, f.locationId, segment);
      expect(await loadSegmentOnHand(f.db, f.companyId)).toEqual(
        new Map([
          [key(COMMON_SEGMENT), 7],
          [key(project("stocked")), 3]
        ])
      );
      expect(await loadSegmentOnHand(f.db, other.companyId)).toEqual(
        new Map([[key(COMMON_SEGMENT), 600]])
      );
    }
  );

  databaseTest(
    "an action's owner is the most specific one its own company set",
    async () => {
      const user = (key: string) => `${f.prefix}-${key}`;
      const owners = ["manager", "item", "group", "location", "company"];
      const item = (key: string) => `${f.prefix}-item-${key}`;
      const groupId = `${f.prefix}-posting-group`;
      await seed(f, async (trx) => {
        await trx
          .insertInto("user")
          .values(
            [...owners, "theirs"].map((key) => ({
              id: user(key),
              email: `${user(key)}@example.com`
            }))
          )
          .execute();
        await trx
          .updateTable("companySettings")
          .set({ defaultResponsibleEmployee: user("company") })
          .where("id", "=", f.companyId)
          .execute();
        await trx
          .updateTable("location")
          .set({ responsibleEmployee: user("location") })
          .where("id", "=", f.locationId)
          .execute();
        await trx
          .insertInto("itemPostingGroup")
          .values({
            id: groupId,
            name: "Castings",
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("itemPostingGroupResponsibility")
          .values({
            locationId: f.locationId,
            itemPostingGroupId: groupId,
            responsibleEmployee: user("group"),
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
        await trx
          .insertInto("item")
          .values(
            ["owned", "grouped"].map((key) => ({
              id: item(key),
              readableId: item(key),
              name: key,
              type: "Part" as const,
              itemTrackingType: "Inventory" as const,
              replenishmentSystem: "Buy" as const,
              companyId: f.companyId,
              createdBy: USER
            }))
          )
          .execute();
        await trx
          .updateTable("itemCost")
          .set({ itemPostingGroupId: groupId })
          .where("itemId", "in", [item("owned"), item("grouped")])
          .execute();
        await trx
          .insertInto("itemPlanning")
          .values({
            itemId: item("owned"),
            locationId: f.locationId,
            responsibleEmployee: user("item"),
            companyId: f.companyId,
            createdBy: USER
          })
          .onConflict((oc) =>
            oc
              .columns(["itemId", "locationId"])
              .doUpdateSet({ responsibleEmployee: user("item") })
          )
          .execute();
        await insertProjects(trx, [
          { key: "stocked", projectStock: true, ownerId: user("manager") },
          { key: "off", projectStock: false, ownerId: user("manager") },
          {
            key: "theirs",
            projectStock: true,
            ownerId: user("theirs"),
            companyId: other.companyId
          }
        ]);
      });

      const owner = await loadResponsibleEmployeeResolver(f.db, f.companyId);
      const at = f.locationId;
      const elsewhere = f.otherLocationId;
      expect({
        projectSegment: owner(item("owned"), at, project("stocked")),
        item: owner(item("owned"), at),
        // the item's owner is the item's at that location only
        itemElsewhere: owner(item("owned"), elsewhere),
        group: owner(item("grouped"), at),
        location: owner(f.partId, at),
        company: owner(f.partId, elsewhere),
        stockTurnedOff: owner(f.partId, at, project("off")),
        anotherCompanysProject: owner(f.partId, at, project("theirs"))
      }).toEqual({
        projectSegment: user("manager"),
        item: user("item"),
        itemElsewhere: user("company"),
        group: user("group"),
        location: user("location"),
        company: user("company"),
        stockTurnedOff: user("location"),
        anotherCompanysProject: user("location")
      });

      // another company sees none of them
      const theirs = await loadResponsibleEmployeeResolver(
        f.db,
        other.companyId
      );
      expect([
        theirs(item("owned"), at, project("stocked")),
        theirs(item("grouped"), at),
        theirs(f.partId, at)
      ]).toEqual([null, null, null]);
    }
  );
});
