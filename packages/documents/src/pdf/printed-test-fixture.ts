// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderToBuffer } from "@react-pdf/renderer";
import type { ReactElement } from "react";
import { extractImages, extractText, getDocumentProxy } from "unpdf";

/** What a document prints: its lines of text and how many images it draws. */
export async function printed(
  document: ReactElement
): Promise<{ lines: string[]; images: number }> {
  const pdf = await getDocumentProxy(
    new Uint8Array(await renderToBuffer(document as never))
  );
  const { text } = await extractText(pdf);
  let images = 0;
  for (let page = 1; page <= pdf.numPages; page++) {
    images += (await extractImages(pdf, page)).length;
  }
  return {
    lines: text.flatMap((page) => page.split("\n").map((line) => line.trim())),
    images
  };
}
