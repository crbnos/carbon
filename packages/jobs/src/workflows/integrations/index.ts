// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** Server-only. Piece packages bundle Node vendor SDKs — never import this
 * subpath from browser code. */
export type { AllowlistEntry } from "./allowlist";
export {
  allowlistEntry,
  nativeConnectionId,
  usesConnections
} from "./allowlist";
export {
  type CredentialCheck,
  checkCredential,
  credentialForm,
  type PieceCredentialForm
} from "./credential";
export {
  accountLabelFromBody,
  buildConsentUrl,
  connectionMetadataFrom,
  requiredScopesFor,
  resolveOAuthApp
} from "./oauth";
export { CONNECTION_PROVIDER, PROPERTY_PROVIDER } from "./options";
export { type PieceAuthFailure, resolvePieceAuth } from "./piece-auth";
export {
  getPieceAction,
  getPieceOAuth2Auth,
  getPiecePastedAuth
} from "./registry";
