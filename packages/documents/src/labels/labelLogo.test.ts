// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { encodeImage } from "@carbon/files/media";
import { initNodeImageCodecs } from "@carbon/files/media/node";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { type DocumentTemplate, resolveTemplate } from "../template";
import { resolveCompanyLabelLogo, resolveLabelLogo } from "./labelLogo";

/** An all-black opaque PNG, `width` x `height` pixels. */
async function blackPng(
  width: number,
  height: number
): Promise<Uint8Array<ArrayBuffer>> {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return new Uint8Array(await encodeImage({ data, width, height }, "png"));
}

/** The storage server, answering every logo with `image`. */
let image: Uint8Array<ArrayBuffer>;
const fetchLogo = vi.fn(
  async (_url: string) =>
    new Response(image, { headers: { "content-type": "image/png" } })
);

/** A `^GFA` field's width in bytes per row and its height in rows. */
function graphicSize(gfa: string | null | undefined) {
  const [, total, , rowBytes] = gfa?.split(",") ?? [];
  return { rowBytes: Number(rowBytes), rows: Number(total) / Number(rowBytes) };
}

const label4x6 = labelSizes.find((size) => size.id === "label4x6") as LabelSize;
const company = {
  logoLight: "https://storage.test/logo-light.png",
  logoLightIcon: "https://storage.test/logo-icon.png"
};

beforeAll(async () => {
  await initNodeImageCodecs();
  vi.stubGlobal("fetch", fetchLogo);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  image = await blackPng(100, 100);
  fetchLogo.mockClear();
});

describe("resolveCompanyLabelLogo", () => {
  // 30% of a 4" label at 203 dpi: 243.6, 244 dots; a 4:1 logo is 61 high.
  it("renders the company logo at 30% of the label's width", async () => {
    image = await blackPng(100, 25);
    const logo = await resolveCompanyLabelLogo(company, label4x6);
    expect({
      color: logo?.color,
      widthDots: logo?.widthDots,
      graphic: graphicSize(logo?.gfa),
      mono: logo?.mono?.startsWith("data:image/png;base64,")
    }).toEqual({
      color: company.logoLight,
      widthDots: 244,
      graphic: { rowBytes: 31, rows: 61 },
      mono: true
    });
  });

  // A square logo 244 dots wide is 244 high; 0.36" at 203 dpi is 73 dots, so
  // it renders again 73 wide, at the size it prints: never shrunk afterwards
  // dot by dot.
  it("renders a logo taller than maxHeightInches at the height it prints", async () => {
    const logo = await resolveCompanyLabelLogo(company, label4x6, {
      maxHeightInches: 0.36
    });
    expect({
      widthDots: logo?.widthDots,
      rows: graphicSize(logo?.gfa).rows
    }).toEqual({ widthDots: 73, rows: 73 });
    expect(fetchLogo).toHaveBeenCalledTimes(1);
  });

  it("keeps the width of a logo within maxHeightInches", async () => {
    image = await blackPng(100, 25);
    const logo = await resolveCompanyLabelLogo(company, label4x6, {
      maxHeightInches: 0.36
    });
    expect({
      widthDots: logo?.widthDots,
      rows: graphicSize(logo?.gfa).rows
    }).toEqual({ widthDots: 244, rows: 61 });
  });

  // 0.36" at 300 dpi: 108 dots.
  it("bounds the height at the printer's dpi", async () => {
    const logo = await resolveCompanyLabelLogo(
      company,
      { ...label4x6, zpl: { ...label4x6.zpl!, dpi: 300 } },
      { maxHeightInches: 0.36 }
    );
    expect({
      widthDots: logo?.widthDots,
      rows: graphicSize(logo?.gfa).rows
    }).toEqual({ widthDots: 108, rows: 108 });
  });

  it.each([
    ["mark", company, company.logoLight],
    ["icon", company, company.logoLightIcon],
    [
      "mark",
      { logoLight: null, logoLightIcon: company.logoLightIcon },
      company.logoLightIcon
    ],
    [
      "icon",
      { logoLight: company.logoLight, logoLightIcon: null },
      company.logoLight
    ]
  ] as const)(
    "takes the %s logo, else the other one",
    async (variant, logos, url) => {
      const logo = await resolveCompanyLabelLogo(logos, label4x6, { variant });
      expect(logo?.color).toBe(url);
      expect(fetchLogo).toHaveBeenCalledWith(url);
    }
  );

  it("answers null, and fetches nothing, for a company with no logo", async () => {
    expect(
      await resolveCompanyLabelLogo(
        { logoLight: null, logoLightIcon: null },
        label4x6
      )
    ).toBeNull();
    expect(fetchLogo).not.toHaveBeenCalled();
  });

  it("keeps the color logo for the PDF when the image cannot be read", async () => {
    fetchLogo.mockRejectedValueOnce(new Error("unreachable"));
    expect(await resolveCompanyLabelLogo(company, label4x6)).toEqual({
      color: company.logoLight
    });
  });
});

/** The tracking label's template with its logo block shown, as `logo` sets it. */
function trackingTemplateWithLogo(
  logo: Record<string, unknown>
): DocumentTemplate {
  const template = resolveTemplate("trackingLabel", null);
  return {
    ...template,
    blocks: template.blocks.map((block) =>
      block.type === "labelLogo" ? { ...block, visible: true, ...logo } : block
    ) as DocumentTemplate["blocks"]
  };
}

describe("resolveLabelLogo", () => {
  // The left half of a 2:1 logo is square: 244 x 244, not the whole logo's 122 rows.
  it("renders the logo with the template's variant and crop", async () => {
    image = await blackPng(200, 100);
    const logo = await resolveLabelLogo(
      company,
      trackingTemplateWithLogo({
        variant: "icon",
        crop: { x: 0, y: 0, width: 0.5, height: 1 }
      }),
      label4x6
    );
    expect({
      color: logo?.color,
      widthDots: logo?.widthDots,
      rows: graphicSize(logo?.gfa).rows
    }).toEqual({ color: company.logoLightIcon, widthDots: 244, rows: 244 });
  });

  it("answers null when the template hides its logo", async () => {
    expect(await resolveLabelLogo(company, null, label4x6)).toBeNull();
    expect(fetchLogo).not.toHaveBeenCalled();
  });
});
