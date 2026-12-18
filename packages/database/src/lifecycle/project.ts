// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectStatus = Database["public"]["Enums"]["projectStatus"];

/**
 * A project's status: released, held and resumed, technically complete,
 * closed. The project header offers `next(status)`.
 */
export const projectStatus = /* @__PURE__ */ defineMachine<ProjectStatus>({
  table: "project",
  column: "status",
  noun: "project",
  states: ["Draft", "Released", "On Hold", "Technically Complete", "Closed"],
  initial: ["Draft"],
  moves: {
    Draft: ["Released"],
    Released: ["On Hold", "Technically Complete"],
    "On Hold": ["Released", "Technically Complete"],
    "Technically Complete": ["Released", "Closed"],
    Closed: []
  }
});
