// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { gateReason, needsAccessReason } from "./needs-access";
import { reasonText } from "./reason-text";

describe("gateReason", () => {
  const needs = (pages: string, level?: string) => ({
    code: "needsAccess",
    values: level ? { pages, level } : { pages }
  });
  const needsAll = (pages: string, levels: Record<string, string>) => ({
    code: "needsAccess",
    values: { pages, match: "all", ...levels }
  });

  it("names the one page of a one-page gate, with its level", () => {
    expect(gateReason({ "accounting.journalEntries": "View" })).toEqual(
      needs("accounting.journalEntries", "View")
    );
  });

  it("names every page the caller lacks as needed, each at its own level", () => {
    const holdsJobs = (gate: object) => "production.jobs" in gate;
    expect(
      gateReason(
        {
          "production.jobs": "View",
          "sales.returns": "Edit",
          "quality.issues": "Create"
        },
        holdsJobs
      )
    ).toEqual(
      needsAll("sales.returns|quality.issues", { levels: "Edit|Create" })
    );
  });

  it("names the one page a gate's caller lacks, without match", () => {
    const holdsParts = (gate: object) => "parts.parts" in gate;
    expect(
      gateReason({ "parts.parts": "View", "parts.tools": "Edit" }, holdsParts)
    ).toEqual(needs("parts.tools", "Edit"));
  });

  it("names every page of a gate when the caller is unknown, all needed", () => {
    expect(
      gateReason({ "parts.parts": "View", "parts.materials": "Create" })
    ).toEqual(
      needsAll("parts.parts|parts.materials", { levels: "View|Create" })
    );
    expect(
      gateReason({ "parts.parts": "Edit", "parts.materials": "Edit" })
    ).toEqual(needsAll("parts.parts|parts.materials", { level: "Edit" }));
  });

  it("names every page when the caller holds each one alone", () => {
    expect(
      gateReason({ "parts.parts": "View", "parts.tools": "Edit" }, () => true)
    ).toEqual(needsAll("parts.parts|parts.tools", { levels: "View|Edit" }));
  });

  it("names every page of a list, with a level only when they share it", () => {
    expect(
      gateReason([{ "parts.parts": "Edit" }, { "parts.tools": "Edit" }])
    ).toEqual(needs("parts.parts|parts.tools", "Edit"));
    expect(
      gateReason([{ "parts.parts": "Edit" }, { "parts.tools": "View" }])
    ).toEqual(needs("parts.parts|parts.tools"));
  });

  it("names no page for a gate or list that asks for none", () => {
    expect(gateReason({})).toBeNull();
    expect(gateReason([{}, {}])).toBeNull();
  });
});

describe("needsAccess", () => {
  it("names one page and the level it needs", () => {
    expect(
      reasonText(needsAccessReason(["accounting.journalEntries"], "View"))
    ).toBe("You need Accounting › Journal Entries: View");
  });

  it("names Edit by the action it adds", () => {
    expect(reasonText(needsAccessReason(["parts.parts"], "Edit"))).toBe(
      "You need Items › Parts: Update"
    );
  });

  it("names every page a caller may hold, without a level", () => {
    expect(
      reasonText(needsAccessReason(["parts.parts", "parts.materials"]))
    ).toBe("You need access to Items › Parts or Items › Materials");
  });

  it("joins the pages of a gate that needs them all with and", () => {
    expect(
      reasonText(gateReason({ "parts.parts": "Edit", "parts.tools": "Edit" })!)
    ).toBe("You need Items › Parts and Items › Tools: Update");
  });

  it("names each page's own level when a gate's pages differ", () => {
    expect(
      reasonText(gateReason({ "parts.parts": "Edit", "parts.tools": "View" })!)
    ).toBe("You need Items › Parts: Update and Items › Tools: View");
  });

  it("joins the pages of a list, any one enough, with or", () => {
    expect(
      reasonText(
        gateReason([{ "parts.parts": "Edit" }, { "parts.tools": "Edit" }])!
      )
    ).toBe("You need Items › Parts or Items › Tools: Update");
  });

  it("reads a reason with no match as any one page", () => {
    expect(
      reasonText({
        code: "needsAccess",
        values: { pages: "parts.parts|parts.tools", level: "View" }
      })
    ).toBe("You need Items › Parts or Items › Tools: View");
  });

  it("names a one-page module by the module alone", () => {
    expect(reasonText(needsAccessReason(["documents"], "View"))).toBe(
      "You need Documents: View"
    );
  });

  it("joins three pages the way the language lists them", () => {
    expect(
      reasonText(
        needsAccessReason(["parts.parts", "parts.tools", "parts.materials"])
      )
    ).toBe(
      "You need access to Items › Parts, Items › Tools, or Items › Materials"
    );
  });

  it("drops a level it does not know rather than print it", () => {
    expect(
      reasonText({
        code: "needsAccess",
        values: { pages: "parts.parts", level: "Owner" }
      })
    ).toBe("You need access to Items › Parts");
  });
});
