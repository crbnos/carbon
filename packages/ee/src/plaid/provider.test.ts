// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"PLAID_CLIENT_ID":"client","PLAID_SECRET":"secret","PLAID_ENV":"sandbox"}

import { afterEach, describe, expect, it, vi } from "vitest";
import { createBankFeedProvider } from "../banking/registry";
import { BankFeedLoginRequired } from "../banking/types";
import { Plaid } from "./config";
import {
  createPlaidLinkToken,
  exchangePlaidToken,
  isPlaidConfigured,
  validatePlaidItem
} from "./provider";

const provider = () => createBankFeedProvider(Plaid.id, "access");
const feed = { accountRef: "acct", checkpoint: null, startDate: "2026-06-01" };
const link = {
  companyId: "company",
  userId: "user",
  webhookUrl: "https://erp.example/webhook/company"
};
const charge = {
  account_id: "acct",
  transaction_id: "posted",
  date: "2026-06-01",
  amount: 12.34,
  iso_currency_code: "USD",
  name: "Hardware store",
  merchant_name: "ACME",
  payment_meta: { reference_number: "123" },
  check_number: "456",
  pending: false
};
const page = {
  added: [],
  modified: [],
  removed: [],
  next_cursor: "end",
  has_more: false,
  transactions_update_status: "HISTORICAL_UPDATE_COMPLETE"
};

function serve(...data: unknown[]) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ path: url, body });
    const response = data.shift();
    if (response instanceof Error) throw response;
    return response instanceof Response ? response : Response.json(response);
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Plaid connection", () => {
  it("uses Transactions for consent and the existing Item for a repair", async () => {
    expect(isPlaidConfigured()).toBe(true);
    const calls = serve({ link_token: "initial" }, { link_token: "repair" });
    expect(await createPlaidLinkToken(link)).toBe("initial");
    expect(await createPlaidLinkToken({ ...link, accessToken: "access" })).toBe(
      "repair"
    );
    expect(calls[0]).toMatchObject({
      path: "https://sandbox.plaid.com/link/token/create",
      body: {
        products: ["transactions"],
        transactions: { days_requested: 730 },
        webhook: link.webhookUrl,
        country_codes: ["US", "CA"]
      }
    });
    expect(calls[0]?.body).not.toHaveProperty("access_token");
    expect(calls[1]?.body.access_token).toBe("access");
    expect(calls[1]?.body).not.toHaveProperty("products");
    expect(calls[1]?.body).not.toHaveProperty("transactions");
    expect(calls[1]?.body.user).toEqual(calls[0]?.body.user);
  });

  it("checks the exchanged Item ID and the company's webhook before accepting a connection", async () => {
    const calls = serve(
      { item: { item_id: "item", webhook: link.webhookUrl } },
      { item: { item_id: "other", webhook: link.webhookUrl } },
      { item: { item_id: "item", webhook: link.webhookUrl + "2" } }
    );
    const check = () => validatePlaidItem("access", "item", link.webhookUrl);
    await expect(check()).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({
      path: "https://sandbox.plaid.com/item/get",
      body: { access_token: "access" }
    });
    await expect(check()).rejects.toThrow();
    await expect(check()).rejects.toThrow();
  });

  it("treats only a missing Item or invalid token as already disconnected", async () => {
    serve(
      ...["ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN", "ITEM_LOGIN_REQUIRED"].map(
        (error_code) => Response.json({ error_code }, { status: 400 })
      )
    );
    await provider().disconnect();
    await provider().disconnect();
    await expect(provider().disconnect()).rejects.toBeInstanceOf(
      BankFeedLoginRequired
    );
  });

  it("exchanges the public token, then lists masked cash and credit accounts and revokes the Item", async () => {
    const account = {
      account_id: "acct",
      type: "depository",
      name: "Checking",
      mask: "6789",
      balances: { iso_currency_code: "USD", current: 200 }
    };
    const calls = serve(
      { access_token: "access", item_id: "item" },
      {
        accounts: [
          account,
          { ...account, account_id: "card", type: "credit", mask: null },
          { ...account, type: "investment" },
          { ...account, balances: { iso_currency_code: null } }
        ]
      },
      { request_id: "request" }
    );
    const credentials = await exchangePlaidToken("public");
    expect(credentials).toEqual({ accessToken: "access", itemId: "item" });
    const bank = createBankFeedProvider(Plaid.id, credentials.accessToken);
    const checking = {
      accountRef: "acct",
      name: "Checking",
      mask: "6789",
      currencyCode: "USD",
      type: "depository"
    };
    expect(await bank.listAccounts()).toEqual([
      checking,
      { ...checking, accountRef: "card", type: "credit", mask: null }
    ]);
    await bank.disconnect();
    expect(calls.map(({ path }) => new URL(path).pathname)).toEqual([
      "/item/public_token/exchange",
      "/accounts/get",
      "/item/remove"
    ]);
    expect(calls[0]?.body.public_token).toBe("public");
    expect(calls[2]?.body.access_token).toBe("access");
  });

  it("rejects an unknown provider and an empty token before any request", () => {
    expect(() => createBankFeedProvider("toString", "token")).toThrow();
    expect(() => createBankFeedProvider("plaid", "")).toThrow();
  });

  it("requests a new login when the bank revokes access", async () => {
    serve(
      Response.json({ error_code: "ITEM_LOGIN_REQUIRED" }, { status: 400 })
    );
    await expect(provider().pull(feed)).rejects.toBeInstanceOf(
      BankFeedLoginRequired
    );
  });

  it("does not log the response, token or network error in failure messages", async () => {
    serve(
      Response.json(
        { error_message: "private", error_code: "private" },
        { status: 500 }
      ),
      new Error("private"),
      { access_token: "private" }
    );
    for (let i = 0; i < 3; i++) {
      await expect(exchangePlaidToken("private")).rejects.toThrow(
        /^Plaid(?!.*private)/
      );
    }
  });
});

describe("Plaid incremental sync", () => {
  it("uses an account cursor, skips pending authorizations and returns one net change per transaction", async () => {
    const calls = serve(
      {
        ...page,
        added: [
          { ...charge, transaction_id: "auth", pending: true },
          charge,
          { ...charge, transaction_id: "void" }
        ],
        has_more: true,
        next_cursor: "page2"
      },
      {
        ...page,
        added: [
          {
            ...charge,
            transaction_id: "refund",
            amount: -5,
            pending_transaction_id: "auth"
          }
        ],
        modified: [{ ...charge, amount: 19.019 }],
        removed: ["auth", "void", "old"].map((transaction_id) => ({
          account_id: "acct",
          transaction_id
        }))
      }
    );
    const result = await provider().pull(feed);
    expect(result).toEqual({
      history: "ready",
      nextCheckpoint: "end",
      posted: [
        {
          externalId: "plaid:posted",
          transactionDate: charge.date,
          currencyCode: "USD",
          amount: -19.019,
          counterpartyName: "ACME",
          memo: "Hardware store",
          checkNumber: "456",
          reference: "123"
        },
        expect.objectContaining({ externalId: "plaid:refund", amount: 5 })
      ],
      removed: ["plaid:auth", "plaid:void", "plaid:old"]
    });
    expect(calls[0]?.body).not.toHaveProperty("cursor");
    expect(calls[1]?.body.cursor).toBe("page2");
    for (const call of calls) {
      expect(call).toMatchObject({
        path: "https://sandbox.plaid.com/transactions/sync",
        body: {
          access_token: "access",
          count: 500,
          options: { account_id: "acct" }
        }
      });
    }
  });

  it("discards incomplete pages and retries a mutation from the saved cursor", async () => {
    const calls = serve(
      { ...page, added: [charge], has_more: true, next_cursor: "discard" },
      Response.json(
        { error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" },
        { status: 400 }
      ),
      page
    );
    const result = await provider().pull({ ...feed, checkpoint: "saved" });
    expect(calls.map(({ body }) => body.cursor)).toEqual([
      "saved",
      "discard",
      "saved"
    ]);
    expect(result.posted).toEqual([]);
    expect(result.nextCheckpoint).toBe("end");
  });

  it("keeps the initial checkpoint empty until Plaid has history", async () => {
    serve(
      { ...page, transactions_update_status: "NOT_READY", next_cursor: "" },
      { ...page, transactions_update_status: "INITIAL_UPDATE_COMPLETE" }
    );
    expect(await provider().pull(feed)).toMatchObject({
      history: "waiting",
      nextCheckpoint: null
    });
    expect(await provider().pull(feed)).toMatchObject({
      history: "partial",
      nextCheckpoint: "end"
    });
  });

  it.each([
    { ...page, added: [{ ...charge, account_id: "other" }] },
    { ...page, removed: [{ account_id: "other", transaction_id: "t" }] },
    { ...page, added: [{ ...charge, iso_currency_code: null }] },
    { ...page, added: [{ ...charge, date: "2026-02-30" }] },
    { ...page, added: [charge], next_cursor: "" },
    { ...page, has_more: true, next_cursor: "saved" }
  ])(
    "refuses a mismatched account, invalid posted data or unusable cursor (%#)",
    async (response) => {
      serve(response);
      await expect(
        provider().pull({ ...feed, checkpoint: "saved" })
      ).rejects.toThrow();
    }
  );
});
