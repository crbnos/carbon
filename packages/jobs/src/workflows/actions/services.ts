// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { ExpandedClaims } from "@carbon/database/access";
import {
  type ActionOutcome,
  type CatalogAction,
  getActionRoute,
  type OperationOutcome,
  type RuntimeValue,
  type SearchCriterion,
  type SearchOutcome,
  type WorkflowCatalog,
  type WorkflowServices
} from "@carbon/ee/workflows";
import type { SupabaseClient } from "@supabase/supabase-js";
import { runCreateAction } from "./create";
import { getWorkflowDispatch, type WorkflowDispatch } from "./dispatcher";
import { runNotifyAction } from "./notify";
import { runOperation } from "./operations";
import { runSearch } from "./search";
import { runUpdateAction } from "./update";
import { runWebhookAction } from "./webhook";

const GONE = "This step is no longer available.";
const NO_DISPATCH = "This step is not available in this environment.";
const UNKNOWN_RESULT = "This step does not say what it creates.";

/** Which executor runs an action, or why none can. */
export function routeAction(
  catalog: WorkflowCatalog,
  actionId: string,
  dispatch: WorkflowDispatch | undefined
):
  | { run: "notify" | "webhook" }
  | { run: "update"; entity: string; action: CatalogAction }
  | { run: "create"; dispatch: WorkflowDispatch; call: string; entity: string }
  | { run: "refuse"; error: string } {
  if (actionId === "notify" || actionId === "webhook") return { run: actionId };

  // Routed off the catalog, never off the id's shape: an id that reads like
  // `x.update` but carries no update block must not reach the update executor.
  const action = catalog.getAction(actionId);
  const route = getActionRoute(actionId);
  if (action === undefined || route === undefined) {
    return { run: "refuse", error: GONE };
  }

  if (route.update !== undefined) {
    return { run: "update", entity: route.update.entity, action };
  }

  if (route.call !== undefined) {
    if (dispatch === undefined) return { run: "refuse", error: NO_DISPATCH };

    const record = action.outputs.record;
    if (record === undefined || record.kind !== "entity") {
      return { run: "refuse", error: UNKNOWN_RESULT };
    }
    return { run: "create", dispatch, call: route.call, entity: record.of };
  }

  return { run: "refuse", error: GONE };
}

/** Everything the runtime cannot do for itself, behind one owner-scoped client. */
export function createWorkflowServices(params: {
  client: SupabaseClient<Database>;
  catalog: WorkflowCatalog;
  companyId: string;
  companyGroupId: string;
  ownerId: string;
  permissions: ExpandedClaims;
  runId: string;
  workflowId: string;
}): WorkflowServices {
  const {
    client,
    catalog,
    companyId,
    companyGroupId,
    ownerId,
    permissions,
    runId,
    workflowId
  } = params;

  /** An integration step names its piece on its own catalog entry, so this never
   * parses an id and the action path above never learns what a piece is. */
  async function runIntegration(
    piece: { name: string; action: string },
    inputs: Record<string, RuntimeValue>
  ): Promise<ActionOutcome> {
    // Lazy: `./integration` imports `@carbon/auth`, which validates the server env on load.
    const { runIntegrationAction } = await import("./integration");
    return runIntegrationAction({
      companyId,
      pieceName: piece.name,
      actionName: piece.action,
      inputs
    });
  }

  async function runAction(
    actionId: string,
    inputs: Record<string, RuntimeValue>
  ): Promise<ActionOutcome> {
    const route = routeAction(catalog, actionId, getWorkflowDispatch());
    switch (route.run) {
      case "refuse":
        return { ok: false, error: route.error };
      case "notify":
        return runNotifyAction({ companyId, runId, inputs });
      case "webhook":
        return runWebhookAction({ companyId, workflowId, inputs });
      case "update":
        return runUpdateAction({
          client,
          companyId,
          ownerId,
          entity: route.entity,
          inputs,
          action: route.action
        });
      case "create":
        return runCreateAction({
          dispatch: route.dispatch,
          context: {
            client,
            companyId,
            companyGroupId,
            userId: ownerId,
            workflowRunId: runId,
            permissions
          },
          call: route.call,
          entity: route.entity,
          inputs
        });
    }
  }

  return {
    runAction,
    runIntegration,
    runOperation: (
      operationId: string,
      inputs: Record<string, RuntimeValue>
    ): Promise<OperationOutcome> =>
      runOperation({ client, companyId, operationId, inputs }),
    search: (search: {
      entity: string;
      returns: "one" | "list";
      criteria: SearchCriterion[];
    }): Promise<SearchOutcome> =>
      runSearch({ client, companyId, catalog, ...search })
  };
}
