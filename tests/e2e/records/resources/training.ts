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
import type { trainingValidator } from "~/modules/resources/resources.models";

const newTraining = form<TestFormInput<typeof trainingValidator>>("training");

export const training = defineRecord({
  name: "training",

  async create(
    { app, ui }: RecordContext,
    input: TestFormInput<typeof trainingValidator> = {}
  ) {
    await app.goto("/x/resources/training/new");
    // What it grants is left empty: a new company has no abilities to pick.
    const entered = await ui.save(newTraining, {
      name: unique(faker.company.catchPhrase()),
      ...input
    });
    return { id: await ui.recordId("training"), entered };
  },

  actions: (training, { app, ui }) => {
    const page = `/x/training/${training.id}`;
    /** Presses a status change in the header, then its dialog's go-ahead. */
    const change = async (to: "Publish" | "Archive") => {
      await app.goto(page);
      await ui.press(to);
      await ui.press(to, { saves: true });
    };
    return {
      /** Opens it to the employees assigned to it. */
      publish: () => change("Publish"),
      /** Takes it away from them. */
      archive: () => change("Archive"),

      assert: {
        async hasStatus(status: "Draft" | "Active" | "Archived") {
          await app.goto(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
