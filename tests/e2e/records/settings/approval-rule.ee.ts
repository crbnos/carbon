// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { approvalRuleValidator } from "@carbon/ee/approvals";
import {
  any,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";

const newRule =
  form<TestFormInput<typeof approvalRuleValidator>>("approvalRule");

/** Makes every new supplier wait for an approval, which any employee gives. */
export async function requireSupplierApproval({ app, ui }: RecordContext) {
  await app.goto("/x/settings/approval-rules/new?type=supplier");
  const rule = ui.form("approvalRule");
  await rule.press("Who Can Approve");
  await rule.press("All Employees");
  await ui.save(newRule, { defaultApproverId: any, enabled: true });
}

/** Makes a purchase order above `amount` wait for an approval, which any
 *  employee gives. */
export async function requirePurchaseOrderApproval(
  { app, ui }: RecordContext,
  amount: number
) {
  await app.goto("/x/settings/approval-rules/new?type=purchaseOrder");
  const rule = ui.form("approvalRule");
  // The default approver before the approvers: the approvers' list stays open
  // over the fields below it once a company has many groups.
  await rule.choose("Default Approver", any);
  await rule.press("Who Can Approve");
  await rule.press("All Employees");
  await ui.save(newRule, { lowerBoundAmount: amount, enabled: true });
}

/** Deletes the rule whose card's heading reads `rule` ("Purchase Order over
 *  $1.00M"), as its card's menu does. */
export async function deleteApprovalRule(
  { app, ui }: RecordContext,
  rule: string
) {
  await app.goto("/x/settings/approval-rules");
  await ui.in("group", rule).press("More options");
  await ui.press("Delete Rule");
  await ui.press("Delete", { saves: true });
}

/** Makes a change to the method of the item listed as `item` (its ID) wait
 *  for `approver`, by the name the people picker lists them by. */
export async function requireMethodChangeApproval(
  { app, ui }: RecordContext,
  { item, approver }: { item: string; approver: string }
) {
  await app.goto("/x/settings/approval-rules/new?type=methodChangeRequest");
  const rule = ui.form("approvalRule");
  // The approvers last: their list stays open over the fields below it.
  await rule.choose("Item", item);
  await rule.search("Who Can Approve", approver);
  await ui.press(approver);
  await ui.save(newRule, { enabled: true });
}
