// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { PaperlessPartsClient } from "./client";

export {
  createPartFromComponent,
  finishedImportOf,
  getCarbonOrderStatus,
  getCustomerIdAndContactId,
  getCustomerLocationIds,
  getEmployeeAndSalesPersonId,
  getOrCreatePart,
  getOrderLocationId,
  getPaperlessPart,
  insertOrderLines,
  insertQuoteLines,
  mapImportedDocument,
  markImportFinished,
  removeImportedDocument
} from "./lib";
export { OrderSchema } from "./schemas";

export async function getPaperlessParts(apiKey: string) {
  const client = new PaperlessPartsClient(apiKey);
  return client;
}
