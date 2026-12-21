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

/** Read the same serialized values in the browser and in the action.
 * A checked switch follows its hidden empty fallback. Last value wins. */
export function customFieldValues(form: FormData) {
  const values: Record<string, string> = {};
  for (const [key, value] of form) {
    if (key.startsWith("custom-") && typeof value === "string") {
      values[key] = value;
    }
  }
  return values;
}

/** Creates keep defaults. Edits omit unchanged controls so a stale form cannot
 * undo someone else's change. A form without originals submits every control. */
export const setCustomFields = (
  formData: FormData,
  { isCreate = false }: { isCreate?: boolean } = {}
): Record<string, string> => {
  const fields: [string, string][] = [];
  for (const [key, value] of Object.entries(customFieldValues(formData))) {
    const id = key.slice("custom-".length);
    if (!id.trim()) continue;
    if (!isCreate && formData.get(`original-${key}`) === value) continue;
    fields.push([id, value]);
  }
  return Object.fromEntries(fields);
};
