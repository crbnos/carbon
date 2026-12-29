// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  createWorkflowCatalog,
  entityValue,
  type RuntimeContext,
  type RuntimeValue,
  resolveRef
} from "@carbon/ee/workflows";
import { describe, expect, it } from "vitest";
import {
  type EntityCache,
  invalidateActionRecord,
  triggerOutputs
} from "./loader";

const catalog = createWorkflowCatalog();

const trigger = {
  kind: "record" as const,
  table: "customer",
  recordId: "c1",
  operation: "UPDATE" as const,
  record: { id: "c1", name: "Acme Two" },
  before: { id: "c1", name: "Acme One" },
  after: { id: "c1", name: "Acme Two" }
};

const noServices = {
  runAction: async () => ({ ok: false as const, error: "not stubbed" }),
  runIntegration: async () => ({ ok: false as const, error: "not stubbed" }),
  runOperation: async () => ({ ok: false as const, error: "not stubbed" }),
  search: async () => ({ ok: false as const, error: "not stubbed" })
};

function contextFor(outputs: Record<string, RuntimeValue>): RuntimeContext {
  return {
    catalog,
    loader: { load: async () => null },
    services: noServices,
    outputs: { trigger: outputs }
  };
}

describe("triggerOutputs", () => {
  it("forgets the updated job's cached rate but keeps trigger snapshots and unrelated jobs", () => {
    const cache: EntityCache = new Map([["job:j2", { id: "j2" }]]);
    const before = { id: "j1", status: "Draft", customFields: { daily: "3" } };
    const after = { ...before, status: "Ready" };
    const outputs = triggerOutputs({
      eventId: "job.status.changed",
      trigger: {
        kind: "record",
        table: "job",
        recordId: "j1",
        operation: "UPDATE",
        record: after,
        before,
        after
      },
      catalog,
      cache
    });
    expect(cache.get("job:j1")).toEqual(after);
    invalidateActionRecord(cache, entityValue("job", "j1"));
    expect([...cache]).toEqual([["job:j2", { id: "j2" }]]);
    expect(outputs.before).toEqual(entityValue("job", "j1", before));
    expect(outputs.after).toEqual(entityValue("job", "j1", after));
  });

  it("keeps the before and after sides of a change apart", async () => {
    const cache: EntityCache = new Map();
    const outputs = triggerOutputs({
      eventId: "customer.name.changed",
      trigger,
      catalog,
      cache
    });
    const ctx = contextFor(outputs);

    const before = await resolveRef(
      { kind: "ref", nodeId: "trigger", output: "before", path: ["name"] },
      ctx
    );
    const after = await resolveRef(
      { kind: "ref", nodeId: "trigger", output: "after", path: ["name"] },
      ctx
    );

    expect(before).toEqual({
      ok: true,
      value: { kind: "primitive", of: "string", value: "Acme One" }
    });
    expect(after).toEqual({
      ok: true,
      value: { kind: "primitive", of: "string", value: "Acme Two" }
    });
  });

  it("seeds the shared cache with the current state, never the old one", () => {
    const cache: EntityCache = new Map();
    triggerOutputs({
      eventId: "customer.name.changed",
      trigger,
      catalog,
      cache
    });
    expect(cache.get("customer:c1")).toEqual({ id: "c1", name: "Acme Two" });
  });

  it("hands out one record per declared output of a moment", () => {
    const outputs = triggerOutputs({
      eventId: "production.jobReleased",
      trigger: {
        kind: "moment",
        moment: "production.jobReleased",
        outputs: { job: { id: "j1" } }
      },
      catalog,
      cache: new Map()
    });
    expect(outputs.job).toEqual({ kind: "entity", of: "job", id: "j1" });
  });
});
