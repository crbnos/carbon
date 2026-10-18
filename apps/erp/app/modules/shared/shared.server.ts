// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { NotFoundError } from "@carbon/api/errors";
import { CarbonError, defineServiceFn } from "@carbon/api/service-fn.server";
import { paged, payload, unwrap } from "@carbon/api/service-tools.server";
import {
  type AnyOfGate,
  anyOf,
  ITEM_PAGES,
  type PageGate,
  pageById
} from "@carbon/database/access";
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
import { trigger } from "@carbon/jobs";
import { getLogger } from "@carbon/logger";
import {
  enrollImplementation,
  getImplementationHub
} from "@carbon/onboarding/server";
import {
  createConnectAccountLink,
  getOrCreateConnectAccount,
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
  importPermissions,
  importSchemas,
  assignableTables,
  csvImportTables,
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
      return ctx.error("internal", "Failed to assign", assigned.error);
    }
    if (!assigned.data?.length) {
      return ctx.error("notFound", "No record was found to assign");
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

    try {
      await trigger("notify", {
        companyId: ctx.company.id,
        documentId,
        event,
        recipient: { type: "user", userId: assignee },
        from: ctx.auditUserId
      });
    } catch (error) {
      return ctx.error("internal", "Failed to notify user", error);
    }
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
      return ctx.error(
        "validation",
        `${table} has no ${field}; it takes ${fields.join(" or ")}`
      );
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
      return ctx.error("internal", "Failed to save the notes", updated.error);
    }
    if (!updated.data?.length) {
      return ctx.error("notFound", "No record was found to update");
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
// writing them (`alsoWrittenBy`), as their screen does. An item's supplier
// parts, prices and planning admit an editor of any item page; each row then
// needs Edit on its item's page (`rowsOnEditableItems`). Checked in `run`.
const importAnyOf: Partial<Record<ImportTable, AnyOfGate>> = {
  storageType: { anyOf: storageTypesGate("Edit") },
  itemPostingGroup: {
    anyOf: [
      { "parts.itemGroups": "Edit" },
      { "accounting.defaultAccounts": "Edit" }
    ]
  },
  supplierPart: { anyOf: anyOf(ITEM_PAGES, "Edit") },
  supplierPartPrice: { anyOf: anyOf(ITEM_PAGES, "Edit") },
  itemUnitSalePrice: { anyOf: anyOf(ITEM_PAGES, "Edit") },
  itemPlanning: { anyOf: anyOf(ITEM_PAGES, "Edit") },
  customerPartToItem: {
    anyOf: [{ "parts.parts": "Edit" }, { "sales.customers": "Edit" }]
  }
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
    if (anyOf && !ctx.can(anyOf)) {
      return ctx.error("forbidden", "You do not have permission to do this");
    }
    const mapped = importSchemas[table].safeParse(input.columnMappings);
    if (!mapped.success) {
      return ctx.error("validation", z.prettifyError(mapped.error));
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
      return ctx.error("internal", imported.error.message, imported.error);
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

// Inline CSV text is capped so one request stays small; larger loads go in
// several calls.
const MAX_CSV_TEXT_LENGTH = 1_000_000;

/**
 * Import many records from CSV text in one call: parts with their bill of materials and routing, materials, tools, customers, suppliers, work centers, processes, opening stock and more.
 *
 * @remarks
 * For callers that cannot upload a file, such as an agent over MCP. Needs the
 * permission `importCsvFile` needs for the table. Without `columnMappings`, the
 * CSV's headers must name the table's fields by key or label (see
 * `getCsvImportFields`), and a header that matches no field is refused rather
 * than dropped. Rows are matched on their Unique ID, so sending a row again
 * updates it rather than duplicating it. On a new record an empty or missing
 * enum cell takes the field's default. Every row needs the table's required
 * fields, updates included; beyond those, on an update an empty cell or a
 * missing column keeps the saved value, so a row needs only the required
 * columns and the ones that change. A value is matched to an option by its label or id in any case; a
 * row holding a value that matches no option is refused as mismatched unless
 * `enumMappings` maps the value. A supplier may also be named by the Unique
 * ID it was imported with.
 *
 * @param table - The table to import into, as `getCsvImportFields` names it.
 * @param csv - The CSV: a header row, then one row per record. At most 1 MB.
 * @param columnMappings - Field key → CSV header, when the headers do not name the fields.
 * @param enumMappings - Field key → CSV value → the option it means, for values the import does not match itself.
 * @param dryRun - Run the import and roll it back: the report shows what it would insert, update, skip and refuse, and nothing is written.
 * @returns The rows inserted, updated and skipped, and the refused rows in two
 * lists, each row with its reason and cells: `missing` (a required value is
 * empty) and `mismatched` (a value that matches no option or record, or has
 * the wrong form). `defaults`: per field, the value new records take where
 * the file leaves it empty, and how many rows take it.
 * @mcp
 */
export const importCsvText = defineServiceFn({
  input: z.object({
    table: z.enum(csvImportTables),
    csv: z.string().min(1).max(MAX_CSV_TEXT_LENGTH),
    columnMappings: z.record(z.string(), z.string()).optional(),
    enumMappings: z
      .record(z.string(), z.record(z.string(), z.string()))
      .optional(),
    dryRun: z.boolean().optional()
  }),
  // The table decides the gate, as for `importCsvFile`. A published keyed gate
  // names a literal page for every value and `importRules` is computed, so
  // the gate admits the company's members and `run` checks the table's rule.
  permission: "employee",

  async run(ctx, input) {
    const anyOf = importAnyOf[input.table];
    if (!ctx.can(anyOf ?? importRules[input.table])) {
      return ctx.error(
        "forbidden",
        anyOf
          ? "You do not have permission to do this"
          : `Importing ${input.table} needs Edit on ${pageById(importPermissions[input.table])?.label ?? importPermissions[input.table]}`
      );
    }
    return service.importCsvText(ctx, input);
  }
});

/**
 * Get the columns a CSV import accepts for one table.
 *
 * @remarks
 * Each field's key, label, whether it is required, its type, default and
 * allowed values, plus notes on how rows are matched. Allowed values that come
 * from company data (units of measure, locations, material substances and
 * forms) are read live. Use the keys or labels as CSV headers for
 * `importCsvText`.
 *
 * @param table - The table to describe.
 * @mcp read
 */
export const getCsvImportFields = defineServiceFn({
  input: z.object({ table: z.enum(csvImportTables) }),
  permission: "employee",

  async run(ctx, { table }) {
    const listed = await service.getCsvImportFields(
      ctx.asCaller.supabase,
      ctx.company.id,
      table,
      ctx.asSystem.supabase
    );
    if (listed.error) {
      return ctx.error(
        "internal",
        "Failed to read the import's options",
        listed.error
      );
    }
    return listed.data;
  }
});

// Creating a lookup is gated by the page that owns it. Exhaustive: a new
// lookup without a permission fails typecheck.
const lookupRules: Record<CreatableLookup, PageGate> = {
  supplierType: { "purchasing.types": "Create" },
  customerType: { "sales.types": "Create" },
  customerStatus: { "sales.statuses": "Create" }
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
      return ctx.error("internal", "Failed to read the values", existing.error);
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
        return ctx.error(
          "internal",
          "Failed to create the values",
          inserted.error
        );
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
  permission: { "settings.company": "Edit" },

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
      return ctx.error("internal", "Failed to enroll company", enrolled.error);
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
    let workspace: Awaited<ReturnType<typeof getSlackWorkspace>>;
    try {
      workspace = await getSlackWorkspace(serviceRole, companyId);
    } catch (error) {
      return ctx.error(
        "internal",
        "Failed to read the Slack connection",
        error
      );
    }
    if (workspace === null) {
      return ctx.error(
        "notFound",
        "Slack integration not found for this workspace."
      );
    }

    // The configured channel, not the one the form was opened from.
    const channelId = workspace.channelId;
    if (!channelId) {
      return ctx.error("rule", "No channel configured for Slack integration");
    }
    const slackToken = workspace.token;

    const employee = await getCarbonEmployeeFromSlackId(
      serviceRole,
      slackToken,
      input.slackUserId,
      companyId
    );
    if (employee.error || !employee.data) {
      return ctx.error("internal", "Failed to get employee", employee.error);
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
      return ctx.error("internal", "Failed to create issue", created.error);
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
  permission: { "settings.integrations": "Edit" },

  async run(ctx, { origin }) {
    if (!StripeConnect.active) {
      return ctx.error(
        "unavailable",
        "Stripe Connect isn't available on this platform."
      );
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
      return ctx.error("internal", "Failed to read your email", user.error);
    }
    const email = user.data.email;

    try {
      let stripeAccountId = await getOrCreateConnectAccount(
        client,
        companyId,
        email
      );

      let redirectUrl: string;
      try {
        redirectUrl = await createConnectAccountLink(
          stripeAccountId,
          returnUrl,
          refreshUrl
        );
      } catch (linkError) {
        if (!isStaleConnectAccountError(linkError)) throw linkError;
        logger.warning(
          "Stripe Connect account link failed against the stored account; creating a new account",
          { companyId, stripeAccountId, error: linkError }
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
        return ctx.error(
          "internal",
          `Failed to save Stripe Connect account id: ${saved.error.message}`,
          saved.error
        );
      }

      return { redirectUrl };
    } catch (error) {
      const stripeError = error as {
        message?: string;
        code?: string;
        raw?: { code?: string };
      };
      const message =
        stripeError.message || "Failed to initiate Stripe Connect onboarding";
      // Stripe's code for "your own account is not a Connect platform": an
      // administrator has to fix the platform, so a retry never helps.
      if (
        (stripeError.code ?? stripeError.raw?.code) ===
        "platform_account_required"
      ) {
        return ctx.error("unavailable", message, error);
      }
      return ctx.error("internal", message, error);
    }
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
    nonConformanceActionTask: { "quality.issues": "Edit" },
    changeOrderActionTask: { "parts.changeNotices": "Edit" },
    projectElement: { "projects.projects": "Edit" }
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
    if (task instanceof CarbonError) return task;

    let description: ReturnType<typeof tiptapToAdf> | undefined;
    if (task.notes && typeof task.notes === "object") {
      try {
        description = tiptapToAdf(task.notes as TiptapDocument);
      } catch (error) {
        logger.error("Failed to convert notes to ADF", { error });
      }
    }
    if (!description && input.description) {
      try {
        description = tiptapToAdf(JSON.parse(input.description));
      } catch {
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
    if (!issue) return ctx.error("internal", "Failed to create Jira issue");

    const linked = await linkNewIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "jira",
      entityType,
      entityId: actionId,
      issueId: issue.id
    });
    if ("error" in linked) return ctx.error("internal", linked.error);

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
    if (task instanceof CarbonError) return task;

    const linked = await linkExistingIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "jira",
      entityType,
      entityId: actionId,
      issueId
    });
    if ("error" in linked) return ctx.error("rule", linked.error);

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
      if (task instanceof CarbonError) return task;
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
      return ctx.error("internal", "Failed to unlink issue", unlinked.error);
    }

    if (mapping) {
      try {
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
      } catch (error) {
        logger.error("Failed to clean up Jira remote link", { error });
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
    if (task instanceof CarbonError) return task;

    const issue = await linear.createIssue(companyId, {
      teamId: input.teamId,
      title: input.title,
      description: input.description || undefined,
      assigneeId: input.assignee || null
    });
    if (!issue) return ctx.error("internal", "Failed to create Linear issue");

    const linked = await linkNewIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "linear",
      entityType,
      entityId: actionId,
      issueId: issue.id
    });
    if ("error" in linked) return ctx.error("internal", linked.error);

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
    if (task instanceof CarbonError) return task;

    const linked = await linkExistingIssue(ctx.asSystem.supabase, {
      companyId,
      tracker: "linear",
      entityType,
      entityId: actionId,
      issueId
    });
    if ("error" in linked) return ctx.error("rule", linked.error);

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
      if (task instanceof CarbonError) return task;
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
      return ctx.error("internal", "Failed to unlink issue", unlinked.error);
    }

    try {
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
    } catch (error) {
      logger.error("Failed to clean up Linear attachment", { error });
    }
    return { actionId };
  }
});
/**
 * Delete saved view
 *
 * @mcp destructive
 */
export const deleteSavedView = defineServiceFn({
  input: z.looseObject({ viewId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.deleteSavedView(
        ctx.asCaller.supabase,
        input.viewId as never
      )
    );
  }
});

/**
 * Get base64 image from supabase
 *
 * @mcp read
 */
export const getBase64ImageFromSupabase = defineServiceFn({
  input: z.looseObject({ path: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getBase64ImageFromSupabase(
      ctx.asCaller.supabase,
      input.path as never
    );
  }
});

/** The gates of the screens that show the planning weeks. */
const planningScreens: AnyOfGate = {
  anyOf: [
    { "production.materialPlanning": "View" },
    { "production.demandForecasts": "View" },
    { "purchasing.materialPlanning": "View" },
    ...anyOf(ITEM_PAGES, "View")
  ]
};

/**
 * List the weekly planning periods of a location.
 *
 * @remarks
 * The weeks the planning screens show, from the week of the location's today,
 * earliest first. A week runs Sunday to Saturday. It adds the weeks missing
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
    if (!ctx.can(planningScreens)) {
      return ctx.error(
        "forbidden",
        "Planning periods need View on Material Planning, Demand Forecasts or an item page"
      );
    }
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
 * Get countries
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
 * Get every ISO currency code and its name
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
 * The item's CAD model in the same shape the line views expose it, so it drops straight into `<CadModel modelUpload={...} />`
 *
 * @mcp read
 */
export const getModelByItemId = defineServiceFn({
  input: z.looseObject({ itemId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return await service.getModelByItemId(
      ctx.asCaller.supabase,
      input.itemId as never
    );
  }
});

/**
 * Get notes
 *
 * @mcp read
 */
export const getNotes = defineServiceFn({
  input: z.looseObject({ documentId: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getNotes(ctx.asCaller.supabase, input.documentId as never)
    );
  }
});

/**
 * Get tags list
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
        input.table as never
      )
    );
  }
});

/**
 * Insert note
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
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

/**
 * Insert tag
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
        payload(ctx, input).forUpsert() as never
      )
    );
  }
});

/**
 * Get external link
 *
 * @mcp read
 */
export const getExternalLink = defineServiceFn({
  input: z.looseObject({ id: z.string() }),
  permission: "employee",
  async run(ctx, input) {
    return unwrap(
      ctx,
      await service.getExternalLink(ctx.asCaller.supabase, input.id as never)
    );
  }
});

/**
 * Get customer portals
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
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get customer portal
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
        input.id as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Upsert saved view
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
    columnPinning: z.record(z.string(), z.unknown()).optional(),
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
        } as never
      )
    );
  }
});

/**
 * Reorder the caller's saved views.
 *
 * @remarks
 * All or nothing: an id that is not one of the caller's views in the company
 * refuses the whole reorder.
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
    try {
      await service.reorderSavedViews(
        ctx.asSystem.pg,
        ctx.company.id,
        ctx.auditUserId,
        updates
      );
    } catch (err) {
      return err instanceof NotFoundError
        ? ctx.error("notFound", err.message)
        : ctx.error("internal", "Failed to update the view order", err);
    }
    return { updated: updates.length };
  }
});

/**
 * Get enforcement rules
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
        input.family as never,
        ctx.company.id,
        payload(ctx, input).build() as never
      )
    );
  }
});

/**
 * Get enforcement rule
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
        input.family as never,
        input.id as never,
        ctx.company.id
      )
    );
  }
});

/**
 * Pin counts per rule id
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
        payload(ctx, input.ruleIds).build() as never
      )
    );
  }
});
