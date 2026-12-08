// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The database tests' `test`. Its fixtures are the resources a test holds and
// the company most need; they are made only for a test that asks for them.
// What a test sets up beyond that it makes by calling a builder in
// `fixtures/`. No builder is imported here, and none is cleaned up: CI runs the
// test files that import what a change touches, and the run's teardown
// (`setup.ts`) removes every row at once.

import { Client } from "pg";
import { test as base } from "vitest";
import { callersOf, type TwoCompanies } from "./callers";
import { createCompany } from "./company";
import {
  connectLocalTestDatabase,
  databaseOver,
  type Db,
  workerDatabase
} from "./database";
import { localDatabaseUrl } from "./database-url";
import { getTestServiceRoleClient } from "./supabase";

export { expect } from "vitest";

export const test = base
  /** The worker's connection, which its tests use one after the other: one, so
   *  requests in the real seam share it as they share one transaction's
   *  connection in production. The environment opens and closes it. */
  .extend("db", { scope: "worker" }, () => workerDatabase())
  /** Opens one more connection, for a test that holds a lock on one while it
   *  waits on another. */
  .extend("connect", ({}, { onCleanup }) => {
    const opened: Db[] = [];
    onCleanup(async () => {
      await Promise.all(opened.map((db) => db.destroy()));
    });
    return async (options?: { maxConnections?: number }) => {
      const db = await connectLocalTestDatabase(options);
      opened.push(db);
      return db;
    };
  })
  /** A `pg` client on a connection of its own, for code that takes one. */
  .extend("pg", async ({}, { onCleanup }) => {
    const client = new Client({ connectionString: localDatabaseUrl() });
    await client.connect();
    onCleanup(() => client.end());
    return client;
  })
  /** One transaction for the whole test, rolled back when it ends: for rows, or
   *  DDL on a table of the test's own, that must never reach another test. A
   *  lock it takes is held to the end, so it must not write to a row or a table
   *  another test uses. Code that opens a transaction of its own cannot run in
   *  it. */
  .extend("transaction", async ({ pg }, { onCleanup }) => {
    const db = await databaseOver(pg).startTransaction().execute();
    onCleanup(async () => {
      await db.rollback().execute();
    });
    return { db, client: pg };
  })
  /** The local PostgREST as the service role. */
  .extend("client", () => getTestServiceRoleClient())
  /** A company with its accounts, an item to buy, make and sell, a customer and
   *  a supplier. */
  .extend("company", ({ db }) => createCompany(db))
  /** Another company, with the same kinds of rows. */
  .extend("otherCompany", ({ db }) => createCompany(db))
  /** Callers in `company`, through the service role: an operation's own filters
   *  are what keeps `otherCompany`'s rows out. */
  .extend("as", ({ company, client }) => callersOf(company, client))
  /** Both companies and `as`, for a helper that works in both. */
  .extend(
    "companies",
    ({ company, otherCompany, client, as }): TwoCompanies => ({
      company,
      otherCompany,
      client,
      as
    })
  );
