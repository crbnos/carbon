// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// A storage rule that compares the bin's storage types with the item's own
// storage type, on a plan with storage rules: the rule's severity decides.

import { unwrap } from "@tests/helpers/company";
import {
  frozenPartIntoAmbientBin,
  receiptStatus
} from "@tests/helpers/storage-type-rule";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.server";

type Blocked = {
  violations: { ruleId: string; severity: string; message: string }[];
  acknowledgement?: string;
};

test("an error rule refuses a Frozen item received into an Ambient bin", async ({
  as,
  company
}) => {
  const s = await frozenPartIntoAmbientBin(company, "error");
  const ctx = as.system();

  const blocked = unwrap(
    await postReceipt(ctx, { receiptId: s.receiptId })
  ) as Blocked;
  expect(blocked.violations).toEqual([
    expect.objectContaining({
      ruleId: s.ruleId,
      severity: "error",
      message: s.message
    })
  ]);

  const again = unwrap(
    await postReceipt(ctx, {
      receiptId: s.receiptId,
      acknowledged: true,
      acknowledgement: blocked.acknowledgement
    })
  ) as Blocked;
  expect(again.violations).toHaveLength(1);
  expect(await receiptStatus(company, s.receiptId)).toBe("Draft");
});

test("a warn rule asks for acknowledgement", async ({ as, company }) => {
  const s = await frozenPartIntoAmbientBin(company, "warn");
  const ctx = as.system();

  const warned = unwrap(
    await postReceipt(ctx, { receiptId: s.receiptId })
  ) as Blocked;
  expect(warned.violations).toEqual([
    expect.objectContaining({ ruleId: s.ruleId, severity: "warn" })
  ]);
  expect(await receiptStatus(company, s.receiptId)).toBe("Draft");

  unwrap(
    await postReceipt(ctx, {
      receiptId: s.receiptId,
      acknowledged: true,
      acknowledgement: warned.acknowledgement
    })
  );
  expect(await receiptStatus(company, s.receiptId)).toBe("Posted");
});
