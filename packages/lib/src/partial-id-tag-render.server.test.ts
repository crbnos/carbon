// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { encodeImage } from "@carbon/files/media";
import { initNodeImageCodecs } from "@carbon/files/media/node";
import { type LabelSize, labelSizes } from "@carbon/utils/labels";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { resolvePartialIdTagLogo } from "./partial-id-tag-render.server";

/** The storage server: every logo is a black square, or `status` when set. */
let status = 200;
let square: Uint8Array<ArrayBuffer>;
const fetchLogo = vi.fn(async (_url: string) =>
  status === 200
    ? new Response(square, { headers: { "content-type": "image/png" } })
    : new Response("missing", { status })
);

const label4x6 = labelSizes.find((size) => size.id === "label4x6") as LabelSize;
const at300 = { ...label4x6, zpl: { ...label4x6.zpl!, dpi: 300 } };
const company = (logoLight: string) => ({
  logoLight,
  logoLightIcon: null,
  name: "Acme",
  city: null,
  countryCode: null
});

beforeAll(async () => {
  await initNodeImageCodecs();
  const data = new Uint8ClampedArray(100 * 100 * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  square = new Uint8Array(
    await encodeImage({ data, width: 100, height: 100 }, "png")
  );
  vi.stubGlobal("fetch", fetchLogo);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  status = 200;
  fetchLogo.mockClear();
  vi.useFakeTimers({ toFake: ["performance"] });
});

afterEach(() => {
  vi.useRealTimers();
});

// The cache lives as long as the module: each case has its own company.
describe("resolvePartialIdTagLogo", () => {
  // The tag's logo box is 0.36" high, 73 dots at 203 dpi: a square logo
  // renders 73 wide, at the size it prints.
  it("renders the company logo at the height of the tag's logo box", async () => {
    const logo = await resolvePartialIdTagLogo(
      "co_box",
      company("https://s/box.png"),
      label4x6
    );
    expect(logo?.widthDots).toBe(73);
  });

  // A save queues one print job per tag: 200 tags fetched the logo 200 times.
  it("fetches one logo for a save's many print jobs", async () => {
    await Promise.all(
      Array.from({ length: 5 }, () =>
        resolvePartialIdTagLogo(
          "co_save",
          company("https://s/save.png"),
          label4x6
        )
      )
    );
    expect(fetchLogo).toHaveBeenCalledTimes(1);
  });

  // A new logo is saved under a new path, so it prints at once.
  it.each([
    ["another company", "co_b", "a.png", label4x6],
    ["a new logo", "co_a", "b.png", label4x6],
    ["another dpi", "co_a", "a.png", at300]
  ])("fetches the logo again for %s", async (name, companyId, file, size) => {
    await resolvePartialIdTagLogo(
      `co_a ${name}`,
      company(`https://s/${name}/a.png`),
      label4x6
    );
    await resolvePartialIdTagLogo(
      `${companyId} ${name}`,
      company(`https://s/${name}/${file}`),
      size
    );
    expect(fetchLogo).toHaveBeenCalledTimes(2);
  });

  it("fetches the logo again after five minutes", async () => {
    const args = ["co_ttl", company("https://s/ttl.png"), label4x6] as const;
    await resolvePartialIdTagLogo(...args);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    await resolvePartialIdTagLogo(...args);
    vi.advanceTimersByTime(2);
    await resolvePartialIdTagLogo(...args);
    expect(fetchLogo).toHaveBeenCalledTimes(2);
  });

  // A logo that could not be read is tried again on the next print.
  it("keeps no logo it could not read", async () => {
    const args = ["co_gone", company("https://s/gone.png"), label4x6] as const;
    status = 404;
    expect(await resolvePartialIdTagLogo(...args)).toEqual({
      color: "https://s/gone.png"
    });
    status = 200;
    expect((await resolvePartialIdTagLogo(...args))?.widthDots).toBe(73);
    expect(fetchLogo).toHaveBeenCalledTimes(2);
  });

  it("answers null, fetching nothing, for a company with no logo", async () => {
    expect(await resolvePartialIdTagLogo("co_none", null, label4x6)).toBeNull();
    expect(fetchLogo).not.toHaveBeenCalled();
  });
});
