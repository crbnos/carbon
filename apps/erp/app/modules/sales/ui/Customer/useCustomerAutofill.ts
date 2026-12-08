// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { useAutofillQuery } from "@carbon/form";
import type { Dispatch, SetStateAction } from "react";

type CustomerFields = {
  id: string | undefined;
  currencyCode: string | undefined;
  customerContactId: string | undefined;
  customerLocationId: string | undefined;
};

/**
 * Picking a customer fills its currency, sales contact and shipping location.
 * A field the person changed since the pick keeps their value.
 */
export function useCustomerAutofill<Customer extends CustomerFields>(
  customer: Customer,
  setCustomer: Dispatch<SetStateAction<Customer>>
) {
  const { carbon } = useCarbon();
  return useAutofillQuery<
    {
      currencyCode: string | null;
      salesContactId: string | null;
      customerShipping: { shippingCustomerLocationId: string | null }[] | null;
    },
    CustomerFields
  >({
    key: ["customer-defaults", customer.id],
    enabled: Boolean(customer.id),
    query: async () => {
      const { data, error } = await carbon
        .from("customer")
        .select(
          "currencyCode, salesContactId, customerShipping!customerShipping_customerId_fkey(shippingCustomerLocationId)"
        )
        .eq("id", customer.id ?? "")
        .single();
      if (error) throw error;
      return data;
    },
    values: customer,
    fields: (answer) => ({
      currencyCode: answer.currencyCode ?? undefined,
      customerContactId: answer.salesContactId ?? undefined,
      customerLocationId:
        answer.customerShipping?.[0]?.shippingCustomerLocationId ?? undefined
    }),
    onFill: (patch) => setCustomer((current) => ({ ...current, ...patch }))
  });
}
