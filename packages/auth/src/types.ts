// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ExpandedPermission } from "@carbon/database/access";
import type { FailureReason } from "@carbon/utils/error-reason";
import type { getCompanies } from "./services/users";

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  userId: string;
  companyId: string;
  companyGroupId: string;
  email: string;
  expiresIn: number;
  expiresAt: number;
  console?: string;
  /**
   * True once this session passed a TOTP challenge (or was minted by a flow
   * that never needs one, e.g. the dev bypass). `requireAuthSession` bounces
   * sessions where this is unset but the user has a verified factor.
   */
  mfaVerified?: boolean;
  /**
   * Set when this session was minted from a SAML SSO login — the GoTrue SSO
   * provider id the assertion came from. PRESERVED across token refresh, like
   * `mfaVerified`.
   */
  ssoProviderId?: string;
  /**
   * The company whose SAML SSO connection signed the person in. There the IdP
   * owns MFA, including under CONTROLLED_ENVIRONMENT (`ssoOwnsMfa`); in their
   * other companies the TOTP check and `requireMfa` apply. PRESERVED across
   * token refresh.
   */
  ssoCompanyId?: string;
  /**
   * Session start (unix ms). Stamped once at mint; PRESERVED across token
   * refresh (never reset by refreshAuthSession). Basis of the 12h absolute cap
   * (SESSION_ABSOLUTE_MAX_MS). Optional for back-compat with sessions minted
   * before this shipped — treated as "now" on first sight.
   */
  createdAt?: number;
  /**
   * Last real user activity (unix ms). Updated only by the activity heartbeat
   * and on unlock — NOT by background requests or token refresh. Basis of the
   * 15min idle lock (SESSION_IDLE_LOCK_MS). Optional for back-compat.
   */
  lastActiveAt?: number;
}

export type Company = NonNullable<
  Awaited<ReturnType<typeof getCompanies>>["data"]
>[number];

export type Permission = ExpandedPermission;

export type { CompanyRole } from "@carbon/database/access";

export type Result = {
  success: boolean;
  message?: string;
  // Optional secondary line for the toast (e.g. the underlying error detail).
  description?: string;
  // Why it failed, rendered (translated) as the toast's second line.
  reason?: FailureReason;
  flash?: "success" | "error";
};
