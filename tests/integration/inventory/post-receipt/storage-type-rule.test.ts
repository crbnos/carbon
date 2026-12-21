// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The same storage rule as `storage-type-rule.ee.test.ts`, in the community
// edition: storage rules are a paid feature, so the receipt posts.

import { unwrap } from "@tests/helpers/company";
import {
  frozenPartIntoAmbientBin,
  receiptStatus
} from "@tests/helpers/storage-type-rule";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.server";

test("without STORAGE_RULES the same receipt posts", async ({
  as,
  company
}) => {
  const s = await frozenPartIntoAmbientBin(company, "error");

  unwrap(await postReceipt(as.system(), { receiptId: s.receiptId }));

  expect(await receiptStatus(company, s.receiptId)).toBe("Posted");
});
