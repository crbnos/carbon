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

const itemSteps = (ids: string[]) =>
  ids.filter((id) => id.startsWith("node:act:"));

// The step ids are Inngest's replay contract: a run in flight across a deploy
// resumes by them.
describe("batch mode", () => {
  // Nothing on the node says "repeat" — the list arriving at a slot that takes one
  // record is the whole decision, here and in the validator.
  it("runs once when the same wiring delivers a single record", async () => {
    const { ids, turns } = await run(entityValue("job", "j1"));
    expect(ids).toEqual([
      "permissions",
      // The trigger is recorded before the walk starts at its successors.
      "node:t1",
      "node:look",
      "node:act",
      "finish"
    ]);
    expect(turns).toEqual([entityValue("job", "j1")]);
  });

  it("runs one durable step per item, keyed by the record", async () => {
    const { ids, turns } = await run(jobs(3));
    expect(ids).toEqual([
      "permissions",
      "node:t1",
      "node:look",
      "node:act:j1",
      "node:act:j2",
      "node:act:j3",
      "node:act",
      "finish"
    ]);
    // Each turn saw its own item, never the whole list.
    expect(turns).toEqual(jobNumbers(3));
  });

  it("hands the whole node's outputs on as a list, in item order", async () => {
    const { node } = await run(jobs(3));
    expect(node).toMatchObject({
      status: "Succeeded",
      output: { record: jobs(3) }
    });
  });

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

  it("fails the node when every item fails", async () => {
    const { node } = await run(jobs(2), () => unreadable);
    expect(node).toMatchObject({
      status: "Failed",
      error: "Ran 2 of 2; 2 failed."
    });
  });

  it("caps a long list and reports what it did not use", async () => {
    const { ids, node } = await run(jobs(150));
    expect(itemSteps(ids)).toHaveLength(100);
    expect(node?.statusReason).toBe("Ran 100 of 150; 50 were not used.");
  });

  it("does no work twice: a replay finds every item claimed", async () => {
    const log = memoryLedger();
    await run(jobs(3), updated, log);
    const rows = structuredClone(log.steps);

    const replayed = await run(jobs(3), updated, log);

    expect(replayed.turns).toEqual([]);
    expect(log.steps).toEqual(rows);
  });

  it("skips a batch whose list turned out to be empty", async () => {
    const { node, turns } = await run(jobs(0));
    expect(turns).toEqual([]);
    expect(node).toMatchObject({
      status: "Skipped",
      statusReason: "That list was empty, so there was nothing to do."
    });
  });

  it("records what each turn ran with, item and all", async () => {
    const { steps } = await run(jobs(1));
    expect(steps.find((row) => row.itemKey === "j1")?.input).toMatchObject({
      inputs: {
        job: { kind: "ref", nodeId: "look", output: "result", path: [] }
      },
      item: entityValue("job", "j1")
    });
  });

  // Unbounded fan-out exhausts the run-log pool; one at a time makes a 100-item
  // batch take 100 times longer.
  it("runs items in overlapping groups of at most five, in order", async () => {
    let inFlight = 0;
    let peak = 0;
    const { ids } = await run(jobs(12), async (job) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return updated(job);
    });

    expect(peak).toBe(5);
    expect(itemSteps(ids)).toEqual(
      Array.from({ length: 12 }, (_, i) => `node:act:j${i + 1}`)
    );
  });
});
