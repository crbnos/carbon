// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { rampAttachmentType } from "../attachments";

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
