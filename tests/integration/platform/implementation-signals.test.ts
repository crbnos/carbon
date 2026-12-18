// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Implementation Hub's product signals, read from the company's rows and
// remembered in the stack's Redis.

import { redis } from "@carbon/kv";
import { expect, test } from "@tests/helpers/test";
import {
  getImplementationSignals,
  implementationSignalsKey
} from "~/modules/shared/shared.service";

test("a signal once seen true is remembered, and the others are still probed", async ({
  client,
  company
}) => {
  const key = implementationSignalsKey(company.companyId);
  // The company has items and no job: only the memory says it has one.
  await redis.set(key, JSON.stringify({ hasJob: true }), "EX", 60);

  const signals = await getImplementationSignals(client, company.companyId);

  expect(signals).toMatchObject({ hasJob: true, hasItems: true });
  expect(JSON.parse((await redis.get(key)) ?? "{}")).toMatchObject({
    hasJob: true,
    hasItems: true
  });
});
