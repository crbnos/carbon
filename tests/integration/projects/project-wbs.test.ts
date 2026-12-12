// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A project's WBS: elements made from an imported WBS file or from a template,
// codes pinned at award and unpinned for a subtree. Each refusal leaves the
// plan as it was.

import { seed } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  buildElementsFromPart,
  importProjectWbs,
  pinProjectWbsCodes,
  renumberProjectWbsSubtree
} from "~/modules/projects/projects.server";

/** The project's elements by readable id. */
const elementsOf = (f: ProjectCompany) =>
  f.db
    .selectFrom("projectElement")
    .select(["id", "readableId", "parentId", "name", "wbsCode"])
    .where("projectId", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .orderBy("readableId")
    .execute();

/** A second element, TP-2: under `parentId`, or at the top level. */
async function addElement(
  f: ProjectCompany,
  args: { parentId?: string; wbsCode?: string }
) {
  const id = `${f.prefix}-element-2`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("projectElement")
      .values({
        id,
        projectId: f.projectId,
        readableId: "TP-2",
        sequence: 2,
        type: "Task",
        name: "Test",
        parentId: args.parentId ?? null,
        wbsCode: args.wbsCode ?? null,
        stateId: f.state("todo"),
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("project")
      .set({ nextElementSequence: 3 })
      .where("id", "=", f.projectId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  return id;
}

const setCode = (f: ProjectCompany, id: string, wbsCode: string) =>
  f.db
    .updateTable("projectElement")
    .set({ wbsCode })
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .execute();

describe("importing a WBS file", () => {
  test("creates a row without an Element ID under the parent its code names", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    // The fixture's element TP-1 used the first number.
    await f.db
      .updateTable("project")
      .set({ nextElementSequence: 2 })
      .where("id", "=", f.projectId)
      .where("companyId", "=", f.companyId)
      .execute();

    const result = await importProjectWbs(operationContext(f, client, USER), {
      projectId: f.projectId,
      rows: [{ "WBS Code": "1.1", "Parent WBS Code": "1", Name: "Build" }],
      apply: true
    });

    expect(result).toBeOk({
      applied: true,
      created: 1,
      updated: 0,
      linked: 0,
      result: {
        creates: [
          {
            key: "new:2",
            row: 2,
            parentKey: f.elementId,
            name: "Build",
            type: "Task",
            wbsCode: "1.1",
            budget: null,
            startDate: null,
            targetDate: null
          }
        ],
        updates: [],
        links: [],
        errors: []
      }
    });
    expect(await elementsOf(f)).toEqual([
      {
        id: f.elementId,
        readableId: "TP-1",
        parentId: null,
        name: "Design",
        wbsCode: null
      },
      {
        id: expect.any(String),
        readableId: "TP-2",
        parentId: f.elementId,
        name: "Build",
        wbsCode: "1.1"
      }
    ]);
  });

  test("is refused, and creates nothing, while the company has no Unstarted state", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    await seed(f, (trx) =>
      trx
        .updateTable("projectState")
        .set({ group: "Started", isDefault: false })
        .where("id", "=", f.state("todo"))
        .where("companyId", "=", f.companyId)
        .execute()
    );

    const result = await importProjectWbs(operationContext(f, client, USER), {
      projectId: f.projectId,
      rows: [{ Name: "Build" }],
      apply: true
    });

    expect(result).toBeRefused({
      category: "internal",
      // The message only repeats its cause, so the caller sees the generic
      // one; the cause's text stays in the reason, for the log.
      message: "Something went wrong",
      reason: {
        values: {
          text: "The company has no Unstarted state (Settings → Projects)"
        }
      }
    });
    expect((await elementsOf(f)).map((e) => e.readableId)).toEqual(["TP-1"]);
  });
});

describe("pinning the WBS codes", () => {
  test("pins the derived code of every element", async ({ db, client }) => {
    const f = await createProjectCompany(db);
    await addElement(f, {});

    const result = await pinProjectWbsCodes(operationContext(f, client, USER), {
      projectId: f.projectId
    });

    expect(result).toBeOk({ count: 2 });
    expect((await elementsOf(f)).map((e) => e.wbsCode)).toEqual(["1", "2"]);
  });

  test("is refused while two elements have the same code, and pins nothing", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    // TP-1 derives "1", and TP-2 has it pinned.
    await addElement(f, { wbsCode: "1" });

    const result = await pinProjectWbsCodes(operationContext(f, client, USER), {
      projectId: f.projectId
    });

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to pin the WBS codes"
    });
    expect((await elementsOf(f)).map((e) => e.wbsCode)).toEqual([null, "1"]);
  });
});

describe("renumbering a WBS subtree", () => {
  test("unpins the codes of the element and the elements below it", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    await setCode(f, f.elementId, "7");
    await addElement(f, { parentId: f.elementId, wbsCode: "7.4" });

    const result = await renumberProjectWbsSubtree(
      operationContext(f, client, USER),
      { projectId: f.projectId, elementId: f.elementId }
    );

    expect(result).toBeOk({ count: 2 });
    expect((await elementsOf(f)).map((e) => e.wbsCode)).toEqual([null, null]);
  });

  test("keeps every pinned code when the unpin cannot be written", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);
    await setCode(f, f.elementId, "7");
    await addElement(f, { parentId: f.elementId, wbsCode: "7.4" });

    const result = await withRefusedWrites(
      db,
      "projectElement",
      sql`"projectId" = ${sql.lit(f.projectId)} AND "wbsCode" IS NULL`,
      () =>
        renumberProjectWbsSubtree(operationContext(f, client, USER), {
          projectId: f.projectId,
          elementId: f.elementId
        })
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to renumber the WBS"
    });
    expect((await elementsOf(f)).map((e) => e.wbsCode)).toEqual(["7", "7.4"]);
  });
});

describe("building elements from a template", () => {
  test("is refused for a project that is not a template, and creates nothing", async ({
    db,
    client
  }) => {
    const f = await createProjectCompany(db);

    const result = await buildElementsFromPart(
      operationContext(f, client, USER),
      {
        projectId: f.projectId,
        source: "Template",
        templateProjectId: f.projectId,
        depth: 2,
        includeBought: false
      }
    );

    expect(result).toBeRefused({
      category: "internal",
      // The message only repeats its cause, so the caller sees the generic
      // one; the cause's text stays in the reason, for the log.
      message: "Something went wrong",
      reason: { values: { text: "The template was not found" } }
    });
    expect((await elementsOf(f)).map((e) => e.readableId)).toEqual(["TP-1"]);
  });
});
