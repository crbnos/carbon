// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildOptionLookup,
  matchCsvValue,
  toMatchableOption
} from "./enumMatch";

describe("buildOptionLookup / matchCsvValue", () => {
  it("ignores empty / whitespace-only keys", () => {
    const lookup = buildOptionLookup([
      { label: "Acme", value: "sup-2", aliases: ["", "   "] }
    ]);
    expect(matchCsvValue(lookup, "acme")).toBe("sup-2");
    expect(matchCsvValue(lookup, "")).toBeUndefined();
  });

  it("keeps the earlier option when an alias collides with a later option's label", () => {
    const lookup = buildOptionLookup([
      { label: "Alpha", value: "a", aliases: ["shared"] },
      { label: "shared", value: "b" }
    ]);
    expect(matchCsvValue(lookup, "shared")).toBe("a");
  });
});

describe("toMatchableOption", () => {
  it("employees match by email only (name is not a match key)", () => {
    const option = toMatchableOption(
      { id: "e1", name: "Jane Doe", email: "jane@co.com" },
      false
    );
    expect(option).toEqual({ label: "jane@co.com", value: "e1" });
  });

  it("supplier with readable IDs hidden: label is name, readableId is an alias", () => {
    const option = toMatchableOption(
      { id: "s1", name: "TW Metals", readableId: "SUP000001" },
      false
    );
    expect(option).toEqual({
      label: "TW Metals",
      value: "s1",
      aliases: ["SUP000001"]
    });
  });

  it("supplier with readable IDs shown: label is readableId, name is an alias", () => {
    const option = toMatchableOption(
      { id: "s1", name: "TW Metals", readableId: "SUP000001" },
      true
    );
    expect(option).toEqual({
      label: "SUP000001",
      value: "s1",
      aliases: ["TW Metals"]
    });
  });
});
