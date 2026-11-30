// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The database tests' `test`. Its fixtures are the resources a test holds and
// the company most need; they are made only for a test that asks for them.
// What a test sets up beyond that it makes by calling a builder in
// `fixtures/`. No builder is imported here, and none is cleaned up: CI runs the
// test files that import what a change touches, and the run's teardown
// (`setup.ts`) removes every row at once.

import type { Pool } from "pg";
import { test as base } from "vitest";
import { callersOf, type TwoCompanies } from "./callers";
import { createCompany } from "./company";
import {
  connectFrom,
  connectLocalTestDatabase,
  type Db,
  openTransaction
} from "./database";
import { localServiceRoleClient } from "./supabase";

export { expect } from "vitest";

export const test = base
  /** The worker's warm connections that no test holds now, each a pool of one. */
  .extend("idle", { scope: "worker" }, async ({}, { onCleanup }) => {
    const idle: Pool[] = [];
    onCleanup(async () => {
      await Promise.all(idle.map((pool) => pool.end()));
    });
    return idle;
  })
  /** The test's connection: one, so requests in the real seam share it as they
   *  share one transaction's connection in production. */
  .extend("db", async ({ idle }, { onCleanup }) => {
    const db = await connectFrom(idle);
    onCleanup(() => db.destroy());
    return db;
  })
  /** The file's connection, for what its tests share (`test.beforeAll`). */
  .extend("fileDb", { scope: "file" }, async ({ idle }, { onCleanup }) => {
    const db = await connectFrom(idle);
    onCleanup(() => db.destroy());
    return db;
  })
  /** Opens one more connection, for a test that holds a lock on one while it
   *  waits on another. */
  .extend("connect", ({ idle }, { onCleanup }) => {
    const opened: Db[] = [];
    onCleanup(async () => {
      await Promise.all(opened.map((db) => db.destroy()));
    });
    return async (options?: { maxConnections?: number }) => {
      const db = options
        ? await connectLocalTestDatabase(options)
        : await connectFrom(idle);
      opened.push(db);
      return db;
    };
  })
  /** One transaction for the whole test, rolled back when it ends: for rows, or
   *  DDL on a table of the test's own, that must never reach another test. A
   *  lock it takes is held to the end, so it must not write to a row or a table
   *  another test uses. */
  .extend("transaction", async ({}, { onCleanup }) => {
    const { db, client, rollback } = await openTransaction();
    onCleanup(rollback);
    return { db, client };
  })
  /** The local PostgREST as the service role. */
  .extend("client", () => localServiceRoleClient())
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
