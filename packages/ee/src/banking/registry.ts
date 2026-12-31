// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createPlaidProvider } from "../plaid/provider";
import type { BankFeedProvider } from "./types";

const providers = new Map<string, (accessToken: string) => BankFeedProvider>([
  ["plaid", createPlaidProvider]
]);

export function createBankFeedProvider(
  integrationId: string,
  accessToken: string
): BankFeedProvider {
  const createProvider = providers.get(integrationId);
  if (!createProvider) throw new Error("Unknown bank feed provider");
  if (!accessToken.trim()) throw new Error("Missing bank feed access token");
  return createProvider(accessToken);
}
