// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Whether `email` signs in through the local `DEV_BYPASS_EMAIL` shortcut: the
 * bypass email itself, or a plus-addressed alias of it (`test+admin2@carbon.ms`
 * for `test@carbon.ms`). The aliases are the other dev users the seed adds,
 * such as the second Admin that an Admin-approved request needs.
 *
 * Only the login decides with this; `signInWithBypassEmail` still refuses
 * where `allowsBypassSignIn` does.
 */
export function isDevBypassEmail(
  email: string,
  devBypassEmail: string | null | undefined
): boolean {
  if (!devBypassEmail) return false;
  const [local, domain] = splitEmail(email);
  const [bypassLocal, bypassDomain] = splitEmail(devBypassEmail);
  if (!local || !domain || !bypassLocal || !bypassDomain) return false;
  if (domain !== bypassDomain) return false;
  return local === bypassLocal || local.startsWith(`${bypassLocal}+`);
}

/**
 * Whether the server may sign a user in by the email alone. A dev server may.
 * So may a production build under test, and only there: `CARBON_TEST_SIGN_IN`
 * asks for it, and the app, its database and the other app must all be on this
 * machine, which no deployment's are. A deployment that sets the variable by
 * mistake still refuses.
 */
export function allowsBypassSignIn(env: {
  isLocalDev: boolean;
  isVercel: boolean;
  testSignIn: string | undefined;
  /** The ERP's address, the MES's and the database API's. */
  urls: (string | undefined)[];
}): boolean {
  if (env.isLocalDev) return true;
  if (env.testSignIn !== "1" || env.isVercel) return false;
  return env.urls.length > 0 && env.urls.every(isThisMachine);
}

function isThisMachine(url: string | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
}

function splitEmail(email: string): [string, string] | [] {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return [];
  return [normalized.slice(0, at), normalized.slice(at + 1)];
}
