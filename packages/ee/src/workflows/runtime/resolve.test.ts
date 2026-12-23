// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { createWorkflowCatalog } from "../catalog/catalog";
import { buildCatalogOverlay } from "../catalog/custom-fields";
import { createRuntimeContext } from "./fixtures";
import { resolveItem, resolveRef, resolveValue } from "./resolve";
import { entityValue, pairsValue, primitiveValue } from "./values";

const po = entityValue("purchaseOrder", "po1");

describe("resolveRef", () => {
  it.each([
    ["daily", 4, "4.25", primitiveValue("number", 4.25)],
    ["daily", 4, 0, primitiveValue("number", 0)],
    ["daily", 4, "", primitiveValue("null", null)],
    ["daily", 4, undefined, primitiveValue("null", null)],
    ["enabled", 1, "false", primitiveValue("boolean", false)]
  ])(
    "reads the job’s %s custom field (type %i) stored as %s for the next step",
    async (id, dataTypeId, stored, expected) => {
      const catalog = createWorkflowCatalog(
        buildCatalogOverlay([
          {
            table: "job",
            id,
            name: id,
            active: true,
            listOptions: null,
            dataTypeId
          }
        ])
      );
      const ctx = createRuntimeContext({
        outputs: { refill: { record: entityValue("job", "j1") } },
        rows: { "job:j1": { customFields: { [id]: stored } } }
      });
      const result = await resolveRef(
        {
          kind: "ref",
          nodeId: "refill",
          output: "record",
          path: [`customFields.${id}`]
        },
        { ...ctx, catalog }
      );
      expect(result).toEqual({ ok: true, value: expected });
    }
  );

  it("stops at nothing rather than failing", async () => {
    const ctx = createRuntimeContext({
      outputs: { trigger: { record: po } },
      rows: { "purchaseOrder:po1": { assignee: null } }
    });
    const result = await resolveRef(
      {
        kind: "ref",
        nodeId: "trigger",
        output: "record",
        path: ["assignee", "email"]
      },
      ctx
    );
    expect(result).toEqual({ ok: true, value: primitiveValue("null", null) });
  });

  it("reports an output that step does not hand out", async () => {
    const ctx = createRuntimeContext({ outputs: { trigger: { record: po } } });
    const result = await resolveRef(
      { kind: "ref", nodeId: "trigger", output: "before", path: [] },
      ctx
    );
    expect(result).toEqual({
      ok: false,
      reason: 'This step did not produce "before".'
    });
  });
});

describe("resolveItem", () => {
  it("reads a property of the item the node is on", async () => {
    const ctx = createRuntimeContext({
      item: entityValue("job", "j1"),
      rows: { "job:j1": { name: "Widget run" } }
    });
    const result = await resolveItem({ kind: "item", path: ["name"] }, ctx);
    expect(result).toEqual({
      ok: true,
      value: primitiveValue("string", "Widget run")
    });
  });

  it("reports having no current item", async () => {
    const result = await resolveItem(
      { kind: "item", path: ["name"] },
      createRuntimeContext()
    );
    expect(result).toEqual({
      ok: false,
      reason: "There is no current item here."
    });
  });
});

describe("resolvePairs", () => {
  it("resolves every row, literal and reference alike", async () => {
    const ctx = createRuntimeContext({
      outputs: { trigger: { record: po } },
      rows: { "purchaseOrder:po1": { status: "Planned" } }
    });
    const result = await resolveValue(
      {
        kind: "pairs",
        entries: [
          {
            name: "Content-Type",
            value: {
              kind: "literal",
              type: { kind: "primitive", of: "string" },
              value: "application/json"
            }
          },
          {
            name: "X-Order-Status",
            value: {
              kind: "ref",
              nodeId: "trigger",
              output: "record",
              path: ["status"]
            }
          }
        ]
      },
      ctx
    );
    expect(result).toEqual({
      ok: true,
      value: pairsValue([
        {
          name: "Content-Type",
          value: primitiveValue("string", "application/json")
        },
        { name: "X-Order-Status", value: primitiveValue("string", "Planned") }
      ])
    });
  });
});
