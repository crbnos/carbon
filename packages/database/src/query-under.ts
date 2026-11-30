// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import * as pg from "pg";

export type Settings = [name: string, value: string][];

type Callback = (error: Error | null, result: pg.QueryResult) => void;

/** What node-postgres' Query calls to send itself. */
type Wire = {
  parse(message: { text: string; name: string }): void;
  bind(message: { portal: string; statement: string; values: string[] }): void;
  execute(message: { portal: string; rows: number }): void;
};

const Query = pg.Query as unknown as new (
  config: { text: string; queryMode: "extended" },
  values: unknown[],
  callback: Callback
) => pg.Submittable & {
  prepare(connection: Wire): void;
  handleDataRow(message: unknown): void;
  handleCommandComplete(message: unknown, connection: unknown): void;
};

/**
 * A query and the settings it runs under, sent together before one Sync: one
 * round trip, and one transaction that ends with the query. The settings are
 * local to it, so the connection keeps none. If setting them fails, Postgres
 * skips everything up to the Sync: the query never runs without them.
 *
 * Not two pipelined queries (node-postgres' `pipeline`): each has its own
 * Sync, and the second runs whatever became of the first.
 */
class QueryUnder extends Query {
  private readonly settings: Settings;
  private settingsDone = false;

  constructor(
    settings: Settings,
    text: string,
    values: unknown[],
    callback: Callback
  ) {
    super({ text, queryMode: "extended" }, values, callback);
    this.settings = settings;
  }

  override prepare(connection: Wire) {
    const calls = this.settings.map(
      (_, i) => `set_config($${i * 2 + 1}, $${i * 2 + 2}, true)`
    );
    connection.parse({ text: `SELECT ${calls.join(", ")}`, name: "" });
    connection.bind({
      portal: "",
      statement: "",
      values: this.settings.flat()
    });
    connection.execute({ portal: "", rows: 0 });
    super.prepare(connection);
  }

  // The first answer is the settings' own.
  override handleDataRow(message: unknown) {
    if (this.settingsDone) super.handleDataRow(message);
  }

  override handleCommandComplete(message: unknown, connection: unknown) {
    if (this.settingsDone) super.handleCommandComplete(message, connection);
    this.settingsDone = true;
  }
}

export function queryUnder(
  client: pg.PoolClient,
  settings: Settings,
  text: string,
  values: unknown[]
): Promise<pg.QueryResult> {
  return new Promise((resolve, reject) => {
    client.query(
      new QueryUnder(settings, text, values, (error, result) =>
        error ? reject(error) : resolve(result)
      )
    );
  });
}
