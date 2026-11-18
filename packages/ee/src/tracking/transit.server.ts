// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Database } from "@carbon/database";
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { normalizePostalCode } from "@carbon/utils";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sql } from "kysely";
import { resolveIntegrationSecrets } from "../integrations/secrets";
import { companyHasFeature } from "../plan.server";
import { getTrackingProvider, TRACKING_PROVIDER_IDS } from "./registry";
import type { CarrierAddress, TrackingProvider } from "./types";

export type InstalledTrackingProvider = {
  provider: TrackingProvider;
  /** the integration's settings, with its vaulted secrets resolved */
  secrets: Record<string, unknown>;
};

/**
 * The company's active tracking integrations that can do something, each with
 * its provider and resolved secrets: one read, then one secret resolution per
 * integration. `can` picks the providers that offer a capability
 * (`(p) => !!p.quoteTransit`). Throws when the read fails.
 */
export async function loadTrackingProviders(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  can: (provider: TrackingProvider) => boolean = () => true
): Promise<InstalledTrackingProvider[]> {
  const installed = await serviceRole
    .from("companyIntegration")
    .select("id, metadata, secretRef")
    .eq("companyId", companyId)
    .eq("active", true)
    .in("id", TRACKING_PROVIDER_IDS);
  if (installed.error) throw installed.error;
  const found: InstalledTrackingProvider[] = [];
  for (const row of installed.data ?? []) {
    const provider = getTrackingProvider(row.id);
    if (!provider || !can(provider)) continue;
    const secrets = ((await resolveIntegrationSecrets(
      serviceRole,
      companyId,
      row.id,
      row.metadata,
      row.secretRef
    )) ?? {}) as Record<string, unknown>;
    found.push({ provider, secrets });
  }
  return found;
}

export type CarrierServiceLevels = {
  /** false when no tracking provider with an API key is installed */
  available: boolean;
  serviceLevels: { token: string; name: string }[];
  /** the provider did not answer */
  error: string | null;
};

/**
 * The service levels of the company's tracking provider (Shippo) carrier
 * accounts for one Carbon carrier: the shipping method's Carrier Service
 * field. `available` is false when no provider with an API key (usable here)
 * is installed. Never throws on a provider failure: it sets `error`.
 */
export async function listCompanyServiceLevels(
  serviceRole: SupabaseClient<Database>,
  companyId: string,
  carrier: string
): Promise<CarrierServiceLevels> {
  const none = { available: false, serviceLevels: [], error: null };
  const [installed] = await loadTrackingProviders(
    serviceRole,
    companyId,
    (candidate) => !!candidate.listServiceLevels
  );
  const provider = installed?.provider;
  const listServiceLevels = provider?.listServiceLevels;
  if (!installed || !provider || !listServiceLevels) return none;
  const result = await listServiceLevels({
    secrets: installed.secrets,
    carrier
  });
  if (result.ok) {
    return {
      available: true,
      serviceLevels: result.serviceLevels,
      error: null
    };
  }
  if (
    result.reason === "no-api-key" ||
    result.reason === "live-key-outside-production"
  ) {
    return none;
  }
  return {
    available: true,
    serviceLevels: [],
    error: `${provider.name} did not answer (${result.reason}). Try again later.`
  };
}

/** An estimate younger than this is not quoted again. */
export const TRANSIT_ESTIMATE_FRESH_DAYS = 30;

export type RefreshTransitResult =
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string; httpStatus: number | null }
  | { status: "quoted"; written: number };

/** Street, city, postal code and country: what a UPS quote needs. */
function quotable(address: {
  addressLine1: string | null;
  city: string | null;
  postalCode: string | null;
  countryCode: string | null;
}) {
  return Boolean(
    address.addressLine1?.trim() &&
      address.city?.trim() &&
      address.postalCode?.trim() &&
      address.countryCode?.trim()
  );
}

/**
 * Ask the company's tracking provider (Shippo) for the transit days from a
 * ship-from location to a customer's ship-to address, and store one estimate
 * for each active shipping method that has a `carrierServiceCode` the quote
 * covers. Spec section 10.
 *
 * Stops, writing nothing, when an address has no street, city, postal code or
 * country; when no shipping method has a service code; when every such method
 * has an estimate for this lane from the last 30 days; or when no installed
 * provider can quote (no provider, no API key, a live key outside
 * production), or when the company has no INTEGRATIONS feature. A provider
 * failure is returned, not thrown.
 */
export async function refreshTransitEstimates(
  db: Kysely<KyselyDatabase>,
  serviceRole: SupabaseClient<Database>,
  args: {
    companyId: string;
    locationId: string;
    customerLocationId: string;
    fetchImpl?: typeof fetch;
  }
): Promise<RefreshTransitResult> {
  const { companyId } = args;

  const [origin, destination] = await Promise.all([
    db
      .selectFrom("location")
      .select([
        "name",
        "addressLine1",
        "addressLine2",
        "city",
        "stateProvince",
        "postalCode",
        "countryCode"
      ])
      .where("id", "=", args.locationId)
      .where("companyId", "=", companyId)
      .executeTakeFirst(),
    db
      .selectFrom("customerLocation as cl")
      .innerJoin("address as a", "a.id", "cl.addressId")
      .select([
        "cl.name",
        "a.addressLine1",
        "a.addressLine2",
        "a.city",
        "a.stateProvince",
        "a.postalCode",
        "a.countryCode"
      ])
      .where("cl.id", "=", args.customerLocationId)
      .where("cl.companyId", "=", companyId)
      .executeTakeFirst()
  ]);
  if (!origin || !destination || !quotable(origin) || !quotable(destination)) {
    return { status: "skipped", reason: "address" };
  }
  const destinationCountryCode = destination.countryCode!.trim().toUpperCase();
  const destinationPostalCode = normalizePostalCode(
    destinationCountryCode,
    destination.postalCode
  );
  if (!destinationPostalCode) return { status: "skipped", reason: "address" };

  const methods = await db
    .selectFrom("shippingMethod as sm")
    .leftJoin("shippingTransitEstimate as e", (join) =>
      join
        .onRef("e.shippingMethodId", "=", "sm.id")
        .onRef("e.companyId", "=", "sm.companyId")
        .on("e.locationId", "=", args.locationId)
        .on("e.destinationCountryCode", "=", destinationCountryCode)
        .on("e.destinationPostalCode", "=", destinationPostalCode)
    )
    .select([
      "sm.id",
      "sm.carrierServiceCode",
      sql<boolean>`COALESCE(e."quotedAt" > NOW() - ${`${TRANSIT_ESTIMATE_FRESH_DAYS} days`}::interval, FALSE)`.as(
        "fresh"
      )
    ])
    .where("sm.companyId", "=", companyId)
    .where("sm.active", "=", true)
    .where("sm.carrierServiceCode", "is not", null)
    .execute();
  const linked = methods.filter((method) => method.carrierServiceCode?.trim());
  if (linked.length === 0)
    return { status: "skipped", reason: "no-service-code" };
  if (linked.every((method) => method.fresh)) {
    return { status: "skipped", reason: "fresh" };
  }

  // Runtime degrade, as every integration path: no INTEGRATIONS, no quote.
  if (
    !(await companyHasFeature(serviceRole, companyId, {
      feature: "INTEGRATIONS"
    }))
  ) {
    return { status: "skipped", reason: "not-entitled" };
  }

  const [installed] = await loadTrackingProviders(
    serviceRole,
    companyId,
    (candidate) => !!candidate.quoteTransit
  );
  const provider = installed?.provider;
  const quoteTransit = provider?.quoteTransit;
  if (!installed || !provider || !quoteTransit) {
    return { status: "skipped", reason: "no-provider" };
  }
  const { secrets } = installed;

  const toAddress = (address: {
    name: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    stateProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
  }): CarrierAddress => ({
    name: address.name ?? null,
    street1: address.addressLine1!.trim(),
    street2: address.addressLine2?.trim() || null,
    city: address.city!.trim(),
    state: address.stateProvince?.trim() || null,
    postalCode: address.postalCode!.trim(),
    countryCode: address.countryCode!.trim().toUpperCase()
  });
  const quote = await quoteTransit({
    secrets,
    from: toAddress(origin),
    to: toAddress(destination),
    fetchImpl: args.fetchImpl
  });
  if (!quote.ok) {
    if (
      quote.reason === "no-api-key" ||
      quote.reason === "live-key-outside-production"
    ) {
      return { status: "skipped", reason: quote.reason };
    }
    return { status: "failed", reason: quote.reason, httpStatus: quote.status };
  }

  const byToken = new Map(quote.quotes.map((q) => [q.token, q]));
  const rows = linked.flatMap((method) => {
    const found = byToken.get(method.carrierServiceCode!.trim());
    return found
      ? [
          {
            companyId,
            shippingMethodId: method.id,
            locationId: args.locationId,
            destinationCountryCode,
            destinationPostalCode,
            transitDays: found.transitDays,
            durationTerms: found.durationTerms,
            source: provider.name,
            quotedAt: sql<string>`NOW()`,
            createdBy: "system"
          }
        ]
      : [];
  });
  if (rows.length === 0) return { status: "quoted", written: 0 };

  await db
    .insertInto("shippingTransitEstimate")
    .values(rows)
    .onConflict((conflict) =>
      conflict
        .columns([
          "companyId",
          "shippingMethodId",
          "locationId",
          "destinationCountryCode",
          "destinationPostalCode"
        ])
        .doUpdateSet((eb) => ({
          transitDays: eb.ref("excluded.transitDays"),
          durationTerms: eb.ref("excluded.durationTerms"),
          source: eb.ref("excluded.source"),
          quotedAt: eb.ref("excluded.quotedAt"),
          updatedBy: "system",
          updatedAt: sql<string>`NOW()`
        }))
    )
    .execute();
  return { status: "quoted", written: rows.length };
}
