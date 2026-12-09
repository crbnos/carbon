// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import type { QboProvider } from "./quickbooks-online";
import type { RilletProvider } from "./rillet";
import type { SageAccountingProvider } from "./sage";
import type { XeroProvider } from "./xero";

export type AccountingProvider =
  | XeroProvider
  | QboProvider
  | RilletProvider
  | SageAccountingProvider;

export * from "./quickbooks-online";
export * from "./rillet";
export * from "./sage";
export * from "./xero";
