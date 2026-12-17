// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Vendors in Ramp become suppliers in Carbon, when another system holds Ramp's
 * accounting connection.
 *
 * Each run lists every active vendor and looks only at those Carbon has no link
 * for. One that matches a supplier is linked, one that matches nothing becomes
 * a supplier with its contact and address, and one that could be several is
 * left to a person. After the link Carbon owns the supplier: nothing that later
 * changes in Ramp is written to it.
 */

import type { KyselyTx } from "@carbon/database/client";
import { createMappingService } from "@carbon/ee/accounting";
import {
  decideRampVendorSupplier,
  isRampInboundFamilyEnabled,
  isRampPayee,
  linkAccountingVendor,
  type RampClient,
  type RampVendorCandidate,
  type RampVendorContact,
  type RampVendorProfile,
  rampAccountingIntegration,
  rampOwnsCodingSurface,
  rampVendorDetails,
  rampVendorKeys,
  rampVendorNeedsContacts
} from "@carbon/ee/ramp.server";
import { getLogger } from "@carbon/logger";
import { sql } from "kysely";
import { mapWithConcurrency } from "../../../backups/scope";
import { recordRampFamilyError } from "./ramp-sync-observability";
import {
  clearSettledRampRows,
  type FailItem,
  type RampSyncContext,
  recordRampFamilyFailure,
  recordRampSyncFailures,
  resolveRampFamilyFailure
} from "./ramp-sync-shared";

const logger = getLogger("jobs", "ramp-sync");

/** Sync Activity entity type of a vendor, keyed by its id in Ramp. */
const RAMP_VENDOR_ROW = "rampVendor";

/** Vendors whose contacts are read from Ramp at a time. */
const CONTACT_READS = 4;

/** What one run of the vendor import did. */
export type RampVendorResult = {
  /** New suppliers. */
  created: number;
  /** Vendors matched to a supplier that was there. */
  linked: number;
  failed: number;
  error?: string;
};

type UnlinkedVendor = {
  vendor: RampVendorProfile;
  contacts: RampVendorContact[];
};

/** The supplier of each of these Ramp vendors that has one. */
async function loadLinkedSuppliers(
  ctx: RampSyncContext,
  vendorIds: string[]
): Promise<Map<string, string>> {
  if (vendorIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping")
    .select(["externalId", "entityId"])
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "vendor")
    .where("externalId", "in", vendorIds)
    .execute();
  return new Map(rows.map((row) => [row.externalId!, row.entityId]));
}

/** The suppliers that answer any key of one page of vendors. */
async function loadCandidates(
  ctx: RampSyncContext,
  accountingIntegrationId: string | undefined,
  vendors: UnlinkedVendor[]
): Promise<RampVendorCandidate[]> {
  const keys = vendors.map(({ vendor, contacts }) =>
    rampVendorKeys(vendor, contacts)
  );
  const names = [...new Set(keys.flatMap((key) => key.names))];
  const emails = [...new Set(keys.flatMap((key) => key.emails))];
  const present = (values: (string | null | undefined)[]) =>
    values.filter((value): value is string => !!value);
  const references = present(
    vendors.map(({ vendor }) => vendor.external_vendor_id?.trim().toLowerCase())
  );
  const accountingVendorIds = present(
    vendors.map(({ vendor }) => vendor.accounting_vendor_remote_id)
  );
  const rows = await ctx.db
    .selectFrom("supplier")
    .leftJoin("externalIntegrationMapping as ramp", (join) =>
      join
        .onRef("ramp.entityId", "=", "supplier.id")
        .onRef("ramp.companyId", "=", "supplier.companyId")
        .on("ramp.entityType", "=", "vendor")
        .on("ramp.integration", "=", "ramp")
    )
    .leftJoin("externalIntegrationMapping as accounting", (join) =>
      join
        .onRef("accounting.entityId", "=", "supplier.id")
        .onRef("accounting.companyId", "=", "supplier.companyId")
        .on("accounting.entityType", "=", "vendor")
        .on("accounting.integration", "=", accountingIntegrationId ?? "")
    )
    .select((eb) => [
      "supplier.id as supplierId",
      "supplier.readableId",
      "supplier.name",
      "ramp.externalId as rampVendorId",
      "accounting.externalId as accountingVendorId",
      eb
        .selectFrom("supplierContact")
        .innerJoin("contact", "contact.id", "supplierContact.contactId")
        .whereRef("supplierContact.supplierId", "=", "supplier.id")
        .whereRef("supplierContact.companyId", "=", "supplier.companyId")
        .where("contact.email", "is not", null)
        .select(sql<string[]>`array_agg("contact"."email")`.as("emails"))
        .as("emails")
    ])
    .where("supplier.companyId", "=", ctx.companyId)
    .where((eb) => {
      const any = (values: string[]) => sql`ANY(${values}::text[])`;
      return eb.or([
        sql<boolean>`lower(trim("supplier"."name")) = ${any(names)}`,
        sql<boolean>`lower("supplier"."id") = ${any(references)}`,
        sql<boolean>`lower("supplier"."readableId") = ${any(references)}`,
        sql<boolean>`"accounting"."externalId" = ${any(accountingVendorIds)}`,
        eb.exists(
          eb
            .selectFrom("supplierContact")
            .innerJoin("contact", "contact.id", "supplierContact.contactId")
            .whereRef("supplierContact.supplierId", "=", "supplier.id")
            .whereRef("supplierContact.companyId", "=", "supplier.companyId")
            .where(
              sql<boolean>`lower(trim("contact"."email")) = ${any(emails)}`
            )
            .select("supplierContact.id")
        )
      ]);
    })
    .execute();
  return rows.map((row) => ({ ...row, emails: row.emails ?? [] }));
}

/** A supplier with the vendor's contact and address. */
async function insertSupplier(
  trx: KyselyTx,
  ctx: RampSyncContext,
  name: string,
  { vendor, contacts }: UnlinkedVendor
): Promise<{ id: string; readableId: string }> {
  const { companyId, createdBy } = ctx;
  const { contact, address } = rampVendorDetails(vendor, contacts);
  const supplier = await trx
    .insertInto("supplier")
    .values({ name, companyId, createdBy })
    .returning(["id", "readableId"])
    .executeTakeFirstOrThrow();

  if (address) {
    const country = address.countryCode
      ? await trx
          .selectFrom("country")
          .select("alpha2")
          .where("alpha2", "=", address.countryCode)
          .executeTakeFirst()
      : undefined;
    const row = await trx
      .insertInto("address")
      .values({ ...address, countryCode: country?.alpha2 ?? null, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("supplierLocation")
      .values({
        supplierId: supplier.id,
        addressId: row.id,
        name: address.city ?? address.addressLine1 ?? name,
        companyId
      })
      .execute();
  }

  if (contact) {
    const row = await trx
      .insertInto("contact")
      .values({
        companyId,
        email: contact.email?.trim(),
        firstName: contact.first_name || null,
        lastName: contact.last_name || null,
        workPhone: contact.phone || null,
        isCustomer: false
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const link = await trx
      .insertInto("supplierContact")
      .values({ supplierId: supplier.id, contactId: row.id, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("supplier")
      .set({ purchasingContactId: link.id })
      .where("id", "=", supplier.id)
      .where("companyId", "=", companyId)
      .execute();
  }
  return supplier;
}

/**
 * Link suppliers to the accounting system's vendors that Ramp reports for them,
 * so Carbon's own vendor sync updates that vendor and creates no second one. A
 * supplier or a vendor that already has a link keeps it.
 */
async function linkAccountingVendors(
  db: RampSyncContext["db"] | KyselyTx,
  ctx: RampSyncContext,
  accountingIntegrationId: string | undefined,
  links: { supplierId: string; vendor: RampVendorProfile }[]
): Promise<void> {
  const rows = links.flatMap(({ supplierId, vendor }) =>
    vendor.accounting_vendor_remote_id
      ? [{ supplierId, externalId: vendor.accounting_vendor_remote_id }]
      : []
  );
  if (!accountingIntegrationId || rows.length === 0) return;
  await db
    .insertInto("externalIntegrationMapping")
    .values(
      rows.map(({ supplierId, externalId }) => ({
        entityType: "vendor",
        entityId: supplierId,
        integration: accountingIntegrationId,
        externalId,
        companyId: ctx.companyId,
        createdBy: ctx.createdBy
      }))
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/** The accounting system's vendor of each of these suppliers that has one. */
async function loadAccountingVendorIds(
  ctx: RampSyncContext,
  accountingIntegrationId: string | undefined,
  supplierIds: string[]
): Promise<Map<string, string>> {
  if (!accountingIntegrationId || supplierIds.length === 0) return new Map();
  const rows = await ctx.db
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "externalId"])
    .where("companyId", "=", ctx.companyId)
    .where("integration", "=", accountingIntegrationId)
    .where("entityType", "=", "vendor")
    .where("entityId", "in", supplierIds)
    .execute();
  return new Map(rows.map((row) => [row.entityId, row.externalId!]));
}

/**
 * Bring the vendors added in Ramp into Carbon as suppliers.
 *
 * @param accountingIntegrationId - Carbon's accounting integration. The vendor
 * ids Ramp reports are its ids only when it holds Ramp's accounting connection
 * (`rampAccountingIntegration`); otherwise vendors are matched by what Carbon
 * and Ramp hold themselves.
 */
export async function syncRampVendors(
  ctx: RampSyncContext,
  ramp: RampClient,
  accountingIntegrationId: string | undefined
): Promise<RampVendorResult> {
  const result: RampVendorResult = { created: 0, linked: 0, failed: 0 };
  if (
    rampOwnsCodingSurface(ctx.metadata) ||
    !isRampInboundFamilyEnabled("vendors", ctx.metadata)
  ) {
    return result;
  }
  const accounting = rampAccountingIntegration(
    ctx.metadata.accountingConnectionProvider,
    accountingIntegrationId
  );
  const failed: FailItem[] = [];
  // Ramp sends a vendor's bills to the accounting system only once the vendor
  // is linked there. An order links it, but Ramp may not have read the new
  // accounting vendor when the order goes out, so each run completes the link.
  const missingLinks: { vendorId: string; accountingVendorId: string }[] = [];
  const takenAccountingVendors = new Set<string>();

  /** One vendor without a link; `candidates` learns of what it settles. */
  const settle = async (
    entry: UnlinkedVendor,
    candidates: RampVendorCandidate[]
  ) => {
    const { vendor, contacts } = entry;
    const decision = decideRampVendorSupplier(vendor, contacts, candidates);
    if (decision.action === "ask") {
      failed.push({ id: vendor.id, message: decision.message });
      return;
    }
    const supplier = await ctx.db.transaction().execute(async (trx) => {
      const { id, readableId } =
        decision.action === "create"
          ? await insertSupplier(trx, ctx, decision.name, entry)
          : { id: decision.supplierId, readableId: "" };
      await createMappingService(trx, ctx.companyId).link(
        "vendor",
        id,
        "ramp",
        vendor.id,
        { createdBy: ctx.createdBy }
      );
      await linkAccountingVendors(trx, ctx, accounting, [
        { supplierId: id, vendor }
      ]);
      return { id, readableId };
    });
    if (decision.action === "create") {
      result.created += 1;
      candidates.push({
        supplierId: supplier.id,
        readableId: supplier.readableId,
        name: decision.name,
        emails: contacts.flatMap(({ email }) => (email ? [email] : [])),
        rampVendorId: vendor.id,
        accountingVendorId: accounting
          ? (vendor.accounting_vendor_remote_id ?? null)
          : null
      });
      return;
    }
    result.linked += 1;
    const match = candidates.find((c) => c.supplierId === supplier.id);
    if (match) match.rampVendorId = vendor.id;
  };

  try {
    for await (const page of ramp.listVendorProfiles()) {
      const vendors = page.filter(isRampPayee);
      const linked = await loadLinkedSuppliers(
        ctx,
        vendors.map((vendor) => vendor.id)
      );
      await linkAccountingVendors(
        ctx.db,
        ctx,
        accounting,
        vendors.flatMap((vendor) => {
          const supplierId = linked.get(vendor.id);
          return supplierId ? [{ supplierId, vendor }] : [];
        })
      );
      for (const { accounting_vendor_remote_id: id } of page) {
        if (id) takenAccountingVendors.add(id);
      }
      const accountingVendorIds = await loadAccountingVendorIds(
        ctx,
        accounting,
        [...linked.values()]
      );
      for (const vendor of vendors) {
        const accountingVendorId = accountingVendorIds.get(
          linked.get(vendor.id) ?? ""
        );
        if (accountingVendorId && !vendor.accounting_vendor_remote_id) {
          missingLinks.push({ vendorId: vendor.id, accountingVendorId });
        }
      }

      const unlinked: UnlinkedVendor[] = vendors.flatMap((vendor) =>
        linked.has(vendor.id) ? [] : [{ vendor, contacts: [] }]
      );
      if (unlinked.length === 0) continue;
      let candidates = await loadCandidates(ctx, accounting, unlinked);
      const needContacts = unlinked.filter(({ vendor }) =>
        rampVendorNeedsContacts(vendor, candidates)
      );
      if (needContacts.length > 0) {
        await mapWithConcurrency(needContacts, CONTACT_READS, async (entry) => {
          entry.contacts = await ramp.readVendorContacts(entry.vendor.id);
        });
        candidates = await loadCandidates(ctx, accounting, unlinked);
      }
      for (const entry of unlinked) {
        try {
          await settle(entry, candidates);
        } catch (error) {
          logger.error("Ramp vendor import failed", {
            companyId: ctx.companyId,
            rampVendorId: entry.vendor.id,
            error
          });
          failed.push({
            id: entry.vendor.id,
            message: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
    for (const { vendorId, accountingVendorId } of missingLinks) {
      // Ramp links an accounting vendor to one vendor.
      if (takenAccountingVendors.has(accountingVendorId)) continue;
      await linkAccountingVendor(ramp, vendorId, accountingVendorId);
    }
    await clearSettledRampRows(
      ctx,
      RAMP_VENDOR_ROW,
      failed.map((item) => item.id)
    );
    await resolveRampFamilyFailure(ctx, "vendors");
  } catch (familyError) {
    logger.error("Ramp vendor import stopped", {
      companyId: ctx.companyId,
      error: familyError
    });
    recordRampFamilyError(result, familyError);
    await recordRampFamilyFailure(ctx, "vendors", familyError);
  }

  if (failed.length > 0) {
    await recordRampSyncFailures(ctx, {
      entityType: RAMP_VENDOR_ROW,
      direction: "pull-from-accounting",
      failures: failed
    });
  }
  result.failed += failed.length;
  return result;
}
