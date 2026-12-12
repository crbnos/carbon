// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a work instruction written as text stores: each `@[part number]` the
// company has becomes the part link the editor's `@` writes, and a number it
// does not have refuses the text.

import type { Company } from "@tests/helpers/company";
import { addPart, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as items from "~/modules/items/items.server";

const PARTS_EDIT = { "parts.parts": "all" } as const;

/** A made part with a draft method of one operation that uses `material`. */
async function draftOperation(company: Company, key: string, material: string) {
  const assembly = await addPart(company, key, { make: true });
  const makeMethodId = await setMethod(company, assembly, {
    uses: [{ itemId: material, quantity: 4 }],
    operation: `${key}-ASSEMBLE`,
    status: "Draft"
  });
  const { id } = await company.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", makeMethodId)
    .executeTakeFirstOrThrow();
  return id;
}

const instructionOf = async (company: Company, id: string) =>
  (
    await company.db
      .selectFrom("methodOperation")
      .select("workInstruction")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).workInstruction;

describe("writing a method operation's work instruction as text", () => {
  test("links a part named by its number", async ({ as, company }) => {
    const wheel = await addPart(company, "WHEEL");
    const id = await draftOperation(company, "ADCS", wheel);

    const result = await items.setMethodOperationWorkInstruction(
      as.employee(PARTS_EDIT),
      { id, text: `Mount four @[${wheel}] wheels.` }
    );

    expect(result).toBeOk();
    expect(await instructionOf(company, id)).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Mount four " },
            {
              type: "mention",
              attrs: {
                id: wheel,
                label: `${wheel} · WHEEL`,
                mentionSuggestionChar: "@"
              }
            },
            { type: "text", text: " wheels." }
          ]
        }
      ]
    });
  });

  test("refuses another company's part number and keeps the instruction", async ({
    as,
    company,
    otherCompany
  }) => {
    const wheel = await addPart(company, "RIM");
    const id = await draftOperation(company, "HUB", wheel);
    const foreign = await addPart(otherCompany, "SPOKE");
    const before = await instructionOf(company, id);

    const result = await items.setMethodOperationWorkInstruction(
      as.employee(PARTS_EDIT),
      { id, text: `Fit @[${foreign}] to @[${wheel}].` }
    );

    expect(result).toBeRefused({ category: "validation" });
    expect(result).toBeRefused({
      message: `No part has the number ${foreign}.`
    });
    expect(await instructionOf(company, id)).toEqual(before);
  });
});
