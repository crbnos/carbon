// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { serviceJobStatus } from "@carbon/database/lifecycle";
import { describe, expect, it } from "vitest";
import { SERVICE_JOB_STATUS_TRANSITIONS } from "./service.models";

describe("SERVICE_JOB_STATUS_TRANSITIONS", () => {
  it("every action is a move serviceJobStatus allows", () => {
    const refused = Object.entries(SERVICE_JOB_STATUS_TRANSITIONS).flatMap(
      ([action, { from, to }]) =>
        from
          .filter((status) => !serviceJobStatus.can(status, to))
          .map((status) => `${action}: ${status} → ${to}`)
    );
    expect(refused).toEqual([]);
  });
});
