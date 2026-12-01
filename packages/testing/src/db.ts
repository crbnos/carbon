// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getPostgresClient,
  type Kysely,
  type KyselyDatabase
} from "@carbon/database/client";
import { PostgresDriver } from "kysely";
import { Pool } from "pg";

export type Db = Kysely<KyselyDatabase>;

/** The company a run works in. Every question filters by its id. */
export interface Company {
  id: string;
}

/** A connection that can only read: every change a test makes goes through the app. */
export function connect(databaseUrl: string): Db {
  return getPostgresClient(
    new Pool({
      connectionString: databaseUrl,
      options: "-c default_transaction_read_only=on"
    }),
    PostgresDriver
  );
}

/** The company of the user the run signs in as; it must be exactly one. */
export async function companyOf(db: Db, email: string): Promise<Company> {
  const companies = await db
    .selectFrom("userToCompany")
    .innerJoin("user", "user.id", "userToCompany.userId")
    .where("user.email", "=", email)
    .select("userToCompany.companyId as id")
    .execute();
  const [company] = companies;
  if (companies.length !== 1 || !company) {
    throw new Error(
      `${email} belongs to ${companies.length} companies; the run needs exactly one`
    );
  }
  return company;
}
