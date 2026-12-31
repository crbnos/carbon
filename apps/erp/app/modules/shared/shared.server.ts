// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import {
  anyOf,
  ITEM_PAGES,
  type PageGate,
  Permissions
} from "@carbon/database/access";
import { Result } from "@carbon/database/postgrest";
import { StripeConnect } from "@carbon/ee";
import {
  type SyncedEntityType,
  syncedEntities,
  syncedEntityParentId
} from "@carbon/ee/issue-sync";
import { linkExistingIssue, linkNewIssue } from "@carbon/ee/issue-sync.server";
import {
  getJiraClient,
  getJiraIssueFromExternalId,
  type TiptapDocument,
  tiptapToAdf,
  unlinkActionFromJiraIssue
} from "@carbon/ee/jira.server";
import {
  getLinearClient,
  getLinearIssueFromExternalId,
  unlinkActionFromLinearIssue
} from "@carbon/ee/linear.server";
import {
  createIssueSlackThread,
  getCarbonEmployeeFromSlackId,
  getSlackWorkspace
} from "@carbon/ee/slack.server";
import { ERP_URL } from "@carbon/env";
import {
  InternalError,
  isServiceError,
  NotFoundError,
  RuleError,
  UnavailableError,
  ValidationError
} from "@carbon/errors";
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import {
  enrollImplementation,
  getImplementationHub
} from "@carbon/onboarding/server";
import {
  createConnectAccountLink,
  getOrCreateConnectAccount,
  isPlatformAccountRequiredError,
  isStaleConnectAccountError
} from "@carbon/stripe/connect.server";
import { datetime } from "@carbon/utils/datetime";
import { z } from "zod";
import { storageTypesGate } from "~/modules/inventory/inventory.models";
import { nonConformancePriority } from "~/modules/quality/quality.models";
import { insertIssue } from "~/modules/quality/quality.service";
import * as salesService from "~/modules/sales/sales.service";
import {
  importQuotes,
  isQuoteImportTable
} from "~/modules/sales/sales.service";
import { path } from "~/utils/path";
import {
  type CreatableLookup,
  creatableLookups,
  importMasterDataBatchValidator,
  importPermissions,
  importSchemas,
  assignableTables,
  noteFields,
  noteTables
} from "./shared.models";
import * as service from "./shared.service";
import { invokeCreate } from "./shared.service";
import type { MethodRowsAdded } from "./types";

const logger = getLogger("erp", "shared");
// ── Operations ──────────────────────────────────────────────────────────────
/**
 * Assign a record to a person, and tell them.
 *
 * @remarks
 * Sets `assignee` on the row of `table` with `id`, as the caller: row-level
 * security decides what they may change, and a row they cannot change is
 * `notFound`. An empty `assignee` unassigns it.
 * When someone is assigned and the table has an assignment notification,
 * they are notified: a job operation's names its job, make method and parent
 * material, and an issue task's names its issue. A failed notification comes
 * back as an error after the assignment is saved.
 *
 * @param table - The record's table, e.g. `job` or `jobOperation`.
 * @param id - The record's id.
 * @param assignee - The user id of the person to assign; empty to unassign.
 *
 * @mcp
 */
export const assignRecord = defineServiceFn({
  input: z.object({
    table: z.enum(assignableTables),
    id: z.string().min(1),
    assignee: z.string()
  }),
  permission: "employee",

  async run(ctx, { table, id, assignee }) {
    const client = ctx.asCaller.supabase;
    const assigned = await service.assign(client, {
      table,
      id,
      companyId: ctx.company.id,
      assignee
    });
    if (assigned.error) {
      return new InternalError({
        message: "Failed to assign",
        cause: assigned.error
      });
    }
    if (!assigned.data?.length) {
      return new NotFoundError({ message: "No record was found to assign" });
    }

    const event = assignee ? service.assignmentEvent(table) : null;
    if (!event) return { id };

    let documentId: string | null | undefined = id;
    if (table === "jobOperation") {
      const operation = await client
        .from("jobOperation")
        .select("*, job(id, assignee), jobMakeMethod(id, parentMaterialId)")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .single();
      const jobId = operation.data?.job?.id;
      const makeMethodId = operation.data?.jobMakeMethod?.id;
      const materialId = operation.data?.jobMakeMethod?.parentMaterialId;
      documentId = `${jobId}:${id}:${makeMethodId}:${materialId ?? ""}`;
    }
    if (
      table === "nonConformanceActionTask" ||
      table === "nonConformanceApprovalTask"
    ) {
      const task = await client
        .from(table)
        .select("nonConformanceId")
        .eq("id", id)
        .eq("companyId", ctx.company.id)
        .single();
      documentId = task.data?.nonConformanceId;
    }
    if (!documentId) return { id };

    const notified = await Result.tryPromise({
      try: () =>
        trigger("notify", {
          companyId: ctx.company.id,
          documentId,
          event,
          recipient: { type: "user", userId: assignee },
          from: ctx.auditUserId
        }),
      catch: (cause) =>
        new InternalError({ message: "Failed to notify user", cause })
    });
    if (notified.isErr()) return notified.error;
    return { id };
  }
});

/**
 * Set a record's internal, external or general notes.
 *
 * @remarks
 * Replaces one notes field of the record of `table` with `id`, as the caller:
 * row-level security decides what they may change, and a row they cannot
 * change is `notFound`. The tables and fields are the notes a person edits in
 * the app: internal and external notes on sales and purchasing documents and
 * their lines, internal notes on purchase invoices and receipts, and notes on
 * jobs, items, fixed assets, picking lists and stock transfers.
 *
 * @param table - The record's table, e.g. `salesOrder` or `purchaseOrderLine`.
 * @param id - The record's id.
 * @param field - `internalNotes` or `externalNotes`, or `notes` on a job,
 *   item, fixed asset, picking list or stock transfer.
 * @param text - The notes as Markdown: headings, **bold**, _italic_, lists,
 *   links, quotes and code. Empty text clears them. `externalNotes` go on what
 *   the customer or supplier receives (purchase order, RFQ, supplier quote
 *   page, quote, sales order, invoice, packing slip): keep internal notes out.
 *
 * @mcp
 */
export const setNotes = defineServiceFn({
  input: z.object({
    table: z.enum(noteTables),
    id: z.string().min(1),
    field: z.enum(["internalNotes", "externalNotes", "notes"]),
    text: z.string()
  }),
  permission: "employee",

  async run(ctx, { table, id, field, text }) {
    const fields: readonly string[] = noteFields[table];
    if (!fields.includes(field)) {
      return new ValidationError({
        message: `${table} has no ${field}; it takes ${fields.join(" or ")}`
      });
    }
    const updated = await service.setRecordNotes(ctx.asCaller.supabase, {
      table,
      id,
      field,
      text,
      companyId: ctx.company.id,
      userId: ctx.auditUserId
    });
    if (updated.error) {
      return new InternalError({
        message: "Failed to save the notes",
        cause: updated.error
      });
    }
    if (!updated.data?.length) {
      return new NotFoundError({ message: "No record was found to update" });
    }
    return { id };
  }
});

type ImportTable = keyof typeof importPermissions;

const importTables = Object.keys(importPermissions) as [
  ImportTable,
  ...ImportTable[]
];

// Tables whose page moved: their import also admits the page that keeps
// writing them (`alsoWrittenBy`), as their screen does. Checked in `run`.
const importAnyOf: Partial<Record<ImportTable, readonly PageGate[]>> = {
  storageType: storageTypesGate("Edit"),
  itemPostingGroup: Permissions.some(
    Permissions.Parts.ItemGroups.Edit,
    Permissions.Accounting.DefaultAccounts.Edit
  )
};

// Edit on the table's page; an import that posts stock needs it too, as the
// single-record adjustment does.
const importRules = Object.fromEntries(
  importTables.map((table) => [
    table,
    importAnyOf[table] ? "employee" : { [importPermissions[table]]: "Edit" }
  ])
) as Record<ImportTable, PageGate | "employee">;

/**
 * Import a CSV file into a table.
 *
 * @remarks
 * The file is already in the company's storage at `filePath`.
 * `columnMappings` names, for each of the table's fields, the CSV column that
 * fills it; the table's required fields must be mapped. `enumMappings` maps
 * CSV values onto a field's allowed values (field → CSV value → value). Needs
 * Edit on the table's page (`importPermissions`), or on a page that keeps
 * writing a moved table (`importAnyOf`).
 * Quotes go through the sales importer, so each gets its opportunity,
 * payment, shipment and share link as one made in the app does; every other
 * table goes through the `import-csv` posting. Returns how many rows were
 * inserted and updated, and the rows that failed or were skipped, with why.
 */
export const importCsvFile = defineServiceFn({
  input: z.object({
    table: z.enum(importTables),
    filePath: z.string().min(1),
    columnMappings: z.record(z.string(), z.string()),
    enumMappings: z
      .record(z.string(), z.record(z.string(), z.string()))
      .optional()
  }),
  permission: { by: "table", rules: importRules },

  async run(ctx, { table, filePath, enumMappings, ...input }) {
    const anyOf = importAnyOf[table];
    const lacking = anyOf ? ctx.lacks(anyOf) : null;
    if (lacking) return lacking;
    const mapped = importSchemas[table].safeParse(input.columnMappings);
    if (!mapped.success) {
      return new ValidationError({ message: z.prettifyError(mapped.error) });
    }
    const columnMappings = mapped.data as Record<string, string>;

    const imported = isQuoteImportTable(table)
      ? await importQuotes(ctx.asSystem.supabase, {
          db: ctx.asSystem.pg,
          table,
          filePath,
          columnMappings,
          enumMappings,
          companyId: ctx.company.id,
          companyGroupId: ctx.company.groupId,
          userId: ctx.auditUserId
        })
      : await service.importCsv(ctx, {
          table,
          filePath,
          columnMappings,
          enumMappings
        });
    if (imported.error) {
      return new InternalError({
        message: imported.error.message,
        cause: imported.error
      });
    }

    type RowIssue = {
      row: number;
      reason: string;
      values: Record<string, string>;
    };
    const summary = (imported.data ?? {}) as {
      inserted?: number;
      updated?: number;
      errors?: RowIssue[];
      skipped?: RowIssue[];
      added?: MethodRowsAdded | null;
      warnings?: string[];
    };
    return {
      inserted: summary.inserted ?? 0,
      updated: summary.updated ?? 0,
      errors: summary.errors ?? [],
      skipped: summary.skipped ?? [],
      // Method imports only: inserted and updated count parts there.
      added: summary.added ?? null,
      // Method imports only: parts written under a release-control warning.
      warnings: summary.warnings ?? []
    };
  }
});

// Creating a lookup is gated by the page that owns it. Exhaustive: a new
// lookup without a permission fails typecheck.
const lookupRules: Record<CreatableLookup, PageGate> = {
  supplierType: Permissions.Purchasing.Types.Create,
  customerType: Permissions.Sales.Types.Create,
  customerStatus: Permissions.Sales.Statuses.Create
};
/**
 * Create name-only lookup values for a CSV import: supplier types, customer
 * types, customer statuses.
 *
 * @remarks
 * Needs Create on the page that owns the lookup. A name that already
 * exists is matched case-insensitively and returned instead of created, and
 * case variants within the batch become one value. `results` answers every
 * name, in order: the value's id and name, or an error.
 */
export const createImportLookups = defineServiceFn({
  input: z.object({
    lookup: z.enum(creatableLookups),
    names: z.array(z.string().trim().min(1)).min(1).max(100)
  }),
  permission: { by: "lookup", rules: lookupRules },

  async run(ctx, { lookup, names }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;

    // All three tables share the same name-only shape, unique on
    // (name, companyId): one read, one bulk insert.
    const existing = await client
      .from(lookup)
      .select("id, name")
      .eq("companyId", companyId);
    if (existing.error) {
      return new InternalError({
        message: "Failed to read the values",
        cause: existing.error
      });
    }

    const rowByName = new Map(
      existing.data.map((row) => [service.normalizeLookupName(row.name), row])
    );
    const missing = [
      ...new Map(
        names
          .filter((name) => !rowByName.has(service.normalizeLookupName(name)))
          .map((name) => [service.normalizeLookupName(name), name])
      ).values()
    ];

    if (missing.length > 0) {
      const inserted = await client
        .from(lookup)
        .insert(
          missing.map((name) => ({
            name,
            companyId,
            createdBy: ctx.auditUserId
          }))
        )
        .select("id, name");
      if (inserted.error) {
        return new InternalError({
          message: "Failed to create the values",
          cause: inserted.error
        });
      }
      for (const row of inserted.data) {
        rowByName.set(service.normalizeLookupName(row.name), row);
      }
    }

    return {
      results: names.map((name) => {
        const row = rowByName.get(service.normalizeLookupName(name));
        return row
          ? { id: row.id, name: row.name }
          : { name, error: "Could not create value" };
      })
    };
  }
});

/**
 * Enroll the company in the Implementation Hub, and tell its admins.
 *
 * @remarks
 * Self-serve: anyone who can update company settings may enroll their own
 * company. A company that is already enrolled is left as it is (`enrolled`
 * is false). Every active Admin employee with an email is sent "Your
 * Implementation Hub is ready"; a failed email is logged and never fails the
 * enrollment.
 *
 * @mcp
 */
export const enrollImplementationHub = defineServiceFn({
  input: z.object({}),
  permission: Permissions.Settings.Company.Edit,

  async run(ctx) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;

    // A double submit or a stale tab: it is enrolled already.
    const existing = await getImplementationHub(serviceRole, companyId);
    if (existing.data) return { enrolled: false };

    const enrolled = await enrollImplementation(serviceRole, {
      companyId,
      userId: ctx.auditUserId,
      tier: "self_serve"
    });
    if (enrolled.error) {
      return new InternalError({
        message: "Failed to enroll company",
        cause: enrolled.error
      });
    }

    await service.notifyImplementationHubAdmins(ctx);
    return { enrolled: true };
  }
});
/**
 * Open an issue from Slack's Create Issue form, with its Slack thread.
 *
 * @remarks
 * For the Slack integration's signed requests only: the company is the one
 * the Slack workspace is connected to. The Slack user is matched to a Carbon
 * user by email, and the issue is created as them at their default location
 * (the company's first location when they have none). Its action tasks are
 * created, and a thread for it is posted in the integration's channel; a
 * failure of either is logged and does not fail the issue.
 */
export const createIssueFromSlack = defineServiceFn({
  input: z.object({
    slackUserId: z.string().min(1),
    title: z.string(),
    description: z.string(),
    nonConformanceTypeId: z.string(),
    nonConformanceWorkflowId: z.string().optional(),
    priority: z.enum(nonConformancePriority)
  }),
  permission: "system",

  async run(ctx, input) {
    const serviceRole = ctx.asSystem.supabase;
    const companyId = ctx.company.id;

    // The workspace's Slack connection holds the token and the channel picked
    // at install; `companyIntegration.slack` is only the installed flag.
    const connection = await Result.tryPromise({
      try: () => getSlackWorkspace(serviceRole, companyId),
      catch: (cause) =>
        new InternalError({
          message: "Failed to read the Slack connection",
          cause
        })
    });
    if (connection.isErr()) return connection.error;
    const workspace = connection.value;
    if (workspace === null) {
      return new NotFoundError({
        message: "Slack integration not found for this workspace."
      });
    }

    // The configured channel, not the one the form was opened from.
    const channelId = workspace.channelId;
    if (!channelId) {
      return new RuleError({
        message: "No channel configured for Slack integration"
      });
    }
    const slackToken = workspace.token;

    const employee = await getCarbonEmployeeFromSlackId(
      serviceRole,
      slackToken,
      input.slackUserId,
      companyId
    );
    if (employee.error || !employee.data) {
      return new InternalError({
        message: "Failed to get employee",
        cause: employee.error
      });
    }
    const userId = employee.data.id;

    const created = await insertIssue(serviceRole, {
      companyId,
      createdBy: userId,
      description: input.description,
      locationId: employee.data.locationId || "",
      name: input.title,
      nonConformanceTypeId: input.nonConformanceTypeId,
      nonConformanceWorkflowId: input.nonConformanceWorkflowId,
      openDate: datetime.timestamp(),
      priority: input.priority,
      source: "Internal"
    });
    if (created.error || !created.data) {
      return new InternalError({
        message: "Failed to create issue",
        cause: created.error
      });
    }
    const issueId = created.data.id;

    const [thread, tasks] = await Promise.all([
      createIssueSlackThread(
        serviceRole,
        {
          carbonUrl: `${ERP_URL}${path.to.issue(issueId)}`,
          companyId,
          description: input.description,
          id: issueId,
          nonConformanceId: created.data.nonConformanceId,
          severity: input.priority,
          title: input.title,
          userId
        },
        { slackToken, slackUserId: input.slackUserId, channelId }
      ),
      invokeCreate(
        { db: ctx.asSystem.pg, companyId, userId },
        { type: "nonConformanceTasks", id: issueId }
      )
    ]);
    if (tasks.error) {
      logger.error("Error creating tasks", { error: tasks.error });
    }
    if (thread.error) {
      logger.error("Error creating thread", { error: thread.error });
    }

    return { issueId };
  }
});

/**
 * Start Stripe Connect onboarding: the URL of Stripe's onboarding page.
 *
 * @remarks
 * Uses the company's Connect account, or creates one for the caller's email.
 * When Stripe no longer recognises the stored account (deleted, or its
 * access revoked) a new one is created and used instead. The account is
 * recorded on the company's `stripe-connect` integration, active and marked
 * as onboarding started; without that record the callback cannot finish.
 * Stripe sends the browser back to `origin`'s callback. A Stripe account
 * that is not set up as a Connect platform comes back as `unavailable`, and so
 * does every call while the Stripe Connect integration is switched off.
 */
export const startStripeConnectOnboarding = defineServiceFn({
  input: z.object({ origin: z.url() }),
  permission: Permissions.Settings.Integrations.Edit,

  async run(ctx, { origin }) {
    if (!StripeConnect.active) {
      return new UnavailableError({
        message: "Stripe Connect isn't available on this platform."
      });
    }

    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    const returnUrl = `${origin}/api/integrations/stripe-connect/callback?status=success`;
    const refreshUrl = `${origin}/api/integrations/stripe-connect/callback?status=refresh`;

    const user = await ctx.asSystem.supabase
      .from("user")
      .select("email")
      .eq("id", ctx.auditUserId)
      .single();
    if (user.error || !user.data?.email) {
      return new InternalError({
        message: "Failed to read your email",
        cause: user.error
      });
    }
    const email = user.data.email;

    const onboarding = await Result.tryPromise({
      try: async () => {
        let stripeAccountId = await getOrCreateConnectAccount(
          client,
          companyId,
          email
        );

        let redirectUrl: string;
        const linked = await Result.tryPromise({
          try: () =>
            createConnectAccountLink(stripeAccountId, returnUrl, refreshUrl),
          catch: (error) => error
        });
        if (linked.isErr()) {
          if (!isStaleConnectAccountError(linked.error)) throw linked.error;
          logger.warning(
            "Stripe Connect account link failed against the stored account; creating a new account",
            { companyId, stripeAccountId, error: linked.error }
          );
          stripeAccountId = await getOrCreateConnectAccount(
            client,
            companyId,
            email,
            { forceNew: true }
          );
          redirectUrl = await createConnectAccountLink(
            stripeAccountId,
            returnUrl,
            refreshUrl
          );
        } else {
          redirectUrl = linked.value;
        }

        const existing = await client
          .from("companyIntegration")
          .select("metadata")
          .eq("id", "stripe-connect")
          .eq("companyId", companyId)
          .maybeSingle();
        const saved = await client.from("companyIntegration").upsert({
          id: "stripe-connect",
          companyId,
          active: true,
          metadata: {
            ...(existing.data?.metadata as Record<string, unknown> | undefined),
            stripeAccountId,
            onboardingStarted: true
          }
        });
        if (saved.error) {
          // Without the account id the callback fails with "No Stripe Connect
          // account found", after onboarding against an unrecorded account.
          return new InternalError({
            message: `Failed to save Stripe Connect account id: ${saved.error.message}`,
            cause: saved.error
          });
        }

        return { redirectUrl };
      },
      catch: (error) => error
    });
    if (onboarding.isErr()) {
      const { error } = onboarding;
      const message =
        (error instanceof Error && error.message) ||
        "Failed to initiate Stripe Connect onboarding";
      if (isPlatformAccountRequiredError(error)) {
        return new UnavailableError({
          message: message,
          cause: onboarding.error
        });
      }
      return new InternalError({ message: message, cause: onboarding.error });
    }
    return onboarding.value;
  }
});

const syncedEntityTypes = Object.keys(syncedEntities) as [
  SyncedEntityType,
  ...SyncedEntityType[]
];

// An issue's tasks are the Issues page's, a change notice's the Change
// Notices page's, a project element the Projects page's.
const actionTaskRule = {
  by: "entityType",
  rules: {
    nonConformanceActionTask: Permissions.Quality.Issues.Edit,
    changeOrderActionTask: Permissions.Parts.ChangeNotices.Edit,
    projectElement: Permissions.Projects.Projects.Edit
  }
} as const;

const actionTaskInput = {
  entityType: z.enum(syncedEntityTypes),
  actionId: z.string().min(1)
};

/**
 * Create a Jira issue for an action task or a project element, and link the
 * two.
 *
 * @remarks
 * The record's description becomes the issue's, else `description` (Tiptap
 * JSON or plain text). A change notice's task is refused once the notice's
 * workflow is locked, an element once its project is Closed. The Jira issue
 * gets a link back to the record in Carbon, and the record's fields are
 * pushed to it.
 */
export const createJiraIssue = defineServiceFn({
  input: z.object({
    ...actionTaskInput,
    projectKey: z.string().min(1),
    issueTypeId: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    assignee: z.string().optional()
  }),
  permission: actionTaskRule,

  async run(ctx, input) {
    const companyId = ctx.company.id;
    const { entityType, actionId } = input;
    const jira = getJiraClient();

    const task = await service.editableActionTask(ctx, entityType, actionId);
    if (isServiceError(task)) return task;

    let description: ReturnType<typeof tiptapToAdf> | undefined;
    if (task.notes && typeof task.notes === "object") {
      const converted = Result.try({
        try: () => tiptapToAdf(task.notes as TiptapDocument),
        catch: (error) => error
      });
      if (converted.isOk()) {
        description = converted.value;
      } else {
        logger.error("Failed to convert notes to ADF", {
          error: converted.error
        });
      }
    }
    if (!description && input.description) {
      const text = input.description;
      const parsed = Result.try({
        try: () => tiptapToAdf(JSON.parse(text)),
        catch: (error) => error
      });
      if (parsed.isOk()) {
        description = parsed.value;
      } else {
        description = {
          version: 1,
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: input.description }]
            }
          ]
        } as ReturnType<typeof tiptapToAdf>;
      }
    }

    const issue = await jira.createIssue(companyId, {
      projectKey: input.projectKey,
      issueTypeId: input.issueTypeId,
      summary: input.title,
      description,
      assigneeId: input.assignee || undefined
    });
    if (!issue)
      return new InternalError({ message: "Failed to create Jira issue" });

    const linked = await linkNewIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "jira",
      entityType,
      entityId: actionId,
      issueId: issue.id
    });
    if ("error" in linked) return new InternalError({ message: linked.error });

    await jira.createRemoteLink(
      companyId,
      issue.id,
      service.actionTaskUrl(entityType, task.parentId ?? "", actionId),
      `Linked Carbon Issue: ${task.parentReadableId ?? ""}`
    );
    await service.pushToIssue(companyId, entityType, actionId, true);
    return { issueId: issue.id };
  }
});

/**
 * Link an action task or a project element to an existing Jira issue.
 *
 * @remarks
 * The record takes the issue's fields first, except a description it
 * already has; then that description goes to the issue. An issue already
 * linked to another record is refused, as is a change notice's task once the
 * notice's workflow is locked and an element once its project is Closed.
 * The Jira issue gets a link back to Carbon.
 */
export const linkJiraIssue = defineServiceFn({
  input: z.object({ ...actionTaskInput, issueId: z.string().min(1) }),
  permission: actionTaskRule,

  async run(ctx, { entityType, actionId, issueId }) {
    const companyId = ctx.company.id;

    const task = await service.editableActionTask(ctx, entityType, actionId);
    if (isServiceError(task)) return task;

    const linked = await linkExistingIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "jira",
      entityType,
      entityId: actionId,
      issueId
    });
    if ("error" in linked) return new RuleError({ message: linked.error });

    const linkedIssueId = String(linked.issue.id);
    await getJiraClient().createRemoteLink(
      companyId,
      linkedIssueId,
      service.actionTaskUrl(entityType, task.parentId ?? "", actionId),
      `Linked Carbon Issue: ${task.parentReadableId ?? ""}`
    );
    await service.pushToIssue(companyId, entityType, actionId, false);
    return { issueId: linkedIssueId };
  }
});

/**
 * Unlink an action task or a project element from its Jira issue.
 *
 * @remarks
 * A change notice's task is refused once the notice's workflow is locked,
 * an element once its project is Closed. The link back to Carbon is then
 * removed from the Jira issue (best effort).
 */
export const unlinkJiraIssue = defineServiceFn({
  input: z.object(actionTaskInput),
  permission: actionTaskRule,

  async run(ctx, { entityType, actionId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    if (entityType !== "nonConformanceActionTask") {
      const task = await service.editableActionTask(ctx, entityType, actionId);
      if (isServiceError(task)) return task;
    }

    const mapping = await getJiraIssueFromExternalId(
      client,
      companyId,
      actionId,
      entityType
    );
    const unlinked = await unlinkActionFromJiraIssue(client, companyId, {
      entityType,
      actionId
    });
    if (unlinked.error) {
      return new InternalError({
        message: "Failed to unlink issue",
        cause: unlinked.error
      });
    }

    if (mapping) {
      const cleaned = await Result.tryPromise({
        try: async () => {
          const jira = getJiraClient();
          const remoteLinks = await jira.getRemoteLinks(companyId, mapping.id);
          const carbonLink = remoteLinks.find(
            (link) =>
              link.application?.name === "Carbon" ||
              link.globalId.startsWith("carbon-")
          );
          if (carbonLink) {
            await jira.deleteRemoteLink(
              companyId,
              mapping.id,
              carbonLink.globalId
            );
          }
        },
        catch: (error) => error
      });
      if (cleaned.isErr()) {
        logger.error("Failed to clean up Jira remote link", {
          error: cleaned.error
        });
      }
    }
    return { actionId };
  }
});

/**
 * Create a Linear issue for an action task or a project element, and link
 * the two.
 *
 * @remarks
 * A change notice's task is refused once the notice's workflow is locked,
 * an element once its project is Closed. The Linear issue gets an
 * attachment linking back to the record in Carbon, and the record's fields
 * are pushed to it.
 */
export const createLinearIssue = defineServiceFn({
  input: z.object({
    ...actionTaskInput,
    teamId: z.string(),
    title: z.string(),
    description: z.string().optional(),
    assignee: z.string().optional()
  }),
  permission: actionTaskRule,

  async run(ctx, input) {
    const companyId = ctx.company.id;
    const { entityType, actionId } = input;
    const linear = getLinearClient();

    const task = await service.editableActionTask(ctx, entityType, actionId);
    if (isServiceError(task)) return task;

    const issue = await linear.createIssue(companyId, {
      teamId: input.teamId,
      title: input.title,
      description: input.description || undefined,
      assigneeId: input.assignee || null
    });
    if (!issue)
      return new InternalError({ message: "Failed to create Linear issue" });

    const linked = await linkNewIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "linear",
      entityType,
      entityId: actionId,
      issueId: issue.id
    });
    if ("error" in linked) return new InternalError({ message: linked.error });

    await linear.createAttachmentLink(companyId, {
      issueId: issue.id,
      url: service.actionTaskUrl(entityType, task.parentId ?? "", actionId),
      title: `Linked Carbon Issue: ${task.parentReadableId ?? ""}`
    });
    await service.pushToIssue(companyId, entityType, actionId, true);
    return { issueId: issue.id };
  }
});

/**
 * Link an action task or a project element to an existing Linear issue.
 *
 * @remarks
 * The record takes the issue's fields first, except a description it
 * already has; then that description goes to the issue. An issue already
 * linked to another record is refused, as is a change notice's task once the
 * notice's workflow is locked and an element once its project is Closed.
 * The Linear issue gets an attachment linking back to Carbon.
 */
export const linkLinearIssue = defineServiceFn({
  input: z.object({ ...actionTaskInput, issueId: z.string().min(1) }),
  permission: actionTaskRule,

  async run(ctx, { entityType, actionId, issueId }) {
    const companyId = ctx.company.id;

    const task = await service.editableActionTask(ctx, entityType, actionId);
    if (isServiceError(task)) return task;

    const linked = await linkExistingIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "linear",
      entityType,
      entityId: actionId,
      issueId
    });
    if ("error" in linked) return new RuleError({ message: linked.error });

    const linkedIssueId = String(linked.issue.id);
    await getLinearClient().createAttachmentLink(companyId, {
      issueId: linkedIssueId,
      url: service.actionTaskUrl(entityType, task.parentId ?? "", actionId),
      title: `Linked Carbon Issue: ${task.parentReadableId ?? ""}`
    });
    await service.pushToIssue(companyId, entityType, actionId, false);
    return { issueId: linkedIssueId };
  }
});

/**
 * Unlink an action task or a project element from its Linear issue.
 *
 * @remarks
 * A change notice's task is refused once the notice's workflow is locked,
 * an element once its project is Closed. This record's link back to Carbon
 * is then removed from the Linear issue (best effort); the other records of
 * the same project keep theirs.
 */
export const unlinkLinearIssue = defineServiceFn({
  input: z.object(actionTaskInput),
  permission: actionTaskRule,

  async run(ctx, { entityType, actionId }) {
    const client = ctx.asCaller.supabase;
    const companyId = ctx.company.id;
    if (entityType !== "nonConformanceActionTask") {
      const task = await service.editableActionTask(ctx, entityType, actionId);
      if (isServiceError(task)) return task;
    }

    const mapping = await getLinearIssueFromExternalId(
      client,
      companyId,
      actionId,
      entityType
    );
    const unlinked = await unlinkActionFromLinearIssue(client, companyId, {
      entityType,
      actionId
    });
    if (unlinked.error) {
      return new InternalError({
        message: "Failed to unlink issue",
        cause: unlinked.error
      });
    }

    const cleaned = await Result.tryPromise({
      try: async () => {
        // Remove only this record's back-link: records of one project share a
        // URL prefix, so match the exact URL on this issue.
        const parentId = syncedEntityParentId(unlinked.data, entityType);
        if (parentId && mapping) {
          await getLinearClient().removeIssueLink(
            companyId,
            mapping.id,
            service.actionTaskUrl(entityType, parentId, actionId)
          );
        }
      },
      catch: (error) => error
    });
    if (cleaned.isErr()) {
      logger.error("Failed to clean up Linear attachment", {
        error: cleaned.error
      });
    }
    return { actionId };
  }
});
/**
 * Delete a saved table view.
 *
 * @remarks
 * Removes the view with `viewId`. Fails when no view with that id can be
 * deleted by the caller.
 *
 * @mcp destructive
 */
export const deleteSavedView = defineServiceFn({
  input: z.looseObject({ viewId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSavedView(ctx.asCaller.supabase, input.viewId)
    );
  }
});

/**
 * Get a stored image as a base64 data URL.
 *
 * @remarks
 * Reads the file at `path` from the company's private storage and answers
 * `data:<mime>;base64,...`. A HEIC or HEIF image comes back as JPEG. Answers
 * null when the file is missing, or when `path` is a demo-template image.
 *
 * @param path - The storage path. Its first segment is the owning company's
 *   id.
 *
 * @mcp read
 */
export const getBase64ImageFromSupabase = defineServiceFn({
  input: z.looseObject({ path: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getBase64ImageFromSupabase(
      ctx.asCaller.supabase,
      input.path
    );
  }
});

/** The gates of the screens that show the planning weeks. */
const planningScreens = Permissions.some(
  Permissions.Production.MaterialPlanning.View,
  Permissions.Production.DemandForecasts.View,
  Permissions.Purchasing.MaterialPlanning.View,
  ...anyOf(ITEM_PAGES, "View")
);

/**
 * List the weekly planning periods of a location.
 *
 * @remarks
 * The weeks the planning screens show, from the week of the location's today,
 * earliest first. A week runs Sunday to Saturday, or Monday to Sunday when the
 * company's planning weeks start on Monday (`settings_updatePlanningSettings`
 * `planningWeekStartDay`). It adds the weeks missing
 * from the calendar, as each planning screen does when it opens, so it is a
 * write. Pass the ids, in this order, as `periods` to
 * `production_getProductionPlanning`, `production_getProductionProjections`,
 * `purchasing_getPurchasingPlanning`, `items_getItemDemand` and
 * `items_getDemandForecastSources`. Needs View on a page whose screen shows
 * these weeks, as each planning screen does: Material Planning in Production
 * or Purchasing, Demand Forecasts, or an item page.
 *
 * @param locationId - The location whose today starts the first week.
 *
 * @mcp
 */
export const getPlanningPeriods = defineServiceFn({
  input: z.object({ locationId: z.string().min(1) }),
  // Each planning screen gates on its own page, so `run` admits a viewer of
  // any of them, exactly as their routes do.
  permission: "employee",
  async run(ctx, { locationId }) {
    const lacking = ctx.lacks(planningScreens);
    if (lacking) return lacking;
    const owned = await service.refuseUnlessOwned(ctx, "location", {
      id: locationId
    });
    if (owned) return owned;
    return service.getPlanningWeeks(
      ctx.asCaller.supabase,
      ctx.asSystem.pg,
      locationId,
      ctx.company.id
    );
  }
});

/**
 * List every country, sorted by name.
 *
 * @mcp read
 */
export const getCountries = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  // The same for everyone, and read by a user being onboarded.
  permission: "authenticated",
  async run(ctx) {
    return unwrap(ctx, await service.getCountries(ctx.asCaller.supabase));
  }
});

/**
 * List every ISO currency code with its name, sorted by name.
 *
 * @mcp read
 */
export const getCurrencyCodes = defineServiceFn({
  input: z.record(z.string(), z.unknown()),
  // The same for everyone, and read by a user being onboarded.
  permission: "authenticated",
  async run(ctx) {
    return unwrap(ctx, await service.getCurrencyCodes(ctx.asCaller.supabase));
  }
});

/**
 * Get an item's CAD model: its id, name, storage path, size and thumbnail path.
 *
 * @remarks
 * Answers `itemId`, `modelId`, `modelName`, `modelPath`, `modelSize` and
 * `thumbnailPath`. Every field but `itemId` is null when the item has no
 * model.
 *
 * @mcp read
 */
export const getModelByItemId = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getModelByItemId(ctx.asCaller.supabase, input.itemId);
  }
});

/**
 * List the active notes on a document, oldest first, with their authors.
 *
 * @remarks
 * Each note carries its text, `createdAt` and the author's id, full name and
 * avatar.
 *
 * @param documentId - The id of the record the notes are on.
 *
 * @mcp read
 */
export const getNotes = defineServiceFn({
  input: z.looseObject({ documentId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNotes(ctx.asCaller.supabase, input.documentId)
    );
  }
});

/**
 * List the company's tag names, sorted by name.
 *
 * @param table - Only tags for this table. Leave out for all tags.
 *
 * @mcp read
 */
export const getTagsList = defineServiceFn({
  input: z.looseObject({ table: z.string().nullable().optional() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getTagsList(
        ctx.asCaller.supabase,
        ctx.company.id,
        input.table
      )
    );
  }
});

/**
 * Add a note to a document.
 *
 * @remarks
 * Answers the new note.
 *
 * @param documentId - The id of the record to add the note to.
 * @param note - The note text.
 *
 * @mcp
 */
export const insertNote = defineServiceFn({
  input: z.looseObject({ note: z.string(), documentId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertNote(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Create a tag for a table.
 *
 * @remarks
 * Answers the new tag.
 *
 * @param table - The table the tag applies to.
 *
 * @mcp
 */
export const insertTag = defineServiceFn({
  input: z.looseObject({
    createdAt: z.string().optional(),
    name: z.string(),
    table: z.string()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.insertTag(
        ctx.asCaller.supabase,
        payload(ctx, input).forUpsert()
      )
    );
  }
});

/**
 * Get an external link by id.
 *
 * @mcp read
 */
export const getExternalLink = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getExternalLink(ctx.asCaller.supabase, input.id)
    );
  }
});

/**
 * List the company's customer portals.
 *
 * @remarks
 * `search` matches the customer's name.
 *
 * @mcp read
 */
export const getCustomerPortals = defineServiceFn({
  input: z.looseObject({
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getCustomerPortals(
        ctx.asCaller.supabase,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get a customer portal by id, with its customer's id and name.
 *
 * @mcp read
 */
export const getCustomerPortal = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await salesService.getCustomerPortal(
        ctx.asCaller.supabase,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Create or change a saved table view.
 *
 * @remarks
 * With `id`, changes that view. Without it, creates a view and puts it last
 * in the order. A view holds the filters, sorts, column pinning, visibility
 * and order of a table.
 *
 * @param id - The view to change. Leave out to create a new one.
 * @param table - The table the view belongs to.
 *
 * @mcp
 */
export const upsertSavedView = defineServiceFn({
  input: z.looseObject({
    id: z.string().optional(),
    name: z.string(),
    description: z.string().optional(),
    table: z.string(),
    type: z.enum(["Public", "Private"]),
    filters: z.array(z.string()).optional(),
    sorts: z.array(z.string()).optional(),
    columnPinning: z.record(z.string(), z.json()).optional(),
    // Stored as sent (not through payload), so only booleans.
    columnVisibility: z.record(z.string(), z.boolean()).optional(),
    columnOrder: z.array(z.string()).optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.upsertSavedView(
        ctx.asCaller.supabase,
        // The view keeps its creator: an update stamps only who changed it.
        {
          ...payload(ctx, input)
            .withUser()
            .for(input.id ? "update" : "create"),
          // Column ids, not audit fields: payload would stamp the createdBy/updatedBy columns.
          columnVisibility: input.columnVisibility
        }
      )
    );
  }
});

/**
 * Reorder the caller's saved views.
 *
 * @remarks
 * All or nothing: an id that is not one of the caller's views in the company
 * refuses the whole reorder. Answers how many views were updated.
 *
 * @param updates - One entry per view: its `id` and the new `sortOrder`.
 *
 * @mcp
 */
export const updateSavedViewOrder = defineServiceFn({
  input: z.looseObject({
    updates: z.array(
      z.looseObject({ id: z.string(), sortOrder: z.number().int() })
    )
  }),
  permission: "employee",
  async run(ctx, { updates }) {
    const reordered = await Result.tryPromise({
      try: () =>
        service.reorderSavedViews(
          ctx.asSystem.pg,
          ctx.company.id,
          ctx.auditUserId,
          updates
        ),
      catch: (error) => error
    });
    if (reordered.isErr()) {
      return isServiceError(reordered.error) &&
        reordered.error.category === "notFound"
        ? new NotFoundError({ message: reordered.error.message })
        : new InternalError({
            message: "Failed to update the view order",
            cause: reordered.error
          });
    }
    return { updated: updates.length };
  }
});

/**
 * List the company's enforcement rules of one family, sorted by name.
 *
 * @remarks
 * `search` matches the rule name.
 *
 * @param family - `storage` or `sales`.
 * @param targetType - Only rules that target `item` or `workCenter`.
 *
 * @mcp read
 */
export const getEnforcementRules = defineServiceFn({
  input: z.looseObject({
    family: z.enum(["storage", "sales"]),
    limit: z
      .number()
      .int()
      .describe("Rows per page. Left out, the read is not paged.")
      .optional(),
    offset: z.number().int().default(0),
    search: z.string().nullable().optional(),
    targetType: z.enum(["item", "workCenter"]).nullable().optional()
  }),
  permission: "employee",
  async run(ctx, input) {
    return paged(
      ctx,
      await service.getEnforcementRules(
        ctx.asCaller.supabase,
        input.family,
        ctx.company.id,
        payload(ctx, input).build()
      )
    );
  }
});

/**
 * Get an enforcement rule by id and family.
 *
 * @param family - `storage` or `sales`.
 *
 * @mcp read
 */
export const getEnforcementRule = defineServiceFn({
  input: z.looseObject({
    family: z.enum(["storage", "sales"]),
    id: z.string()
  }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEnforcementRule(
        ctx.asCaller.supabase,
        input.family,
        input.id,
        ctx.company.id
      )
    );
  }
});

/**
 * Count the items and work centers each enforcement rule is assigned to, by rule id.
 *
 * @remarks
 * Answers an object keyed by rule id. A rule with no assignments is not in
 * it.
 *
 * @param ruleIds - The rules to count.
 *
 * @mcp read
 */
export const getEnforcementRuleAssignmentCounts = defineServiceFn({
  input: z.looseObject({ ruleIds: z.array(z.string()) }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getEnforcementRuleAssignmentCounts(
        ctx.asCaller.supabase,
        payload(ctx, input.ruleIds).build()
      )
    );
  }
});

/**
 * Preview or commit a source-independent master data migration batch.
 *
 * @remarks
 * Source-agnostic batch staging for master data (`dimension`, `dimensionValue`,
 * `taxCode`, `paymentTerm`, `unitOfMeasure`, `itemPostingGroup`, `location`,
 * `storageUnit`, `customer`, `supplier`, and `item`). Accepts 1 to 500 rows
 * (up to 1 MiB). Destination tenancy always comes from the caller's authorized
 * company; source tenants are isolated in `externalIntegrationMapping` under
 * `migration:<sourceSystem>:<sourceCompanyId>`.
 *
 * Set `dryRun: true` for a side-effect-free preview returning row dispositions
 * (`create`, `skip`, `update`, `conflict`, `error`), projected totals, and an
 * HMAC `confirmationToken`. Set `dryRun: false` to commit atomically under the
 * company settings lock and per-entity advisory lock, writing records,
 * provenance digests, and a durable batch checkpoint in one transaction while
 * suppressing outbound webhook/sync delivery and retaining audit events.
 * Identical replays return `status: "unchanged"` with zero duplicate writes.
 * Conflicting payloads at the same `(source, entityType, externalId,
 * sourceRevision)` are refused with `MigrationPayloadConflict`; stale preview
 * tokens are refused with `StaleConfirmation`; missing dependencies are refused
 * with `MigrationDependencyMissing`.
 *
 * Needs Edit on the page that owns `entityType` (`accounting.dimensions`,
 * `accounting.taxCodes`, `accounting.paymentTerms`, `parts.units`,
 * `parts.itemGroups` or `accounting.defaultAccounts`, `resources.locations`,
 * `inventory.storageUnits` or `parts.parts`, `sales.customers`,
 * `purchasing.suppliers`, or each item row's item-type page). Mapped items
 * keep their stored type and require Edit on its page. API keys require
 * the same page grants.
 *
 * @param sourceSystem - Source ERP slug (letters, digits, `.`, `_`, `-`).
 * @param sourceCompanyId - Source ERP company id preserved verbatim as text.
 * @param snapshotId - Frozen source snapshot identifier.
 * @param batchId - Optional batch identifier for checkpoint correlation.
 * @param sourceRevision - Optional batch-level source revision (defaults to `"1"`).
 * @param extractedAt - Optional ISO extraction timestamp from the source snapshot.
 * @param entityType - Master data entity type for all rows in this batch.
 * @param dryRun - True for side-effect-free preview; false for atomic commit.
 * @param confirmationToken - Optional HMAC preview token checked under lock.
 * @param updateOnNewRevision - False by default; true permits updates when `sourceRevision` advances.
 * @param rows - 1 to 500 master data row envelopes to preview or commit.
 *
 * @mcp
 */
export const importMasterDataBatch = defineServiceFn({
  input: importMasterDataBatchValidator,
  permission: "employee",

  async run(ctx, input) {
    const requiredGate = service.masterDataBatchPermissionGate(
      input.entityType
    );
    const refusedKey = service.refuseKeyWithout(ctx, requiredGate);
    if (refusedKey) return refusedKey;
    const lacking = ctx.lacks(requiredGate);
    if (lacking) return lacking;
    return service.stageMasterDataBatch(ctx, input);
  }
});
