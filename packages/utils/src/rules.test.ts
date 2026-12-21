// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  FIELD_REGISTRY,
  getFieldDef,
  getFieldsForTargetType
} from "./field-registry";
import { ruleAppliesToItem } from "./rule-filters";
import {
  breakQuantities,
  compileRule,
  compileWithCache,
  evaluateRules,
  getFieldsForTargetTypeAndSurfaces,
  interpolateMessage,
  isFieldAvailableOnSurfaces,
  type RuleContext,
  type StorageRuleRow,
  SURFACE_CONTEXT_AVAILABILITY,
  TRANSACTION_SURFACES
} from "./rules";
import { conditionAstSchema } from "./rules-schema";

const ruleOf = (
  conditions: Array<{
    field: string;
    op: string;
    value?: unknown;
    valueField?: string;
  }>,
  overrides: Partial<StorageRuleRow> = {}
): StorageRuleRow => ({
  id: overrides.id ?? "rule_1",
  targetType: overrides.targetType ?? "item",
  severity: overrides.severity ?? "error",
  message: overrides.message ?? "violated",
  conditionAst: { kind: "all", conditions: conditions as never },
  surfaces: overrides.surfaces,
  updatedAt: overrides.updatedAt ?? "2026-05-04T00:00:00Z",
  active: true
});

/** Whether `left op right` holds. */
const holds = (op: string, left: unknown, right?: unknown) =>
  compileRule(
    ruleOf([{ field: "item.customFields.f", op, value: right }])
  ).predicate({ item: { customFields: { f: left } } });

describe("operators", () => {
  it.each<[unknown, string, unknown, boolean]>([
    ["Part", "eq", "Part", true],
    ["Part", "eq", "Material", false],
    ["Part", "neq", "Part", false],
    ["Part", "neq", "Material", true],
    ["a", "in", ["a", "b"], true],
    ["x", "in", ["a", "b"], false],
    ["a", "in", "abc", false],
    ["x", "notIn", ["a", "b"], true],
    ["a", "notIn", ["a", "b"], false],
    ["grp", "isSet", undefined, true],
    [null, "isSet", undefined, false],
    [undefined, "isSet", undefined, false],
    ["", "isSet", undefined, false],
    ["", "isNotSet", undefined, true],
    ["grp", "isNotSet", undefined, false],
    [101, "gt", 100, true],
    [100, "gt", 100, false],
    [100, "gte", 100, true],
    [99, "gte", 100, false],
    [99, "lt", 100, true],
    [100, "lt", 100, false],
    [100, "lte", 100, true],
    [101, "lte", 100, false],
    // numbers only
    ["300", "gt", 100, false],
    ["300", "gte", 100, false],
    ["30", "lt", 100, false],
    ["30", "lte", 100, false],
    ["cold room", "contains", "cold", true],
    ["cold room", "contains", "hot", false],
    [123, "contains", "2", false],
    ["cold room", "startsWith", "cold", true],
    ["cold room", "startsWith", "room", false],
    ["cold room", "endsWith", "room", true],
    ["cold room", "endsWith", "cold", false],
    [123, "endsWith", "3", false],
    ["x", "unknownOperator", "x", false]
  ])("%j %s %j: %s", (left, op, right, expected) => {
    expect(holds(op, left, right)).toBe(expected);
  });

  // A list on the left (a bin's storage types) matches by any element.
  it.each<[unknown[], string, unknown, boolean]>([
    [["hot", "cold"], "eq", "cold", true],
    [["hot", "ambient"], "eq", "cold", false],
    [["hot", "ambient"], "neq", "cold", true],
    [["hot", "cold"], "neq", "cold", false],
    [["hot", "cold"], "in", ["cold", "frozen"], true],
    [["hot", "ambient"], "in", ["cold", "frozen"], false],
    [["hot", "ambient"], "notIn", ["cold", "frozen"], true],
    [["hot", "cold"], "notIn", ["cold", "frozen"], false],
    [["cold"], "isSet", undefined, true],
    [[], "isSet", undefined, false],
    [[], "isNotSet", undefined, true],
    [["cold"], "isNotSet", undefined, false],
    [["cold room"], "contains", "cold room", true],
    [["cold room"], "contains", "cold", false]
  ])("%j %s %j: %s", (left, op, right, expected) => {
    expect(holds(op, left, right)).toBe(expected);
  });
});

describe("compilePredicate", () => {
  // whether each of two conditions holds -> whether the rule does
  it("unknown root segment → resolver returns undefined → predicate false", () => {
    const compiled = compileRule(
      ruleOf([{ field: "garbage.path", op: "eq", value: "x" }])
    );
    expect(compiled.predicate({})).toBe(false);
  });
});

describe("interpolateMessage", () => {
  it("renders missing ctx tokens as em-dash", () => {
    expect(interpolateMessage("{item.name} is bad", {})).toBe("— is bad");
  });

  it("condition[N].value renders the raw value, not the label", () => {
    expect(
      interpolateMessage(
        "{condition[0].value}",
        {},
        {
          conditions: [
            { field: "storageUnit.storageTypeId", op: "eq", value: "cold-id" }
          ],
          resolveConditionValue: () => "Cold storage"
        }
      )
    ).toBe("cold-id");
  });

  it("condition[N].name resolves the value to its label", () => {
    expect(
      interpolateMessage(
        "{condition[0].name}",
        {},
        {
          conditions: [
            { field: "storageUnit.storageTypeId", op: "eq", value: "cold-id" }
          ],
          resolveConditionValue: () => "Cold storage"
        }
      )
    ).toBe("Cold storage");
  });

  it("condition[N].name falls back to the raw value when unresolved", () => {
    expect(
      interpolateMessage(
        "{condition[0].name}",
        {},
        {
          conditions: [{ field: "transaction.quantity", op: "lt", value: 1000 }]
        }
      )
    ).toBe("1000");
  });

  it("value and name render em-dash for set/not-set operators", () => {
    const conditions = [
      { field: "storageUnit.storageTypeId", op: "isSet" as const }
    ];
    expect(
      interpolateMessage(
        "{condition[0].value}/{condition[0].name}",
        {},
        {
          conditions,
          resolveConditionValue: () => "ignored"
        }
      )
    ).toBe("—/—");
  });
});

describe("evaluateRules", () => {
  it("returns one violation per failed rule with interpolated message", () => {
    const r1 = compileRule(
      ruleOf(
        [
          {
            field: "storageUnit.storageTypeId",
            op: "eq",
            value: "cold"
          }
        ],
        {
          id: "rule_cold",
          severity: "error",
          message: "{item.name} requires cold storage"
        }
      )
    );
    const r2 = compileRule(
      ruleOf([{ field: "transaction.quantity", op: "lt", value: 1000 }], {
        id: "rule_qty",
        severity: "warn",
        message: "Large receipt"
      })
    );

    const violations = evaluateRules(
      [r1, r2],
      {
        item: { name: "Vanilla" },
        storageUnit: { storageTypeId: "ambient" },
        transaction: { quantity: 2000 }
      },
      "receipt"
    );

    expect(violations).toHaveLength(2);
    expect(violations[0]).toEqual({
      ruleId: "rule_cold",
      severity: "error",
      message: "Vanilla requires cold storage"
    });
    expect(violations[1]?.severity).toBe("warn");
  });
});

describe("compileWithCache", () => {
  it("returns same compiled instance on cache hit", () => {
    const row = ruleOf([{ field: "item.type", op: "eq", value: "Part" }]);
    const a = compileWithCache(row);
    const b = compileWithCache(row);
    expect(a).toBe(b);
  });

  it("evicts the oldest when over its cap", () => {
    const row = (i: number) =>
      ruleOf([{ field: "item.type", op: "eq", value: `v${i}` }], {
        id: `evicted_${i}`
      });
    const first = compileWithCache(row(0));
    for (let i = 1; i < 300; i++) compileWithCache(row(i));
    expect(compileWithCache(row(0))).not.toBe(first);
  });
});

describe("FIELD_REGISTRY", () => {
  it("getFieldDef synthesizes definition for custom field paths", () => {
    const def = getFieldDef("item.customFields.frozen");
    expect(def?.label).toBe("frozen");
    expect(def?.context).toBe("item");
  });
});

describe("getFieldsForTargetType", () => {
  it("item target sees item + storage + shared fields, not workCenter fields", () => {
    const fields = getFieldsForTargetType("item");
    const paths = fields.map((f) => f.path);
    expect(paths).toContain("item.type");
    expect(paths).toContain("transaction.quantity");
    // storageUnit ctx is loaded for item-target surfaces when the line carries
    // a storageUnitId — these fields are now visible (with nullable: true so
    // authors can guard with isSet/isNotSet).
    expect(paths).toContain("storageUnit.id");
    expect(paths).toContain("storageUnit.locationId");
    expect(paths).toContain("storageUnit.storageTypeId");
    expect(paths.some((p) => p.startsWith("workCenter."))).toBe(false);
    expect(paths.some((p) => p.startsWith("operation."))).toBe(false);
  });
});

describe("required-field pre-check", () => {
  const coldRule = ruleOf(
    [{ field: "storageUnit.storageTypeId", op: "eq", value: "cold-id" }],
    { id: "rule_cold", severity: "error", message: "must be cold storage" }
  );

  it("null field → hard violation, predicate skipped", () => {
    const compiled = compileRule(coldRule);
    const ctx: RuleContext = {};
    const violations = evaluateRules([compiled], ctx, "inventoryAdjustment");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.ruleId).toBe("rule_cold");
    expect(violations[0]?.severity).toBe("error");
    expect(violations[0]?.message).toBe("Storage type is required");
  });

  it("isSet op is exempt — predicate runs, not required-field check", () => {
    const rule = compileRule(
      ruleOf([{ field: "storageUnit.storageTypeId", op: "isSet" }], {
        id: "rule_isset",
        severity: "warn",
        message: "storage type must be set"
      })
    );
    const ctx: RuleContext = {};
    const violations = evaluateRules([rule], ctx, "inventoryAdjustment");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toBe("storage type must be set");
    expect(violations[0]?.message).not.toContain("required");
  });
});

describe("valueField", () => {
  const sameTypeRule = ruleOf(
    [
      {
        field: "storageUnit.storageTypeId",
        op: "eq",
        valueField: "item.storageTypeId"
      }
    ],
    { id: "rule_same_type", message: "Store in {condition[0].name}." }
  );

  it("valueField passes an item with no storage type", () => {
    const rule = compileRule(sameTypeRule);
    for (const item of [{}, { storageTypeId: null }, { storageTypeId: "" }]) {
      const ctx: RuleContext = {
        item,
        storageUnit: { storageTypeId: undefined }
      };
      expect(evaluateRules([rule], ctx, "receipt")).toEqual([]);
    }
  });

  // An empty item side leaves the comparison out, so "Match none" cannot turn
  // it into a refusal of every untyped item.
  it.each([
    ["all", "eq"],
    ["all", "neq"],
    ["any", "eq"],
    ["none", "eq"],
    ["none", "neq"]
  ] as const)("valueField passes an untyped item under %s %s", (kind, op) => {
    const rule = compileRule({
      ...sameTypeRule,
      conditionAst: {
        kind,
        conditions: [
          {
            field: "storageUnit.storageTypeId",
            op,
            valueField: "item.storageTypeId"
          }
        ]
      }
    });
    const ctx: RuleContext = {
      item: { storageTypeId: null },
      storageUnit: { storageTypeId: ["st_frozen"] }
    };
    expect(evaluateRules([rule], ctx, "receipt")).toEqual([]);
  });

  it("valueField under Match none still refuses a typed item in a bin of its type", () => {
    const rule = compileRule({
      ...sameTypeRule,
      conditionAst: {
        kind: "none",
        conditions: [
          {
            field: "storageUnit.storageTypeId",
            op: "eq",
            valueField: "item.storageTypeId"
          }
        ]
      }
    });
    const ctx: RuleContext = {
      item: { storageTypeId: "st_frozen" },
      storageUnit: { storageTypeId: ["st_frozen"] }
    };
    expect(evaluateRules([rule], ctx, "receipt")).toHaveLength(1);
  });

  it("valueField passes a bin whose parent carries the item's type", () => {
    const rule = compileRule(sameTypeRule);
    const ctx: RuleContext = {
      item: { storageTypeId: "st_frozen" },
      storageUnit: { storageTypeId: ["st_ambient", "st_frozen"] }
    };
    expect(evaluateRules([rule], ctx, "receipt")).toEqual([]);
  });

  it("valueField fails a bin with no types against a typed item", () => {
    const rule = compileRule(sameTypeRule);
    const ctx: RuleContext = {
      item: { storageTypeId: "st_frozen" },
      storageUnit: { id: "su_1" }
    };
    const violations = evaluateRules([rule], ctx, "receipt", {
      resolveConditionValue: (cond) =>
        cond.value === "st_frozen" ? "Frozen" : undefined
    });
    expect(violations.map((v) => v.message)).toEqual(["Store in Frozen."]);
  });

  // An empty side is left out, so only the item's side may be the compared one:
  // the other way round an untyped bin would take every typed item.
  it.each<[string, string, string, boolean]>([
    ["storageUnit.storageTypeId", "eq", "item.storageTypeId", true],
    ["storageUnit.storageTypeId", "neq", "item.storageTypeId", true],
    ["item.storageTypeId", "eq", "storageUnit.storageTypeId", false],
    ["storageUnit.storageTypeId", "in", "item.storageTypeId", false],
    ["storageUnit.locationId", "eq", "item.storageTypeId", false],
    ["item.type", "eq", "item.storageTypeId", false],
    ["storageUnit.storageTypeId", "eq", "item.typo", false]
  ])("the schema takes %s %s %s: %s", (field, op, valueField, valid) => {
    const parsed = conditionAstSchema.safeParse({
      kind: "all",
      conditions: [{ field, op, valueField }]
    });
    expect(parsed.success).toBe(valid);
  });

  it("valueField fails a bin of another type", () => {
    const rule = compileRule(sameTypeRule);
    const ctx: RuleContext = {
      item: { storageTypeId: "st_frozen" },
      storageUnit: { storageTypeId: ["st_ambient"] }
    };
    expect(evaluateRules([rule], ctx, "receipt")).toHaveLength(1);
  });
});

describe("per-surface field availability", () => {
  it("every surface has an availability entry", () => {
    for (const s of TRANSACTION_SURFACES) {
      expect(SURFACE_CONTEXT_AVAILABILITY[s]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("isFieldAvailableOnSurfaces defers to targetType when no surfaces given", () => {
    const itemTypeDef = getFieldDef("item.type")!;
    expect(isFieldAvailableOnSurfaces(itemTypeDef, [])).toBe(true);
  });

  it("storage fields are not offered on operation (workCenter) surfaces", () => {
    const wcFields = getFieldsForTargetTypeAndSurfaces("workCenter", [
      "operationStart"
    ]);
    expect(wcFields.some((f) => f.context === "storage")).toBe(false);
    // transaction.quantity (shared) stays available everywhere.
    expect(wcFields.some((f) => f.path === "transaction.quantity")).toBe(true);
  });

  it("item-surface fields stay offered for storage rules", () => {
    const itemFields = getFieldsForTargetTypeAndSurfaces("item", ["receipt"]);
    expect(itemFields.some((f) => f.path === "item.type")).toBe(true);
    expect(itemFields.some((f) => f.context === "storage")).toBe(true);
  });

  it("every registry field is offered on at least one surface of its targetType", () => {
    for (const f of FIELD_REGISTRY) {
      const someSurface = TRANSACTION_SURFACES.some((s) =>
        SURFACE_CONTEXT_AVAILABILITY[s].includes(f.context)
      );
      expect(someSurface, `field "${f.path}" offered on no surface`).toBe(true);
    }
  });
});

describe("ruleAppliesToItem", () => {
  const part = { type: "Part", itemPostingGroupId: "grp_a" };

  it("empty filters → applies to all items", () => {
    expect(ruleAppliesToItem(part, {})).toBe(true);
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: [],
        filteredItemGroupIds: []
      })
    ).toBe(true);
  });

  it("single dimension (type) — OR and AND behave the same", () => {
    expect(
      ruleAppliesToItem(part, { filteredItemTypes: ["Part", "Material"] })
    ).toBe(true);
    expect(ruleAppliesToItem(part, { filteredItemTypes: ["Material"] })).toBe(
      false
    );
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: ["Material"],
        filteredItemMatchAll: true
      })
    ).toBe(false);
  });

  it("single dimension (group)", () => {
    expect(ruleAppliesToItem(part, { filteredItemGroupIds: ["grp_a"] })).toBe(
      true
    );
    expect(ruleAppliesToItem(part, { filteredItemGroupIds: ["grp_b"] })).toBe(
      false
    );
  });

  it("OR (default) — either dimension matches", () => {
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: ["Material"],
        filteredItemGroupIds: ["grp_a"]
      })
    ).toBe(true);
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: ["Material"],
        filteredItemGroupIds: ["grp_b"]
      })
    ).toBe(false);
  });

  it("AND — both dimensions must match", () => {
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: ["Part"],
        filteredItemGroupIds: ["grp_a"],
        filteredItemMatchAll: true
      })
    ).toBe(true);
    expect(
      ruleAppliesToItem(part, {
        filteredItemTypes: ["Part"],
        filteredItemGroupIds: ["grp_b"],
        filteredItemMatchAll: true
      })
    ).toBe(false);
  });
});

describe("breakQuantities", () => {
  it("returns each unique positive break, falling back to 1", () => {
    expect(breakQuantities([1, 50, 100, 50])).toEqual([1, 50, 100]);
    expect(breakQuantities([])).toEqual([1]);
    expect(breakQuantities(null)).toEqual([1]);
    expect(breakQuantities([0, -5, Number.NaN])).toEqual([1]);
  });
});
