// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  CredentialField,
  CredentialForm
} from "@carbon/ee/integrations/credential-fields";
import { getPiecePastedAuth } from "./registry";
import type { PastedAuthDeclaration, PieceProperty } from "./types";

/**
 * The credential form of a piece that signs in with a pasted credential, built
 * from the piece's own auth declaration, plus the check the piece runs on it
 * before Carbon stores it. Server-only: it loads piece code.
 */

/** How long a piece's `validate` may take before the save is refused. */
export const CREDENTIAL_VALIDATE_TIMEOUT_MS = 10_000;

export interface PieceCredentialForm {
  form: CredentialForm;
  /** Each select field's own option values, by field key then option text: the
   * form carries text, the piece expects its own value back. */
  optionValues: Record<string, Record<string, unknown>>;
}

/** The custom-auth prop types a credential form can render, and how. Everything
 * the framework allows in `CUSTOM_AUTH` is here; anything else is refused. */
const CUSTOM_FIELD_KIND: Record<string, CredentialField["kind"]> = {
  SHORT_TEXT: "text",
  LONG_TEXT: "textarea",
  SECRET_TEXT: "secret",
  NUMBER: "number",
  CHECKBOX: "checkbox",
  STATIC_DROPDOWN: "select",
  STATIC_MULTI_SELECT_DROPDOWN: "multiselect",
  MARKDOWN: "help"
};

export class UnmappableCredentialFieldError extends Error {
  constructor(piece: string, key: string, type: string) {
    super(
      `${piece}'s credential field "${key}" is a ${type}, which a credential form cannot show.`
    );
    this.name = "UnmappableCredentialFieldError";
  }
}

function staticOptions(property: PieceProperty) {
  const options = property.options;
  if (options === undefined || typeof options === "function") return [];
  return options.options;
}

function customField(
  pieceName: string,
  key: string,
  property: PieceProperty
): { field: CredentialField; own?: Record<string, unknown> } {
  const kind = CUSTOM_FIELD_KIND[property.type];
  if (kind === undefined) {
    throw new UnmappableCredentialFieldError(pieceName, key, property.type);
  }
  const label = property.displayName ?? key;
  if (kind === "help") {
    return { field: { key, kind, text: property.description ?? label } };
  }
  if (kind === "select" || kind === "multiselect") {
    const own: Record<string, unknown> = {};
    const options = staticOptions(property).map((option) => {
      own[String(option.value)] = option.value;
      return { label: option.label, value: String(option.value) };
    });
    return {
      field: {
        key,
        kind,
        label,
        description: property.description,
        required: property.required === true,
        options
      },
      own
    };
  }
  return {
    field: {
      key,
      kind,
      label,
      description: property.description,
      required: property.required === true
    }
  };
}

/** The form for one declaration. Exported for tests, which pass a fake piece's. */
export function credentialFormFor(
  pieceName: string,
  auth: PastedAuthDeclaration
): PieceCredentialForm {
  switch (auth.type) {
    case "SECRET_TEXT":
      return {
        form: {
          type: auth.type,
          fields: [
            {
              key: "secret_text",
              kind: "secret",
              label: auth.displayName ?? "API key",
              description: auth.description,
              required: true
            }
          ]
        },
        optionValues: {}
      };
    case "BASIC_AUTH":
      return {
        form: {
          type: auth.type,
          fields: [
            {
              key: "username",
              kind: "text",
              label: auth.username.displayName,
              description: auth.username.description,
              required: true
            },
            {
              key: "password",
              kind: "secret",
              label: auth.password.displayName,
              description: auth.password.description,
              required: true
            }
          ]
        },
        optionValues: {}
      };
    case "CUSTOM_AUTH": {
      const fields: CredentialField[] = [];
      const optionValues: Record<string, Record<string, unknown>> = {};
      for (const [key, property] of Object.entries(auth.props)) {
        const { field, own } = customField(pieceName, key, property);
        fields.push(field);
        if (own !== undefined) optionValues[key] = own;
      }
      return { form: { type: auth.type, fields }, optionValues };
    }
  }
}

/** The credential form of an allowlisted piece, or `null` when the piece signs in
 * another way (OAuth, a native card's secret). */
export async function credentialForm(
  pieceName: string
): Promise<PieceCredentialForm | null> {
  const auth = await getPiecePastedAuth(pieceName);
  return auth === null ? null : credentialFormFor(pieceName, auth);
}

/** What `validate` receives as `server`: Activepieces' own server URLs, which
 * Carbon does not have. Getters that throw, like every other host stub, so a piece
 * that reads one fails the check instead of calling the wrong host. */
const NO_SERVER = {
  get apiUrl(): never {
    throw new Error("This integration needs the host server URL.");
  },
  get publicUrl(): never {
    throw new Error("This integration needs the host server URL.");
  }
};

export type CredentialCheck =
  | { ok: true }
  /** `detail` is the piece's own words or what it threw — for the log only. */
  | { ok: false; detail: string };

/**
 * Runs the piece's own `validate` on a raw credential, as Activepieces does when a
 * connection is saved. A piece with no `validate` accepts any value. A `false`
 * answer, a throw and a timeout all refuse; none of them is shown to the user.
 */
export async function checkCredential(
  auth: PastedAuthDeclaration,
  raw: unknown,
  timeoutMs: number = CREDENTIAL_VALIDATE_TIMEOUT_MS
): Promise<CredentialCheck> {
  if (auth.validate === undefined) return { ok: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CredentialCheck>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, detail: `No answer in ${timeoutMs} ms.` }),
      timeoutMs
    );
  });
  try {
    const validate = auth.validate;
    // Through a promise even when `validate` throws synchronously.
    const answer = Promise.resolve()
      .then(() => validate({ auth: raw, server: NO_SERVER }))
      .then(
        (result): CredentialCheck =>
          result.valid ? { ok: true } : { ok: false, detail: result.error }
      )
      .catch(
        (cause: unknown): CredentialCheck => ({
          ok: false,
          detail: cause instanceof Error ? cause.message : String(cause)
        })
      );
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
