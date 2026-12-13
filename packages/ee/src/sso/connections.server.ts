// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { ssoDomainStatus } from "@carbon/database/lifecycle";
import { getAppUrl } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import { datetime } from "@carbon/utils/datetime";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSsoEnabled } from "./gate";
import {
  createGoTrueSsoProvider,
  deleteGoTrueSsoProvider,
  updateGoTrueSsoProvider
} from "./provider.server";
import {
  backfillSsoIdentitiesForDomain,
  findOrphanedSsoProviders,
  removeSsoIdentitiesForDomain,
  removeSsoIdentitiesForProvider
} from "./provisioning.server";
import {
  checkDomainVerification,
  generateVerificationToken
} from "./verification.server";

const logger = getLogger("ee");

// --- "ssoConnection" lookups ----------------------------------------------
// The one copy shared by ERP, MES, and jobs — domain and provider routing must
// answer identically at every enforcement point, so none of them keeps its own.
// The lookups self-gate on isSsoEnabled(): outside Enterprise they answer "no
// connection" without a query, so every downstream consumer (login refusals,
// invite links, callbacks) behaves as if SSO does not exist.
//
// Domains live in the "ssoDomain" table with a pending → verified lifecycle
// (DNS TXT ownership challenge — see verification.server.ts). Every lookup
// here attaches a computed `domains: string[]` of VERIFIED domains only, so an
// unverified claim is indistinguishable from an unregistered domain at every
// enforcement point.

const DISABLED_ERROR = "Single sign-on requires Carbon Enterprise edition";

type SsoDomainEmbed = { domain: string; status: string };

/** Flatten the ssoDomain embed into the verified `domains` array consumers read. */
function attachVerifiedDomains<
  T extends { ssoDomain?: SsoDomainEmbed[] | null }
>(row: T): Omit<T, "ssoDomain"> & { domains: string[] } {
  const { ssoDomain, ...rest } = row;
  return {
    ...rest,
    domains: (ssoDomain ?? [])
      .filter((d) => d.status === "verified")
      .map((d) => d.domain)
  };
}

export async function getSsoConnection(
  client: SupabaseClient<Database>,
  companyId: string
) {
  if (!isSsoEnabled()) return { data: null, error: null };

  const result = await client
    .from("ssoConnection")
    .select("*, ssoDomain(domain, status)")
    .eq("companyId", companyId)
    .eq("active", true)
    .maybeSingle();

  return {
    data: result.data ? attachVerifiedDomains(result.data) : null,
    error: result.error
  };
}

export async function getSsoConnectionByDomain(
  client: SupabaseClient<Database>,
  domain: string
) {
  if (!isSsoEnabled()) return { data: null, error: null };

  const normalized = domain.toLowerCase();

  // !inner makes the embedded filter restrict the parent rows, so this returns
  // the active connection holding a VERIFIED claim on the domain — or nothing.
  // The attached `domains` is the matched domain only (sufficient for every
  // caller: they read companyId / requireSso, or just presence).
  const result = await client
    .from("ssoConnection")
    .select("*, ssoDomain!inner(domain, status)")
    .eq("ssoDomain.domain", normalized)
    .eq("ssoDomain.status", "verified")
    .eq("active", true)
    .maybeSingle();

  return {
    data: result.data ? attachVerifiedDomains(result.data) : null,
    error: result.error
  };
}

export async function getSsoConnectionByProviderId(
  client: SupabaseClient<Database>,
  providerId: string
) {
  if (!isSsoEnabled()) return { data: null, error: null };

  const result = await client
    .from("ssoConnection")
    .select("*, ssoDomain(domain, status)")
    .eq("providerId", providerId)
    .eq("active", true)
    .maybeSingle();

  return {
    data: result.data ? attachVerifiedDomains(result.data) : null,
    error: result.error
  };
}

/**
 * Pre-auth enforcement helper: TRUE only when the email's domain is covered by
 * an ACTIVE connection whose "Require SSO" toggle is on. Callers refuse magic
 * link, OAuth, and passkey logins server-side when this returns true. Only a
 * VERIFIED domain can enforce — a pending claim must never lock a domain's
 * users out of their ordinary login methods.
 */
export async function isSsoRequiredForEmail(
  client: SupabaseClient<Database>,
  email: string
) {
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) return false;

  const connection = await getSsoConnectionByDomain(client, domain);
  return connection.data?.requireSso === true;
}

/**
 * SSO-aware invite link. When the invitee's email domain belongs to the
 * INVITING company's active SSO connection, the invite email points at the
 * login page (prefilled email; the SSO callback consumes the pending invite —
 * the code is not needed in the URL). Otherwise it points at the ordinary
 * code-based invite route. The companyId check matters when another company
 * owns the domain: the callback consumes invites scoped to the connection's
 * own company, so routing this company's invite through that SSO login would
 * strand it — the code link is the one that works.
 */
export async function getSsoAwareInviteLink(
  client: SupabaseClient<Database>,
  email: string,
  code: string,
  companyId: string
): Promise<string> {
  const domain = email.split("@")[1];
  if (domain) {
    const ssoConnection = await getSsoConnectionByDomain(client, domain);
    if (ssoConnection.data && ssoConnection.data.companyId === companyId) {
      return `${getAppUrl()}/login?email=${encodeURIComponent(email)}`;
    }
  }
  return `${getAppUrl()}/invite/${code}`;
}

// --- "ssoDomain" management ------------------------------------------------

/** Every domain row for the company, pending and verified, for the admin UI. */
export async function getSsoDomains(
  client: SupabaseClient<Database>,
  companyId: string
) {
  if (!isSsoEnabled()) return { data: null, error: null };

  return client
    .from("ssoDomain")
    .select("*")
    .eq("companyId", companyId)
    .order("createdAt", { ascending: true });
}

async function getVerifiedDomains(
  serviceRole: SupabaseClient<Database>,
  connectionId: string,
  companyId: string
): Promise<{ data: string[] | null; error: unknown }> {
  const result = await serviceRole
    .from("ssoDomain")
    .select("domain")
    .eq("connectionId", connectionId)
    .eq("companyId", companyId)
    .eq("status", "verified");
  return {
    data: result.data ? result.data.map((d) => d.domain) : null,
    error: result.error
  };
}

/**
 * Push the connection's current VERIFIED domain set to its GoTrue provider —
 * GoTrue's auth.sso_domains is what routes signInWithSSO({ domain }), so it
 * must never contain an unverified claim.
 */
async function syncGoTrueDomains(
  serviceRole: SupabaseClient<Database>,
  connection: {
    id: string;
    companyId: string;
    providerId: string;
    metadataUrl: string | null;
    metadataXml: string | null;
  }
): Promise<{ error: string | null }> {
  const verified = await getVerifiedDomains(
    serviceRole,
    connection.id,
    connection.companyId
  );
  if (verified.data === null) {
    return { error: "Failed to read verified domains" };
  }
  const provider = await updateGoTrueSsoProvider(connection.providerId, {
    metadataUrl: connection.metadataUrl ?? undefined,
    metadataXml: connection.metadataXml ?? undefined,
    domains: verified.data
  });
  return { error: provider.error };
}

/**
 * Delete domain claims held by an INACTIVE connection. Deactivating releases a
 * connection's claims, but if GoTrue deleted the provider and the release then
 * failed, the rows stay behind — invisible to every lookup (they read active
 * connections only), yet still holding UNIQUE("companyId", "domain") and the
 * one-verified-row-per-domain index. An inactive connection never owns a live
 * claim, so they are always safe to remove; the flows that would trip over
 * them call this first, so the leftover clears itself. Failures are logged:
 * the caller's own write then reports the conflict as it would have.
 */
async function releaseDeadDomainClaims(
  serviceRole: SupabaseClient<Database>,
  filter: { domain?: string; companyId?: string }
) {
  let dead = serviceRole
    .from("ssoDomain")
    .select("id, ssoConnection!inner(active)")
    .eq("ssoConnection.active", false);
  if (filter.domain) dead = dead.eq("domain", filter.domain);
  if (filter.companyId) dead = dead.eq("companyId", filter.companyId);
  const rows = await dead;
  if (rows.error) {
    logger.error("Failed to read domain claims of inactive SSO connections", {
      ...filter,
      error: rows.error
    });
    return;
  }
  if (rows.data.length === 0) return;

  const removal = await serviceRole
    .from("ssoDomain")
    .delete()
    .in(
      "id",
      rows.data.map((row) => row.id)
    );
  if (removal.error) {
    logger.error(
      "Failed to release domain claims of inactive SSO connections",
      {
        ...filter,
        error: removal.error
      }
    );
  }
}

/**
 * Delete GoTrue providers left alive under an inactive connection (see
 * findOrphanedSsoProviders), with their identities. Failures are logged.
 */
async function releaseOrphanedProviders(
  db: Kysely<KyselyDatabase>,
  filter: { domain: string } | { companyId: string }
) {
  const orphaned = await findOrphanedSsoProviders(db, filter);
  for (const providerId of orphaned.data ?? []) {
    const removal = await deleteGoTrueSsoProvider(providerId);
    if (removal.error) {
      logger.error("Failed to delete an orphaned SSO provider", {
        ...filter,
        providerId,
        error: removal.error
      });
      continue;
    }
    logger.info("Deleted an orphaned SSO provider", { ...filter, providerId });
    const identities = await removeSsoIdentitiesForProvider(db, {
      providerId
    });
    if (identities.error) {
      logger.error("Failed to remove identities of an orphaned SSO provider", {
        ...filter,
        providerId,
        error: identities.error
      });
    }
  }
}

const DOMAIN_ALREADY_ADDED_ERROR =
  "This domain has already been added — check its status in the Email Domains list";
// Generic on purpose — a distinct message would let any tenant probe whether
// a domain is verified elsewhere.
const DOMAIN_VERIFY_CONFLICT_ERROR = "Failed to verify domain";

export async function addSsoDomain(
  serviceRole: SupabaseClient<Database>,
  args: { companyId: string; domain: string; userId: string }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const connection = await getSsoConnection(serviceRole, args.companyId);
  if (connection.error) {
    return { data: null, error: connection.error.message };
  }
  if (!connection.data) {
    return { data: null, error: "No active SAML SSO connection found" };
  }

  const normalized = args.domain.trim().toLowerCase();
  await releaseDeadDomainClaims(serviceRole, { domain: normalized });

  // Claims are per-company; the unique constraint is the race-safe backstop.
  const existing = await serviceRole
    .from("ssoDomain")
    .select("id")
    .eq("companyId", args.companyId)
    .eq("domain", normalized)
    .maybeSingle();
  if (existing.error) {
    return { data: null, error: existing.error.message };
  }
  if (existing.data) {
    return { data: null, error: DOMAIN_ALREADY_ADDED_ERROR };
  }

  const insert = await serviceRole
    .from("ssoDomain")
    .insert({
      companyId: args.companyId,
      connectionId: connection.data.id,
      domain: normalized,
      verificationToken: generateVerificationToken(),
      createdBy: args.userId
    })
    .select("*")
    .single();
  if (insert.error) {
    return { data: null, error: insert.error.message };
  }
  return { data: insert.data, error: null };
}

/**
 * Run the DNS TXT check for a pending domain. On success the row flips to
 * verified and the GoTrue provider's domain list is updated. GoTrue is synced
 * BEFORE the row flips: if the row update then fails, GoTrue routes the domain
 * but the callback's verified-domain check still rejects it (safe); the
 * reverse order could mark a domain enforcing requireSso while signInWithSSO
 * cannot route it — a lockout.
 */
export async function verifySsoDomain(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; domainId: string; userId: string }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const row = await serviceRole
    .from("ssoDomain")
    .select("*")
    .eq("id", args.domainId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (row.error) {
    return { data: null, error: row.error.message };
  }
  if (!row.data) {
    return { data: null, error: "Domain not found" };
  }
  if (row.data.status === "verified") {
    return { data: { verified: true as const }, error: null };
  }

  const connection = await getSsoConnection(serviceRole, args.companyId);
  if (connection.error || !connection.data) {
    return {
      data: null,
      error: connection.error?.message ?? "No active SAML SSO connection found"
    };
  }
  if (connection.data.id !== row.data.connectionId) {
    // The row belongs to a deactivated connection — it cannot route logins.
    return { data: null, error: "Domain is not part of the active connection" };
  }

  await releaseDeadDomainClaims(serviceRole, { domain: row.data.domain });

  // Another company already verified this domain — refuse before the DNS check.
  const conflict = await serviceRole
    .from("ssoDomain")
    .select("companyId")
    .eq("domain", row.data.domain)
    .eq("status", "verified")
    .neq("companyId", args.companyId)
    .maybeSingle();
  if (conflict.error) {
    return { data: null, error: conflict.error.message };
  }
  if (conflict.data) {
    return { data: null, error: DOMAIN_VERIFY_CONFLICT_ERROR };
  }

  const check = await checkDomainVerification(
    row.data.domain,
    row.data.verificationToken
  );
  if (!check.verified) {
    return { data: check, error: null };
  }

  // A provider left alive by a failed deactivate still holds the domain in
  // GoTrue, which then refuses it for this connection. The DNS check above
  // proved this company owns the domain, and that provider belongs to no
  // active connection, so delete it (and its identities) first. On failure
  // the update below reports GoTrue's refusal as before.
  await releaseOrphanedProviders(db, { domain: row.data.domain });

  const provider = await updateGoTrueSsoProvider(connection.data.providerId, {
    metadataUrl: connection.data.metadataUrl ?? undefined,
    metadataXml: connection.data.metadataXml ?? undefined,
    domains: [...connection.data.domains, row.data.domain]
  });
  if (provider.error) {
    return { data: null, error: provider.error };
  }

  const update = await serviceRole
    .from("ssoDomain")
    .update({
      status: "verified",
      verifiedAt: datetime.timestamp(),
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", args.domainId)
    .eq("companyId", args.companyId)
    .in("status", ssoDomainStatus.from("verified"))
    .select("*")
    .single();
  if (update.error) {
    // Compensate: pull the domain back out of GoTrue so routing and the
    // app-side verified set cannot disagree.
    await syncGoTrueDomains(serviceRole, connection.data);
    return { data: null, error: update.error.message };
  }

  // Backfill SSO identities for every existing user on the now-verified domain,
  // so a SAML sign-in resolves to their existing account under DISABLE_SIGNUP.
  // Verification has already committed — a backfill failure must NOT fail the
  // verify (the next verify/remove re-runs it); log and continue.
  const backfill = await backfillSsoIdentitiesForDomain(db, {
    providerId: connection.data.providerId,
    domain: row.data.domain
  });
  if (backfill.error) {
    logger.error("SSO identity backfill failed after domain verification", {
      companyId: args.companyId,
      domain: row.data.domain,
      error: backfill.error
    });
  } else {
    // Privilege-granting event: a verified domain now controls identity for
    // every user on it. Recorded here as a structured log line. (Surfacing it
    // in the audit-log UI needs an audit.config.ts entity — Ask First.)
    logger.info("SSO identities backfilled for verified domain", {
      companyId: args.companyId,
      domain: row.data.domain,
      providerId: connection.data.providerId,
      linkedCount: backfill.data?.linkedUserIds.length ?? 0,
      actorId: args.userId
    });
  }

  return { data: { verified: true as const }, error: null };
}

export async function removeSsoDomain(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; domainId: string }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const row = await serviceRole
    .from("ssoDomain")
    .select("*")
    .eq("id", args.domainId)
    .eq("companyId", args.companyId)
    .maybeSingle();
  if (row.error) {
    return { data: null, error: row.error.message };
  }
  if (!row.data) {
    return { data: null, error: "Domain not found" };
  }

  const wasVerified = row.data.status === "verified";

  const removal = await serviceRole
    .from("ssoDomain")
    .delete()
    .eq("id", args.domainId)
    .eq("companyId", args.companyId);
  if (removal.error) {
    return { data: null, error: removal.error };
  }

  // Row first, GoTrue second: if the sync fails, GoTrue still routes the
  // domain but the callback's verified-domain check rejects it (safe), and the
  // next verify/remove re-syncs. The reverse order's failure mode is a domain
  // the app treats as covered that signInWithSSO cannot route.
  if (wasVerified) {
    const connection = await getSsoConnection(serviceRole, args.companyId);
    if (connection.data && connection.data.id === row.data.connectionId) {
      const sync = await syncGoTrueDomains(serviceRole, connection.data);
      if (sync.error) {
        return { data: null, error: sync.error };
      }

      // Tear down the pre-seeded (and self-healed) SSO identities for the
      // domain we just unregistered. Keyed on the identity email column, so it
      // also removes rows GoTrue created with the IdP's real NameID. Best-effort
      // after the row is gone — log on failure, don't fail the removal.
      const removed = await removeSsoIdentitiesForDomain(db, {
        providerId: connection.data.providerId,
        domain: row.data.domain
      });
      if (removed.error) {
        logger.error(
          "Failed to remove SSO identities for unregistered domain",
          {
            companyId: args.companyId,
            domain: row.data.domain,
            error: removed.error
          }
        );
      }
    }
  }

  return { data: row.data, error: null };
}

// --- Admin mutations -------------------------------------------------------
// Service-role only: the GoTrue provider wrappers carry the service-role key,
// and the route action gates on `update: settings` before calling these.

export async function upsertSsoConnection(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: {
    companyId: string;
    metadataUrl?: string;
    metadataXml?: string;
    userId: string;
  }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const { companyId, metadataUrl, metadataXml, userId } = args;

  const existing = await getSsoConnection(serviceRole, companyId);
  if (existing.error) {
    return { data: null, error: existing.error };
  }

  if (existing.data) {
    const provider = await updateGoTrueSsoProvider(existing.data.providerId, {
      metadataUrl,
      metadataXml,
      domains: existing.data.domains
    });
    if (provider.error) {
      return { data: null, error: provider.error };
    }

    return serviceRole
      .from("ssoConnection")
      .update({
        metadataUrl: metadataUrl ?? null,
        metadataXml: metadataXml ?? null,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", existing.data.id)
      .eq("companyId", companyId)
      .select("*")
      .single();
  }

  // A new connection starts with no domains — they are claimed and DNS-verified
  // individually afterwards, and only verified domains ever reach GoTrue.
  // Claims a previous connection failed to release would otherwise show in
  // the domain list beside the new connection's, and a provider a failed
  // deactivate left alive still owns the IdP's entity id, so GoTrue would
  // refuse to create the new one ("saml_idp_already_exists").
  await releaseDeadDomainClaims(serviceRole, { companyId });
  await releaseOrphanedProviders(db, { companyId });
  const provider = await createGoTrueSsoProvider({
    metadataUrl,
    metadataXml,
    domains: []
  });
  if (provider.error !== null) {
    return { data: null, error: provider.error };
  }

  const insert = await serviceRole
    .from("ssoConnection")
    .insert({
      companyId,
      providerId: provider.data.id,
      metadataUrl: metadataUrl ?? null,
      metadataXml: metadataXml ?? null,
      createdBy: userId
    })
    .select("*")
    .single();

  if (insert.error) {
    // Compensating action — the GoTrue provider sits outside the DB
    // transaction, so an orphaned provider would linger unreferenced.
    await deleteGoTrueSsoProvider(provider.data.id);
  }

  return insert;
}

export async function updateSsoRequireSso(
  serviceRole: SupabaseClient<Database>,
  args: { companyId: string; requireSso: boolean; userId: string }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const existing = await getSsoConnection(serviceRole, args.companyId);
  if (existing.error) {
    return { data: null, error: existing.error };
  }
  if (!existing.data) {
    return { data: null, error: "No active SAML SSO connection found" };
  }

  return serviceRole
    .from("ssoConnection")
    .update({
      requireSso: args.requireSso,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", existing.data.id)
    .eq("companyId", args.companyId)
    .select("*")
    .single();
}

export async function deactivateSsoConnection(
  serviceRole: SupabaseClient<Database>,
  db: Kysely<KyselyDatabase>,
  args: { companyId: string; userId: string }
) {
  if (!isSsoEnabled()) return { data: null, error: DISABLED_ERROR };

  const existing = await getSsoConnection(serviceRole, args.companyId);
  if (existing.error) {
    return { data: null, error: existing.error };
  }
  if (!existing.data) {
    return { data: null, error: "No active SAML SSO connection found" };
  }

  // Flip the row inactive BEFORE deleting the GoTrue provider. The reverse
  // order has a lockout failure mode: provider deleted, row update fails →
  // SAML is dead while the still-active row keeps enforcing Require SSO, and
  // only manual SQL recovers. This order's failure modes are both safe — a
  // failed row update touches nothing in GoTrue, and a failed provider delete
  // is compensated below.
  const update = await serviceRole
    .from("ssoConnection")
    .update({
      active: false,
      updatedBy: args.userId,
      updatedAt: datetime.timestamp()
    })
    .eq("id", existing.data.id)
    .eq("companyId", args.companyId)
    .select("*")
    .single();
  if (update.error) {
    return update;
  }

  // Release the domain claims and delete the GoTrue provider together. The
  // inactive row survives for audit, but its domains must not stay claimed
  // under a dead connection — the global UNIQUE("domain") would otherwise block
  // this company (or the domain's real owner) from ever registering them
  // again. The rows are deleted in a transaction that commits only after
  // GoTrue has deleted the provider: when GoTrue refuses, the rows come back
  // with the rollback, so a failed deactivate leaves the connection exactly as
  // it was. Deleting them first left an "active" connection with no domains,
  // which silently stopped both SSO routing and Require SSO.
  const connection = existing.data;
  let providerDeleted = false;
  let domainsReleased = false;
  let failure: unknown = null;
  try {
    await db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("ssoDomain")
        .where("connectionId", "=", connection.id)
        .where("companyId", "=", args.companyId)
        .execute();
      const removal = await deleteGoTrueSsoProvider(connection.providerId);
      if (removal.error) throw new Error(removal.error);
      providerDeleted = true;
    });
    domainsReleased = true;
  } catch (err) {
    failure = err;
  }
  if (providerDeleted && !domainsReleased) {
    // GoTrue deleted the provider but the transaction releasing the domain
    // rows did not commit. The row stays inactive — restoring it would
    // enforce Require SSO with no provider to sign in through — and the
    // deactivate has done its job, so it succeeds. Try the release once more
    // now; if that fails too, the next connect, add or verify of these
    // domains clears them (releaseDeadDomainClaims).
    logger.warning("SSO provider deleted; releasing its domain claims again", {
      companyId: args.companyId,
      connectionId: connection.id
    });
    await releaseDeadDomainClaims(serviceRole, {
      companyId: args.companyId
    });
  } else if (!providerDeleted) {
    // Nothing changed in GoTrue: restore the row so the admin sees "still
    // active, try again". If this restore ALSO fails, the leftover is "row
    // inactive + provider alive" — the callback rejects logins against an
    // inactive connection and nobody is locked out.
    await serviceRole
      .from("ssoConnection")
      .update({
        active: true,
        updatedBy: args.userId,
        updatedAt: datetime.timestamp()
      })
      .eq("id", existing.data.id)
      .eq("companyId", args.companyId);
    return {
      data: null,
      error:
        failure instanceof Error
          ? failure.message
          : "Failed to delete SSO provider"
    };
  }

  // The provider is gone, so its identities can never sign in again. A
  // failure here is logged, not returned: the connection is already off, and
  // the backfill on the next domain verification clears what is left.
  const identities = await removeSsoIdentitiesForProvider(db, {
    providerId: existing.data.providerId
  });
  if (identities.error) {
    logger.error("Failed to remove identities of a deactivated SSO provider", {
      companyId: args.companyId,
      providerId: existing.data.providerId,
      error: identities.error
    });
  }

  return update;
}
