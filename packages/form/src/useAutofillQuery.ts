// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { autofillQueryKey } from "@carbon/query/cache";
import { toastError } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";

export type AutofillQueryOptions<
  Answer,
  Values extends Record<string, unknown>
> = {
  /**
   * What the person picks in this form: the item, the customer. A new key is a
   * new pick. Not what the form only reads (the order's supplier, its currency):
   * a change of that elsewhere on the page would refill the form.
   */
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
  /**
   * What the unchanged fields hold when the lookup fails, so a line never keeps
   * the price and unit of the item picked before. Without it they stay.
   */
  fallback?: {
    values: Partial<Values>;
    onFill: (patch: Partial<Values>) => void;
  };
};

/**
 * A picked value that counts its picks, for an autofill key: picking the value
 * it already holds is a new pick too.
 */
export function usePick(initial = "") {
  const [pick, setPick] = useState({ value: initial, count: 0 });
  const onPick = useCallback(
    (value: string) =>
      setPick((current) => ({ value, count: current.count + 1 })),
    []
  );
  return [pick, onPick] as const;
}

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
  onFill,
  fallback
}: AutofillQueryOptions<Answer, Values>) {
  const { t } = useLingui();
  const keyText = JSON.stringify(key);
  const openingKey = useRef(keyText);
  const hasPicked = useRef(false);
  if (keyText !== openingKey.current) hasPicked.current = true;

  const latest = useRef({ values, fields, onFill, fallback });
  latest.current = { values, fields, onFill, fallback };

  // What the fields held at the pick, and again after each fill. A field that
  // still holds it has not been changed by the person.
  const baseline = useRef<Values | null>(null);

  // The unchanged fields of `next`, which then are what the fields hold.
  const unchanged = (next: Partial<Values>) => {
    const current = latest.current.values;
    const before = baseline.current ?? current;
    const patch: Partial<Values> = {};
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) continue;
      if (!Object.is(current[name], before[name])) continue;
      patch[name as keyof Values] = value as Values[keyof Values];
    }
    baseline.current = { ...current, ...patch };
    return patch;
  };

  // An answer also depends on the document the form is in (its currency, its
  // customer), so it is this form's alone, and it is not kept after the pick.
  const instance = useId();
  const result = useQuery({
    queryKey: autofillQueryKey([...key, instance]),
    gcTime: 0,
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
    const patch = unchanged(latest.current.fields(answer));
    latest.current.onFill(patch, answer);
  }, [result.data, result.dataUpdatedAt]);

  // Once per failure: each failure is a new error object.
  useEffect(() => {
    if (!hasPicked.current || !result.isError) return;
    toastError(errorMessage ?? t`Couldn't load the details`, result.error);
    const { fallback: failed } = latest.current;
    if (failed) failed.onFill(unchanged(failed.values));
    // oxlint-disable-next-line react/exhaustive-deps -- once per error; the rest is for its toast
  }, [result.isError, result.error]);

  return { isFetching: result.isFetching, error: result.error };
}
