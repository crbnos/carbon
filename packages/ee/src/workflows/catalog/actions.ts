// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { TermId } from "@carbon/content/glossary";
import { type Gate, Permissions } from "@carbon/database/access";
import type { LinksDeclaration, OptionsSource } from "../definition/catalog";
import { t, type ValueType } from "../definition/types";

export interface ActionInputLike {
  type: ValueType;
  required: boolean;
  label: string;
  template?: boolean;
  /** The input is a moment, not a calendar day: the builder renders a date AND
   * time picker and stores a full ISO instant. Set from a vendor's `DATE_TIME`
   * property. Never set on a Carbon business date (`dueDate`, `orderDate`,
   * `postingDate`), which is a day on the company's calendar and has no time. */
  precision?: "datetime";
  /** Prose that can carry a link, in the destination's own dialect. Not for webhook
   * bodies, where a link would ship to someone else's API as literal text. */
  links?: LinksDeclaration;
  /** Allowed literal values. The generated side infers these from the database schema;
   * a hand-written action is not a schema entity, so it must say so here. */
  choices?: readonly string[];
  /** The vendor's own explanation of the field, shown as an ⓘ tooltip. Free
   * text (translated through the label catalog), unlike `help`, which names a
   * Carbon glossary term. */
  description?: string;
  /** What the builder seeds a new node with. Nothing reads it at run time.
   * Booleans and numbers are real members: a checkbox's `false` is a value, and
   * dropping it by truthiness made an OFF toggle mean "vendor decides". */
  defaultValue?: string | number | boolean | readonly string[];
  /** The value is a set of name/value rows. */
  pairs?: boolean;
  /** Only shown, and only required, while `input` holds one of `equals`. */
  showWhen?: { input: string; equals: readonly string[] };
  /** Glossary term whose definition explains this field. Rendered as the ⓘ hover. */
  help?: TermId;
  /** Choices are fetched while editing, from a registered options provider. */
  options?: OptionsSource;
}

export interface ActionDeclarationLike {
  label: string;
  permission: Gate;
  inputs: Record<string, ActionInputLike>;
  outputs: Record<string, ValueType>;
  batchable: boolean;
  requireOneOf?: string[][];
  /** A tool name in tool-metadata.json, dispatched at run time. */
  call?: string;
  /** Set by the generator for the expanded update family; never hand-written. */
  update?: { entity: string };
}

/**
 * One step of a third-party integration, declared by the generator from the piece
 * allowlist and never by hand. Inputs work exactly as an action's — only how the
 * step RUNS differs, which is why `piece` is required here and absent above.
 */
export interface IntegrationDeclarationLike extends Omit<
  ActionDeclarationLike,
  "call" | "update"
> {
  /** See `CatalogIntegration.batchable`. */
  batchable: false;
  /** `label` is the APP's own name — see `integrationAppLabelKey`. */
  piece: { name: string; action: string; label: string };
  /** Inputs a person does not see by default — vendor API trivia, or a value we
   * pin. Kept apart from `inputs` so the validator never demands one; the builder
   * renders them under Advanced, so a hidden field is demoted, never lost. */
  advancedInputs?: ActionDeclarationLike["inputs"];
}

/** Identity helper, so each entry's shape is checked where it is written. */
const action = (entry: ActionDeclarationLike) => entry;

function refillAction(
  label: string,
  call: string,
  rateRequired: boolean
): ActionDeclarationLike {
  return action({
    label,
    permission: Permissions.all(
      Permissions.Production.Jobs.Edit,
      Permissions.Inventory.StockTransfers.View
    ),
    inputs: {
      stockTransferId: {
        type: t.entity("stockTransfer"),
        required: true,
        label: "stock transfer",
        description:
          "To use the transfer that started the workflow, tab to this field and type an opening brace. Choose Record under the trigger."
      },
      jobId: { type: t.entity("job"), required: true, label: "job" },
      itemId: {
        type: t.entity("item"),
        required: true,
        label: "item",
        help: "item"
      },
      jobOperationId: {
        type: t.entity("jobOperation"),
        required: false,
        label: "operation",
        description:
          "Use an operation from an earlier step if the item appears on multiple lines."
      },
      rateField: {
        type: t.string,
        required: rateRequired,
        label: "daily rate field",
        options: { provider: "job.numericFields" },
        description:
          "Select a numeric Job custom field. Use a separate field for each material."
      }
    },
    outputs: { record: t.entity("job") },
    batchable: false,
    call
  });
}

/**
 * Hand-written actions. The `<entity>.update` family is generated from the
 * registry's `write` allowlist instead — see build.ts.
 */
export const WORKFLOW_ACTIONS = {
  "job.create": action({
    label: "Create a job",
    permission: Permissions.Production.Jobs.Create,
    inputs: {
      itemId: {
        type: t.entity("item"),
        required: true,
        label: "item",
        help: "item"
      },
      quantity: { type: t.number, required: true, label: "quantity" },
      dueDate: {
        type: t.date,
        required: false,
        label: "due date",
        help: "job-due-date"
      },
      salesOrderLineId: {
        type: t.string,
        required: false,
        label: "sales order line",
        help: "job-sales-order-line"
      }
    },
    outputs: { record: t.entity("job") },
    batchable: true,
    call: "production_insertJob"
  }),
  "job.issueMaterial": action({
    label: "Issue material to job",
    permission: Permissions.Production.Jobs.Edit,
    inputs: {
      jobId: { type: t.entity("job"), required: true, label: "job" },
      itemId: {
        type: t.entity("item"),
        required: true,
        label: "item",
        help: "item"
      },
      quantity: { type: t.number, required: true, label: "quantity" },
      jobOperationId: {
        type: t.entity("jobOperation"),
        required: false,
        label: "operation"
      }
    },
    outputs: { record: t.entity("job") },
    batchable: true,
    call: "production_issueItemToJob"
  }),
  "job.consumePreviousBatch": refillAction(
    "Consume previous batch",
    "production_consumePreviousBatch",
    false
  ),
  "job.recalculateConsumptionRate": refillAction(
    "Recalculate consumption rate",
    "production_recalculateConsumptionRate",
    true
  ),
  "nonConformance.create": action({
    label: "Create an issue",
    permission: Permissions.Quality.Issues.Create,
    // `locationId`, `nonConformanceTypeId` and `source` are NOT NULL on the table with no
    // default, so they are required here however optional they look on the issue form.
    inputs: {
      name: { type: t.string, required: true, label: "title" },
      description: { type: t.string, required: false, label: "description" },
      priority: { type: t.string, required: true, label: "priority" },
      source: { type: t.string, required: true, label: "source" },
      locationId: {
        type: t.entity("location"),
        required: true,
        label: "location"
      },
      nonConformanceTypeId: {
        type: t.entity("nonConformanceType"),
        required: true,
        label: "type",
        help: "issue-issue-type"
      },
      // Optional so a customer can backdate; `insertIssue` stamps today otherwise.
      openDate: { type: t.date, required: false, label: "open date" }
    },
    outputs: { record: t.entity("nonConformance") },
    batchable: true,
    call: "quality_insertIssue"
  }),
  "purchaseOrder.create": action({
    label: "Create a purchase order",
    permission: Permissions.Purchasing.PurchaseOrders.Create,
    inputs: {
      supplierId: {
        type: t.entity("supplier"),
        required: true,
        label: "supplier"
      },
      orderDate: { type: t.date, required: false, label: "order date" },
      supplierReference: {
        type: t.string,
        required: false,
        label: "supplier reference",
        help: "purchase-order-supplier-order-number"
      }
    },
    outputs: { record: t.entity("purchaseOrder") },
    batchable: true,
    call: "purchasing_insertPurchaseOrder"
  }),
  "salesOrder.create": action({
    label: "Create a sales order",
    permission: Permissions.Sales.SalesOrders.Create,
    inputs: {
      customerId: {
        type: t.entity("customer"),
        required: true,
        label: "customer"
      },
      orderDate: { type: t.date, required: false, label: "order date" },
      customerReference: {
        type: t.string,
        required: false,
        label: "customer reference",
        help: "customer-document-reference"
      }
    },
    outputs: { record: t.entity("salesOrder") },
    batchable: true,
    call: "sales_insertSalesOrder"
  }),
  notify: action({
    label: "Notify someone",
    // The person or the group it notifies.
    permission: Permissions.some(
      Permissions.Users.Accounts.View,
      Permissions.Users.Groups.View
    ),
    inputs: {
      user: { type: t.entity("user"), required: false, label: "person" },
      // The stored key stays `role`; renaming it would need a v4 format migration for a
      // label change, and the value is already a group id.
      role: { type: t.entity("group"), required: false, label: "group" },
      // In-app is always delivered whatever is stored here — the notify job adds it to
      // every notification — so this is optional rather than required: a required field
      // whose one guaranteed member cannot be ticked is a trap on older nodes.
      channels: {
        type: t.list({ kind: "primitive", of: "string" }),
        required: false,
        label: "notification type",
        choices: ["inApp", "email", "slack"],
        // What the action has always sent. An absent value means the same thing.
        defaultValue: ["inApp", "email"],
        help: "workflow-notify-channels"
      },
      subject: {
        type: t.string,
        required: true,
        label: "subject",
        template: true
      },
      // The body is prose someone reads, so a record dropped in becomes a link.
      // Deliberately not the subject: an email subject renders markdown literally.
      message: {
        type: t.string,
        required: false,
        label: "message",
        template: true,
        // Markdown: the dialect the in-app notification renderer reads.
        links: { format: "markdown" }
      },
      // The value model has no "any record" type, so the record is named in two parts.
      aboutId: {
        type: t.string,
        required: false,
        label: "about",
        help: "workflow-notify-about-record"
      },
      aboutType: {
        type: t.string,
        required: false,
        label: "kind of record",
        help: "workflow-notify-about-record"
      }
    },
    outputs: {},
    batchable: true,
    requireOneOf: [["user", "role"]]
  }),
  webhook: action({
    label: "Call an outside URL",
    permission: Permissions.Workflows.Workflows.Edit,
    inputs: {
      url: {
        type: t.string,
        required: true,
        label: "URL",
        help: "workflow-webhook-url"
      },
      method: {
        type: t.string,
        required: true,
        choices: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        defaultValue: "GET",
        label: "method",
        help: "workflow-webhook-method"
      },
      headers: {
        type: t.string,
        required: false,
        pairs: true,
        label: "headers",
        help: "workflow-webhook-headers"
      },
      body: {
        type: t.string,
        required: false,
        template: true,
        showWhen: { input: "method", equals: ["POST", "PUT", "PATCH"] },
        label: "body",
        help: "workflow-webhook-body"
      }
    },
    outputs: { status: t.number },
    batchable: true
  })
} satisfies Record<string, ActionDeclarationLike>;
