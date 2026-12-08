// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useFieldArray as useRvfFieldArray } from "@rvf/react";
import type React from "react";
import { useMemo } from "react";

export type FieldArrayValidationBehavior = "onChange" | "onSubmit";

export type FieldArrayValidationBehaviorOptions = {
  initial: FieldArrayValidationBehavior;
  whenSubmitted: FieldArrayValidationBehavior;
};

export type FieldArrayItem<T> = {
  /**
   * The value of the item when it was added.
   * Use it as the default value of the item's inputs.
   */
  defaultValue: T;
  /**
   * A unique key for the item.
   * Use this as the key prop when rendering the item.
   */
  key: string;
};

export type FieldArrayHelpers<Item = any> = {
  push: (item: Item) => void;
  swap: (indexA: number, indexB: number) => void;
  move: (from: number, to: number) => void;
  insert: (index: number, value: Item) => void;
  unshift: (value: Item) => void;
  remove: (index: number) => void;
  pop: () => void;
  replace: (index: number, value: Item) => void;
};

export type UseFieldArrayOptions = {
  validationBehavior?: Partial<FieldArrayValidationBehaviorOptions>;
};

export function useFieldArray<Item = any>(
  name: string,
  { validationBehavior }: UseFieldArrayOptions = {}
) {
  const array = useRvfFieldArray<Item[]>(name, {
    validationBehavior: {
      initial: "onSubmit",
      whenSubmitted: "onChange",
      ...validationBehavior
    }
  });

  const items = array.map((key, item) => ({
    key,
    defaultValue: item.value() as Item
  }));

  const helpers = useMemo<FieldArrayHelpers<Item>>(
    () => ({
      push: (item) => void array.push(item),
      swap: (a, b) => void array.swap(a, b),
      move: (from, to) => void array.move(from, to),
      insert: (index, value) => void array.insert(index, value),
      unshift: (value) => void array.unshift(value),
      remove: (index) => void array.remove(index),
      pop: () => void array.pop(),
      replace: (index, value) => void array.replace(index, value)
    }),
    [array]
  );

  return [items, helpers, array.error() ?? undefined] as [
    items: FieldArrayItem<Item>[],
    helpers: FieldArrayHelpers<Item>,
    error: string | undefined
  ];
}

export type FieldArrayProps<Item> = {
  name: string;
  children: (
    items: FieldArrayItem<Item>[],
    helpers: FieldArrayHelpers<Item>,
    error: string | undefined
  ) => React.ReactNode;
  validationBehavior?: FieldArrayValidationBehaviorOptions;
};

export function FieldArray<Item = any>({
  name,
  children,
  validationBehavior
}: FieldArrayProps<Item>) {
  const [items, helpers, error] = useFieldArray<Item>(name, {
    validationBehavior
  });
  return <>{children(items, helpers, error)}</>;
}
