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
import type { workCenterFormValidator } from "~/modules/resources/resources.models";

type WorkCenterInput = TestFormInput<typeof workCenterFormValidator>;

/** When it runs, as its Operating hours list names it: some shifts need the
 *  location's shifts, which a new company has none of. */
type OperatingHours = "All Shifts" | "Lights Out (24×7)";

const newWorkCenter = form<WorkCenterInput>("workCenter");

export const workCenter = defineRecord({
  name: "workCenter",

  /** A work center at the user's location that runs `process`, the
   *  process's name as its picker lists it, during `operatingHours`. */
  async create(
    { app, ui }: RecordContext,
    {
      process,
      operatingHours,
      ...input
    }: Omit<WorkCenterInput, "operatingHours" | "alwaysOn" | "shifts"> & {
      process: string;
      operatingHours?: OperatingHours;
    }
  ) {
    await app.goto("/x/resources/work-centers/new");
    await ui.form("workCenter").choose("Processes", process);
    // Every shift of the location, unless said otherwise.
    if (operatingHours)
      await ui.form("workCenter").choose("Operating hours", operatingHours);
    const entered = await ui.save(newWorkCenter, {
      name: unique(faker.commerce.department()),
      description: faker.commerce.productDescription(),
      laborRate: faker.number.int({ min: 20, max: 80 }),
      machineRate: faker.number.int({ min: 20, max: 80 }),
      overheadRate: faker.number.int({ min: 5, max: 30 }),
      ...input
    });
    return { name: entered.name ?? "", process, entered };
  },

  actions: (workCenter, { app, ui }) => ({
    assert: {
      /** Its form shows when it runs. */
      async runs(operatingHours: OperatingHours) {
        await app.goto("/x/resources/work-centers");
        await ui.named(workCenter.name).click();
        await ui.form("workCenter").sees(operatingHours);
      },

      /** The capacity view (Schedule, People) gives it `hours` free in the
       *  week starting on Monday `monday`. */
      async isFree(hours: number, { monday }: { monday: string }) {
        await app.goto(`/x/priority/people?view=capacity&date=${monday}`);
        await ui
          .in("rowgroup", { holding: workCenter.name })
          .sees(`${hours}h free`);
      }
    }
  })
});
