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
    await app.open("/x/quality/inspection-plans/new");
    const entered = await ui.save(newPlan, {
      partId: input.part.readableId,
      name: unique(faker.commerce.productAdjective())
    });
    return { name: entered.name ?? "" };
  },

  actions: () => ({ assert: {} })
});
