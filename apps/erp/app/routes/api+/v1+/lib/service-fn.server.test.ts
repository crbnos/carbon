// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ConflictRefusal } from "@carbon/api/refusal";
import { defineServiceFn } from "@carbon/api/service-fn.server";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AuthedContext } from "./base.server";
import { callServiceFn } from "./service-fn.server";

const cancel = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: { "production.jobs": "Edit" },
  async run(ctx, { jobId }) {
    if (jobId === "moved") {
      return new ConflictRefusal({ message: "The job's status changed" });
    }
    return { jobId, actor: ctx.actor.type, by: ctx.auditUserId };
  }
});

const list = defineServiceFn({
  input: z.object({}),
  permission: { "production.jobs": "View" },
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

  it.each(["oauth", "session"] as const)(
    "runs a %s caller as its user",
    async (kind) => {
      await expect(
        callServiceFn(cancel, single, caller(kind), { jobId: "j1" })
      ).resolves.toEqual({ data: { jobId: "j1", actor: "user", by: "u1" } });
    }
  );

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
  const jobs = (view: string[], update: string[]) => ({
    "production.jobs": { view, create: [], update, delete: [] }
  });
  it.each<[AuthedContext["authKind"], AuthedContext["permissions"]]>([
    ["api-key", jobs(["c1"], [])],
    ["oauth", jobs([], ["c2"])],
    ["session", jobs([], ["c2"])]
  ])(
    "refuses a %s caller who lacks the permission in this company",
    async (kind, permissions) => {
      await expect(
        callServiceFn(cancel, single, caller(kind, permissions), {
          jobId: "j1"
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
  );

  it("filters an update on a company table by the caller's company", async () => {
    const requests: URL[] = [];
    const client = createClient("http://localhost:54321", "anon-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input) => {
          requests.push(new URL(String(input)));
          return Response.json([]);
        }
      }
    });
    const touch = defineServiceFn({
      input: z.object({ jobId: z.string() }),
      permission: { "production.jobs": "Edit" },
      async run(ctx, { jobId }) {
        await ctx.asCaller.supabase
          .from("job")
          .update({ notes: "x" })
          .eq("id", jobId);
        return { jobId };
      }
    });

    await callServiceFn(
      touch,
      single,
      {
        ...caller("session"),
        client: client as unknown as AuthedContext["client"]
      },
      { jobId: "j1" }
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get("id")).toBe("eq.j1");
    expect(requests[0]?.searchParams.get("companyId")).toBe("eq.c1");
  });

  // The invite email and the audit log show these, so they come from the
  // route's headers and never from the arguments.
  it("hands the function the origin the route read from the request", async () => {
    const origin = { ip: "203.0.113.9", city: "Oslo", userAgent: "agent/1" };
    const echo = defineServiceFn({
      input: z.object({}),
      permission: { "production.jobs": "View" },
      async run(ctx) {
        return ctx.origin;
      }
    });
    await expect(
      callServiceFn(echo, single, { ...caller("api-key"), origin }, {})
    ).resolves.toEqual({ data: origin });
  });
});
