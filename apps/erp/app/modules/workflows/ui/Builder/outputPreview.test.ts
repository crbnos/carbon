// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ValueType } from "@carbon/ee/workflows";
import { t } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { fieldsOf, groupOutputs, weightOf } from "./outputPreview";

const EVENT: ValueType = {
  kind: "record",
  fields: { summary: t.string, id: t.string, organizer: t.string }
};

describe("what the output-handle popover shows", () => {
  // "a list of objects" on its own is a dead end: the fields are the whole reason
  // an author opens this popover.
  it("names the fields inside an object and inside a list of objects", () => {
    expect(fieldsOf(EVENT)).toEqual(["summary", "id", "organizer"]);
    expect(fieldsOf(t.list(EVENT as never))).toEqual([
      "summary",
      "id",
      "organizer"
    ]);
  });

  it("has nothing to add for a plain value", () => {
    expect(fieldsOf(t.string)).toEqual([]);
    expect(fieldsOf(t.list(t.string as never))).toEqual([]);
    expect(fieldsOf(t.entity("part"))).toEqual([]);
  });

  // The row cap plus an alphabetical tiebreak would otherwise drop the payload and
  // keep the envelope.
  it("ranks the fetched payload above envelope detail", () => {
    expect(weightOf(t.list(EVENT as never))).toBeLessThan(weightOf(t.string));
    expect(weightOf(EVENT)).toBeLessThan(weightOf(t.string));
    expect(weightOf(t.list(t.string as never))).toBeLessThan(
      weightOf(t.string)
    );
  });

  // The bug this helper exists for: ranking the FLAT list and merging only
  // adjacent rows split one node into two sections with another node between them,
  // so the same heading appeared twice.
  it("keeps the picker's node order, ranking only within a node", () => {
    const groups = groupOutputs([
      { nodeName: "a", output: "text", type: t.string },
      { nodeName: "b", output: "text", type: t.string },
      { nodeName: "a", output: "items", type: t.list(EVENT as never) }
    ]);
    // `a` came first upstream and stays first, even though `b` has no payload.
    expect(groups.map((g) => g.nodeName)).toEqual(["a", "b"]);
    // Inside `a`, the fetched payload outranks the plain field.
    expect(groups[0]?.rows.map((r) => r.output)).toEqual(["items", "text"]);
  });
});
