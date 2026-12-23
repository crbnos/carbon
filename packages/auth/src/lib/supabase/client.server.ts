// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  currentRequest,
  isReadRequest,
  oncePerRequest
} from "@carbon/logger/context.server";
import { startSpan } from "@carbon/logger/span";
import { async } from "@carbon/utils/async";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SignJWT } from "jose";
import {
  SUPABASE_ANON_KEY,
  SUPABASE_JWT_SECRET,
  SUPABASE_SERVICE_ROLE_KEY
} from "../../config/env";
import {
  getCarbonClient,
  isStorageRead,
  storageReadFetch,
  urlAndMethod
} from "./client";

// How many Supabase calls one request has in flight at once, across every
// client it builds — its share of PostgREST's connections, like an HTTP
// agent's maxSockets.
const REQUEST_CONCURRENCY = 8;

// A select (or an RPC called with `{ get: true }`) or a storage read. Not a
// POST RPC: some write, and a write cut off mid-call may or may not have
// committed. Not a table write either: some GET routes write (an OAuth
// callback saving its tokens), and that must finish.
const isRead = (url: string, method: string) =>
  isStorageRead(url, method) ||
  (url.includes("/rest/v1/") && (method === "GET" || method === "HEAD"));

/** Only record edits submit a partial map. Properties-panel deletes use their
 * own RPC. Inserts (including creating a new item under an old number) and
 * direct API replacements keep their normal semantics. */
export function isErpFormRequest(request?: Request) {
  if (!request || request.method !== "POST") return false;
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (
    type !== "application/x-www-form-urlencoded" &&
    type !== "multipart/form-data"
  )
    return false;
  const path = new URL(request.url).pathname.replace(/(?:\.data)?\/?$/, "");
  return path.startsWith("/x/") && path !== "/x/settings/custom-fields";
}

// PostgREST replaces a JSON column even on PATCH. Request a merge outside
// the value map, and never send a partial map to a pre-migration database.
async function patchCustomFields(
  input: RequestInfo | URL,
  init: RequestInit,
  table: string,
  body: string
) {
  const row = JSON.parse(body);
  const fields = row?.customFields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields))
    return storageReadFetch(input, init);
  if (!Object.keys(fields).length) {
    delete row.customFields;
    return storageReadFetch(input, { ...init, body: JSON.stringify(row) });
  }

  const headers = new Headers(init.headers);
  // Contract operations also merge outside forms and check the schema themselves.
  if (headers.get("x-carbon-custom-fields") === "merge")
    return storageReadFetch(input, init);
  const endpoint = new URL(
    "rpc/supports_custom_field_merge",
    input instanceof Request ? input.url : input
  );
  const checkHeaders = new Headers({ "content-type": "application/json" });
  for (const name of ["authorization", "apikey", "carbon-key"]) {
    const value = headers.get(name);
    if (value) checkHeaders.set(name, value);
  }
  const check = await storageReadFetch(endpoint, {
    method: "POST",
    headers: checkHeaders,
    body: JSON.stringify({ p_table: table }),
    signal: init.signal
  });
  if (!check.ok || (await check.json()) !== true) {
    return Response.json(
      {
        code: "CUSTOM_FIELD_MERGE_UNAVAILABLE",
        message:
          "The database cannot safely save custom fields. Check that migrations are up to date."
      },
      { status: 409 }
    );
  }
  headers.set("x-carbon-custom-fields", "merge");
  return storageReadFetch(input, { ...init, headers });
}

/**
 * The fetch for a client built while handling `request` (by default the one
 * being handled; undefined outside a request, for jobs' own work and scripts).
 *
 * - Every call waits for one of REQUEST_CONCURRENCY slots, shared by all the
 *   clients of the request, so `Promise.all` over a page's queries cannot take
 *   every connection. A call never waits on another, so this cannot deadlock.
 *   A call that has to queue records the wait as a `supabase slot wait` span,
 *   or the request would look slow with fast queries.
 * - On a read request, selects and storage reads stop when `request.signal`
 *   aborts — the browser has gone. RPCs, table writes, auth and edge function
 *   calls run to the end.
 */
export function requestFetch(
  request = currentRequest()
): typeof fetch | undefined {
  if (!request) return undefined;
  const limit = oncePerRequest("supabase:limit", () =>
    async.limit(REQUEST_CONCURRENCY)
  );
  const signal = isReadRequest(request) ? request.signal : undefined;
  return (input, init) => {
    const started =
      limit.activeCount < REQUEST_CONCURRENCY
        ? undefined
        : startSpan("supabase slot wait", {
            "carbon.request.calls_waiting": limit.pendingCount + 1
          });
    return limit(() => {
      started?.();
      const { url, method } = urlAndMethod(input, init);
      if (
        method === "PATCH" &&
        typeof init?.body === "string" &&
        init.body.includes('"customFields"') &&
        isErpFormRequest(request)
      ) {
        const table = new URL(url).pathname.match(/\/rest\/v1\/(\w+)$/)?.[1];
        if (table) return patchCustomFields(input, init, table, init.body);
      }
      if (!signal || !isRead(url, method)) return storageReadFetch(input, init);
      return storageReadFetch(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal
      });
    });
  };
}

/**
 * The user's client for this request, bound to it (`requestFetch`) and shared
 * by every loader that asks with the same token. Use it on the server instead
 * of `getCarbon(accessToken)`, whose calls escape the request's limit.
 */
export const getCarbonForRequest = (
  accessToken: string,
  request: Request
): SupabaseClient<Database> =>
  oncePerRequest(`carbon:${accessToken}`, () =>
    getCarbonClient(SUPABASE_ANON_KEY!, accessToken, requestFetch(request))
  );

/** Bound to the request being handled, if any — see `requestFetch`. */
export const getCarbonServiceRole = (): SupabaseClient<Database> => {
  return getCarbonClient(SUPABASE_SERVICE_ROLE_KEY!, undefined, requestFetch());
};

/**
 * A token that signs in as `userId`, for 5 minutes unless `expiresAt` says
 * otherwise: epoch seconds, or a span from now ("900s"). It carries no
 * `session_id`: GoTrue's `/logout?scope=global` reads that as "every session
 * of this user" and revokes all their refresh tokens (SCIM offboarding).
 */
export async function signUserToken(
  userId: string,
  {
    workflowRunId,
    expiresAt,
    companyId
  }: {
    workflowRunId?: string;
    expiresAt?: number | string;
    /** Binds the token to one company (`util.request_company_scope`). */
    companyId?: string;
  } = {}
) {
  if (!SUPABASE_JWT_SECRET) {
    throw new Error("SUPABASE_JWT_SECRET is required for user-scoped clients");
  }
  const secret = new TextEncoder().encode(SUPABASE_JWT_SECRET);
  return new SignJWT({
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    ...(workflowRunId ? { workflow_run_id: workflowRunId } : {}),
    ...(companyId ? { company_id: companyId } : {})
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt()
    .setExpirationTime(expiresAt ?? "5m")
    .sign(secret);
}

/**
 * The browser's token for an operator pinned in on a console terminal: theirs,
 * never the terminal account's, and bound to the terminal's company: the PIN
 * was checked there, so the token reaches none of the operator's other
 * companies. Until `expiresAt` (epoch seconds, or a span from now).
 */
export function pinnedOperatorAccessToken(
  userId: string,
  { companyId, expiresAt }: { companyId: string; expiresAt: number | string }
) {
  return signUserToken(userId, { companyId, expiresAt });
}

export async function getUserScopedClient(
  userId: string,
  options?: { workflowRunId?: string }
): Promise<SupabaseClient<Database>> {
  const jwt = await signUserToken(userId, {
    workflowRunId: options?.workflowRunId
  });
  return getCarbonClient(SUPABASE_ANON_KEY!, jwt, requestFetch());
}

/**
 * `userId`'s client for this request, shared like `getCarbonForRequest`: the
 * operator pinned in on a console terminal, whose session token is the
 * terminal account's.
 */
export const getCarbonAsUserForRequest = (
  userId: string,
  request: Request
): Promise<SupabaseClient<Database>> =>
  oncePerRequest(`carbon:user:${userId}`, async () =>
    getCarbonClient(
      SUPABASE_ANON_KEY!,
      await signUserToken(userId),
      requestFetch(request)
    )
  );
