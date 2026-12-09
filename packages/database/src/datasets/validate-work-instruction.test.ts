// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { satellite } from "./data/satellite/index.ts";
import { richWithMentions } from "./sql.ts";
import type { BopOperationSpec, Dataset, ItemRef } from "./types.ts";
import { validateDataset } from "./validate.ts";

// A copy of satellite whose first method's first operation is replaced. Only
// the touched arrays are copied: the dataset holds functions structuredClone
// refuses.
function withOperation(patch: Partial<BopOperationSpec>): Dataset {
  const [method, ...methods] = satellite.items.methods;
  const [op, ...ops] = method!.bop;
  return {
    ...satellite,
    items: {
      ...satellite.items,
      methods: [{ ...method!, bop: [{ ...op!, ...patch }, ...ops] }, ...methods]
    }
  };
}

const instructionViolations = (dataset: Dataset) =>
  validateDataset(dataset).filter(
    (v) => v.includes("workInstruction") || v.includes("procedure")
  );

describe("validateDataset: work instructions", () => {
  it("accepts satellite's instructions and their part mentions", () => {
    expect(instructionViolations(satellite)).toEqual([]);
  });

  it("rejects a mention of a part the dataset does not have", () => {
    expect(
      instructionViolations(
        withOperation({ workInstruction: [["Use ", { item: "NO-SUCH-PART" }]] })
      )
    ).toEqual([expect.stringContaining("NO-SUCH-PART")]);
  });

  it("rejects an instruction beside a procedure, which a job would hide", () => {
    expect(
      instructionViolations(
        withOperation({
          procedure: "procedure:Structural Frame Assembly",
          workInstruction: [["Torque in a star pattern."]]
        })
      )
    ).toEqual([expect.stringContaining("never show")]);
  });
});

describe("richWithMentions", () => {
  const plate = {
    id: "item_1",
    readableId: "MAT-AL7075-PLT",
    name: "Aluminum 7075-T651 Plate"
  } as ItemRef;

  it("writes each part as the mention node the editor's @ writes", () => {
    expect(
      JSON.parse(
        richWithMentions(
          [["Check the ", { item: "MAT-AL7075-PLT" }, "."]],
          () => plate
        )
      )
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Check the " },
            {
              type: "mention",
              attrs: {
                id: "item_1",
                label: "MAT-AL7075-PLT · Aluminum 7075-T651 Plate",
                mentionSuggestionChar: "@"
              }
            },
            { type: "text", text: "." }
          ]
        }
      ]
    });
  });

  // The same label `partLinkLabel` (`@carbon/utils/items`) gives a real link.
  it.each([
    ["0", "MAT-AL7075-PLT · Aluminum 7075-T651 Plate"],
    ["B", "MAT-AL7075-PLT.B · Aluminum 7075-T651 Plate"]
  ])(
    "labels a part of revision %j with its number, then name",
    (revision, label) => {
      const doc = JSON.parse(
        richWithMentions([[{ item: "MAT-AL7075-PLT" }]], () => ({
          ...plate,
          revision
        }))
      );
      expect(doc.content[0].content[0].attrs.label).toBe(label);
    }
  );
});
