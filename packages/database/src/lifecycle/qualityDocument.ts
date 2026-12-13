// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type QualityDocumentStatus =
  Database["public"]["Enums"]["qualityDocumentStatus"];

/**
 * A quality document version: activated (which archives the active one), approved, or set from the document.
 */
export const qualityDocumentStatus =
  /* @__PURE__ */ defineMachine<QualityDocumentStatus>({
    table: "qualityDocument",
    column: "status",
    noun: "quality document",
    states: ["Draft", "Active", "Archived"],
    initial: ["Draft"],
    moves: {
      Draft: ["Active", "Archived"],
      Active: ["Draft", "Archived"],
      Archived: ["Draft", "Active"]
    }
  });
