// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { DEFAULT_SYNC_CONFIG } from "../core/models";
import { QboProvider } from "./quickbooks-online/provider";
import { RilletProvider } from "./rillet/provider";
import { XeroProvider } from "./xero/provider";

// Real providers for tests that stub the global `fetch`.

export const QBO_REALM_ID = "9130357849328710";
export const XERO_TENANT_ID = "tenant-1";

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export function qboProvider(
  overrides: Partial<ConstructorParameters<typeof QboProvider>[0]> = {}
) {
  return new QboProvider({
    companyId: "company-1",
    clientId: "client-id",
    clientSecret: "client-secret",
    accessToken: "access-token",
    refreshToken: "refresh-token",
    realmId: QBO_REALM_ID,
    syncConfig: DEFAULT_SYNC_CONFIG,
    ...overrides
  });
}

export function rilletProvider(
  overrides: Partial<ConstructorParameters<typeof RilletProvider>[0]> = {}
) {
  return new RilletProvider({
    companyId: "company-1",
    credentials: {
      type: "apiKey",
      apiKey: "rillet-key",
      environment: "production"
    },
    syncConfig: DEFAULT_SYNC_CONFIG,
    ...overrides
  });
}

export function xeroProvider(
  overrides: Partial<ConstructorParameters<typeof XeroProvider>[0]> = {}
) {
  return new XeroProvider({
    companyId: "company-1",
    clientId: "client-id",
    clientSecret: "client-secret",
    accessToken: "token",
    refreshToken: "refresh",
    tenantId: XERO_TENANT_ID,
    syncConfig: DEFAULT_SYNC_CONFIG,
    ...overrides
  });
}
