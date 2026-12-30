// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { PLAID_CLIENT_ID, PLAID_ENV, PLAID_SECRET } from "@carbon/env";
import { z } from "zod";
import { BankFeedLoginRequired } from "../banking/types";

const origin =
  PLAID_ENV === "production"
    ? "https://production.plaid.com"
    : PLAID_ENV === "sandbox"
      ? "https://sandbox.plaid.com"
      : null;

export function isPlaidConfigured() {
  return Boolean(origin && PLAID_CLIENT_ID && PLAID_SECRET);
}

export class PlaidSyncChanged extends Error {}
export class PlaidItemGone extends BankFeedLoginRequired {}

async function readPlaidBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new Error("Plaid request failed");
  }
}

/** Keep access tokens and upstream error details out of job results and logs. */
export async function postPlaid<T>(
  path: string,
  body: Record<string, unknown>,
  schema: z.ZodType<T>
): Promise<T> {
  if (!origin || !PLAID_CLIENT_ID || !PLAID_SECRET) {
    throw new Error("Plaid is not configured");
  }
  let response: Response;
  try {
    response = await fetch(origin + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Plaid-Version": "2020-09-14",
        "PLAID-CLIENT-ID": PLAID_CLIENT_ID,
        "PLAID-SECRET": PLAID_SECRET
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000)
    });
  } catch {
    throw new Error("Plaid request failed");
  }
  if (!response.ok) {
    // Plaid returns retry and reconnect codes in the error body.
    const error = z
      .object({ error_code: z.string() })
      .safeParse(await readPlaidBody(response));
    switch (error.data?.error_code) {
      case "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION":
        throw new PlaidSyncChanged("Plaid data changed during sync");
      case "INVALID_ACCESS_TOKEN":
      case "ITEM_NOT_FOUND":
        throw new PlaidItemGone("Plaid can no longer access this Item");
      case "ITEM_LOGIN_REQUIRED":
      case "ACCESS_NOT_GRANTED":
      case "USER_PERMISSION_REVOKED":
      case "INVALID_ACCOUNT_ID":
        throw new BankFeedLoginRequired("Reconnect the bank account in Plaid");
      default:
        throw new Error(`Plaid request failed (HTTP ${response.status})`);
    }
  }
  const result = schema.safeParse(await readPlaidBody(response));
  if (!result.success) throw new Error("Plaid returned an invalid response");
  return result.data;
}
