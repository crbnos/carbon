// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord, faker } from "@carbon/testing/helpers";
import { issue } from "./issue.ts";

/** Started by the receipt of a part that is inspected: `receipt.inspect()`. */
export const inspection = defineRecord({
  name: "inspection",

  actions: (inspection: { id: string; readableId: string }, context) => {
    const { app, ui } = context;
    const page = `/x/inspection/${inspection.id}`;
    return {
      /** Types each reading into the grid, one row per characteristic:
       *  `readings[c][s]` is characteristic c + 1 on sample s + 1. */
      async measure(readings: number[][]) {
        await app.goto(page);
        await ui.press("By characteristic");
        for (const [c, row] of readings.entries()) {
          for (const [s, value] of row.entries()) {
            await ui.enter(String(c + 1), String(s + 1), value);
          }
        }
      },
      /** Accepts the whole lot, once its samples are recorded. */
      async accept() {
        await app.goto(page);
        await ui.press("Accept Lot");
        await ui.in("dialog").press("Accept Lot", { saves: true });
      },
      /** Rejects the whole lot, which opens an issue to decide what becomes of it. */
      async reject() {
        await app.goto(`/x/inspection/${inspection.id}`);
        await ui.press("Reject Lot");
        await ui.in("dialog").type("Reason", faker.lorem.sentence());
        await ui.in("dialog").press("Reject Lot", { saves: true });
        const id = await ui.recordId("issue");
        return bindRecord(issue, { id }, context);
      },
      /** Accepts `accepted` of the lot; the rest is held under the issue this
       *  opens. */
      async acceptPart(accepted: number) {
        await app.goto(`/x/inspection/${inspection.id}`);
        await ui.press("Partial");
        await ui.in("dialog").type("Accepted quantity", accepted);
        await ui.in("dialog").type("Reason (optional)", faker.lorem.sentence());
        await ui.in("dialog").press("Mark Partial", { saves: true });
        const id = await ui.recordId("issue");
        return bindRecord(issue, { id }, context);
      },
      assert: {
        /** Opened again, its grid shows each reading: those in tolerance as
         *  typed, one out of it flagged as above or below its limits. */
        async hasReadings(readings: { within: number[]; above: number[] }) {
          await app.goto(page);
          await ui.press("By characteristic");
          await ui.sees(
            ...readings.within.map(String),
            // Its arrow is drawn between the value and the words.
            ...readings.above.map(
              (value) =>
                new RegExp(
                  `^${String(value).replace(".", "\\.")}.*Above the upper limit$`
                )
            )
          );
        },
        async hasStatus(status: string) {
          await app.goto(`/x/inspection/${inspection.id}`);
          await ui.status().sees(status);
        }
      }
    };
  }
});
