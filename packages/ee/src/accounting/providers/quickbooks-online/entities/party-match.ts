// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { KyselyTx } from "@carbon/database/client";
import { sql } from "kysely";

/** A party name compared without case or repeated spaces. */
export function normalizePartyName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The Carbon record a pulled QuickBooks customer or vendor stands for, by
 * name, when no link exists yet: an exact name first, else the only record
 * whose name differs by case or spacing. A record already linked to another
 * QuickBooks record is never taken. Null when none, or when the match is
 * ambiguous.
 */
export function pickPartyByName(
  name: string,
  candidates: { id: string; name: string }[]
): string | null {
  const exact = candidates.filter((candidate) => candidate.name === name);
  if (exact.length === 1) return exact[0]!.id;
  const wanted = normalizePartyName(name);
  const loose = candidates.filter(
    (candidate) => normalizePartyName(candidate.name) === wanted
  );
  return loose.length === 1 ? loose[0]!.id : null;
}

type UnlinkedPartySearch = {
  table: "customer" | "supplier";
  entityType: "customer" | "vendor";
  integration: string;
  companyId: string;
};

/** Unlinked Carbon customers or suppliers whose name matches, loosely. */
export async function findUnlinkedPartiesByName(
  tx: KyselyTx,
  args: UnlinkedPartySearch & { name: string }
): Promise<{ id: string; name: string }[]> {
  return unlinkedParties(tx, args)
    .where(
      sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`,
      "=",
      normalizePartyName(args.name)
    )
    .execute();
}

/** Unlinked Carbon customers or suppliers with a contact of that email. */
export async function findUnlinkedPartiesByEmail(
  tx: KyselyTx,
  args: UnlinkedPartySearch & { email: string }
): Promise<{ id: string; name: string }[]> {
  const { table } = args;
  const link = `${table}Contact`;
  return unlinkedParties(tx, args)
    .where(
      sql<boolean>`EXISTS (SELECT 1 FROM ${sql.table(link)} link JOIN "contact" ON "contact"."id" = link."contactId" WHERE link.${sql.ref(`${table}Id`)} = ${sql.ref(`${table}.id`)} AND lower(btrim("contact"."email")) = ${args.email.trim().toLowerCase()})`
    )
    .execute();
}

const unlinkedParties = (tx: KyselyTx, args: UnlinkedPartySearch) =>
  tx
    .selectFrom(args.table)
    .select(["id", "name"])
    .where("companyId", "=", args.companyId)
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("externalIntegrationMapping")
            .select("id")
            .where("externalIntegrationMapping.companyId", "=", args.companyId)
            .where(
              "externalIntegrationMapping.integration",
              "=",
              args.integration
            )
            .where(
              "externalIntegrationMapping.entityType",
              "=",
              args.entityType
            )
            .whereRef(
              "externalIntegrationMapping.entityId",
              "=",
              `${args.table}.id`
            )
        )
      )
    );
