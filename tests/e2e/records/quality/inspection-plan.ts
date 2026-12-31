// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  inspectionDocumentCopyFromValidator,
  inspectionDocumentValidator
} from "~/modules/quality/quality.models";

const newPlan =
  form<TestFormInput<typeof inspectionDocumentValidator>>("inspectionPlan");
const copyFromPlan = form<
  TestFormInput<typeof inspectionDocumentCopyFromValidator>
>("inspectionPlan.copyFrom");

/** A plan for `part`, by the part ID its picker lists it by. */
async function create(
  { app, ui }: RecordContext,
  input: { part: { readableId: string } }
) {
  await app.goto("/x/quality/inspection-plans/new");
  const entered = await ui.save(newPlan, {
    partId: input.part.readableId,
    name: unique(faker.commerce.productAdjective())
  });
  return {
    id: await ui.recordId("inspection-document"),
    name: entered.name ?? ""
  };
}

export class InspectionPlan extends TestRecord<Made<typeof create>> {
  static readonly recordName = "inspectionPlan";
  static readonly create = create;

  private characteristics = 0;

  /** Adds a measured characteristic, `nominal` give or take `tolerance`.
   *  The plan numbers them 1, 2, … */
  async addCharacteristic({
    nominal,
    tolerance
  }: {
    nominal: number;
    tolerance: number;
  }) {
    const { ui } = this;
    await this.app.goto(`/x/inspection-document/${this.made.id}`);
    await ui.press("Add Characteristic");
    const label = String(++this.characteristics);
    await ui.enter(label, "Nom", nominal);
    await ui.enter(label, "Tol+", tolerance);
    await ui.enter(label, "Tol-", tolerance);
    await ui.sees("Saved");
  }

  /** Makes this plan a copy of `plan`, a plan of `part`, in the editor's
   *  Copy From window. The plan is a Draft, and what it held is replaced. */
  async copyFrom({
    part,
    plan
  }: {
    part: { readableId: string };
    plan: { name: string };
  }) {
    await this.app.goto(`/x/inspection-document/${this.made.id}`);
    await this.ui.press("Copy From");
    await this.ui.save(copyFromPlan, {
      partId: part.readableId,
      copyFromId: plan.name
    });
  }

  readonly assert = {
    /** Opened again, its grid shows a characteristic of this nominal. */
    hasCharacteristic: async ({ nominal }: { nominal: number }) => {
      await this.app.goto(`/x/inspection-document/${this.made.id}`);
      await this.ui.sees(String(nominal));
    }
  };
}
