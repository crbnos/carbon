// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { validator } from "@carbon/form";
import type { ActionFunctionArgs } from "react-router";
import { z } from "zod";
import { zfd } from "zod-form-data";
import {
  contractTermFields,
  customerContractResearchFields,
  customerContractTypes
} from "~/modules/sales/sales.models";
import { inheritableInvoiceAutomations } from "~/modules/settings/settings.models";

// The properties panel: one term, or the type or invoicing intent, by id.
const propertyForm = z.object({
  id: z.string(),
  intent: zfd.text(z.string().optional()),
  field: zfd.text(z.string().optional()),
  value: z.string().nullish()
});

/**
 * One property of a contract, saved from its properties panel. The type and
 * the invoicing mode stay editable while Active; every other field is a term.
 */
export async function action(args: ActionFunctionArgs) {
  const input = await validator(propertyForm).request(args);
  if ("invalid" in input) return input.invalid;
  const { id, intent, field, value } = input.data;
  const { api } = await authorize(args.request);

  if (intent === "invoiceAutomation") {
    // Empty is the company's setting.
    const invoiceAutomation = z
      .enum(inheritableInvoiceAutomations)
      .nullable()
      .safeParse(value || null);
    if (!invoiceAutomation.success) {
      return { error: { message: "Invalid invoice automation" }, data: null };
    }
    return api.sales.setContractInvoiceAutomation({
      id,
      invoiceAutomation: invoiceAutomation.data
    });
  }
  if (intent === "contractType") {
    const contractType = z.enum(customerContractTypes).safeParse(value);
    if (!contractType.success) {
      return { error: { message: "Invalid contract type" }, data: null };
    }
    return api.sales.setContractType({ id, contractType: contractType.data });
  }
  // R&D tax (Government Contracting 5d): tax facts, not terms, so they
  // change in any status. Funded research "" is the default (null).
  if (intent === "researchFlag") {
    const flag = customerContractResearchFields.find((name) => name === field);
    if (
      !flag ||
      (value !== "true" && value !== "false" && value !== "") ||
      (value === "" && flag !== "researchFunded")
    ) {
      return { error: { message: "Invalid research flag" }, data: null };
    }
    return api.sales.updateContractResearchFlags({
      id,
      [flag]: value === "" ? null : value === "true"
    });
  }
  const term = contractTermFields.find((name) => name === field);
  if (!term) {
    return { error: { message: "Invalid contract term" }, data: null };
  }
  return api.sales.setContractTerm({ id, field: term, value });
}
