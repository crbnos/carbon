// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The one label an invoice reads as: `sales_invoice_state`, which the
// salesInvoices view's "state", "needsReview" and "scheduled" all read.
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";

type Fields = {
  status?: string;
  postingDate?: string | null;
  automationHoldReason?: string;
  automateOn?: string;
  sentAt?: string;
  sendVia?: string;
  sendError?: string;
  /** Minutes before now the send was queued. */
  queuedMinutesAgo?: number;
};

const POSTED = { status: "Submitted", postingDate: "2026-12-01" };
const DRAFT = { status: "Draft", postingDate: null };
const SENT_AT = "2026-12-02T09:00:00Z";

describe("sales_invoice_state", () => {
  test.for<[string, string, Fields, string | null]>([
    ["a Draft", "Draft", DRAFT, null],
    [
      "a Draft held by automation",
      "Needs Review",
      { ...DRAFT, automationHoldReason: "A sales rule objects" },
      null
    ],
    [
      "a Draft a person chose to post",
      "Draft",
      { ...DRAFT, automationHoldReason: "Drafted to post by hand" },
      null
    ],
    [
      "a Draft made early before one could be scheduled",
      "Draft",
      {
        ...DRAFT,
        automationHoldReason: "Created early: review and post it yourself"
      },
      null
    ],
    [
      "a Draft the daily run posts on a day",
      "Scheduled",
      { ...DRAFT, automateOn: "2027-01-25" },
      "Post and Email"
    ],
    [
      "a scheduled Draft with a hold",
      "Needs Review",
      { ...DRAFT, automateOn: "2027-01-25", automationHoldReason: "Charges" },
      "Post and Email"
    ],
    // The daily run reads the agreement's Invoicing when it runs, so the state does too.
    [
      "a scheduled Draft once its agreement is Draft Only",
      "Draft",
      { ...DRAFT, automateOn: "2027-01-25" },
      "Draft Only"
    ],
    [
      "a scheduled Draft once its agreement is Manual",
      "Draft",
      { ...DRAFT, automateOn: "2027-01-25" },
      "Manual"
    ],
    [
      "a post left Pending",
      "Pending",
      { status: "Pending", postingDate: null },
      null
    ],
    [
      "a voided invoice, even one sent",
      "Voided",
      { ...POSTED, status: "Voided", sentAt: SENT_AT },
      null
    ],
    ["a posted invoice with no send", "Posted", POSTED, null],
    [
      "a send queued a minute ago",
      "Sending",
      { ...POSTED, queuedMinutesAgo: 1 },
      null
    ],
    [
      "a send queued 14 minutes ago",
      "Sending",
      { ...POSTED, queuedMinutesAgo: 14 },
      null
    ],
    [
      "a send nothing ended within 15 minutes",
      "Not sent",
      { ...POSTED, queuedMinutesAgo: 16 },
      null
    ],
    [
      "a failed send",
      "Not sent",
      { ...POSTED, sendError: "550 mailbox unavailable" },
      null
    ],
    [
      "a failed send with no message",
      "Not sent",
      { ...POSTED, sendError: "" },
      null
    ],
    [
      "a queued send beside an older error",
      "Sending",
      { ...POSTED, queuedMinutesAgo: 1, sendError: "550" },
      null
    ],
    ["a stamped send", "Emailed", { ...POSTED, sentAt: SENT_AT }, null],
    [
      "a stamped send beside a queue and an error",
      "Emailed",
      { ...POSTED, sentAt: SENT_AT, queuedMinutesAgo: 1, sendError: "550" },
      null
    ],
    [
      "a send stamped Stripe",
      "Sent via Stripe",
      { ...POSTED, sentAt: SENT_AT, sendVia: "Stripe" },
      null
    ],
    [
      "a paid invoice that was emailed",
      "Emailed",
      { ...POSTED, status: "Paid", sentAt: SENT_AT },
      null
    ]
  ])("%s reads %s", async ([, state, fields, automation], { db }) => {
    const { queuedMinutesAgo, ...columns } = fields;
    const { rows } = await sql<{ state: string }>`
      SELECT sales_invoice_state(
        jsonb_populate_record(
          null::"salesInvoice",
          ${JSON.stringify(columns)}::jsonb || jsonb_build_object(
            'sendQueuedAt',
            now() - make_interval(mins => ${queuedMinutesAgo ?? null}::int)
          )
        ),
        ${automation}::"invoiceAutomation"
      ) AS state
    `.execute(db);
    expect(rows[0]?.state).toBe(state);
  });
});
