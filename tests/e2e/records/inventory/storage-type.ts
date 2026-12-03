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
import type { storageTypeValidator } from "~/modules/inventory/inventory.models";

type StorageTypeInput = TestFormInput<typeof storageTypeValidator>;

const newStorageType = form<StorageTypeInput>("storageType");

/** A kind of storage unit: a quarantine cage, a cold room. */
export const storageType = defineRecord({
  name: "storageType",

  async create({ app, ui }: RecordContext, input: StorageTypeInput = {}) {
    await app.goto("/x/inventory/storage-types/new");
    const entered = await ui.save(newStorageType, {
      name: unique("Type"),
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
