// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Structural shapes for the bits of an Activepieces piece Carbon actually reads.
 *
 * Declared here rather than imported from `@activepieces/pieces-framework`: the piece
 * packages bundle their framework, so it is not an installable dependency of ours. */

export type PiecePropertyType =
  | "SHORT_TEXT"
  | "LONG_TEXT"
  | "NUMBER"
  | "CHECKBOX"
  | "DATE_TIME"
  | "ARRAY"
  | "STATIC_DROPDOWN"
  | "STATIC_MULTI_SELECT_DROPDOWN"
  | "DROPDOWN"
  | "MULTI_SELECT_DROPDOWN"
  | (string & {});

export interface PieceOption {
  label: string;
  value: unknown;
}

export interface PieceProperty {
  type: PiecePropertyType;
  displayName?: string;
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?:
    | { options: readonly PieceOption[] }
    | ((...args: never[]) => unknown);
  refreshers?: readonly string[];
}

/**
 * One field of an action's declared output.
 *
 * Presentation metadata upstream — the Activepieces docs scope `outputSchema` to
 * "a friendly, labelled presentation ... without changing the expression paths used
 * in automations", `run()` returns `Promise<unknown | void>`, and nothing validates
 * a response against it. So it is good enough to OFFER an author paths and labels
 * at build time, and never good enough to enforce a shape at run time.
 */
export interface PieceOutputField {
  key: string;
  label: string;
  /** Dotted path to read from, relative to the container. Absent means read `key`. */
  value?: string;
  /** A display hint (`datetime`, `number`, `boolean`, `url`, `email`, …), not a type. */
  format?: string;
  /** Present when this field is a nested object. */
  children?: readonly PieceOutputField[];
  /** Present when this field is an array; describes ONE element. */
  listItems?: readonly PieceOutputField[];
  labelKey?: string;
  /** The vendor declaring that keys here vary per account and cannot be listed. */
  dynamicKey?: boolean;
}

export interface PieceOutputSchema {
  fields: readonly PieceOutputField[];
  itemLabel?: string;
}

export interface PieceAction {
  name: string;
  displayName: string;
  description?: string;
  props: Record<string, PieceProperty>;
  run: (context: unknown) => Promise<unknown>;
  /** Optional upstream: ~8% of pieces declare it, and coverage is all-or-nothing
   * per piece. An allowlist row's `outputs` fills it in (`getPieceActions`);
   * `buildPieceActionDeclarations` refuses an action with neither. */
  outputSchema?: PieceOutputSchema;
}

export interface OAuth2AuthDeclaration {
  type: "OAUTH2";
  displayName?: string;
  authUrl: string;
  tokenUrl: string;
  scope: readonly string[];
  pkce?: boolean;
  required?: boolean;
}

/** What a piece's `validate` answers. `validate` receives the RAW value — a string
 * for `SECRET_TEXT`, `{ username, password }` for `BASIC_AUTH`, the props object for
 * `CUSTOM_AUTH` — while `run()` receives the typed connection value
 * (`pieceAuthValue`). */
export type PieceAuthValidation =
  | { valid: true }
  | { valid: false; error: string };

type PieceAuthValidate = (params: {
  auth: unknown;
  server: unknown;
}) => Promise<PieceAuthValidation>;

interface PieceAuthBase {
  displayName?: string;
  description?: string;
  required?: boolean;
  validate?: PieceAuthValidate;
}

export interface SecretTextAuthDeclaration extends PieceAuthBase {
  type: "SECRET_TEXT";
}

export interface BasicAuthDeclaration extends PieceAuthBase {
  type: "BASIC_AUTH";
  username: { displayName: string; description?: string };
  password: { displayName: string; description?: string };
}

export interface CustomAuthDeclaration extends PieceAuthBase {
  type: "CUSTOM_AUTH";
  props: Record<string, PieceProperty>;
}

export type PastedAuthDeclaration =
  | SecretTextAuthDeclaration
  | BasicAuthDeclaration
  | CustomAuthDeclaration;

export type PieceAuthDeclaration =
  | OAuth2AuthDeclaration
  | PastedAuthDeclaration;

export interface Piece {
  displayName?: string;
  auth?: unknown;
  actions: () => Record<string, PieceAction>;
}
