// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { demandProjectionValidator } from "~/modules/production/production.models";

const newForecast =
  form<TestFormInput<typeof demandProjectionValidator>>("demandForecast");

const LIST = "/x/production/demand-forecasts";

/** How many of `part` are expected each week at the user's location, this
 *  week first. A week not given expects none. */
async function create(
  { app, ui }: RecordContext,
  { part, weeks }: { part: { readableId: string }; weeks: number[] }
) {
  await app.goto(`${LIST}/new`);
  await ui.save(newForecast, {
    itemId: part.readableId,
    ...Object.fromEntries(weeks.map((quantity, i) => [`week${i}`, quantity]))
  });
  return { part, weeks };
}

export class DemandForecast extends TestRecord<Made<typeof create>> {
  static readonly recordName = "demandForecast";
  static readonly create = create;

  /** Opens the forecast from the list, as its planner does. */
  private async open() {
    await this.app.goto(LIST);
    await this.ui.named(this.made.part.readableId).click();
    await this.ui.idle();
  }

  readonly assert = {
    /** The list's row of the part shows each week's quantity. */
    listsWeeks: async (quantities: number[]) => {
      await this.app.goto(LIST);
      await this.ui
        .in("row", { holding: this.made.part.readableId })
        .sees(...quantities.map(String));
    },

    /** Its weeks hold what was entered. */
    holdsWeeks: async (quantities: number[]) => {
      await this.open();
      await this.ui
        .form("demandForecast")
        .shows(Object.fromEntries(quantities.map((q, i) => [`week${i}`, q])));
    },

    /** Under a week's quantity, how much of it orders have used up. */
    hasConsumed: async (quantity: number) => {
      await this.open();
      await this.ui.form("demandForecast").sees(`${quantity} consumed`);
    }
  };
}
