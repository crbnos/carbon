// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { itemPostingGroupValidator } from "~/modules/items/items.models";

type Input = TestFormInput<typeof itemPostingGroupValidator>;

const newRecord = form<Input>("itemPostingGroup");

async function create({ app, ui }: RecordContext, input: Input = {}) {
  await app.goto("/x/items/groups/new");
  const entered = await ui.save(newRecord, {
    name: unique(faker.commerce.department()),
    description: faker.commerce.productDescription(),
    ...input
  });
  return { name: entered.name ?? "", entered };
}

export class ItemPostingGroup extends TestRecord<Made<typeof create>> {
  static readonly recordName = "itemPostingGroup";
  static readonly create = create;
}
