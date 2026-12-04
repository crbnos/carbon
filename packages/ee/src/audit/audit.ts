// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import {
  auditConfig,
  getAuditableTableNames
} from "@carbon/database/audit.config";
import type {
  AuditLogArchive,
  AuditLogEntry,
  AuditLogFilters,
  AuditLogResponse,
  CreateAuditLogEntry
} from "@carbon/database/audit.types";
import { classify } from "@carbon/database/database-error";
import {
  createEventSystemSubscription,
  deleteEventSystemSubscriptionsByName
} from "@carbon/database/event";
import { CONTROLLED_ENVIRONMENT } from "@carbon/env";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireEntitlement } from "../entitlements.server";

// Type for Supabase client with our custom RPC functions
type AuditRpcClient = {
  rpc(
    fn: "create_audit_log_table",
    params: { p_company_id: string }
  ): Promise<{ data: null; error: any }>;
  rpc(
    fn: "drop_audit_log_table",
    params: { p_company_id: string }
  ): Promise<{ data: null; error: any }>;
  rpc(
    fn: "insert_audit_log_batch",
    params: { p_company_id: string; p_entries: CreateAuditLogEntry[] }
  ): Promise<{ data: number | null; error: any }>;
  rpc(
    fn: "get_entity_audit_log",
    params: {
      p_company_id: string;
      p_entity_type: string;
      p_entity_id: string;
      p_limit?: number;
      p_offset?: number;
      p_record_id?: string | null;
    }
  ): Promise<{ data: AuditLogEntry[] | null; error: any }>;
  rpc(
    fn: "get_audit_log",
    params: {
      p_company_id: string;
      p_entity_type?: string | null;
      p_actor_id?: string | null;
      p_operation?: string | null;
      p_start_date?: string | null;
      p_end_date?: string | null;
      p_search?: string | null;
      p_limit?: number;
      p_offset?: number;
    }
  ): Promise<{ data: AuditLogEntry[] | null; error: any }>;
  rpc(
    fn: "get_audit_log_count",
    params: {
      p_company_id: string;
      p_entity_type?: string | null;
      p_actor_id?: string | null;
      p_operation?: string | null;
      p_start_date?: string | null;
      p_end_date?: string | null;
      p_search?: string | null;
    }
  ): Promise<{ data: number | null; error: any }>;
  rpc(
    fn: "get_audit_logs_for_archive",
    params: { p_company_id: string; p_before_date: string }
  ): Promise<{ data: AuditLogEntry[] | null; error: any }>;
  rpc(
    fn: "delete_old_audit_logs",
    params: { p_company_id: string; p_cutoff_date: string }
  ): Promise<{ data: number | null; error: any }>;
};

/**
 * Whether an audit-diff key should be hidden from consumers (top-level
 * column or any nested suffix). Mirrors the writer-side filter so legacy
 * rows written before the writer enforced `skipFields` still get scrubbed
 * at read time.
 */
function isSkippedAuditKey(key: string): boolean {
  const skip = auditConfig.skipFields as readonly string[];
  for (let i = 0; i < skip.length; i++) {
    const s = skip[i]!;
    if (key === s || key.endsWith(`.${s}`)) return true;
  }
  return false;
}

/**
 * Strip globally-skipped diff keys from each entry. Keeps the entry itself
 * even when every change was filtered — the entry header (timestamp, actor,
 * operation) is still meaningful history; only the noisy column rows
 * (e.g. `embedding` vectors) get suppressed from the diff payload.
 */
function sanitizeAuditEntries(entries: AuditLogEntry[]): AuditLogEntry[] {
  const out: AuditLogEntry[] = [];
  for (const entry of entries) {
    if (!entry.diff) {
      out.push(entry);
      continue;
    }
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry.diff)) {
      if (isSkippedAuditKey(key)) continue;
      next[key] = value;
    }
    out.push({ ...entry, diff: next as AuditLogEntry["diff"] });
  }
  return out;
}

/**
 * Get audit log entries for a specific entity.
 * Queries by entityType (semantic grouping) so that child table changes
 * (e.g., customerPayment, customerShipping) roll up into the parent entity view.
 */
export async function getEntityAuditLog(
  client: SupabaseClient,
  companyId: string,
  entityType: string,
  entityId: string,
  options?: { limit?: number; offset?: number; recordId?: string }
): Promise<AuditLogEntry[]> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;

  const { data, error } = await (client as unknown as AuditRpcClient).rpc(
    "get_entity_audit_log",
    {
      p_company_id: companyId,
      p_entity_type: entityType,
      p_entity_id: entityId,
      p_limit: limit,
      p_offset: offset,
      p_record_id: options?.recordId ?? null
    }
  );

  if (error) {
    throw new Error(`Failed to fetch audit log: ${error.message}`);
  }

  return sanitizeAuditEntries(data ?? []);
}

/**
 * Get audit log entries with filters (for global audit log view)
 */
export async function getGlobalAuditLog(
  client: SupabaseClient,
  companyId: string,
  filters?: AuditLogFilters
): Promise<AuditLogResponse> {
  const limit = filters?.limit ?? 50;
  const offset = filters?.offset ?? 0;

  // Get data
  const { data, error } = await (client as unknown as AuditRpcClient).rpc(
    "get_audit_log",
    {
      p_company_id: companyId,
      p_entity_type: filters?.entityType ?? null,
      p_actor_id: filters?.actorId ?? null,
      p_operation: filters?.operation ?? null,
      p_start_date: filters?.startDate ?? null,
      p_end_date: filters?.endDate ?? null,
      p_search: filters?.search ?? null,
      p_limit: limit,
      p_offset: offset
    }
  );

  if (error) {
    throw new Error(`Failed to fetch audit log: ${error.message}`);
  }

  // Get count
  const { data: count, error: countError } = await (
    client as unknown as AuditRpcClient
  ).rpc("get_audit_log_count", {
    p_company_id: companyId,
    p_entity_type: filters?.entityType ?? null,
    p_actor_id: filters?.actorId ?? null,
    p_operation: filters?.operation ?? null,
    p_start_date: filters?.startDate ?? null,
    p_end_date: filters?.endDate ?? null,
    p_search: filters?.search ?? null
  });

  if (countError) {
    throw new Error(`Failed to fetch audit log count: ${countError.message}`);
  }

  return {
    data: sanitizeAuditEntries(data ?? []),
    count: count ?? 0
  };
}

// A failure that says nothing was committed: a serialization failure, a
// deadlock, a lock timeout, no connection, a schema cache reloading.
function notWritten(error: unknown): boolean {
  const kind = classify(error)?.kind;
  return kind === "contention" || kind === "unavailable";
}

/**
 * Inserts audit log entries a service function writes itself. Tried three
 * times while the error says nothing was written, then throws.
 */
export async function insertAuditLogEntries(
  client: SupabaseClient,
  companyId: string,
  entries: CreateAuditLogEntry[]
): Promise<number> {
  if (entries.length === 0) return 0;

  for (let attempt = 1; ; attempt++) {
    const { data, error } = await (client as unknown as AuditRpcClient).rpc(
      "insert_audit_log_batch",
      {
        p_company_id: companyId,
        p_entries: entries
      }
    );
    if (!error) return data ?? 0;
    if (attempt === 3 || !notWritten(error)) {
      throw new Error(`Failed to insert audit log entries: ${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 200));
  }
}

/**
 * Enable audit logging for a company
 * Creates the per-company audit log table and event subscriptions
 */
export async function enableAuditLog(
  client: SupabaseClient,
  companyId: string
): Promise<void> {
  // The commercial LOCK. Enabling audit logging is a Business feature, so the
  // entitlement check lives here inside `@carbon/ee` (not a strippable open
  // route). CONTROLLED_ENVIRONMENT (ITAR/CUI) audit is mandatory and
  // non-disableable — it must never be blocked by entitlement, so the gate is
  // skipped there (a controlled deployment is Enterprise edition and would pass
  // `companyHasFeature` anyway; this is belt-and-suspenders).
  if (!CONTROLLED_ENVIRONMENT) {
    await requireEntitlement(
      client as unknown as SupabaseClient<Database>,
      companyId,
      "AUDIT_LOG"
    );
  }

  // Create the per-company audit log table
  const { error: createError } = await (
    client as unknown as AuditRpcClient
  ).rpc("create_audit_log_table", {
    p_company_id: companyId
  });

  if (createError) {
    throw new Error(`Failed to create audit log table: ${createError.message}`);
  }

  // Update company flag
  const { error: updateError } = await client
    .from("company")
    .update({ auditLogEnabled: true })
    .eq("id", companyId);

  if (updateError) {
    throw new Error(`Failed to enable audit log: ${updateError.message}`);
  }

  // Create AUDIT subscriptions for all auditable tables
  for (const table of getAuditableTableNames()) {
    await createEventSystemSubscription(client, {
      name: `audit-${table}`,
      table,
      companyId,
      operations: ["INSERT", "UPDATE", "DELETE"],
      type: "AUDIT",
      config: {},
      filter: {},
      active: true
    });
  }
}

/**
 * Disable audit logging for a company
 * Removes event subscriptions but keeps existing audit logs
 */
export async function disableAuditLog(
  client: SupabaseClient,
  companyId: string
): Promise<void> {
  // Update company flag
  const { error: updateError } = await client
    .from("company")
    .update({ auditLogEnabled: false })
    .eq("id", companyId);

  if (updateError) {
    throw new Error(`Failed to disable audit log: ${updateError.message}`);
  }

  // Delete AUDIT subscriptions for all auditable tables
  for (const table of getAuditableTableNames()) {
    await deleteEventSystemSubscriptionsByName(
      client,
      companyId,
      `audit-${table}`
    );
  }

  // Note: We don't drop the table - keep the data for compliance
}

/**
 * Check if audit logging is enabled for a company
 */
export async function isAuditLogEnabled(
  client: SupabaseClient,
  companyId: string
): Promise<boolean> {
  const { data, error } = await client
    .from("company")
    .select("auditLogEnabled")
    .eq("id", companyId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to check audit log status: ${error.message}`);
  }

  return (
    (data as { auditLogEnabled: boolean } | null)?.auditLogEnabled ?? false
  );
}

/**
 * Get list of archived audit log periods for a company
 */
export async function getAuditLogArchives(
  client: SupabaseClient,
  companyId: string
): Promise<AuditLogArchive[]> {
  const { data, error } = await client
    .from("auditLogArchive")
    .select("*")
    .eq("companyId", companyId)
    .order("endDate", { ascending: false });

  if (error) {
    throw new Error(`Failed to fetch audit log archives: ${error.message}`);
  }

  return data as AuditLogArchive[];
}

/**
 * Get a signed URL for downloading an archived audit log
 */
export async function getArchiveDownloadUrl(
  client: SupabaseClient,
  archiveId: string,
  companyId: string
): Promise<string> {
  // First get the archive record to get the path. The id comes from the
  // caller and `client` is the service role, so scope it to the caller's
  // company — otherwise any archive id signs another tenant's audit log.
  const { data: archive, error: fetchError } = await client
    .from("auditLogArchive")
    .select("archivePath, companyId")
    .eq("id", archiveId)
    .eq("companyId", companyId)
    .single();

  if (fetchError || !archive) {
    throw new Error(`Archive not found: ${fetchError?.message}`);
  }

  const { archivePath } = archive as { archivePath: string };

  // Generate a signed URL (1 hour expiry). Archives live in the company's
  // own private bucket (bucket id = companyId).
  const { data, error } = await client.storage
    .from(companyId)
    .createSignedUrl(archivePath, 3600);

  if (error || !data?.signedUrl) {
    throw new Error(`Failed to generate download URL: ${error?.message}`);
  }

  return data.signedUrl;
}

/**
 * Get audit logs for archival
 */
export async function getAuditLogsForArchive(
  client: SupabaseClient,
  companyId: string,
  cutoffDate: Date
): Promise<AuditLogEntry[]> {
  const { data, error } = await (client as unknown as AuditRpcClient).rpc(
    "get_audit_logs_for_archive",
    {
      p_company_id: companyId,
      p_before_date: cutoffDate.toISOString()
    }
  );

  if (error) {
    throw new Error(`Failed to get audit logs for archive: ${error.message}`);
  }

  return data ?? [];
}

/**
 * Delete audit log entries older than a certain date
 * Used by the archive task after successful export
 */
export async function deleteOldAuditLogs(
  client: SupabaseClient,
  companyId: string,
  cutoffDate: Date
): Promise<number> {
  const { data, error } = await (client as unknown as AuditRpcClient).rpc(
    "delete_old_audit_logs",
    {
      p_company_id: companyId,
      p_cutoff_date: cutoffDate.toISOString()
    }
  );

  if (error) {
    throw new Error(`Failed to delete old audit logs: ${error.message}`);
  }

  return data ?? 0;
}

/**
 * Record an archive in the tracking table
 */
export async function recordAuditLogArchive(
  client: SupabaseClient,
  archive: Omit<AuditLogArchive, "id" | "createdAt">
): Promise<void> {
  const { error } = await client.from("auditLogArchive").insert(archive);

  if (error) {
    throw new Error(`Failed to record audit log archive: ${error.message}`);
  }
}

/**
 * Sync audit subscriptions for a company.
 * Ensures subscriptions exist for all auditable tables defined in the config.
 * This handles the case where new tables are added to the config after a
 * company has already enabled audit logging.
 */
export async function syncAuditSubscriptions(
  client: SupabaseClient,
  companyId: string
): Promise<void> {
  const allTables = getAuditableTableNames();

  // Get existing AUDIT subscriptions for this company
  const { data: existing, error: fetchError } = await client
    .from("eventSystemSubscription" as any)
    .select("name")
    .eq("companyId", companyId)
    .eq("handlerType", "AUDIT");

  if (fetchError) {
    // Table might not exist, silently return
    return;
  }

  const existingNames = new Set(
    ((existing as { name: string }[] | null) ?? []).map((s) => s.name)
  );

  // Create subscriptions for any tables that don't have one yet
  for (const table of allTables) {
    const subName = `audit-${table}`;
    if (!existingNames.has(subName)) {
      await createEventSystemSubscription(client, {
        name: subName,
        table,
        companyId,
        operations: ["INSERT", "UPDATE", "DELETE"],
        type: "AUDIT",
        config: {},
        filter: {},
        active: true
      });
    }
  }
}
