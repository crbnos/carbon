// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The step-order rule: whether a Start meets unfinished direct predecessors.

import { describe, expect, it } from "vitest";
import {
  type StepOrderStep,
  stepOrderBeforeRead,
  stepOrderDecision,
  stepOrderRefusal,
  stepOrderWarning
} from "./step-order";

function step(overrides: Partial<StepOrderStep> = {}): StepOrderStep {
  return {
    id: "jop_1",
    description: "Prepare",
    order: 1,
    status: "Todo",
    ...overrides
  };
}

describe("stepOrderDecision", () => {
  it.each(["Done", "Canceled"])(
    "treats a %s predecessor as finished",
    (status) => {
      expect(
        stepOrderDecision({
          policy: "Block",
          clocked: false,
          predecessors: [step({ status })]
        })
      ).toBeNull();
    }
  );

  it.each(["Todo", "Waiting", "Ready", "In Progress", "Paused"])(
    "is out of order while a predecessor is %s",
    (status) => {
      expect(
        stepOrderDecision({
          policy: "Block",
          clocked: false,
          predecessors: [step({ status })]
        })
      ).toEqual({ policy: "Block", steps: ["Prepare"] });
    }
  );

  it("never gates when the policy is Off", () => {
    expect(
      stepOrderDecision({
        policy: "Off",
        clocked: false,
        predecessors: [step()]
      })
    ).toBeNull();
  });

  it("never gates an operation that already has time on it", () => {
    expect(
      stepOrderDecision({
        policy: "Block",
        clocked: true,
        predecessors: [step()]
      })
    ).toBeNull();
  });

  it("names the unfinished steps in routing order", () => {
    expect(
      stepOrderDecision({
        policy: "Warn",
        clocked: false,
        predecessors: [
          step({ id: "jop_3", description: "Deburr", order: 3 }),
          step({ id: "jop_1", description: "Cut", order: 1 }),
          step({ id: "jop_2", description: "Drill", order: 2 })
        ]
      })
    ).toEqual({ policy: "Warn", steps: ["Cut", "Drill", "Deburr"] });
  });

  it("names an unnamed step", () => {
    expect(
      stepOrderDecision({
        policy: "Block",
        clocked: false,
        predecessors: [step({ description: null })]
      })
    ).toEqual({ policy: "Block", steps: ["Unnamed step"] });
  });
});

const STEPS = ["Cut", "Drill", "Deburr", "Polish", "Pack"];

describe("stepOrderRefusal", () => {
  it.each([
    [["SMT placement"], 'Finish "SMT placement" first'],
    [STEPS.slice(0, 2), 'Finish "Cut" and "Drill" first'],
    [STEPS.slice(0, 3), 'Finish "Cut", "Drill" and "Deburr" first'],
    [
      STEPS.slice(0, 4),
      'Finish "Cut", "Drill", "Deburr" and 1 more step first'
    ],
    [STEPS, 'Finish "Cut", "Drill", "Deburr" and 2 more steps first']
  ])("refuses with %j as %s", (steps, text) => {
    expect(stepOrderRefusal(steps)).toBe(text);
  });
});

describe("stepOrderWarning", () => {
  it.each([
    [["SMT placement"], 'Started before "SMT placement" was finished'],
    [STEPS.slice(0, 2), 'Started before "Cut" and "Drill" were finished']
  ])("warns with %j as %s", (steps, text) => {
    expect(stepOrderWarning(steps)).toBe(text);
  });
});

describe("stepOrderBeforeRead", () => {
  const failed = { message: "connection reset" };

  it("returns a failed time read as the error, before reading the steps", () => {
    expect(
      stepOrderBeforeRead({
        policy: "Warn",
        clocked: false,
        clockedError: failed
      })
    ).toEqual({ shortfall: null, error: failed });
  });

  it("ignores a failed time read while the policy is Off", () => {
    expect(
      stepOrderBeforeRead({
        policy: "Off",
        clocked: false,
        clockedError: failed
      })
    ).toEqual({ shortfall: null, error: null });
  });

  it("leaves a gated Start with its time read to the steps", () => {
    expect(stepOrderBeforeRead({ policy: "Block", clocked: false })).toBeNull();
  });
});
