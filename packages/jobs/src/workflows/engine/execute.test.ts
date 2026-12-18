// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_HANDLE } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { runSettlement, startDecision } from "./execute";
import { INTERRUPTED } from "./ledger";
import type { RunContext } from "./log";

// The run row itself, and a second delivery of it, are in the database tests
// (tests/integration/workflows/run-log.test.ts).

const EVENT = "purchaseOrder.status.changed";

const version = {
  formatVersion: 2,
  nodes: [
    {
      id: "t1",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { events: [EVENT], origin: "Both" }
    },
    {
      id: "act",
      type: "action",
      position: { x: 0, y: 1 },
      data: {
        action: "purchaseOrder.update",
        inputs: {
          purchaseOrder: { kind: "ref", nodeId: "t1", output: "record" }
        }
      }
    }
  ],
  edges: [
    {
      id: "e1",
      source: "t1",
      sourceHandle: DEFAULT_HANDLE,
      target: "act",
      targetHandle: "in"
    }
  ]
};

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

describe("runSettlement", () => {
  const clean = {
    failed: false,
    capped: false,
    interrupted: 0,
    firstError: null
  };

  it("succeeds when nothing failed", () => {
    expect(runSettlement(clean)).toEqual({ status: "Succeeded", error: null });
  });

  // A batch whose node succeeded with a failed item still fails the run.
  it("fails in the first failure's words", () => {
    expect(
      runSettlement({
        ...clean,
        failed: true,
        firstError: "Ran 3 of 3; 1 failed."
      })
    ).toEqual({ status: "Failed", error: "Ran 3 of 3; 1 failed." });
  });

  it("says the step cap over any one step's failure", () => {
    expect(
      runSettlement({ ...clean, failed: true, capped: true, firstError: "x" })
    ).toEqual({ status: "Failed", error: "This workflow ran too many steps." });
  });

  it("fails a run that left a step open", () => {
    expect(runSettlement({ ...clean, interrupted: 1 })).toEqual({
      status: "Failed",
      error: INTERRUPTED
    });
  });
});
