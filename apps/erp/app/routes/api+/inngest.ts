// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NO_ORIGIN } from "@carbon/api/service-fn.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import {
  functions,
  inngest,
  setTableJobHandlers,
  setWorkflowDispatch
} from "@carbon/jobs/inngest";
import { getLogger } from "@carbon/logger";
import { describeRequest } from "@carbon/logger/context.server";
import { annotateRequestSpan } from "@carbon/logger/span";
import { serve } from "inngest/remix";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { methodSnapshotBackfillFunction } from "~/utils/method-snapshot-backfill.server";
import { methodUpgradeFunction } from "~/utils/method-upgrade.server";
import { mrpAutoCreateJobsFunction } from "~/utils/mrp-auto-create.server";
import { tableJobHandlers } from "~/utils/table-jobs.server";

const logger = getLogger("erp", "inngest");

// The functions that need the ERP's own services (job creation, method
// snapshots, upgrades) live here, not in packages/jobs, which cannot import them.
const allFunctions = [
  ...functions,
  mrpAutoCreateJobsFunction,
  methodSnapshotBackfillFunction,
  methodUpgradeFunction
];

const handler = serve({
  client: inngest,
  functions: allFunctions,
  // Enable streaming for long-running functions on Vercel
  streaming: "allow",
  serveHost: process.env.INNGEST_SERVE_HOST || process.env.ERP_URL
});

// As Inngest addresses them: `<app>-<function>`, plus the failure handler's.
const functionIds = new Set(
  allFunctions.flatMap((fn) => {
    const id = fn.id(inngest.id);
    return [id, `${id}-failure`];
  })
);

// packages/jobs cannot import ~/modules, so the ERP app hands it the dispatcher
// and the table-job handlers (list registry reads for exports and bulk actions).
// Wired on first request rather than at module scope: a top-level side effect is
// not removable by the client build, which would drag the server-only jobs graph
// into the browser bundle.
let dispatchWired = false;
function wireWorkflowDispatch() {
  if (dispatchWired) return;
  // A running workflow acts as its owner, so the operation's permission is
  // checked against the owner's permissions, read for this run.
  //
  // The dispatcher loads on the first workflow call: it carries the operation
  // catalog (tool-metadata.json, ~20 MB), which the dev server would otherwise
  // hold from its first request, since it evaluates every route module.
  setWorkflowDispatch(async (name, { permissions, ...context }, args) => {
    const { callOperation } = await import("./v1+/lib/call.server");
    return callOperation(
      name,
      {
        ...context,
        authKind: "session",
        permissions,
        // A workflow acts only as an owner who is an employee
        // (`readOwnerPermissions`).
        role: "employee",
        origin: NO_ORIGIN
      },
      args
    );
  });
  setTableJobHandlers(tableJobHandlers);
  dispatchWired = true;
}

export function loader(args: LoaderFunctionArgs) {
  wireWorkflowDispatch();
  return handler(args);
}

// Postgres sends its own events to Inngest (the event-queue wake-up,
// embeddings, job notifications) at a URL kept in its Vault. A PUT here is the
// app registering with Inngest, which happens on every deploy and on every
// boot of a long-lived host, so that is when the database is told too: the
// event key is kept current, and an address already stored is left alone (the
// database may reach Inngest somewhere the app does not). Never fails the
// registration.
async function setDatabaseEventConfig() {
  const eventKey = process.env.INNGEST_EVENT_KEY;
  // Local dev: `crbn` points the database at its own Inngest server.
  if (!eventKey || process.env.NODE_ENV !== "production") return;
  const baseUrl =
    process.env.INNGEST_EVENT_API_BASE_URL ||
    process.env.INNGEST_BASE_URL ||
    "https://inn.gs/";
  // One call per registration: the REST client, not a pooled connection.
  const { error } = await getCarbonServiceRole().rpc(
    "set_inngest_event_config",
    { p_key: eventKey, p_base_url: baseUrl }
  );
  if (error) {
    logger.error(
      "Could not set the database's Inngest event key: database events will not reach Inngest",
      { error }
    );
  }
}

export async function action(args: ActionFunctionArgs) {
  wireWorkflowDispatch();
  if (args.request.method === "PUT") await setDatabaseEventConfig();
  // Every function and step arrives on this one route, so without these the
  // trace cannot say which function the time went to.
  const { searchParams } = new URL(args.request.url);
  const functionId = searchParams.get("fnId");
  annotateRequestSpan({
    "inngest.function.id": functionId ?? undefined,
    "inngest.step.id": searchParams.get("stepId") ?? undefined
  });
  // Inngest only calls functions it registered, but the query string is the
  // caller's: an id that is not ours stays out of the span name.
  if (functionId && functionIds.has(functionId)) {
    describeRequest(functionId);
  }
  return handler(args);
}
