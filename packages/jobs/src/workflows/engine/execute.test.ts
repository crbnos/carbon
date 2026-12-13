// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_HANDLE } from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { startDecision } from "./execute";
import type { RunContext } from "./log";
import { definition } from "./walk-test-fixture";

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

/** Every page, with only `levels` on Purchase Orders. */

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
