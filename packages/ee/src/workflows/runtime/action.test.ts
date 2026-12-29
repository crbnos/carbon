// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { ActionNode } from "../definition/schema";
import { t } from "../definition/types";
import { actionExecutor } from "./action";
import { createRuntimeContext } from "./fixtures";
import type { WorkflowServices } from "./types";
import { entityValue, listValue } from "./values";

const title = {
  kind: "literal" as const,
  type: t.string,
  value: "Scrap is over budget"
};

const node = (
  action = "createIssue",
  inputs: ActionNode["data"]["inputs"] = { title }
): ActionNode => ({
  id: "act",
  name: "act",
  type: "action",
  position: { x: 0, y: 0 },
  data: { action, inputs }
});

const recipients = listValue({ kind: "entity", of: "user" }, [
  entityValue("user", "u1"),
  entityValue("user", "u2")
]).value;

const contextWith = (runAction: WorkflowServices["runAction"]) =>
  createRuntimeContext({
    outputs: { find: { result: recipients } },
    services: { runAction }
  });

const unreachable: WorkflowServices["runAction"] = async () => {
  throw new Error("the service should not have been called");
};

describe("actionExecutor", () => {
  it("returns the action's outputs and summary on the success handle", async () => {
    const result = await actionExecutor.execute(
      node(),
      contextWith(async () => ({
        ok: true,
        outputs: { issue: entityValue("issue", "i1") },
        summary: "Raised NCR-1."
      }))
    );
    expect(result).toEqual({
      status: "Succeeded",
      outputs: { issue: entityValue("issue", "i1") },
      handle: "success",
      summary: "Raised NCR-1."
    });
  });

  it("fails on the failure handle so a wired recovery path can run", async () => {
    const result = await actionExecutor.execute(
      node(),
      contextWith(async () => ({
        ok: false,
        error: "The issue could not be created."
      }))
    );
    expect(result).toEqual({
      status: "Failed",
      error: "The issue could not be created.",
      handle: "failure"
    });
  });

  it("takes neither branch when the operation had nothing to do", async () => {
    const summary = "This transfer did not refill the bin.";
    const result = await actionExecutor.execute(
      node(),
      contextWith(async () => ({
        ok: true,
        skipped: true,
        outputs: {},
        summary
      }))
    );
    expect(result).toEqual({ status: "Skipped", reason: summary });
  });

  it("skips with the resolver's own reason when an input cannot be resolved", async () => {
    const result = await actionExecutor.execute(
      node("createIssue", {
        title: { kind: "ref", nodeId: "gone", output: "result", path: [] }
      }),
      contextWith(unreachable)
    );
    expect(result).toEqual({
      status: "Skipped",
      reason: "The step that produces this value did not run."
    });
  });

  it("skips when the action is no longer in the catalog", async () => {
    const result = await actionExecutor.execute(
      node("banish"),
      contextWith(unreachable)
    );
    expect(result).toEqual({
      status: "Skipped",
      reason: "This step is no longer available."
    });
  });
});

// The webhook-body guarantee: a markdown link shipped to someone else's API would be
// literal text there, so only an input the catalog declares `links` for may be wrapped.
