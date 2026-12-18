// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  form,
  type Made,
  TestRecord,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { maintenanceDispatchValidator } from "~/modules/resources/resources.models";
import type { Context } from "../../context.ts";

type DispatchInput = TestFormInput<typeof maintenanceDispatchValidator>;

const newDispatch = form<DispatchInput>("maintenanceDispatch");

/** At the shared work center, which it never takes offline: other tests
 *  schedule on it. */
async function create({ app, ui, setup }: Context, input: DispatchInput = {}) {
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
}

/** Maintenance work on a work center. */
export class MaintenanceDispatch extends TestRecord<
  Made<typeof create>,
  Context
> {
  static readonly recordName = "maintenanceDispatch";
  static readonly create = create;

  private get page() {
    return `/x/maintenance/${this.made.id}`;
  }

  async start() {
    await this.app.goto(this.page);
    await this.ui.press("Start", { saves: true });
  }

  async complete() {
    await this.app.goto(this.page);
    await this.ui.press("Complete", { saves: true });
  }

  /** What its pages must show. */
  readonly assert = {
    /** Its page shows what was `entered`. */
    matchesEntered: async () => {
      const { priority, severity, source, workCenterId, locationId } =
        this.made.entered;
      await this.app.goto(this.page);
      await this.ui.sees(priority, severity, source, workCenterId, locationId);
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}
