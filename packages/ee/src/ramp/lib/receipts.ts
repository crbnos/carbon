// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { safeStorageFileName } from "@carbon/files";
import type { RampReceipt } from "./models";

/** Mapping and Sync Activity entity: a receipt file Carbon stored, by its Ramp id. */
export const RAMP_CARD_RECEIPT_ENTITY = "cardReceipt";

const EXTENSION_BY_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp"
};

function uploadedName(url: string): string | null {
  const segment = url.split("?")[0]?.split("/").pop() ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // A malformed escape is kept as sent; the storage name drops the `%`.
  }
  return safeStorageFileName(decoded);
}

/**
 * The name a receipt is stored under on its order. It keeps the name it was
 * uploaded with, and starts with the receipt's whole id, so two receipts
 * uploaded under one name stay two files: Ramp's ids begin with their time,
 * so a shortened id is shared by receipts uploaded a minute apart.
 *
 * @param contentType - What the download said it was; gives a name with no
 * extension one.
 */
export function rampReceiptFileName(
  receipt: Pick<RampReceipt, "id" | "receipt_url">,
  contentType: string | null
): string {
  const uploaded = uploadedName(receipt.receipt_url) ?? "receipt";
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const extension = EXTENSION_BY_TYPE[type];
  const named =
    uploaded.includes(".") || !extension
      ? uploaded
      : `${uploaded}.${extension}`;
  return `Ramp card receipt ${receipt.id} - ${named}`;
}
