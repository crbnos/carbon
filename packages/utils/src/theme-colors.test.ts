// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  normalizeHex,
  parseThemeColors,
  randomThemeColors,
  serializeThemeColors,
  THEME_PRESETS,
  type ThemeColors,
  textColorOn,
  themeStyle,
  themeTextColors
} from "./theme-colors";
import { themeByName, themeForRequest, themes } from "./themes";

const AA = 4.5;
// The rail draws an unselected item's label at this opacity (`NavRail`).
const LABEL_ALPHA = 0.7;

/** Hex `text` at `alpha` over hex `background`, in whole bytes, as painted. */
function over(text: string, background: string, alpha: number) {
  const channels = (hex: string) =>
    [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const bg = channels(background);
  return channels(text)
    .map((channel, i) =>
      ((channel * alpha + bg[i]! * (1 - alpha) + 0.5) | 0)
        .toString(16)
        .padStart(2, "0")
    )
    .join("");
}

describe("parseThemeColors", () => {
  it("reads a preset by name", () => {
    expect(parseThemeColors("plum")).toEqual({
      base: "6b21a8",
      highlight: "e879f9",
      gradient: false
    });
  });

  // The value reaches a style attribute.
  it.each([
    null,
    undefined,
    "",
    "default",
    "Plum",
    "custom:DC540C:F89B6C:g",
    "custom:dc540c:f89b6c",
    "custom:dc540c:f89b6c:x",
    "custom:dc540:f89b6c:g",
    "custom:dc540c:f89b6c:g;background:url(x)",
    "custom:red:blue:g",
    "red; --x: 1"
  ])("refuses %j", (value) => {
    expect(parseThemeColors(value)).toBeNull();
  });
});

describe("normalizeHex", () => {
  it("accepts a picker's value in any case, with or without #", () => {
    expect(normalizeHex("#DC540C")).toBe("dc540c");
    expect(normalizeHex(" dc540c ")).toBe("dc540c");
  });

  it("refuses short and named colors", () => {
    expect(normalizeHex("#fff")).toBeNull();
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex(undefined)).toBeNull();
  });
});

describe("preset and custom themes", () => {
  it("reads a preset theme from the theme cookie", () => {
    const theme = themeForRequest("theme=jade", "/x");
    expect(theme.name).toBe("jade");
    expect(theme.colors).toEqual({
      base: "047857",
      highlight: "34d399",
      gradient: false
    });
  });

  it("reads a custom theme from the encoded cookie", () => {
    const theme = themeForRequest(
      `theme=${encodeURIComponent("custom:dc540c:f89b6c:g")}`,
      "/x"
    );
    expect(theme.name).toBe("custom:dc540c:f89b6c:g");
    expect(theme.colors?.gradient).toBe(true);
  });
});

/** The same 400 custom themes on every run, half of them gradients. */
function seededCustomThemes() {
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const hex = () => ((random() * 0x1000000) | 0).toString(16).padStart(6, "0");
  return Array.from({ length: 400 }, (_, i) => ({
    base: hex(),
    highlight: hex(),
    gradient: i % 2 === 0
  }));
}

describe("THEME_PRESETS", () => {
  it("has unique, cookie-safe names", () => {
    const names = THEME_PRESETS.map((theme) => theme.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z]+$/);
      // A preset name must not shadow a color theme.
      const colorThemeNames: readonly string[] = themes.map((t) => t.name);
      expect(colorThemeNames).not.toContain(name);
    }
  });

  it.each(
    THEME_PRESETS.flatMap((theme) =>
      (["light", "dark"] as const).map(
        (mode) => [theme.name, mode, theme.colors] as const
      )
    )
  )("%s reads at WCAG AA in the rail in %s mode", (_, mode, theme) => {
    const { text, frame, railTiles } = themeTextColors(theme, mode);
    // An unselected label on the frame, and the selected item on its tile.
    for (const background of frame) {
      expect(
        contrastRatio(over(text, background, LABEL_ALPHA), background)
      ).toBeGreaterThanOrEqual(AA);
    }
    for (const tile of railTiles) {
      expect(contrastRatio(text, tile)).toBeGreaterThanOrEqual(AA);
    }
    // Group titles and trailing icons use the rail's muted text.
    const muted = themeStyle(theme).rail[mode]["--muted-foreground"]!;
    const [triplet, alpha] = muted.split(" / ");
    expect(tripletToHex(triplet!)).toBe(text);
    for (const background of frame) {
      expect(
        contrastRatio(over(text, background, Number(alpha)), background)
      ).toBeGreaterThanOrEqual(AA);
    }
  });

  it("has a distinct hue for every vivid preset", () => {
    // Light mode shows the picked colors, so a shared base would look alike.
    const colors = THEME_PRESETS.map((preset) => preset.colors);
    const gradients = colors.filter((theme) => theme.gradient);
    expect(new Set(gradients.map((theme) => theme.base)).size).toBe(
      gradients.length
    );
  });
});

describe("themeTextColors", () => {
  it("puts dark text on a light frame and light text on a dark one", () => {
    expect(
      themeTextColors(
        { base: "ece5d8", highlight: "cbb994", gradient: false },
        "light"
      ).text
    ).toBe("18181b");
    expect(
      themeTextColors(
        { base: "3f0e40", highlight: "1264a3", gradient: false },
        "light"
      ).text
    ).toBe("ffffff");
  });
});

/** The channels of the first `rgb(...)` in a CSS value, or of the stop at `at`. */

// Pixels sampled from the reference design (2026-11-05).

describe("themeStyle", () => {
  it("paints a solid frame with the base color", () => {
    const { frame, rail } = themeStyle({
      base: "3f0e40",
      highlight: "1264a3",
      gradient: false
    });
    expect(frame.dark.background).toBe("rgb(63 14 64)");
    expect(rail.dark.background).toBe("transparent");
    expect(rail.dark["--foreground"]).toBe("0 0% 100%");
  });
});

// Reads an `H S% L%` triplet back to hex, by the CSS hsl() definition.
function tripletToHex(value: string) {
  const [h, s, l] = value.split(" ").map((part) => Number.parseFloat(part));
  const sat = s! / 100;
  const light = l! / 100;
  const f = (n: number) => {
    const k = (n + h! / 30) % 12;
    const a = sat * Math.min(light, 1 - light);
    const channel = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(channel * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `${f(0)}${f(8)}${f(4)}`;
}

// `a` moved `t` of the way towards `b`, in sRGB.

describe("a theme's accent", () => {
  // The button and its page in one mode, as hex.
  const button = (theme: ThemeColors, mode: "light" | "dark") => {
    const vars = themeByName(serializeThemeColors(theme)).cssVars[mode];
    const content = themeStyle(theme).content[mode];
    return {
      fill: tripletToHex(vars.primary!),
      label: tripletToHex(vars["primary-foreground"]!),
      ring: tripletToHex(vars.ring!),
      page: [content["--background"]!, content["--card"]!].map(tripletToHex)
    };
  };

  it("reads its label at AA and stands out from the page at 3:1, for every preset and custom theme", () => {
    const all = [
      ...THEME_PRESETS.map((preset) => preset.colors),
      ...seededCustomThemes()
    ];
    for (const theme of all) {
      for (const mode of ["light", "dark"] as const) {
        const { fill, label, page } = button(theme, mode);
        expect(contrastRatio(label, fill)).toBeGreaterThanOrEqual(AA);
        for (const surface of page) {
          expect(contrastRatio(fill, surface)).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  it("keeps a highlight that already reads as picked", () => {
    const oxide = { base: "1c1d21", highlight: "7c3aed", gradient: false };
    expect(button(oxide, "light")).toMatchObject({
      fill: "7c3aed",
      label: "ffffff",
      ring: "7c3aed"
    });
  });

  it("leaves a color theme's accent alone", () => {
    expect(themeByName("blue").cssVars.light.primary).toBe("237 57% 30%");
  });
});

describe("randomThemeColors", () => {
  it("makes a valid custom theme for any random source", () => {
    for (const r of [0, 0.25, 0.5, 0.9999]) {
      const theme = randomThemeColors(true, () => r);
      expect(parseThemeColors(serializeThemeColors(theme))).toEqual(theme);
      expect(theme.gradient).toBe(true);
    }
  });
});

describe("textColorOn", () => {
  it.each([
    ["48 96% 53%", "18181b"], // yellow: light enough for dark ink
    ["0 0% 100%", "18181b"],
    ["221 83% 53%", "ffffff"], // blue
    ["240 10% 3.9%", "ffffff"]
  ])("on %s, uses %s text", (hsl, text) => {
    expect(textColorOn(hsl)).toBe(text);
  });
});
