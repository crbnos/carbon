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
import type { processValidator } from "~/modules/resources/resources.models";

type ProcessInput = TestFormInput<typeof processValidator>;

const newProcess = form<ProcessInput>("process");

export const process = defineRecord({
  name: "process",

  /** A process done in house. `batchable: true` for one a batch can run. */
  async create({ app, ui }: RecordContext, input: ProcessInput = {}) {
    await app.open("/x/resources/processes/new");
    const entered = await ui.save(newProcess, {
      name: unique(faker.commerce.department()),
      processType: "Process",
      ...input
    });
    return { name: entered.name ?? "", entered };
  },

  actions: () => ({ assert: {} })
});
