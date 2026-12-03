// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { demandProjectionValidator } from "~/modules/production/production.models";

const newForecast =
  form<TestFormInput<typeof demandProjectionValidator>>("demandForecast");

const LIST = "/x/production/demand-forecasts";

export const demandForecast = defineRecord({
  name: "demandForecast",

  /** How many of `part` are expected each week at the user's location, this
   *  week first. A week not given expects none. */
  async create(
    { app, ui },
    { part, weeks }: { part: { readableId: string }; weeks: number[] }
  ) {
    await app.goto(`${LIST}/new`);
    await ui.save(newForecast, {
      itemId: part.readableId,
      ...Object.fromEntries(weeks.map((quantity, i) => [`week${i}`, quantity]))
    });
    return { part, weeks };
  },

  actions: (forecast, { app, ui }) => {
    /** Opens the forecast from the list, as its planner does. */
    const open = async () => {
      await app.goto(LIST);
      await ui.named(forecast.part.readableId).click();
      await ui.idle();
    };
    return {
      assert: {
        /** The list's row of the part shows each week's quantity. */
        async listsWeeks(quantities: number[]) {
          await app.goto(LIST);
          await ui
            .in("row", { holding: forecast.part.readableId })
            .sees(...quantities.map(String));
        },

        /** Its weeks hold what was entered. */
        async holdsWeeks(quantities: number[]) {
          await open();
          await ui
            .form("demandForecast")
            .shows(
              Object.fromEntries(quantities.map((q, i) => [`week${i}`, q]))
            );
        },

        /** Under a week's quantity, how much of it orders have used up. */
        async hasConsumed(quantity: number) {
          await open();
          await ui.form("demandForecast").sees(`${quantity} consumed`);
        }
      }
    };
  }
});
