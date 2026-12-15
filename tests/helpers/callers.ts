// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createHash } from "node:crypto";
import type { Actor } from "@carbon/api/service-fn.server";
import type { Database } from "@carbon/database";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { type Company, USER } from "./company";
import { getTestApiKeyClient } from "./supabase";
import { claims, testContext } from "./test-context";

type Held = Parameters<typeof claims>[0];
type Handles = Omit<
  NonNullable<Parameters<typeof testContext>[0]>,
  "actor" | "company"
>;

/** The caller's client is the service role: the operation's own filters are
 *  what keeps another company's rows out. */
export function callersOf(
  f: Pick<Company, "companyId" | "groupId" | "db">,
  client: SupabaseClient<Database>
) {
  const company = { id: f.companyId, groupId: f.groupId };
  const context = (actor: Actor, handles: Handles = {}) =>
    testContext({
      caller: client,
      system: client,
      pg: f.db,
      ...handles,
      actor,
      company
    });
  return {
    /** The system actor, whom every gate admits. */
    system: (handles?: Handles) =>
      context({ type: "system", onBehalfOf: USER }, handles),
    /** An employee of the company holding exactly `held`. */
    employee: (
      held: Held,
      { userId = USER, ...handles }: Handles & { userId?: string } = {}
    ) =>
      context(
        {
          type: "user",
          role: "employee",
          userId,
          permissions: claims(held, f.companyId)
        },
        handles
      ),
    /** An API key of the company holding exactly `held`. */
    apiKey: (held: Held, handles?: Handles) =>
      context(
        {
          type: "apiKey",
          createdBy: USER,
          permissions: claims(held, f.companyId)
        },
        handles
      )
  };
}

export type TwoCompanies = {
  /** The company the calls are made in. */
  company: Company;
  /** Another company, with the same kinds of rows. */
  otherCompany: Company;
  client: SupabaseClient<Database>;
  as: ReturnType<typeof callersOf>;
};

type GateLevel = "View" | "Create" | "Edit" | "Full";

/**
 * A client of the company's own API key, which RLS holds to exactly `grants`
 * (page to level): a write its page does not own lands nowhere through it.
 */
export async function keyCaller(
  f: Company,
  grants: Record<string, GateLevel>
): Promise<SupabaseClient<Database>> {
  const rawKey = `crbn_test_${crypto.randomUUID()}`;
  const key = await f.db
    .insertInto("apiKey")
    .values({
      name: `Test key ${crypto.randomUUID()}`,
      companyId: f.companyId,
      createdBy: USER,
      keyHash: createHash("sha256").update(rawKey).digest("hex"),
      scopes: JSON.stringify({})
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("permission")
    .values(
      Object.entries(grants).map(([page, level]) => ({
        companyId: f.companyId,
        apiKeyId: key.id,
        // A module with one page names it without a dot (`documents`).
        module: page.charAt(0).toUpperCase() + page.slice(1).split(".")[0],
        page,
        level,
        createdBy: USER
      })) as never
    )
    .execute();
  return getTestApiKeyClient(rawKey);
}

/** The service role's client, whose requests PostgREST answers with an error
 *  where `refused` holds. `path` is a table, a view or `rpc/name`. A `refused`
 *  that works first lands that work between two of the operation's steps. */
export function clientRefusing(
  refused: (request: {
    method: string;
    path: string;
    query: string;
    body: string;
  }) => boolean | Promise<boolean>
): SupabaseClient<Database> {
  return createClient<Database>(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: {
        fetch: async (input, init) => {
          const { pathname, search } = new URL(
            input instanceof Request ? input.url : String(input)
          );
          return (await refused({
            method: init?.method ?? "GET",
            path: pathname.replace("/rest/v1/", ""),
            query: decodeURIComponent(search),
            body: String(init?.body ?? "")
          }))
            ? Response.json({ message: "refused" }, { status: 500 })
            : fetch(input, init);
        }
      }
    }
  );
}

/** The service role's client, whose writes to `path` PostgREST answers with
 *  an error: for the write after the ones that already landed. */
export const clientRefusingWritesTo = (path: string) =>
  clientRefusing(
    (request) =>
      request.path === path && !["GET", "HEAD"].includes(request.method)
  );
