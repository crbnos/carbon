// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useIsomorphicLayoutEffect } from "@carbon/react";
import { useFormContext as useRvfFormContext } from "@rvf/react";
import { useRef } from "react";
import { useControlField } from "../hooks";

/**
 * The value of a field whose component also takes a `value` prop.
 *
 * The prop shows from the first render, and the store gets it before paint.
 * So the shown value, the posted value and the store always agree. Writing
 * the prop marks the field neither touched nor dirty: code set it, not the
 * user. A later change of the prop writes the new value the same way.
 *
 * `includeEmpty` also follows an empty prop (`undefined` or `null`). Without
 * it, an empty prop leaves the field's value to the store.
 */
export function useControlFieldWithValue<T>(
  name: string,
  value: T | null | undefined,
  { includeEmpty = false }: { includeEmpty?: boolean } = {}
) {
  const [stored, setStored] = useControlField<T>(name);
  const form = useRvfFormContext<any>();
  const follows = includeEmpty || (value !== null && value !== undefined);
  const written = useRef<{ value: T | null | undefined } | null>(null);
  const isPending =
    follows && (written.current === null || written.current.value !== value);

  useIsomorphicLayoutEffect(() => {
    if (!follows) return;
    written.current = { value };
    if (form.transient.value(name) !== value) form.setValue(name, value);
  }, [follows, form, name, value]);

  return [isPending ? (value as T) : stored, setStored] as const;
}
