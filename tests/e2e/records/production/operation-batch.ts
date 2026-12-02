// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";

/** Operations of several jobs that are run as one. */
export const operationBatch = defineRecord({
  name: "operationBatch",

  async create(
    { app, ui },
    input: {
      process: string;
      jobs: { readableId: string }[];
    }
  ) {
    await app.open("/x/production/batches/new");
    await ui.choose("Batchable process", input.process);
    for (const job of input.jobs) {
      await ui.type("Search jobs or items", job.readableId);
      await ui.press("Select all");
    }
    await ui.press("Create batch", { saves: true });
    // It opens once it is made.
    await ui.status().sees("Planned");
    return { id: await ui.recordId("production/batches") };
  },

  actions: (batch, { app, ui }) => {
    const page = `/x/production/batches/${batch.id}`;
    return {
      /** Puts it on the shop floor. */
      async release() {
        await app.open(page);
        await ui.press("Release");
        await ui.press("Release Batch", { saves: true });
      },
      assert: {
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
