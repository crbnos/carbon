// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { GENERATED_AVATAR_STYLES } from "@carbon/utils/avatar";
import { describe, expect, it } from "vitest";
import {
  isDarkBackground,
  renderGeneratedAvatarSvg
} from "../utils/generatedAvatar";

describe("renderGeneratedAvatarSvg", () => {
  it.each(GENERATED_AVATAR_STYLES)("loads and renders %s", async (style) => {
    expect(
      await renderGeneratedAvatarSvg(`dicebear:${style}:seed-one`)
    ).toMatch(/^<svg/);
  });

  it("is deterministic per seed and differs between seeds", async () => {
    const draw = (seed: string) =>
      renderGeneratedAvatarSvg(`dicebear:croodles-neutral:${seed}`);
    const first = await draw("seed-two");
    expect(await draw("seed-two")).toBe(first);
    expect(await draw("seed-three")).not.toBe(first);
  });

  it("differs between styles for the same seed", async () => {
    expect(
      await renderGeneratedAvatarSvg("dicebear:lorelei:seed-two")
    ).not.toBe(
      await renderGeneratedAvatarSvg("dicebear:croodles-neutral:seed-two")
    );
  });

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

    it("paints the chosen background", async () => {
      expect(await svg("dicebear:voxel-art:seed-bg:3b82f6")).toContain(
        "#3b82f6"
      );
    });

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
