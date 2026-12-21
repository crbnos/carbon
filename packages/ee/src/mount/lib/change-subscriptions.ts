// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import {
  createEventSystemSubscription,
  deleteEventSystemSubscription
} from "@carbon/database/event";
import type { SupabaseClient } from "@supabase/supabase-js";
import { patchIntegrationState } from "../../integrations/secrets";
import {
  isMountPushOnChangeEnabled,
  MOUNT_CHANGE_SOURCES,
  MOUNT_CHANGE_SUBSCRIPTION_NAME,
  MOUNT_PUSH_ON_CHANGE_SETTING,
  mountPushOnChangeByType
} from "./change-push";
import { MOUNT_INTEGRATION_ID } from "./constants";
import type { MountEntityType } from "./types";

/**
 * Converge a company's push-on-change subscriptions for the entity types
 * given: one per source table of each type that is on, none for a type that
 * is off. Types left out are not touched. A company with no subscription
 * queues nothing, so with push on change off its writes cost what they did
 * before. Idempotent: the create RPC upserts on (companyId, name, table).
 *
 * @throws When the subscriptions cannot be listed, created or deleted.
 */
export async function convergeMountChangeSubscriptions(
  client: SupabaseClient<Database>,
  companyId: string,
  wanted: Partial<Record<MountEntityType, boolean>>
): Promise<{ ensured: string[]; removed: string[] }> {
  const required = MOUNT_CHANGE_SOURCES.filter(
    (source) => wanted[source.entityType] === true
  );

  for (const source of required) {
    await createEventSystemSubscription(client, {
      name: MOUNT_CHANGE_SUBSCRIPTION_NAME,
      table: source.table,
      companyId,
      operations: ["INSERT", "UPDATE"],
      type: "MOUNT_PUBLISH",
      config: {},
      filter: source.filter ?? {},
      active: true
    });
  }

  const existing = await client
    .from("eventSystemSubscription")
    .select("id, table")
    .eq("companyId", companyId)
    .eq("name", MOUNT_CHANGE_SUBSCRIPTION_NAME);

  if (existing.error) {
    throw new Error(
      `Failed to list Mount change subscriptions: ${existing.error.message}`
    );
  }

  const tables = new Set<string>(required.map((source) => source.table));
  const removed: string[] = [];
  for (const row of existing.data ?? []) {
    const source = MOUNT_CHANGE_SOURCES.find(
      (entry) => entry.table === row.table
    );
    // A table that is no longer a source is removed whatever was asked.
    const touched = !source || wanted[source.entityType] !== undefined;
    if (touched && !tables.has(row.table)) {
      await deleteEventSystemSubscription(client, row.id);
      removed.push(row.table);
    }
  }

  return { ensured: [...tables], removed };
}

/**
 * Turn push on change on or off for one entity type: the switch beside its
 * Push action. The setting is written through the atomic patch, so a publish
 * run recording its outcome at the same moment keeps its record, then that
 * type's subscriptions follow it. The job reads the setting again before it
 * pushes, so it, not the subscriptions, decides.
 *
 * @returns Push on change for every entity type, as saved.
 * @throws When the setting or the subscriptions cannot be written.
 */
export async function updateMountPushOnChange(
  serviceRole: SupabaseClient<Database>,
  {
    companyId,
    entityType,
    enabled,
    userId
  }: {
    companyId: string;
    entityType: MountEntityType;
    enabled: boolean;
    userId: string;
  }
): Promise<Record<MountEntityType, boolean>> {
  const row = await patchIntegrationState(
    serviceRole,
    companyId,
    MOUNT_INTEGRATION_ID,
    {
      metadata: { [`${MOUNT_PUSH_ON_CHANGE_SETTING}.${entityType}`]: enabled },
      updatedBy: userId
    }
  );

  await convergeMountChangeSubscriptions(serviceRole, companyId, {
    [entityType]:
      row.active && isMountPushOnChangeEnabled(row.metadata, entityType)
  });

  return mountPushOnChangeByType(row.metadata);
}
