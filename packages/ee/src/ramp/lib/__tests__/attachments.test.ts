// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { billHasInvoice, rampAttachmentType } from "../attachments";

// Ramp takes one INVOICE per bill and shows it beside the bill's fields.
describe("rampAttachmentType", () => {
  it.each(["invoice.pdf", "SCAN.PDF", "photo.jpeg", "scan.v2.png"])(
    "makes %s the invoice of a bill that has none",
    (name) => {
      expect(rampAttachmentType(name, false)).toBe("INVOICE");
    }
  );

  it.each(["lines.xlsx", "mail.eml", "README"])(
    "sends %s, which Ramp cannot show, as a supporting file",
    (name) => {
      expect(rampAttachmentType(name, false)).toBe("FILE");
    }
  );
});

describe("billHasInvoice", () => {
  const sent = (hasInvoice: boolean, files: number, isRecent = false) => ({
    hasInvoice,
    files,
    isRecent
  });

  it.each([
    ["an empty draft", { files: 0 }, sent(false, 0), false],
    [
      "a draft with only Carbon's own file",
      { files: 1 },
      sent(false, 1),
      false
    ],
    ["a draft someone added a file to", { files: 2 }, sent(false, 1), true],
    ["a draft Carbon sent the invoice", { files: 2 }, sent(true, 1), true],
    ["a draft someone emptied in Ramp", { files: 0 }, sent(true, 1), false],
    [
      "a draft whose list may lack the invoice just sent",
      { files: 0 },
      sent(true, 0, true),
      true
    ],
    [
      "a bill whose invoice someone removed in Ramp",
      { files: 1, hasInvoice: false },
      sent(true, 1),
      false
    ],
    [
      "a bill whose invoice came from Ramp",
      { files: 1, hasInvoice: true },
      sent(false, 0),
      true
    ]
  ])("for %s", (_, bill, carbon, expected) => {
    expect(billHasInvoice(bill, carbon)).toBe(expected);
  });
});
