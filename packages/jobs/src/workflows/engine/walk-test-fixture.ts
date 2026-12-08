// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { ACTIONS, type ExpandedClaims, PAGES } from "@carbon/database/access";
import {
  createWorkflowCatalog,
  type RunTrigger,
  readWorkflowVersion,
  type RuntimeContext
} from "@carbon/ee/workflows";
import { createClient } from "@supabase/supabase-js";
import { type EngineStep, walkWorkflow } from "./execute";
import type { RunLedger } from "./ledger";

type Services = RuntimeContext["services"];

type StepRow = Parameters<RunLedger["claimStep"]>[0] &
  Partial<Omit<Parameters<RunLedger["settleStep"]>[0], "status">> & {
    stepRunId: string;
    status: "Running" | "Succeeded" | "Failed" | "Skipped";
  };

type RunRow = Parameters<RunLedger["finishRun"]>[0];

const COMPANY = "co1";

/** The run log's two tables, in memory: a step is claimed once by its node and
 *  item, and a settle leaves what it does not name. */
export function memoryLedger() {
  const steps: StepRow[] = [];
  const log: { steps: StepRow[]; run?: RunRow; ledger: RunLedger } = {
    steps,
    ledger: {
      async claimStep(input) {
        const taken = steps.some(
          (one) => one.nodeId === input.nodeId && one.itemKey === input.itemKey
        );
        if (taken) return { claimed: false };
        const stepRunId = `s${steps.length + 1}`;
        steps.push({ ...input, stepRunId, status: "Running" });
        return { claimed: true, stepRunId };
      },
      async settleStep(input) {
        const row = steps.find((one) => one.stepRunId === input.stepRunId);
        if (row === undefined) throw new Error("Settled a step never claimed");
        for (const [key, value] of Object.entries(input)) {
          if (value !== undefined) Object.assign(row, { [key]: value });
        }
      },
      async failInterruptedSteps() {
        const open = steps.filter((one) => one.status === "Running");
        for (const row of open) row.status = "Failed";
        return open.length;
      },
      async finishRun(input) {
        log.run = input;
      }
    }
  };
  return log;
}

/** Every page in the company, every action. */
export const allPages: ExpandedClaims = Object.fromEntries(
  PAGES.map((page) => [
    page.id,
    Object.fromEntries(ACTIONS.map((action) => [action, [COMPANY]]))
  ])
) as ExpandedClaims;

/** Nodes laid out top to bottom; each edge is [source, sourceHandle, target]. */
export function definition(
  nodes: [id: string, type: string, data: unknown][],
  edges: [source: string, handle: string, target: string][]
) {
  return {
    formatVersion: 2,
    nodes: nodes.map(([id, type, data], y) => ({
      id,
      type,
      position: { x: 0, y },
      data
    })),
    edges: edges.map(([source, sourceHandle, target], i) => ({
      id: `e${i + 1}`,
      source,
      sourceHandle,
      target,
      targetHandle: "in"
    }))
  };
}

/** The update of `record` that moved it off `before`. */
export function changed(
  table: string,
  record: Record<string, unknown> & { id: string },
  before: Record<string, unknown> = {}
): RunTrigger {
  return {
    kind: "record",
    table,
    recordId: record.id,
    operation: "UPDATE",
    record,
    before: { ...record, ...before },
    after: record
  };
}

const notStubbed = { ok: false as const, error: "not stubbed" };

/** Walks a stored version as an owner who holds `permissions`, every step run
 *  inline. The owner's reads find nothing. */
export async function walk({
  version,
  eventId,
  trigger,
  services = {},
  permissions = allPages,
  log = memoryLedger(),
  triggerNodeId
}: {
  version: ReturnType<typeof definition>;
  eventId: string;
  trigger: RunTrigger;
  services?: Partial<Services>;
  permissions?: ExpandedClaims | null;
  log?: ReturnType<typeof memoryLedger>;
  triggerNodeId?: string;
}) {
  const read = readWorkflowVersion(version);
  if (!read.ok) throw new Error(read.message);

  const ids: string[] = [];
  const step: EngineStep = {
    run: async (id, handler) => {
      ids.push(id);
      return handler();
    }
  };
  const client = createClient<Database>("http://supabase.test", "key", {
    global: { fetch: async () => Response.json([]) }
  });
  const result = await walkWorkflow({
    payload: {
      runId: "run1",
      companyId: COMPANY,
      workflowId: "wf1",
      workflowVersionId: "wv1",
      eventId,
      ownerId: "u1",
      sourceEventId: "pgmq:1",
      trigger
    },
    definition: read.definition,
    companyGroupId: "cg1",
    startedAt: "2026-01-01T00:00:00Z",
    step,
    ledger: log.ledger,
    catalog: createWorkflowCatalog(),
    logger: { info: () => undefined, error: () => undefined },
    triggerNodeId,
    owner: {
      client: async () => client,
      permissions: async () => permissions,
      services: () => ({
        runAction: async () => notStubbed,
        runIntegration: async () => notStubbed,
        runOperation: async () => notStubbed,
        search: async () => notStubbed,
        ...services
      })
    }
  });

  return { result, ids, steps: log.steps, run: log.run };
}
