// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { unitOfMeasureValidator } from "~/modules/items/items.models";

type Input = TestFormInput<typeof unitOfMeasureValidator>;

export const newUnitOfMeasure = form<Input>("unitOfMeasure");

/**
 * A code no other unit has, at most 10 characters and without spaces. Not
 * from faker: its seed is the same in every test of a run, and the tests
 * share one company.
 */
export const unitCode = () =>
  crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();

async function create({ app, ui }: RecordContext, input: Input = {}) {
  await app.goto("/x/items/uom/new");
  const entered = await ui.save(newUnitOfMeasure, {
    name: unique("Unit"),
    code: unitCode(),
    ...input
  });
  return { name: entered.name ?? "", code: entered.code ?? "", entered };
}

export class UnitOfMeasure extends TestRecord<Made<typeof create>> {
  static readonly recordName = "unitOfMeasure";
  static readonly create = create;
}
