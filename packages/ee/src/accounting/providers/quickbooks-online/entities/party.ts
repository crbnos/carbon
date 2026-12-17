// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { JournalEntrySyncError } from "../../../core/posting";
import type { Accounting, ShouldSyncContext } from "../../../core/types";
import type { Qbo, QboCreatePayload } from "../models";
import {
  QBO_NAME_MAX_LENGTH,
  QboEntitySyncer,
  qboNameTooLongError,
  qboPartyCurrency,
  updateWithSyncTokenRetry
} from "./shared";

/**
 * Map a Carbon customer/supplier to the QBO Customer/Vendor write payload
 * (identical shapes — QBO keeps them as separate objects, unlike Xero's
 * dual-flag Contact). Throws the structured NAME_TOO_LONG Warning when the
 * name exceeds QBO's 100-char DisplayName cap.
 */
export function mapContactToQboContact(
  local: Accounting.Contact,
  entityLabel: "customer" | "vendor"
): QboCreatePayload<Qbo.Customer> {
  if (local.name.length > QBO_NAME_MAX_LENGTH) {
    throw qboNameTooLongError({ entityLabel, name: local.name });
  }

  const phone = local.workPhone ?? local.mobilePhone ?? local.homePhone;
  const address = local.addresses[0];

  return {
    DisplayName: local.name,
    PrimaryEmailAddr: local.email ? { Address: local.email } : undefined,
    PrimaryPhone: phone ? { FreeFormNumber: phone } : undefined,
    BillAddr: address
      ? {
          Line1: address.line1 ?? undefined,
          Line2: address.line2 ?? undefined,
          City: address.city ?? undefined,
          CountrySubDivisionCode: address.region ?? undefined,
          Country: address.country ?? undefined,
          PostalCode: address.postalCode ?? undefined
        }
      : undefined,
    Active: local.active ?? true
  };
}

/**
 * Refuse an update that would reactivate a QuickBooks record someone
 * inactivated there (QuickBooks names it "… (deleted)"): the push would send
 * Active true and Carbon's name, undoing the inactivation unasked.
 * @throws the REMOTE_INACTIVE Warning
 */
export function assertQboKeepsInactive(args: {
  entityLabel: "customer" | "vendor";
  current: { Active?: boolean; DisplayName?: string } | null;
  payload: { Active?: boolean };
}): void {
  if (args.current?.Active !== false || args.payload.Active === false) return;
  throw new JournalEntrySyncError({
    errorCode: "REMOTE_INACTIVE",
    warning: true,
    message: `The ${args.entityLabel} "${args.current.DisplayName ?? ""}" is inactive in QuickBooks Online: reactivate it there, or mark it inactive in Carbon, then retry`,
    metadata: { displayName: args.current.DisplayName ?? null }
  });
}

/**
 * Map a QBO Customer/Vendor back onto the Carbon contact shape (two-way
 * pull, owner accounting): name, email, phone and billing address per the
 * models. The caller sets the isCustomer/isVendor flags for its entity.
 */
export function mapQboContactToLocal(
  remote: Qbo.Customer | Qbo.Vendor,
  flags: { isCustomer: boolean; isVendor: boolean }
): Partial<Accounting.Contact> {
  const addresses: Accounting.Contact["addresses"] = remote.BillAddr
    ? [
        {
          label: null,
          type: "BILLING",
          line1: remote.BillAddr.Line1 ?? null,
          line2: remote.BillAddr.Line2 ?? null,
          city: remote.BillAddr.City ?? null,
          region: remote.BillAddr.CountrySubDivisionCode ?? null,
          country: remote.BillAddr.Country ?? null,
          postalCode: remote.BillAddr.PostalCode ?? null
        }
      ]
    : [];

  return {
    name: remote.DisplayName,
    email: remote.PrimaryEmailAddr?.Address ?? undefined,
    workPhone: remote.PrimaryPhone?.FreeFormNumber ?? null,
    isCustomer: flags.isCustomer,
    isVendor: flags.isVendor,
    addresses
  };
}

/**
 * A customer or vendor syncer: the rules both parties share when pushed to
 * QuickBooks.
 */
export abstract class QboPartySyncer<
  TRemote extends Qbo.Customer | Qbo.Vendor
> extends QboEntitySyncer<Accounting.Contact, TRemote> {
  protected override shouldSync(
    context: ShouldSyncContext<Accounting.Contact, TRemote>
  ): boolean | string {
    if (context.direction !== "push") return true;
    return (
      inactivePartyCreateSkip({
        isFirstSync: context.isFirstSync,
        active: context.localEntity?.active
      }) ?? true
    );
  }

  /** The payload with the currency QuickBooks creates the party in (`qboPartyCurrency`). */
  protected async withPartyCurrency<T extends object>(
    payload: T,
    currencyCode: string | null | undefined
  ): Promise<T & { CurrencyRef?: Qbo.Ref }> {
    const currencyRef = await qboPartyCurrency(
      {
        provider: this.qboProvider,
        database: this.database,
        companyId: this.companyId
      },
      currencyCode
    );
    return currencyRef ? { ...payload, CurrencyRef: currencyRef } : payload;
  }

  /**
   * Update a linked customer or vendor. QuickBooks fixes a party's currency
   * at create, so the update leaves it out. One inactive in QuickBooks is not
   * reactivated (`assertQboKeepsInactive`), and its name is kept where the
   * company keeps QuickBooks' names (`withPartyName`).
   */
  protected updateParty<
    TPayload extends {
      DisplayName?: string;
      Active?: boolean;
      CurrencyRef?: Qbo.Ref;
    }
  >(args: {
    entityLabel: "customer" | "vendor";
    remoteId: string;
    payload: TPayload;
    read: (remoteId: string) => Promise<TRemote | null>;
    write: (
      body: Omit<TPayload, "CurrencyRef"> & { Id: string; SyncToken: string }
    ) => Promise<TRemote>;
  }): Promise<TRemote> {
    const { CurrencyRef: _fixedAtCreate, ...updatable } = args.payload;
    return updateWithSyncTokenRetry({
      entityLabel: args.entityLabel,
      remoteId: args.remoteId,
      fetchCurrent: async () => {
        const current = await args.read(args.remoteId);
        if (!current) return null;
        assertQboKeepsInactive({
          entityLabel: args.entityLabel,
          current,
          payload: updatable
        });
        return {
          SyncToken: current.SyncToken,
          body: await this.withPartyName(updatable, current)
        };
      },
      update: (syncToken, { body }) =>
        args.write({ ...body, Id: args.remoteId, SyncToken: syncToken })
    });
  }
}

/**
 * Why a customer or vendor is not created in QuickBooks: inactive in Carbon
 * and not linked yet, a new QuickBooks record would be made only to be
 * inactivated (renamed "(deleted)"). Null when it goes.
 */
export function inactivePartyCreateSkip(args: {
  isFirstSync: boolean;
  active: boolean | undefined;
}): string | null {
  return args.isFirstSync && args.active === false
    ? "Inactive in Carbon and not in QuickBooks Online: nothing to create"
    : null;
}
