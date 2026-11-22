// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";

/**
 * The form a pasted (non-OAuth) workflow connection is entered through, as plain
 * data. The server builds it from the piece's own auth declaration
 * (`credentialFields`, `@carbon/jobs/integrations`) — piece code never reaches the
 * browser — and the browser renders it. Both sides validate with
 * `credentialSchema`, so the form and the save cannot disagree about what is
 * required.
 *
 * Browser-safe: zod only.
 */

export type CredentialFieldKind =
  | "secret"
  | "text"
  | "textarea"
  | "number"
  | "checkbox"
  | "select"
  | "multiselect";

export type CredentialField =
  | {
      key: string;
      kind: CredentialFieldKind;
      label: string;
      description?: string;
      required: boolean;
      /** `select` / `multiselect` only. Each `value` is the option's value as
       * text; `credentialValue` maps it back to the piece's own value. */
      options?: { label: string; value: string }[];
    }
  /** Help text the piece shows between fields (`MARKDOWN`). No value. */
  | { key: string; kind: "help"; text: string };

/** The auth kinds a company fills in, and what the stored value looks like. */
export type PastedCredentialType = "SECRET_TEXT" | "BASIC_AUTH" | "CUSTOM_AUTH";

export interface CredentialForm {
  type: PastedCredentialType;
  fields: CredentialField[];
}

/** Form field names carry this prefix, so a piece prop named `name` or `intent`
 * cannot collide with the form's own fields. */
export const CREDENTIAL_FIELD_PREFIX = "credential_";

export function credentialFieldName(key: string): string {
  return `${CREDENTIAL_FIELD_PREFIX}${key}`;
}

function isValueField(
  field: CredentialField
): field is Extract<CredentialField, { required: boolean }> {
  return field.kind !== "help";
}

/** What one field holds once parsed from the form. */
function fieldSchema(field: Extract<CredentialField, { required: boolean }>) {
  switch (field.kind) {
    case "checkbox":
      // An unchecked box sends nothing; a checked one sends "on" or "true".
      return z
        .union([z.literal("on"), z.literal("true"), z.literal("false")])
        .optional()
        .transform((value) => value === "on" || value === "true");
    case "multiselect": {
      const list = z
        .union([z.string(), z.array(z.string())])
        .optional()
        .transform((value) =>
          value === undefined ? [] : Array.isArray(value) ? value : [value]
        )
        .transform((values) => values.filter((v) => v !== ""));
      return field.required
        ? list.refine((values) => values.length > 0, {
            message: `${field.label} is required`
          })
        : list;
    }
    case "number": {
      const text = z.string().trim().optional();
      return text
        .refine(
          (value) =>
            value === undefined ||
            value === "" ||
            Number.isFinite(Number(value)),
          { message: `${field.label} must be a number` }
        )
        .refine((value) => !field.required || (value ?? "") !== "", {
          message: `${field.label} is required`
        })
        .transform((value) =>
          value === undefined || value === "" ? undefined : Number(value)
        );
    }
    default: {
      // A secret is kept exactly as typed apart from surrounding whitespace,
      // which a paste from a dashboard often carries.
      const text = z.string().trim().optional();
      return text
        .refine((value) => !field.required || (value ?? "") !== "", {
          message: `${field.label} is required`
        })
        .transform((value) => (value === "" ? undefined : value));
    }
  }
}

/**
 * The zod schema for a credential form, keyed by the prefixed field names. The
 * form validates with it in the browser and the save action with it on the
 * server.
 */
export function credentialSchema(form: CredentialForm) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const field of form.fields) {
    if (isValueField(field))
      shape[credentialFieldName(field.key)] = fieldSchema(field);
  }
  return z.object(shape);
}

/**
 * The raw value the piece expects (and `validate` receives), from the parsed form:
 * a string for `SECRET_TEXT`, `{ username, password }` for `BASIC_AUTH`, the props
 * object for `CUSTOM_AUTH`. A select's text value maps back to its option's own
 * value; an empty optional field is left out, as a piece branches on `undefined`.
 */
export function credentialValue(
  form: CredentialForm,
  parsed: Record<string, unknown>,
  /** The piece's own option values, by field key then option text. */
  optionValues: Record<string, Record<string, unknown>> = {}
): unknown {
  const values: Record<string, unknown> = {};
  for (const field of form.fields) {
    if (!isValueField(field)) continue;
    const value = parsed[credentialFieldName(field.key)];
    if (value === undefined) continue;
    const own = optionValues[field.key];
    if (own !== undefined && field.kind === "select") {
      values[field.key] = own[String(value)] ?? value;
    } else if (own !== undefined && field.kind === "multiselect") {
      values[field.key] = (value as string[]).map((v) => own[v] ?? v);
    } else {
      values[field.key] = value;
    }
  }
  if (form.type === "SECRET_TEXT") return values.secret_text;
  return values;
}
