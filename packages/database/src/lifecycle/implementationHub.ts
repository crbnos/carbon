// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ImplementationStatus = Database["public"]["Enums"]["implementationStatus"];

/** An implementation's stage, set to any stage by Carbon staff. */
export const implementationHubStatus =
  /* @__PURE__ */ defineMachine<ImplementationStatus>({
    table: "implementationHub",
    column: "status",
    noun: "implementation",
    states: ["tailoring", "shared", "active", "complete", "archived"],
    initial: ["tailoring"],
    moves: {
      tailoring: ["shared", "active", "complete", "archived"],
      shared: ["tailoring", "active", "complete", "archived"],
      active: ["tailoring", "shared", "complete", "archived"],
      complete: ["tailoring", "shared", "active", "archived"],
      archived: ["tailoring", "shared", "active", "complete"]
    }
  });
