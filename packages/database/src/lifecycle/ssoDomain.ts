// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SsoDomainStatus = Database["public"]["Enums"]["ssoDomainStatus"];

/** An SSO domain: verified. */
export const ssoDomainStatus = /* @__PURE__ */ defineMachine<SsoDomainStatus>({
  table: "ssoDomain",
  column: "status",
  noun: "SSO domain",
  states: ["pending", "verified"],
  initial: ["pending"],
  moves: {
    pending: ["verified"],
    verified: []
  }
});
