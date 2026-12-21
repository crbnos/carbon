// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createInngestLogger } from "@carbon/logger/inngest";
import { Inngest } from "inngest";

/**
 * The Inngest client for Carbon jobs.
 * This client is used to define functions and send events.
 * `ctx.logger` in every function flows into LogTape under ["carbon","jobs"].
 */
export const inngest = new Inngest({
  id: "carbon",
  logger: createInngestLogger(),
  // v4 turns these on by default; each stays off as under v3.
  // Checkpointing is opted into per function (`ONSHAPE_CHECKPOINTING`): single
  // steps here run for minutes (MRP per company, backups), past what one
  // request may last on Vercel.
  checkpointing: false,
  // The self-hosted Inngest server (v1.19.4) reads neither: sessions arrived in
  // v1.31.0.
  sessionPropagation: false,
  aiMetadata: false
});

export type InngestClient = typeof inngest;
