// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, type RecordContext } from "@carbon/testing/helpers";

/** A made part's assembly steps, played over its 3D model. One is made from
 *  the model, which only the assembler service converts: no test makes one. */
export function assemblyInstructions({ app, ui }: RecordContext) {
  return {
    assert: {
      /** A new instruction for `part`, which has no 3D model, is refused
       *  before it is saved. */
      async needModelOf(part: { readableId: string }) {
        await app.goto("/x/production/assemblies");
        await ui.press("Add Assembly Instruction");
        const dialog = ui.in("dialog");
        await dialog.choose("Part", part.readableId);
        await dialog.sees(
          "This item has no 3D model. Upload a STEP file on the item's Model tab first."
        );
        await expect(dialog.named("Save")).toBeDisabled();
      }
    }
  };
}
