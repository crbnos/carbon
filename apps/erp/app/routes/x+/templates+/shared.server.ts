// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ensureFont } from "@carbon/documents/pdf";
import {
  type DocumentTemplateType,
  documentTemplateTypeSchema
} from "@carbon/documents/template";
// A server module: the PDF renderer never reaches the browser bundle.
// react-doctor-disable-next-line react-doctor/prefer-dynamic-import
import { renderToStream } from "@react-pdf/renderer";

/** The template route's document type, or a 404 when no such type exists. */
export function requireTemplateType(params: {
  type?: string;
}): DocumentTemplateType {
  const type = documentTemplateTypeSchema.safeParse(params.type);
  if (!type.success) {
    throw new Response("Document type not found", { status: 404 });
  }
  return type.data;
}

/**
 * Prints a template preview to its bytes. A value collector passed in the
 * document has heard every value once this resolves.
 */
export async function renderTemplatePdf(
  document: Parameters<typeof renderToStream>[0],
  fontFamily: string | undefined
): Promise<Buffer> {
  await ensureFont(fontFamily);
  const stream = await renderToStream(document);
  return new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (chunk: Uint8Array) => buffers.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(buffers)));
    stream.on("error", reject);
  });
}
