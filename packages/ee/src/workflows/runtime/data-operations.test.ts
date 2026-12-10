// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { FilterNode } from "../definition/schema";
import { t } from "../definition/types";
import { filterExecutor } from "./filter";
import { createRuntimeContext } from "./fixtures";
import type { RuntimeValue } from "./types";
import { fromColumn, listValue, primitiveValue } from "./values";

const EVENT = {
  kind: "record" as const,
  fields: {
    summary: t.string,
    attendees: t.list(t.string as never),
    organizer: { kind: "record" as const, fields: { email: t.string } }
  }
};

function event(summary: string, attendees: string[], email: string) {
  return fromColumn(EVENT, { summary, attendees, organizer: { email } });
}

const EVENTS = [
  event("Standup", ["a@x.co", "b@x.co"], "sam@x.co"),
  event("Review", ["c@x.co"], "kim@x.co")
];

const node = (data: Partial<FilterNode["data"]>): FilterNode => ({
  id: "d1",
  name: "d1",
  type: "filter",
  position: { x: 0, y: 0 },
  data: {
    source: { kind: "ref", nodeId: "step", output: "items", path: [] },
    combinator: "and",
    clauses: [],
    operation: "filter",
    flatten: false,
    ...data
  }
});

async function run(
  data: Partial<FilterNode["data"]>,
  items: RuntimeValue[] = EVENTS
) {
  const list = listValue(EVENT, items).value;
  const ctx = createRuntimeContext({ outputs: { step: { items: list } } });
  return filterExecutor.execute(node(data), ctx);
}

function output(result: Awaited<ReturnType<typeof run>>) {
  return result.status === "Succeeded" ? result.outputs?.result : undefined;
}

describe("data node operations", () => {
  // An empty list must not fail the step — the branch after it simply reads nothing.
  describe("pluck", () => {
    // The reason `flatten` is a flag rather than an operation: `list<list<T>>` has
    // no representation, so the flat list is built directly, never nested.
    // Flattening can produce more values than a list may hold. The run history
    // used to say "Took 120 values" over a list holding 100.
    it("yields null for an item missing the field, not a shorter list", async () => {
      const partial = [
        EVENTS[0] as RuntimeValue,
        fromColumn(EVENT, { summary: null })
      ];
      const result = output(
        await run({ operation: "pluck", field: "summary" }, partial)
      );
      // Two items in, two values out — position is what lines a pluck up with
      // its source.
      expect(result?.kind === "list" && result.items).toHaveLength(2);
      expect(result?.kind === "list" && result.items[1]).toEqual({
        kind: "primitive",
        of: "null",
        value: null
      });
    });
  });

  describe("join", () => {
    // A null in the middle would otherwise render as ", , " — an empty slot reads
    // as a missing value, not as a blank one.
    it("drops nulls rather than leaving gaps", async () => {
      const list = listValue(t.string as never, [
        primitiveValue("string", "a"),
        { kind: "primitive", of: "null", value: null },
        primitiveValue("string", "b")
      ]).value;
      const ctx = createRuntimeContext({ outputs: { step: { items: list } } });
      const result = await filterExecutor.execute(
        node({ operation: "join" }),
        ctx
      );
      expect(output(result)).toEqual(primitiveValue("string", "a, b"));
    });
  });

  // Same absence as the definition side: a node saved before this field existed
  // reaches the engine with no `operation`, and must filter exactly as it always did.
});
