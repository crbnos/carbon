// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";

/** The parts a job's operation needs, to be brought to it. */
export const pickingList = defineRecord({
  name: "pickingList",

  /** From the picking schedule, for the only operation of `job` with parts to pick. */
  async create({ app, ui }, { job }: { job: { readableId: string } }) {
    await app.open(`/x/picking-list/schedule?search=${job.readableId}`);
    await ui.press(`Select ${job.readableId}`);
    await ui.press("Generate Picking List 1", { saves: true });
    return { id: await ui.recordId("picking-list") };
  },

  actions: (list, { app, ui }) => {
    const page = `/x/picking-list/${list.id}/details`;
    return {
      /** Picks the first line not picked yet. */
      async pick() {
        await app.open(page);
        await ui.press("Pick", { saves: true });
      },
      /** Puts the first line picked back. */
      async unpick() {
        await app.open(page);
        await ui.press("Unpick", { saves: true });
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
