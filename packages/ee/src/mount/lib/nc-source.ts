// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { nonConformanceStatus } from "@carbon/database/lifecycle";
import { chunkArray } from "@carbon/utils/arrays";
import { type SqlBool, sql } from "kysely";
import { MOUNT_INTEGRATION_ID } from "./constants";
import type { CarbonNcStatus } from "./nc-read";
import {
  MOUNT_NC_ENTITY_TYPE,
  type MountNcLink,
  type MountNcPriority,
  parseMountNcLink
} from "./nc-types";

/** A company (customer or supplier) as Mount's company record needs it. */
export type NcCompany = {
  id: string;
  readableId: string | null;
  name: string;
  taxId: string | null;
  vatNumber: string | null;
  website: string | null;
};

/** One NC with everything the Mount record is built from. */
export type LoadedNc = {
  id: string;
  readableId: string;
  name: string;
  description: string | null;
  content: unknown;
  priority: MountNcPriority | null;
  status: CarbonNcStatus;
  dueDate: string | null;
  quantity: number | null;
  typeName: string | null;
  createdAt: string;
  createdBy: string;
  createdByName: string | null;
  assignee: string | null;
  items: {
    itemId: string;
    readableId: string | null;
    name: string;
    quantity: number;
  }[];
  unitNumbers: string[];
  customers: NcCompany[];
  suppliers: NcCompany[];
  jobs: {
    jobId: string;
    readableId: string;
    operation: string | null;
    itemReadableId: string | null;
    itemName: string | null;
    quantity: number | null;
  }[];
};

export type NcLinkRow = {
  ncId: string;
  readableId: string;
  status: CarbonNcStatus;
  externalId: string | null;
  link: MountNcLink;
  assignee: string | null;
  createdBy: string;
};

/**
 * Every read and write of the NC loop's Carbon side, scoped to one company.
 * Links live in `externalIntegrationMapping`, one row per NC.
 */
export function createMountNcSource(
  db: Kysely<KyselyDatabase>,
  companyId: string
) {
  const linkRows = () =>
    db
      .selectFrom("externalIntegrationMapping as m")
      .innerJoin("nonConformance as nc", (join) =>
        join
          .onRef("nc.id", "=", "m.entityId")
          .onRef("nc.companyId", "=", "m.companyId")
      )
      .select([
        "nc.id as ncId",
        "nc.nonConformanceId as readableId",
        "nc.status",
        "nc.assignee",
        "nc.createdBy",
        "m.externalId",
        "m.metadata"
      ])
      .where("m.companyId", "=", companyId)
      .where("m.integration", "=", MOUNT_INTEGRATION_ID)
      .where("m.entityType", "=", MOUNT_NC_ENTITY_TYPE);

  const toLinkRow = (row: {
    ncId: string;
    readableId: string;
    status: string;
    assignee: string | null;
    createdBy: string;
    externalId: string | null;
    metadata: unknown;
  }): NcLinkRow => ({
    ncId: row.ncId,
    readableId: row.readableId,
    status: row.status as CarbonNcStatus,
    externalId: row.externalId,
    link: parseMountNcLink(row.metadata),
    assignee: row.assignee,
    createdBy: row.createdBy
  });

  return {
    /**
     * Open NCs opened since the loop was set up that are not in Mount yet,
     * oldest first. One whose last attempt failed waits for its retry time,
     * and one Mount refused waits for a person.
     */
    async listUnsent(sendFrom: string, now: string, limit: number) {
      const rows = await db
        .selectFrom("nonConformance as nc")
        .leftJoin("externalIntegrationMapping as m", (join) =>
          join
            .onRef("m.entityId", "=", "nc.id")
            .on("m.entityType", "=", MOUNT_NC_ENTITY_TYPE)
            .on("m.integration", "=", MOUNT_INTEGRATION_ID)
            .on("m.companyId", "=", companyId)
        )
        .select(["nc.id"])
        .where("nc.companyId", "=", companyId)
        .where("nc.status", "!=", "Closed")
        .where("nc.createdAt", ">=", sendFrom)
        .where("m.externalId", "is", null)
        .where((eb) =>
          eb.or([
            eb("m.id", "is", null),
            eb.and([
              eb(
                sql`coalesce(m.metadata->'problem'->>'final', 'false')`,
                "=",
                "false"
              ),
              sql<SqlBool>`coalesce((m.metadata->'problem'->>'retryAt')::timestamptz <= ${now}::timestamptz, true)`
            ])
          ])
        )
        .orderBy("nc.createdAt", "asc")
        .orderBy("nc.id", "asc")
        .limit(limit)
        .execute();
      return rows.map((row) => row.id);
    },

    async loadNc(ncId: string): Promise<LoadedNc | null> {
      const nc = await db
        .selectFrom("nonConformance as nc")
        .leftJoin("nonConformanceType as type", (join) =>
          join
            .onRef("type.id", "=", "nc.nonConformanceTypeId")
            .onRef("type.companyId", "=", "nc.companyId")
        )
        .leftJoin("user as creator", "creator.id", "nc.createdBy")
        .select([
          "nc.id",
          "nc.nonConformanceId",
          "nc.name",
          "nc.description",
          "nc.content",
          "nc.priority",
          "nc.status",
          "nc.dueDate",
          "nc.quantity",
          "nc.createdAt",
          "nc.createdBy",
          "nc.assignee",
          "type.name as typeName",
          "creator.fullName as createdByName"
        ])
        .where("nc.id", "=", ncId)
        .where("nc.companyId", "=", companyId)
        .executeTakeFirst();
      if (!nc) return null;

      const [items, units, customers, suppliers, jobs] = await Promise.all([
        db
          .selectFrom("nonConformanceItem as nci")
          .innerJoin("item", (join) =>
            join
              .onRef("item.id", "=", "nci.itemId")
              .onRef("item.companyId", "=", "nci.companyId")
          )
          .select([
            "nci.itemId",
            "item.readableId",
            "item.name",
            "nci.quantity"
          ])
          .where("nci.nonConformanceId", "=", ncId)
          .where("nci.companyId", "=", companyId)
          .orderBy("nci.createdAt", "asc")
          .orderBy("nci.id", "asc")
          .execute(),
        db
          .selectFrom("trackedEntity as te")
          .leftJoin("receipt", (join) =>
            join
              .onRef("receipt.id", "=", "te.sourceDocumentId")
              .onRef("receipt.companyId", "=", "te.companyId")
              .on("te.sourceDocument", "=", "Receipt")
          )
          .select(["te.readableId", "receipt.supplierId"])
          .where("te.companyId", "=", companyId)
          .where("te.id", "in", (eb) =>
            eb
              .selectFrom("nonConformanceTrackedEntity")
              .select("trackedEntityId")
              .where("nonConformanceId", "=", ncId)
              .where("companyId", "=", companyId)
              .union(
                eb
                  .selectFrom("nonConformanceItemTrackedEntity")
                  .select("trackedEntityId")
                  .where("nonConformanceId", "=", ncId)
                  .where("companyId", "=", companyId)
              )
          )
          .execute(),
        db
          .selectFrom("customer")
          .leftJoin("customerTax as tax", (join) =>
            join
              .onRef("tax.customerId", "=", "customer.id")
              .on("tax.companyId", "=", companyId)
          )
          .select([
            "customer.id",
            "customer.readableId",
            "customer.name",
            "tax.taxId",
            "tax.vatNumber",
            "customer.website"
          ])
          .where("customer.companyId", "=", companyId)
          .where((eb) =>
            eb.or([
              eb(
                "customer.id",
                "in",
                eb
                  .selectFrom("nonConformanceCustomer")
                  .select("customerId")
                  .where("nonConformanceId", "=", ncId)
                  .where("companyId", "=", companyId)
              ),
              // The customer of the job the NC was raised on.
              eb(
                "customer.id",
                "in",
                eb
                  .selectFrom("nonConformanceJobOperation as njo")
                  .innerJoin("job", (join) =>
                    join
                      .onRef("job.id", "=", "njo.jobId")
                      .onRef("job.companyId", "=", "njo.companyId")
                  )
                  .select("job.customerId")
                  .where("njo.nonConformanceId", "=", ncId)
                  .where("njo.companyId", "=", companyId)
                  .where("job.customerId", "is not", null)
              )
            ])
          )
          .execute(),
        db
          .selectFrom("supplier")
          .leftJoin("supplierTax as tax", (join) =>
            join
              .onRef("tax.supplierId", "=", "supplier.id")
              .on("tax.companyId", "=", companyId)
          )
          .select([
            "supplier.id",
            "supplier.readableId",
            "supplier.name",
            "tax.taxId",
            "tax.vatNumber",
            "supplier.website"
          ])
          .where("supplier.companyId", "=", companyId)
          .where(
            "supplier.id",
            "in",
            db
              .selectFrom("nonConformanceSupplier")
              .select("supplierId")
              .where("nonConformanceId", "=", ncId)
              .where("companyId", "=", companyId)
          )
          .execute(),
        db
          .selectFrom("nonConformanceJobOperation as njo")
          .innerJoin("job", (join) =>
            join
              .onRef("job.id", "=", "njo.jobId")
              .onRef("job.companyId", "=", "njo.companyId")
          )
          .leftJoin("jobOperation as op", (join) =>
            join
              .onRef("op.id", "=", "njo.jobOperationId")
              .onRef("op.companyId", "=", "njo.companyId")
          )
          .leftJoin("item", (join) =>
            join
              .onRef("item.id", "=", "job.itemId")
              .onRef("item.companyId", "=", "job.companyId")
          )
          .select([
            "job.id as jobId",
            "job.jobId as readableId",
            "op.description as operation",
            "item.readableId as itemReadableId",
            "item.name as itemName",
            "job.quantity"
          ])
          .where("njo.nonConformanceId", "=", ncId)
          .where("njo.companyId", "=", companyId)
          .execute()
      ]);

      // The supplier of a received lot on the NC counts as the NC's supplier.
      const receiptSupplierIds = units
        .map((unit) => unit.supplierId)
        .filter((id): id is string => Boolean(id))
        .filter((id) => !suppliers.some((supplier) => supplier.id === id));
      const receiptSuppliers =
        receiptSupplierIds.length > 0
          ? await db
              .selectFrom("supplier")
              .leftJoin("supplierTax as tax", (join) =>
                join
                  .onRef("tax.supplierId", "=", "supplier.id")
                  .on("tax.companyId", "=", companyId)
              )
              .select([
                "supplier.id",
                "supplier.readableId",
                "supplier.name",
                "tax.taxId",
                "tax.vatNumber",
                "supplier.website"
              ])
              .where("supplier.companyId", "=", companyId)
              .where("supplier.id", "in", [...new Set(receiptSupplierIds)])
              .execute()
          : [];

      return {
        id: nc.id,
        readableId: nc.nonConformanceId,
        name: nc.name,
        description: nc.description,
        content: nc.content,
        priority: (nc.priority as MountNcPriority | null) ?? null,
        status: nc.status as CarbonNcStatus,
        dueDate: toDateString(nc.dueDate),
        quantity: nc.quantity === null ? null : Number(nc.quantity),
        typeName: nc.typeName,
        createdAt: toInstant(nc.createdAt),
        createdBy: nc.createdBy,
        createdByName: nc.createdByName,
        assignee: nc.assignee,
        items: items.map((item) => ({
          itemId: item.itemId,
          readableId: item.readableId,
          name: item.name,
          quantity: Number(item.quantity)
        })),
        unitNumbers: units
          .map((unit) => unit.readableId)
          .filter((value): value is string => Boolean(value)),
        customers: dedupeById(customers.map(toCompany)),
        suppliers: dedupeById(
          [...suppliers, ...receiptSuppliers].map(toCompany)
        ),
        jobs: dedupeBy(
          jobs.map((job) => ({
            jobId: job.jobId,
            readableId: job.readableId,
            operation: job.operation,
            itemReadableId: job.itemReadableId,
            itemName: job.itemName,
            quantity: job.quantity === null ? null : Number(job.quantity)
          })),
          (job) => job.jobId
        )
      };
    },

    async getLink(ncId: string): Promise<NcLinkRow | null> {
      const row = await linkRows()
        .where("m.entityId", "=", ncId)
        .executeTakeFirst();
      return row ? toLinkRow(row) : null;
    },

    async getLinksByExternalIds(
      externalIds: string[]
    ): Promise<Map<string, NcLinkRow>> {
      const links = new Map<string, NcLinkRow>();
      for (const ids of chunkArray([...new Set(externalIds)], 100)) {
        const rows = await linkRows()
          .where("m.externalId", "in", ids)
          .execute();
        for (const row of rows) {
          if (row.externalId) links.set(row.externalId, toLinkRow(row));
        }
      }
      return links;
    },

    /** Sent NCs still open in Carbon, least recently checked first. */
    async listOpenLinked(limit: number): Promise<NcLinkRow[]> {
      const rows = await linkRows()
        .where("m.externalId", "is not", null)
        .where("nc.status", "!=", "Closed")
        .orderBy("m.lastSyncedAt", "asc")
        .orderBy("m.id", "asc")
        .limit(limit)
        .execute();
      return rows.map(toLinkRow);
    },

    async listWaiting(): Promise<NcLinkRow[]> {
      const rows = await linkRows()
        .where(sql`m.metadata->'completion'->>'state'`, "=", "waiting")
        .execute();
      return rows.map(toLinkRow);
    },

    /** NCs with a failed send or update; only `ncIds` when given. */
    async listWithProblems(ncIds: string[] | null): Promise<NcLinkRow[]> {
      // ->> reads a cleared problem (JSON null) as SQL NULL.
      let query = linkRows().where(sql`m.metadata->>'problem'`, "is not", null);
      if (ncIds) {
        if (ncIds.length === 0) return [];
        query = query.where("m.entityId", "in", ncIds);
      }
      const rows = await query.execute();
      return rows.map(toLinkRow);
    },

    /** Waiting or ready NCs that a person has since completed in Carbon. */
    async listSettledInCarbon(): Promise<NcLinkRow[]> {
      const rows = await linkRows()
        .where("nc.status", "=", "Closed")
        .where(sql`m.metadata->'completion'->>'state'`, "in", [
          "waiting",
          "ready"
        ])
        .execute();
      return rows.map(toLinkRow);
    },

    /**
     * Write an NC's link whole. Unsent NCs keep a row with no external id, so
     * the reason they are not in Mount can be shown and retried.
     */
    async writeLink(
      ncId: string,
      externalId: string | null,
      link: MountNcLink,
      now: string
    ) {
      await db
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: MOUNT_NC_ENTITY_TYPE,
          entityId: ncId,
          integration: MOUNT_INTEGRATION_ID,
          externalId,
          companyId,
          metadata: JSON.stringify(link),
          lastSyncedAt: now,
          remoteUpdatedAt: link.mount?.updatedAt ?? null,
          createdBy: "system",
          createdAt: now,
          updatedAt: now
        } as never)
        .onConflict((oc) =>
          oc
            .columns(["entityType", "entityId", "integration", "companyId"])
            .doUpdateSet({
              externalId,
              metadata: JSON.stringify(link),
              lastSyncedAt: now,
              remoteUpdatedAt: link.mount?.updatedAt ?? null,
              updatedAt: now
            } as never)
        )
        .execute();
    },

    /** Mark NCs as checked, so the next pass starts with the others. */
    async touchLinks(ncIds: string[], now: string) {
      if (ncIds.length === 0) return;
      await db
        .updateTable("externalIntegrationMapping")
        .set({ lastSyncedAt: now })
        .where("companyId", "=", companyId)
        .where("integration", "=", MOUNT_INTEGRATION_ID)
        .where("entityType", "=", MOUNT_NC_ENTITY_TYPE)
        .where("entityId", "in", ncIds)
        .execute();
    },

    /** The Mount id of a record Carbon already sent (part, customer, supplier, job). */
    async getExternalId(entityType: string, entityId: string) {
      const row = await db
        .selectFrom("externalIntegrationMapping")
        .select("externalId")
        .where("companyId", "=", companyId)
        .where("integration", "=", MOUNT_INTEGRATION_ID)
        .where("entityType", "=", entityType)
        .where("entityId", "=", entityId)
        .executeTakeFirst();
      return row?.externalId ?? null;
    },

    /**
     * Moves the NC from Registered to In Progress, as Mount has started on it.
     * Any other status is left alone; the write names the status it moves from.
     */
    async startInCarbon(ncId: string, now: string): Promise<boolean> {
      const rows = await db
        .updateTable("nonConformance")
        .set({ status: "In Progress", updatedBy: "system", updatedAt: now })
        .where("id", "=", ncId)
        .where("companyId", "=", companyId)
        .where(
          "status",
          "in",
          nonConformanceStatus.from("In Progress", ["Registered"])
        )
        .returning("id")
        .execute();
      return rows.length > 0;
    }
  };
}

export type MountNcSource = ReturnType<typeof createMountNcSource>;

function toCompany(row: {
  id: string;
  readableId: string | null;
  name: string;
  taxId: string | null;
  vatNumber: string | null;
  website: string | null;
}): NcCompany {
  return {
    id: row.id,
    readableId: row.readableId,
    name: row.name,
    taxId: row.taxId,
    vatNumber: row.vatNumber,
    website: row.website
  };
}

function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  return dedupeBy(rows, (row) => row.id);
}

function dedupeBy<T>(rows: T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const value = key(row);
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

/** Kysely returns timestamp columns as `Date` despite their `string` type. */
function toInstant(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** A DATE column arrives through Kysely as a `YYYY-MM-DD` string. */
function toDateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value).slice(0, 10);
}
