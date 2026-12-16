// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ACTIONS } from "./levels";
import {
  type AnyGate,
  type ExpandedClaims,
  holdsGate,
  needsAGrant
} from "./resolve";

/** Who is asking, and what they hold, as every gate sees them. */
export type AccessActor =
  | { type: "system" }
  | {
      type: "user";
      /** The user's role in the company (`get_claims`); null when they have none. */
      role: string | null;
      permissions: ExpandedClaims | null | undefined;
    }
  | { type: "apiKey"; permissions: ExpandedClaims | null | undefined };

/** The user actor for a user's claims (`get_claims` / the session). */
export function userActor(claims: {
  role: string | null;
  permissions: ExpandedClaims | null | undefined;
}): AccessActor {
  return { type: "user", role: claims.role, permissions: claims.permissions };
}

/**
 * A gate, or `"employee"` (the same as `{}`: a member of the company), or
 * `"system"` (the system actor only), or `"authenticated"` (any caller who is
 * signed in, with a company or not: for reference lists that are the same
 * for everyone, such as countries, which a user being onboarded reads).
 */
export type AccessRequirement =
  | AnyGate
  | "employee"
  | "system"
  | "authenticated";

export type AdmitOptions = {
  /**
   * Also admit a signed-in user who is not an employee of the company: a
   * customer or supplier portal account, or a user with no role there (before
   * onboarding made their first company). Only for a route that acts on the
   * user's own identity.
   */
  allowPortalAccounts?: boolean;
};

function holdsAnything(
  expanded: ExpandedClaims | null | undefined,
  companyId: string
): boolean {
  // Claims hold every page (179) and V8 keeps them as a dictionary: a for…in
  // stops at the first grant, where Object.values copies them all first.
  for (const page in expanded) {
    const permission = expanded[page]!;
    for (const action of ACTIONS) {
      if (permission[action]?.includes(companyId)) return true;
    }
  }
  return false;
}

/**
 * Whether the actor may pass `requirement` in the company: the one caller
 * check. The system actor passes everything and is the only one to pass
 * `"system"`. Anyone else must first belong to the company: a user by the
 * employee role, an API key by holding some grant there. Then the gate must
 * hold (`holdsGate`); `{}` and `"employee"` ask for nothing more.
 * `"authenticated"` asks for nothing at all: the caller is signed in.
 */
export function admits(
  actor: AccessActor,
  companyId: string,
  requirement: AccessRequirement,
  { allowPortalAccounts = false }: AdmitOptions = {}
): boolean {
  if (actor.type === "system") return true;
  if (requirement === "system") return false;
  if (requirement === "authenticated") return true;
  if (actor.type === "apiKey") {
    // A key belongs to the company by holding a grant there. Passing a gate
    // that takes one proves it, so only a gate that asks for no page reads
    // every page of the claims (about 10 µs, against 60 ns for the gate).
    if (requirement === "employee") {
      return holdsAnything(actor.permissions, companyId);
    }
    return (
      holdsGate(actor.permissions ?? {}, requirement, companyId) &&
      (needsAGrant(requirement) || holdsAnything(actor.permissions, companyId))
    );
  }
  if (actor.role !== "employee" && !allowPortalAccounts) return false;
  if (requirement === "employee") return true;
  return holdsGate(actor.permissions ?? {}, requirement, companyId);
}
