// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import { healthResponse } from "./health";

// The code is the readiness gate, and the database alone decides it.
it.each([
  [true, true, 200, "healthy"],
  [false, true, 200, "degraded"],
  [true, false, 503, "degraded"],
  [false, false, 503, "degraded"]
])(
  "with Redis up %s and the database up %s answers %i, %s",
  async (redisUp, databaseUp, code, status) => {
    const response = healthResponse({ redisUp, databaseUp });
    expect(response.status).toBe(code);
    expect(await response.json()).toEqual({
      status,
      checks: {
        redis: redisUp ? "up" : "down",
        database: databaseUp ? "up" : "down"
      }
    });
  }
);
