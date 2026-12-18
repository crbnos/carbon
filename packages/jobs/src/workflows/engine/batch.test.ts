// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createWorkflowCatalog,
  entityValue,
  FAILURE_HANDLE,
  type RuntimeValue,
  SUCCESS_HANDLE
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { batchAggregate, type StepOutcome } from "./execute";

// A step is claimed once per node and item, so a replay does no work twice:
// tests/integration/workflows/run-log.test.ts.

const update = createWorkflowCatalog().getAction("job.update");

const updated = (id: string): StepOutcome => ({
  status: "Succeeded",
  handle: SUCCESS_HANDLE,
  outputs: { record: entityValue("job", id) }
});
const unreadable: StepOutcome = {
  status: "Failed",
  handle: null,
  outputs: null,
  error: "That job could not be read."
};

describe("batchAggregate", () => {
  // Nothing on the node says "repeat": the list arriving at a slot that takes
  // one record is the whole decision, here and in the validator.
  it("carries on when one item fails, and says so in the node's words", () => {
    expect(
      batchAggregate({
        results: [updated("j1"), unreadable, updated("j3")],
        dropped: 0,
        action: update
      })
    ).toMatchObject({
      failed: 1,
      summary: "Ran 3 of 3; 1 failed.",
      aggregate: {
        status: "Succeeded",
        handle: SUCCESS_HANDLE,
        summary: "Ran 3 of 3; 1 failed.",
        outputs: {
          record: {
            items: [entityValue("job", "j1"), entityValue("job", "j3")]
          }
        }
      }
    });
  });

  it("fails the node when no item succeeded, naming what was not used", () => {
    expect(
      batchAggregate({ results: [unreadable], dropped: 2, action: update })
    ).toEqual({
      failed: 1,
      summary: "Ran 1 of 3; 2 were not used; 1 failed.",
      aggregate: {
        status: "Failed",
        error: "Ran 1 of 3; 2 were not used; 1 failed.",
        handle: FAILURE_HANDLE
      }
    });
  });

  it("keeps the items' outputs in item order", () => {
    const { aggregate } = batchAggregate({
      results: [updated("j2"), updated("j1")],
      dropped: 0,
      action: update
    });
    const record = (
      aggregate as { outputs: Record<string, { items: RuntimeValue[] }> }
    ).outputs.record;
    expect(record?.items).toEqual([
      entityValue("job", "j2"),
      entityValue("job", "j1")
    ]);
  });
});
