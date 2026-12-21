// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { deleteEventSystemSubscriptionsByName } from "@carbon/database/event";
import {
  MOUNT_CHANGE_SUBSCRIPTION_NAME,
  mountPushOnChangeByType
} from "./lib/change-push";
import { convergeMountChangeSubscriptions } from "./lib/change-subscriptions";
import { getMountClient } from "./lib/client";
import { getMountIntegration } from "./lib/service";

export async function mountHealthcheck(companyId: string) {
  return await getMountClient().healthcheck(companyId);
}

/**
 * Install and settings-save hook: bring every entity type's push-on-change
 * subscriptions back in step with its switch. A type whose switch is off, or
 * was never turned on, has none.
 *
 * @throws When the integration cannot be read or the subscriptions written.
 */
export async function mountOnSave(companyId: string) {
  const client = getCarbonServiceRole();
  const integration = await getMountIntegration(client, companyId);
  // The settings route logs a hook's failure.
  if (integration.error) {
    throw new Error(
      `Failed to read Mount integration: ${integration.error.message}`
    );
  }

  const row = integration.data?.[0];
  const byType = mountPushOnChangeByType(row?.metadata);
  await convergeMountChangeSubscriptions(
    client,
    companyId,
    row?.active ? byType : { customer: false, supplier: false, item: false }
  );
}

/** Uninstall hook: remove the push-on-change subscriptions. */
export async function mountOnUninstall(companyId: string) {
  await deleteEventSystemSubscriptionsByName(
    getCarbonServiceRole(),
    companyId,
    MOUNT_CHANGE_SUBSCRIPTION_NAME
  );
}
