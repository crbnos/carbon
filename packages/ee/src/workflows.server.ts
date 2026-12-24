// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import { fetchAll } from "@carbon/database/fetch-all";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireEntitlement } from "./entitlements.server";
import { companyHasFeature } from "./plan.server";
import {
  buildCatalogOverlay,
  createWorkflowCatalog,
  type CustomFieldDef
} from "./workflows/catalog";

/** Read as the owner. Durable runs keep only the serializable rows in their step. */
export async function readWorkflowCustomFields(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const { data, error } = await fetchAll<CustomFieldDef>(() =>
    client
      .from("customField")
      .select("table, id, name, dataTypeId, listOptions, active")
      .eq("companyId", companyId)
      .eq("active", true)
      .order("id")
  );
  if (error) throw new Error(`Could not read custom fields: ${error.message}`);
  return data ?? [];
}

/** Publish and Test Run must validate the same field paths the owner can use at runtime. */
export async function getWorkflowCatalog(
  client: SupabaseClient<Database>,
  companyId: string
) {
  const fields = await readWorkflowCustomFields(client, companyId);
  return createWorkflowCatalog(buildCatalogOverlay(fields));
}

/**
 * The commercial gate for the workflows engine. The engine itself moved into
 * `@carbon/ee/workflows`, but the RUNTIME (`@carbon/jobs` `executeWorkflowRun`)
 * and the AUTHORING service (`apps/erp`) live in community code, so the lock has
 * to sit on the commercial side here.
 *
 * `workflowsEnabledForCompany` is the RUNTIME DEGRADE path — a queued run for a
 * non-entitled company settles `Skipped` rather than throwing. A run executes on
 * a background event, entirely bypassing the route-level `requireFeature` gate,
 * so without this a Community/Starter company's workflows would still fire.
 *
 * `requireWorkflowsEntitlement` is the AUTHORING throw — used by the server-only
 * publish/save path so creating or publishing a workflow requires executing
 * commercial code (the route `requireFeature` redirect is the strippable UX gate
 * this backstops).
 */
export async function workflowsEnabledForCompany(
  companyId: string
): Promise<boolean> {
  return companyHasFeature(companyId, { feature: "WORKFLOWS" });
}

export async function requireWorkflowsEntitlement(
  companyId: string
): Promise<void> {
  await requireEntitlement(companyId, "WORKFLOWS");
}
