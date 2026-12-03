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

const newWorkCenter = form<WorkCenterInput>("workCenter");

export const workCenter = defineRecord({
  name: "workCenter",

  /** A work center at the user's location that runs `process`, the
   *  process's name as its picker lists it. */
  async create(
    { app, ui }: RecordContext,
    { process, ...input }: WorkCenterInput & { process: string }
  ) {
    await app.open("/x/resources/work-centers/new");
    await ui.form("workCenter").choose("Processes", process);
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

  actions: () => ({ assert: {} })
});
