// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  expect,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { locationValidator } from "~/modules/resources/resources.models";
import { address } from "../made-up.ts";

type LocationInput = TestFormInput<typeof locationValidator>;

const newLocation = form<LocationInput>("location");

/** Another location of the company, beside the one onboarding made. */
async function create({ app, ui }: RecordContext, input: LocationInput = {}) {
  await app.goto("/x/resources/locations/new");
  const entered = await ui.save(newLocation, {
    name: unique(faker.location.city()),
    code: faker.string.alpha({ length: 4, casing: "upper" }),
    ...address(),
    timezone: "America/Chicago",
    ...input
  });
  return { name: entered.name ?? "", entered };
}

export class Location extends TestRecord<Made<typeof create>> {
  static readonly recordName = "location";
  static readonly create = create;

  /** The scheduler then places work here only where an operator is
   *  assigned (Settings, Production). */
  async requireStaffing() {
    await this.app.goto("/x/settings/production");
    await this.ui.press(`Require staffing at ${this.made.name}`, {
      saves: true
    });
  }

  readonly assert = {
    requiresStaffing: async () => {
      await this.app.goto("/x/settings/production");
      await expect(
        this.ui.switch(`Require staffing at ${this.made.name}`)
      ).toBeChecked();
    }
  };
}
