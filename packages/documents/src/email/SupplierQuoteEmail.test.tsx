// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { render } from "react-email";
import { expect, it } from "vitest";
import SupplierQuoteEmail from "./SupplierQuoteEmail";

it("keeps the supplier link and file links separate from the buyer's plain text", async () => {
  const url = "https://example.com/share/supplier-quote/sample";
  const html = await render(
    SupplierQuoteEmail({
      company: { name: "Acme Manufacturing", logoLightIcon: null },
      quoteId: "SQ000042",
      greeting: "Hi Jordan,",
      message: "Please quote by Friday.\r\n\r\n<em>Include shipping</em>",
      url,
      signature: "Thanks,\nSam Lee",
      fileLinks: [
        {
          filename: "<em>Drawing</em>.pdf",
          url: "https://example.com/file?a=1&b=2"
        }
      ],
      missingFiles: ["<b>Missing</b>.step"]
    })
  );
  expect(html).toContain("Acme Manufacturing");
  expect(html).toContain("SQ000042");
  expect(html).toContain("Hi Jordan,");
  expect(html).toMatch(/Friday\.<br\s*\/?><br\s*\/?>&lt;em&gt;/);
  expect(html).toMatch(/Thanks,<br\s*\/?>Sam Lee/);
  expect(html).toContain("&lt;em&gt;Include shipping&lt;/em&gt;");
  expect(html).toContain("Review and submit quote");
  expect(html.split(`href="${url}"`)).toHaveLength(3);
  expect(html).toContain('href="https://example.com/file?a=1&amp;b=2"');
  expect(html).toContain("&lt;em&gt;Drawing&lt;/em&gt;.pdf");
  expect(html).toContain("links valid for 7 days");
  expect(html).toContain("&lt;b&gt;Missing&lt;/b&gt;.step");
  expect(html).toContain("Sam Lee");
});
