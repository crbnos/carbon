// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type AccessActor,
  admits,
  type Claims,
  type Gate,
  refusalReason,
  userActor
} from "@carbon/database/access";
import type { FailureReason } from "@carbon/utils/error-reason";
import { isRead, pageReferer } from "../utils/http";

/** What a session gate reads of a user's claims: `getUserClaims` returns it. */
export type SessionClaims = Pick<Claims, "permissions" | "role">;

export type SessionAccess = {
  /** The claims every gate of the request checks: the pinned operator's on a console, else the session user's. */
  claims: SessionClaims;
  /** The claims that failed, or `null` when the request is admitted. */
  refusedBy: SessionClaims | null;
};

export function isConsoleForCompany(
  consoleCompanyId: string | undefined,
  companyId: string | undefined
): boolean {
  return Boolean(consoleCompanyId) && consoleCompanyId === companyId;
}

/** A terminal with nobody pinned in acts for no one: refused except on routes that keep it running. */
export function refusesUnpinnedConsole(input: {
  consoleMode: boolean;
  pinnedIn: boolean;
  optedIn: boolean;
}): boolean {
  return input.consoleMode && !input.pinnedIn && !input.optedIn;
}

/** What a refused gate answers: a 403 on the same URL, the page a write came from, or home. */
export type RefusalOutcome =
  | { kind: "in-place-403" }
  | { kind: "back-to-page"; page: URL }
  | { kind: "redirect" };

/**
 * A refused read answers in place when the app shows a 403 there
 * (`inPlace`); a refused write goes back to the page it was sent from
 * (`pageReferer`); anything else goes home.
 */
export function refusalOutcome(
  request: Request,
  inPlace: boolean
): RefusalOutcome {
  if (inPlace && isRead(request)) return { kind: "in-place-403" };
  const page = pageReferer(request);
  return page ? { kind: "back-to-page", page } : { kind: "redirect" };
}

const FORBIDDEN: FailureReason = { code: "forbidden", values: {} };

/** The terminal account refused on `{}`, or a gate naming no page, keeps the plain `forbidden` reason. */
export function routeRefusalReason(
  gate: Gate,
  refused: AccessActor,
  companyId: string,
  {
    refusedTerminalAccount
  }: {
    /** A console terminal's own account was refused, not its pinned operator: no page would help. */
    refusedTerminalAccount: boolean;
  }
): FailureReason {
  if (refusedTerminalAccount) return FORBIDDEN;
  return refusalReason(gate, refused, companyId) ?? FORBIDDEN;
}

/**
 * Whose grants decide a session request. On a console terminal with an
 * operator pinned in, the operator acts: their claims pass the gate and are
 * the ones returned. The terminal's session user must still belong to the
 * company (`{}`), so a deactivated terminal account opens nothing.
 */
export function sessionAccess(
  companyId: string,
  gate: Gate,
  options: { allowPortalAccounts?: boolean },
  session: SessionClaims,
  operator: SessionClaims | null
): SessionAccess {
  const holds = (claims: SessionClaims, required: Gate) =>
    admits(userActor(claims), companyId, required, {
      allowPortalAccounts: options.allowPortalAccounts
    });

  if (!operator) {
    return {
      claims: session,
      refusedBy: holds(session, gate) ? null : session
    };
  }
  if (!holds(session, {})) return { claims: operator, refusedBy: session };
  return {
    claims: operator,
    refusedBy: holds(operator, gate) ? null : operator
  };
}
