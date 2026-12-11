// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import type { MutableRefObject } from "react";
import type { StoreApi } from "zustand";
import {
  internalSupabaseUrl,
  SUPABASE_ANON_KEY,
  SUPABASE_URL
} from "../../config/env";

// Retries are supabase-js's own: a read (GET/HEAD) is retried up to three
// times on a rejected fetch, a 503 or a 520, and a write is never replayed.
// The timeout bounds a database call that hangs; an aborted call is not retried.
const db = { timeout: 25_000 } as const;

const STORAGE_WAIT_MS = 25_000;
const STORAGE_BACKOFF_MS = [500, 1000];

/**
 * supabase-js retries database reads only. A storage read (a download, an
 * info or exists check, a listing) gets the same here: a bounded wait for the
 * response headers and two retries on a 5xx or a dropped connection. The body
 * itself is not timed, so a large download is never cut off. Uploads, deletes
 * and everything outside storage pass straight through.
 */
export const isStorageRead = (url: string, method: string) =>
  url.includes("/storage/v1/") &&
  (method === "GET" ||
    method === "HEAD" ||
    (method === "POST" && url.includes("/storage/v1/object/list")));

export const urlAndMethod = (input: RequestInfo | URL, init?: RequestInit) => ({
  url: input instanceof Request ? input.url : String(input),
  method: (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase()
});

export const storageReadFetch: typeof fetch = async (input, init) => {
  const { url, method } = urlAndMethod(input, init);
  if (!isStorageRead(url, method)) return fetch(input, init);

  for (let attempt = 0; ; attempt++) {
    const retry = attempt < STORAGE_BACKOFF_MS.length;
    const waited = new AbortController();
    const timer = setTimeout(() => waited.abort(), STORAGE_WAIT_MS);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, waited.signal])
      : waited.signal;
    try {
      const response = await fetch(input, { ...init, signal });
      clearTimeout(timer);
      if (!retry || response.status < 500) return response;
      await response.body?.cancel();
    } catch (error) {
      clearTimeout(timer);
      if (!retry || init?.signal?.aborted) throw error;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, STORAGE_BACKOFF_MS[attempt])
    );
  }
};

// supabase-js builds a signed link from its client's own address and has no
// option for another one. So a server client is built on the public
// SUPABASE_URL, which makes every link it signs usable outside the cluster,
// and its own calls are sent to SUPABASE_INTERNAL_URL here.
const viaInternalUrl =
  (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  (input, init) => {
    const { url } = urlAndMethod(input, init);
    const internal = internalSupabaseUrl(url);
    if (internal === url) return fetch(input, init);
    return fetch(
      input instanceof Request ? new Request(internal, input) : internal,
      init
    );
  };

/** `fetch` replaces `storageReadFetch` — on the server, `requestFetch()`. */
export const getCarbonClient = (
  supabaseKey: string,
  accessToken?: string,
  fetch: typeof globalThis.fetch = storageReadFetch,
  extraHeaders?: Record<string, string>
): SupabaseClient<Database, "public"> => {
  // Always explicit. Left to supabase-js, a new-format key (`sb_secret_…`) is
  // not sent as the bearer on Edge Function calls, and those functions tell a
  // service-role caller from anyone else by this header.
  const headers = {
    ...extraHeaders,
    Authorization: `Bearer ${accessToken ?? supabaseKey}`
  };

  const client = createClient<Database, "public">(SUPABASE_URL!, supabaseKey, {
    db,
    auth: {
      autoRefreshToken: false,
      persistSession: false
    },
    global: { headers, fetch: viaInternalUrl(fetch) }
  });

  return client;
};

export const getCarbonAPIKeyClient = (
  apiKey: string,
  fetch: typeof globalThis.fetch = storageReadFetch
): SupabaseClient<Database, "public"> => {
  const client = createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    db,
    // Outside a browser, auth-js's default auto-refresh starts an interval
    // that is never cleared: it keeps every per-request client (and its
    // request) alive for the life of the process.
    auth: {
      autoRefreshToken: false,
      persistSession: false
    },
    global: {
      fetch: viaInternalUrl(fetch),
      headers: {
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "carbon-key": apiKey
      }
    }
  });

  return client;
};

export const createCarbonWithAuthGetter = (
  store: MutableRefObject<StoreApi<{ accessToken: string }>>
): SupabaseClient<Database, "public"> => {
  return createClient<Database, "public">(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
    db,
    global: { fetch: storageReadFetch },
    auth: {
      autoRefreshToken: false,
      persistSession: false
    },
    async accessToken() {
      if (!store.current) return null;
      const state = store.current.getState();
      return state.accessToken;
    }
  });
};

export const getCarbon = (
  accessToken?: string
): SupabaseClient<Database, "public"> => {
  return getCarbonClient(SUPABASE_ANON_KEY!, accessToken);
};

export const carbonClient = getCarbon();
