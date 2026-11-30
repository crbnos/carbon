// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { extractPdfText } from "./pdf";

const fixture = () => readFile(join(__dirname, "__fixtures__", "sample.pdf"));

it("joins pages with the separator the extraction prompts expect", async () => {
  const { text, pageCount } = await extractPdfText(await fixture());
  expect(pageCount).toBe(2);
  expect(text).toMatch(
    /^--- Page 1 ---\n[^-]*INV-001[\s\S]*\n\n--- Page 2 ---\n[\s\S]*PO-77[\s\S]*\n\n$/
  );
});
