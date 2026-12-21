// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

/**
 * The NC loop: Carbon sends each new non-conformance to a Mount NC template,
 * reads Mount's status and outcome back, and completes the NC in Carbon when
 * Mount closes it with an outcome Carbon can carry out on its own.
 *
 * Who owns what: Carbon owns the facts (parts, quantity, units, job,
 * companies) for as long as the NC is open, and Mount owns the outcome
 * (status, closure disposition, closing comment). Title, description, type,
 * severity and deadline are sent once.
 */

/** `externalIntegrationMapping.entityType` of an NC's link to its Mount issue. */
export const MOUNT_NC_ENTITY_TYPE = "nonConformance";

/** What a Mount status means to Carbon. Mount's own stage cannot say it alone. */
export const MOUNT_NC_STATUS_MATCHES = ["open", "closed", "rejected"] as const;
export type MountNcStatusMatch = (typeof MOUNT_NC_STATUS_MATCHES)[number];

/**
 * What Carbon does with a closure disposition value. The first three complete
 * the NC without a person; `person` lists it under "Ready to complete".
 */
export const MOUNT_NC_DISPOSITION_ACTIONS = [
  "useAsIs",
  "rework",
  "scrapSerial",
  "person"
] as const;
export type MountNcDispositionAction =
  (typeof MOUNT_NC_DISPOSITION_ACTIONS)[number];

export const MOUNT_NC_PRIORITIES = [
  "Low",
  "Medium",
  "High",
  "Critical"
] as const;
export type MountNcPriority = (typeof MOUNT_NC_PRIORITIES)[number];

/** Default wait between a close in Mount and the completion in Carbon. */
export const MOUNT_NC_DEFAULT_COMPLETE_AFTER_MINUTES = 60;

/** Carbon-owned field ids on the Mount NC template, as setup matched them. */
export const MountNcFieldsSchema = z.object({
  severity: z.string().nullable(),
  parts: z.string().nullable(),
  customer: z.string().nullable(),
  supplier: z.string().nullable(),
  quantity: z.string().nullable(),
  serials: z.string().nullable(),
  closureDisposition: z.string().nullable(),
  closingComment: z.string().nullable()
});
export type MountNcFields = z.infer<typeof MountNcFieldsSchema>;

/**
 * The matches setup stored under `metadata.nc` on the Mount integration.
 * A company without it has the NC loop off, whatever the switch says.
 */
export const MountNcConfigSchema = z.object({
  version: z.literal(1),
  definitionId: z.string(),
  definitionTitle: z.string().nullish(),
  configuredAt: z.string(),
  types: z.object({
    production: z.string().nullable(),
    customer: z.string().nullable()
  }),
  statuses: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      match: z.enum(MOUNT_NC_STATUS_MATCHES),
      isDefault: z.boolean().default(false)
    })
  ),
  fields: MountNcFieldsSchema,
  severity: z.object({
    Low: z.string().nullable(),
    Medium: z.string().nullable(),
    High: z.string().nullable(),
    Critical: z.string().nullable()
  }),
  dispositions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      action: z.enum(MOUNT_NC_DISPOSITION_ACTIONS)
    })
  ),
  partDefinitionId: z.string().nullable(),
  customerTypeId: z.string().nullable(),
  supplierTypeId: z.string().nullable(),
  productionOrder: z
    .object({ definitionId: z.string(), fieldId: z.string() })
    .nullable(),
  warnings: z.array(z.string()).default([])
});
export type MountNcConfig = z.infer<typeof MountNcConfigSchema>;

/**
 * Whether the NC loop runs for a company. The switch alone is not enough:
 * without stored matches there is nothing to send to. A company that never
 * saw the switch has no value and stays off.
 */
export function readMountNcConfig(metadata: unknown): {
  enabled: boolean;
  config: MountNcConfig | null;
} {
  if (!metadata || typeof metadata !== "object") {
    return { enabled: false, config: null };
  }
  const record = metadata as Record<string, unknown>;
  const parsed = MountNcConfigSchema.safeParse(record.nc);
  const config = parsed.success ? parsed.data : null;
  return { enabled: record.ncSync === true && config !== null, config };
}

/**
 * What the NC loop has done so far, for the Non-conformances tab: since when
 * it sends NCs, and when it last read Mount.
 */
export function readMountNcActivity(metadata: unknown): {
  sendingSince: string | null;
  readAt: string | null;
  runError: MountNcRunError | null;
} {
  const record = (metadata ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  const error = (record.ncRunError ?? {}) as Record<string, unknown>;
  const message = text(error.message);
  const at = text(error.at);
  return {
    sendingSince: text(record.ncStartedAt),
    readAt: text(record.ncReadAt),
    runError: message && at ? { message, at } : null
  };
}

/** Why the last NC run failed after its retries, until a run goes through. */
export type MountNcRunError = { message: string; at: string };

/**
 * Why the Send NCs to Mount switch may not turn on, or null when it may: the
 * loop needs the matches Set up NCs stores. Turning it off is always allowed.
 */
export function mountNcSwitchRefusal(
  metadata: unknown,
  turnOn: boolean
): string | null {
  if (!turnOn || readMountNcConfig(metadata).config) return null;
  return "Run Set up NCs on the Non-conformances tab before you turn on Send NCs to Mount";
}

/**
 * What the minute sweep does with each Mount install: run the loop where it
 * is on, and forget when it went on where it is off, so turning it on again
 * sends only the NCs raised from then.
 */
export function planMountNcSweep(
  rows: { companyId: string; active: boolean; metadata: unknown }[]
): { run: string[]; forgetStart: string[] } {
  const run: string[] = [];
  const forgetStart: string[] = [];
  for (const row of rows) {
    if (row.active && readMountNcConfig(row.metadata).enabled) {
      run.push(row.companyId);
    } else if (
      row.metadata &&
      typeof row.metadata === "object" &&
      "ncStartedAt" in row.metadata
    ) {
      forgetStart.push(row.companyId);
    }
  }
  return { run, forgetStart };
}

/**
 * The wait setting, clamped: a stored value that is missing, empty, negative
 * or not a number falls back to the default rather than completing at once.
 */
export function readCompleteAfterMinutes(metadata: unknown): number {
  const raw =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).ncCompleteAfterMinutes
      : undefined;
  // A cleared field is "", which Number() reads as 0: an instant completion.
  const value =
    typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return MOUNT_NC_DEFAULT_COMPLETE_AFTER_MINUTES;
  }
  return Math.min(value, 7 * 24 * 60);
}

/** Why an NC closed in Mount waits for a person in Carbon. */
export const MOUNT_NC_READY_CAUSES = [
  "noDisposition",
  "unmatchedDisposition",
  "person",
  "refused"
] as const;
export type MountNcReadyCause = (typeof MOUNT_NC_READY_CAUSES)[number];

/** Something about the NC a person should look at; Carbon changed nothing. */
export const MOUNT_NC_FLAGS = [
  "rejected",
  "reopenedAfterComplete",
  "dispositionChanged",
  "deleted"
] as const;
export type MountNcFlag = (typeof MOUNT_NC_FLAGS)[number];

export const MountNcMountStateSchema = z.object({
  id: z.string().nullish(),
  statusId: z.string().nullish(),
  statusTitle: z.string().nullish(),
  match: z.enum(MOUNT_NC_STATUS_MATCHES).nullish(),
  dispositionId: z.string().nullish(),
  dispositionTitle: z.string().nullish(),
  closingComment: z.string().nullish(),
  completedAt: z.string().nullish(),
  completedById: z.string().nullish(),
  completedByName: z.string().nullish(),
  updatedAt: z.string().nullish()
});
export type MountNcMountState = z.infer<typeof MountNcMountStateSchema>;

export const MountNcCompletionSchema = z.object({
  state: z.enum(["waiting", "ready", "completed"]),
  cause: z.enum(MOUNT_NC_READY_CAUSES).nullish(),
  reason: z.string().nullish(),
  dueAt: z.string().nullish(),
  /** Who completed it: Carbon on Mount's close, or a person in Carbon. */
  by: z.enum(["mount", "person"]).nullish(),
  dispositionId: z.string().nullish(),
  at: z.string()
});
export type MountNcCompletion = z.infer<typeof MountNcCompletionSchema>;

export const MountNcProblemSchema = z.object({
  reason: z.string(),
  firstAt: z.string(),
  at: z.string(),
  attempts: z.number().default(1),
  retryAt: z.string().nullish(),
  /** A refusal by Mount, or retries ran out: it waits for Retry. */
  final: z.boolean().default(false)
});
export type MountNcProblem = z.infer<typeof MountNcProblemSchema>;

/**
 * What Carbon knows about one NC's Mount issue, kept on the NC's mapping row
 * (`metadata`). It lives there and not on `nonConformance`, so that reading
 * Mount never looks like a change made in Carbon.
 */
export const MountNcLinkSchema = z.object({
  /** A hash of each owned field as last sent, by Mount field id. */
  sent: z.record(z.string(), z.string()).nullish(),
  sentAt: z.string().nullish(),
  mount: MountNcMountStateSchema.nullish(),
  readAt: z.string().nullish(),
  completion: MountNcCompletionSchema.nullish(),
  flag: z
    .object({
      kind: z.enum(MOUNT_NC_FLAGS),
      at: z.string(),
      detail: z.string().nullish()
    })
    .nullish(),
  problem: MountNcProblemSchema.nullish(),
  /** Sent, but something about it is missing in Mount (a job link, an ambiguous company). */
  warning: z.string().nullish()
});
export type MountNcLink = z.infer<typeof MountNcLinkSchema>;

export function parseMountNcLink(metadata: unknown): MountNcLink {
  const parsed = MountNcLinkSchema.safeParse(metadata ?? {});
  return parsed.success ? parsed.data : {};
}

/** A Mount NC as the list endpoint returns it; custom fields keyed by field id. */
export const MountIssueSchema = z
  .object({
    id: z.string(),
    identifier: z.string().nullish(),
    title: z.string().nullish(),
    definitionId: z.string().nullish(),
    typeId: z.string().nullish(),
    statusId: z.string().nullish(),
    completedAt: z.string().nullish(),
    completedById: z.string().nullish(),
    updatedAt: z.string().nullish()
  })
  .passthrough();
export type MountIssue = z.infer<typeof MountIssueSchema>;

export const MountIssueFieldSchema = z
  .object({
    id: z.string(),
    definitionId: z.string(),
    title: z.string(),
    valueType: z.string(),
    enabled: z.boolean().nullish(),
    helpText: z.string().nullish(),
    enumDefinitionId: z.string().nullish(),
    selectorOptions: z
      .object({
        type: z.string().nullish(),
        definitionId: z.string().nullish()
      })
      .passthrough()
      .nullish()
  })
  .passthrough();
export type MountIssueField = z.infer<typeof MountIssueFieldSchema>;

export const MountIssueStatusSchema = z.object({
  id: z.string(),
  title: z.string(),
  definitionId: z.string().nullish(),
  systemStatus: z.string().nullish(),
  isDefault: z.boolean().nullish(),
  sort: z.number().nullish()
});
export type MountIssueStatus = z.infer<typeof MountIssueStatusSchema>;

export const MountIssueTypeSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    definitions: z.array(z.object({ id: z.string() })).nullish()
  })
  .passthrough();
export type MountIssueType = z.infer<typeof MountIssueTypeSchema>;

export const MountEnumValueSchema = z.object({
  id: z.string(),
  title: z.string(),
  definitionId: z.string().nullish(),
  description: z.string().nullish(),
  sort: z.number().nullish()
});
export type MountEnumValue = z.infer<typeof MountEnumValueSchema>;

export const MountEnumDefinitionSchema = z.object({
  id: z.string(),
  title: z.string()
});

export const MountIssueDefinitionSchema = z.object({
  id: z.string(),
  title: z.string(),
  slug: z.string().nullish()
});

export const MountObjectFieldSchema = z
  .object({
    id: z.string(),
    definitionId: z.string(),
    title: z.string(),
    valueType: z.string(),
    selectorOptions: z
      .object({
        type: z.string().nullish(),
        definitionId: z.string().nullish()
      })
      .passthrough()
      .nullish()
  })
  .passthrough();
export type MountObjectField = z.infer<typeof MountObjectFieldSchema>;

export const MountMemberSchema = z
  .object({ id: z.string(), name: z.string().nullish() })
  .passthrough();
