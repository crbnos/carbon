// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

/**
 * Which Carbon supplier a Ramp vendor is.
 *
 * The reverse of `decideRampSpendVendor`, with one difference. There an
 * ambiguous match creates a vendor, because the document waiting on it has to
 * go out. Nothing waits on a vendor coming in, so here doubt goes to a person:
 * a second supplier for one company splits its orders, prices and balance.
 */

import { z } from "zod";
import { decideCounterpart } from "../../accounting/core/counterpart";
import { RampVendorSchema } from "./models";

const RampVendorAddressSchema = z
  .object({
    address_line_1: z.string().nullish(),
    address_line_2: z.string().nullish(),
    city: z.string().nullish(),
    state: z.string().nullish(),
    postal_code: z.string().nullish(),
    country: z.string().nullish(),
    is_default: z.boolean().nullish()
  })
  .passthrough();

/** A vendor as Ramp lists it, with what a supplier is made from. */
export const RampVendorProfileSchema = RampVendorSchema.extend({
  name_legal: z.string().nullish(),
  display_name: z.string().nullish(),
  /** Set for a vendor bills can be paid to; a card merchant alone has none. */
  vendor_type: z.string().nullish(),
  is_active: z.boolean().nullish(),
  external_vendor_id: z.string().nullish(),
  country: z.string().nullish(),
  state: z.string().nullish(),
  address: RampVendorAddressSchema.nullish(),
  addresses: z.array(RampVendorAddressSchema).nullish()
});

export type RampVendorProfile = z.infer<typeof RampVendorProfileSchema>;

/** A person at a vendor (`/vendors/{id}/contacts`). */
export const RampVendorContactSchema = z
  .object({
    id: z.string(),
    email: z.string().nullish(),
    first_name: z.string().nullish(),
    last_name: z.string().nullish(),
    phone: z.string().nullish(),
    is_default: z.boolean().nullish()
  })
  .passthrough();

export type RampVendorContact = z.infer<typeof RampVendorContactSchema>;

/** Whether this is a vendor the business buys from, not only a card merchant. */
export const isRampPayee = (vendor: RampVendorProfile): boolean =>
  !!vendor.vendor_type && vendor.is_active !== false;

/** A Carbon supplier that answers one of a vendor's keys. */
export type RampVendorCandidate = {
  supplierId: string;
  readableId: string;
  name: string;
  emails: readonly string[];
  /** The Ramp vendor it is linked to. */
  rampVendorId: string | null;
  /** Its vendor in the accounting system that holds Ramp's connection. */
  accountingVendorId: string | null;
};

export type RampVendorSupplierDecision =
  | { action: "link"; supplierId: string }
  | { action: "create"; name: string }
  /** A person has to decide; `message` says what and how. */
  | { action: "ask"; message: string };

const fold = (value: string | null | undefined) =>
  value?.trim().toLowerCase() || null;

/** The values a supplier is looked up by, trimmed and in lower case. */
export function rampVendorKeys(
  vendor: RampVendorProfile,
  contacts: readonly RampVendorContact[]
): { names: string[]; emails: string[] } {
  const distinct = (values: (string | null | undefined)[]) => [
    ...new Set(values.map(fold).filter((value) => value !== null))
  ];
  return {
    names: distinct([vendor.name, vendor.name_legal, vendor.display_name]),
    emails: distinct(contacts.map((contact) => contact.email))
  };
}

const named = (candidates: readonly RampVendorCandidate[]) =>
  candidates
    .map(({ name, readableId }) => `${name} (${readableId})`)
    .join(", ");

/**
 * The supplier a Ramp vendor is, strongest evidence first: the accounting
 * system's vendor both are linked to, a Carbon supplier ID entered on the
 * vendor in Ramp, a contact's email, the name.
 *
 * @param candidates - Suppliers that answer any of {@link rampVendorKeys}, the
 * vendor's external id or its accounting vendor.
 */
export function decideRampVendorSupplier(
  vendor: RampVendorProfile,
  contacts: readonly RampVendorContact[],
  candidates: readonly RampVendorCandidate[]
): RampVendorSupplierDecision {
  const name = vendor.name?.trim();
  if (!name) {
    return { action: "ask", message: "This vendor has no name in Ramp." };
  }
  const accountingVendorId = vendor.accounting_vendor_remote_id;
  const linked = accountingVendorId
    ? candidates.find((c) => c.accountingVendorId === accountingVendorId)
    : undefined;
  if (linked) return linkUnclaimed(vendor, linked);

  const keys = rampVendorKeys(vendor, contacts);
  const byName = candidates.filter((c) => keys.names.includes(fold(c.name)!));
  const byEmail = candidates.filter((c) =>
    c.emails.some((email) => keys.emails.includes(fold(email)!))
  );
  const reference = fold(vendor.external_vendor_id);
  const byReference = candidates.filter(
    (c) =>
      reference !== null &&
      [fold(c.supplierId), fold(c.readableId)].includes(reference)
  );
  // A vendor has several names and contacts, a supplier several contacts; the
  // shared ladder compares one of each. So each side says only "answers".
  const decision = decideCounterpart(
    { carbonReference: "answers", email: "answers", name: "answers" },
    candidates.map((c) => ({
      remoteId: c.supplierId,
      carbonReference: byReference.includes(c) ? "answers" : null,
      email: byEmail.includes(c) ? "answers" : null,
      name: byName.includes(c) ? "answers" : null
    }))
  );

  if (decision.action === "create") {
    if (decision.reason !== "ambiguous") return { action: "create", name };
    return ask(name, decision.rung === "email" ? byEmail : byName);
  }
  const match = candidates.find((c) => c.supplierId === decision.remoteId)!;
  // The email says one supplier and the name another.
  if (
    decision.via === "email" &&
    byName.length > 0 &&
    !byName.includes(match)
  ) {
    return ask(name, [match, ...byName]);
  }
  return linkUnclaimed(vendor, match);
}

/**
 * Whether the vendor's contacts can change {@link decideRampVendorSupplier}:
 * they are a key of the ladder and make a new supplier's contact. A vendor with
 * no name, or one the accounting vendor or its external id settles, needs none.
 * A name match does: a contact's email outranks it.
 *
 * @param candidates - Suppliers that answer the vendor's names, external id or
 * accounting vendor.
 */
export function rampVendorNeedsContacts(
  vendor: RampVendorProfile,
  candidates: readonly RampVendorCandidate[]
): boolean {
  if (!vendor.name?.trim()) return false;
  const accountingVendorId = vendor.accounting_vendor_remote_id;
  const reference = fold(vendor.external_vendor_id);
  return !candidates.some(
    (c) =>
      (accountingVendorId && c.accountingVendorId === accountingVendorId) ||
      (reference !== null &&
        [fold(c.supplierId), fold(c.readableId)].includes(reference))
  );
}

const ask = (
  name: string,
  candidates: readonly RampVendorCandidate[]
): RampVendorSupplierDecision => ({
  action: "ask",
  message: `${name} in Ramp could be any of these suppliers: ${named(candidates)}. Enter the right one's ID as the vendor's external ID in Ramp, or change the name or email the others share with it.`
});

/** Link, unless the supplier already stands for somebody else. */
function linkUnclaimed(
  vendor: RampVendorProfile,
  match: RampVendorCandidate
): RampVendorSupplierDecision {
  if (match.rampVendorId && match.rampVendorId !== vendor.id) {
    return {
      action: "ask",
      message: `${vendor.name?.trim()} in Ramp matches ${named([match])}, which is already linked to another Ramp vendor. Merge the two vendors in Ramp, or rename the one that is a different company.`
    };
  }
  const accountingVendorId = vendor.accounting_vendor_remote_id;
  if (
    accountingVendorId &&
    match.accountingVendorId &&
    match.accountingVendorId !== accountingVendorId
  ) {
    return {
      action: "ask",
      message: `${vendor.name?.trim()} in Ramp matches ${named([match])}, but the two are linked to different vendors in the accounting system. Change the accounting vendor on one of them.`
    };
  }
  return { action: "link", supplierId: match.supplierId };
}

/** What a new supplier's contact and location are made from. */
export function rampVendorDetails(
  vendor: RampVendorProfile,
  contacts: readonly RampVendorContact[]
): {
  contact: RampVendorContact | null;
  address: {
    addressLine1: string | null;
    addressLine2: string | null;
    city: string | null;
    stateProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
  } | null;
} {
  const emailable = contacts.filter((contact) => fold(contact.email));
  const address =
    vendor.address ??
    vendor.addresses?.find((entry) => entry.is_default) ??
    vendor.addresses?.[0];
  const text = (value: string | null | undefined) => value?.trim() || null;
  const details = {
    addressLine1: text(address?.address_line_1),
    addressLine2: text(address?.address_line_2),
    city: text(address?.city),
    stateProvince: text(address?.state) ?? text(vendor.state),
    postalCode: text(address?.postal_code),
    countryCode:
      (text(address?.country) ?? text(vendor.country))?.toUpperCase() ?? null
  };
  return {
    contact:
      emailable.find((contact) => contact.is_default) ?? emailable[0] ?? null,
    address: Object.values(details).some((value) => value !== null)
      ? details
      : null
  };
}
