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
import type { trainingValidator } from "~/modules/resources/resources.models";

const newTraining = form<TestFormInput<typeof trainingValidator>>("training");

async function create(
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
}

export class Training extends TestRecord<Made<typeof create>> {
  static readonly recordName = "training";
  static readonly create = create;

  private get page() {
    return `/x/training/${this.made.id}`;
  }

  /** Presses a status change in the header, then its dialog's go-ahead. */
  private async change(to: "Publish" | "Archive") {
    await this.app.goto(this.page);
    await this.ui.press(to);
    await this.ui.press(to, { saves: true });
  }

  /** Opens it to the employees assigned to it. */
  async publish() {
    await this.change("Publish");
  }

  /** Takes it away from them. */
  async archive() {
    await this.change("Archive");
  }

  readonly assert = {
    hasStatus: async (status: "Draft" | "Active" | "Archived") => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
