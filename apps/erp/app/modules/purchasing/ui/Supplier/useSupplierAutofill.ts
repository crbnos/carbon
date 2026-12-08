// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { useAutofillQuery } from "@carbon/form";
import type { Dispatch, SetStateAction } from "react";

type SupplierFields = {
  id: string | undefined;
  currencyCode: string | undefined;
  supplierContactId: string | undefined;
};

/**
 * Picking a supplier fills its currency and purchasing contact. A field the
 * person changed since the pick keeps their value.
 */
export function useSupplierAutofill<Supplier extends SupplierFields>(
  supplier: Supplier,
  setSupplier: Dispatch<SetStateAction<Supplier>>
) {
  const { carbon } = useCarbon();
  return useAutofillQuery<
    { currencyCode: string | null; purchasingContactId: string | null },
    SupplierFields
  >({
    key: ["supplier-defaults", supplier.id],
    enabled: Boolean(supplier.id),
    query: async () => {
      const { data, error } = await carbon
        .from("supplier")
        .select("currencyCode, purchasingContactId")
        .eq("id", supplier.id ?? "")
        .single();
      if (error) throw error;
      return data;
    },
    values: supplier,
    fields: (answer) => ({
      currencyCode: answer.currencyCode ?? undefined,
      supplierContactId: answer.purchasingContactId ?? undefined
    }),
    onFill: (patch) => setSupplier((current) => ({ ...current, ...patch }))
  });
}
