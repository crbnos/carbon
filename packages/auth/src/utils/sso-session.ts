// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { AuthSession } from "../types";

/** Whether the identity provider answers for the session's second factor: only
 *  in the company whose connection signed the person in. */
export function ssoOwnsMfa(
  session: Pick<AuthSession, "ssoCompanyId"> & { companyId?: string }
): boolean {
  return (
    Boolean(session.ssoCompanyId) && session.ssoCompanyId === session.companyId
  );
}
