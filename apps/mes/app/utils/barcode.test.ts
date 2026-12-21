// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it, vi } from "vitest";
import type { NativeBarcodeDetector } from "./barcode";
import { nativeBarcodeReader, reticleRegion } from "./barcode";

const SETUP = "https://mes.carbon.ms/x/start/op_8f3k2m1q?type=Setup";
const LABOR = "https://mes.carbon.ms/x/start/op_8f3k2m1q?type=Labor";
// A square frame with no layout size: the reticle is 120 to 880 on each axis.
const video = {
  videoWidth: 1000,
  videoHeight: 1000,
  clientWidth: 0,
  clientHeight: 0
} as HTMLVideoElement;

/** A code 100 pixels square, centred on (x, y). */
function code(rawValue: string, x: number, y: number) {
  return {
    rawValue,
    boundingBox: { x: x - 50, y: y - 50, width: 100, height: 100 }
  };
}

/** A detector that supports `formats` and reads `found` from every frame. */
function fakeDetector(
  formats: string[] | Error,
  found: ReturnType<typeof code>[] = []
) {
  const constructed: { formats?: string[] }[] = [];
  const detect = vi.fn(async () => found);
  const Detector = class {
    constructor(options?: { formats?: string[] }) {
      constructed.push(options ?? {});
    }
    detect = detect;
    static async getSupportedFormats() {
      if (formats instanceof Error) throw formats;
      return formats;
    }
  } as unknown as NativeBarcodeDetector;
  return { Detector, constructed, detect };
}

describe("nativeBarcodeReader", () => {
  it("is null in a browser with no detector", async () => {
    expect(await nativeBarcodeReader(undefined)).toBeNull();
  });

  it("is null when the detector cannot read Code 128, so the fallback reads labels", async () => {
    const { Detector } = fakeDetector(["qr_code", "ean_13"]);
    expect(await nativeBarcodeReader(Detector)).toBeNull();
  });

  it("is null when the detector cannot say what it reads", async () => {
    const { Detector } = fakeDetector(new Error("not implemented"));
    expect(await nativeBarcodeReader(Detector)).toBeNull();
  });

  it("asks only for the formats the detector supports", async () => {
    const { Detector, constructed } = fakeDetector([
      "qr_code",
      "code_128",
      "aztec"
    ]);
    await nativeBarcodeReader(Detector);
    expect(constructed).toEqual([{ formats: ["qr_code", "code_128"] }]);
  });

  it("ignores a code whose centre is outside the reticle", async () => {
    const { Detector, detect } = fakeDetector(
      ["qr_code", "code_128"],
      [code(SETUP, 100, 500), code(LABOR, 500, 500)]
    );
    const read = await nativeBarcodeReader(Detector);
    expect(await read?.(video)).toEqual([LABOR]);
    expect(detect).toHaveBeenCalledWith(video);
  });
});

describe("reticleRegion", () => {
  it("maps the reticle to the part of a 16:9 frame a 4:3 preview shows", () => {
    // The preview shows the middle 1440 x 1080 of the frame.
    const region = reticleRegion({
      videoWidth: 1920,
      videoHeight: 1080,
      clientWidth: 800,
      clientHeight: 600
    });
    expect(region).toEqual({
      x: expect.closeTo(240 + 1440 * 0.12),
      y: expect.closeTo(1080 * 0.12),
      width: expect.closeTo(1440 * 0.76),
      height: expect.closeTo(1080 * 0.76)
    });
  });
});
