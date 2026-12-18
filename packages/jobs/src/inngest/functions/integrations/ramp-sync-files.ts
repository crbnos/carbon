// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Files Ramp links to, kept in a company's storage: a bill's invoice and a
 * card charge's receipt. Ramp's links are signed and expire, so a file is
 * downloaded in the run that read the link.
 */

import { storage } from "@carbon/files";
import type { RampSyncContext } from "./ramp-sync-shared";

/** A file Ramp holds, as its link served it. */
export type RampFile = { bytes: Uint8Array; contentType: string | null };

/**
 * Download a file from one of Ramp's signed links.
 *
 * @throws Error when the link does not serve the file.
 */
export async function downloadRampFile(url: string): Promise<RampFile> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Ramp's file link answered ${response.status}`);
  }
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type")
  };
}

/**
 * Store a file at a path in the company's storage, replacing a file there.
 *
 * @param contentType - What the file is served as; storage's default without it.
 * @throws Error when storage refuses it.
 */
export async function storeRampFile(
  ctx: RampSyncContext,
  path: string,
  bytes: Uint8Array,
  contentType?: string
): Promise<void> {
  const uploaded = await storage(ctx.client)
    .company(ctx.companyId)
    .upload(path, bytes, {
      upsert: true,
      ...(contentType ? { contentType } : {})
    });
  if (uploaded.error) {
    throw new Error(`Storing the file failed: ${uploaded.error.message}`);
  }
}
