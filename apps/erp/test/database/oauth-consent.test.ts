// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A key acts as its creator: consenting with one would issue an OAuth token
// carrying the creator's full access, above the key's own grants.
import { createHash } from "node:crypto";
import { expect } from "vitest";
import { action, loader } from "~/routes/_oauth+/authorize";
import { alwaysPostFixture, USER } from "./fixtures/always-post";
import { postgrestTest } from "./fixtures/local-supabase";
import { employeeSession } from "./fixtures/session";

const grant = {
  module: "Settings",
  page: "settings.apiKeys",
  level: "Edit"
} as const;

postgrestTest(
  "only a signed-in person with Edit on API keys reaches the OAuth consent",
  async () => {
    const f = await alwaysPostFixture();
    try {
      const rawKey = crypto.randomUUID();
      const key = await f.db
        .insertInto("apiKey")
        .values({
          name: rawKey,
          companyId: f.companyId,
          createdBy: USER,
          keyHash: createHash("sha256").update(rawKey).digest("hex"),
          scopes: JSON.stringify({})
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await f.db
        .insertInto("permission")
        .values({
          ...grant,
          companyId: f.companyId,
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
              body: new URLSearchParams({ company_id: f.companyId })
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
      for (const refused of [
        await thrownBy(show()),
        await thrownBy(post(withKey))
      ])
        expect({
          status: refused?.status,
          text: await refused?.text()
        }).toEqual(refusal);

      // Past the gate: the request itself is refused.
      const person = await employeeSession(f, [grant]);
      expect(await post(person.headers)).toMatchObject({
        init: { status: 400 },
        data: { error: expect.stringContaining("response_type") }
      });
      const viewer = await employeeSession(f, [{ ...grant, level: "View" }]);
      const denied = await thrownBy(post(viewer.headers));
      expect(denied?.status).toBe(302);
    } finally {
      await f.cleanup();
    }
  }
);
