// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { NeedsAccessReason } from "@carbon/database/access";
import { describe, expect, it } from "vitest";
import { reasonText } from "./reason-text";

const needs = (
  match: "all" | "any",
  ...pages: [string, string][]
): NeedsAccessReason =>
  ({
    code: "needsAccess",
    values: { pages: pages.map(([page, level]) => ({ page, level })), match }
  }) as NeedsAccessReason;

describe("needsAccess", () => {
  it("names one page and the level it needs", () => {
    expect(
      reasonText(needs("all", ["accounting.journalEntries", "View"]))
    ).toBe("You need Accounting › Journal Entries: View");
  });

  it("names Edit by the action it adds", () => {
    expect(reasonText(needs("all", ["parts.parts", "Edit"]))).toBe(
      "You need Items › Parts: Update"
    );
  });

  it("joins the pages of a gate that needs them all with and", () => {
    expect(
      reasonText(needs("all", ["parts.parts", "Edit"], ["parts.tools", "Edit"]))
    ).toBe("You need Items › Parts and Items › Tools: Update");
  });

  it("names each page's own level when the pages differ", () => {
    expect(
      reasonText(needs("all", ["parts.parts", "Edit"], ["parts.tools", "View"]))
    ).toBe("You need Items › Parts: Update and Items › Tools: View");
  });

  it("joins the pages of a list, any one enough, with or", () => {
    expect(
      reasonText(needs("any", ["parts.parts", "Edit"], ["parts.tools", "Edit"]))
    ).toBe("You need Items › Parts or Items › Tools: Update");
  });

  it("names a one-page module by the module alone", () => {
    expect(reasonText(needs("all", ["documents", "View"]))).toBe(
      "You need Documents: View"
    );
  });

  it("joins three pages the way the language lists them", () => {
    expect(
      reasonText(
        needs(
          "any",
          ["parts.parts", "View"],
          ["parts.tools", "View"],
          ["parts.materials", "View"]
        )
      )
    ).toBe("You need Items › Parts, Items › Tools, or Items › Materials: View");
  });

  it("drops a level it does not know rather than print it", () => {
    expect(reasonText(needs("all", ["parts.parts", "Owner"]))).toBe(
      "You need access to Items › Parts"
    );
  });
});
