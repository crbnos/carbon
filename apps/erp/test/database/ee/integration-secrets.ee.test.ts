// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Runs against the local stack; skipped without one. Integration credentials
// live in the Vault, never in `companyIntegration.metadata`, and a company
// reads and writes only its own.

import type { Database } from "@carbon/database";
import {
  IntegrationSecretUnavailableError,
  patchIntegrationState,
  persistIntegrationSecrets,
  resolveIntegrationSecrets
} from "@carbon/ee/integrations/secrets";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect } from "vitest";
import { alwaysPostFixture, type Fixture } from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

const LINEAR = "linear";

/** Our company and another, each with a Linear row holding no credentials. */
async function twoCompanies(
  run: (ours: Fixture, theirs: Fixture) => Promise<void>
) {
  const fixtures = await Promise.all([
    alwaysPostFixture(),
    alwaysPostFixture()
  ]);
  try {
    for (const f of fixtures) {
      await f.db
        .insertInto("companyIntegration")
        .values({
          id: LINEAR,
          companyId: f.companyId,
          metadata: JSON.stringify({ teamId: "untouched" }),
          active: false
        })
        .execute();
    }
    await run(...(fixtures as [Fixture, Fixture]));
  } finally {
    for (const f of fixtures) await f.cleanup();
  }
}

const row = (f: Fixture) =>
  f.db
    .selectFrom("companyIntegration")
    .select(["metadata", "secretRef", "active"])
    .where("id", "=", LINEAR)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

const resolved = async (client: SupabaseClient<Database>, f: Fixture) => {
  const { metadata } = await row(f);
  // No ref passed: the function looks up the company's own pointer.
  return resolveIntegrationSecrets(client, f.companyId, LINEAR, metadata);
};

describe("persistIntegrationSecrets", () => {
  postgrestTest(
    "keeps the secret out of the column and reads it back from the vault",
    (client) =>
      twoCompanies(async (ours, theirs) => {
        const written = await persistIntegrationSecrets(
          client,
          ours.companyId,
          LINEAR,
          { apiKey: "lin_ours", teamId: "team" }
        );

        expect(written).toEqual({ teamId: "team" });
        expect(await row(ours)).toEqual({
          metadata: { teamId: "team" },
          secretRef: expect.any(String),
          active: false
        });
        expect(await resolved(client, ours)).toEqual({
          apiKey: "lin_ours",
          teamId: "team"
        });
        expect(await row(theirs)).toEqual({
          metadata: { teamId: "untouched" },
          secretRef: null,
          active: false
        });
        await expect(resolved(client, theirs)).rejects.toBeInstanceOf(
          IntegrationSecretUnavailableError
        );
      })
  );

  postgrestTest(
    "keeps the stored value of a secret the save leaves out or blank",
    (client) =>
      twoCompanies(async (ours) => {
        const save = (metadata: Record<string, string>) =>
          persistIntegrationSecrets(client, ours.companyId, LINEAR, metadata);

        await save({ apiKey: "lin_ours", webhookSigningSecret: "whsec_1" });
        await save({ apiKey: "", webhookSigningSecret: "whsec_2" });
        await save({ teamId: "team" });

        expect(await resolved(client, ours)).toEqual({
          apiKey: "lin_ours",
          webhookSigningSecret: "whsec_2",
          teamId: "team"
        });
        expect((await row(ours)).metadata).toEqual({ teamId: "team" });
      })
  );
});

postgrestTest(
  "patchIntegrationState changes the named paths of one company's row and vault bag",
  (client) =>
    twoCompanies(async (ours, theirs) => {
      for (const f of [ours, theirs]) {
        await persistIntegrationSecrets(client, f.companyId, LINEAR, {
          apiKey: `lin_${f.companyId}`,
          webhookSigningSecret: "whsec_1",
          teamId: "team",
          cursor: "1"
        });
      }

      await patchIntegrationState(client, ours.companyId, LINEAR, {
        metadata: { "oauth.connectionId": "connection-1" },
        secrets: { apiKey: "lin_rotated" },
        removeMetadata: ["cursor"],
        removeSecrets: ["webhookSigningSecret"],
        active: true,
        updatedBy: "system"
      });

      expect((await row(ours)).metadata).toEqual({
        teamId: "team",
        oauth: { connectionId: "connection-1" }
      });
      expect((await row(ours)).active).toBe(true);
      expect(await resolved(client, ours)).toEqual({
        apiKey: "lin_rotated",
        teamId: "team",
        oauth: { connectionId: "connection-1" }
      });
      expect((await row(theirs)).active).toBe(false);
      expect(await resolved(client, theirs)).toEqual({
        apiKey: `lin_${theirs.companyId}`,
        webhookSigningSecret: "whsec_1",
        teamId: "team",
        cursor: "1"
      });
    })
);

postgrestTest(
  "resolveIntegrationSecrets fails closed when the vault no longer holds the secret",
  (client) =>
    twoCompanies(async (ours) => {
      await ours.db
        .updateTable("companyIntegration")
        .set({ secretRef: crypto.randomUUID() })
        .where("id", "=", LINEAR)
        .where("companyId", "=", ours.companyId)
        .execute();

      await expect(resolved(client, ours)).rejects.toBeInstanceOf(
        IntegrationSecretUnavailableError
      );
    })
);
