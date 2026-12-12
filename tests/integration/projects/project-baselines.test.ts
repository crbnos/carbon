// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A baseline snapshots a project's plan: taken by hand, or written when a
// milestone completes. A completed milestone stays completed when its
// baseline cannot be written.

import { withRefusedWrites } from "@tests/helpers/database";
import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  completeProjectMilestone,
  createProjectBaseline
} from "~/modules/projects/projects.server";

const baselinesOf = (f: ProjectCompany) =>
  f.db
    .selectFrom("projectBaseline")
    .select([
      "id",
      "sequence",
      "name",
      "source",
      "milestoneId",
      "elementCount",
      "linkCount"
    ])
    .where("projectId", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .execute();

async function addMilestone(f: ProjectCompany) {
  return f.db
    .insertInto("projectMilestone")
    .values({
      projectId: f.projectId,
      name: "Design review",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
}

/** Whether the milestone was completed in the last minute: by the call. */
const completedJustNow = async (f: ProjectCompany, id: string) =>
  (
    await f.db
      .selectFrom("projectMilestone")
      .select(
        sql<boolean>`coalesce("completedAt" > now() - interval '1 minute', false)`.as(
          "completedJustNow"
        )
      )
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).completedJustNow;

test("takes a Manual baseline of the plan, numbered from the project's first", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  const result = await createProjectBaseline(
    operationContext(f, client, USER),
    { projectId: f.projectId, name: "Award" }
  );

  expect(result).toBeOk({ id: expect.any(String), sequence: 1 });
  // The fixture's plan is one element and no links.
  expect(await baselinesOf(f)).toEqual([
    {
      id: result.unwrap().id,
      sequence: 1,
      name: "Award",
      source: "Manual",
      milestoneId: null,
      elementCount: 1,
      linkCount: 0
    }
  ]);
});

test("a baseline of a project the company does not have is refused", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  const result = await createProjectBaseline(
    operationContext(f, client, USER),
    { projectId: `${f.prefix}-missing`, name: "Award" }
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to take the baseline"
  });
  expect(await baselinesOf(f)).toEqual([]);
});

test("completing a milestone writes a baseline named for it", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const milestone = await addMilestone(f);

  const result = await completeProjectMilestone(
    operationContext(f, client, USER),
    { id: milestone.id, completed: true }
  );

  expect(result).toBeOk({
    id: milestone.id,
    name: "Design review",
    projectId: f.projectId,
    baselineFailed: false
  });
  expect(await completedJustNow(f, milestone.id)).toBe(true);
  expect(await baselinesOf(f)).toMatchObject([
    {
      name: "Design review (completed)",
      source: "Milestone",
      milestoneId: milestone.id,
      elementCount: 1
    }
  ]);
});

test("a milestone stays completed when its baseline cannot be written", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const milestone = await addMilestone(f);

  const result = await withRefusedWrites(
    db,
    "projectBaseline",
    sql`"companyId" = ${sql.lit(f.companyId)}`,
    () =>
      completeProjectMilestone(operationContext(f, client, USER), {
        id: milestone.id,
        completed: true
      })
  );

  expect(result).toBeOk({
    id: milestone.id,
    name: "Design review",
    projectId: f.projectId,
    baselineFailed: true
  });
  expect(await completedJustNow(f, milestone.id)).toBe(true);
  expect(await baselinesOf(f)).toEqual([]);
});
