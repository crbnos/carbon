// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * How a payment request's draft bill is coded when another system holds Ramp's
 * accounting connection (push-only).
 *
 * With Carbon as the ledger, the bill pays a liability Carbon already booked,
 * so its one line is coded to the payables account. In push-only, Ramp owns
 * the AP family: the system holding the connection never receives Carbon's
 * invoice journal, and the Ramp bill is its only record of the payable. Coded
 * to payables, that bill books payables on both sides and never clears the
 * account the receipt credited. Two settings change that, both off until a
 * company turns them on:
 *
 * - `codeBillsFromInvoice`: the bill carries the invoice's posted journal,
 *   less its payables line, and a negative line for the deposits applied to
 *   it, so a request's bills together clear what the invoice booked.
 * - `billDefaultCoding`: one option of the holder's own fields in Ramp (a
 *   department, say) put on every line that does not already select that field.
 */

import { round } from "@carbon/database/precision";
import type { SpendBillLine, SpendPushedCoding } from "../../spend/bill-source";
import { scaleLinesToTotal } from "./allocation";
import type { RampClient } from "./client";
import {
  buildLineCodingSelections,
  type RampCodingWriteSelection
} from "./coding";
import {
  decodeRampDefaultCoding,
  encodeRampDefaultCoding
} from "./default-coding";
import { readRampSyncGate } from "./models";
import { rampOwnsCodingSurface } from "./modes";

export {
  decodeRampDefaultCoding,
  encodeRampDefaultCoding
} from "./default-coding";

/** What the two push-only settings ask of a request's bill. */
export type RampBillCoding = {
  fromInvoice: boolean;
  defaults: RampCodingWriteSelection[];
};

/** Neither setting on: the bill is coded as before. */
export const RAMP_BILL_CODING_OFF: RampBillCoding = {
  fromInvoice: false,
  defaults: []
};

export const RAMP_BILL_CODING_SETTINGS = {
  fromInvoice: "codeBillsFromInvoice",
  defaultCoding: "billDefaultCoding"
} as const;

/**
 * The bill coding a stored Ramp install asks for.
 *
 * Off unless the install is push-only: a value kept from an earlier push-only
 * install never changes how Carbon codes the bills it books itself. A missing
 * value is off, so an install that predates the settings sends what it sent.
 */
export function readRampBillCoding(raw: unknown): RampBillCoding {
  if (rampOwnsCodingSurface(readRampSyncGate(raw))) return RAMP_BILL_CODING_OFF;
  const stored = (raw ?? {}) as Record<string, unknown>;
  const fromInvoice = stored[RAMP_BILL_CODING_SETTINGS.fromInvoice];
  const selection = decodeRampDefaultCoding(
    stored[RAMP_BILL_CODING_SETTINGS.defaultCoding]
  );
  return {
    fromInvoice: fromInvoice === true || fromInvoice === "true",
    defaults: selection ? [selection] : []
  };
}

/** Adds each default whose field the line does not already select. */
function withDefaultCoding(
  selections: RampCodingWriteSelection[],
  defaults: readonly RampCodingWriteSelection[]
): RampCodingWriteSelection[] {
  const chosen = new Set(selections.map((s) => s.field_external_id));
  return [
    ...selections,
    ...defaults.filter((d) => !chosen.has(d.field_external_id))
  ];
}

type RampDraftBillLine = {
  memo?: string;
  amount: number;
  accounting_field_selections: RampCodingWriteSelection[];
};

/** What an invoice request's bill is coded from when the install codes bills from the invoice. */
export type RampInvoiceCoding = {
  /** The invoice's posted journal less its payables line, in document currency. */
  lines: SpendBillLine[];
  decimalPlaces: number;
  /**
   * The deposits applied to the invoice. The other system booked each as a
   * supplier prepayment from its own Ramp bill, so the invoice's bills release
   * them there.
   */
  prepayment: { amount: number; accountId: string | null };
  /** What the invoice's requests numbered before this one ask for, cancelled ones aside. */
  requestedBefore: number;
};

export type RampRequestBill = {
  lineItems: RampDraftBillLine[];
  /**
   * The account of each line Ramp would receive uncoded: none in the system
   * holding Ramp's seat matches it. Null for a line with no account.
   */
  uncodedAccountIds: Array<string | null>;
};

export const RAMP_DEPOSITS_APPLIED_MEMO = "Deposits applied";

/**
 * The share of an invoice's coded lines one request pays.
 *
 * Allocated cumulatively: the share of everything requested through this
 * request, less the share of what the earlier requests asked for. Requests
 * that together pay the invoice book its lines exactly, where rounding each
 * request on its own would drift by a cent per line per request.
 */
function invoiceRequestLines(
  invoice: RampInvoiceCoding,
  amount: number
): SpendBillLine[] {
  const { lines, decimalPlaces, prepayment, requestedBefore } = invoice;
  if (lines.length === 0) {
    throw new Error(
      "The invoice's posted journal has no lines to code the bill with"
    );
  }
  const coded: SpendBillLine[] =
    round(prepayment.amount, decimalPlaces) > 0
      ? [
          ...lines,
          {
            memo: RAMP_DEPOSITS_APPLIED_MEMO,
            amount: -prepayment.amount,
            accountId: prepayment.accountId,
            costCenterId: null,
            projectId: null
          }
        ]
      : lines;
  const before = scaleLinesToTotal(coded, requestedBefore, decimalPlaces);
  const through = scaleLinesToTotal(
    coded,
    requestedBefore + amount,
    decimalPlaces
  );
  return coded
    .map((line, index) => ({
      ...line,
      amount: round(
        through[index]!.amount - before[index]!.amount,
        decimalPlaces
      )
    }))
    .filter((line) => line.amount !== 0);
}

/**
 * The lines of one request's draft bill.
 *
 * With `invoice`, the request's share of the invoice's costed lines and of its
 * applied deposits (see `invoiceRequestLines`). A line the share leaves at
 * zero is dropped. Without it, one line for the request coded to `accountId`
 * (payables or prepayment).
 */
export function buildRequestBillLines(args: {
  request: {
    amount: number;
    description: string | null;
    accountId: string | null;
  };
  invoice: RampInvoiceCoding | null;
  pushed: SpendPushedCoding;
  defaults: readonly RampCodingWriteSelection[];
}): RampRequestBill {
  const { request, invoice, pushed, defaults } = args;
  const lines: SpendBillLine[] = invoice
    ? invoiceRequestLines(invoice, request.amount)
    : [
        {
          memo: request.description ?? undefined,
          amount: request.amount,
          accountId: request.accountId,
          costCenterId: null,
          projectId: null
        }
      ];
  const uncoded = new Set<string | null>();
  for (const line of lines) {
    if (!line.accountId || !pushed.pushedAccountIds.has(line.accountId)) {
      uncoded.add(line.accountId);
    }
  }
  return {
    lineItems: lines.map((line) => ({
      memo: line.memo,
      amount: line.amount,
      accounting_field_selections: withDefaultCoding(
        buildLineCodingSelections(line, pushed),
        defaults
      )
    })),
    uncodedAccountIds: [...uncoded]
  };
}

const RAMP_DEFAULT_CODING_MAX_OPTIONS = 200;

/**
 * The Default coding picker's choices: Ramp's options, plus the saved value
 * when they lack it, so a save cannot clear it unseen. `read`: whether Ramp
 * answered; when it did, a saved value it no longer offers is marked, as Ramp
 * refuses a whole bill that selects an option it does not know.
 */
export function rampDefaultCodingChoices(
  options: Array<{ value: string; label: string }>,
  saved: unknown,
  read: boolean
): Array<{ value: string; label: string }> {
  const coding = decodeRampDefaultCoding(saved);
  if (
    !coding ||
    typeof saved !== "string" ||
    options.some((option) => option.value === saved)
  ) {
    return options;
  }
  const ids = `${coding.field_external_id}: ${coding.field_option_external_id}`;
  return [
    ...options,
    { value: saved, label: read ? `Not in Ramp: ${ids}` : ids }
  ];
}

type FieldLister = Pick<
  RampClient,
  "listAccountingFields" | "listAccountingFieldOptions"
>;

/**
 * Every option the `billDefaultCoding` setting can name: each visible option
 * of each active single-choice field the holder of Ramp's connection published,
 * labelled `Field: option`. Ramp's own account field is not among them, nor a
 * field set on the bill only (`is_splittable: false`), which a line cannot
 * carry.
 *
 * A field with more than {@link RAMP_DEFAULT_CODING_MAX_OPTIONS} options is
 * left out: a list cut short would offer some of its values and not others.
 */
export async function listRampDefaultCodingOptions(
  client: FieldLister
): Promise<Array<{ value: string; label: string }>> {
  const fields: Array<{ id: string; rampId: string; name: string }> = [];
  for await (const page of client.listAccountingFields()) {
    for (const field of page) {
      const { input_type: inputType, is_splittable: isSplittable } = field as {
        input_type?: unknown;
        is_splittable?: unknown;
      };
      if (
        !field.id ||
        !field.ramp_id ||
        field.is_active === false ||
        inputType !== "SINGLE_CHOICE" ||
        isSplittable === false
      ) {
        continue;
      }
      fields.push({
        id: field.id,
        rampId: field.ramp_id,
        name: field.display_name || field.name || field.id
      });
    }
  }

  const perField = await Promise.all(
    fields.map(async (field) => {
      const fieldOptions: Array<{ value: string; label: string }> = [];
      for await (const page of client.listAccountingFieldOptions({
        field_id: field.rampId
      })) {
        for (const option of page) {
          if (
            !option.id ||
            option.is_active === false ||
            option.visibility === "HIDDEN"
          ) {
            continue;
          }
          fieldOptions.push({
            value: encodeRampDefaultCoding({
              field_external_id: field.id,
              field_option_external_id: option.id
            }),
            label: `${field.name}: ${option.display_name || option.value || option.id}`
          });
        }
        if (fieldOptions.length > RAMP_DEFAULT_CODING_MAX_OPTIONS) return [];
      }
      return fieldOptions;
    })
  );
  const options = perField.flat();
  return options.sort((a, b) => a.label.localeCompare(b.label));
}
