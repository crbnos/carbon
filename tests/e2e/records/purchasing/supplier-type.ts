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
import type { supplierTypeValidator } from "~/modules/purchasing/purchasing.models";

type Input = TestFormInput<typeof supplierTypeValidator>;

const newRecord = form<Input>("supplierType");

async function create({ app, ui }: RecordContext, input: Input = {}) {
  await app.goto("/x/purchasing/supplier-types/new");
  const entered = await ui.save(newRecord, {
    name: unique(faker.commerce.department()),
    ...input
  });
  return { name: entered.name ?? "", entered };
}

export class SupplierType extends TestRecord<Made<typeof create>> {
  static readonly recordName = "supplierType";
  static readonly create = create;
}
