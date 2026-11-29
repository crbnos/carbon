// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Client } from "pg";
import { describe, expect } from "vitest";
import {
  type Attachment,
  type Attachments,
  attachments
} from "@packages/database/src/event-system/attachments";
import {
  liveAttachments,
  renderFor,
  syncAttachments
} from "@packages/database/src/event-system/attachments-sync";
import {
  databaseTest,
  inRolledBackTransaction
} from "./fixtures/local-database";

// Each event trigger with its oid: a trigger that was dropped and created
// again has the same definition and a new oid.
const triggers = async (client: Client) =>
  (
    await client.query<{ oid: number; definition: string }>(
      `SELECT t.oid::int AS oid, pg_get_triggerdef(t.oid) AS definition
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND t.tgname LIKE 'trg\\_event\\_%'
        ORDER BY c.relname, t.tgname`
    )
  ).rows;

describe("attachments against a migrated database", () => {
  databaseTest(
    "the database already has exactly what attachments.ts declares",
    () =>
      inRolledBackTransaction(async ({ client }) => {
        expect(
          await syncAttachments(client, attachments, { dryRun: true })
        ).toEqual([]);
      })
  );

  databaseTest("re-applying every entry touches no trigger", () =>
    inRolledBackTransaction(async ({ client }) => {
      // Creating a trigger locks its table, so a migration that restates every
      // table must leave the ones that have not changed alone.
      const before = await triggers(client);
      for (const table of Object.keys(attachments)) {
        await client.query(renderFor(attachments, table));
      }
      expect(before.length).toBeGreaterThan(Object.keys(attachments).length);
      expect(await triggers(client)).toEqual(before);
    })
  );

  // On a table of the test's own: creating a trigger locks its table.
  databaseTest(
    "sync detaches a table that has no entry, and heals a missing trigger",
    () =>
      inRolledBackTransaction(async ({ client }) => {
        const scratch = `attachment_test_${crypto.randomUUID().slice(0, 8)}`;
        await client.query(
          `CREATE TABLE public.${scratch} ("id" TEXT PRIMARY KEY, "companyId" TEXT NOT NULL)`
        );
        const declared: Record<string, Attachment> = {
          ...attachments,
          [scratch]: {
            events: true,
            statement: ["broadcast_table_changes"]
          }
        };
        const sync = (entries: Record<string, Attachment>) =>
          syncAttachments(client, entries as Attachments, {
            dryRun: false
          });

        expect(await sync(declared)).toEqual([scratch]);
        expect(await sync(attachments)).toEqual([scratch]);
        expect((await liveAttachments(client)).has(scratch)).toBe(false);

        expect(await sync(declared)).toEqual([scratch]);
        const whole = (await triggers(client)).map((t) => t.definition);
        await client.query(
          `DROP TRIGGER "trg_event_statement_broadcast_table_changes_upd" ON public.${scratch}`
        );
        expect(await triggers(client)).toHaveLength(whole.length - 1);
        await client.query(renderFor(declared as Attachments, scratch));
        expect((await triggers(client)).map((t) => t.definition)).toEqual(
          whole
        );
      })
  );
});
