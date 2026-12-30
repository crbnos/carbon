// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { Permissions } from "@carbon/database/access";
import { isFkDisplayTable } from "@carbon/database/audit.config";
import { requireFeature } from "@carbon/ee/plan.server";
import {
  CURRENT_DEFINITION_FORMAT_VERSION,
  eventGate,
  REGISTRY_ENTRIES,
  type RunTrigger,
  validateDefinition,
  WORKFLOW_ENTITY_REGISTRY,
  type WorkflowCatalog,
  type WorkflowIssue,
  workflowDefinitionSchema
} from "@carbon/ee/workflows";
import { getWorkflowCatalog } from "@carbon/ee/workflows.server";
import { validator } from "@carbon/form";
import { executeManualWorkflowRun, ownerRefusal } from "@carbon/jobs/inngest";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import { collectEntityRefs } from "~/modules/workflows/ui/Runs/entityRefs";
import {
  workflowTestRunInputSchema,
  workflowTestRunValidator
} from "~/modules/workflows/workflows.models";
import {
  checkWorkflowTestAccess,
  getWorkflowRecordOptions,
  getWorkflowRunRecordNames,
  getWorkflowRunSteps,
  getWorkflowVersionOwnership,
  type WorkflowTable
} from "~/modules/workflows/workflows.service";
import { MAX_RUN_STEPS } from "~/modules/workflows/workflows.utils";
import { path } from "~/utils/path";
import { wireWorkflowDispatch } from "~/utils/workflow-dispatch.server";

const logger = getLogger("erp", "workflows");

const ENTITY_TABLES: ReadonlySet<string> = new Set(
  Object.values(WORKFLOW_ENTITY_REGISTRY).map((entry) => entry.table)
);

function isEntityTable(table: string): table is WorkflowTable {
  return ENTITY_TABLES.has(table);
}

/** Every refusal, in one shape. The builder has a single field to read, so a reason can
 * never be dropped by landing under a key the client does not look at. */
function refuse(error: string, status = 400, issues: WorkflowIssue[] = []) {
  return data({ ok: false as const, error, issues }, { status });
}

async function requireWorkflowEditor(
  request: Request,
  id: string | undefined,
  intent: "lookup" | "run"
) {
  const { client, companyId, companyGroupId, userId, permissions } =
    await authorize(request, Permissions.Workflows.Workflows.Edit);
  await requireFeature({
    request,
    companyId,
    feature: "WORKFLOWS",
    redirectTo: path.to.workflows
  });

  if (!id) {
    return { refused: refuse("Workflow not found", 404) };
  }

  const access = await checkWorkflowTestAccess(client, {
    companyId,
    workflowId: id,
    userId,
    intent
  });
  if (!access.ok) {
    return { refused: refuse(access.message, access.status) };
  }

  return {
    client,
    companyId,
    companyGroupId,
    userId,
    permissions,
    workflowId: id
  };
}

/** Options for the test-run record picker. Reads through the request's own client, so
 * RLS applies and only records the author can already see are offered. */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const gate = await requireWorkflowEditor(request, params.id, "lookup");
  if ("refused" in gate) return gate.refused;

  const search = new URL(request.url).searchParams;
  const entity = search.get("entity") ?? "";

  const entry = REGISTRY_ENTRIES[entity];
  if (entry === undefined) {
    return refuse("Unknown record type");
  }

  const { table } = entry;
  if (!isEntityTable(table) || !isFkDisplayTable(table)) {
    return data({ ok: true as const, options: [] });
  }
  // A user has no `companyId` and no events to test.
  if (table === "user") {
    return refuse("Unknown record type");
  }
  const result = await getWorkflowRecordOptions(
    gate.client,
    gate.companyId,
    table,
    {
      q: search.get("q"),
      selected: search.get("selected")
    }
  );
  if (result.error) {
    logger.error("Failed to load workflow records", {
      companyId: gate.companyId,
      table,
      error: result.error
    });
    return refuse("Could not load records", 500);
  }
  return data({ ok: true as const, options: result.data });
}

export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const gate = await requireWorkflowEditor(request, params.id, "run");
  if ("refused" in gate) return gate.refused;

  const validation = await validator(workflowTestRunValidator).validate(
    await request.formData()
  );
  if (validation.error) {
    const first = Object.values(validation.error.fieldErrors)[0];
    return refuse(first ?? "That test run could not be started");
  }

  const {
    versionId,
    nodes,
    edges,
    eventId,
    triggerNodeId,
    triggerInput,
    previousValue
  } = validation.data;

  // The run row points at this version, so a forged id would file one workflow's
  // history under another's. The FK only enforces the company.
  const version = await getWorkflowVersionOwnership(
    gate.client,
    versionId,
    gate.companyId
  );
  if (version.error || version.data?.workflowId !== gate.workflowId) {
    return refuse("That version does not belong to this workflow", 404);
  }

  let parsed: unknown;
  try {
    parsed = {
      formatVersion: CURRENT_DEFINITION_FORMAT_VERSION,
      nodes: JSON.parse(nodes),
      edges: JSON.parse(edges)
    };
  } catch {
    return refuse("Malformed definition");
  }

  const definition = workflowDefinitionSchema.safeParse(parsed);
  if (!definition.success) {
    const first = definition.error.issues[0];
    const where = first?.path.join(".");
    return refuse(
      first
        ? `Invalid definition${where ? ` at ${where}` : ""}: ${first.message}`
        : "Invalid definition"
    );
  }

  const catalog = await getWorkflowCatalog(gate.client, gate.companyId);

  // A half-configured workflow runs nothing at all — a test run has real side effects.
  const issues = validateDefinition(definition.data, catalog);
  if (issues.length > 0) {
    return refuse(summarizeIssues(issues), 400, issues);
  }

  // A schedule trigger listens for no catalog event, so an absent id is the normal case.
  const event = eventId === undefined ? undefined : catalog.getEvent(eventId);
  if (eventId !== undefined && event === undefined) {
    return refuse("Unknown event");
  }

  // The gate comes before the read, not only inside the walk: `buildTrigger` fetches
  // the record with service role, and an ordering that only happens to be safe is one
  // an edit can quietly break. The walk re-checks against live claims.
  const refused = ownerRefusal(
    event?.permission === undefined ? undefined : eventGate(event.permission),
    gate.permissions,
    gate.companyId
  );
  if (refused) return refuse(refused, 403);

  let input: unknown;
  try {
    input = workflowTestRunInputSchema.parse(JSON.parse(triggerInput));
  } catch {
    return refuse("Malformed trigger input");
  }

  const built = await buildTrigger({
    event,
    input,
    companyId: gate.companyId,
    previousValue
  });
  if ("error" in built) {
    return refuse(built.error);
  }

  wireWorkflowDispatch();
  const result = await executeManualWorkflowRun({
    catalog,
    definition: definition.data,
    companyId: gate.companyId,
    companyGroupId: gate.companyGroupId,
    ownerId: gate.userId,
    workflowId: gate.workflowId,
    workflowVersionId: versionId,
    eventId: eventId ?? "",
    triggerNodeId,
    trigger: built.trigger,
    logger: console
  });

  // Read back through the same reader the run-history page uses, so the panel and
  // that page can never disagree about a run the customer can open in both.
  const steps = await getWorkflowRunSteps(
    gate.client,
    result.runId,
    gate.companyId
  );
  if (steps.error) {
    logger.error("Failed to read test run steps", {
      companyId: gate.companyId,
      runId: result.runId,
      error: steps.error
    });
  }
  const rows = steps.data ?? [];
  const visible = rows.slice(0, MAX_RUN_STEPS);
  const recordNames = await getWorkflowRunRecordNames(
    gate.client,
    gate.companyId,
    collectEntityRefs(visible.flatMap((step) => [step.input, step.output]))
  );

  return data({
    ok: true as const,
    runId: result.runId,
    status: result.status,
    error: result.error,
    steps: visible,
    recordNames,
    truncated: rows.length > MAX_RUN_STEPS
  });
}

/** The count only. Every problem travels back in full alongside this, and the builder
 * lists each one against the step it belongs to — which one sentence cannot do. */
function summarizeIssues(issues: WorkflowIssue[]): string {
  return issues.length === 1
    ? "1 problem is stopping this workflow from running. It is listed below."
    : `${issues.length} problems are stopping this workflow from running. They are listed below.`;
}

type BuildTriggerArgs = {
  /** Absent for a schedule trigger. */
  event: ReturnType<WorkflowCatalog["getEvent"]>;
  input: unknown;
  companyId: string;
  previousValue: string | undefined;
};

/** The payload a real announcement would have carried, assembled from what the author
 * picked. Shapes must match `runTriggerSchema` exactly. */
async function buildTrigger(
  args: BuildTriggerArgs
): Promise<{ trigger: RunTrigger } | { error: string }> {
  const { event, input, companyId, previousValue } = args;

  if (event === undefined || event.match === undefined) {
    return { trigger: { kind: "schedule", dueAt: datetime.timestamp() } };
  }
  const match = event.match;

  if ("moment" in match) {
    const outputs =
      typeof input === "object" && input !== null && "outputs" in input
        ? (input as { outputs: Record<string, string> }).outputs
        : {};
    return {
      trigger: {
        kind: "moment",
        moment: event.id,
        outputs: Object.fromEntries(
          Object.entries(outputs).map(([name, id]) => [name, { id }])
        )
      }
    };
  }

  if (typeof input !== "object" || input === null || !("recordId" in input)) {
    return { error: "A record is required" };
  }
  const recordId = (input as { recordId: string }).recordId;

  // Service role bypasses RLS so the lookup works regardless of whether the caller
  // authenticated via session or API key. authorize already verified the
  // company scope; the companyId filter here ensures cross-tenant safety.
  // Events are on registry entities; a user has no `companyId` and no events.
  const table = match.table;
  if (!isEntityTable(table) || table === "user") {
    return { error: "That record could not be found" };
  }
  const row = await getCarbonServiceRole()
    .from(table)
    .select("*")
    .eq("id", recordId)
    .eq("companyId", companyId)
    .maybeSingle();

  if (row.error || !row.data) {
    return { error: "That record could not be found" };
  }
  const record: Record<string, unknown> = row.data;

  if (match.operation !== "UPDATE") {
    return {
      trigger: {
        kind: "record",
        table: match.table,
        recordId,
        operation: match.operation,
        record,
        before: null,
        after: null
      }
    };
  }

  // `previousValue` stays a raw string; the engine's own `fromColumn` coercion types it,
  // exactly as it would for a real announcement.
  const before =
    match.field === undefined
      ? { ...record }
      : { ...record, [match.field]: previousValue ?? null };

  return {
    trigger: {
      kind: "record",
      table: match.table,
      recordId,
      operation: "UPDATE",
      record,
      before,
      after: record
    }
  };
}
