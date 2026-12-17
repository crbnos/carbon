// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An assembly instruction's steps in the editor: where a new step goes, how a
// sub-assembly (built off to the side, then carried in at a later step) holds
// its steps, and what a published instruction refuses. The editor itself needs
// a converted 3D model, which only the assembler service makes; these are the
// writes its buttons call.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  insertAssemblyInstructionStep,
  makeAssemblySubAssembly,
  ungroupAssemblySubAssembly,
  updateAssemblySubAssembly
} from "~/modules/production/production.service";

/** A draft instruction of `company`, with no steps. */
async function newInstruction(company: Company) {
  return seedBatch(company, async (trx) => {
    const model = await trx
      .insertInto("modelUpload")
      .values({
        modelPath: `${company.companyId}/models/${company.prefix}.step`,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const row = await trx
      .insertInto("assemblyInstruction")
      .values({
        name: `${company.prefix} build`,
        modelUploadId: model.id,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return row.id;
  });
}

/** The editor's calls on one instruction, as `company`'s user. */
function editor(company: Company, assemblyInstructionId: string) {
  const on = {
    assemblyInstructionId,
    companyId: company.companyId,
    userId: USER
  };
  return {
    addStep: (title: string, parentStepId?: string) =>
      insertAssemblyInstructionStep(company.db, { ...on, title, parentStepId }),
    makeSubAssembly: (stepId: string) =>
      makeAssemblySubAssembly(company.db, { ...on, stepId }),
    ungroup: (headerId: string) =>
      ungroupAssemblySubAssembly(company.db, { ...on, headerId }),
    joinAt: (headerId: string, usedInStepId: string | null) =>
      updateAssemblySubAssembly(company.db, { ...on, headerId, usedInStepId }),
    /** The steps in play order: a title, or "sub-assembly" for a header,
     *  with the title of what holds or uses it. */
    async steps() {
      const rows = await company.db
        .selectFrom("assemblyInstructionStep")
        .select([
          "id",
          "title",
          "isSubAssembly",
          "parentStepId",
          "usedInStepId"
        ])
        .where("assemblyInstructionId", "=", assemblyInstructionId)
        .where("companyId", "=", company.companyId)
        .orderBy("sortOrder")
        .execute();
      const name = (id: string | null) => {
        const row = rows.find((candidate) => candidate.id === id);
        return row?.isSubAssembly ? "sub-assembly" : (row?.title ?? null);
      };
      return rows.map((row) => ({
        step: row.isSubAssembly ? "sub-assembly" : row.title,
        in: name(row.parentStepId),
        joinsAt: name(row.usedInStepId)
      }));
    }
  };
}

const top = (step: string) => ({ step, in: null, joinsAt: null });

test("a new step goes after the instruction's last one", async ({
  company
}) => {
  const steps = editor(company, await newInstruction(company));

  await steps.addStep("Frame");
  await steps.addStep("Seat");

  expect(await steps.steps()).toEqual([top("Frame"), top("Seat")]);
});

test("a published instruction's steps cannot be changed", async ({
  company
}) => {
  const id = await newInstruction(company);
  await company.db
    .updateTable("assemblyInstruction")
    .set({ status: "Published" })
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .execute();

  await expect(editor(company, id).addStep("Frame")).rejects.toThrow(
    "Only draft instructions can be edited"
  );
});

test("a sub-assembly's steps play directly before it, and it joins the build at a later step", async ({
  company
}) => {
  const steps = editor(company, await newInstruction(company));
  const bracket = await steps.addStep("Bracket");
  const frame = await steps.addStep("Frame");

  const subAssembly = await steps.makeSubAssembly(bracket);
  await steps.addStep("Bolts", subAssembly);
  await steps.joinAt(subAssembly, frame);

  expect(await steps.steps()).toEqual([
    { step: "Bracket", in: "sub-assembly", joinsAt: null },
    { step: "Bolts", in: "sub-assembly", joinsAt: null },
    { step: "sub-assembly", in: null, joinsAt: "Frame" },
    top("Frame")
  ]);
  // A step already in it, or its own step as the place it joins, is refused.
  await expect(steps.makeSubAssembly(bracket)).rejects.toThrow(
    "This step is already in a sub-assembly"
  );
  await expect(steps.joinAt(subAssembly, bracket)).rejects.toThrow(
    "A sub-assembly can't be used by one of its own steps"
  );
});

test("ungrouping a sub-assembly keeps its steps where they were, in the main build", async ({
  company
}) => {
  const steps = editor(company, await newInstruction(company));
  const bracket = await steps.addStep("Bracket");
  await steps.addStep("Frame");
  const subAssembly = await steps.makeSubAssembly(bracket);
  await steps.addStep("Bolts", subAssembly);

  await steps.ungroup(subAssembly);

  expect(await steps.steps()).toEqual([
    top("Bracket"),
    top("Bolts"),
    top("Frame")
  ]);
});
