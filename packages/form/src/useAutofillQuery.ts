// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { autofillQueryKey } from "@carbon/query/cache";
import { toastError } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

export type AutofillQueryOptions<
  Answer,
  Values extends Record<string, unknown>
> = {
  /** The values the answer depends on, such as the picked item. A new key is a new pick. */
  key: readonly unknown[];
  /** `false` while there is nothing to look up, such as before an item is picked. */
  enabled?: boolean;
  /** Reads the answer for the current key. */
  query: () => Promise<Answer>;
  /**
   * The error toast's first line when `query` throws, for a form that needs its
   * own wording. The default is "Couldn't load the details"; the error's reason
   * always shows under it.
   */
  errorMessage?: string;
  /** What the form's fields hold now: the state the form renders them from. */
  values: Values;
  /** The values that the answer gives each field. An `undefined` value leaves its field alone. */
  fields: (answer: Answer) => Partial<Values>;
  /**
   * Writes an answer into the form's state. `patch` holds only the fields the
   * person did not change since the pick. `answer` is there for state that is
   * not a field, such as the line type.
   */
  onFill: (patch: Partial<Values>, answer: Answer) => void;
};

/**
 * Fills a form's fields from data that a pick looks up: the item's price and
 * unit on an order line, the customer's terms on an order.
 *
 * - Only the answer for the current key fills, so a late answer for an earlier
 *   pick never lands.
 * - A field the person changed since the pick keeps their value. A value typed
 *   before the pick takes the answer.
 * - The key the form opens with fills nothing, so an edit form keeps its saved
 *   values until the person picks again.
 */
export function useAutofillQuery<
  Answer,
  Values extends Record<string, unknown>
>({
  key,
  enabled = true,
  query,
  errorMessage,
  values,
  fields,
  onFill
}: AutofillQueryOptions<Answer, Values>) {
  const { t } = useLingui();
  const keyText = JSON.stringify(key);
  const openingKey = useRef(keyText);
  const hasPicked = useRef(false);
  if (keyText !== openingKey.current) hasPicked.current = true;

  const latest = useRef({ values, fields, onFill });
  latest.current = { values, fields, onFill };

  // What the fields held at the pick, and again after each fill. A field that
  // still holds it has not been changed by the person.
  const baseline = useRef<Values | null>(null);

  const result = useQuery({
    queryKey: autofillQueryKey(key),
    queryFn: query,
    enabled: enabled && hasPicked.current,
    staleTime: 0,
    retry: false,
    // An answer is a set of defaults for one pick, not data to keep fresh.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });

  // A new key is a new pick.
  useEffect(() => {
    if (hasPicked.current) baseline.current = latest.current.values;
  }, [keyText]);

  // Fill once per answer.
  useEffect(() => {
    if (!hasPicked.current || result.data === undefined) return;
    const answer = result.data;
    const current = latest.current.values;
    const before = baseline.current ?? current;
    const patch: Partial<Values> = {};
    for (const [name, value] of Object.entries(latest.current.fields(answer))) {
      if (value === undefined) continue;
      if (!Object.is(current[name], before[name])) continue;
      patch[name as keyof Values] = value as Values[keyof Values];
    }
    baseline.current = { ...current, ...patch };
    latest.current.onFill(patch, answer);
  }, [result.data, result.dataUpdatedAt]);

  // One toast per failure: each failure is a new error object.
  useEffect(() => {
    if (hasPicked.current && result.isError) {
      toastError(errorMessage ?? t`Couldn't load the details`, result.error);
    }
  }, [result.isError, result.error, errorMessage, t]);

  return { isFetching: result.isFetching, error: result.error };
}
