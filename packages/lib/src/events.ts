// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  NotificationDestination,
  NotificationEvent,
  RecurringInvoicingDocumentType
} from "@carbon/notifications";
import type { InvoiceAutomation } from "@carbon/utils/rental-invoice-plan";
import type { RunTrigger } from "@carbon/workflows-core";

type ApprovalDocumentType = Database["public"]["Enums"]["approvalDocumentType"];

type OnshapeElementSyncData = {
  companyId: string;
  userId: string;
  integrationId?: string;
  itemId: string;
  sourceDocument: "Part";
  documentId: string;
  versionId: string;
  sourceWvm?: "w" | "v";
  sourceMicroversionId?: string;
  modelElementId: string;
  modelElementKind: "partstudio" | "assembly";
  partId?: string | null;
  configuration?: string | null;
  drawingElementIds?: string[];
  assetBaseName?: string;
};

type OnshapeDrawingSyncData = {
  companyId: string;
  userId: string;
  integrationId?: string;
  itemId: string;
  sourceDocument: "Part";
  documentId: string;
  versionId: string;
  drawingElementId: string;
  assetBaseName?: string;
  sourceWvm?: "w" | "v";
  /** More items the same PDF attaches to, each under its own name. */
  moreItems?: Array<{ itemId: string; assetBaseName: string }>;
};

/**
 * Event definitions for the Carbon inngest functions.
 * Each event has a name and a typed data payload.
 */
export type SalesInvoiceSendRequest = {
  companyId: string;
  invoiceId: string;
  /** The person sending it: the reply address of last resort, and a copy. */
  senderUserId: string;
} & (
  | { via: "Stripe" }
  | {
      via: "Email";
      /** The contact the person chose, not the invoice's stored contact. */
      customerContactId: string;
      /** Exactly the CC the person chose; null: the default CC and receivables. */
      cc: string[] | null;
      /** Exactly the BCC the person chose, beside the sender's own copy;
       *  null: the company's default BCC. */
      bcc: string[] | null;
    }
);

export type Events = {
  // Notification events
  "carbon/notify": {
    data: {
      event: NotificationEvent;
      companyId: string;
      // At least one of documentId / documentIds is required. Digest-capable
      // events pass documentIds (one notification covering several documents);
      // the primary/link id is documentId ?? documentIds[0].
      documentId?: string;
      documentIds?: string[];
      recipient:
        | { type: "user"; userId: string }
        | { type: "group"; groupIds: string[] }
        | { type: "users"; userIds: string[] };
      from?: string;
      /** The approvable document of an Approval* event, or what a Recurring
       *  invoicing notification lists. */
      documentType?: ApprovalDocumentType | RecurringInvoicingDocumentType;
      /** Set by a workflow: the message is authored by the customer, not read from a document. */
      title?: string;
      body?: string;
      // Caller-selected fan-out targets. inApp is always added by the notify
      // function regardless of what's passed; email and slack are opt-in.
      destinations?: NotificationDestination[];
    };
  };

  // Slack message dispatch (fan-out target from carbon/notify)
  "carbon/send-slack": {
    data: {
      channel: string;
      text: string;
      blocks?: any[];
      companyId: string;
    };
  };

  // Web Push events: one per pushSubscription row. userId is the recipient:
  // send-push only sends when the row still belongs to them.
  "carbon/send-push": {
    data: {
      subscriptionId: string;
      userId: string;
      companyId: string;
      title: string;
      body: string;
      url: string;
      tag: string;
    };
  };

  // Email events
  "carbon/send-email": {
    data: {
      to: string | string[];
      cc?: string | string[];
      // Gets a copy the other recipients can't see.
      bcc?: string | string[];
      from?: string;
      subject: string;
      text: string;
      html: string;
      attachments?: Array<
        | { filename: string; content: string }
        | { filename: string; path: string }
      >;
      // Extra mail headers (an invite's X-Entity-Ref-ID). Gmail cannot set them.
      headers?: Record<string, string>;
      companyId: string;
      // A quote, order, invoice, purchase order or RFQ to a customer or
      // supplier. Every event follows the company's Email settings; on
      // server mail this flag also puts the company's name on the From.
      document?: true;
      // Recurring notification emails only: after the provider accepts the
      // send, the send-email function bumps the delivery counters for these.
      tracking?: {
        event: NotificationEvent;
        userId: string;
        documentIds: string[];
      };
    };
  };

  // Sent after a changelog entry is published; platform-level, no companyId.
  "carbon/changelog-dispatch": {
    data: Record<string, never>;
  };

  // Assembly model conversion (CAD → GLB + assembly graph)
  "carbon/assembly-convert": {
    data: {
      modelUploadId: string;
      companyId: string;
      userId: string;
    };
  };

  // Assembly motion planning (collision-free removal paths + sequence)
  "carbon/assembly-plan": {
    data: {
      modelUploadId: string;
      companyId: string;
      userId: string;
      // When set (the user clicked "Re-run Motion Planning" on an instruction
      // that already has steps), the planner runs in order-preserving mode: it
      // takes the existing step order as fixed (options.sequence) and recomputes
      // each step's motion to avoid collision with parts from earlier steps, then
      // updates the step motions in place. Mutually exclusive with reordering.
      reMotionFor?: string;
      // Fresh regenerate: re-detect groups from scratch. When set, the worker
      // sends only USER-authored units to the planner (auto-detected swarm units
      // are excluded) so detection re-runs — WITHOUT deleting the materialized
      // `assemblyUnit` rows up front. The rows are swapped atomically when the
      // new plan's steps are generated, so a failed/late generate leaves the old
      // grouped state intact instead of stranding the model ungrouped.
      reDetectUnits?: boolean;
      // A pre-created `assemblyPlanJob` row (status Queued) the worker should
      // adopt instead of inserting its own. User-facing triggers create the row
      // synchronously so the UI reflects "planning" immediately — the worker's
      // own insert only lands after event pickup, and a page revalidation in
      // that gap would see no running job and never start polling.
      planJobId?: string;
    };
  };

  // Model thumbnail generation
  "carbon/model-thumbnail": {
    data: {
      modelId: string;
      companyId: string;
      /** Model towards camera (Z up). Absent = the viewer's home view. */
      direction?: [number, number, number];
    };
  };

  // Eager model optimisation on upload (mesh inputs → compact optimised GLB)
  "carbon/assembler-job-done": {
    data: {
      /** The assembler job id the waiting run matches on. */
      jobId: string;
      /** Terminal public status: succeeded | failed | canceled. */
      status: string;
      result: unknown;
      stats: unknown;
      error: { code?: string; message?: string } | null;
    };
  };
  "carbon/model-optimize": {
    data: {
      modelUploadId: string;
      companyId: string;
      // Absent when the database sends it: the `queue_model_pipeline` handler
      // on a new modelUpload row, and the stuck-job cleanup's resend.
      userId?: string;
      // format is derived from the stored file inside the job, not passed here.
      // Force a fresh optimise of an already-Successful model (the badge's
      // refresh action) — bypasses the already-optimized guard and mints a
      // fresh assembler job id (the stable id would attach to the previous
      // run's cached result and finish instantly).
      force?: boolean;
    };
  };

  // Make an inspection plan from a model's PMI (`pmi-inspection-plan`). Sent
  // by model-optimize when a run wrote `pmi.json` (every item on the model),
  // and by the `queue_pmi_inspection_plans` handler on `item` when an item
  // starts using a model that has PMI (that item only).
  "carbon/pmi-inspection-plan": {
    data: {
      companyId: string;
      modelUploadId: string;
      itemId?: string;
    };
  };

  // Compact the retained raw (STEP → BinXCAF `.xbf.zst`, mesh → `.{ext}.zst`)
  // so it never lingers as the fat upload. A successful optimise compacts
  // inline; this fires when model-optimize skips (already optimised, a format
  // it does not read, no assembler) or fails, so the raw still leaves staging.
  "carbon/model-compact": {
    data: {
      modelUploadId: string;
      companyId: string;
    };
  };

  // Company backup export — snapshot all company-scoped rows (and
  // optionally storage files) into a gzipped backup in the company bucket
  "carbon/company-export": {
    data: {
      companyId: string;
      userId: string;
      label?: string;
      includeStorage: "none" | "all";
      /** Opt-in: exclude rows whose NOT-NULL FK escapes company scope instead of refusing. */
      skipCorrupted?: boolean;
    };
  };

  // Company backup import — two-phase: rows are inserted alongside an
  // externalIntegrationMapping ledger (integration = 'company-backup'),
  // then the user finalizes (keeps) or reverts (deletes) the run
  "carbon/company-import": {
    data: {
      companyId: string;
      userId: string;
      filePath: string;
      mode: "preserve" | "reseed";
      importRunId: string;
      /** Delete the revert ledger as soon as the import commits (no pending
       *  review step). Used by onboarding-from-template. */
      autoFinalize?: boolean;
      /** Set when the source is an onboarding demo template. The template's
       *  storage assets live once per workspace at `_templates/<industryId>/`
       *  (uploaded at deploy), so the import REFERENCES them instead of copying
       *  files into `{companyId}/` — storage path columns are rewritten to the
       *  shared prefix and no per-company file upload happens. Absent for real
       *  backups, which stay self-contained (files embedded + copied). */
      templateIndustryId?: string;
    };
  };

  // Onboarding demo template — applies a shared dataset to a freshly created
  // company by running the same tier code the dev seed runs. Not an import: no
  // archive, no bucket. `datasetKey` is a plain string so @carbon/lib does not
  // take a dependency on @carbon/database; the job validates it.
  "carbon/company-template": {
    data: {
      companyId: string;
      userId: string;
      datasetKey: string;
      templateRunId: string;
      /**
       * Snapshot the company before wiping, and leave the run parked on a
       * keep/revert decision instead of clearing the marker. Onboarding and the
       * Settings page both set this; absent means the legacy fire-and-forget
       * behaviour.
       */
      snapshot?: boolean;
    };
  };

  // Keep an applied demo template — drop the pre-apply snapshot and the marker.
  "carbon/company-template-finalize": {
    data: {
      companyId: string;
      templateRunId: string;
    };
  };

  // Undo an applied demo template — wipe and reload the pre-apply snapshot.
  "carbon/company-template-revert": {
    data: {
      companyId: string;
      userId: string;
      templateRunId: string;
    };
  };

  // In-place restore — replace a company's own data with one of its backups.
  // Three-step: snapshot current state to a hidden _pre-restore file, WIPE the
  // company's companyId-scoped data, then load the backup (ids preserved). A
  // marker row (integration = 'company-restore') holds the snapshot path so the
  // restore can be kept or reverted. Distinct from carbon/company-import, which
  // is additive (reseed/onboarding) and never wipes.
  "carbon/company-restore": {
    data: {
      companyId: string;
      userId: string;
      /** The backup to restore (in this company's bucket, `exports/…`). */
      filePath: string;
      restoreRunId: string;
      /** Whether to also load the backup's bundled files. Data always loads. */
      includeStorage: "none" | "all";
      label?: string;
    };
  };

  // Keep an in-place restore — drop the hidden pre-restore snapshot + marker.
  "carbon/company-restore-finalize": {
    data: {
      companyId: string;
      restoreRunId: string;
    };
  };

  // Undo an in-place restore — wipe again and reload the pre-restore snapshot,
  // returning the company to its pre-restore state, then drop snapshot + marker.
  "carbon/company-restore-revert": {
    data: {
      companyId: string;
      restoreRunId: string;
    };
  };

  // Permission updates
  "carbon/update-permissions": {
    data: {
      id: string;
      addOnly: boolean;
      /** The overrides to apply, one level per module or page. */
      grants?: {
        module: string;
        page: string | null;
        level: "None" | "View" | "Create" | "Edit" | "Full";
      }[];
      /** The checkbox shape sent before grants; still read for a replay. */
      permissions?: Record<
        string,
        { view: boolean; create: boolean; update: boolean; delete: boolean }
      >;
      companyId: string;
      // The acting admin's userId — recorded as the actor on the audit event
      // (NIST 800-171 3.3.1/3.3.2). Optional for backward-compatible replays.
      actorId?: string;
      // Source IP of the request that triggered the change (AU-3 source-of-event).
      ip?: string;
    };
  };

  // MES recalculation
  "carbon/recalculate": {
    data: {
      type: "jobRequirements" | "jobMakeMethodRequirements";
      id: string;
      companyId: string;
      userId: string;
    };
  };

  // Indirect rate period run (Government Contracting 5b), sent when an
  // accounting period locks.
  "carbon/indirect-rates.compute": {
    data: {
      companyId: string;
      accountingPeriodId: string;
      userId: string;
    };
  };

  // Generate preventive-maintenance dispatches for one schedule on demand
  // (fired when a maintenance schedule is created or updated).
  "carbon/generate-maintenance": {
    data: {
      companyId: string;
      scheduleId: string;
    };
  };

  // User administration
  "carbon/user-admin": {
    data:
      | {
          id: string;
          type: "deactivate";
          companyId: string;
          // The acting admin's userId — recorded as the actor on the audit
          // event (NIST 800-171 3.3.1/3.3.2). Optional for replay safety.
          actorId?: string;
          // Source IP of the request that triggered the change (AU-3 source-of-event).
          ip?: string;
          // Set by Revoke Invite: the invite's `revokedAt` it queued under.
          // The job deactivates only while the invite still carries it and
          // the person has no membership, so a resend accepted meanwhile
          // keeps its account.
          revokedAt?: string;
        }
      | {
          id: string;
          type: "resend";
          location: string;
          ip: string;
          companyId: string;
          // The invite's `revokedAt` when the resend was queued: the refresh
          // clears that revocation only, never one saved while the event
          // waited. An event from before this field matches the value read.
          revokedAt?: string | null;
        };
  };

  // Scheduling inputs changed (shift/qualification/work-center/etc.) —
  // consumed by the mark + debounced replan-wave functions
  "carbon/schedule.inputs.changed": {
    data: {
      companyId: string;
      kind:
        | "ability"
        | "shift"
        | "employee-shift"
        | "work-center"
        | "location"
        | "reorder"
        | "people";
      reason: string;
      /** The changed record (abilityId, workCenterId, ...) for precise scoping */
      entityId?: string;
      /**
       * Set by the replan wave when chaining a follow-up batch. The remaining
       * jobs are already stamped stale, so the mark function must skip this
       * event — re-marking would stamp the whole company and loop forever.
       */
      continuation?: boolean;
    };
  };

  // Post transaction (accounting)
  /** Issue the untracked parts a recorded step owns (`readStepRecordIssues`). */
  "carbon/step-record-backflush": {
    data: {
      jobOperationStepId: string;
      companyId: string;
      userId: string;
    };
  };
  "carbon/post-transaction": {
    data: {
      documentId: string;
      type: "receipt" | "purchase-invoice" | "shipment";
      userId: string;
      companyId: string;
    };
  };

  // Slack document sync (4 specific events)
  "carbon/slack-document-created": {
    data: {
      documentType: string;
      documentId: string;
      companyId: string;
      channelId: string;
      threadTs: string;
    };
  };

  "carbon/slack-document-status-update": {
    data: {
      documentType: string;
      documentId: string;
      companyId: string;
      previousStatus: string;
      newStatus: string;
      updatedBy: string;
      reason?: string;
    };
  };

  "carbon/slack-document-task-update": {
    data: {
      documentType: string;
      documentId: string;
      companyId: string;
      taskType: "investigation" | "action" | "approval" | "review";
      taskName: string;
      status: string;
      assignee?: string | null;
      completedAt?: string;
    };
  };

  "carbon/slack-document-assignment-update": {
    data: {
      documentType: string;
      documentId: string;
      companyId: string;
      previousAssignee?: string;
      newAssignee: string;
      updatedBy: string;
    };
  };

  // Onboarding
  "carbon/onboard": {
    data: {
      type: "lead" | "customer";
      companyId: string;
      userId: string;
      plan?: string;
    };
  };

  // Wake events for the PGMQ drainers. Sent by the database itself
  // (util.send_inngest_event) whenever messages are enqueued or pending.
  "carbon/event-queue.process": {
    data: Record<string, never>;
  };
  "carbon/embedding-queue.process": {
    data: Record<string, never>;
  };

  // Event handlers
  "carbon/event-webhook": {
    data: {
      msgId: number;
      url: string;
      // Part of the outbound body, but not on the event — forwarded off the
      // queue message by the drainer.
      companyId: string;
      config: {
        headers?: Record<string, string>;
        [key: string]: unknown;
      };
      data: {
        table: string;
        recordId: string;
        operation: "INSERT" | "UPDATE" | "DELETE";
        [key: string]: unknown;
      };
    };
  };

  "carbon/event-workflow": {
    data: {
      msgId: number;
      companyId: string;
      actorId: string | null;
      workflowRunId: string | null;
      data: {
        table: string;
        recordId: string;
        operation: "INSERT" | "UPDATE" | "DELETE";
        [key: string]: unknown;
      };
    };
  };

  "carbon/event-sync": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE";
          [key: string]: unknown;
        };
        companyId: string;
        handlerConfig: Record<string, unknown>;
      }>;
    };
  };

  "carbon/event-search": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE";
          [key: string]: unknown;
        };
        companyId: string;
      }>;
    };
  };

  "carbon/event-audit": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE";
          [key: string]: unknown;
        };
        companyId: string;
        actorId?: string;
        handlerConfig: Record<string, unknown>;
      }>;
    };
  };

  "carbon/event-issue-sync": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
          [key: string]: unknown;
        };
        companyId: string;
      }>;
    };
  };

  // One company's synced-record changes, for the Linear and Jira push
  "carbon/issue-sync.push": {
    data: {
      companyId: string;
      /** A newly created issue: push every field Carbon has. */
      initial?: boolean;
      records: Array<{
        table: string;
        recordId: string;
        operation: "UPDATE" | "DELETE";
        old: Record<string, unknown> | null;
      }>;
    };
  };

  "carbon/event-embedding": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
          [key: string]: unknown;
        };
        companyId: string;
      }>;
    };
  };

  // Print job events
  "carbon/print-job": {
    data: {
      sourceDocument: string;
      sourceDocumentId: string;
      companyId: string;
      userId: string;
      locationId?: string;
      workCenterId?: string;
      printerRouteId?: string;
    };
  };

  "carbon/print-job-deliver": {
    data: {
      printJobId: string;
      companyId: string;
    };
  };

  // Cleanup tasks
  "carbon/cleanup": {
    data: Record<string, never>;
  };

  // MRP calculation
  "carbon/mrp": {
    data: {
      companyId?: string;
    };
  };
  // A change that needs the company re-planned without waiting for the next
  // scheduled run (planning from stock levels switched). Runs MRP for the
  // company in the background (`mrpRequestedFunction`).
  "carbon/mrp.requested": {
    data: {
      companyId: string;
      userId: string;
    };
  };
  // Sent once an MRP run has committed. Creates the jobs of the items set to
  // create their own (`itemPlanning.autoCreateJobs`), as the system.
  "carbon/mrp.completed": {
    data: {
      companyId: string;
      userId: string;
    };
  };

  // Sent by pg_cron when there is work (`util.sweep_notification_digest`,
  // `util.sweep_workflow_run_retention`), never by app code.
  "carbon/notification-digest.process": {
    data: Record<string, never>;
  };
  "carbon/workflow-run-retention.process": {
    data: Record<string, never>;
  };
  // `util.sweep_timesheet_missing_time`, daily while a company runs DCAA
  // timekeeping.
  "carbon/timesheet-missing-time.process": {
    data: Record<string, never>;
  };
  // Sent by the database (queue_kanban_level_checks, sync_kanban_level_check,
  // util.sweep_kanban_levels), never by app code. Every id is a Transfer
  // kanban whose projected quantity was below its replenishment level.
  "carbon/kanban.level-check": {
    data: { companyId: string; kanbanIds: string[] };
  };

  // A sales order line's delivery date check that needs the capacity
  // simulation, after a line save (`save` set) or a quote conversion. The
  // posting `check-sales-order-delivery-dates` runs it and writes the result.
  "carbon/sales-order.delivery-date-check": {
    data: {
      companyId: string;
      salesOrderId: string;
      lineIds: string[];
      userId: string;
      save?: {
        changedLineIds: string[];
        /** what the save wrote, so a later save supersedes this one */
        promisedDate?: string | null;
        saleQuantity?: number;
      };
    };
  };

  // Weekly tasks
  "carbon/weekly": {
    data: Record<string, never>;
  };

  // The trigger of the manual inactive-company purge. Sending it does nothing:
  // the function only runs when invoked from the Inngest dashboard, on Cloud.
  "carbon/purge-inactive-companies": {
    data: {
      dryRun?: boolean;
      limit?: number;
    };
  };

  // Dispatch
  "carbon/dispatch": {
    data: {
      companyId?: string;
    };
  };

  // Exchange rates update
  "carbon/update-exchange-rates": {
    data: Record<string, never>;
  };

  // Audit archive (scheduled, no payload)
  "carbon/audit-archive": {
    data: Record<string, never>;
  };

  // One-shot master-data sync for any accounting provider, in either
  // direction: push unmapped Carbon records out, or import what the provider
  // already has and link it. Replaces the per-provider `accounting-backfill`
  // (Xero) and `rillet-import-contacts` (Rillet) events.
  "carbon/accounting-master-sync": {
    data: {
      companyId: string;
      provider: string;
      direction: "push-to-accounting" | "pull-from-accounting";
      batchSize?: number;
      entityTypes?: {
        customers?: boolean;
        vendors?: boolean;
        items?: boolean;
      };
    };
  };

  // Send the files of documents already in the ledger, from the date the
  // company set (`sendAttachmentsFrom`), when it has files turned on.
  "carbon/accounting-attachment-backfill": {
    data: {
      companyId: string;
      provider: string;
    };
  };

  // Sends a company's history to its accounting provider from the go-live
  // date (postingSync.syncFromDate): documents posted from it or still open,
  // their payments, and journals.
  "carbon/accounting-history-sync": {
    data: {
      companyId: string;
      provider: string;
    };
  };

  // Journal posting-disposition repair back to postingSync.syncFromDate —
  // the history behind the outbound sweep's 7-day window.
  "carbon/accounting-journal-backfill": {
    data: {
      companyId: string;
      provider: string;
    };
  };

  // Mount publish sweep (the integration's "Push customers / suppliers /
  // parts" actions, and the daily mount-sweep): push Carbon records Mount is
  // missing or holds stale
  "carbon/mount-publish": {
    data: {
      companyId: string;
      entityTypes?: Array<"customer" | "supplier" | "item">;
      // Who pressed Push; notified when the run needs attention.
      userId?: string;
      // Echoed into the run record so the page can find its own run.
      requestId?: string;
      trigger?: "manual" | "schedule" | "change";
    };
  };

  // Mount push on change: the event-queue drainer's MOUNT_PUBLISH records,
  // queued changes to customers, suppliers and parts of companies with
  // "Push changes as they happen" on
  "carbon/event-mount-publish": {
    data: {
      records: Array<{
        event: {
          table: string;
          recordId: string;
          operation: "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
          [key: string]: unknown;
        };
        companyId: string;
      }>;
    };
  };

  // One company's changed entity type, debounced into one push
  "carbon/mount-publish.changed": {
    data: {
      companyId: string;
      entityType: "customer" | "supplier" | "item";
    };
  };

  // Mount NC loop (mount-nc-sweep every minute, or "Send and read NCs now"):
  // send new NCs to Mount, read Mount's status, complete the NCs Mount closed
  "carbon/mount-nc-sync": {
    data: {
      companyId: string;
    };
  };

  // A table's CSV export past the browser's 1,000-row limit. The ERP route
  // (api+/table.export.ts) takes the per-company lock and sends it; the job
  // pages the list's registry query as the user and notifies them with the file.
  "carbon/table-export": {
    data: {
      companyId: string;
      userId: string;
      // The file's id, `{listKey}.{random}`: the file is
      // `{companyId}/exports/{userId}/{exportId}.csv` in temp-staging, served
      // to this user only by the ERP's export download route.
      exportId: string;
      // A key of the ERP's list registry (`utils/list-registry`).
      listKey: string;
      // The list's URL search (filters, sorts, search), with or without "?".
      search: string;
      // The visible columns in display order, with their translated headers.
      columns: Array<{ key: string; label: string }>;
    };
  };

  // A table's bulk action on every row that matches the list's URL search,
  // past the browser's 1,000-row limit. The ERP action route takes the
  // per-company lock and sends it; the job pages the list's ids as the user
  // (10,000 rows per step, stored in temp-staging), runs the action one slice
  // per step, 100 ids per call, and notifies the user with the counts.
  "carbon/table-bulk-action": {
    data: {
      companyId: string;
      userId: string;
      // The run's id; also the value of the per-company Redis lock.
      bulkActionId: string;
      // A key of the ERP's bulk actions (`utils/table-jobs.server.ts`).
      actionKey: string;
      // The action's English name for the notification ("Release jobs").
      actionLabel: string;
      // The action's own values, for example `{ field, value }`.
      params: Record<string, unknown>;
      // A key of the ERP's list registry (`utils/list-registry`).
      listKey: string;
      // The list's URL search (filters, sorts, search), with or without "?".
      search: string;
      // The most rows the run acts on (default 100,000). Jobs Release and
      // Batches Release stop at 2,000.
      maxRows?: number;
      // Ids per apply step (default 1,000); an action that does more per
      // row sets fewer, so one step stays well below 600 s.
      idsPerStep?: number;
      // The rows the user selected, when there are too many for one request.
      // The run acts on these ids and reads no list pages; `search` is "".
      ids?: string[];
    };
  };

  // Panel push: export one element's assets onto the item the push linked.
  "carbon/onshape-panel-sync": {
    data: {
      companyId: string;
      userId: string;
      itemId: string;
      documentId: string;
      wvm: "w" | "v";
      wvmId: string;
      elementId: string;
      elementKind: "partstudio" | "assembly" | "drawing";
      partId?: string;
      /** Non-default configuration to export; absent = default. */
      configuration?: string;
      assetBaseName?: string;
      /** Workspace pushes: the part microversion the review saw. */
      microversionId?: string;
    };
  };

  // Assembly push: the child rows' STEP models, at most 100 rows per event,
  // exported onto the items the push linked.
  "carbon/onshape-panel-assets": {
    data: {
      companyId: string;
      userId: string;
      planId: string;
      models: Array<{
        itemId: string;
        /** The key of the item's link to this source. */
        externalId: string;
        partNumber: string;
        kind: "partstudio" | "assembly";
        documentId: string;
        wvm: "w" | "v";
        wvmId: string;
        elementId: string;
        partId?: string;
        /** Normalized; absent or null = the default configuration. */
        configuration?: string | null;
      }>;
      /** Find each row's drawings and attach their PDFs. */
      drawings?: {
        /** The rows that take the PDF of every drawing that shows them. */
        targets: Array<{
          itemId: string;
          partNumber: string;
          kind: "partstudio" | "assembly";
          documentId: string;
          wvm: "w" | "v";
          wvmId: string;
          elementId: string;
          partId?: string;
          configuration?: string | null;
        }>;
        /**
         * Every assembly the push shows, rows that take no files included: a
         * drawing of one is that assembly's, never its parts'.
         */
        assemblies: Array<{
          documentId: string;
          wvm: "w" | "v";
          wvmId: string;
          elementId: string;
          configuration?: string | null;
        }>;
        /** Drawings the push exports on its own: a release's released ones. */
        skipElementIds?: string[];
      };
    };
  };

  // One Onshape element's export onto an item (step.invoked by the backfill)
  "carbon/onshape-element-sync": {
    data: OnshapeElementSyncData;
  };

  // One released Onshape drawing's PDF onto an item (step.invoked by the backfill)
  "carbon/onshape-drawing-sync": {
    data: OnshapeDrawingSyncData;
  };

  // One model of an assembly push (step.invoked by onshape-panel-assets): a
  // run of its own so a per-company key bounds every push's exports together.
  "carbon/onshape-panel-asset-export": {
    data:
      | {
          kind: "model";
          companyId: string;
          itemId: string;
          model: OnshapeElementSyncData;
        }
      | {
          kind: "drawing";
          companyId: string;
          /** The first item the PDF attaches to. */
          itemId: string;
          drawing: OnshapeDrawingSyncData;
        };
  };

  // A batch of an assembly push's exports (step.invoked by onshape-panel-assets),
  // so a push of any size stays under Inngest's per-run step limit.
  "carbon/onshape-panel-asset-batch": {
    data: {
      companyId: string;
      userId: string;
      /** Failures in a row before this batch, so a streak spans batches. */
      consecutiveFailures: number;
      tasks: Array<
        | {
            kind: "model";
            id: string;
            label: string;
            data: OnshapeElementSyncData;
          }
        | {
            kind: "drawing";
            id: string;
            label: string;
            data: OnshapeDrawingSyncData;
            /** Recorded on each item once its PDF attaches. */
            records: Array<{
              itemId: string;
              sourceKey: string;
              fileName: string;
            }>;
          }
      >;
    };
  };

  // The assembler copies one finished Onshape translation into staging
  // (step.invoked by the element sync)
  "carbon/onshape-fetch": {
    data: {
      companyId: string;
      userId: string;
      integrationId?: string;
      translationId: string;
      documentId: string;
      foreignId: string;
      stagedPath: string;
    };
  };

  // Onshape's translation.complete webhook, forwarded: wakes an element sync
  // waiting on the translation (matched on companyId + translationId)
  "carbon/onshape-translation-complete": {
    data: {
      companyId: string;
      translationId: string;
    };
  };

  // Onshape released-asset backfill / reconcile
  "carbon/onshape-backfill": {
    data: {
      companyId: string;
      userId: string;
      onshapeCompanyId?: string;
      after?: string;
      pageLimit?: number;
    };
  };

  // Onshape go-forward sync: one released revision (from the
  // onshape.revision.created webhook) -> attach assets to the matching item
  "carbon/onshape-revision-sync": {
    data: {
      companyId: string;
      userId: string;
      messageId: string; // Onshape webhook messageId — idempotency key
      partNumber: string;
      documentId: string;
      versionId: string;
      elementId: string;
      elementType: number; // 0 = part studio, 1 = assembly, 2 = drawing
      revisionId?: string;
    };
  };

  // Sync external accounting (accepts the full AccountingSyncSchema payload)
  "carbon/sync-external-accounting": {
    data: {
      companyId: string;
      provider: string;
      syncType?: "webhook" | "scheduled" | "trigger";
      syncDirection: "push-to-accounting" | "pull-from-accounting" | "two-way";
      entities: Array<{
        entityType: string;
        entityId: string;
        operation?: "create" | "update" | "delete" | "sync";
      }>;
      metadata?: Record<string, unknown>;
    };
  };

  // Ramp inbound sync — drain every ready-to-sync Ramp accounting family for
  // one company into Carbon charges (+ bills/reimbursements/etc. in
  // later tasks). Fired per company by the hourly ramp-sweep, the install hook,
  // and the Ramp webhook route.
  "carbon/ramp-sync": {
    data: {
      companyId: string;
      reason?: string;
    };
  };
  // Send the files of Carbon's purchase invoices and purchase orders to their
  // Ramp bills and orders. Fired by each ramp-sync run, by the push of an order
  // and by an upload to either document.
  "carbon/ramp-attachments": {
    data: {
      companyId: string;
    };
  };
  "carbon/oee-sync": {
    data: {
      companyId: string;
      integrationId: string;
    };
  };
  "carbon/oee-device-sync": {
    data: {
      companyId: string;
      integrationId: string;
      externalDeviceId: string;
    };
  };

  // Paperless parts integration (full webhook payload)
  "carbon/paperless-parts": {
    data: {
      apiKey: string;
      companyId: string;
      payload: {
        type: string;
        created: string;
        object: string;
        data: Record<string, unknown>;
      };
    };
  };

  // Linear integration (full webhook payload)
  "carbon/linear-sync": {
    data: {
      companyId: string;
      event: {
        type: string;
        action: string;
        data: {
          id: string;
          assigneeId?: string | null;
          [key: string]: unknown;
        };
      };
    };
  };

  // Jira integration (full webhook payload)
  "carbon/jira-sync": {
    data: {
      companyId: string;
      event: {
        timestamp?: number;
        webhookEvent: string;
        issue?: {
          id: string;
          key: string;
          fields: Record<string, unknown>;
        };
        changelog?: {
          items: Array<Record<string, unknown>>;
        };
      };
    };
  };

  // Document extraction (PDF auto-fill)
  "carbon/extract-document": {
    data: {
      documentExtractionId: string;
      companyId: string;
    };
  };

  // A matched workflow firing: one event per created workflowRun row.
  "carbon/workflow-run.queued": {
    data: {
      runId: string;
      companyId: string;
      workflowId: string;
      workflowVersionId: string;
      eventId: string;
      ownerId: string;
      sourceEventId: string;
      trigger: RunTrigger;
    };
  };

  // The self-chaining scheduler's own wake. Each wake books the next one as a future-dated send;
  // `bookedFor` is the booking this wake was created by, or null from the hourly backstop, which
  // always adopts the chain.
  "carbon/workflow-scheduler.wake": {
    data: {
      bookedFor: number | null;
    };
  };

  // Workflow moments — raised after a business action commits.
  "carbon/workflow-moment.raised": {
    data: {
      /** Minted by raiseMoment; also set as the Inngest event id. */
      momentId: string;
      moment: string;
      companyId: string;
      /** auth.uid() of the actor; null for service-role / background writes. */
      actorId: string | null;
      /** Output name -> entity id, per the moment's declaration. */
      outputs: Record<string, { id: string }>;
    };
  };

  // Invoice automation: post (and email) one drafted recurring invoice.
  // Spec: `.ai/specs/implemented/2026-09-22-revenue-recognition-rentals-and-contracts.md` Part II
  "carbon/invoice.automate": {
    data: {
      companyId: string;
      invoiceId: string;
      /** Absent = the invoice's recurring source's effective mode. */
      mode?: InvoiceAutomation;
    };
  };

  // Send one posted invoice as a person asked (Send, or Post with Email).
  "carbon/sales-invoice.send": {
    data: SalesInvoiceSendRequest & {
      /** The `sendQueuedAt` this send ends: a failure leaves a newer queue alone. */
      queuedAt: string;
    };
  };
};
