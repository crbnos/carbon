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
 *   less its payables line, scaled to the request.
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
import { resolveRampMode } from "./modes";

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

/** The setting value naming one option of one Ramp field. */
export function encodeRampDefaultCoding(
  selection: RampCodingWriteSelection
): string {
  return JSON.stringify([
    selection.field_external_id,
    selection.field_option_external_id
  ]);
}

/** The option a stored setting value names, or null for a blank or unreadable one. */
export function decodeRampDefaultCoding(
  value: unknown
): RampCodingWriteSelection | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    parsed.some((part) => typeof part !== "string" || part === "")
  ) {
    return null;
  }
  return {
    field_external_id: parsed[0] as string,
    field_option_external_id: parsed[1] as string
  };
}

/**
 * The bill coding a stored Ramp install asks for.
 *
 * Off unless the install is push-only: a value kept from an earlier push-only
 * install never changes how Carbon codes the bills it books itself. A missing
 * value is off, so an install that predates the settings sends what it sent.
 */
export function readRampBillCoding(raw: unknown): RampBillCoding {
  const stored = (raw ?? {}) as Record<string, unknown>;
  const syncMode = stored.syncMode;
  if (
    resolveRampMode({
      syncMode:
        syncMode === "provider" || syncMode === "push-only"
          ? syncMode
          : undefined
    }) !== "push-only"
  ) {
    return RAMP_BILL_CODING_OFF;
  }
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

/**
 * The lines of one request's draft bill.
 *
 * With `invoiceLines`, the invoice's costed lines scaled to the request: a
 * request for part of an invoice books that share of each line, and the lines
 * add up to the request exactly. A line the scaling leaves at zero is dropped.
 * Without them, one line for the request coded to `accountId` (payables or
 * prepayment).
 */
export function buildRequestBillLines(args: {
  request: {
    amount: number;
    description: string | null;
    accountId: string | null;
  };
  invoiceLines: { lines: SpendBillLine[]; decimalPlaces: number } | null;
  pushed: SpendPushedCoding;
  defaults: readonly RampCodingWriteSelection[];
}): RampDraftBillLine[] {
  const { request, invoiceLines, pushed, defaults } = args;
  if (!invoiceLines) {
    return [
      {
        memo: request.description ?? undefined,
        amount: request.amount,
        accounting_field_selections: withDefaultCoding(
          buildLineCodingSelections(
            {
              accountId: request.accountId,
              costCenterId: null,
              projectId: null
            },
            pushed
          ),
          defaults
        )
      }
    ];
  }
  const { lines, decimalPlaces } = invoiceLines;
  if (lines.length === 0) {
    throw new Error(
      "The invoice's posted journal has no lines to code the bill with"
    );
  }
  return scaleLinesToTotal(lines, request.amount, decimalPlaces)
    .filter((line) => round(line.amount, decimalPlaces) !== 0)
    .map((line) => ({
      memo: line.memo,
      amount: line.amount,
      accounting_field_selections: withDefaultCoding(
        buildLineCodingSelections(line, pushed),
        defaults
      )
    }));
}

const RAMP_DEFAULT_CODING_MAX_OPTIONS = 200;

type FieldLister = Pick<
  RampClient,
  "listAccountingFields" | "listAccountingFieldOptions"
>;

/**
 * Every option the `billDefaultCoding` setting can name: each visible option
 * of each active single-choice field the holder of Ramp's connection published,
 * labelled `Field: option`. Ramp's own account field is not among them.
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
      const inputType = (field as { input_type?: unknown }).input_type;
      if (
        !field.id ||
        !field.ramp_id ||
        field.is_active === false ||
        inputType !== "SINGLE_CHOICE"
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

  const options: Array<{ value: string; label: string }> = [];
  for (const field of fields) {
    const fieldOptions: Array<{ value: string; label: string }> = [];
    let tooMany = false;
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
      if (fieldOptions.length > RAMP_DEFAULT_CODING_MAX_OPTIONS) {
        tooMany = true;
        break;
      }
    }
    if (!tooMany) options.push(...fieldOptions);
  }
  return options.sort((a, b) => a.label.localeCompare(b.label));
}
