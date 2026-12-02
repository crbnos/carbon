// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ActionOutcome,
  DEFAULT_HANDLE,
  entityValue
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { startDecision } from "./execute";
import type { RunContext } from "./log";
import { allPages, changed, definition, walk } from "./walk-test-fixture";

// The run row itself, and a second delivery of it, are in the ERP's database
// tests (workflows/run-log.test.ts).

const EVENT = "purchaseOrder.status.changed";

const version = definition(
  [
    ["t1", "trigger", { events: [EVENT], origin: "Both" }],
    [
      "act",
      "action",
      {
        action: "purchaseOrder.update",
        inputs: {
          purchaseOrder: { kind: "ref", nodeId: "t1", output: "record" }
        }
      }
    ]
  ],
  [["t1", DEFAULT_HANDLE, "act"]]
);

type Level = "view" | "update";

/** Every page, with only `levels` on Purchase Orders. */
const purchaseOrders = (...levels: Level[]) => ({
  ...allPages,
  "purchasing.purchaseOrders": {
    view: levels.includes("view") ? ["co1"] : [],
    create: [],
    update: levels.includes("update") ? ["co1"] : [],
    delete: []
  }
});

const updated: ActionOutcome = {
  ok: true,
  outputs: { record: entityValue("purchaseOrder", "po1") }
};

async function run(
  overrides: Partial<Parameters<typeof walk>[0]> = {},
  outcome: ActionOutcome = updated
) {
  const ran: string[] = [];
  const walked = await walk({
    version,
    eventId: EVENT,
    trigger: changed("purchaseOrder", { id: "po1", status: "To Receive" }),
    services: {
      runAction: async (id) => {
        ran.push(id);
        return outcome;
      }
    },
    ...overrides
  });
  return { ...walked, ran };
}

describe("the owner's permissions", () => {
  it("run the action the owner may take", async () => {
    const {
      result,
      ran,
      run: finished
    } = await run({
      permissions: purchaseOrders("view", "update")
    });
    expect(ran).toEqual(["purchaseOrder.update"]);
    expect(result).toEqual({ status: "Succeeded", steps: 1, error: null });
    expect(finished).toMatchObject({ status: "Succeeded", error: null });
  });

  it("fail the step, running no action, when its page is gone", async () => {
    // The trigger's own view check still passes; only the update is gone.
    const { result, ran, steps } = await run({
      permissions: purchaseOrders("view")
    });
    expect(ran).toEqual([]);
    expect(result.status).toBe("Failed");
    expect(steps.map((row) => [row.nodeId, row.status, row.error])).toEqual([
      ["t1", "Succeeded", undefined],
      [
        "act",
        "Failed",
        "The owner of this workflow no longer has access to Purchase Orders."
      ]
    ]);
  });

  it.each([
    [
      "the trigger's own page is gone",
      purchaseOrders(),
      "The owner of this workflow no longer has access to Purchase Orders."
    ],
    [
      "they cannot be read",
      null,
      "The permissions for the owner of this workflow could not be read."
    ]
  ])(
    "refuse the whole run, recording no step, when %s",
    async (_, permissions, error) => {
      const { result, ran, steps, run: finished } = await run({ permissions });
      expect(ran).toEqual([]);
      expect(steps).toEqual([]);
      expect(result).toEqual({ status: "Failed", steps: 0, error });
      expect(finished).toMatchObject({ status: "Failed", error });
    }
  );
});

describe("a failed run", () => {
  const VENDOR_ERROR =
    "Google Calendar rejected this: Cannot read properties of undefined (reading 'length')";

  // The run page leads with the run's error, not the step's.
  it("says why, in the failing step's words", async () => {
    const {
      result,
      steps,
      run: finished
    } = await run({}, { ok: false, error: VENDOR_ERROR });
    expect(steps.at(-1)).toMatchObject({
      status: "Failed",
      error: VENDOR_ERROR
    });
    expect(finished).toMatchObject({ status: "Failed", error: VENDOR_ERROR });
    expect(result).toEqual({
      status: "Failed",
      steps: 1,
      error: VENDOR_ERROR
    });
  });
});

describe("the trigger a run starts from", () => {
  // Two triggers can list the same event; the author picked which one to fire.
  const twoTriggers = definition(
    [
      ["t0", "trigger", { events: [EVENT], origin: "Both" }],
      ...version.nodes.map(
        ({ id, type, data }) => [id, type, data] as [string, string, unknown]
      )
    ],
    [["t1", DEFAULT_HANDLE, "act"]]
  );

  it.each([
    ["t1", ["t1", "act"]],
    // t0 has no outgoing edge, so choosing it walks nothing but its own row.
    ["t0", ["t0"]]
  ])("is %s when the caller names it", async (triggerNodeId, nodeIds) => {
    const { steps } = await run({ version: twoTriggers, triggerNodeId });
    expect(steps.map((row) => row.nodeId)).toEqual(nodeIds);
  });
});

describe("startDecision", () => {
  const context = (overrides: Partial<RunContext> = {}): RunContext => ({
    run: {
      id: "run1",
      companyId: "co1",
      ownerId: "u1",
      workflowId: "wf1",
      workflowVersionId: "wv1",
      eventId: EVENT,
      status: "Queued"
    },
    publishedVersionId: "wv1",
    companyGroupId: "cg1",
    version,
    ...overrides
  });

  it("walks the published version of a company that has workflows", () => {
    expect(startDecision(context(), true)).toMatchObject({
      start: true,
      definition: { nodes: [{ id: "t1" }, { id: "act" }] }
    });
  });

  it.each([
    [
      "the company's plan has no workflows",
      context(),
      false,
      "Workflows are not enabled for this company's plan."
    ],
    [
      "the workflow was unpublished",
      context({ publishedVersionId: null }),
      true,
      "This workflow was unpublished before the run started."
    ],
    [
      // A trigger row naming a draft: the owner published another version.
      "the run's version is not the one the owner published",
      context({ publishedVersionId: "wv2" }),
      true,
      "This run's version is not the workflow's published version."
    ]
  ])("skips the run when %s", (_, queued, entitled, statusReason) => {
    expect(startDecision(queued, entitled)).toEqual({
      start: false,
      status: "Skipped",
      statusReason
    });
  });

  it("fails a run whose version this server cannot read", () => {
    const future = { formatVersion: 999, nodes: [], edges: [] };
    expect(startDecision(context({ version: future }), true)).toMatchObject({
      start: false,
      status: "Failed",
      error: expect.any(String)
    });
  });
});
