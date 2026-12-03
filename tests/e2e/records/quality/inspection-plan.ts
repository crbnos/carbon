// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type RecordContext,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { inspectionDocumentValidator } from "~/modules/quality/quality.models";

const newPlan =
  form<TestFormInput<typeof inspectionDocumentValidator>>("inspectionPlan");

export const inspectionPlan = defineRecord({
  name: "inspectionPlan",

  /** A plan for `part`, by the part ID its picker lists it by. */
  async create(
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
  },

  actions: (plan, { app, ui }) => {
    let characteristics = 0;
    return {
      /** Adds a measured characteristic, `nominal` give or take `tolerance`.
       *  The plan numbers them 1, 2, … */
      async addCharacteristic({
        nominal,
        tolerance
      }: {
        nominal: number;
        tolerance: number;
      }) {
        await app.goto(`/x/inspection-document/${plan.id}`);
        await ui.press("Add Characteristic");
        const label = String(++characteristics);
        await ui.enter(label, "Nom", nominal);
        await ui.enter(label, "Tol+", tolerance);
        await ui.enter(label, "Tol-", tolerance);
        await ui.sees("Saved");
      },
      assert: {}
    };
  }
});
