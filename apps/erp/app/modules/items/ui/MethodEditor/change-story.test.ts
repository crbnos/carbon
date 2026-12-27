// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  changeStory,
  type OperationNumber,
  shiftRange,
  storyChangeCount
} from "./change-story";
import type { ReviewGroup, ReviewRow } from "./review-diff";

const row = (over: Partial<ReviewRow> & Pick<ReviewRow, "key">): ReviewRow => ({
  entity: "step",
  op: "update",
  name: null,
  step: null,
  stepName: null,
  move: null,
  reordered: false,
  position: null,
  auto: false,
  causedBy: null,
  fields: [],
  refusals: [],
  ...over
});

const op = (order: string) => ({ type: "operation" as const, order });

const group = (
  operation: string | null,
  order: string | null,
  rows: ReviewRow[]
): ReviewGroup => ({
  operation: operation as ReviewGroup["operation"],
  order,
  name: null,
  correction: null,
  rows
});

describe("changeStory", () => {
  it("tells two operations that traded numbers as one swap, the dragged one first", () => {
    const story = changeStory([
      group("operation:a", "2", [
        row({
          key: "operation:a",
          entity: "operation",
          name: "Cut",
          move: { from: op("1"), to: op("2") },
          auto: true
        })
      ]),
      group("operation:b", "1", [
        row({
          key: "operation:b",
          entity: "operation",
          name: "Weld",
          move: { from: op("2"), to: op("1") }
        })
      ])
    ]);
    expect(story.order).toEqual([
      {
        kind: "swapped",
        a: {
          key: "operation:b",
          name: "Weld",
          from: "2",
          to: "1",
          auto: false
        },
        b: { key: "operation:a", name: "Cut", from: "1", to: "2", auto: true }
      }
    ]);
    // A new number alone is told in the order, not again under the operation.
    expect(story.groups).toEqual([]);
    expect(story.counts.swapped).toBe(1);
  });

  it("tells an operation dragged to the top with the ones it passed, and keeps its other edits under it", () => {
    const description = {
      field: "description",
      label: { id: "Description" },
      before: { type: "text" as const, text: "Inspect" },
      after: { type: "text" as const, text: "Final inspect" },
      diff: null
    };
    const story = changeStory([
      group("operation:d", "1", [
        row({
          key: "operation:d",
          entity: "operation",
          name: "Final inspect",
          move: { from: op("4"), to: op("1") },
          fields: [description]
        })
      ]),
      ...["a", "b", "c"].map((id, i) =>
        group(`operation:${id}`, String(i + 2), [
          row({
            key: `operation:${id}`,
            entity: "operation",
            move: { from: op(String(i + 1)), to: op(String(i + 2)) },
            auto: true
          })
        ])
      )
    ]);
    expect(story.order).toEqual([
      {
        kind: "moved",
        operation: {
          key: "operation:d",
          name: "Final inspect",
          from: "4",
          to: "1",
          auto: false
        },
        shifted: [
          { key: "operation:a", name: null, from: "1", to: "2", auto: true },
          { key: "operation:b", name: null, from: "2", to: "3", auto: true },
          { key: "operation:c", name: null, from: "3", to: "4", auto: true }
        ]
      }
    ]);
    expect(story.groups.map((g) => [g.operation, g.was])).toEqual([
      ["operation:d", "4"]
    ]);
    expect(story.groups[0]!.items.map((i) => [i.kind, i.row.move])).toEqual([
      ["edited", null]
    ]);
  });

  it("puts the tools and parts a moved step carried under that step", () => {
    const story = changeStory([
      group("operation:b", "2", [
        row({
          key: "step:s1",
          name: "Fit blisk",
          move: { from: op("1"), to: op("2") }
        }),
        row({
          key: "tool:t1",
          entity: "tool",
          name: "T-0000032 · CALIPER, DIGITAL",
          move: { from: op("1"), to: op("2") },
          causedBy: "step:s1"
        }),
        row({
          key: "toolStep:t9:s1",
          entity: "toolStep",
          op: "create",
          auto: true,
          causedBy: "step:s1"
        }),
        row({ key: "step:s2", name: "Weld", fields: [] })
      ])
    ]);
    const [moved, edited] = story.groups[0]!.items;
    expect([moved!.kind, moved!.carried.map((c) => [c.kind, c.key])]).toEqual([
      "moved",
      [
        ["moved", "tool:t1"],
        ["linked", "toolStep:t9:s1"]
      ]
    ]);
    expect(edited!.key).toBe("step:s2");
    // The carried rows count with the step that carried them.
    expect(story.counts).toMatchObject({ moved: 1, linked: 0, edited: 1 });
  });

  it("keeps a carried row on its own when its step is not in the same operation's story", () => {
    const story = changeStory([
      group("operation:b", "2", [
        row({
          key: "tool:t1",
          entity: "tool",
          move: { from: op("1"), to: op("2") },
          causedBy: "step:gone"
        })
      ])
    ]);
    expect(story.groups[0]!.items.map((i) => i.key)).toEqual(["tool:t1"]);
  });

  it("tells two steps that traded places as one swap", () => {
    const story = changeStory([
      group("operation:a", "1", [
        row({
          key: "step:s2",
          reordered: true,
          position: { from: 2, to: 3, above: null }
        }),
        row({
          key: "step:s3",
          reordered: true,
          position: { from: 3, to: 2, above: "Deburr" }
        })
      ])
    ]);
    expect(
      story.groups[0]!.items.map((i) => [i.kind, i.key, i.partner?.key])
    ).toEqual([["swapped", "step:s2", "step:s3"]]);
  });

  it("names each change by what happened to the row", () => {
    const story = changeStory([
      group(null, null, [
        row({ key: "material:m1", entity: "material", op: "create" }),
        row({ key: "material:m2", entity: "material", op: "delete" }),
        row({
          key: "materialStep:m3:s1",
          entity: "materialStep",
          op: "create"
        }),
        row({ key: "toolStep:t1:s1", entity: "toolStep", op: "delete" }),
        row({ key: "step:s4", reordered: true })
      ])
    ]);
    expect(story.groups[0]!.items.map((i) => i.kind)).toEqual([
      "added",
      "removed",
      "linked",
      "unlinked",
      "reordered"
    ]);
  });
});

describe("storyChangeCount", () => {
  it("is the sum of the counts by kind, so the total agrees with them", () => {
    const story = changeStory([
      group("operation:a", "1", [
        row({ key: "step:s1", op: "create" }),
        row({ key: "step:s2", op: "create" }),
        row({
          key: "materialStep:m1:s1",
          entity: "materialStep",
          op: "create"
        }),
        row({ key: "step:s3", fields: [] })
      ])
    ]);
    expect(story.counts).toMatchObject({ added: 2, linked: 1, edited: 1 });
    expect(storyChangeCount(story)).toBe(4);
  });

  it("counts a swap of two operations once", () => {
    const story = changeStory([
      group("operation:a", "2", [
        row({
          key: "operation:a",
          entity: "operation",
          move: { from: op("1"), to: op("2") },
          auto: true
        })
      ]),
      group("operation:b", "1", [
        row({
          key: "operation:b",
          entity: "operation",
          move: { from: op("2"), to: op("1") }
        })
      ])
    ]);
    expect(storyChangeCount(story)).toBe(1);
  });
});

describe("shiftRange", () => {
  const n = (from: string, to: string): OperationNumber => ({
    key: from,
    name: null,
    from,
    to,
    auto: true
  });

  it("is one range when consecutive operations all moved by one", () => {
    expect(shiftRange([n("1", "2"), n("2", "3"), n("3", "4")])).toEqual({
      from: ["1", "3"],
      to: ["2", "4"]
    });
  });

  it("is none for numbers with gaps, or a single operation", () => {
    expect(shiftRange([n("10", "20"), n("20", "30")])).toBeNull();
    expect(shiftRange([n("1", "2")])).toBeNull();
  });
});
