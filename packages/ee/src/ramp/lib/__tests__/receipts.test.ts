// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { rampReceiptFileName } from "../receipts";

const receipt = (path: string) => ({
  id: "0193f2aa-1111-2222-3333-444455556666",
  receipt_url: `https://files.ramp.test/receipts/${path}?Expires=1&Signature=s`
});

// The order's files folder is shared by every receipt and bill on the order,
// and a stored file at a taken name replaces the one there.
describe("rampReceiptFileName", () => {
  it("keeps the uploaded name behind the receipt's id", () => {
    expect(rampReceiptFileName(receipt("IMG_0042.jpg"), "image/jpeg")).toBe(
      "Ramp card receipt 0193f2aa - IMG_0042.jpg"
    );
  });

  it.each([
    ["image/png", "Ramp card receipt 0193f2aa - scan.png"],
    [
      "application/pdf; charset=binary",
      "Ramp card receipt 0193f2aa - scan.pdf"
    ],
    ["application/octet-stream", "Ramp card receipt 0193f2aa - scan"],
    [null, "Ramp card receipt 0193f2aa - scan"]
  ])(
    "adds the extension a %s download names when the upload had none",
    (type, name) => {
      expect(rampReceiptFileName(receipt("scan"), type)).toBe(name);
    }
  );

  it("names a receipt whose address ends in nothing", () => {
    expect(rampReceiptFileName(receipt(""), "image/jpeg")).toBe(
      "Ramp card receipt 0193f2aa - receipt.jpg"
    );
  });
});
