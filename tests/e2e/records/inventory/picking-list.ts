// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";
import { mesPage } from "../../context.ts";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The parts a job's operation needs, to be brought to it. */
export const pickingList = defineRecord({
  name: "pickingList",

  /** From the picking schedule, for the only operation of `job` with parts to pick. */
  async create({ app, ui }, { job }: { job: { readableId: string } }) {
    await app.goto(`/x/picking-list/schedule?search=${job.readableId}`);
    await ui.press(`Select ${job.readableId}`);
    await ui.press("Generate Picking List 1", { saves: true });
    return { id: await ui.recordId("picking-list") };
  },

  actions: (list, { app, ui }) => {
    const page = `/x/picking-list/${list.id}/details`;
    const onTheFloor = mesPage(`/x/picking/${list.id}`);
    return {
      /** Picks the first line not picked yet. */
      async pick() {
        await app.goto(page);
        await ui.press("Pick", { saves: true });
      },
      /** Puts the first line picked back. */
      async unpick() {
        await app.goto(page);
        await ui.press("Unpick", { saves: true });
      },
      /** Finishes it in the MES, accepting what is still unpicked if asked. */
      async finishInMes() {
        await app.goto(onTheFloor);
        await ui.press("Finish", { saves: true });
        await ui.sees("Finish with material unpicked?");
        await ui.in("dialog").press("Acknowledge & finish", { saves: true });
      },
      /** Picks what the first line needs from the lot `batch`. */
      async pickLot(batch: string) {
        await app.goto(page);
        await ui.press("Scan");
        await ui.in("dialog").press("Select");
        await ui
          .in("dialog", { holding: batch })
          .press("Pick", { saves: true });
      },
      /** Puts what was picked of the lot `batch` back. */
      async unpickLot(batch: string) {
        await app.goto(page);
        await ui.press(`Unpick ${batch}`, { saves: true });
      },
      assert: {
        /** Its first line is picked from these storage units, as it lists them. */
        async picksFrom(storageUnits: string) {
          await app.goto(page);
          await ui.sees(storageUnits);
        },
        /** The lot picker of its first tracked line has no lot to offer. */
        async offersNoLot() {
          await app.goto(page);
          await ui.press("Scan");
          await ui.in("dialog").press("Select");
          await ui.in("dialog").sees("No available tracked entities found");
        },
        async hasStatus(status: string) {
          await app.goto(page);
          await ui.status().sees(status);
        },
        /** The MES refuses to finish it, naming the one of `items` still unpicked. */
        async cannotFinishInMes(items: string[]) {
          await app.goto(onTheFloor);
          await ui.press("Finish", { saves: true });
          await ui.sees(
            new RegExp(
              `^Can't finish — still unpicked: (${items.map(escaped).join("|")})$`
            )
          );
        },
        /** A line shows `quantity` of its picked material gone back to stock;
         *  0 for none. */
        async hasReturned(quantity: number) {
          await app.goto(page);
          if (quantity === 0) await ui.lacks(/^Returned \d/);
          else await ui.sees(`Returned ${quantity}`);
        }
      }
    };
  }
});
