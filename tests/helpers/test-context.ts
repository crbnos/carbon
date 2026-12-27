// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import { pageClaims } from "./page-claims";

type Action = "view" | "create" | "update" | "delete";

/**
 * Claims in `companyId`: the actions held on each module or page, and nothing
 * else. `{ parts: ["view"], "sales.quotes": "all" }`.
 */
export function claims(
  held: Record<string, readonly Action[] | "all">,
  companyId = "company-1"
) {
  const companies = (subject: string, action: Action) =>
    held[subject] === "all" || held[subject]!.includes(action)
      ? [companyId]
      : [];
  return pageClaims(
    Object.fromEntries(
      Object.keys(held).map((subject) => [
        subject,
        {
          view: companies(subject, "view"),
          create: companies(subject, "create"),
          update: companies(subject, "update"),
          delete: companies(subject, "delete")
        }
      ])
    )
  );
}

/** An employee holding exactly `held` in the company. */
export function employee(
  held: Parameters<typeof claims>[0],
  { companyId, userId = "user-1" }: { companyId?: string; userId?: string } = {}
): Actor {
  return {
    type: "user",
    role: "employee",
    userId,
    permissions: claims(held, companyId)
  };
}

/** An API key holding exactly `held` in the company. */
export function apiKey(
  held: Parameters<typeof claims>[0],
  { companyId }: { companyId?: string } = {}
): Extract<Actor, { type: "apiKey" }> {
  return {
    type: "apiKey",
    createdBy: "key-creator",
    permissions: claims(held, companyId)
  };
}

/** A handle the code under test must not use: any use of it throws. */
export function unreachable(name: string): never {
  return new Proxy({} as never, {
    get(_, key) {
      throw new Error(`The ${name} must not be reached (${String(key)})`);
    }
  });
}

/**
 * A service context for a test: an actor who holds nothing, and handles that
 * throw when used, except what the test passes.
 */
export function testContext({
  actor = employee({}),
  company = { id: "company-1", groupId: "group-1" },
  caller = unreachable("caller's client"),
  system = unreachable("service-role client"),
  pg = unreachable("database"),
  kv = unreachable("cache"),
  inPerson = actor.type === "user"
}: {
  actor?: Actor;
  company?: { id: string; groupId: string };
  caller?: unknown;
  system?: unknown;
  pg?: unknown;
  kv?: unknown;
  /** A person in the app, as an employee is unless the test says it is their AI client. */
  inPerson?: boolean;
} = {}) {
  return createServiceContext({
    actor,
    company,
    caller: caller as never,
    system: () => system as never,
    pg: () => pg as never,
    kv: () => kv as never,
    inPerson
  });
}
