// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

import "~/modules/carbon.server";
import { hashApiKey } from "@carbon/auth/auth.server";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import {
  draftSuppliesInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { expect, test } from "@tests/helpers/test";
import { action as mcp } from "~/routes/api+/mcp+/_index";
import { action as api } from "~/routes/api+/v1+/$";

const operation = "invoicing_updatePurchaseInvoice";

async function billAndKey(
  company: Company,
  status: "Draft" | "Open" | "Paid",
  level: "Edit" | "Full"
) {
  const { companyId, prefix } = company;
  const id =
    status === "Draft"
      ? await draftSuppliesInvoice(company)
      : await postSuppliesInvoice(company);
  const keyId = `${prefix}-key`;
  const key = `crbn_${crypto.randomUUID()}`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      .set({
        supplierReference: "REF-18",
        // An accounting provider can save Paid without a Carbon settlement.
        ...(status === "Paid" ? { status } : {})
      })
      .where("id", "=", id)
      .where("companyId", "=", companyId)
      .execute();
    await trx
      .insertInto("apiKey")
      .values({
        id: keyId,
        name: keyId,
        companyId,
        keyHash: hashApiKey(key),
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("permission")
      .values({
        module: "Invoicing",
        page: "invoicing.purchaseInvoices",
        level,
        apiKeyId: keyId,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const read = () =>
    company.db
      .selectFrom("purchaseInvoice")
      .select(["customFields", "invoiceId", "status", "supplierReference"])
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  return { id, key, read };
}

function post(action: typeof api, path: string, key: string, body: unknown) {
  const url = new URL(path, "http://localhost");
  return action({
    request: new Request(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream"
      },
      body: JSON.stringify(body)
    }),
    url,
    pattern: path,
    params: {},
    context: {} as Parameters<typeof api>[0]["context"]
  });
}

test.for([
  ["Draft", "Edit"],
  ["Open", "Full"],
  ["Paid", "Full"]
] as const)(
  "a bill in %s refuses a status argument from a key with %s and accepts its header fields",
  async ([status, level], { company }) => {
    const { id, key, read } = await billAndKey(company, status, level);
    const before = await read();
    const path = "/api/v1/invoicing/updatePurchaseInvoice";
    const header = {
      id,
      invoiceId: before.invoiceId,
      supplierReference: null,
      customFields: { dock: 7 }
    };

    // A header edit must leave the whole row alone if any input is refused.
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await post(api, path, key, { ...header, status });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("status"),
        data: { category: "validation" }
      });
    }
    expect(await read()).toEqual(before);

    const response = await post(api, path, key, header);
    expect(response.status).toBe(200);
    expect(await read()).toEqual({
      invoiceId: before.invoiceId,
      status,
      supplierReference: null,
      customFields: { dock: 7 }
    });
  }
);

test("MCP names the refused bill argument and leaves the reference alone", async ({
  company
}) => {
  const { id, key, read } = await billAndKey(company, "Draft", "Edit");
  const before = await read();
  const response = await post(mcp, "/api/mcp", key, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "call_write_tool",
      arguments: {
        name: operation,
        arguments: { id, status: "Draft", supplierReference: "REF-24" }
      }
    }
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    result: {
      isError: true,
      content: [
        {
          type: "text",
          text: expect.stringContaining(
            `Error: ${operation} does not take status, so nothing was called.`
          )
        }
      ]
    }
  });
  expect(await read()).toEqual(before);
});
