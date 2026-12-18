// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A key acts as its creator: consenting with one would issue an OAuth token
// carrying the creator's full access, above the key's own grants.
import { createHash } from "node:crypto";
import { USER } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { action, loader } from "~/routes/_oauth+/authorize";

const grant = {
  module: "Settings",
  page: "settings.apiKeys",
  level: "Edit"
} as const;

test("only a signed-in person with Edit on API keys reaches the OAuth consent", async ({
  client,
  company,
  db
}) => {
  const rawKey = crypto.randomUUID();
  const key = await db
    .insertInto("apiKey")
    .values({
      name: rawKey,
      companyId: company.companyId,
      createdBy: USER,
      keyHash: createHash("sha256").update(rawKey).digest("hex"),
      scopes: JSON.stringify({})
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("permission")
    .values({
      ...grant,
      companyId: company.companyId,
      apiKeyId: key.id,
      createdBy: USER
    })
    .execute();
  const post = async (headers: Record<string, string>) =>
    action({
      request: new Request(
        "http://localhost/oauth/authorize?response_type=token",
        {
          method: "POST",
          headers,
          body: new URLSearchParams({ company_id: company.companyId })
        }
      )
    } as never);

  const withKey = { "carbon-key": rawKey };
  const refusal = {
    status: 403,
    text: "Only a signed-in person can authorize an app"
  };
  const show = async () =>
    loader({
      request: new Request("http://localhost/oauth/authorize", {
        headers: withKey
      })
    } as never);
  const thrownBy = (run: Promise<unknown>) =>
    run.then(
      () => null,
      (response: Response) => response
    );
  for (const refused of [await thrownBy(show()), await thrownBy(post(withKey))])
    expect({
      status: refused?.status,
      text: await refused?.text()
    }).toEqual(refusal);

  // Past the gate: the request itself is refused.
  const person = await employeeSession(company, [grant]);
  expect(await post(person.headers)).toMatchObject({
    init: { status: 400 },
    data: { error: expect.stringContaining("response_type") }
  });
  const viewer = await employeeSession(company, [{ ...grant, level: "View" }]);
  const denied = await thrownBy(post(viewer.headers));
  expect(denied?.status).toBe(302);
});
