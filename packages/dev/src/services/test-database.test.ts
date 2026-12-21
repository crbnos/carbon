// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { planTestDatabasePrep } from "./test-database.js";

const trigger = (name: string, fn: string, table: string) => ({
  name,
  fn,
  disable: `ALTER TABLE ${table} DISABLE TRIGGER ${name}`
});

/** A migrated, empty database with every trigger the plan names. */
const database = (
  overrides: Partial<Parameters<typeof planTestDatabasePrep>[0]> = {}
) => ({
  state: { migrations: "900", companies: false },
  events: ["pgrst_ddl_watch", "pgrst_drop_watch"],
  triggers: [
    trigger("broadcast_job", "broadcast_table_changes", "job"),
    trigger("broadcast_unit", "broadcast_reference_changes", "unitOfMeasure"),
    trigger("company_search_index_trigger", "create_search_index", "company")
  ],
  allTriggers: false,
  ...overrides
});

const RELOADS_OFF = [
  "ALTER EVENT TRIGGER pgrst_ddl_watch DISABLE",
  "ALTER EVENT TRIGGER pgrst_drop_watch DISABLE"
];

describe("planTestDatabasePrep", () => {
  it("turns off the schema reloads, the broadcasts and the search index", () => {
    expect(planTestDatabasePrep(database())).toEqual([
      ...RELOADS_OFF,
      "ALTER TABLE job DISABLE TRIGGER broadcast_job",
      "ALTER TABLE unitOfMeasure DISABLE TRIGGER broadcast_unit",
      "ALTER TABLE company DISABLE TRIGGER company_search_index_trigger"
    ]);
  });

  it("with all triggers, turns off the schema reloads alone and gives broadcasts a partition", () => {
    expect(
      planTestDatabasePrep(database({ allTriggers: true, triggers: [] }))
    ).toEqual([
      ...RELOADS_OFF,
      "CREATE TABLE realtime.messages_e2e PARTITION OF realtime.messages DEFAULT"
    ]);
  });

  it.each([
    [{ state: { migrations: "900", companies: true } }, /holds companies/],
    [{ state: { migrations: "0", companies: false } }, /no migrations applied/],
    [{ state: undefined }, /no migrations applied/],
    [{ events: ["pgrst_ddl_watch"] }, /pgrst_drop_watch/],
    [
      { triggers: [trigger("company_search_index_trigger", "x", "company")] },
      /broadcast_table_changes/
    ],
    [
      {
        triggers: [
          trigger("a", "broadcast_table_changes", "job"),
          trigger("b", "broadcast_reference_changes", "job")
        ]
      },
      /company_search_index_trigger/
    ]
  ])("refuses %j", (state, message) => {
    expect(() => planTestDatabasePrep(database(state))).toThrow(message);
  });
});
