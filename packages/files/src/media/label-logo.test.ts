// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { beforeAll, describe, expect, it } from "vitest";
import { encodeImage } from "./image";
import { initNodeImageCodecs, renderLabelLogo } from "./node";

beforeAll(() => initNodeImageCodecs());

// 32×8: left half black, right half transparent (must print white).
async function halfBlackPng() {
  const width = 32;
  const height = 8;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width / 2; x++) data[(y * width + x) * 4 + 3] = 255;
  }
  return encodeImage({ data, width, height }, "png");
}

describe("renderLabelLogo", () => {
  it("crops before thresholding", async () => {
    const logo = await renderLabelLogo(await halfBlackPng(), "png", {
      widthDots: 16,
      crop: { x: 0.5, y: 0, width: 0.5, height: 1 }
    });
    expect(logo.gfa).toBe("^GFA,16,16,2,00000000000000000000000000000000");
  });
});
