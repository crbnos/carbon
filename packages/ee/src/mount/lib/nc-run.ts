// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { ERP_URL } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMappingService } from "../../accounting/core/external-mapping";
import { patchIntegrationState } from "../../integrations/secrets";
import { getMountClient, MOUNT_ISSUE_PAGE_SIZE } from "./client";
import { MOUNT_INTEGRATION_ID } from "./constants";
import {
  MissingIdentifierError,
  mapCustomerToMountCompany,
  mapItemToMountObject,
  mapSupplierToMountCompany
} from "./mappers";
import {
  buildCreateBody,
  buildOwnedFields,
  decideMountNcUpdate,
  findCarbonsMountNc,
  hashOwnedFields,
  mountNcUpdateWaits,
  toCarbonNcForMount
} from "./nc-payload";
import {
  addMinutes,
  carbonDispositionFor,
  dispositionAction,
  decideMountNcRead,
  isDue,
  nextMountNcProblem,
  readMountState
} from "./nc-read";
import {
  createMountNcSource,
  type LoadedNc,
  type MountNcSource,
  type NcLinkRow
} from "./nc-source";
import {
  type MountIssue,
  type MountNcConfig,
  type MountNcLink,
  type MountNcRunError,
  readCompleteAfterMinutes,
  readMountNcConfig
} from "./nc-types";
import { pushCompanyToMount, pushItemToMount } from "./push";
import { getMountIntegration } from "./service";
import { MountApiError, MountNotFoundError } from "./types";

const logger = getLogger("ee", "mount-nc");

/** NCs sent per run: a run every minute keeps up with any shop floor. */
const MOUNT_NC_SEND_BATCH = 20;
/** Open sent NCs checked for changed Carbon facts per read. */
const MOUNT_NC_UPDATE_BATCH = 100;
/** Completions per run: each is a Mount read and its own job step. */
const MOUNT_NC_COMPLETE_BATCH = 50;
const MOUNT_NC_READ_PAGES = 20;
const MOUNT_NC_READ_EVERY_MINUTES = 5;
/** Changes are read from a little before the last one seen, so a clock skew loses nothing. */
const READ_OVERLAP_MINUTES = 2;

/** A message to the people on one NC, sent by the job. */
export type MountNcNotification = {
  ncId: string;
  recipients: string[];
  title: string;
  body: string;
};

/** An NC Mount closed whose wait is over, for the completion posting. */
export type MountNcDueCompletion = {
  ncId: string;
  readableId: string;
  disposition: "Use As Is" | "Rework" | "Scrap";
  serialOnly: boolean;
  dispositionId: string | null;
  dispositionTitle: string | null;
  closingComment: string | null;
};

type RunContext = {
  serviceRole: SupabaseClient<Database>;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  now: string;
};

type LoadedState = {
  config: MountNcConfig;
  metadata: Record<string, unknown>;
  completeAfterMinutes: number;
  /** NCs raised before this are never sent: turning the loop on sends no history. */
  sendFrom: string;
};

/** Mount holds this NC's number on an NC Carbon did not create. */
class MountNcNumberTakenError extends Error {}

/** The company's NC loop settings, or null when it is off. */
export async function loadMountNcState(
  serviceRole: SupabaseClient<Database>,
  companyId: string
): Promise<LoadedState | null> {
  const integration = await getMountIntegration(serviceRole, companyId);
  if (integration.error) throw integration.error;
  const row = integration.data?.[0];
  if (!row?.active) return null;
  const metadata = (row.metadata ?? {}) as Record<string, unknown>;
  const { enabled, config } = readMountNcConfig(metadata);
  if (!enabled || !config) return null;

  // NCs are sent from when the switch went on, not from the setup, which may
  // have run long before. The first run after it notices; reaching back two
  // minutes covers the NCs raised between the switch and that run. The sweep
  // forgets it while the switch is off (`planMountNcSweep`).
  let sendFrom =
    typeof metadata.ncStartedAt === "string" ? metadata.ncStartedAt : null;
  if (!sendFrom) {
    sendFrom = addMinutes(datetime.timestamp(), -2);
    await patchIntegrationState(serviceRole, companyId, MOUNT_INTEGRATION_ID, {
      metadata: { ncStartedAt: sendFrom }
    });
  }
  return {
    config,
    metadata,
    completeAfterMinutes: readCompleteAfterMinutes(metadata),
    sendFrom
  };
}

/**
 * Turn Send NCs to Mount on or off. The switch saves on its own, outside the
 * settings form, so a form opened earlier cannot turn it back.
 */
export async function updateMountNcSync(
  serviceRole: SupabaseClient<Database>,
  {
    companyId,
    enabled,
    userId
  }: { companyId: string; enabled: boolean; userId: string }
) {
  // A run that failed before the switch moved is no longer news.
  await patchIntegrationState(serviceRole, companyId, MOUNT_INTEGRATION_ID, {
    metadata: { ncSync: enabled },
    removeMetadata: ["ncRunError"],
    updatedBy: userId
  });
}

/**
 * Forget when the loop went on, for a company whose switch is now off, and
 * the last run's failure with it: nothing runs while it is off.
 */
export async function forgetMountNcStart(
  serviceRole: SupabaseClient<Database>,
  companyId: string
) {
  await patchIntegrationState(serviceRole, companyId, MOUNT_INTEGRATION_ID, {
    removeMetadata: ["ncStartedAt", "ncRunError"]
  });
}

/**
 * Record why an NC run failed after its retries, or clear it with null after
 * a run that went through. The Non-conformances tab shows it: a run that
 * fails as a whole (Mount unreachable, credentials refused, the template
 * gone) otherwise leaves only a "Last read" that stops moving.
 */
export async function recordMountNcRunError(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  error: MountNcRunError | null
) {
  await patchIntegrationState(
    serviceRole,
    companyId,
    MOUNT_INTEGRATION_ID,
    error
      ? { metadata: { ncRunError: error } }
      : { removeMetadata: ["ncRunError"] }
  );
}

/** Whether this run reads Mount: every few minutes, or when asked. */
export function isMountNcReadDue(
  metadata: Record<string, unknown>,
  now: string
): boolean {
  const last = typeof metadata.ncReadAt === "string" ? metadata.ncReadAt : null;
  if (!last) return true;
  // A few seconds early is still this read: runs start on the minute and
  // drift.
  return isDue(
    addMinutes(last, MOUNT_NC_READ_EVERY_MINUTES),
    addMinutes(now, 0.25)
  );
}

/**
 * Send the NCs that are not in Mount yet. Each NC is created with Carbon's
 * number; a repeat that finds the number taken adopts that NC when it links
 * back to this one, so a create whose answer was lost is never sent twice.
 */
export async function sendNewMountNcs(ctx: RunContext, state: LoadedState) {
  const source = createMountNcSource(ctx.db, ctx.companyId);
  const ids = await source.listUnsent(
    state.sendFrom,
    ctx.now,
    MOUNT_NC_SEND_BATCH
  );
  let sent = 0;
  let failed = 0;
  for (const ncId of ids) {
    const ok = await sendOne(ctx, state.config, source, ncId);
    if (ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

async function sendOne(
  ctx: RunContext,
  config: MountNcConfig,
  source: MountNcSource,
  ncId: string
): Promise<boolean> {
  const api = getMountClient();
  const existing = await source.getLink(ncId);
  try {
    const nc = await source.loadNc(ncId);
    if (!nc || nc.status === "Closed") return true;
    const linked = await resolveLinkedRecords(ctx, config, source, nc);
    const carbonUrl = issueUrl(nc.id);
    const forMount = toCarbonNcForMount(nc, linked, carbonUrl);
    const body = buildCreateBody(forMount, config);

    let issue: MountIssue;
    try {
      issue = await api.createIssue(ctx.companyId, config.definitionId, body);
    } catch (error) {
      if (!(error instanceof MountApiError && error.status === 409))
        throw error;
      const found = await api.findIssuesByIdentifier(
        ctx.companyId,
        config.definitionId,
        nc.readableId
      );
      if (found.length === 0) throw error;
      const ours = findCarbonsMountNc(found, carbonUrl);
      if (!ours) {
        throw new MountNcNumberTakenError(
          `Mount already has an NC numbered ${nc.readableId} that Carbon did not create. Give that one another number in Mount, then retry.`
        );
      }
      issue = ours;
    }

    const warnings = [...linked.warnings];
    try {
      await linkJobs(ctx, config, source, nc, issue.id);
    } catch (error) {
      logger.warning("Failed to add an NC to its production order in Mount", {
        companyId: ctx.companyId,
        ncId,
        error
      });
      warnings.push(`The job is not linked in Mount: ${messageOf(error)}`);
    }

    const link: MountNcLink = {
      sent: hashOwnedFields(buildOwnedFields(forMount, config)),
      sentAt: ctx.now,
      mount: readMountState(issue, config),
      readAt: ctx.now,
      warning: warnings.length > 0 ? warnings.join(" ") : null
    };
    await source.writeLink(ncId, issue.id, link, ctx.now);
    return true;
  } catch (error) {
    logger.error("Failed to send an NC to Mount", {
      companyId: ctx.companyId,
      ncId,
      error
    });
    await source.writeLink(
      ncId,
      null,
      {
        ...existing?.link,
        problem: nextMountNcProblem(existing?.link.problem, error, ctx.now, {
          permanent:
            error instanceof MissingIdentifierError ||
            error instanceof MountNcNumberTakenError
        })
      },
      ctx.now
    );
    return false;
  }
}

/**
 * Read every NC Mount changed since the last read, and act on its status.
 * Then send the Carbon facts of open NCs that changed in Carbon.
 */
export async function readMountNcs(ctx: RunContext, state: LoadedState) {
  const api = getMountClient();
  const { config } = state;
  const source = createMountNcSource(ctx.db, ctx.companyId);
  const cursor =
    typeof state.metadata.ncReadCursor === "string"
      ? state.metadata.ncReadCursor
      : addMinutes(state.sendFrom, -1);
  const since = addMinutes(cursor, -READ_OVERLAP_MINUTES);

  const issues: MountIssue[] = [];
  for (let page = 0; page < MOUNT_NC_READ_PAGES; page++) {
    const batch = await api.listIssues(ctx.companyId, config.definitionId, {
      filter: `updatedAt gt ${since}`,
      skip: page * MOUNT_ISSUE_PAGE_SIZE,
      top: MOUNT_ISSUE_PAGE_SIZE
    });
    issues.push(...batch);
    if (batch.length < MOUNT_ISSUE_PAGE_SIZE) break;
  }

  const notifications: MountNcNotification[] = [];
  const links = await source.getLinksByExternalIds(
    issues.map((issue) => issue.id)
  );
  for (const issue of issues) {
    const row = links.get(issue.id);
    if (!row) continue;
    await applyRead(ctx, state, source, row, issue, notifications);
  }

  const latest = issues.reduce<string>((max, issue) => {
    if (!issue.updatedAt) return max;
    return Date.parse(issue.updatedAt) > Date.parse(max)
      ? new Date(Date.parse(issue.updatedAt)).toISOString()
      : max;
  }, cursor);
  await patchIntegrationState(
    ctx.serviceRole,
    ctx.companyId,
    MOUNT_INTEGRATION_ID,
    {
      metadata: { ncReadCursor: latest, ncReadAt: ctx.now }
    }
  );

  const updated = await updateOpenMountNcs(ctx, config, source, notifications);
  return { read: issues.length, updated, notifications };
}

async function applyRead(
  ctx: RunContext,
  state: LoadedState,
  source: MountNcSource,
  row: NcLinkRow,
  issue: MountIssue,
  notifications: MountNcNotification[]
): Promise<void> {
  const mount = readMountState(issue, state.config);
  const previous = row.link.mount;
  if (mount.completedById) {
    mount.completedByName =
      previous?.completedById === mount.completedById
        ? (previous.completedByName ?? null)
        : await getMountClient()
            .findMemberName(ctx.companyId, mount.completedById)
            .catch((error) => {
              // The name is shown only; the close is read without it.
              logger.warning("Failed to read who closed an NC in Mount", {
                companyId: ctx.companyId,
                ncId: row.ncId,
                error
              });
              return null;
            });
  }
  const { link, effects } = decideMountNcRead({
    link: row.link,
    mount,
    config: state.config,
    carbonStatus: row.status,
    readableId: row.readableId,
    now: ctx.now,
    completeAfterMinutes: state.completeAfterMinutes
  });
  for (const effect of effects) {
    if (effect.type === "startInCarbon") {
      await source.startInCarbon(row.ncId, ctx.now);
    } else {
      notifications.push({
        ncId: row.ncId,
        recipients: recipientsOf(row),
        title: effect.title,
        body: effect.body
      });
    }
  }
  await source.writeLink(row.ncId, issue.id, link, ctx.now);
}

/**
 * Keep the Carbon facts of open NCs current in Mount: parts, quantity, units
 * and companies. Only the fields that changed in Carbon since the last send
 * are sent (`decideMountNcUpdate`).
 */
async function updateOpenMountNcs(
  ctx: RunContext,
  config: MountNcConfig,
  source: MountNcSource,
  notifications: MountNcNotification[]
): Promise<number> {
  const api = getMountClient();
  const rows = await source.listOpenLinked(MOUNT_NC_UPDATE_BATCH);
  const unchanged: string[] = [];
  let updated = 0;
  for (const row of rows) {
    if (
      !row.externalId ||
      row.link.flag?.kind === "deleted" ||
      mountNcUpdateWaits(row.link.problem, ctx.now)
    ) {
      unchanged.push(row.ncId);
      continue;
    }
    try {
      const nc = await source.loadNc(row.ncId);
      if (!nc) continue;
      const linked = await resolveLinkedRecords(ctx, config, source, nc);
      const decision = decideMountNcUpdate({
        owned: buildOwnedFields(
          toCarbonNcForMount(nc, linked, issueUrl(nc.id)),
          config
        ),
        sent: row.link.sent,
        leftOff: linked.leftOff,
        problem: row.link.problem,
        now: ctx.now
      });
      if (!decision.send) {
        unchanged.push(row.ncId);
        continue;
      }
      const sending = Object.keys(decision.patch).length > 0;
      if (sending) {
        await api.updateIssue(
          ctx.companyId,
          config.definitionId,
          row.externalId,
          decision.patch
        );
      }
      await source.writeLink(
        row.ncId,
        row.externalId,
        {
          ...row.link,
          sent: decision.sent,
          sentAt: sending ? ctx.now : row.link.sentAt,
          problem: null,
          warning:
            linked.warnings.length > 0
              ? linked.warnings.join(" ")
              : row.link.warning
        },
        ctx.now
      );
      updated++;
    } catch (error) {
      if (error instanceof MountNotFoundError) {
        await source.writeLink(
          row.ncId,
          row.externalId,
          { ...row.link, flag: { kind: "deleted", at: ctx.now } },
          ctx.now
        );
        notifications.push({
          ncId: row.ncId,
          recipients: recipientsOf(row),
          title: `${row.readableId} was deleted in Mount`,
          body: "Carbon keeps the NC and its last results, and stops sending it."
        });
        continue;
      }
      logger.error("Failed to update an NC in Mount", {
        companyId: ctx.companyId,
        ncId: row.ncId,
        error
      });
      await source.writeLink(
        row.ncId,
        row.externalId,
        {
          ...row.link,
          problem: nextMountNcProblem(row.link.problem, error, ctx.now)
        },
        ctx.now
      );
    }
  }
  await source.touchLinks(unchanged, ctx.now);
  return updated;
}

/**
 * NCs whose wait is over, read once more from Mount just before: a close
 * undone since the last read is dropped. NCs a person completed in Carbon
 * meanwhile are recorded as completed by a person.
 */
export async function prepareDueMountNcCompletions(
  ctx: RunContext,
  state: LoadedState
) {
  const api = getMountClient();
  const { config } = state;
  const source = createMountNcSource(ctx.db, ctx.companyId);
  const notifications: MountNcNotification[] = [];

  for (const row of await source.listSettledInCarbon()) {
    await source.writeLink(
      row.ncId,
      row.externalId,
      {
        ...row.link,
        completion: {
          state: "completed",
          by: "person",
          ...(row.link.completion?.cause
            ? { cause: row.link.completion.cause }
            : {}),
          dispositionId: row.link.completion?.dispositionId ?? null,
          at: ctx.now
        }
      },
      ctx.now
    );
  }

  const due: MountNcDueCompletion[] = [];
  for (const row of await source.listDue(ctx.now, MOUNT_NC_COMPLETE_BATCH)) {
    if (!row.externalId) continue;
    const [issue] = await api.listIssues(ctx.companyId, config.definitionId, {
      filter: `id eq ${row.externalId}`,
      top: 1
    });
    if (!issue) {
      await source.writeLink(
        row.ncId,
        row.externalId,
        {
          ...row.link,
          completion: null,
          flag: { kind: "deleted", at: ctx.now }
        },
        ctx.now
      );
      notifications.push({
        ncId: row.ncId,
        recipients: recipientsOf(row),
        title: `${row.readableId} was deleted in Mount`,
        body: "Mount closed it, then it was deleted there before Carbon completed it. Carbon changed nothing; complete it in Carbon."
      });
      continue;
    }
    await applyRead(ctx, state, source, row, issue, notifications);
    const fresh = await source.getLink(row.ncId);
    const completion = fresh?.link.completion;
    if (completion?.state !== "waiting" || !isDue(completion.dueAt, ctx.now))
      continue;
    const action = dispositionAction(config, completion.dispositionId);
    const carbon = action ? carbonDispositionFor(action) : null;
    if (!carbon) continue;
    due.push({
      ncId: row.ncId,
      readableId: row.readableId,
      disposition: carbon.disposition,
      serialOnly: carbon.serialOnly,
      dispositionId: completion.dispositionId ?? null,
      dispositionTitle: fresh?.link.mount?.dispositionTitle ?? null,
      closingComment: fresh?.link.mount?.closingComment ?? null
    });
  }
  return { due, notifications };
}

/**
 * Record the outcome of a completion and say who to tell. A refusal by
 * Carbon's own rules lists the NC under "Ready to complete" with the reason.
 * An NC a person completed just before (`closedNow` false) is recorded as
 * theirs, and nobody is told Carbon completed it.
 */
export async function recordMountNcCompletion(
  ctx: RunContext,
  due: MountNcDueCompletion,
  outcome:
    | { ok: true; closedNow: boolean; warning: string | null }
    | { ok: false; reason: string }
): Promise<MountNcNotification | null> {
  const source = createMountNcSource(ctx.db, ctx.companyId);
  const row = await source.getLink(due.ncId);
  if (!row) return null;
  const comment = due.closingComment
    ? `\nClosing comment: ${due.closingComment}`
    : "";
  if (outcome.ok) {
    await source.writeLink(
      due.ncId,
      row.externalId,
      {
        ...row.link,
        completion: {
          state: "completed",
          by: outcome.closedNow ? "mount" : "person",
          dispositionId: due.dispositionId,
          at: ctx.now
        }
      },
      ctx.now
    );
    if (!outcome.closedNow) return null;
    return {
      ncId: due.ncId,
      recipients: recipientsOf(row),
      title: `${due.readableId} completed from Mount`,
      body: `Mount closed it with ${due.dispositionTitle ?? due.disposition}. Carbon set ${due.disposition} on every part and completed it.${outcome.warning ? ` ${outcome.warning}` : ""}${comment}`
    };
  }
  const reason = `Carbon could not complete it: ${outcome.reason}`;
  await source.writeLink(
    due.ncId,
    row.externalId,
    {
      ...row.link,
      completion: {
        state: "ready",
        cause: "refused",
        reason,
        dispositionId: due.dispositionId,
        at: ctx.now
      }
    },
    ctx.now
  );
  return {
    ncId: due.ncId,
    recipients: recipientsOf(row),
    title: `${due.readableId} is ready to complete`,
    body: `Closed in Mount with ${due.dispositionTitle ?? due.disposition}. ${reason}${comment}`
  };
}

/**
 * Clear the problems of NCs a person asked to retry, so the next run sends
 * them. With no ids, every NC that waits for a person is retried. Written
 * before the run is asked for: a run already going skips that request, and
 * the next one finds the problem cleared.
 */
export async function retryMountNcs(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  ncIds: string[] | null,
  now: string
) {
  const cleared = await createMountNcSource(db, companyId).clearProblems(
    ncIds,
    now
  );
  return cleared.length;
}

/**
 * "Send and read NCs now": retry every NC that waits for a person and make
 * the next run read Mount, whether or not the run asked for now starts.
 */
export async function requestMountNcSync({
  serviceRole,
  db,
  companyId,
  now
}: {
  serviceRole: SupabaseClient<Database>;
  db: Kysely<KyselyDatabase>;
  companyId: string;
  now: string;
}) {
  const retried = await retryMountNcs(db, companyId, null, now);
  await patchIntegrationState(serviceRole, companyId, MOUNT_INTEGRATION_ID, {
    removeMetadata: ["ncReadAt"]
  });
  return retried;
}

/**
 * Create in Mount the parts and companies an NC names, when they are not
 * there yet: an NC never waits for a nightly run. A part or company with two
 * possible matches is left off the NC, named in its warning, and its field
 * is listed in `leftOff`, so an update never overwrites it.
 */
async function resolveLinkedRecords(
  ctx: RunContext,
  config: MountNcConfig,
  source: MountNcSource,
  nc: LoadedNc
) {
  const api = getMountClient();
  const mappings = createMappingService(ctx.db, ctx.companyId);
  const warnings: string[] = [];
  const leftOff = new Set<string>();
  const partIds: string[] = [];
  const customerIds: string[] = [];
  const supplierIds: string[] = [];

  if (config.fields.parts && config.partDefinitionId) {
    for (const item of nc.items) {
      const known = await source.getExternalId("item", item.itemId);
      if (known) {
        partIds.push(known);
        continue;
      }
      const outcome = await pushItemToMount(
        mappings,
        api,
        ctx.companyId,
        item.itemId,
        mapItemToMountObject(item, config.partDefinitionId)
      );
      if (outcome.status === "ambiguous") {
        warnings.push(
          `Part ${outcome.identifier} has ${outcome.matches} matches in Mount and was left off.`
        );
        leftOff.add(config.fields.parts);
      } else {
        partIds.push(outcome.externalId);
      }
    }
  }

  const { customer: customerField, supplier: supplierField } = config.fields;
  const companies = [
    ...(customerField
      ? nc.customers.map((company) => ({
          company,
          entityType: "customer" as const,
          into: customerIds,
          fieldId: customerField
        }))
      : []),
    ...(supplierField
      ? nc.suppliers.map((company) => ({
          company,
          entityType: "supplier" as const,
          into: supplierIds,
          fieldId: supplierField
        }))
      : [])
  ];
  for (const { company, entityType, into, fieldId } of companies) {
    const known = await source.getExternalId(entityType, company.id);
    if (known) {
      into.push(known);
      continue;
    }
    const input =
      entityType === "customer"
        ? mapCustomerToMountCompany(company, config.customerTypeId)
        : mapSupplierToMountCompany(company, config.supplierTypeId);
    const outcome = await pushCompanyToMount(
      mappings,
      api,
      ctx.companyId,
      entityType,
      company.id,
      input
    );
    if (outcome.status === "ambiguous") {
      warnings.push(
        `${company.name} has ${outcome.matches} matches in Mount and was left off.`
      );
      leftOff.add(fieldId);
    } else {
      into.push(outcome.externalId);
    }
  }

  return {
    partIds,
    customerIds,
    supplierIds,
    warnings,
    leftOff: [...leftOff]
  };
}

/**
 * Add the NC to the list of each of its jobs' production orders, creating
 * the order in Mount when it is not there. Mount takes the link only from the
 * order's side, and a PATCH replaces the list, so the list is read first.
 */
async function linkJobs(
  ctx: RunContext,
  config: MountNcConfig,
  source: MountNcSource,
  nc: LoadedNc,
  mountIssueId: string
) {
  const { productionOrder } = config;
  if (!productionOrder || nc.jobs.length === 0) return;
  const api = getMountClient();
  const mappings = createMappingService(ctx.db, ctx.companyId);

  for (const job of nc.jobs) {
    let orderId = await source.getExternalId("job", job.jobId);
    if (!orderId) {
      const found = await api.findObjectsByIdentifier(
        ctx.companyId,
        productionOrder.definitionId,
        job.readableId
      );
      if (found.length > 1) {
        throw new Error(
          `job ${job.readableId} has ${found.length} production orders in Mount`
        );
      }
      orderId =
        found[0]?.id ??
        (
          await api.createObject(ctx.companyId, {
            identifier: job.readableId,
            title:
              [
                job.itemReadableId,
                job.itemName,
                job.quantity ? `× ${job.quantity}` : null
              ]
                .filter(Boolean)
                .join(" ") || job.readableId,
            definitionId: productionOrder.definitionId
          })
        ).id;
      await mappings.link("job", job.jobId, MOUNT_INTEGRATION_ID, orderId, {
        lastSyncedAt: ctx.now
      });
    }
    const order = await api.findObjectById(
      ctx.companyId,
      productionOrder.definitionId,
      orderId
    );
    const listed = idsOf(order?.[productionOrder.fieldId]);
    if (listed.includes(mountIssueId)) continue;
    await api.updateObjectFields(
      ctx.companyId,
      productionOrder.definitionId,
      orderId,
      {
        [productionOrder.fieldId]: [...listed, mountIssueId]
      }
    );
  }
}

function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    if (
      entry &&
      typeof entry === "object" &&
      typeof (entry as { id?: unknown }).id === "string"
    ) {
      return [(entry as { id: string }).id];
    }
    return [];
  });
}

function recipientsOf(
  row: Pick<NcLinkRow, "assignee" | "createdBy">
): string[] {
  return [
    ...new Set(
      [row.assignee, row.createdBy].filter(
        (id): id is string => Boolean(id) && id !== "system"
      )
    )
  ];
}

function issueUrl(ncId: string): string {
  return `${ERP_URL.replace(/\/$/, "")}/x/issue/${ncId}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
