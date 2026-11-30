// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** What a caller reads off a failed query: Postgres' code and its text. */
export type QueryError = {
  code: string;
  message: string;
  details: string;
  hint: string;
};

type Settled<T> = { data: T; error: null } | { data: null; error: QueryError };

type Query<Row> = { execute(): Promise<Row[]> };

/** PostgREST's code for a query that should find one row and did not. */
const NOT_ONE_ROW = "PGRST116";

/** Every row. */
export async function many<Row>(query: Query<Row>): Promise<Settled<Row[]>> {
  try {
    return { data: await query.execute(), error: null };
  } catch (error) {
    return { data: null, error: queryError(error) };
  }
}

/** The one row: none, or more than one, is an error. */
export async function one<Row>(query: Query<Row>): Promise<Settled<Row>> {
  const { data, error } = await many(query);
  if (error) return { data: null, error };
  return data.length === 1
    ? { data: data[0]!, error: null }
    : { data: null, error: notOne(data.length) };
}

/** The row if there is one: more than one is an error. */
export async function maybeOne<Row>(
  query: Query<Row>
): Promise<{ data: Row | null; error: QueryError | null }> {
  const { data, error } = await many(query);
  if (error) return { data: null, error };
  return data.length <= 1
    ? { data: data[0] ?? null, error: null }
    : { data: null, error: notOne(data.length) };
}

/** A write whose rows nobody reads. */
export async function write(query: {
  execute(): Promise<unknown>;
}): Promise<{ data: null; error: QueryError | null }> {
  try {
    await query.execute();
    return { data: null, error: null };
  } catch (error) {
    return { data: null, error: queryError(error) };
  }
}

const notOne = (rows: number): QueryError => ({
  code: NOT_ONE_ROW,
  message: "Cannot coerce the result to a single JSON object",
  details: `The result contains ${rows} rows`,
  hint: ""
});

/**
 * A failure the database or the connection reported. Anything else is a bug in
 * the code that built the query, and is thrown.
 */
function queryError(error: unknown): QueryError {
  if (!(error instanceof Error) || !("code" in error)) throw error;
  const { code, message, detail, hint } = error as Error & {
    code: string;
    detail?: string;
    hint?: string;
  };
  return { code, message, details: detail ?? "", hint: hint ?? "" };
}
