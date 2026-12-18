// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  deletePath,
  getPath,
  IntegrationSecretUnavailableError,
  resolveIntegrationSecrets,
  setPath,
  splitSecrets
} from "./secrets";

describe("dot-path helpers", () => {
  it("gets, sets, and deletes nested paths", () => {
    const obj: Record<string, unknown> = { a: { b: { c: 1 } } };
    expect(getPath(obj, "a.b.c")).toBe(1);
    expect(getPath(obj, "a.x.y")).toBeUndefined();
    setPath(obj, "a.b.d", 2);
    expect(getPath(obj, "a.b.d")).toBe(2);
    setPath(obj, "p.q", 3); // creates intermediates
    expect(getPath(obj, "p.q")).toBe(3);
    deletePath(obj, "a.b.c");
    expect(getPath(obj, "a.b.c")).toBeUndefined();
    expect(getPath(obj, "a.b.d")).toBe(2); // sibling untouched
  });
});

describe("splitSecrets", () => {
  it("splits nested accounting credentials, keeping non-secret providerMetadata", () => {
    const metadata = {
      credentials: {
        type: "oauth2",
        accessToken: "at",
        refreshToken: "rt",
        expiresAt: "2026-01-01",
        providerMetadata: { tenantId: "T1", tenantName: "Acme" }
      },
      syncConfig: { direction: "two-way" }
    };
    const { config, secrets } = splitSecrets("xero", metadata);
    // secrets extracted
    expect(secrets).toEqual({
      "credentials.accessToken": "at",
      "credentials.refreshToken": "rt"
    });
    // config keeps everything non-secret, incl. the tenant mirror
    expect(getPath(config, "credentials.accessToken")).toBeUndefined();
    expect(getPath(config, "credentials.refreshToken")).toBeUndefined();
    expect(getPath(config, "credentials.providerMetadata.tenantId")).toBe("T1");
    expect(getPath(config, "credentials.expiresAt")).toBe("2026-01-01");
    expect(getPath(config, "syncConfig.direction")).toBe("two-way");
    // original not mutated
    expect(metadata.credentials.accessToken).toBe("at");
  });

  it("anti-overwrite: an empty secret value is not persisted (D4a)", () => {
    // An untouched masked field submits "" — it must not clobber the vault.
    const { config, secrets } = splitSecrets("linear", {
      apiKey: "",
      teamId: "team"
    });
    expect(secrets).toEqual({}); // nothing to write -> vault unchanged
    expect(config).toEqual({ teamId: "team" }); // and no empty secret in the column
  });
});

// What these two answer is decided before the client is used; the vault itself
// is in tests/integration/integrations/integration-secrets.ee.test.ts.
describe("resolveIntegrationSecrets", () => {
  const noClient = {} as never;

  it("returns metadata as-is for an integration with no secret keys", async () => {
    const metadata = { active: true, someConfig: "x" };
    expect(
      await resolveIntegrationSecrets(noClient, "co", "sage", metadata, null)
    ).toEqual(metadata);
  });

  it("fails closed when a secret-bearing integration has no secretRef", async () => {
    await expect(
      resolveIntegrationSecrets(noClient, "co", "xero", {}, null)
    ).rejects.toBeInstanceOf(IntegrationSecretUnavailableError);
  });
});
