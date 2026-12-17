// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Font } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { documentSettingsSchema } from "../template/schema";
import {
  DATE_FORMATS,
  DOCUMENT_LANGUAGES,
  formatDocumentDate
} from "../utils/formats";
import { BUILT_IN_FONTS, getSafeFontFamily } from "./fonts";

// Letters outside the "latin" subset that real addresses carry: Polish,
// Czech, Hungarian, Romanian, Turkish. "Przemyśl" printed as "Przemy[".
const CENTRAL_EUROPEAN = "śłąęźżćńőűčřšžďťğışț";

const MONTHS = Array.from({ length: 12 }, (_, month) =>
  String(month + 1).padStart(2, "0")
);

const BODY_FONTS =
  documentSettingsSchema.shape.fontFamily.removeDefault().options;

function loadFaces(stack: string[], fontWeight: number) {
  return Promise.all(
    stack
      .filter((family) => !BUILT_IN_FONTS.includes(family))
      .map(async (fontFamily) => {
        const font = Font.getFont({ fontFamily, fontWeight });
        await font.load();
        if (!font.data) throw new Error(`${fontFamily} did not load`);
        return font.data;
      })
  );
}

async function drawsEveryLetter(
  stack: string[],
  fontWeight: number,
  letters = CENTRAL_EUROPEAN
) {
  const faces = await loadFaces(stack, fontWeight);
  return [...letters].filter(
    (letter) =>
      !faces.some((face) => face.hasGlyphForCodePoint(letter.codePointAt(0)))
  );
}

describe("getSafeFontFamily", () => {
  it.each(BODY_FONTS)("%s draws Central European letters", async (family) => {
    const stack = getSafeFontFamily(family);
    expect(stack[0]).toBe(family);
    expect(await drawsEveryLetter(stack, 400)).toEqual([]);
    expect(await drawsEveryLetter(stack, 700)).toEqual([]);
  });

  // A company can pick any of these languages, so a month name without its
  // letters would print as boxes on every document.
  it.each(BODY_FONTS)(
    "%s draws the month names of every document language",
    async (family) => {
      const letters = new Set(
        DOCUMENT_LANGUAGES.flatMap((language) =>
          DATE_FORMATS.flatMap((dateFormat) =>
            MONTHS.flatMap((month) => [
              ...formatDocumentDate(`2026-${month}-16`, {
                language,
                dateFormat
              })
            ])
          )
        )
      );
      expect(
        await drawsEveryLetter(
          getSafeFontFamily(family),
          400,
          [...letters].join("")
        )
      ).toEqual([]);
    }
  );

  // pdfkit reuses an embedded font by PostScript name, so two faces sharing one
  // draw the second face's glyph ids from the first: the wrong letters.
  it("falls back to Helvetica for an unregistered family", () => {
    expect(getSafeFontFamily("Comic Sans")[0]).toBe("Helvetica");
  });
});
