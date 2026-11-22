// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/// <reference path="./pieces.d.ts" />
import type { ActivepiecesPiece } from "@carbon/ee/integrations/pieces";
import { allowlistEntry } from "./allowlist";
import type {
  OAuth2AuthDeclaration,
  PastedAuthDeclaration,
  Piece,
  PieceAction,
  PieceAuthDeclaration
} from "./types";

/** The ONLY module allowed to import a piece package. Pieces bundle Node-only vendor
 * SDKs, so nothing else may pull them into a graph that reaches the browser — and
 * `@carbon/workflows` compiles for the browser at ES2019. */

export class UnknownPieceError extends Error {
  constructor(name: string) {
    super(`"${name}" is not an available integration.`);
    this.name = "UnknownPieceError";
  }
}

export class UnknownPieceActionError extends Error {
  constructor(piece: string, action: string) {
    super(`"${action}" is not an available action on "${piece}".`);
    this.name = "UnknownPieceActionError";
  }
}

export class UnsupportedPieceAuthError extends Error {
  constructor(piece: string, type: PieceAuthDeclaration["type"] = "OAUTH2") {
    super(`"${piece}" does not offer a ${type} connection.`);
    this.name = "UnsupportedPieceAuthError";
  }
}

/** An allowlist row describes an action's output that the piece now describes
 * itself. Thrown when the catalog is built, so a version bump that adds an upstream
 * `outputSchema` forces the row's copy out instead of hiding the vendor's. */
export class DuplicateOutputSchemaError extends Error {
  constructor(piece: string, action: string) {
    super(
      `${piece}.${action} declares an outputSchema and its allowlist row declares outputs too. Remove the row's copy.`
    );
    this.name = "DuplicateOutputSchemaError";
  }
}

// Literal specifiers, not `import(entry.package)`: Vercel only copies into the
// serverless function the packages it can see imported, and a specifier held in a
// variable is invisible to it.
const PIECE_LOADERS: Record<
  ActivepiecesPiece,
  () => Promise<Record<string, unknown>>
> = {
  gmail: () => import("@activepieces/piece-gmail"),
  "google-calendar": () => import("@activepieces/piece-google-calendar"),
  shippo: () => import("@activepieces/piece-shippo"),
  slack: () => import("@activepieces/piece-slack")
};

const loaded = new Map<string, Piece>();

function looksLikeAPiece(value: unknown): value is Piece {
  return (
    typeof value === "object" &&
    value !== null &&
    "auth" in value &&
    typeof (value as Piece).actions === "function"
  );
}

export async function loadPiece(name: string): Promise<Piece> {
  const cached = loaded.get(name);
  if (cached !== undefined) return cached;

  const entry = allowlistEntry(name);
  if (entry === undefined) throw new UnknownPieceError(name);

  const module = await PIECE_LOADERS[name as ActivepiecesPiece]();
  // Find the piece by shape, not by export name — a future piece may name it differently.
  const piece = Object.values(module).find(looksLikeAPiece);
  if (piece === undefined) {
    throw new UnknownPieceError(name);
  }

  loaded.set(name, piece);
  return piece;
}

export async function getPieceActions(
  name: string
): Promise<Record<string, PieceAction>> {
  const entry = allowlistEntry(name);
  if (entry === undefined) throw new UnknownPieceError(name);

  const piece = await loadPiece(name);
  const all = piece.actions();
  const exposed: Record<string, PieceAction> = {};
  for (const action of entry.actions) {
    const found = all[action];
    if (found === undefined) throw new UnknownPieceActionError(name, action);
    const rowOutputs = entry.outputs?.[action];
    if (rowOutputs !== undefined && found.outputSchema !== undefined) {
      throw new DuplicateOutputSchemaError(name, action);
    }
    // The row's description stands in for the one the piece left out. Copied, not
    // assigned: the action object belongs to the cached piece module.
    exposed[action] =
      rowOutputs === undefined ? found : { ...found, outputSchema: rowOutputs };
  }
  return exposed;
}

export async function getPieceAction(
  name: string,
  action: string
): Promise<PieceAction> {
  // The allowlist decides what we expose, not the piece — `getPieceActions` is
  // that list. Own keys only: an action named `constructor` is not an action.
  const exposed = await getPieceActions(name);
  const found = Object.hasOwn(exposed, action) ? exposed[action] : undefined;
  if (found === undefined) throw new UnknownPieceActionError(name, action);
  return found;
}

/**
 * The piece's auth declaration of one type. A piece may offer several (Google
 * Calendar exposes OAUTH2 and CUSTOM_AUTH), so the allowlist row names which one
 * Carbon uses — `oauth` means OAUTH2, `credential.type` names the rest — and this
 * refuses a type the piece does not offer.
 */
export async function getPieceAuthDeclaration<
  T extends PieceAuthDeclaration["type"]
>(name: string, type: T): Promise<Extract<PieceAuthDeclaration, { type: T }>> {
  const piece = await loadPiece(name);
  const candidates = Array.isArray(piece.auth) ? piece.auth : [piece.auth];
  const found = candidates.find(
    (candidate: unknown) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as { type?: string }).type === type
  );
  if (found === undefined) throw new UnsupportedPieceAuthError(name, type);
  return found as Extract<PieceAuthDeclaration, { type: T }>;
}

/** The piece's OAuth2 auth declaration — the vendor's URLs and scopes. */
export async function getPieceOAuth2Auth(
  name: string
): Promise<OAuth2AuthDeclaration> {
  return getPieceAuthDeclaration(name, "OAUTH2");
}

/** The declaration of the pasted credential the piece's allowlist row names, or
 * `null` when the row signs in another way (OAuth, a native card's secret). */
export async function getPiecePastedAuth(
  name: string
): Promise<PastedAuthDeclaration | null> {
  const credential = allowlistEntry(name)?.credential;
  if (credential === undefined || credential.integration !== undefined) {
    return null;
  }
  return getPieceAuthDeclaration(name, credential.type);
}
