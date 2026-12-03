// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { maintenanceDispatchValidator } from "~/modules/resources/resources.models";
import type { Context } from "../../context.ts";

type DispatchInput = TestFormInput<typeof maintenanceDispatchValidator>;

const newDispatch = form<DispatchInput>("maintenanceDispatch");

/** Maintenance work on a work center. */
export const maintenanceDispatch = defineRecord({
  name: "maintenanceDispatch",

  /** At the shared work center, which it never takes offline: other tests
   *  schedule on it. */
  async create({ app, ui, setup }: Context, input: DispatchInput = {}) {
    const { name: workCenterId } = await setup.workCenter();
    await app.goto("/x/maintenance/new");
    const entered = await ui.save(newDispatch, {
      priority: "Medium",
      source: "Reactive",
      severity: "Support Required",
      workCenterId,
      locationId: "Headquarters",
      oeeImpact: "No Impact",
      takesWorkCenterOffline: false,
      ...input
    });
    return { id: await ui.recordId("maintenance"), entered };
  },

  actions: (dispatch, { app, ui }) => {
    const page = `/x/maintenance/${dispatch.id}`;
    return {
      async start() {
        await app.goto(page);
        await ui.press("Start", { saves: true });
      },
      async complete() {
        await app.goto(page);
        await ui.press("Complete", { saves: true });
      },

      /** What its pages must show. */
      assert: {
        /** Its page shows what was `entered`. */
        async matchesEntered() {
          const { priority, severity, source, workCenterId, locationId } =
            dispatch.entered;
          await app.goto(page);
          await ui.sees(priority, severity, source, workCenterId, locationId);
        },
        async hasStatus(status: string) {
          await app.goto(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});
