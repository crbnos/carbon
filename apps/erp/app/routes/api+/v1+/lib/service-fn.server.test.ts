// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn } from "@carbon/api/service-fn.server";
import { Permissions } from "@carbon/database/access";
import { ConflictError } from "@carbon/errors";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AuthedContext } from "./base.server";
import { callServiceFn } from "./service-fn.server";

const cancel = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: Permissions.Production.Jobs.Edit,
  async run(ctx, { jobId }) {
    if (jobId === "moved") {
      return new ConflictError({ message: "The job's status changed" });
    }
    return { jobId, actor: ctx.actor.type, by: ctx.auditUserId };
  }
});

const list = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Production.Jobs.View,
  async run(_ctx, _input) {
    return { rows: [{ id: "j1" }], count: 7 };
  }
});

const caller = (
  authKind: AuthedContext["authKind"],
  permissions: AuthedContext["permissions"] = {
    "production.jobs": { view: ["c1"], create: [], update: ["c1"], delete: [] }
  }
): AuthedContext => ({
  origin: {},
  client: {} as AuthedContext["client"],
  userId: "u1",
  companyId: "c1",
  companyGroupId: "g1",
  authKind,
  permissions,
  role: authKind === "api-key" ? null : "employee"
});

const single = { paginates: false };

describe("callServiceFn", () => {
  it("runs an API key as the key, with its creator as the audit user", async () => {
    await expect(
      callServiceFn(cancel, single, caller("api-key"), { jobId: "j1" })
    ).resolves.toEqual({ data: { jobId: "j1", actor: "apiKey", by: "u1" } });
  });

  it("sends a list's rows as the data and its total beside them", async () => {
    await expect(
      callServiceFn(list, { paginates: true }, caller("api-key"), {})
    ).resolves.toEqual({ data: [{ id: "j1" }], count: 7 });
  });

  it("sends a refusal as its category's code and status", async () => {
    await expect(
      callServiceFn(cancel, single, caller("oauth"), { jobId: "moved" })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      message: "The job's status changed",
      data: { category: "conflict" }
    });
  });

  // RLS does not bound an OAuth connector or a workflow: a service function
  // can write through the direct connection, so its gate is the check.
  // The invite email and the audit log show these, so they come from the
  // route's headers and never from the arguments.
});
