// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  DEFAULT_HANDLE,
  entityValue,
  primitiveValue,
  type RuntimeValue,
  SUCCESS_HANDLE
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { changed, definition, walk } from "./walk-test-fixture";

type Ref = { kind: "ref"; nodeId: string; output: string; path?: string[] };
const ref = (nodeId: string, output: string, path?: string[]): Ref =>
  path
    ? { kind: "ref", nodeId, output, path }
    : { kind: "ref", nodeId, output };
const literal = (type: unknown, value: unknown) => ({
  kind: "literal",
  type,
  value
});
const template = (...parts: (string | Ref)[]) => ({
  kind: "template",
  parts: parts.map((part) =>
    typeof part === "string" ? { kind: "text", text: part } : part
  )
});

/** Records every action a walk runs. */
function actions() {
  const ran: [id: string, inputs: Record<string, RuntimeValue>][] = [];
  return {
    ran,
    inputsOf: (id: string) => ran.find(([one]) => one === id)?.[1]
  };
}

describe("a workflow end to end", () => {
  // trigger → compute → "result > 10000" → notify
  it.each([
    [12450, ["notify"]],
    [10000, []]
  ])("with a computed total of %i runs %o", async (total, expected) => {
    const { ran, inputsOf } = actions();
    const record = {
      id: "po1",
      purchaseOrderId: "PO-1042",
      status: "To Review"
    };
    const { result, steps } = await walk({
      version: definition(
        [
          [
            "t1",
            "trigger",
            { events: ["purchaseOrder.status.changed"], origin: "Both" }
          ],
          [
            "compute",
            "compute",
            {
              operation: "purchaseOrder.total",
              inputs: { purchaseOrder: ref("t1", "record") }
            }
          ],
          [
            "over",
            "condition",
            {
              paths: [
                {
                  id: "p1",
                  kind: "if",
                  combinator: "and",
                  clauses: [
                    {
                      left: ref("compute", "result"),
                      operator: "gt",
                      right: literal({ kind: "primitive", of: "number" }, 10000)
                    }
                  ]
                }
              ]
            }
          ],
          [
            "tell",
            "action",
            {
              action: "notify",
              inputs: {
                role: literal({ kind: "entity", of: "group" }, "g-buyers"),
                subject: template(
                  "Purchase order ",
                  ref("t1", "record", ["purchaseOrderId"]),
                  " is over $10,000"
                )
              }
            }
          ]
        ],
        [
          ["t1", DEFAULT_HANDLE, "compute"],
          ["compute", DEFAULT_HANDLE, "over"],
          ["over", "p1", "tell"]
        ]
      ),
      eventId: "purchaseOrder.status.changed",
      trigger: changed("purchaseOrder", record, { status: "Draft" }),
      services: {
        runOperation: async () => ({
          ok: true,
          value: primitiveValue("number", total)
        }),
        runAction: async (id, inputs) => {
          ran.push([id, inputs]);
          return { ok: true, outputs: {} };
        }
      }
    });

    expect(result.status).toBe("Succeeded");
    expect(ran.map(([id]) => id)).toEqual(expected);

    // The trigger is recorded, never executed: without its row the run reads as
    // beginning nowhere and the first real step looks skipped.
    expect(steps[0]).toMatchObject({
      nodeId: "t1",
      nodeType: "trigger",
      sequence: 0,
      status: "Succeeded",
      output: { record: entityValue("purchaseOrder", "po1", record) }
    });

    const subject = primitiveValue(
      "string",
      "Purchase order PO-1042 is over $10,000"
    );
    const told = steps.find((row) => row.nodeId === "tell")?.input;
    expect({ sent: inputsOf("notify")?.subject, told }).toMatchObject(
      expected.length === 0
        ? { sent: undefined, told: undefined }
        : {
            sent: subject,
            // The values a step finished with are what a person needs to debug
            // it; the stored templates are not. Both survive, under separate
            // keys.
            told: {
              inputs: { subject: { kind: "template" } },
              resolved: { subject }
            }
          }
    );
  });

  it("hands a created record on to the next step", async () => {
    const { ran, inputsOf } = actions();
    const { result } = await walk({
      version: definition(
        [
          [
            "t1",
            "trigger",
            { events: ["sales.quoteAccepted"], origin: "Both" }
          ],
          [
            "create",
            "action",
            {
              action: "salesOrder.create",
              inputs: {
                customerId: literal(
                  { kind: "entity", of: "customer" },
                  "c-acme"
                )
              }
            }
          ],
          [
            "tell",
            "action",
            {
              action: "notify",
              inputs: {
                user: literal({ kind: "entity", of: "user" }, "u-sales"),
                subject: template(
                  "Sales order ",
                  ref("create", "record", ["salesOrderId"]),
                  " is ready"
                ),
                aboutId: ref("create", "record", ["id"]),
                aboutType: literal(
                  { kind: "primitive", of: "string" },
                  "salesOrder"
                )
              }
            }
          ]
        ],
        [
          ["t1", DEFAULT_HANDLE, "create"],
          ["create", SUCCESS_HANDLE, "tell"]
        ]
      ),
      eventId: "sales.quoteAccepted",
      trigger: {
        kind: "moment",
        moment: "sales.quoteAccepted",
        outputs: { quote: { id: "q1" }, salesOrder: { id: "so-1" } }
      },
      services: {
        runAction: async (id, inputs) => {
          ran.push([id, inputs]);
          if (id !== "salesOrder.create") {
            return { ok: true, outputs: {} as Record<string, never> };
          }
          return {
            ok: true,
            outputs: {
              record: entityValue("salesOrder", "so-9", {
                id: "so-9",
                salesOrderId: "SO-77"
              })
            }
          };
        }
      }
    });

    expect(result.status).toBe("Succeeded");
    expect(ran.map(([id]) => id)).toEqual(["salesOrder.create", "notify"]);
    expect(inputsOf("notify")?.aboutId).toEqual(
      primitiveValue("string", "so-9")
    );
    expect(inputsOf("notify")?.subject).toEqual(
      primitiveValue("string", "Sales order SO-77 is ready")
    );
  });
});
