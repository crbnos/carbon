// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { z } from "zod";
import type {
  BankFeedChanges,
  BankFeedLine,
  BankFeedProvider
} from "../banking/types";
import { PlaidItemGone, PlaidSyncChanged, postPlaid } from "./client";

export { isPlaidConfigured } from "./client";

const id = z.string().min(1);
const currency = z.string().regex(/^[A-Z]{3}$/);
const account = z.object({
  account_id: id,
  name: z.string(),
  mask: z.string().max(4).nullable(),
  type: z.string(),
  balances: z.object({ iso_currency_code: currency.nullable() })
});
const transactionId = z.object({ account_id: id, transaction_id: id });
const transaction = z.discriminatedUnion("pending", [
  transactionId.extend({ pending: z.literal(true) }),
  transactionId.extend({
    pending: z.literal(false),
    date: z.iso.date(),
    amount: z.number(),
    iso_currency_code: currency,
    name: z.string().nullish(),
    merchant_name: z.string().nullish(),
    check_number: z.string().nullish(),
    payment_meta: z.object({ reference_number: z.string().nullish() }).nullish()
  })
]);
const syncPage = z.object({
  added: z.array(transaction),
  modified: z.array(transaction),
  removed: z.array(transactionId),
  transactions_update_status: z.string().optional(),
  has_more: z.boolean(),
  next_cursor: z.string()
});

export async function createPlaidLinkToken(input: {
  userId: string;
  companyId: string;
  accessToken?: string;
  webhookUrl: string;
}): Promise<string> {
  const result = await postPlaid(
    "/link/token/create",
    {
      client_name: "Carbon",
      user: { client_user_id: `${input.companyId}:${input.userId}` },
      country_codes: ["US", "CA"],
      language: "en",
      webhook: input.webhookUrl,
      // Plaid fixes the maximum history window when Transactions starts.
      ...(input.accessToken
        ? { access_token: input.accessToken }
        : { products: ["transactions"], transactions: { days_requested: 730 } })
    },
    z.object({ link_token: id })
  );
  return result.link_token;
}

export async function exchangePlaidToken(publicToken: string) {
  const result = await postPlaid(
    "/item/public_token/exchange",
    { public_token: publicToken },
    z.object({ access_token: id, item_id: id })
  );
  return { accessToken: result.access_token, itemId: result.item_id };
}

export class PlaidItemMismatch extends Error {}

/** The Item must originate from a Link session for the same company. */
export async function validatePlaidItem(
  accessToken: string,
  itemId: string,
  webhookUrl: string
): Promise<void> {
  const { item } = await postPlaid(
    "/item/get",
    { access_token: accessToken },
    z.object({ item: z.object({ item_id: id, webhook: z.string().min(1) }) })
  );
  if (item.item_id !== itemId || item.webhook !== webhookUrl) {
    throw new PlaidItemMismatch("Plaid Item does not match this company");
  }
}

export function createPlaidProvider(accessToken: string): BankFeedProvider {
  return {
    async listAccounts() {
      const { accounts } = await postPlaid(
        "/accounts/get",
        { access_token: accessToken },
        z.object({ accounts: z.array(account) })
      );
      return accounts.flatMap(({ account_id, name, mask, type, balances }) => {
        const currencyCode = balances.iso_currency_code;
        if (!currencyCode || (type !== "depository" && type !== "credit")) {
          return [];
        }
        return [{ accountRef: account_id, name, mask, type, currencyCode }];
      });
    },
    async pull({ accountRef, checkpoint }) {
      try {
        return await pullChanges(accessToken, accountRef, checkpoint);
      } catch (error) {
        if (!(error instanceof PlaidSyncChanged)) throw error;
        // A mutation invalidates every page. Restart once from the saved cursor.
        return pullChanges(accessToken, accountRef, checkpoint);
      }
    },
    async disconnect() {
      try {
        await postPlaid(
          "/item/remove",
          { access_token: accessToken },
          z.object({ request_id: id })
        );
      } catch (error) {
        if (!(error instanceof PlaidItemGone)) throw error;
      }
    }
  };
}

async function pullChanges(
  accessToken: string,
  accountRef: string,
  checkpoint: string | null
): Promise<BankFeedChanges> {
  const posted = new Map<string, BankFeedLine>();
  const removed = new Set<string>();
  const seen = new Set([checkpoint]);
  let cursor = checkpoint;
  function externalId(row: z.infer<typeof transactionId>) {
    if (row.account_id !== accountRef) {
      throw new Error("Plaid returned a transaction for a different account");
    }
    return `plaid:${row.transaction_id}`;
  }

  while (true) {
    const page = await postPlaid(
      "/transactions/sync",
      {
        access_token: accessToken,
        count: 500,
        // Each linked account has its own independent cursor, even on one Item.
        options: { account_id: accountRef },
        cursor: cursor ?? undefined
      },
      syncPage
    );
    for (const row of [...page.added, ...page.modified]) {
      const key = externalId(row);
      if (row.pending) continue;
      removed.delete(key);
      posted.set(key, {
        externalId: key,
        transactionDate: row.date,
        currencyCode: row.iso_currency_code,
        // Plaid reports outflows as positive. The register uses the opposite sign.
        amount: -row.amount,
        memo: row.name,
        counterpartyName: row.merchant_name,
        checkNumber: row.check_number,
        reference: row.payment_meta?.reference_number
      });
    }
    for (const row of page.removed) {
      const key = externalId(row);
      posted.delete(key);
      removed.add(key);
    }
    cursor = page.next_cursor;
    if (!cursor && (page.has_more || posted.size || removed.size)) {
      throw new Error("Plaid returned changes without a cursor");
    }
    if (!page.has_more) {
      const status = page.transactions_update_status;
      return {
        posted: [...posted.values()],
        removed: [...removed],
        nextCheckpoint: cursor || checkpoint,
        history:
          status === "NOT_READY"
            ? "waiting"
            : status === "HISTORICAL_UPDATE_COMPLETE"
              ? "ready"
              : "partial"
      };
    }
    if (seen.has(cursor)) throw new Error("Plaid repeated a pagination cursor");
    seen.add(cursor);
  }
}
