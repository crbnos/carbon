// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCarbon } from "@carbon/auth";
import { useAutofillQuery } from "@carbon/form";
import { getLogger } from "@carbon/logger";
import { useState } from "react";
import { useUser } from "./useUser";

const logger = getLogger("erp", "next-item-id");

/** The id after `lastId`, keeping its digit width; the first id when there is none. */
function nextItemId(prefix: string, lastId: string | null) {
  if (!lastId) return `${prefix}${(1).toString().padStart(9, "0")}`;
  const sequence = lastId.slice(prefix.length);
  const currentSequence = parseInt(sequence);
  const nextSequence = currentSequence + 1;
  return `${prefix}${nextSequence
    .toString()
    .padStart(
      sequence.length - (lastId.split(`${currentSequence}`)?.[1].length ?? 0),
      "0"
    )}`;
}

export function useNextItemId(
  table: "Part" | "Service" | "Tool" | "Material" | "Consumable"
) {
  const { company } = useUser();
  const { carbon } = useCarbon();
  const [values, setValues] = useState({ id: "" });
  // Each typed "..." is a new request, so asking twice for one prefix reads twice.
  const [request, setRequest] = useState<{
    prefix: string;
    count: number;
  } | null>(null);

  const { isFetching } = useAutofillQuery({
    key: ["next-item-id", table, request?.prefix, request?.count],
    enabled: !!request,
    query: async () => {
      const prefix = request?.prefix ?? "";
      try {
        const { data, error } = prefix
          ? await carbon.rpc("get_next_prefixed_sequence", {
              company_id: company.id,
              item_type: table,
              prefix
            })
          : await carbon.rpc("get_next_numeric_sequence", {
              company_id: company.id,
              item_type: table
            });
        if (error) throw error;
        return nextItemId(prefix, data);
      } catch (error) {
        logger.warning("Failed to get the next item id", {
          table,
          prefix,
          error
        });
        throw error;
      }
    },
    values,
    fields: (id) => ({ id }),
    onFill: (patch) => setValues((d) => ({ ...d, ...patch }))
  });

  const onIdChange = (newItemId: string) => {
    // The field keeps what was typed while the next id loads, so it never
    // shows empty (and fails validation) in the meantime.
    setValues({ id: newItemId });
    if (newItemId.endsWith("...")) {
      setRequest((r) => ({
        prefix: newItemId.slice(0, -3),
        count: (r?.count ?? 0) + 1
      }));
    }
  };

  return { id: values.id, onIdChange, loading: isFetching };
}
