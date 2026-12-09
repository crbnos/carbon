// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { beforeAll, describe, expect, it } from "vitest";
import { fitWithin } from "./image";
import { initNodeImageCodecs } from "./node";

beforeAll(() => initNodeImageCodecs());

describe("fitWithin (photo downscale size)", () => {
  it("shrinks the long edge to the limit, keeping the aspect", () => {
    expect(fitWithin(4032, 3024, 3000)).toEqual({ width: 3000, height: 2250 });
  });

  it("never enlarges a photo that already fits", () => {
    expect(fitWithin(2000, 1500, 3000)).toBeNull();
    expect(fitWithin(3000, 3000, 3000)).toBeNull();
  });
});
