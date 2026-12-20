// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MES_POSTINGS, MesPostingName } from "@carbon/api/postings";
import type {
  PostingContract,
  PostingOutcome
} from "@carbon/api/postings.server";
import {
  CarbonEdition,
  CONTROLLED_ENVIRONMENT,
  getEnv,
  IS_LOCAL_DEV,
  SESSION_SECRET,
  SUPABASE_SERVICE_ROLE_KEY,
  VERCEL_ENV
} from "@carbon/auth";
import type { Database } from "@carbon/database";
import {
  categoryOfStatus,
  isErrorCategory
} from "@carbon/database/error-status";
import {
  ForbiddenRefusal,
  InternalFailure,
  refusal,
  UnavailableRefusal
} from "@carbon/database/refusal";
import type { PostIssue } from "@carbon/lib/production/refusal";
import { getLogger } from "@carbon/logger";
import { Edition } from "@carbon/utils/types";
import type { SupabaseClient } from "@supabase/supabase-js";

// Server-only. Client components import the services that call this, so the
// signer (node:crypto) loads on first use; the secrets read "" in a browser.

const log = getLogger("mes", "erp");

/** A posting's input, narrowed to the `type` values the ERP accepts from MES:
 *  a new one fails typecheck here instead of the ERP refusing it. */
export type ErpPostingInput<K extends MesPostingName> =
  (typeof MES_POSTINGS)[K] extends readonly (infer T)[]
    ? PostingContract[K]["input"] & { type: T }
    : PostingContract[K]["input"];

type Caller = {
  companyId: string;
  /** Recorded on every write the posting makes. */
  userId: string;
  /**
   * Who the posting runs as. A signed-in user's client: the posting checks
   * that user's permission first. The service role: the system, for a write
   * the caller's own gate already covers. An API key's client is refused.
   */
  client: SupabaseClient<Database>;
};

/**
 * The ERP that MES posts to: `ERP_URL`, the ERP's own address. Carbon Cloud's
 * production MES leaves it unset and posts to Carbon Cloud's ERP, as the old
 * `getAppUrl()` default did. Nothing else is safe to guess: a preview's
 * `APP_URL` is MES itself, and a self-hosted MES would send its users' tokens
 * to Carbon Cloud.
 */
export function erpPostingUrl(
  erpUrl = getEnv("ERP_URL"),
  where: "local" | "cloud" | "other" = IS_LOCAL_DEV
    ? "local"
    : CarbonEdition === Edition.Cloud && VERCEL_ENV !== "preview"
      ? "cloud"
      : "other"
): string {
  if (erpUrl) return erpUrl;
  if (where === "local") return "http://localhost:3000";
  if (where === "cloud") {
    return CONTROLLED_ENVIRONMENT
      ? "https://itar.carbon.ms"
      : "https://app.carbon.ms";
  }
  throw new Error("ERP_URL is not set: MES does not know where the ERP is");
}

/** Runs a posting in the ERP. Never throws: `{ data, error }`. */
export function erpPosting<K extends MesPostingName>(
  name: K,
  caller: Caller,
  input: ErpPostingInput<K>
): Promise<PostingOutcome<PostingContract[K]["output"]>> {
  return erpPostingAs(name, caller, input, credentialOf(caller.client));
}

/** {@link erpPosting} with what it reads of the caller's client. */
export async function erpPostingAs<K extends MesPostingName>(
  name: K,
  caller: Pick<Caller, "companyId" | "userId">,
  input: ErpPostingInput<K>,
  credential: ClientCredential
): Promise<PostingOutcome<PostingContract[K]["output"]>> {
  // An API key's credential cannot ride the signed call, and posting it as the
  // system would skip every posting gate.
  if (credential.apiKey) {
    return {
      data: null,
      error: new ForbiddenRefusal({
        message: "An API key cannot post from MES"
      })
    };
  }
  // A throw here is this deployment's set-up (ERP_URL, SESSION_SECRET, a
  // client with no signed-in user), not the network: retrying will not help.
  let url: string;
  let init: RequestInit;
  try {
    const authorization = callerAuthorization(
      credential,
      SUPABASE_SERVICE_ROLE_KEY
    );
    ({ url, init } = await erpPostingRequest(
      name,
      caller,
      input,
      authorization
    ));
  } catch (cause) {
    log.error("ERP posting is not configured", {
      name,
      companyId: caller.companyId,
      error: cause
    });
    return {
      data: null,
      error: new InternalFailure({
        message:
          "MES is not configured to post to the ERP. Ask an administrator to check its configuration.",
        cause
      })
    };
  }

  try {
    const response = await fetch(url, init);
    const result = (await response.json().catch(() => null)) as {
      data: PostingContract[K]["output"];
      error: {
        status: number;
        message: string;
        category?: string;
        body?: Record<string, unknown>;
      } | null;
    } | null;
    if (result?.error) {
      // An older ERP sends no category: its status names one.
      const { message, status, category, body } = result.error;
      const known = isErrorCategory(category)
        ? category
        : categoryOfStatus(status);
      return { data: null, error: refusal(known, { ...body, message }) };
    }
    if (!response.ok || !result) {
      throw new Error(`The ERP answered ${response.status}`);
    }
    return { data: result.data, error: null };
  } catch (cause) {
    log.error("ERP posting failed", {
      name,
      companyId: caller.companyId,
      error: cause
    });
    return {
      data: null,
      error: new UnavailableRefusal({
        message: "Could not reach the ERP",
        cause
      })
    };
  }
}

/**
 * The request that runs a posting in the ERP, signed for the caller: in caller
 * mode with the signed-in user's `authorization`, else as the system.
 */
export async function erpPostingRequest<K extends MesPostingName>(
  name: K,
  caller: Pick<Caller, "companyId" | "userId">,
  input: ErpPostingInput<K>,
  authorization: string
): Promise<{ url: string; init: RequestInit }> {
  const { signInternalCall } = await import("@carbon/api/internal-call");
  const body = JSON.stringify(input);
  return {
    url: `${erpPostingUrl()}/api/internal/postings/${name}`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signInternalCall(
          SESSION_SECRET ?? "",
          {
            name,
            companyId: caller.companyId,
            userId: caller.userId,
            mode: authorization ? "caller" : "system"
          },
          body,
          authorization
        )
      },
      body
    }
  };
}

/** The `issue` posting as the shared shop-floor writes in @carbon/lib take it. */
export function issuePosting(caller: Caller): PostIssue {
  return (input) => erpPosting("issue", caller, input);
}

/** What a posting reads of the caller's client: its key, its `Authorization`
 *  header when a user is signed in, and whether it carries an API key. */
export type ClientCredential = {
  key?: string;
  authorization?: string;
  apiKey?: boolean;
};

function credentialOf(client: SupabaseClient<Database>): ClientCredential {
  const { supabaseKey, headers } = client as unknown as {
    supabaseKey?: string;
    headers?: Record<string, string>;
  };
  return {
    key: supabaseKey,
    authorization: headers?.Authorization,
    apiKey: !!headers?.["carbon-key"]
  };
}

/** The caller's `Bearer` header, or "" when the client is the service role. */
export function callerAuthorization(
  credential: ClientCredential | undefined,
  serviceRoleKey: string | undefined
): string {
  if (!credential) return "";
  if (serviceRoleKey && credential.key === serviceRoleKey) return "";
  const { authorization } = credential;
  if (!authorization?.startsWith("Bearer ")) {
    throw new Error("The client carries no signed-in user");
  }
  return authorization;
}
