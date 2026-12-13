// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  isDarkBackground,
  renderGeneratedAvatarSvg
} from "../utils/generatedAvatar";

describe("renderGeneratedAvatarSvg", () => {
  it("returns null for an uploaded photo path", async () => {
    expect(
      await renderGeneratedAvatarSvg(
        "5f0c3d2a-1b2c-4d5e-8f90-123456789abc.webp"
      )
    ).toBeNull();
  });

  describe("background color", () => {
    const svg = async (value: string) =>
      (await renderGeneratedAvatarSvg(value))?.toLowerCase();

    it("switches line ink to white on a dark background", async () => {
      const light = await svg("dicebear:croodles-neutral:seed-ink:fde68a");
      expect(await svg("dicebear:croodles-neutral:seed-ink:111827")).toContain(
        "#ffffff"
      );
      expect(light).toContain("#000000");
      expect(light).not.toContain("#ffffff");
    });

    it.each([
      ["000000", true],
      ["1e3a8a", true],
      ["ffffff", false],
      ["ffd5dc", false]
    ])("classifies #%s as dark: %s", (hex, dark) => {
      expect(isDarkBackground(hex)).toBe(dark);
    });
  });
});
