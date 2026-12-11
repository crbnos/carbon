// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type ActionOutcome,
  DEFAULT_HANDLE,
  entityValue,
  type RuntimeValue,
  SUCCESS_HANDLE
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import { changed, definition, memoryLedger, walk } from "./walk-test-fixture";

const version = definition(
  [
    ["t1", "trigger", { events: ["job.status.changed"], origin: "Both" }],
    ["look", "lookup", { entity: "job", returns: "list", match: [] }],
    [
      "act",
      "action",
      {
        action: "job.update",
        inputs: { job: { kind: "ref", nodeId: "look", output: "result" } }
      }
    ]
  ],
  [
    ["t1", DEFAULT_HANDLE, "look"],
    ["look", SUCCESS_HANDLE, "act"]
  ]
);

const jobNumbers = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    entityValue("job", `j${index + 1}`)
  );

const jobs = (count: number): RuntimeValue => ({
  kind: "list",
  of: { kind: "entity", of: "job" },
  items: jobNumbers(count)
});

const updated = (job: RuntimeValue): ActionOutcome => ({
  ok: true,
  outputs: { record: job }
});
const unreadable: ActionOutcome = {
  ok: false,
  error: "That job could not be read."
};

/** Looks up `found`, and updates each job it is handed with `runAction`. */
async function run(
  found: RuntimeValue,
  runAction: (
    job: RuntimeValue
  ) => ActionOutcome | Promise<ActionOutcome> = updated,
  log = memoryLedger()
) {
  const turns: (RuntimeValue | undefined)[] = [];
  const walked = await walk({
    version,
    eventId: "job.status.changed",
    trigger: changed("job", { id: "j0" }),
    log,
    services: {
      search: async () => ({
        ok: true,
        value: found,
        matched: found.kind === "list" ? found.items.length : 1,
        dropped: 0
      }),
      runAction: async (_id, { job }) => {
        turns.push(job);
        return job === undefined ? unreadable : runAction(job);
      }
    }
  });
  return {
    ...walked,
    turns,
    /** The node's own row, beside one per item. */
    node: walked.steps.find((row) => row.nodeId === "act" && !row.itemKey)
  };
}

// The step ids are Inngest's replay contract: a run in flight across a deploy
// resumes by them.
describe("batch mode", () => {
  // Nothing on the node says "repeat" — the list arriving at a slot that takes one
  // record is the whole decision, here and in the validator.
  it("carries on when one item fails, and fails the run in the node's words", async () => {
    const {
      node,
      result,
      run: finished
    } = await run(jobs(3), (job) =>
      job.kind === "entity" && job.id === "j2" ? unreadable : updated(job)
    );
    expect(node).toMatchObject({
      status: "Succeeded",
      statusReason: "Ran 3 of 3; 1 failed.",
      output: {
        record: {
          items: [entityValue("job", "j1"), entityValue("job", "j3")]
        }
      }
    });
    expect(result).toEqual({
      status: "Failed",
      steps: 2,
      error: "Ran 3 of 3; 1 failed."
    });
    expect(finished).toMatchObject({
      status: "Failed",
      error: "Ran 3 of 3; 1 failed."
    });
  });

  it("does no work twice: a replay finds every item claimed", async () => {
    const log = memoryLedger();
    await run(jobs(3), updated, log);
    const rows = structuredClone(log.steps);

    const replayed = await run(jobs(3), updated, log);

    expect(replayed.turns).toEqual([]);
    expect(log.steps).toEqual(rows);
  });

  // Unbounded fan-out exhausts the run-log pool; one at a time makes a 100-item
  // batch take 100 times longer.
});
