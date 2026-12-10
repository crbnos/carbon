// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  faker,
  form,
  type RecordContext,
  type TestFormInput
} from "@carbon/testing/helpers";
import type { methodCommitMessageValidator } from "~/modules/items/items.models";

const commit =
  form<TestFormInput<typeof methodCommitMessageValidator>>("method.commit");

/**
 * Saves the method editor's changes as one revision, through its review: the
 * editor keeps every edit in a draft until then.
 */
export async function saveMethod(ui: RecordContext["ui"]) {
  await ui.press("Review & Save");
  await ui.save(commit, { message: faker.lorem.sentence() });
  // A refused save keeps the review open; a saved one closes it.
  await ui.lacks("Review Changes");
}

/**
 * Adds `quantity` of `part` to the method on the page: at the operation
 * described `operation`, or to the whole method. With `storageUnit`, the
 * line is pulled from that bin at the user's location.
 */
export async function addMethodPart(
  ui: RecordContext["ui"],
  input: {
    part: { readableId: string };
    quantity: number;
    operation?: string;
    storageUnit?: string;
  }
) {
  if (input.operation) {
    await ui.named(input.operation).click();
    await ui.line(input.operation).press("Add Part");
  } else {
    await ui.press("More method actions");
    await ui.press("Add Part to the Whole Method");
  }
  await ui.choose("Item", input.part.readableId);
  await ui.type("Quantity per Parent", input.quantity);
  await ui.press("Add");
  if (input.storageUnit) {
    await ui.named(input.part.readableId).click();
    await ui
      .line(input.part.readableId)
      .choose("Storage Unit", input.storageUnit);
  }
  await saveMethod(ui);
}
