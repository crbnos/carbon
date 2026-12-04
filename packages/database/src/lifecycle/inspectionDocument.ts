// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type InspectionDocumentStatus =
  Database["public"]["Enums"]["inspectionDocumentStatus"];

/**
 * An inspection document version: activated, which archives the active one.
 */
export const inspectionDocumentStatus =
  /* @__PURE__ */ defineMachine<InspectionDocumentStatus>({
    table: "inspectionDocument",
    column: "status",
    noun: "inspection document version",
    states: ["Draft", "Active", "Archived"],
    initial: ["Draft"],
    moves: {
      Draft: ["Active"],
      Active: ["Archived"],
      // `activateInspectionDocumentVersion`.
      Archived: ["Active"]
    }
  });
