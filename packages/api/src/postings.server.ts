// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The postings a caller that cannot import the ERP calls: `@carbon/jobs` and
// `@carbon/ee` in the ERP's process, MES over a signed HTTP call. The ERP
// registers them once at start (`registerPostings`). Each answers
// `{ data, error }`, with the refusal it gave (`@carbon/errors`).

import type { Database } from "@carbon/database";
import type { BankStatementInputLine } from "@carbon/database/banking/parse-statement";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import type { ServiceError } from "@carbon/errors";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import type {
  batchOperationsInput,
  CreateInput,
  CreateResult,
  completeIssueWithDispositionInput,
  IssueResult,
  issueInput,
  PostProductionEventResult,
  PostServiceJobResult,
  PostTimesheetResult,
  postInventoryAdjustmentInput,
  postMaintenanceEventInput,
  postPickingInput,
  postProductionEventInput,
  postServiceJobInput,
  postTimesheetInput,
  recalculateInput,
  rejectInspectionInput,
  SaveTimesheetEntryResult,
  SubmitTimesheetWeekResult,
  saveTimesheetEntryInput,
  submitTimesheetWeekInput,
  triggerCorrectionInput,
  triggerReworkInput
} from "./postings";

/**
 * What the caller holds. With a `client`, the caller behind it must hold the
 * posting's permission first; without one, the posting runs as the system on
 * `userId`'s behalf.
 * Without `companyGroupId`, it is read from the company.
 */
export type PostingHandles = {
  db: Kysely<KyselyDatabase>;
  companyId: string;
  userId: string;
  companyGroupId?: string;
  client?: SupabaseClient<Database>;
};

export type PostingOutcome<T> =
  | { data: T; error: null }
  | { data: null; error: ServiceError };

type InvoiceAutomation = Database["public"]["Enums"]["invoiceAutomation"];

export type DraftedRentalInvoice = {
  invoiceId: string;
  rentalAgreementId: string;
  /** The agreement's effective invoice automation. */
  mode: InvoiceAutomation;
  /** Set when a person must review the draft before it is posted. */
  holdReason: string | null;
};

export type RentalInvoiceGenerationResult = {
  invoices: DraftedRentalInvoice[];
  /** `invoices.map(i => i.invoiceId)`. */
  invoiceIds: string[];
  /** Early-return credits, one Draft credit memo per agreement. */
  creditMemos: { memoId: string; rentalAgreementId: string }[];
  /** Agreements whose transaction rolled back; their rows stay unbilled. */
  failures: { rentalAgreementId: string; error: string }[];
};

export type DraftedContractInvoice = {
  invoiceId: string;
  customerContractId: string;
  /** The contract's effective invoice automation. */
  mode: InvoiceAutomation;
  /** Set when a person must review the draft before it is posted. */
  holdReason: string | null;
};

export type ContractInvoiceGenerationResult = {
  invoices: DraftedContractInvoice[];
  /** `invoices.map(i => i.invoiceId)`. */
  invoiceIds: string[];
  /** Contracts whose transaction rolled back; their invoices stay Planned. */
  failures: { customerContractId: string; error: string }[];
};

export type LeaseInvoiceGenerationResult = {
  invoices: { invoiceId: string; leaseId: string }[];
  /** `invoices.map(i => i.invoiceId)`. */
  invoiceIds: string[];
  /** Leases whose transaction rolled back; their rows stay Pending. */
  failures: { leaseId: string; error: string }[];
};

export type PostProjectBurdenResult = {
  success: true;
  journalId: string | null;
  projectLedgerIds: string[];
};

export type KanbanReplenishOutcome =
  | {
      kanbanId: string;
      outcome: "created";
      id: string;
      stockTransferId: string;
    }
  | { kanbanId: string; outcome: "at-level"; projectedQuantity: number }
  | { kanbanId: string; outcome: "invalid"; reason: string };

/** Each posting's input, and the result its callers read. */
export type PostingContract = {
  "post-sales-invoice": {
    input: {
      invoiceId: string;
      postingDate?: string;
      expectedDueDate?: string;
    };
    output: unknown;
  };
  "post-purchase-invoice": {
    input: {
      invoiceId: string;
      postingDate?: string;
      /** today: when the requested date cannot be used, post today instead of refusing. */
      ifDateRefused?: "today";
    };
    output: unknown;
  };
  "post-receipt": { input: { receiptId: string }; output: unknown };
  "post-shipment": {
    input: { type: "post" | "void"; shipmentId: string; postingDate?: string };
    output: unknown;
  };
  "post-payment": {
    input: {
      type?: "post" | "void";
      paymentId: string;
      /** A fee a payment processor withheld before the cash reached the bank. */
      fee?: { amount: number; accountId: string; description: string };
    };
    output: unknown;
  };
  "post-charge": {
    input: { type?: "post" | "void"; chargeId: string };
    output: unknown;
  };
  "import-bank-statement-lines": {
    input: {
      bankAccountId: string;
      dryRun: boolean;
      lines: BankStatementInputLine[];
    };
    output: { imported: number; skipped: number };
  };
  "update-purchased-prices": {
    input:
      | {
          source: "purchaseOrder";
          purchaseOrderId: string;
          updatePrices?: boolean;
          updateLeadTimes?: boolean;
        }
      | {
          source: "purchaseInvoice";
          invoiceId: string;
          updatePrices?: boolean;
          updateLeadTimes?: boolean;
        };
    output: unknown;
  };
  "kanban-replenish": {
    input: { mode: "level"; kanbanIds: string[] };
    output: { results: KanbanReplenishOutcome[] };
  };
  "check-sales-order-delivery-dates": {
    input: {
      salesOrderId: string;
      lineIds?: string[];
      capacity: "run" | "defer" | "skip";
      save?: { changedLineIds: string[] };
    };
    output: { pendingLineIds: string[]; keptLineIds: string[] };
  };
  "create-rental-invoices": {
    input: { asOf: string };
    output: RentalInvoiceGenerationResult;
  };
  "create-contract-invoices": {
    input: { asOf: string };
    output: ContractInvoiceGenerationResult;
  };
  "create-project-billing-invoices": {
    input: { asOf: string; customerContractId?: string };
    output: ContractInvoiceGenerationResult;
  };
  "create-lease-invoices": {
    input: { asOf: string };
    output: LeaseInvoiceGenerationResult;
  };
  "propose-revenue-recognition-run": {
    input: { periodEnd: string; type?: "Revenue Recognition" | "Lease" };
    output: { id: string; runId: string; lineCount: number } | null;
  };
  "post-project-burden": {
    input: {
      indirectRateRunId: string;
      accountingPeriodId: string;
      /** YYYY-MM-DD, the period end. */
      postingDate: string;
      postApplied: boolean;
      rows: {
        projectId: string;
        projectElementId: string | null;
        indirectPoolId: string;
        indirectRateType: "Provisional" | "Actual" | "Final";
        burdenFiscalYear: number;
        amount: number;
        unallowable: boolean;
      }[];
    };
    output: PostProjectBurdenResult;
  };
  issue: { input: z.input<typeof issueInput>; output: IssueResult };
  "post-picking": {
    input: z.input<typeof postPickingInput>;
    output: { success: boolean; splitEntityId: string | undefined };
  };
  "post-production-event": {
    input: z.input<typeof postProductionEventInput>;
    output: PostProductionEventResult;
  };
  "post-maintenance-event": {
    input: z.input<typeof postMaintenanceEventInput>;
    output: { success: boolean; journalIds: string[] };
  };
  "post-service-job": {
    input: z.input<typeof postServiceJobInput>;
    output: PostServiceJobResult;
  };
  "post-inventory-adjustment": {
    input: z.input<typeof postInventoryAdjustmentInput>;
    output: { success: boolean; itemLedger: { id: string } | null };
  };
  create: { input: CreateInput; output: CreateResult };
  "batch-operations": {
    input: z.input<typeof batchOperationsInput>;
    output: { success: boolean };
  };
  recalculate: {
    input: z.input<typeof recalculateInput>;
    output: { success: boolean };
  };
  "trigger-correction": {
    input: z.input<typeof triggerCorrectionInput>;
    output: {
      success: boolean;
      reworkId: string;
      operationIds: string[];
    };
  };
  "trigger-rework": {
    input: z.input<typeof triggerReworkInput>;
    output: {
      success: boolean;
      reworkId: string;
      clonedOperationIds: string[];
      operationsCloned: number;
    };
  };
  "reject-inspection": {
    input: z.input<typeof rejectInspectionInput>;
    output: { id: string; issueId: string | null };
  };
  "complete-issue-with-disposition": {
    input: z.input<typeof completeIssueWithDispositionInput>;
    output: { id: string; closedNow: boolean; warning?: string };
  };
  "save-timesheet-entry": {
    input: z.input<typeof saveTimesheetEntryInput>;
    output: SaveTimesheetEntryResult;
  };
  "submit-timesheet-week": {
    input: z.input<typeof submitTimesheetWeekInput>;
    output: SubmitTimesheetWeekResult;
  };
  "post-timesheet": {
    input: z.input<typeof postTimesheetInput>;
    output: PostTimesheetResult;
  };
};

export type PostingName = keyof PostingContract;

export type Postings = {
  [K in PostingName]: (
    handles: PostingHandles,
    input: PostingContract[K]["input"]
  ) => Promise<PostingOutcome<PostingContract[K]["output"]>>;
};

let registered: Postings | null = null;

/** Called once at server start with the app's postings. */
export function registerPostings(postings: Postings) {
  registered = postings;
}

export function posting<K extends PostingName>(
  name: K,
  handles: PostingHandles,
  input: PostingContract[K]["input"]
): Promise<PostingOutcome<PostingContract[K]["output"]>> {
  if (!registered) {
    throw new Error(
      `posting("${name}"): the app has not called registerPostings`
    );
  }
  return registered[name](handles, input);
}

/** {@link posting}, throwing its refusal: for a caller that lets it fail. */
export async function postingOrThrow<K extends PostingName>(
  name: K,
  handles: PostingHandles,
  input: PostingContract[K]["input"]
): Promise<PostingContract[K]["output"]> {
  const result = await posting(name, handles, input);
  if (result.error) throw result.error;
  return result.data;
}
