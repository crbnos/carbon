// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { datetime } from "@carbon/utils/datetime";
import { resolveOrCreateRemoteCounterpart } from "../../../core/counterpart";
import type { Accounting } from "../../../core/types";
import { contactsWithEmailFirst } from "../../../core/utils";
import { parseSageTimestamp, type Sage } from "../models";
import {
  mapContactAddressToSageAddress,
  SageEntitySyncer,
  splitSageContactName
} from "./shared";

type PartyRow = {
  id: string;
  name: string;
  companyId: string;
  taxId: string | null;
  phone: string | null;
  fax: string | null;
  website: string | null;
  currencyCode: string | null;
  updatedAt: string | null;
  locationName: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  stateProvince: string | null;
  postalCode: string | null;
  countryCode: string | null;
  contactFirstName: string | null;
  contactLastName: string | null;
  contactEmail: string | null;
  contactMobilePhone: string | null;
  contactHomePhone: string | null;
  contactWorkPhone: string | null;
};

type SageContactWire = {
  remote?: Sage.Contact;
  payload?: Sage.ContactPayload;
};

/** Map a Carbon customer/supplier onto a Sage `/contacts` write payload. */
export function mapContactToSageContact(
  local: Accounting.Contact,
  contactTypeId: Sage.ContactTypeId
): Sage.ContactPayload {
  const address = mapContactAddressToSageAddress(local);
  const personName = [local.firstName, local.lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  const hasPerson = Boolean(
    personName || local.email || local.workPhone || local.mobilePhone
  );

  return {
    name: local.name,
    contact_type_ids: [contactTypeId],
    ...(local.taxId ? { tax_number: local.taxId } : {}),
    ...(local.currencyCode ? { currency_id: local.currencyCode } : {}),
    ...(hasPerson
      ? {
          main_contact_person: {
            ...(personName ? { name: personName } : { name: local.name }),
            ...(local.email ? { email: local.email } : {}),
            ...(local.workPhone ? { telephone: local.workPhone } : {}),
            ...(local.mobilePhone ? { mobile: local.mobilePhone } : {})
          }
        }
      : {}),
    ...(address ? { main_address: address } : {})
  };
}

/** Map a Sage `/contacts` record onto Carbon's contact shape. */
export function mapSageContactToLocal(
  remote: Sage.Contact,
  args: { companyId: string; isCustomer: boolean }
): Partial<Accounting.Contact> {
  const email = remote.main_contact_person?.email?.trim() || undefined;
  const splitName = splitSageContactName(
    remote.main_contact_person?.name || remote.name
  );

  return {
    name: remote.name,
    companyId: args.companyId,
    ...(email ? { email } : {}),
    ...(remote.tax_number ? { taxId: remote.tax_number } : {}),
    ...(remote.currency?.id ? { currencyCode: remote.currency.id } : {}),
    ...splitName,
    isCustomer: args.isCustomer,
    isVendor: !args.isCustomer
  };
}

/**
 * Shared Sage party syncer backing both `customer` (`CUSTOMER`) and `vendor`
 * (`VENDOR`), keeping the DB/contact-linking logic in one place.
 */
export abstract class SagePartySyncer extends SageEntitySyncer<
  Accounting.Contact,
  SageContactWire
> {
  protected abstract readonly partyTable: "customer" | "supplier";
  protected abstract readonly contactTypeId: Sage.ContactTypeId;

  private listedContacts: Promise<Map<string, Sage.Contact>> | null = null;

  private get isCustomer(): boolean {
    return this.partyTable === "customer";
  }

  protected async fetchLocal(id: string): Promise<Accounting.Contact | null> {
    return (await this.fetchPartiesByIds([id])).get(id) ?? null;
  }

  protected async fetchLocalBatch(
    ids: string[]
  ): Promise<Map<string, Accounting.Contact>> {
    return this.fetchPartiesByIds(ids);
  }

  private async fetchPartiesByIds(
    ids: string[]
  ): Promise<Map<string, Accounting.Contact>> {
    if (ids.length === 0) return new Map();

    const t = this.partyTable;
    const fk = this.isCustomer ? "customerId" : "supplierId";
    const rows = (await (this.database as any)
      .selectFrom(t)
      .leftJoin(`${t}Tax`, `${t}Tax.${fk}`, `${t}.id`)
      .leftJoin(`${t}Location`, `${t}Location.${fk}`, `${t}.id`)
      .leftJoin("address", "address.id", `${t}Location.addressId`)
      .leftJoin(`${t}Contact`, `${t}Contact.${fk}`, `${t}.id`)
      .leftJoin("contact", "contact.id", `${t}Contact.contactId`)
      .select([
        `${t}.id`,
        `${t}.name`,
        `${t}.companyId`,
        `${t}Tax.taxId as taxId`,
        `${t}.phone`,
        `${t}.fax`,
        `${t}.website`,
        `${t}.currencyCode`,
        `${t}.updatedAt`,
        `${t}Location.name as locationName`,
        "address.addressLine1",
        "address.addressLine2",
        "address.city",
        "address.stateProvince",
        "address.postalCode",
        "address.countryCode",
        "contact.firstName as contactFirstName",
        "contact.lastName as contactLastName",
        "contact.email as contactEmail",
        "contact.mobilePhone as contactMobilePhone",
        "contact.homePhone as contactHomePhone",
        "contact.workPhone as contactWorkPhone"
      ])
      .where(`${t}.id`, "in", ids)
      .where(`${t}.companyId`, "=", this.companyId)
      .orderBy(contactsWithEmailFirst)
      .execute()) as PartyRow[];

    const groups = new Map<string, PartyRow[]>();
    for (const row of rows) {
      const list = groups.get(row.id) ?? [];
      list.push(row);
      groups.set(row.id, list);
    }

    const now = datetime.timestamp();
    const result = new Map<string, Accounting.Contact>();
    for (const [id, groupRows] of groups) {
      const first = groupRows[0]!;
      const addresses = groupRows
        .filter((r) => r.addressLine1 || r.city)
        .map((r) => ({
          label: r.locationName ?? null,
          type: null,
          line1: r.addressLine1 ?? null,
          line2: r.addressLine2 ?? null,
          city: r.city ?? null,
          country: r.countryCode ?? null,
          region: r.stateProvince ?? null,
          postalCode: r.postalCode ?? null
        }));

      result.set(id, {
        id: first.id,
        name: first.name,
        firstName: first.contactFirstName ?? "",
        lastName: first.contactLastName ?? "",
        companyId: first.companyId,
        email: first.contactEmail ?? undefined,
        website: first.website ?? null,
        taxId: first.taxId ?? null,
        currencyCode: first.currencyCode ?? "USD",
        balance: null,
        creditLimit: null,
        paymentTerms: null,
        updatedAt: first.updatedAt ?? now,
        workPhone: first.contactWorkPhone ?? first.phone ?? null,
        mobilePhone: first.contactMobilePhone ?? null,
        fax: first.fax ?? null,
        homePhone: first.contactHomePhone ?? null,
        isCustomer: this.isCustomer,
        isVendor: !this.isCustomer,
        addresses,
        raw: first
      });
    }

    return result;
  }

  protected async fetchRemote(id: string): Promise<SageContactWire | null> {
    const remote = await this.sageProvider.getContact(id);
    return remote ? { remote } : null;
  }

  protected override async fetchRemoteBatch(
    ids: string[]
  ): Promise<Map<string, SageContactWire>> {
    const result = new Map<string, SageContactWire>();
    if (ids.length === 0) return result;
    if (ids.length === 1) {
      const found = await this.fetchRemote(ids[0]!);
      if (found) result.set(ids[0]!, found);
      return result;
    }
    this.listedContacts ??= this.sageProvider
      .listContacts(this.contactTypeId)
      .then((list) => new Map(list.map((c) => [c.id, c])));
    const byId = await this.listedContacts;
    for (const id of ids) {
      const remote = byId.get(id);
      if (remote) result.set(id, { remote });
    }
    return result;
  }

  protected async mapToRemote(
    local: Accounting.Contact
  ): Promise<SageContactWire> {
    return { payload: mapContactToSageContact(local, this.contactTypeId) };
  }

  protected async mapToLocal(
    wire: SageContactWire
  ): Promise<Partial<Accounting.Contact>> {
    if (!wire.remote) return {};
    return mapSageContactToLocal(wire.remote, {
      companyId: this.companyId,
      isCustomer: this.isCustomer
    });
  }

  protected getRemoteUpdatedAt(wire: SageContactWire): Date | null {
    return parseSageTimestamp(wire.remote?.updated_at);
  }

  protected async upsertLocal(
    tx: KyselyTx,
    data: Partial<Accounting.Contact>,
    remoteId: string
  ): Promise<string> {
    if (!data.name) {
      throw new Error(
        `Sage ${this.partyTable} ${remoteId} has no name — cannot create a Carbon record`
      );
    }

    const existingId =
      (await this.getLocalId(remoteId)) ??
      (await this.findPartyByName(tx, data.name, remoteId));

    const now = datetime.timestamp();
    const partyId =
      existingId ??
      (
        await (tx as any)
          .insertInto(this.partyTable)
          .values({
            companyId: this.companyId,
            name: data.name,
            createdAt: now,
            updatedAt: now
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;

    await this.upsertContactAndLink(tx, data, partyId);
    return partyId;
  }

  private async findPartyByName(
    tx: KyselyTx,
    name: string,
    remoteId: string
  ): Promise<string | null> {
    const match = await (tx as any)
      .selectFrom(this.partyTable)
      .select("id")
      .where("name", "=", name)
      .where("companyId", "=", this.companyId)
      .executeTakeFirst();
    if (!match) return null;

    const linkedRemoteId = await this.getRemoteId(match.id);
    if (linkedRemoteId && linkedRemoteId !== remoteId) {
      throw new Error(
        `Carbon ${this.partyTable} "${name}" is already linked to Sage contact ${linkedRemoteId}; cannot also link ${remoteId}`
      );
    }
    return match.id;
  }

  private async upsertContactAndLink(
    tx: KyselyTx,
    data: Partial<Accounting.Contact>,
    partyId: string
  ): Promise<void> {
    if (!data.email) return;

    const emailTaken = await tx
      .selectFrom("contact")
      .select("id")
      .where("email", "=", data.email)
      .where("companyId", "=", this.companyId)
      .where("isCustomer", "=", this.isCustomer)
      .executeTakeFirst();

    const existingJunction = this.isCustomer
      ? await tx
          .selectFrom("customerContact")
          .select("contactId")
          .where("customerId", "=", partyId)
          .where("companyId", "=", this.companyId)
          .executeTakeFirst()
      : await tx
          .selectFrom("supplierContact")
          .select("contactId")
          .where("supplierId", "=", partyId)
          .where("companyId", "=", this.companyId)
          .executeTakeFirst();

    if (existingJunction) {
      if (emailTaken) return;
      await tx
        .updateTable("contact")
        .set({ email: data.email })
        .where("id", "=", existingJunction.contactId)
        .where("companyId", "=", this.companyId)
        .where("email", "is", null)
        .execute();
      return;
    }

    if (emailTaken) return;

    const contact = await tx
      .insertInto("contact")
      .values({
        companyId: this.companyId,
        email: data.email,
        firstName: data.firstName ?? "",
        lastName: data.lastName ?? "",
        isCustomer: this.isCustomer
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    if (this.isCustomer) {
      await tx
        .insertInto("customerContact")
        .values({
          companyId: this.companyId,
          customerId: partyId,
          contactId: contact.id
        })
        .execute();
    } else {
      await tx
        .insertInto("supplierContact")
        .values({
          companyId: this.companyId,
          supplierId: partyId,
          contactId: contact.id
        })
        .execute();
    }
  }

  protected async upsertRemote(
    wire: SageContactWire,
    localId: string
  ): Promise<string> {
    const payload = wire.payload!;
    const existingMappedId = await this.getRemoteId(localId);
    const kind = this.isCustomer ? "customer" : "vendor";

    const { remoteId } = await resolveOrCreateRemoteCounterpart({
      provider: this.sageProvider,
      kind,
      keys: {
        name: payload.name,
        email: payload.main_contact_person?.email,
        taxId: payload.tax_number
      },
      existingRemoteId: existingMappedId,
      localId,
      isClaimed: async (candidateId) => {
        const owner = await this.getLocalId(candidateId);
        return owner !== null && owner !== localId;
      }
    });

    if (remoteId) {
      const updated = await this.sageProvider.updateContact(remoteId, payload);
      return updated.id;
    }

    const created = await this.sageProvider.createContact(payload);
    return created.id;
  }
}

export class SageCustomerSyncer extends SagePartySyncer {
  protected readonly partyTable = "customer" as const;
  protected readonly contactTypeId = "CUSTOMER" as const;
}
