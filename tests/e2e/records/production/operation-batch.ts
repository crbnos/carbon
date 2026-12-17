// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Made,
  type RecordContext,
  TestRecord
} from "@carbon/testing/helpers";

async function create(
  { app, ui }: RecordContext,
  input: {
    process: string;
    jobs: { readableId: string }[];
  }
) {
  await app.goto("/x/production/batches/new");
  await ui.choose("Batchable process", input.process);
  for (const job of input.jobs) {
    await ui.type("Search jobs or items", job.readableId);
    await ui.press("Select all");
  }
  await ui.press("Create batch", { saves: true });
  // It opens once it is made.
  await ui.status().sees("Planned");
  return { id: await ui.recordId("production/batches") };
}

/** Operations of several jobs that are run as one. */
export class OperationBatch extends TestRecord<Made<typeof create>> {
  static readonly recordName = "operationBatch";
  static readonly create = create;

  private get page() {
    return `/x/production/batches/${this.made.id}`;
  }

  /** Puts it on the shop floor. */
  async release() {
    await this.app.goto(this.page);
    await this.ui.press("Release");
    await this.ui.press("Release Batch", { saves: true });
  }

  readonly assert = {
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
