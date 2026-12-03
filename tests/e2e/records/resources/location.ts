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
import type { locationValidator } from "~/modules/resources/resources.models";
import { address } from "../made-up.ts";

type LocationInput = TestFormInput<typeof locationValidator>;

const newLocation = form<LocationInput>("location");

export const location = defineRecord({
  name: "location",

  /** Another location of the company, beside the one onboarding made. */
  async create({ app, ui }: RecordContext, input: LocationInput = {}) {
    await app.open("/x/resources/locations/new");
    const entered = await ui.save(newLocation, {
      name: unique(faker.location.city()),
      code: faker.string.alpha({ length: 4, casing: "upper" }),
      ...address(),
      timezone: "America/Chicago",
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
