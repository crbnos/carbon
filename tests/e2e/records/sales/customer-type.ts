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
import type { customerTypeValidator } from "~/modules/sales/sales.models";

type Input = TestFormInput<typeof customerTypeValidator>;

const newRecord = form<Input>("customerType");

export const customerType = defineRecord({
  name: "customerType",

  async create({ app, ui }: RecordContext, input: Input = {}) {
    await app.open("/x/sales/customer-types/new");
    const entered = await ui.save(newRecord, {
      name: unique(faker.commerce.department()),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
