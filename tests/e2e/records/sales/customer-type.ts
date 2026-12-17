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
import type { customerTypeValidator } from "~/modules/sales/sales.models";

type Input = TestFormInput<typeof customerTypeValidator>;

const newRecord = form<Input>("customerType");

async function create({ app, ui }: RecordContext, input: Input = {}) {
  await app.goto("/x/sales/customer-types/new");
  const entered = await ui.save(newRecord, {
    name: unique(faker.commerce.department()),
    ...input
  });
  return { name: entered.name ?? "", entered };
}

export class CustomerType extends TestRecord<Made<typeof create>> {
  static readonly recordName = "customerType";
  static readonly create = create;
}
