// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Json } from "@carbon/database";

const emailRegex = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,4}$/i;

export const isValidEmail = (email: string) => {
  return emailRegex.test(email);
};

export const getCustomFields = (
  fields?: Json
): Record<string, string | number | boolean> => {
  if (!fields || typeof fields !== "object" || fields === null) return {};
  return Object.entries(fields).reduce<
    Record<string, string | number | boolean>
  >((acc, [key, value]) => {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      acc[`custom-${key}`] = value;
    }
    return acc;
  }, {});
};

/**
 * Read a repeated/array form field straight off raw FormData, tolerating both the plain
 * repeated name ("field") and the bracket-indexed names our MultiSelect emits ("field[0]",
 * "field[1]", ...). Used where the value is read outside the zod validator (e.g. the
 * tier-agnostic operationToolValidator) — the validator itself decodes brackets via
 * objectFromPathEntries, but formData.getAll does not.
 */
export const getFormDataArray = (
  formData: FormData,
  name: string
): string[] => {
  const out: string[] = [];
  const prefix = `${name}[`;
  for (const [key, value] of formData.entries()) {
    if (
      (key === name || key.startsWith(prefix)) &&
      typeof value === "string" &&
      value.length > 0
    ) {
      out.push(value);
    }
  }
  return out;
};

/**
 * Only form saves and operations that promise a partial update opt in.
 * apply_custom_field_patch consumes the marker before the row is stored.
 */
export function customFieldPatch<T extends Json>(fields: Record<string, T>) {
  return { ...fields, "$carbon:customFields": "patch-v1" };
}

/** Collect only the custom fields submitted by this form. */
export const setCustomFields = (
  formData: FormData
): Record<string, string | number | boolean> => {
  const result: Record<string, string> = {};
  for (const [key, value] of formData) {
    if (key.startsWith("custom-") && typeof value === "string") {
      result[key.slice("custom-".length)] = value;
    }
  }
  return customFieldPatch(result);
};
