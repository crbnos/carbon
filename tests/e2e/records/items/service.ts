// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { serviceValidator } from "~/modules/items/items.models";
import type { Context } from "../../context.ts";

type ServiceInput = TestFormInput<typeof serviceValidator>;

const newService = form<ServiceInput>("service");

export const service = defineRecord({
  name: "service",

  /** A service the company sells or buys, named as its pickers list it. */
  async create({ app, ui, setup }: Context, input: ServiceInput = {}) {
    // Made first: it opens a page of its own.
    const postingGroupId = await setup.itemPostingGroup();
    await app.open("/x/service/new");
    const entered = await ui.save(newService, {
      name: unique(faker.commerce.productName()),
      postingGroupId,
      description: faker.commerce.productDescription(),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
