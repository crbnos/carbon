// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MOUNT_INTEGRATION_ID } from "./constants";
import {
  MOUNT_NC_ENTITY_TYPE,
  type MountNcLink,
  parseMountNcLink
} from "./nc-types";

/** NCs listed per section of the integration's Non-conformances tab. */
export const MOUNT_NC_OVERVIEW_LIMIT = 50;

/** One NC as the Mount panel on the issue page shows it. */
export type MountNcPanel = {
  externalId: string | null;
  link: MountNcLink;
  lastSyncedAt: string | null;
};

export type MountNcOverviewRow = {
  ncId: string;
  readableId: string;
  name: string;
  status: string;
  link: MountNcLink;
};

export type MountNcOverview = {
  sent: number;
  ready: MountNcOverviewRow[];
  waiting: MountNcOverviewRow[];
  problems: MountNcOverviewRow[];
  closedWithoutDisposition: number;
};

/** Read failures as an error to log and show, never as an empty panel. */
type Read<T> = { data: T; error: null } | { data: null; error: Error };

function mappings(client: SupabaseClient<Database>, companyId: string) {
  return client
    .from("externalIntegrationMapping")
    .select("entityId, externalId, metadata, lastSyncedAt", { count: "exact" })
    .eq("companyId", companyId)
    .eq("integration", MOUNT_INTEGRATION_ID)
    .eq("entityType", MOUNT_NC_ENTITY_TYPE);
}

/** The NC's link to Mount, or null when it was never sent. */
export async function getMountNcPanel(
  client: SupabaseClient<Database>,
  companyId: string,
  ncId: string
): Promise<Read<MountNcPanel | null>> {
  const { data, error } = await mappings(client, companyId)
    .eq("entityId", ncId)
    .maybeSingle();
  if (error) return { data: null, error: new Error(error.message) };
  if (!data) return { data: null, error: null };
  return {
    data: {
      externalId: data.externalId,
      link: parseMountNcLink(data.metadata),
      lastSyncedAt: data.lastSyncedAt
    },
    error: null
  };
}

/**
 * What the integration's Non-conformances tab lists: NCs Mount closed that
 * a person completes, NCs waiting to be completed, NCs not in Mount because
 * a send failed, and how many closes arrived without a disposition.
 */
export async function getMountNcOverview(
  client: SupabaseClient<Database>,
  companyId: string
): Promise<Read<MountNcOverview>> {
  const [sent, ready, waiting, problems, withoutDisposition] =
    await Promise.all([
      mappings(client, companyId).not("externalId", "is", null).limit(1),
      mappings(client, companyId)
        .eq("metadata->completion->>state", "ready")
        .order("updatedAt", { ascending: false })
        .limit(MOUNT_NC_OVERVIEW_LIMIT),
      mappings(client, companyId)
        .eq("metadata->completion->>state", "waiting")
        .order("updatedAt", { ascending: false })
        .limit(MOUNT_NC_OVERVIEW_LIMIT),
      mappings(client, companyId)
        .not("metadata->>problem", "is", null)
        .order("updatedAt", { ascending: false })
        .limit(MOUNT_NC_OVERVIEW_LIMIT),
      mappings(client, companyId)
        .eq("metadata->completion->>cause", "noDisposition")
        .limit(1)
    ]);
  const failed = [sent, ready, waiting, problems, withoutDisposition].find(
    (result) => result.error
  );
  if (failed?.error)
    return { data: null, error: new Error(failed.error.message) };

  const rows = [
    ...(ready.data ?? []),
    ...(waiting.data ?? []),
    ...(problems.data ?? [])
  ];
  const ids = [...new Set(rows.map((row) => row.entityId))];
  const ncs = ids.length
    ? await client
        .from("nonConformance")
        .select("id, nonConformanceId, name, status")
        .eq("companyId", companyId)
        .in("id", ids)
    : { data: [], error: null };
  if (ncs.error) return { data: null, error: new Error(ncs.error.message) };
  const byId = new Map((ncs.data ?? []).map((nc) => [nc.id, nc] as const));

  const toRows = (list: typeof rows | null) =>
    (list ?? []).flatMap((row) => {
      const nc = byId.get(row.entityId);
      if (!nc) return [];
      return [
        {
          ncId: nc.id,
          readableId: nc.nonConformanceId,
          name: nc.name,
          status: nc.status,
          link: parseMountNcLink(row.metadata)
        }
      ];
    });

  return {
    data: {
      sent: sent.count ?? 0,
      ready: toRows(ready.data),
      waiting: toRows(waiting.data),
      problems: toRows(problems.data),
      closedWithoutDisposition: withoutDisposition.count ?? 0
    },
    error: null
  };
}
