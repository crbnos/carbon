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
import type { supplierTypeValidator } from "~/modules/purchasing/purchasing.models";

type Input = TestFormInput<typeof supplierTypeValidator>;

const newRecord = form<Input>("supplierType");

export const supplierType = defineRecord({
  name: "supplierType",

  async create({ app, ui }: RecordContext, input: Input = {}) {
    await app.open("/x/purchasing/supplier-types/new");
    const entered = await ui.save(newRecord, {
      name: unique(faker.commerce.department()),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
