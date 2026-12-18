// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  invoiceAutomations,
  rentalTermFields
} from "~/modules/sales/sales.models";

// The properties panel: one term, or the invoicing intent, by id.
const propertyForm = z.object({
  id: z.string(),
  intent: zfd.text(z.string().optional()),
  field: zfd.text(z.string().optional()),
  value: z.string().nullish()
});

/**
 * One property of a rental agreement, saved from its properties panel.
 * Invoicing, payment terms and tax percent stay editable while Active; every
 * other field is a Draft term.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(propertyForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { id, intent, field, value } = input.data;
  const { api } = await authorize(args.request);
  // Each operation checks the value it is given against its own choices.
  if (intent === "invoiceAutomation") {
    // Empty is the company's setting.
    const invoiceAutomation = z
      .enum(invoiceAutomations)
      .nullable()
      .safeParse(value || null);
    if (!invoiceAutomation.success) {
      return { error: { message: "Invalid invoice automation" }, data: null };
    }
    return api.sales.setRentalInvoiceAutomation({
      id,
      invoiceAutomation: invoiceAutomation.data
    });
  }
  const term = rentalTermFields.find((name) => name === field);
  if (!term) {
    return { error: { message: "Invalid rental agreement term" }, data: null };
  }
  return api.sales.setRentalAgreementTerm({ id, field: term, value });
}
