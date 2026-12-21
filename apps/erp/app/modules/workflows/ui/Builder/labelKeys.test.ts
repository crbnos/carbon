// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  describeValueType,
  nodeNameLabel,
  nodeTitle,
  outputLabel
} from "./labelKeys";

describe("nodeNameLabel", () => {
  it("drops empty segments rather than emitting double spaces", () => {
    expect(nodeNameLabel("__notify__")).toBe("Notify");
  });
});

describe("outputLabel", () => {
  it("leaves an output it does not know alone", () => {
    expect(outputLabel("releasedBy")).toBe("releasedBy");
  });
});

describe("describeValueType", () => {
  it("falls back to the entity id when no label is supplied", () => {
    expect(describeValueType({ kind: "entity", of: "purchaseOrder" })).toBe(
      "purchaseOrder record"
    );
  });

  it("pluralises inside a list of records", () => {
    expect(
      describeValueType(
        { kind: "list", of: { kind: "entity", of: "job" } },
        "Job"
      )
    ).toBe("a list of Job records");
  });

  it("leaves primitives as plain words", () => {
    expect(describeValueType({ kind: "primitive", of: "string" })).toBe("text");
    expect(describeValueType({ kind: "primitive", of: "date" })).toBe("a date");
  });
});

describe("nodeTitle", () => {
  it("uses the name the user typed", () => {
    expect(nodeTitle("flag_large_po", "Create an issue")).toBe("Flag Large Po");
  });

  it("falls back for an untouched auto-generated name", () => {
    expect(nodeTitle("action_0", "Create an issue")).toBe("Create an issue");
    expect(nodeTitle("trigger_12", "A purchase order is created")).toBe(
      "A purchase order is created"
    );
  });

  it("falls back for a missing or empty name", () => {
    expect(nodeTitle(undefined, "Only if")).toBe("Only if");
    expect(nodeTitle("", "Only if")).toBe("Only if");
  });
});
