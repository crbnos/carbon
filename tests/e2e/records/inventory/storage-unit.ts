// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type RecordContext,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type { storageUnitValidator } from "~/modules/inventory/inventory.models";

type StorageUnitInput = TestFormInput<typeof storageUnitValidator>;

const newStorageUnit = form<StorageUnitInput>("storageUnit");

export const storageUnit = defineRecord({
  name: "storageUnit",

  /** A storage unit at the user's location, which the form proposes. */
  async create({ app, ui }: RecordContext, input: StorageUnitInput = {}) {
    await app.open("/x/inventory/storage-units/new");
    const entered = await ui.save(newStorageUnit, {
      name: unique("Bin"),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
