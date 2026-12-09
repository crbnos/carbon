// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { SagePartySyncer } from "./customer";

/**
 * SageVendorSyncer — Carbon suppliers ↔ Sage `/contacts` (`VENDOR`).
 * Shares all party DB/contact-linking logic with `SageCustomerSyncer`.
 */
export class SageVendorSyncer extends SagePartySyncer {
  protected readonly partyTable = "supplier" as const;
  protected readonly contactTypeId = "VENDOR" as const;
}
