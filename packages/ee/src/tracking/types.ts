// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * The contract every tracking provider (Shippo today; EasyPost, AfterShip or
 * ShipEngine later) implements. The webhook route, the event store and the
 * registration after posting only talk to this contract.
 * Spec: .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md, section 9.
 */

export const TRACKING_STATUSES = [
  // The carrier has the parcel's details but has not scanned it yet.
  "Unknown",
  "Label Created",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "Exception",
  "Returned"
] as const;
export type TrackingStatus = (typeof TRACKING_STATUSES)[number];

export type TrackingEvent = {
  status: TrackingStatus;
  /** an ISO instant in UTC */
  occurredAt: string;
  location: string | null;
  message: string | null;
  /** the provider's status, as it sent it: "TRANSIT" */
  carrierStatus: string | null;
  /** the provider's substatus code, as it sent it: "delivery_attempted" */
  carrierSubstatus: string | null;
  /** the provider's substatus text: "Address is incorrect." */
  detail: string | null;
  /** the provider says someone must act (a bad address, held at customs) */
  actionRequired: boolean;
  externalEventId: string | null;
};

/** The events one webhook delivery carries for one tracking number. */
export type TrackingUpdate = {
  trackingNumber: string;
  carrier: string | null;
  /** the carrier's estimated delivery, an ISO instant in UTC, if it sent one */
  eta: string | null;
  /** the carrier's first estimate for the parcel, an ISO instant in UTC */
  originalEta: string | null;
  events: TrackingEvent[];
};

/** The result of asking a provider to track a number. */
export type TrackingRegistration =
  | { outcome: "registered" }
  | {
      outcome: "skipped";
      reason:
        | "no-api-key"
        | "carrier-not-supported"
        | "live-key-outside-production";
    }
  | { outcome: "failed"; status: number | null; reason: string };

/** A street address a carrier can quote: every field a UPS rate needs. */
export type CarrierAddress = {
  name: string | null;
  street1: string;
  street2: string | null;
  city: string;
  state: string | null;
  postalCode: string;
  countryCode: string;
};

/** One service level a carrier account offers: "UPS Ground", `ups_ground`. */
export type CarrierServiceLevel = { token: string; name: string };

/** A carrier's transit time for one service level, in business days. */
export type TransitQuote = {
  token: string;
  transitDays: number;
  durationTerms: string | null;
};

/** A provider call that failed; it never throws. */
export type ProviderFailure = {
  ok: false;
  status: number | null;
  reason: string;
};

/** An installed provider's settings, with its vaulted secrets resolved. */
export type TrackingSecrets = Record<string, unknown>;

export interface TrackingProvider {
  /** the integration id, also the webhook URL segment */
  id: string;
  /** stored as `shipmentTrackingEvent.source` */
  name: string;
  /** Whether a webhook delivery comes from someone who holds the secret. */
  verify(args: {
    body: string;
    headers: Headers;
    url: URL;
    secrets: TrackingSecrets;
    nowMs: number;
  }): boolean;
  /** The update a delivery carries, or null when the body is not one. */
  parse(body: unknown): TrackingUpdate | null;
  /**
   * Why the settings a user entered cannot be saved, or null. Called on
   * install and update, before anything is stored.
   */
  checkSecrets?(secrets: TrackingSecrets): string | null;
  /**
   * The service levels the provider's carrier accounts offer for a Carbon
   * carrier (`shippingCarrier`). Optional: only a provider that quotes rates.
   */
  listServiceLevels?(args: {
    secrets: TrackingSecrets;
    carrier: string | null;
    fetchImpl?: typeof fetch;
  }): Promise<
    { ok: true; serviceLevels: CarrierServiceLevel[] } | ProviderFailure
  >;
  /**
   * Transit days by service level for a parcel from one address to another.
   * Optional: only a provider that quotes rates. Never throws.
   */
  quoteTransit?(args: {
    secrets: TrackingSecrets;
    from: CarrierAddress;
    to: CarrierAddress;
    fetchImpl?: typeof fetch;
  }): Promise<{ ok: true; quotes: TransitQuote[] } | ProviderFailure>;
  /** Asks the provider to track a number. Never throws. */
  register(args: {
    secrets: TrackingSecrets;
    /** the shipping method's carrier (`shippingCarrier`), if any */
    carrier: string | null;
    trackingNumber: string;
    fetchImpl?: typeof fetch;
  }): Promise<TrackingRegistration>;
}
