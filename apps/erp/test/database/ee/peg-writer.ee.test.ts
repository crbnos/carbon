// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The peg writer against the local database, in its own planning group.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { expect } from "vitest";
import type { GroupPegInput } from "@packages/ee/src/pegging/mrp-pegging";
import { writeGroupPegs } from "@packages/ee/src/pegging/peg-writer";
import { alwaysPostFixture, seed, USER } from "../fixtures/always-post";
import { databaseTest } from "../fixtures/local-database";

type Group = {
  companyId: string;
  groupId: string;
  itemId: string;
  locationId: string;
  projectIds: string[];
};

/** Runs `fn` in a transaction of a company with a planning group of 3 projects. */
async function inGroup(
  fn: (trx: Kysely<KyselyDatabase>, group: Group) => Promise<void>
) {
  const f = await alwaysPostFixture();
  try {
    const { companyId, locationId } = f;
    const groupId = `${f.prefix}-planning-group`;
    const projectIds = ["P-101", "P-102", "P-103"].map(
      (name) => `${f.prefix}-${name}`
    );
    await seed(f, async (trx) => {
      await trx
        .insertInto("planningGroup")
        .values({
          id: groupId,
          companyId,
          name: "Peg writer test",
          locationId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("project")
        .values(
          projectIds.map((id) => ({
            id,
            companyId,
            name: id,
            locationId,
            projectStock: true,
            planningGroupId: groupId,
            createdBy: USER
          }))
        )
        .execute();
    });
    await f.db
      .transaction()
      .execute((trx) =>
        fn(trx, {
          companyId,
          groupId,
          itemId: f.partId,
          locationId,
          projectIds
        })
      );
  } finally {
    await f.cleanup();
  }
}

function inputOf(group: Group, quantities: number[]): GroupPegInput {
  return {
    planningGroupId: group.groupId,
    itemId: group.itemId,
    locationId: group.locationId,
    demands: group.projectIds.map((projectId, index) => ({
      projectId,
      projectElementId: null,
      priority: 100,
      sourceType: "Project Material" as const,
      sourceId: `pem-${index}`,
      needDate: `2026-11-0${index + 1}`,
      quantity: quantities[index]!
    })),
    supplies: [
      {
        supplyType: "Planning Action",
        supplyId: "pa-peg-writer-test",
        ownerProjectId: null,
        availableDate: "2026-10-26",
        quantity: 60
      }
    ]
  };
}

function write(
  trx: Kysely<KyselyDatabase>,
  group: Group,
  runId: string,
  quantities: number[]
) {
  return writeGroupPegs(trx, {
    companyId: group.companyId,
    userId: USER,
    runId,
    inputs: [inputOf(group, quantities)],
    priorityRuleByGroup: { [group.groupId]: "Earliest Need" },
    priorityByProject: {}
  });
}

databaseTest("writes no peg change when a second run has the same inputs", () =>
  inGroup(async (trx, group) => {
    const first = await write(trx, group, "run-1", [20, 30, 10]);
    expect(first).toMatchObject({ superseded: 0, inserted: 3 });

    const second = await write(trx, group, "run-2", [20, 30, 10]);
    expect(second).toEqual({
      superseded: 0,
      inserted: 0,
      exceptionsSet: 0,
      exceptionsCleared: 0
    });
  })
);

databaseTest("supersedes 1 row and inserts 1 row when one demand changes", () =>
  inGroup(async (trx, group) => {
    await write(trx, group, "run-1", [20, 30, 10]);
    const changed = await write(trx, group, "run-2", [20, 30, 5]);
    expect(changed).toMatchObject({ superseded: 1, inserted: 1 });

    const rows = await trx
      .selectFrom("projectPeg")
      .select([
        "projectId",
        "quantity",
        "createdByRunId",
        "supersededAt",
        "supersededByRunId"
      ])
      .where("planningGroupId", "=", group.groupId)
      .where("projectId", "=", group.projectIds[2]!)
      .orderBy("quantity", "desc")
      .execute();
    expect(
      rows.map((row) => [
        Number(row.quantity),
        row.createdByRunId,
        row.supersededByRunId,
        row.supersededAt === null
      ])
    ).toEqual([
      [10, "run-1", "run-2", false],
      [5, "run-2", null, true]
    ]);
  })
);
