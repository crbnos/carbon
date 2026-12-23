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

type Ui = RecordContext["ui"];

const commit =
  form<TestFormInput<typeof methodCommitMessageValidator>>("method.commit");

/** A part as the method editor's item search lists it: its ID, then its name. */
export type MethodPart = {
  readableId: string;
  entered: { name?: string };
};

const listed = (part: MethodPart) =>
  [part.readableId, part.entered.name].filter(Boolean).join(" ");

/**
 * Opens the method editor from the record's page (an item's or a job's),
 * through the link on its method card.
 */
export async function openMethod(ui: Ui) {
  await ui.press("Edit method");
}

/**
 * Selects a row of the method's tree: an operation by its description, a
 * step by its name. The inspector beside the tree then shows its fields.
 */
export async function selectRow(ui: Ui, name: string) {
  await ui.in("tree").press(name);
}

/**
 * Saves the method editor's changes as one revision, through its review: the
 * editor keeps every edit in a draft until then.
 */
export async function saveMethod(ui: Ui) {
  await ui.press("Review and save");
  await ui.save(commit, { message: faker.lorem.sentence() });
  // A refused save keeps the review open; a saved one closes it and leaves
  // nothing to review.
  await ui.sees("No changes");
}

/**
 * Adds an operation that does `process`, from the editor's picker, and
 * leaves it selected.
 */
export async function addMethodOperation(ui: Ui, process: string) {
  await ui.press("Add operation");
  await ui.search("Process", process);
  await ui.press(process);
}

/**
 * Adds `quantity` of `part` to the method on the page: at the operation
 * described `operation`, or to the whole method. With `storageUnit`, the
 * line is pulled from that bin at the user's location.
 */
export async function addMethodPart(
  ui: Ui,
  input: {
    part: MethodPart;
    quantity: number;
    operation?: string;
    storageUnit?: string;
  }
) {
  await openMethod(ui);
  // A part goes on an operation from the operation's inspector, or on the
  // whole method from the tree.
  if (input.operation) {
    await selectRow(ui, input.operation);
    await ui.press("Add part");
  } else {
    await ui.press("Add material");
  }
  await ui.search("Item", input.part.readableId);
  // The new part opens in the inspector.
  await ui.press(listed(input.part));
  await ui.type("Quantity per parent", input.quantity);
  if (input.storageUnit) await ui.choose("Storage unit", input.storageUnit);
  await saveMethod(ui);
}

/**
 * Adds a step named `name` to the operation described `operation`, with
 * `image` as its one slide and the `parts` of the operation's materials put
 * in at it, and saves it.
 */
export async function addMethodStep(
  ui: Ui,
  input: {
    operation: string;
    name: string;
    image: { name: string; mimeType: string; buffer: Buffer };
    parts: MethodPart[];
  }
) {
  await openMethod(ui);
  await selectRow(ui, input.operation);
  // The new step opens in the inspector.
  await ui.press("Add step");
  await ui.type("Step name", input.name);
  await ui.attach("Add Slide", input.image);
  for (const part of input.parts) {
    await ui.press("Add parts");
    await ui.press(listed(part));
  }
  await saveMethod(ui);
  await ui.in("tree").sees(input.name);
}
