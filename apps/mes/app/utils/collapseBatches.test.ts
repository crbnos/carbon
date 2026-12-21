// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The schedule board's batch card: one card per batch, placed where Next up
// ranks it, whatever a filter hides.
import { describe, expect, it } from "vitest";
import type { Item } from "#/components/Kanban";
import { collapseBatches } from "./collapseBatches";

const card = (id: string, priority: number, batchId?: string): Item => ({
  id,
  columnId: "wc_1",
  columnType: "proc_1",
  title: id,
  priority,
  ...(batchId ? { batchId, batchReadableId: "B1" } : {})
});

describe("collapseBatches", () => {
  it("places a batch card by its whole queue when a filter hides its most urgent member", () => {
    // op_a (priority 1) is filtered out; only op_c (priority 5) is visible.
    const visible = [card("op_c", 5, "b1")];
    const queue = new Map([
      [
        "b1",
        [
          { id: "op_a", priority: 1 },
          { id: "op_c", priority: 5 }
        ]
      ]
    ]);
    expect(
      collapseBatches(visible, new Map(), queue).map((item) => ({
        id: item.id,
        priority: item.priority,
        sortId: item.sortId
      }))
    ).toEqual([{ id: "op_c", priority: 1, sortId: "op_a" }]);
  });

  it("leaves a single job's card as it is", () => {
    expect(collapseBatches([card("op_b", 2)], new Map(), new Map())).toEqual([
      card("op_b", 2)
    ]);
  });
});
