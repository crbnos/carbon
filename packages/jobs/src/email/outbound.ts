// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type CompanySandbox,
  getCompanySandbox
} from "@carbon/database/sandbox";
import { getLogger } from "@carbon/logger";
import type { SupabaseClient } from "@supabase/supabase-js";

const log = getLogger("jobs", "outbound");

export type Recipients = { to: string[]; cc: string[]; bcc: string[] };

/** The subject prefix of every email a sandbox delivers. */
export const SANDBOX_SUBJECT_PREFIX = "[Sandbox] ";

/** A string, a list or nothing, as `SendEmailPayload` and Gmail props take them. */
export const addressList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value])
    .filter((address): address is string => typeof address === "string")
    .map((address) => address.trim())
    .filter(Boolean);

const domainOf = (address: string) =>
  address.slice(address.lastIndexOf("@")).toLowerCase();

/**
 * One bare address and nothing else. The transports split an entry such as
 * "a@x.co, b@y.co" or "Name <a@x.co>" into the addresses inside it, so the gate
 * judges only entries it can read whole and removes the rest.
 */
const isBareAddress = (address: string) =>
  /^[^\s@,;<>"(){}[\]\\%]+@[^\s@,;<>"(){}[\]\\%]+$/.test(address);

/**
 * The recipients a sandbox company may deliver to: its employees and its
 * allowlist (an exact address or an `@domain` entry). Everyone else is removed,
 * and so is an entry that is not one bare address. If no `to` is left, the
 * `cc` (else the `bcc`) moves up so the message still has a main recipient.
 * A bcc moved up sees the other bcc recipients: accepted, because only the
 * company's own people and its allowlist are left to see each other.
 */
export function keepSandboxRecipients(
  recipients: Recipients,
  policy: { employeeEmails: ReadonlySet<string>; allowlist: readonly string[] }
): { kept: Recipients; removed: string[] } {
  const allowed = new Set(
    policy.allowlist.map((entry) => entry.trim().toLowerCase()).filter(Boolean)
  );
  const employees = new Set(
    [...policy.employeeEmails].map((email) => email.toLowerCase())
  );
  const removed: string[] = [];
  const keep = (list: string[]) =>
    list.filter((address) => {
      const lower = address.toLowerCase();
      const ok =
        isBareAddress(address) &&
        (employees.has(lower) ||
          allowed.has(lower) ||
          allowed.has(domainOf(address)));
      if (!ok) removed.push(address);
      return ok;
    });
  const kept = {
    to: keep(recipients.to),
    cc: keep(recipients.cc),
    bcc: keep(recipients.bcc)
  };
  if (kept.to.length === 0 && kept.cc.length > 0) {
    return { kept: { to: kept.cc, cc: [], bcc: kept.bcc }, removed };
  }
  if (kept.to.length === 0 && kept.bcc.length > 0) {
    return { kept: { to: kept.bcc, cc: [], bcc: [] }, removed };
  }
  return { kept, removed };
}

/**
 * What a document records about a sandbox send: `sentTo` names who got it and
 * who was removed, or `sendError` says nothing went out.
 */
export function sandboxSendRecord(sandbox: {
  deliveredTo: string[];
  removed: string[];
}): { sentTo: string } | { sendError: string } {
  const removed = sandbox.removed.join(", ");
  if (sandbox.deliveredTo.length === 0) {
    return { sendError: `Sandbox: not sent. Removed ${removed}` };
  }
  const delivered = sandbox.deliveredTo.join(", ");
  return {
    sentTo:
      sandbox.removed.length > 0
        ? `${delivered} (Sandbox: removed ${removed})`
        : delivered
  };
}

/** The recipients left by `keepSandboxRecipients`, for one message. */
export type OutboundDecision =
  | { sandbox: false }
  | { sandbox: true; kept: Recipients; removed: string[] };

/**
 * Applies the sandbox rule to one message of a company. A live company's
 * recipients pass unchanged. A sandbox keeps its employees (and people with a
 * pending employee invite) and its allowlist.
 *
 * Every message to an outside address goes through here: `sendCompanyEmail`
 * and the workflow Gmail step. The `outbound-mail-through-gate` lint rule keeps it
 * that way.
 *
 * @param sandbox - The company's sandbox rule, when the caller has already
 *   read it with `getCompanySandbox`; otherwise it is read here.
 * @throws When the company or its employees cannot be read. The caller's retry
 *   handles it: guessing either way is wrong.
 */
export async function filterOutbound(
  serviceClient: SupabaseClient<Database>,
  companyId: string,
  recipients: Recipients,
  sandbox?: CompanySandbox
): Promise<OutboundDecision> {
  const rule =
    sandbox ??
    (await (async () => {
      const read = await getCompanySandbox(serviceClient, companyId);
      if (read.error) throw read.error;
      return read.data;
    })());
  if (!rule.enabled) return { sandbox: false };

  // Matched without case, as mail is. Only bare addresses reach the filter,
  // and a `_` there matches any one character: that only widens what is read,
  // because `keepSandboxRecipients` compares each address exactly.
  const addresses = [
    ...new Set(
      [...recipients.to, ...recipients.cc, ...recipients.bcc]
        .filter(isBareAddress)
        .map((address) => address.toLowerCase())
    )
  ];
  const [members, invites] = await Promise.all([
    addresses.length === 0
      ? { data: [], error: null }
      : serviceClient
          .from("userToCompany")
          .select("user!inner(email)")
          .eq("companyId", companyId)
          .eq("role", "employee")
          .ilikeAnyOf("user.email", addresses),
    addresses.length === 0
      ? { data: [], error: null }
      : serviceClient
          .from("invite")
          .select("email")
          .eq("companyId", companyId)
          .eq("role", "employee")
          .is("acceptedAt", null)
          .is("revokedAt", null)
          .ilikeAnyOf("email", addresses)
  ]);
  if (members.error) throw members.error;
  if (invites.error) throw invites.error;

  const employeeEmails = new Set<string>([
    ...(members.data ?? []).flatMap((member) =>
      member.user?.email ? [member.user.email] : []
    ),
    ...(invites.data ?? []).map((invite) => invite.email)
  ]);
  const { kept, removed } = keepSandboxRecipients(recipients, {
    employeeEmails,
    allowlist: rule.recipients
  });
  log.info("Sandbox company mail filtered", {
    companyId,
    kept: kept.to.length + kept.cc.length + kept.bcc.length,
    removed: removed.length
  });
  return { sandbox: true, kept, removed };
}
