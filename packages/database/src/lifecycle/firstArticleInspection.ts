// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type FirstArticleInspectionStatus =
  Database["public"]["Enums"]["firstArticleInspectionStatus"];

/**
 * An AS9102 first article report: verified once its lot is decided, reopened
 * to Draft to correct it, and approved from Verified. An approved report is
 * final; a later change needs a new first article.
 */
export const firstArticleInspectionStatus =
  /* @__PURE__ */ defineMachine<FirstArticleInspectionStatus>({
    table: "firstArticleInspection",
    column: "status",
    noun: "first article",
    states: ["Draft", "Verified", "Approved"],
    initial: ["Draft"],
    moves: {
      Draft: ["Verified"],
      Verified: ["Draft", "Approved"],
      Approved: []
    }
  });
