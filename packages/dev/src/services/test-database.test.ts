// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { prepareTestDatabase } from "./test-database.js";

/** The database's answers, and the statements it was told to run. */
function database({
  migrations = "900",
  companies = false,
  events = ["pgrst_ddl_watch", "pgrst_drop_watch"],
  triggers = [
    ["broadcast_job", "broadcast_table_changes", "job"],
    ["broadcast_unit", "broadcast_reference_changes", "unitOfMeasure"],
    ["company_search_index_trigger", "create_search_index", "company"]
  ]
} = {}) {
  const ran: string[] = [];
  const query = async (sql: string) => {
    if (sql.includes("schema_migrations")) {
      return { rows: [{ migrations, companies }] };
    }
    if (sql.includes("pg_event_trigger")) {
      return { rows: events.map((evtname) => ({ evtname })) };
    }
    if (sql.includes("FROM pg_trigger")) {
      return {
        rows: triggers.map(([name, fn, table]) => ({
          name,
          fn,
          disable: `ALTER TABLE ${table} DISABLE TRIGGER ${name}`
        }))
      };
    }
    ran.push(...sql.split(";\n"));
    return { rows: [] };
  };
  return { client: { query } as never, ran };
}

const RELOADS_OFF = [
  "ALTER EVENT TRIGGER pgrst_ddl_watch DISABLE",
  "ALTER EVENT TRIGGER pgrst_drop_watch DISABLE"
];

describe("prepareTestDatabase", () => {
  it("turns off the schema reloads, the broadcasts and the search index", async () => {
    const { client, ran } = database();
    await prepareTestDatabase(client, { allTriggers: false });
    expect(ran).toEqual([
      ...RELOADS_OFF,
      "ALTER TABLE job DISABLE TRIGGER broadcast_job",
      "ALTER TABLE unitOfMeasure DISABLE TRIGGER broadcast_unit",
      "ALTER TABLE company DISABLE TRIGGER company_search_index_trigger"
    ]);
  });

  it("with all triggers, turns off the schema reloads alone and gives broadcasts a partition", async () => {
    const { client, ran } = database();
    await prepareTestDatabase(client, { allTriggers: true });
    expect(ran).toEqual([
      ...RELOADS_OFF,
      "CREATE TABLE realtime.messages_e2e PARTITION OF realtime.messages DEFAULT"
    ]);
  });

  it.each([
    [{ companies: true }, /holds companies/],
    [{ migrations: "0" }, /no migrations applied/],
    [{ events: ["pgrst_ddl_watch"] }, /pgrst_drop_watch/],
    [
      { triggers: [["company_search_index_trigger", "x", "company"]] },
      /broadcast_table_changes/
    ],
    [
      {
        triggers: [
          ["a", "broadcast_table_changes", "job"],
          ["b", "broadcast_reference_changes", "job"]
        ]
      },
      /company_search_index_trigger/
    ]
  ])("refuses %j and changes nothing", async (state, message) => {
    const { client, ran } = database(state);
    await expect(
      prepareTestDatabase(client, { allTriggers: false })
    ).rejects.toThrow(message);
    expect(ran).toEqual([]);
  });
});
