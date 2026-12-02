// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  admits,
  type Claims,
  type Gate,
  type PageGate,
  userActor
} from "@carbon/database/access";
import type { FailureReason } from "@carbon/utils/error-reason";
import { gateReason } from "@carbon/utils/needs-access";

/** What a session gate reads of a user's claims: `getUserClaims` returns it. */
export type SessionClaims = Pick<Claims, "permissions" | "role">;

export type SessionAccess = {
  /** The claims every gate of the request checks: the pinned operator's on a console, else the session user's. */
  claims: SessionClaims;
  /** The claims that failed, or `null` when the request is admitted. */
  refusedBy: SessionClaims | null;
};

/** A terminal with nobody pinned in acts for no one: refused except on routes that keep it running. */
export function unpinnedRefusal(input: {
  consoleMode: boolean;
  pinnedIn: boolean;
  optedIn: boolean;
}): boolean {
  return input.consoleMode && !input.pinnedIn && !input.optedIn;
}

const pathOf = (url: string) =>
  new URL(url).pathname.replace(/\.data$/, "").replace(/(.)\/$/, "$1");

/** A POST from the page that owns the action; one to an action-only route would land on a blank page. */
export function staysOnForm(request: Request): boolean {
  if (request.method === "GET" || request.method === "HEAD") return false;
  const referer = request.headers.get("Referer");
  if (!referer) return false;
  try {
    return pathOf(referer) === pathOf(request.url);
  } catch {
    return false;
  }
}

export function refusalOutcome(input: {
  method: string;
  staysOnForm: boolean;
  inPlace: boolean;
}): "in-place-403" | "stay-on-form" | "redirect" {
  if (input.inPlace && (input.method === "GET" || input.method === "HEAD")) {
    return "in-place-403";
  }
  if (input.staysOnForm) return "stay-on-form";
  return "redirect";
}

const FORBIDDEN: FailureReason = { code: "forbidden", values: {} };

/** The terminal account refused on `{}`, or a gate naming no page, keeps the plain `forbidden` reason. */
export function routeRefusalReason(
  gate: Gate,
  held: (gate: PageGate) => boolean,
  consoleAccount: boolean
): FailureReason {
  if (consoleAccount) return FORBIDDEN;
  return gateReason(gate, held) ?? FORBIDDEN;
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
