// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  ProviderIntegrationMetadataSchema,
  parseStoredCredentials
} from "./models";

describe("parseStoredCredentials", () => {
  it("maps the legacy flat oauth2 shape into providerMetadata", () => {
    const legacy = {
      type: "oauth2",
      accessToken: "at-123",
      refreshToken: "rt-456",
      expiresAt: "2026-07-09T00:00:00.000Z",
      tenantId: "tenant-1",
      tenantName: "Acme Inc"
    };

    const parsed = parseStoredCredentials(legacy);

    expect(parsed).toEqual({
      type: "oauth2",
      accessToken: "at-123",
      refreshToken: "rt-456",
      expiresAt: "2026-07-09T00:00:00.000Z",
      providerMetadata: {
        tenantId: "tenant-1",
        tenantName: "Acme Inc"
      }
    });
  });
});

describe("ProviderIntegrationMetadataSchema", () => {
  it("upgrades legacy credentials stored on integration metadata", () => {
    const metadata = {
      syncConfig: { entities: { customer: { enabled: true } } },
      credentials: {
        type: "oauth2",
        accessToken: "at-123",
        refreshToken: "rt-456",
        tenantId: "tenant-1",
        tenantName: "Acme Inc"
      }
    };

    const parsed = ProviderIntegrationMetadataSchema.parse(metadata);

    expect(parsed.credentials).toEqual({
      type: "oauth2",
      accessToken: "at-123",
      refreshToken: "rt-456",
      providerMetadata: {
        tenantId: "tenant-1",
        tenantName: "Acme Inc"
      }
    });
  });
});
